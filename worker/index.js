// ClinicScan API. The site's static files are served by Cloudflare (assets in ../public); only /api/* reaches this code.
// Login is Cloudflare Access in front of the whole address; this code re-checks its token on every request.
import { neon } from "@neondatabase/serverless";
import { EXTRACTION_SYSTEM, CHAT_SYSTEM, SUMMARY_SYSTEM, VOICE_SYSTEM, RECORD_SYSTEM, SCRIBE_PROMPT, transcriptText, REVIEW_PROMPT, UPDATE_TOOL, OTHER_TOOL, DEFAULT_SETTINGS, diffRecord, normalizeUpdate, checkDoses, hasChanges, medicineName, dropUnsaidContinue, addMissedRemovals, samePerson, textOf, takeSSE, chatRecord, parseJSON, normalizeReading, normalizePatient, normalizeVisit, matchPatients, normReg, phone10, normName, dmy, dayOf } from "../public/lib.js";
import { verifyAccessJwt } from "./auth.js";

const MAX_PHOTO = 14e6; // characters of base64, about 10 MB
const SCHEMA = [
  `create table if not exists patients (id uuid primary key, name text, age text, sex text, reg_no text, phone text, blood_group text, address text,
     created_at timestamptz not null default now(), updated_at timestamptz not null default now())`,
  `create table if not exists visits (id uuid primary key, patient_id uuid not null references patients on delete cascade, seq bigserial,
     visit_date text, weight text, bsa text, concomitant_disease text, diagnosis text,
     rx jsonb not null default '[]', history jsonb not null default '[]', flags jsonb not null default '[]', legibility_issues jsonb not null default '[]',
     photo_key text, saved_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now())`,
  `create index if not exists visits_patient on visits (patient_id, visit_date desc)`,
  `create index if not exists patients_updated on patients (updated_at desc)`,
  `create table if not exists settings (id int primary key, data jsonb not null)`,
  // Chat about a patient (visit_id null) or about one prescription.
  `create table if not exists messages (id bigserial primary key, patient_id uuid not null references patients on delete cascade,
     visit_id uuid references visits on delete cascade, role text not null, text text not null, created_at timestamptz not null default now())`,
  `create index if not exists messages_scope on messages (patient_id, visit_id, id)`,
  `alter table visits add column if not exists summary text`,
  `alter table patients add column if not exists pno bigserial`, // the clinic's own patient number, P-0001
  `alter table messages add column if not exists data jsonb`, // a card shown with the message: a proposed update or a saved prescription
  // Values replaced by a later save. visit_id is null for the patient's own details.
  `create table if not exists changes (id uuid primary key, patient_id uuid not null references patients on delete cascade,
     visit_id uuid references visits on delete cascade, field text not null, old text, new text, saved_by text, created_at timestamptz not null default now())`,
  `create index if not exists changes_patient on changes (patient_id, created_at desc)`,
  // A recorded appointment, written down piece by piece. The audio is in R2 under rec/<id>/<n>, deleted after 30 days.
  `create table if not exists recordings (id uuid primary key, patient_id uuid references patients on delete cascade, status text not null default 'recording',
     started_at timestamptz not null default now(), ended_at timestamptz, saved_by text)`,
  `create index if not exists recordings_patient on recordings (patient_id, started_at)`,
  `create table if not exists recording_parts (recording_id uuid not null references recordings on delete cascade, n int not null, seconds int,
     status text not null default 'waiting', lines jsonb not null default '[]', error text, primary key (recording_id, n))`,
  // A QR code's link for sending the prescription photo from a phone. The photo is in R2 under snap/<token>.
  `create table if not exists photo_links (token text primary key, patient_name text, expires_at timestamptz not null, photo_key text, used boolean not null default false)`,
];

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const json = (data, status = 200) => Response.json(data, { status });
let schemaReady; // created once per Worker instance
let jwks;

export default {
  async fetch(req, env, ctx) {
    try {
      const user = await authenticate(req, env);
      const sql = neon(env.DATABASE_URL);
      schemaReady ??= sql.transaction(SCHEMA.map((q) => sql.query(q))).catch((e) => { schemaReady = null; throw e; });
      await schemaReady;
      return await route(req, env, sql, user, ctx);
    } catch (e) {
      if (!e.status) console.error(e);
      return json({ error: e.message }, e.status ?? 500);
    }
  },
};

async function authenticate(req, env) {
  if (env.AUTH === "off") return "open-access"; // testing phase or `wrangler dev --var AUTH:off`: no login
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) throw new HttpError(503, "Login is not set up yet: add ACCESS_TEAM_DOMAIN and ACCESS_AUD (see README).");
  const iss = `https://${env.ACCESS_TEAM_DOMAIN}`;
  const token = req.headers.get("Cf-Access-Jwt-Assertion");
  const load = async () => (jwks = await (await fetch(`${iss}/cdn-cgi/access/certs`)).json());
  try {
    return (await verifyAccessJwt(token, jwks ?? (await load()), { aud: env.ACCESS_AUD, iss })).email;
  } catch (e) {
    if (e.message !== "unknown signing key") throw new HttpError(401, `Not logged in (${e.message}). Reload the page.`);
    return (await verifyAccessJwt(token, await load(), { aud: env.ACCESS_AUD, iss })).email; // keys rotated
  }
}

async function route(req, env, sql, user, ctx) {
  const [, , res, id] = new URL(req.url).pathname.split("/"); // /api/<res>/<id>
  const m = req.method;
  const q = new URL(req.url).searchParams;

  if (res === "me" && m === "GET") return json({ email: user });

  if (res === "settings") {
    if (m === "GET") return json(await getSettings(sql));
    if (m === "PUT") {
      const s = { ...DEFAULT_SETTINGS, ...pick(await req.json(), Object.keys(DEFAULT_SETTINGS)) };
      await sql`insert into settings (id, data) values (1, ${JSON.stringify(s)}::jsonb) on conflict (id) do update set data = excluded.data`;
      return json(s);
    }
  }

  if (res === "patients" && !id && m === "GET") {
    const term = (q.get("q") ?? "").trim();
    const like = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
    const digits = /^[\d\s+-]{4,}$/.test(term) ? `%${term.replace(/\D/g, "")}%` : ""; // 01799000 finds 01799-000111
    const pno = /^p-?0*(\d{1,9})$/i.exec(term)?.[1] ?? "-"; // P-0012 or p12
    return json(await sql`
      select p.*, v.id as visit_id, v.seq, v.visit_date, v.diagnosis, v.weight, v.bsa
      from patients p
      left join lateral (select * from visits where patient_id = p.id order by visit_date desc nulls last, created_at desc limit 1) v on true
      where ${term} = '' or p.pno::text = ${pno} or p.name ilike ${like} or p.reg_no ilike ${like} or p.phone ilike ${like}
         or (${digits} <> '' and regexp_replace(coalesce(p.phone, ''), '\\D', '', 'g') like ${digits})
      order by p.updated_at desc limit 200`);
  }
  if (res === "patients" && id) {
    if (m === "GET") {
      const [patient] = await sql`select * from patients where id = ${uuid(id)}`;
      if (!patient) throw new HttpError(404, "Patient not found");
      const visits = await sql`select * from visits where patient_id = ${patient.id} order by visit_date desc nulls last, created_at desc`;
      return json({ patient, visits, changes: await getChanges(sql, patient.id), recordings: await getRecordings(sql, patient.id) });
    }
    if (m === "PATCH") {
      const p = normalizePatient(await req.json());
      const [before] = await sql`select * from patients where id = ${uuid(id)}`;
      if (!before) throw new HttpError(404, "Patient not found");
      const update = sql`update patients set name = ${p.name}, age = ${p.age}, sex = ${p.sex}, reg_no = ${p.reg_no}, phone = ${p.phone},
        blood_group = ${p.blood_group}, address = ${p.address}, updated_at = now() where id = ${uuid(id)} returning *`;
      const [[row]] = await sql.transaction([update, ...logChanges(sql, diffRecord({ patient: before }, { patient: p }).patient, id, null, user)]);
      return json(row);
    }
    if (m === "DELETE") {
      const keys = (await sql`select photo_key from visits where patient_id = ${uuid(id)} and photo_key is not null`).map((r) => r.photo_key);
      const recs = await sql`select id from recordings where patient_id = ${uuid(id)}`;
      await sql`delete from patients where id = ${uuid(id)}`;
      if (keys.length) await env.PHOTOS.delete(keys);
      for (const r of recs) await deleteAudio(env, r.id);
      return json({ ok: true });
    }
  }

  if (res === "read" && m === "POST") {
    const { photo } = await req.json();
    const { mime, data } = parsePhoto(photo);
    const settings = await getSettings(sql);
    const reading = normalizeReading(parseJSON(textOf(await (await gemini(env, settings.model, {
      systemInstruction: { parts: [{ text: EXTRACTION_SYSTEM }] },
      contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data } }, { text: "Read this prescription." }] }],
      // Transcription needs little reasoning; high thinking made a page take over 100 s and time out.
      generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
    })).json())));
    return json({ reading, matches: await findMatches(sql, reading.patient) });
  }
  if (res === "match" && m === "POST") return json({ matches: await findMatches(sql, normalizePatient(await req.json())) });

  if (res === "voice" && m === "POST") { // a voice message to text; the recording is not kept
    const a = /^data:(audio\/(?:webm|mp4|ogg))(?:;[^;,]+)*;base64,([A-Za-z0-9+/=]+)$/.exec(String((await req.json()).audio ?? ""));
    if (!a) throw new HttpError(400, "This phone's recording format is not supported. Please type instead.");
    if (a[2].length > MAX_PHOTO) throw new HttpError(413, "The voice message is too long.");
    const settings = await getSettings(sql);
    const { text } = parseJSON(textOf(await (await gemini(env, settings.chat_model, {
      systemInstruction: { parts: [{ text: `${VOICE_SYSTEM}\n\nCLINIC LIST: ${[settings.common_rx].flat().join(", ")}` }] },
      contents: [{ role: "user", parts: [{ inline_data: { mime_type: a[1], data: a[2] } }, { text: "Write down this voice message." }] }],
      generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
    })).json()));
    return json({ text: String(text ?? "").trim().slice(0, 4000) });
  }

  if (res === "recordings") return recordings(req, env, sql, user, id, m, new URL(req.url).pathname.split("/").slice(4));
  if (res === "photo-links") return photoLinks(req, env, sql, id, m, new URL(req.url).pathname.split("/")[4]);

  if (res === "summary" && m === "POST") {
    const b = await req.json();
    const record = chatRecord(normalizePatient(b.patient), [{ ...normalizeVisit(b.visit), summary: null, seq: "" }], "");
    const settings = await getSettings(sql);
    const summary = textOf(await (await gemini(env, settings.chat_model, {
      systemInstruction: { parts: [{ text: SUMMARY_SYSTEM }] },
      contents: [{ role: "user", parts: [{ text: `RECORD:\n${JSON.stringify(record)}` }] }],
      generationConfig: { thinkingConfig: { thinkingLevel: "low" } },
    })).json()).trim();
    return json({ summary });
  }

  if (res === "visits") {
    if (m === "GET" && id) {
      const [visit] = await sql`select * from visits where id = ${uuid(id)}`;
      if (!visit) throw new HttpError(404, "Prescription not found");
      const [patient] = await sql`select * from patients where id = ${visit.patient_id}`;
      return json({ visit, patient });
    }
    if ((m === "POST" && !id) || (m === "PUT" && id)) return json(await saveVisit(sql, env, user, id ? uuid(id) : crypto.randomUUID(), await req.json()));
    if (m === "DELETE" && id) {
      const [row] = await sql`delete from visits where id = ${uuid(id)} returning photo_key`;
      if (row?.photo_key) await env.PHOTOS.delete(row.photo_key);
      return json({ ok: true });
    }
  }

  if (res === "chat") {
    const pid = q.get("patient") ? uuid(q.get("patient")) : null; // none: a new chat, kept only in the browser until saved
    if (m === "POST") return chat(sql, env, ctx, pid, await req.json());
    if (m === "GET") return json(await sql`select id, role, text, data, created_at from messages where patient_id = ${pid} order by id`);
    if (m === "DELETE") { await sql`delete from messages where patient_id = ${pid}`; return json({ ok: true }); }
  }
  if (res === "messages" && m === "POST" && !id) { // a chat that started before the patient was known, or a card
    const pid = uuid(q.get("patient"));
    const rows = ((await req.json()).messages ?? []).slice(0, 200).filter((x) => ["user", "model"].includes(x?.role));
    // A recording goes with its message: from a new chat, or from the chat of a patient the photo showed was someone else.
    for (const rid of rows.map((x) => x.data?.recording).filter(Boolean)) {
      await sql.transaction([sql`update recordings set patient_id = ${pid} where id = ${uuid(rid)}`, sql`delete from messages where data->>'recording' = ${uuid(rid)}`]);
    }
    if (rows.length) await sql.transaction(rows.map((x) => sql`insert into messages (patient_id, visit_id, role, text, data)
      values (${pid}, ${x.visit_id ? uuid(x.visit_id) : null}, ${x.role}, ${String(x.text ?? "").slice(0, 20000)}, ${x.data ? JSON.stringify(x.data) : null}::jsonb)`));
    return json({ ok: true });
  }
  if (res === "messages" && m === "PATCH" && /^\d{1,15}$/.test(id ?? "")) {
    await sql`update messages set data = ${JSON.stringify((await req.json()).data ?? null)}::jsonb where id = ${id}`;
    return json({ ok: true });
  }

  if (res === "photos" && id && m === "GET") {
    const obj = await env.PHOTOS.get(uuid(id));
    if (!obj) throw new HttpError(404, "Photo not found");
    return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "image/jpeg", "cache-control": "private, max-age=86400" } });
  }

  if (res === "backup" && m === "GET") {
    const [patients, visits, changes, recordings, recording_parts] = await Promise.all([sql`select * from patients`, sql`select * from visits`, sql`select * from changes`, sql`select * from recordings`, sql`select recording_id, n, seconds, status, lines from recording_parts`]);
    return json({ app: "clinicscan", version: 1, exported_at: new Date().toISOString(), settings: await getSettings(sql), patients, visits, changes, recordings, recording_parts });
  }
  if (res === "restore" && m === "POST") {
    const b = await req.json();
    if (b?.app !== "clinicscan" || !Array.isArray(b.patients) || !Array.isArray(b.visits)) throw new HttpError(400, "Not a ClinicScan backup file.");
    // Same id = replaced by the backup copy; other records are kept.
    await sql.transaction([
      ...b.patients.map((p) => upsertPatient(sql, uuid(p.id), normalizePatient(p))),
      ...b.visits.map((v) => visitUpsert(sql, uuid(v.id), uuid(v.patient_id), normalizeVisit(v), v.photo_key ? uuid(v.photo_key) : null, v.saved_by ?? user)),
      ...(Array.isArray(b.changes) ? b.changes : []).map((c) => sql`insert into changes (id, patient_id, visit_id, field, old, new, saved_by, created_at)
        values (${uuid(c.id)}, ${uuid(c.patient_id)}, ${c.visit_id ? uuid(c.visit_id) : null}, ${String(c.field)}, ${c.old ?? null}, ${c.new ?? null}, ${c.saved_by ?? null}, ${c.created_at}) on conflict (id) do nothing`),
      ...(Array.isArray(b.recordings) ? b.recordings : []).map((r) => sql`insert into recordings (id, patient_id, status, started_at, ended_at, saved_by)
        values (${uuid(r.id)}, ${r.patient_id ? uuid(r.patient_id) : null}, 'done', ${r.started_at}, ${r.ended_at ?? null}, ${r.saved_by ?? null}) on conflict (id) do nothing`),
      ...(Array.isArray(b.recording_parts) ? b.recording_parts : []).map((p) => sql`insert into recording_parts (recording_id, n, seconds, status, lines)
        values (${uuid(p.recording_id)}, ${Number(p.n) | 0}, ${Number(p.seconds) | 0}, 'written', ${JSON.stringify(Array.isArray(p.lines) ? p.lines : [])}::jsonb) on conflict do nothing`),
    ]);
    return json({ patients: b.patients.length, visits: b.visits.length });
  }

  throw new HttpError(404, "Not found");
}

// ---------- Recorded appointments ----------
const getRecordings = async (sql, patientId) => {
  const recs = await sql`select * from recordings where patient_id = ${patientId} order by started_at`;
  const parts = recs.length ? await sql`select recording_id, n, seconds, status, lines from recording_parts where recording_id = any(${recs.map((r) => r.id)}) order by n` : [];
  return recs.map((r) => ({ ...r, parts: parts.filter((p) => p.recording_id === r.id) }));
};
async function deleteAudio(env, id) {
  const list = await env.PHOTOS.list({ prefix: `rec/${id}/` });
  if (list.objects.length) await env.PHOTOS.delete(list.objects.map((o) => o.key));
}
const cleanLines = (lines) => (Array.isArray(lines) ? lines : []).slice(0, 200).map((l) => ({ who: ["doctor", "patient", "other"].includes(l?.who) ? l.who : "other", text: String(l?.text ?? "").trim().slice(0, 2000), aside: l?.aside === true })).filter((l) => l.text);

async function recordings(req, env, sql, user, id, m, [sub, n, what]) {
  if (!id && m === "POST") {
    const { patient_id } = await req.json();
    const [r] = await sql`insert into recordings (id, patient_id, saved_by) values (${crypto.randomUUID()}, ${patient_id ? uuid(patient_id) : null}, ${user}) returning *`;
    return json({ ...r, parts: [] });
  }
  const [rec] = await sql`select * from recordings where id = ${uuid(id)}`;
  if (!rec) throw new HttpError(404, "Recording not found");
  if (!sub && m === "GET") return json({ ...rec, parts: await sql`select n, seconds, status, lines from recording_parts where recording_id = ${rec.id} order by n` });
  if (!sub && m === "PATCH") {
    const b = await req.json();
    if (b.detach) { // it was someone else's appointment: off this patient, into a new chat
      await sql.transaction([sql`update recordings set patient_id = null where id = ${rec.id}`, sql`delete from messages where data->>'recording' = ${rec.id}`]);
      return json({ ok: true });
    }
    const status = ["recording", "paused", "done"].includes(b.status) ? b.status : rec.status;
    const [r] = await sql`update recordings set status = ${status}, ended_at = ${status === "done" ? new Date().toISOString() : null} where id = ${rec.id} returning *`;
    return json(r);
  }
  if (sub !== "parts" || !/^\d{1,4}$/.test(n ?? "")) throw new HttpError(404, "Not found");
  const key = `rec/${rec.id}/${n}`;
  if (what === "audio" && m === "GET") {
    const obj = await env.PHOTOS.get(key);
    if (!obj) throw new HttpError(404, "This recording was deleted after 30 days.");
    return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "audio/webm", "cache-control": "private, max-age=86400" } });
  }
  if (!what && m === "PATCH") { // the doctor set a line aside or brought it back
    const [p] = await sql`update recording_parts set lines = ${JSON.stringify(cleanLines((await req.json()).lines))}::jsonb where recording_id = ${rec.id} and n = ${n} returning n, seconds, status, lines`;
    return json(p);
  }
  if (what || m !== "POST") throw new HttpError(404, "Not found");
  // A new piece (with audio), or another try at writing down one that failed (without).
  const b = await req.json();
  let mime, data;
  if (b.audio) {
    ({ mime, data } = parseAudio(b.audio));
    await env.PHOTOS.put(key, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { httpMetadata: { contentType: mime } });
    await sql`insert into recording_parts (recording_id, n, seconds) values (${rec.id}, ${n}, ${Number(b.seconds) | 0})
      on conflict (recording_id, n) do update set seconds = excluded.seconds, status = 'waiting', error = null`;
  } else {
    const obj = await env.PHOTOS.get(key);
    if (!obj) throw new HttpError(404, "This piece of the recording was not received. It cannot be written down.");
    mime = obj.httpMetadata?.contentType ?? "audio/webm";
    data = toBase64(new Uint8Array(await obj.arrayBuffer()));
  }
  const [before] = await sql`select lines from recording_parts where recording_id = ${rec.id} and n < ${n} order by n desc limit 1`;
  const settings = await getSettings(sql);
  try {
    const out = parseJSON(textOf(await (await gemini(env, settings.chat_model, {
      systemInstruction: { parts: [{ text: `${RECORD_SYSTEM}\n\nCLINIC LIST: ${[settings.common_rx].flat().join(", ")}` }] },
      contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data } }, { text: `EARLIER: ${(before?.lines ?? []).map((l) => `${l.aside ? "[set aside] " : ""}${l.who}: ${l.text}`).join("\n").slice(-1500) || "(start of the appointment)"}\n\nWrite down this piece.` }] }],
      generationConfig: { responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" } },
    })).json()));
    const [p] = await sql`update recording_parts set status = 'written', error = null, lines = ${JSON.stringify(cleanLines(out?.lines))}::jsonb
      where recording_id = ${rec.id} and n = ${n} returning n, seconds, status, lines`;
    return json(p);
  } catch (e) {
    await sql`update recording_parts set status = 'failed', error = ${e.message} where recording_id = ${rec.id} and n = ${n}`;
    throw e;
  }
}

function parseAudio(audio) {
  const a = /^data:(audio\/(?:webm|mp4|ogg))(?:;[^;,]+)*;base64,([A-Za-z0-9+/=]+)$/.exec(String(audio ?? ""));
  if (!a) throw new HttpError(400, "This browser's recording format is not supported. Use Chrome or Edge.");
  if (a[2].length > MAX_PHOTO) throw new HttpError(413, "This piece of the recording is too long.");
  return { mime: a[1], data: a[2] };
}

// ---------- Photo from a phone, by QR code ----------
async function photoLinks(req, env, sql, token, m, what) {
  if (!token && m === "POST") {
    const t = [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, "0")).join("");
    await sql`insert into photo_links (token, patient_name, expires_at) values (${t}, ${String((await req.json()).patient_name ?? "").slice(0, 200)}, now() + interval '15 minutes')`;
    return json({ token: t });
  }
  if (!/^[0-9a-f]{32}$/.test(token ?? "")) throw new HttpError(404, "This link is not valid.");
  const [l] = await sql`select *, expires_at < now() as expired from photo_links where token = ${token}`;
  if (!l) throw new HttpError(404, "This link is not valid.");
  const status = l.used ? "used" : l.photo_key ? "sent" : l.expired ? "expired" : "waiting";
  if (!what && m === "GET") return json({ patient_name: l.patient_name, status });
  if (!what && m === "PUT") {
    if (status !== "waiting") throw new HttpError(410, status === "expired" ? "This link has expired. Press Done again on the laptop for a new code." : "A photo was already sent with this link.");
    const { mime, data } = parsePhoto((await req.json()).photo);
    await env.PHOTOS.put(`snap/${token}`, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { httpMetadata: { contentType: mime } });
    await sql`update photo_links set photo_key = ${`snap/${token}`} where token = ${token}`;
    return json({ ok: true });
  }
  if (what === "photo" && m === "GET") { // the laptop takes the photo, once
    if (status !== "sent") return json({ status });
    const obj = await env.PHOTOS.get(l.photo_key);
    await sql`update photo_links set used = true where token = ${token}`;
    if (!obj) throw new HttpError(404, "The photo was not found. Please send it again.");
    return json({ status, photo: `data:${obj.httpMetadata?.contentType ?? "image/jpeg"};base64,${toBase64(new Uint8Array(await obj.arrayBuffer()))}` });
  }
  throw new HttpError(404, "Not found");
}

async function saveVisit(sql, env, user, visitId, body) {
  const patientId = body.patient_id ? uuid(body.patient_id) : crypto.randomUUID();
  const patient = normalizePatient(body.patient);
  const visit = normalizeVisit(body.visit);
  let photoKey = null;
  if (body.photo) {
    const { mime, data } = parsePhoto(body.photo);
    await env.PHOTOS.put(visitId, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)), { httpMetadata: { contentType: mime } });
    photoKey = visitId;
  }
  const [before] = await sql`select * from visits where id = ${visitId}`;
  const [patientBefore] = await sql`select * from patients where id = ${patientId}`;
  const diff = diffRecord({ patient: patientBefore, visit: before }, { patient, visit });
  const [, [row]] = await sql.transaction([
    upsertPatient(sql, patientId, patient),
    visitUpsert(sql, visitId, patientId, visit, photoKey, user),
    sql`update messages set patient_id = ${patientId} where visit_id = ${visitId}`, // these follow a prescription moved to another patient
    sql`update changes set patient_id = ${patientId} where visit_id = ${visitId}`,
    ...logChanges(sql, diff.patient, patientId, null, user),
    ...logChanges(sql, diff.visit, patientId, visitId, user),
  ]);
  // A prescription moved off a patient by mistake leaves an empty record behind: remove it.
  if (before && before.patient_id !== patientId) await sql`delete from patients p where id = ${before.patient_id} and not exists (select 1 from visits where patient_id = p.id)`;
  return { patient_id: patientId, visit_id: row.id, seq: row.seq };
}

const logChanges = (sql, rows, patientId, visitId, user) => rows.map((c) => sql`
  insert into changes (id, patient_id, visit_id, field, old, new, saved_by) values (${crypto.randomUUID()}, ${patientId}, ${visitId}, ${c.field}, ${c.old}, ${c.new}, ${user})`);
const getChanges = (sql, patientId) => sql`select id, visit_id, field, old, new, saved_by, created_at from changes where patient_id = ${patientId} order by created_at desc limit 500`;

/** Saved patients this could be, likeliest first. SQL narrows to candidates; matchPatients decides. */
async function findMatches(sql, p) {
  const firstName = normName(p.name).split(" ").find((w) => w.length >= 3) ?? "";
  const candidates = await sql`
    select p.*, v.visit_date as last_visit, v.diagnosis as last_diagnosis from patients p
    left join lateral (select visit_date, diagnosis from visits where patient_id = p.id order by visit_date desc nulls last, created_at desc limit 1) v on true
    where (${normReg(p.reg_no)} <> '' and regexp_replace(lower(coalesce(reg_no, '')), '[\\s/.#-]', '', 'g') = ${normReg(p.reg_no)})
       or (${phone10(p.phone)} <> '' and right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = ${phone10(p.phone)})
       or (${firstName} <> '' and lower(name) like ${`%${firstName}%`})
    order by updated_at desc limit 100`;
  return matchPatients(p, candidates);
}

// shortcut: a restored backup gives patients new P- numbers; carry pno through if staff rely on the old ones.
const upsertPatient = (sql, id, p) => sql`
  insert into patients (id, name, age, sex, reg_no, phone, blood_group, address) values (${id}, ${p.name}, ${p.age}, ${p.sex}, ${p.reg_no}, ${p.phone}, ${p.blood_group}, ${p.address})
  on conflict (id) do update set name = excluded.name, age = excluded.age, sex = excluded.sex, reg_no = excluded.reg_no, phone = excluded.phone,
    blood_group = excluded.blood_group, address = excluded.address, updated_at = now()`;

// photo_key is kept when an edit sends none.
const visitUpsert = (sql, id, patientId, v, photoKey, user) => sql`
  insert into visits (id, patient_id, visit_date, weight, bsa, concomitant_disease, diagnosis, summary, rx, history, flags, legibility_issues, photo_key, saved_by)
  values (${id}, ${patientId}, ${v.visit_date}, ${v.weight}, ${v.bsa}, ${v.concomitant_disease}, ${v.diagnosis}, ${v.summary}, ${JSON.stringify(v.rx)}::jsonb, ${JSON.stringify(v.history)}::jsonb,
    ${JSON.stringify(v.flags)}::jsonb, ${JSON.stringify(v.legibility_issues)}::jsonb, ${photoKey}, ${user})
  on conflict (id) do update set patient_id = excluded.patient_id, visit_date = excluded.visit_date, weight = excluded.weight, bsa = excluded.bsa,
    concomitant_disease = excluded.concomitant_disease, diagnosis = excluded.diagnosis, summary = excluded.summary, rx = excluded.rx, history = excluded.history,
    flags = excluded.flags, legibility_issues = excluded.legibility_issues, photo_key = coalesce(excluded.photo_key, visits.photo_key),
    saved_by = excluded.saved_by, updated_at = now()
  returning id, seq`;

async function getSettings(sql) {
  const [row] = await sql`select data from settings where id = 1`;
  return { ...DEFAULT_SETTINGS, ...row?.data };
}

const FALLBACK_MODEL = "gemini-3.5-flash-lite";

async function gemini(env, model, body, stream = false) {
  if (!/^gemini-[\w.-]*flash[\w.-]*$/.test(model)) model = DEFAULT_SETTINGS.model; // cheap Flash models only
  const deadline = Date.now() + 45000;
  for (let attempt = 0; ; attempt++) {
    let r;
    // The deadline covers waiting for the answer to start, not a long streamed answer.
    const abort = new AbortController(), timer = setTimeout(() => abort.abort(), Math.max(1000, deadline - Date.now()));
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
    } catch (e) {
      if (e.name !== "AbortError") throw e;
      r = { status: 504, ok: false, statusText: "took too long" };
    } finally {
      clearTimeout(timer);
    }
    if (r.ok) return r;
    const busy = [429, 503, 504, 524].includes(r.status);
    // Busy is usually brief: retry after 2 s, 4 s while there is time; then try the fast model once.
    if (busy && Date.now() < deadline - 5000 && attempt < 2) { await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt)); continue; }
    if (busy && model !== FALLBACK_MODEL) return gemini(env, FALLBACK_MODEL, body, stream);
    let msg = r.statusText;
    try { msg = (await r.json()).error.message; } catch {}
    if (r.status === 429) throw new HttpError(429, /per day/i.test(msg) ? "The AI's free limit for today is used up. It resets at midnight Pacific time (early afternoon in Dhaka)." : "The AI's free limit per minute is reached. Wait a minute and try again.");
    throw new HttpError(502, `The AI could not read it (${r.status}: ${msg}). Please try again.`);
  }
}

function parsePhoto(photo) {
  const m = /^data:(image\/(?:jpeg|png|webp|heic|heif));base64,([A-Za-z0-9+/=]+)$/.exec(String(photo ?? ""));
  if (!m) throw new HttpError(400, "Send a JPEG, PNG, WebP or HEIC photo.");
  if (m[2].length > MAX_PHOTO) throw new HttpError(413, "Photo is over 10 MB.");
  return { mime: m[1], data: m[2] };
}

function uuid(s) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s))) throw new HttpError(400, "Bad id");
  return String(s);
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

/**
 * Streams the answer as JSON lines: {text}, {call: {name, args}}, then {id} of the saved message or {error}.
 * body: text; draft (the unsaved prescription on screen); log (earlier messages of a chat with no patient yet);
 * same (the user confirmed it is about this patient); review (number of a prescription just saved, to comment on).
 */
async function chat(sql, env, ctx, pid, body) {
  const settings = await getSettings(sql);
  const review = /^\d+$/.test(String(body.review ?? "")) ? `${settings.id_prefix}${body.review}` : null;
  let text = review ? REVIEW_PROMPT(review) : String(body.text ?? "").trim().slice(0, 4000);
  const scribe = body.scribe ? uuid(body.scribe) : null;
  let spoken = null; // a recorded appointment's words, without the instructions around them
  if (scribe) {
    const parts = await sql`select lines from recording_parts where recording_id = ${scribe} order by n`;
    const said = transcriptText(parts);
    if (!said) throw new HttpError(400, "Nothing about the patient was said in the recording.");
    spoken = said.slice(0, 60000);
    text = SCRIBE_PROMPT(spoken);
  }
  if (!text) throw new HttpError(400, "Type a message.");
  let record = "none yet: this is a new chat and the patient is not known", history = Array.isArray(body.log) ? body.log.slice(-30) : [], photoKey = null, saved = [], current = [], patient = null; // current = the medicines on the draft, else on the latest prescription
  if (pid) {
    [patient] = await sql`select * from patients where id = ${pid}`;
    if (!patient) throw new HttpError(404, "Patient not found");
    const [visits, changes, messages] = await Promise.all([
      sql`select * from visits where patient_id = ${pid} order by visit_date nulls last, created_at`,
      getChanges(sql, pid),
      sql`select role, text, data from messages where patient_id = ${pid} order by id desc limit 30`,
    ]);
    // A recording's message carries its conversation, so later questions can use what was said.
    const recs = await getRecordings(sql, pid);
    for (const h of messages) if (h.data?.recording) h.text = `(Recorded appointment)\n${transcriptText(recs.find((r) => r.id === h.data.recording)?.parts ?? [])}`.slice(0, 8000);
    record = JSON.stringify(chatRecord(patient, visits, settings.id_prefix, changes.slice(0, 100)));
    history = messages.reverse();
    saved = visits.flatMap((v) => v.rx.map((l) => l.text));
    current = (visits.filter((v) => v.rx.length).at(-1)?.rx ?? []).map((l) => l.text);
    // shortcut: the photo is sent only when the message mentions it; send it always if answers miss handwriting questions.
    if (!review && !scribe && /photo|picture|image|handwrit|ছবি/i.test(text)) photoKey = visits.filter((v) => v.photo_key).at(-1)?.photo_key;
  }
  const draft = body.draft ? `\n\nOPEN DRAFT:\n${JSON.stringify(chatRecord(normalizePatient(body.draft.patient), [{ ...normalizeVisit(body.draft.visit), seq: "draft" }], ""))}` : "";

  if (body.draft) saved.push(...(current = normalizeVisit(body.draft.visit).rx.map((l) => l.text)));
  const texts = (role) => history.filter((h) => h.role === role).map((h) => String(h.text ?? ""));
  const sources = { said: [...texts("user"), text], suggested: texts("model"), saved };

  // Gemini wants the conversation to start with the user and the two sides to take turns.
  const contents = [];
  for (const h of [...history, { role: "user", text }]) {
    const role = h.role === "user" ? "user" : "model";
    const note = h.data?.update ? ` (proposed change: ${{ saved: "saved", dismissed: "dismissed by the user" }[h.data.status] ?? "not saved"})` : "";
    const t = String(h.text ?? "").slice(0, 8000) + note;
    if (!t.trim() || (!contents.length && role === "model")) continue;
    if (contents.at(-1)?.role === role) contents.at(-1).parts[0].text += `\n\n${t}`;
    else contents.push({ role, parts: [{ text: t }] });
  }
  if (photoKey) {
    const obj = await env.PHOTOS.get(photoKey);
    if (obj) contents.at(-1).parts.unshift({ inline_data: { mime_type: obj.httpMetadata?.contentType ?? "image/jpeg", data: toBase64(new Uint8Array(await obj.arrayBuffer())) } });
  }
  const tools = review ? [] : pid && !body.same && !scribe ? [UPDATE_TOOL, OTHER_TOOL] : [UPDATE_TOOL];
  const r = await gemini(env, settings.chat_model, {
    systemInstruction: { parts: [{ text: `${CHAT_SYSTEM}\n\nToday is ${dmy(dayOf(Date.now()))}.\n\nRECORD:\n${record}${draft}` }] },
    contents,
    ...(tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
    generationConfig: { thinkingConfig: { thinkingLevel: "low" } },
  }, true);

  const { readable, writable } = new TransformStream();
  const out = writable.getWriter(), enc = new TextEncoder();
  const emit = (o) => out.write(enc.encode(`${JSON.stringify(o)}\n`)).catch(() => {}); // keep going if the page was closed
  ctx.waitUntil((async () => {
    let answer = "", buf = "", update = null, other = false;
    try {
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        const { texts, calls, rest } = takeSSE(buf + (done ? "\n" : value));
        buf = rest;
        for (const t of texts) if (t) { answer += t; await emit({ text: t }); }
        for (const c of calls) {
          if (c.name === "other_patient" && tools.includes(OTHER_TOOL)) other = true;
          else if (c.name === "update_record" && tools.length && !update) update = normalizeUpdate(c.args);
          else continue;
          if (c.name === "other_patient") await emit({ call: c });
        }
        if (done) break;
      }
    } catch (e) {
      const note = `\n\n(The answer was cut off: ${e.message})`;
      answer += note;
      await emit({ text: note });
    }
    // The model sometimes records another patient's details instead of saying so.
    // A recording made in the wrong patient's chat names someone else: same check, unless the doctor said it is this patient.
    if (update && patient && !other && (tools.includes(OTHER_TOOL) || (scribe && !body.same)) && !samePerson({ name: update.patient.name }, patient)) {
      other = true;
      await emit({ call: { name: "other_patient", args: update.patient } });
    }
    if (update && !other) { // sent once the answer is complete, after the doses are checked
      // The photographed prescription is the written one: the conversation adds what it lacks, never a second line for the same medicine.
      if (scribe && body.draft) Object.assign(update, { rx_remove: [], history_remove: [], rx_clear: false, rx_add: update.rx_add.filter((l) => { const n = medicineName(l); return !/^\s*adv/i.test(l) && !(n && current.some((c) => medicineName(c) === n)); }) });
      if (spoken) update.rx_add = update.rx_add.map((l) => dropUnsaidContinue(l, spoken));
      const checked = checkDoses(addMissedRemovals(update, spoken ?? text, current), sources);
      update = hasChanges(checked.update) ? checked.update : null;
      const note = [
        update && !answer.trim() && (body.draft || !pid ? "I've put this in the draft. Check it before you save." : "Here is the change. Check it before you save."),
        checked.ask.length && `What dose, how often and for how long: **${checked.ask.join(", ")}**? I'll add ${checked.ask.length > 1 ? "them" : "it"} once you tell me.`,
      ].filter(Boolean).map((t) => (answer.trim() ? `\n\n${t}` : t)).join("\n\n");
      if (note) { answer += note; await emit({ text: note }); }
      if (update) await emit({ call: { name: "update_record", args: update } });
    }
    try {
      // A message about another patient is not kept here: the page moves it to the right chat.
      if (pid && !other && answer.trim()) {
        if (!review && !scribe) await sql`insert into messages (patient_id, role, text) values (${pid}, 'user', ${text})`;
        // With a draft open the change goes into the draft, so there is no card to keep.
        const data = update && !body.draft ? JSON.stringify({ update }) : null;
        const [row] = await sql`insert into messages (patient_id, role, text, data) values (${pid}, 'model', ${answer.trim()}, ${data}::jsonb) returning id`;
        await emit({ id: row.id });
      }
    } catch (e) {
      console.error(e);
      await emit({ error: "This answer could not be kept in the conversation." });
    } finally {
      await out.close().catch(() => {});
    }
  })());
  return new Response(readable, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store" } });
}

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
