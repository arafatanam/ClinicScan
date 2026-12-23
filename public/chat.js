// The main screen: patient list, chat, and the open patient's details.
import { escapeHtml as esc, ageLabel, bsa, dmy, dayOf, renderMarkdown, samePerson, normalizeUpdate, touchesRx, applyUpdate, aiNote, missingDetails, transcriptText, fieldHistory, medicineHistory, FIELD_LABELS, PATIENT_FIELDS } from "./lib.js";
import { icon } from "./icons.js";
import { recordingHtml, renderRecBar, recActions, pauseRecording, recordingNow, leftOpen, keepOpen, forgetOpen } from "./record.js";
import { $, api, send, toast, settings, today, rxId, patientNo, sexSelect, blankEditor, fillFromSaved, findMatches, saveEd, printEd, shrink, asDataUrl, nonEmpty } from "./core.js";

// patient: null until a new chat is saved. draft: the one prescription on screen that is not saved. ask: "this is another patient, switch?"
// recs: recorded appointments by id. scribe: a finished recording waiting for its photo, then the scribe.
const fresh = () => ({ patient: null, visits: [], changes: [], log: [], recs: {}, scribe: null, draft: null, ask: null, reading: null, busy: false, isNew: false });
let C = fresh();
let carry = null; // what moves along when the chat switches: {draft, log, photo, reading, text, isNew, review, scribe}

export const chat = () => C;

export const currentDraft = () => C.draft;
export const chatPatientId = () => C.patient?.id ?? null;
export const chatUnsaved = () => !!(C.draft || C.ask || C.reading || (!C.patient && C.log.length));

const who = (p) => `${p.name || "Unnamed"}${p.pno ? `, ${patientNo(p.pno)}` : ""}`;
const about = (p) => [patientNo(p.pno), ageLabel(p.age, p.sex), p.reg_no && `ID ${p.reg_no}`, p.phone].filter(Boolean).join(" · ");
const href = (id) => (id ? `#/p/${id}` : "#/");

/** Opens a chat, taking `bring` along. */
function go(id, bring = null) {
  carry = bring ?? {};
  if ((location.hash || "#/") === href(id)) openChat(id).catch((e) => toast(e.message, true));
  else location.hash = href(id);
}

export async function openChat(id) {
  const c = carry;
  carry = null;
  dropVoice();
  // Coming back from the form or Settings: carry on where it was.
  if (!c && chatPatientId() === (id ?? null) && (chatUnsaved() || recordingNow()?.chat === C)) {
    if (C.draft) await findMatches(C.draft).catch((e) => toast(e.message, true));
    if (id) await loadRecord(C);
    return render();
  }
  if (recordingNow()?.state === "recording") { pauseRecording(); toast("The recording is paused. Resume it in its chat."); }
  const me = (C = { ...fresh(), isNew: !!c?.isNew });
  if (id) {
    $("chat-log").innerHTML = `<p class="muted">Loading…</p>`;
    if (c?.log?.length) await keepMessages(id, c.log);
    await Promise.all([loadRecord(me, id), api(`chat?patient=${id}`).then((log) => (me.log = log))]);
  } else if (c?.log) me.log = c.log;
  else if (!c) await leftOpen(me);
  if (c?.scribe && !me.recs[c.scribe]) me.recs[c.scribe] = await api(`recordings/${c.scribe}`);
  me.scribe = c?.scribe ?? null;
  if (me !== C) return; // another chat was opened meanwhile
  if (c?.draft) { me.draft = c.draft; if (me.patient) fillFromSaved(me.draft, me.patient); }
  render();
  loadPeople();
  if (c?.reading) await usePhoto(c.photo, c.reading, [], true);
  else if (me.scribe) await runScribe(me.scribe);
  if (c?.text) await say(c.text, { same: true, heard: c.heard });
  if (c?.review) await say("", { review: c.review });
}

async function loadRecord(chat, id = chat.patient.id) {
  const { patient, visits, changes, recordings } = await api(`patients/${id}`);
  Object.assign(chat, { patient, visits, changes, recs: { ...chat.recs, ...Object.fromEntries(recordings.map((r) => [r.id, r])) } });
}
const keepMessages = (id, log) => api(`messages?patient=${id}`, { method: "POST", body: { messages: log.filter((m) => m.text && !m.failed).map(({ role, text, data, visit_id }) => ({ role, text, data, visit_id })) } });

function newChat() {
  if (chatUnsaved() && !confirm("Start a new chat? What is not saved here will be lost.")) return;
  if (!C.patient) forgetOpen(); // an unsaved chat's recording is left behind with it
  go(null);
}

// ---------- Patient list ----------
let people = [];
async function loadPeople() {
  try { people = await api(`patients?q=${encodeURIComponent($("search").value.trim())}`); } catch (e) { return toast(e.message, true); }
  renderPeople();
}
function renderPeople() {
  $("people-list").innerHTML = people.map((p) => `
    <a class="person ${p.id === chatPatientId() ? "on" : ""}" href="${href(p.id)}" ${p.id === chatPatientId() ? `aria-current="page"` : ""}>
      <span class="name">${esc(p.name || "Unnamed")}</span>
      <span class="muted small">${esc([patientNo(p.pno), ageLabel(p.age, p.sex)].filter(Boolean).join(" · "))}</span>
      <span class="muted small clip">${esc([dmy(p.visit_date), p.diagnosis].filter(Boolean).join(" · "))}</span>
    </a>`).join("") || `<p class="muted small pad">${$("search").value.trim() ? "No patient matches that search." : "No patients yet."}</p>`;
}

// ---------- Chat ----------
function render() {
  renderPeople();
  renderDetails();
  $("chat-name").innerHTML = C.patient ? `<strong>${esc(C.patient.name || "Unnamed")}</strong> <span class="muted small">${esc(about(C.patient))}</span>` : `<strong>New chat</strong>`;
  $("nav-details").hidden = !C.patient;
  $("chat-q").placeholder = C.patient ? `Message about ${C.patient.name || "this patient"}` : "Type or say the patient's details";
  renderLog(); // last: the title and the message box set how tall the chat is, and it scrolls to its end
}

export function renderLog() {
  renderRecBar();
  const log = $("chat-log");
  log.innerHTML = C.log.map(messageHtml).join("")
    + (C.log.length || C.draft || C.ask || C.reading ? "" : C.patient ? emptyPatient() : emptyNew())
    + (C.reading ? `<div class="msg user photo-msg"><img src="${esc(C.reading)}" alt="Prescription photo" /></div><div class="msg model"><p class="muted"><span class="spinner"></span>Reading the prescription…</p></div>` : "")
    + (C.ask ? askHtml() : "") + (C.draft ? draftHtml() : "");
  log.scrollTop = log.scrollHeight;
}

const emptyNew = () => `<div class="hello"><h1>Take a picture, discuss, print.</h1>
  <p class="muted">Photograph a prescription, or type or say the patient's details below.</p>
  <button class="btn primary big" data-do="photo">${icon("camera")}Photograph a prescription</button></div>`;
const emptyPatient = () => `<div class="suggest"><p class="muted">Ask anything about this patient, or tell me what has changed.</p>${["Case summary", "What should I check next?", "Make today's prescription"].map((s) => `<button class="tag" data-say="${esc(s)}">${esc(s)}</button>`).join("")}</div>`;

function messageHtml(m, i) {
  if (m.data?.recording) return recordingHtml(C.recs[m.data.recording]);
  if (m.role === "user") return `<div class="msg user">${esc(m.text)}</div>`;
  const body = m.failed ? `<p class="error-text">${esc(m.text)}</p>` : m.text ? renderMarkdown(m.text) : `<span class="typing"><i></i><i></i><i></i></span>`;
  return `<div class="msg model">${body}</div>${m.data?.update ? updateHtml(m, i) : ""}${m.data?.visit ? `<div class="card slim">${icon("check")}<span>${esc(rxId(m.data.seq))}</span><a class="btn small" href="#/v/${esc(m.data.visit)}">Open</a><button class="btn small" data-do="print-visit" data-id="${esc(m.data.visit)}">${icon("printer")}Print</button></div>` : ""}`;
}

const rowHtml = (r) => {
  const label = FIELD_LABELS[r.field] ?? r.field, unit = r.field === "weight" ? " kg" : "";
  if (r.field === "rx" || r.field === "history") return `<li>${r.new ? `<b class="add">+ Add</b> ${esc(r.new)}` : `<b class="del">− Remove</b> <s>${esc(r.old)}</s>`}</li>`;
  return `<li><span class="muted">${esc(label)}</span> ${r.old ? `<s>${esc(r.old)}${unit}</s> → ` : ""}<strong>${esc(r.new)}${unit}</strong></li>`;
};
const missedHtml = (list) => (list?.length ? `<p class="warn-text">${icon("alert")}Not found, so not removed: ${esc(list.join(", "))}</p>` : "");

function updateHtml(m, i) {
  const { update, status, rows: saved } = m.data;
  if (status === "dismissed") return `<div class="card done"><p class="muted small">Change dismissed</p></div>`;
  if (status === "saved" && !saved?.length) return ""; // a prescription: its own line follows
  if (C.draft?.msg === m) return ""; // shown as the open draft
  if (status === "saved") return `<div class="card done"><p class="muted small">${icon("check")}Saved</p><ul class="rows">${saved.map(rowHtml).join("")}</ul></div>`;
  const u = normalizeUpdate(update);
  if (touchesRx(u) || u.correct) return C.draft ? "" : `<div class="card"><p>This prescription change was not saved.</p><div class="row"><button class="btn primary small" data-do="reopen" data-i="${i}">Open it</button><button class="btn small" data-do="dismiss" data-i="${i}">Dismiss</button></div></div>`;
  const { rows, missed } = applyUpdate(target(), u);
  if (!rows.length) return missed.length ? `<div class="card">${missedHtml(missed)}</div>` : `<div class="card done"><p class="muted small">Already in the record</p></div>`;
  return `<div class="card"><ul class="rows">${rows.map(rowHtml).join("")}</ul>${missedHtml(missed)}
    <div class="row"><button class="btn primary" data-do="save-update" data-i="${i}">${icon("check")}Save to ${esc(who(C.patient))}</button><button class="btn" data-do="dismiss" data-i="${i}">Dismiss</button></div></div>`;
}

const candidates = (ms, act) => `<div class="cands">${ms.map((m, i) => `<button class="pick" data-do="${act}" data-i="${i}">
    <span class="pick-name">${esc(m.patient.name || "Unnamed")}</span><span class="muted small">${esc(about(m.patient))}</span>
    <span class="muted small">Same ${esc(m.by)}${m.patient.last_visit ? ` · last visit ${esc(dmy(m.patient.last_visit))}` : ""}${m.patient.last_diagnosis ? ` · ${esc(m.patient.last_diagnosis)}` : ""}</span></button>`).join("")}</div>`;

/** A photo or message in this chat is about someone else. */
function askHtml() {
  const { who: w, matches: ms, photo } = C.ask, name = esc(w.name || "another patient"), here = esc(C.patient.name || "this patient");
  const stay = `<button class="btn" data-do="switch-stay">No, this is ${here}</button>`;
  return `${photo ? `<div class="msg user photo-msg"><img src="${esc(photo)}" alt="Prescription photo" /></div>` : C.ask.scribe ? "" : `<div class="msg user">${esc(C.ask.text)}</div>`}
  <div class="card ask">${icon("user")}<div>
    <p><strong>${C.ask.scribe ? `The recording is not about ${here}.` : `This is not ${here}.`}</strong> ${!ms.length ? `${name} looks like a new patient. Move to a new chat?` : ms.length === 1 ? `${esc(who(ms[0].patient))} is already on record. Switch to their chat?` : `${name} might already be in our records. Who is it?`}</p>
    ${ms.length > 1 ? candidates(ms, "switch-to") : ms.length ? `<p class="muted small">${esc(about(ms[0].patient))}${ms[0].patient.last_visit ? ` · last visit ${esc(dmy(ms[0].patient.last_visit))}` : ""}</p>` : ""}
    <div class="row">${ms.length === 1 ? `<button class="btn primary" data-do="switch-to" data-i="0">Yes, switch</button>` : ""}
      <button class="btn ${ms.length ? "" : "primary"}" data-do="switch-new">${!ms.length ? "Yes, new chat" : ms.length > 1 ? "New patient with the same name" : "New patient"}</button>${stay}</div></div></div>`;
}

const unanswered = (d) => !d.patient_id && !d.answered && d.matches?.length;
const lineHtml = (key) => (l, i) => `<li class="${l.conf < 0.6 || l.ai ? "unsure" : ""}">${esc(l.text)}
  ${l.ai ? `<span class="alts">${aiNote(l)} <button class="link" data-do="confirm-ai" data-i="${i}">Confirm</button> <button class="link" data-do="drop-ai" data-i="${i}">Remove</button></span>` : ""}
  ${l.conf < 0.6 ? `<span class="alts">Hard to read, please check.${(l.alt ?? []).map((a) => ` <button class="link" data-do="alt" data-key="${key}" data-i="${i}" data-text="${esc(a)}">Use “${esc(a)}”</button>`).join("")}</span>` : ""}</li>`;

function draftHtml() {
  const d = C.draft, p = d.patient, v = d.visit, ms = d.matches ?? [], photo = d.photo ?? (d.photo_key ? `/api/photos/${d.photo_key}` : null);
  const notes = [...(v.flags ?? []).map((f) => f.message), ...(v.legibility_issues ?? [])];
  const question = !unanswered(d) ? "" : `<div class="ask">${icon("user")}<div>
    <p><strong>${ms.length === 1 ? `Is this the same patient as ${esc(who(ms[0].patient))}?` : "This patient might already be in our records. Who is it?"}</strong></p>
    ${ms.length === 1 ? `<p class="muted small">${esc(about(ms[0].patient))} · same ${esc(ms[0].by)}${ms[0].patient.last_visit ? ` · last visit ${esc(dmy(ms[0].patient.last_visit))}` : ""}${ms[0].patient.last_diagnosis ? ` · ${esc(ms[0].patient.last_diagnosis)}` : ""}</p>` : candidates(ms, "same-yes")}
    <div class="row">${ms.length === 1 ? `<button class="btn primary" data-do="same-yes" data-i="0">Yes</button>` : ""}<button class="btn" data-do="same-new">${ms.length === 1 ? "New patient" : "New patient with the same name"}</button></div></div></div>`;
  const to = d.patient_id ? who(d.saved_patient ?? p) : unanswered(d) ? "" : "a new patient";
  return `<div class="card draft">
    <div class="card-head"><h3>${d.photo ? "What I read" : "Prescription"}</h3><span class="muted small">${d.visit_id ? esc(rxId(d.seq)) : "Not saved"}</span></div>
    ${question}
    <div class="draft-top">${photo ? `<a href="${esc(photo)}" target="_blank" rel="noopener" title="Open full size"><img src="${esc(photo)}" alt="Prescription photo" /></a>` : ""}
      <dl>${[["Name", p.name || "Not given"], ["Age", ageLabel(p.age, p.sex)], ["Patient ID", p.reg_no], ["Mobile", p.phone], ["Blood group", p.blood_group], ["Address", p.address], ["Date", dmy(v.visit_date)], ["Weight", v.weight ? `${v.weight} kg${bsa(v.weight) ? ` · BSA ${bsa(v.weight)}` : ""}` : "Not given"], ["Also has", v.concomitant_disease], ["Diagnosis", v.diagnosis]].filter(([, x]) => x).map(([k, x]) => `<div><dt>${k}</dt><dd>${esc(x)}</dd></div>`).join("")}</dl></div>
    ${d.carried?.length ? `<p class="muted small">Started from the last prescription. <button class="link" data-do="rx-empty">Start empty instead</button></p>` : ""}
    <h4>Rx</h4>${v.rx.length ? `<ol>${v.rx.map(lineHtml("rx")).join("")}</ol>` : `<p class="muted small">No medicines yet. Tell me what to add.</p>`}
    ${v.history.length ? `<h4>History</h4><ul>${v.history.map(lineHtml("history")).join("")}</ul>` : ""}
    ${notes.length ? `<div class="note warn">${icon("alert")}<div>${notes.map((n) => `<p>${esc(n)}</p>`).join("")}</div></div>` : ""}
    ${missedHtml(d.missed)}
    ${redHtml(d)}
    <div class="row">
      <button class="btn primary" data-do="save-draft" ${unanswered(d) ? "disabled" : ""}>${icon("check")}Save${to ? ` to ${esc(to)}` : ""}</button>
      <button class="btn" data-do="print-draft" ${unanswered(d) ? "disabled" : ""}>${icon("printer")}Print</button>
      <a class="btn" href="#/new">${icon("pen")}Edit</a>
      <button class="btn ghost danger" data-do="discard">Discard</button></div>
  </div>`;
}

// ---------- Talking to the AI ----------
async function say(text, { same = false, review = null, heard = false, scribe = null } = {}) {
  const me = C;
  if ((!text && !review && !scribe) || me.busy) return;
  me.busy = true;
  me.ask = null;
  const log = me.log.filter((m) => m.text && !m.failed).map(({ role, text: t, data }) => ({ role, text: data?.recording ? `(Recorded appointment)\n${transcriptText(me.recs[data.recording]?.parts ?? [])}` : t, data }));
  const out = { role: "model", text: "" };
  const mine = { role: "user", text };
  me.log.push(...(review || scribe ? [out] : [mine, out]));
  renderLog();
  const bubble = [...$("chat-log").querySelectorAll(".msg.model")].at(-1);
  let update = null, other = null;
  try {
    const r = await send(`chat${me.patient ? `?patient=${me.patient.id}` : ""}`, "POST", { text, same, review: review ?? undefined, scribe: scribe ?? undefined, draft: me.draft ? { patient: me.draft.patient, visit: me.draft.visit } : undefined, log: me.patient ? undefined : log });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Error ${r.status}`);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    for (let buf = "", done = false, value; !done; ) {
      ({ value, done } = await reader.read());
      const lines = (buf + (value ?? "")).split("\n");
      buf = lines.pop();
      for (const l of lines.filter(Boolean).map((x) => JSON.parse(x))) {
        if (l.text) { out.text += l.text; if (me === C) { bubble.innerHTML = renderMarkdown(out.text); bubble.scrollIntoView({ block: "end" }); } }
        if (l.call?.name === "other_patient") other = l.call.args;
        else if (l.call) update = normalizeUpdate(l.call.args);
        if (l.id) out.id = l.id;
        if (l.error && me === C) toast(l.error, true);
      }
    }
    if (!out.text && !other) Object.assign(out, { text: "No answer came back. Please ask again.", failed: true });
  } catch (e) {
    Object.assign(out, { text: e.message, failed: true });
    if (me === C && !review && !scribe && !$("chat-q").value) { $("chat-q").value = text; spoken = heard; mine.failed = true; } // nothing typed is lost
  } finally {
    me.busy = false;
  }
  if (me !== C) return; // the user moved on; the answer is kept in that patient's chat
  try {
    if (other) {
      me.log = me.log.filter((m) => m !== out && m !== mine);
      const { matches } = await api("match", { method: "POST", body: other });
      me.ask = { who: other, matches: matches.filter((m) => m.patient.id !== me.patient.id), text, heard, scribe };
      if (scribe) me.scribe = scribe; // moves along with the recording if the doctor switches
    } else if (update) await takeUpdate(update, out, heard, !!scribe);
  } catch (e) { toast(e.message, true); }
  if (me !== C) return;
  renderLog();
  // An answer sits above the open prescription: show the answer unless the prescription changed.
  if (me.draft && !update) [...$("chat-log").querySelectorAll(".msg.model")].at(-1)?.scrollIntoView({ block: "start" });
}

async function takeUpdate(u, m, heard = false, scribe = false) {
  if (scribe) u = { ...u, rx_ai: [] }; // from the recording, so marked as heard: names can sound alike
  if (!C.draft && C.patient && !touchesRx(u) && !u.correct && !scribe) { m.data = { update: u }; return; } // a small card of its own
  if (!C.draft) {
    if (C.patient) {
      startDraft(u.correct);
      if (m?.id) { m.data = { update: u, heard }; C.draft.msg = m; if (heard) await keepStatus(m); } // still marked after a reload
    } else C.draft = { ...blankEditor(), inChat: true };
  }
  const d = C.draft, r = applyUpdate(d, u, heard);
  Object.assign(d, { patient: r.patient, visit: r.visit, missed: r.missed, dirty: true, ...(scribe ? { conflicts: u.conflicts } : {}) });
  await nameCheck(d);
}
/** Who a new patient's draft could be. After "New patient" the first answer is already known. */
async function nameCheck(d) {
  if (d.patient_id || !(d.patient.name || d.patient.reg_no || d.patient.phone)) return;
  await findMatches(d);
  if (C.isNew) { d.answered = true; C.isNew = false; }
}

// ---------- Today's visit ----------
const clone = (x) => structuredClone(x ?? []);
const toEd = (v) => ({ visit_id: v.id, seq: v.seq, patient_id: C.patient.id, saved_patient: C.patient, photo: null, photo_key: v.photo_key, patient: patientFields(), visit: { ...structuredClone(v), visit_date: v.visit_date ?? "" } });
const patientFields = () => Object.fromEntries(PATIENT_FIELDS.map((k) => [k, C.patient[k] ?? ""]));
const latest = (k) => C.visits.find((v) => (Array.isArray(v[k]) ? v[k].length : v[k]))?.[k];
/** Where a change told in the chat goes: today's visit, or a new one that carries on the last values. */
function target() {
  const t = C.visits.find((v) => v.visit_date === today());
  if (t) return toEd(t);
  const ed = blankEditor(C.patient);
  Object.assign(ed.visit, { weight: latest("weight") ?? "", diagnosis: latest("diagnosis") ?? "", concomitant_disease: latest("concomitant_disease") ?? "" });
  return Object.assign(ed, { saved_patient: C.patient });
}
/** Opens a prescription to work on: the one being corrected, or today's starting from the last medicines. */
function startDraft(correct) {
  const old = correct && C.visits.find((v) => String(v.seq) === /\d+$/.exec(correct)?.[0]);
  const d = old ? toEd(old) : C.patient ? target() : blankEditor();
  if (!old && C.patient && !d.visit.rx.length) {
    d.visit.rx = clone(latest("rx"));
    if (!d.visit.history.length) d.visit.history = clone(latest("history"));
    d.carried = d.visit.rx.map((l) => l.text);
  }
  C.draft = Object.assign(d, { inChat: true, dirty: true });
}

async function saveUpdate(m) {
  await loadRecord(C); // someone else may have changed it since
  const u = normalizeUpdate(m.data.update), ed = target(), r = applyUpdate(ed, u);
  if (r.rows.every((x) => PATIENT_FIELDS.includes(x.field))) await api(`patients/${C.patient.id}`, { method: "PATCH", body: r.patient });
  else await saveEd({ ...ed, patient: r.patient, visit: r.visit });
  m.data = { update: u, status: "saved", rows: r.rows };
  await Promise.all([loadRecord(C), keepStatus(m)]);
  toast("Saved");
  loadPeople();
}
const keepStatus = (m) => (m.id ? api(`messages/${m.id}`, { method: "PATCH", body: { data: m.data } }) : null);

async function saveDraft(print) {
  const d = C.draft;
  if (!d.patient.name) return toast("Add the patient's name first. You can type it here.", true);
  if (d.visit.rx.some((l) => l.ai)) return toast("Confirm or remove the medicines marked yellow first.", true);
  await nameCheck(d);
  if (unanswered(d)) return toast("First choose: is this a saved patient or a new one?", true);
  const isNew = !d.visit_id, r = await saveEd(d);
  toast("Saved");
  if (print) printEd(d);
  await draftSaved(d, r, isNew);
}

/** Keeps the conversation with the patient it was saved to, and lets the AI comment on a new scan. */
export async function draftSaved(d, r, isNew = true) {
  const log = C.patient ? [] : C.log;
  const note = { role: "model", text: `${isNew ? "Saved" : "Updated"} ${rxId(r.seq)} (${dmy(d.visit.visit_date) || "no date"}).`, visit_id: r.visit_id, data: { visit: r.visit_id, seq: r.seq } };
  C.draft = null;
  try {
    if (d.msg) { d.msg.data = { update: d.msg.data.update, status: "saved" }; await keepStatus(d.msg); }
    await keepMessages(r.patient_id, [...log, note]);
  } catch (e) { toast(`The prescription is saved, but the conversation is not: ${e.message}`, true); }
  go(r.patient_id, { review: d.photo ? r.seq : null });
}

// ---------- Photos ----------
$("photo-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (file) await readPhoto(await shrink(file).catch(() => null));
});
$("photo-input").addEventListener("cancel", () => { if (C.scribe) runScribe(C.scribe); }); // no photo after Done after all

/** Reads a prescription photo into the chat: from this device, or from a phone by QR code. */
export async function readPhoto(photo) {
  const me = C;
  try {
    if (!photo) throw new Error("This photo could not be opened.");
    me.ask = null;
    me.reading = photo;
    renderLog();
    const { reading, matches } = await api("read", { method: "POST", body: { photo } });
    me.reading = null;
    if (me === C) await usePhoto(photo, reading, matches);
  } catch (err) {
    me.reading = null;
    if (me !== C) return;
    me.log.push({ role: "model", text: `${err.message} Take the photo again when ready.`, failed: true });
    renderLog();
    if (me.scribe) await runScribe(me.scribe); // the conversation is still written up
  }
}

/** After a recorded appointment: the AI goes through the conversation as the doctor's scribe. */
export async function runScribe(id) {
  C.scribe = null;
  const rec = C.recs[id];
  if (rec && !rec.parts.some((p) => p.lines.some((l) => !l.aside))) return toast("Nothing about the patient was said in the recording.", true);
  await say("", { scribe: id, heard: true });
}

/** Crucial details still missing, and where the conversation and the photo disagree: reminders in red. */
function redHtml(d) {
  const items = [...missingDetails(d.patient, d.visit), ...(d.conflicts ?? []).map((c) => `Check: ${c}`)];
  return items.length ? `<div class="red-list" role="note"><p>${icon("alert")}<strong>Missing or to check</strong></p><ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>` : "";
}

async function usePhoto(photo, reading, matches, sure = false) {
  if (C.patient && !sure && !samePerson(reading.patient, C.patient)) {
    C.ask = { who: reading.patient, matches: matches.filter((m) => m.patient.id !== C.patient.id), photo, reading };
    return renderLog();
  }
  const d = { ...blankEditor(), inChat: true, photo, dirty: true };
  Object.assign(d.patient, nonEmpty(reading.patient));
  const { patient, ...visit } = reading;
  Object.assign(d.visit, nonEmpty(visit), { visit_date: reading.visit_date || today() });
  if (C.patient) fillFromSaved(d, C.patient);
  C.draft = d;
  await nameCheck(d);
  renderLog();
  if (C.scribe) await runScribe(C.scribe);
}

// ---------- Voice messages ----------
// Speech becomes text in the message box, then goes the same way as typing, with the same checks before anything is saved.
const MAX_SECONDS = 180;
let spoken = false; // the text in the message box came from a voice message: medicines in it need confirming
let voice = null; // {state: "asking" | "recording" | "writing" | "failed", recorder, chunks, seconds, timer, send, audio}

function dropVoice() {
  const v = voice;
  voice = null;
  stopMic(v);
  renderVoice();
}
function stopMic(v) {
  clearInterval(v?.timer);
  if (v?.recorder?.state === "recording") v.recorder.stop();
  v?.recorder?.stream.getTracks().forEach((t) => t.stop());
}
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function renderVoice() {
  $("chat-form").classList.toggle("voice", !!voice);
  $("voice").hidden = !voice;
  if (!voice) return ($("voice").innerHTML = "");
  const cancel = `<button type="button" class="btn icon-only" data-voice="cancel" aria-label="Cancel voice message">${icon("x")}</button>`;
  $("voice").innerHTML = voice.state === "recording" ? `${cancel}<p><span class="rec-dot"></span><span class="rec-word">Listening</span> <span id="voice-time" class="muted" aria-hidden="true">0:00</span></p>
      <button type="button" class="btn" data-voice="text">${icon("check")}Done</button><button type="button" class="btn primary icon-only" data-voice="send" aria-label="Send voice message">${icon("send")}</button>`
    : voice.state === "writing" ? `${cancel}<p class="muted"><span><span class="spinner"></span>Writing it down…</span></p>`
    : `${cancel}<p class="error-text small">${esc(voice.error)}</p><button type="button" class="btn" data-voice="retry">Try again</button>`;
}

async function startVoice() {
  if (voice) return;
  if (recordingNow()) return toast("The appointment is being recorded. Pause or finish it first.", true);
  if (C.busy || C.reading) return toast("One moment, still working on the last one.", true);
  const type = ["audio/webm;codecs=opus", "audio/mp4"].find((t) => window.MediaRecorder?.isTypeSupported(t)); // iPhones record mp4
  if (!navigator.mediaDevices || !type) return toast("This browser can't record. Open the app in Chrome or Safari.", true);
  const v = (voice = { state: "asking", chunks: [], seconds: 0 });
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    if (voice === v) voice = null;
    return toast(e.name === "NotAllowedError" ? "The microphone is blocked. Allow it for this site in the browser's settings." : "No microphone was found.", true);
  }
  if (voice !== v) return stream.getTracks().forEach((t) => t.stop()); // moved on while the browser was asking
  v.recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32000 });
  v.recorder.ondataavailable = (e) => v.chunks.push(e.data);
  v.recorder.onstop = () => { stopMic(v); if (voice === v) writeDown(v); }; // also when the phone takes the microphone away, e.g. for a call
  v.recorder.start();
  v.state = "recording";
  v.timer = setInterval(() => { $("voice-time").textContent = clock(++v.seconds); if (v.seconds >= MAX_SECONDS) v.recorder.stop(); }, 1000);
  renderVoice();
}

async function writeDown(v) {
  v.state = "writing";
  renderVoice();
  let text;
  try {
    v.audio ??= await asDataUrl(new Blob(v.chunks, { type: v.recorder.mimeType }));
    ({ text } = await api("voice", { method: "POST", body: { audio: v.audio } }));
  } catch (e) {
    Object.assign(v, { state: "failed", error: e.message }); // the recording is kept for another try
    if (voice === v) renderVoice();
    return;
  }
  if (voice !== v) return;
  dropVoice();
  if (!text) return toast("I didn't hear anything. Please try again.", true);
  $("chat-q").value = text;
  spoken = true;
  if (text.includes("[unclear]")) toast("Part of it was unclear. Correct it, then send.", true);
  else if (v.send) return $("chat-form").requestSubmit();
  $("chat-q").focus();
}

$("mic-btn").addEventListener("click", startVoice);
$("voice").addEventListener("click", (e) => {
  const act = e.target.closest("[data-voice]")?.dataset.voice;
  if (act === "cancel") dropVoice();
  else if (act === "retry") writeDown(voice);
  else if (act) { voice.send = act === "send"; voice.recorder.stop(); }
});
window.addEventListener("hashchange", dropVoice); // never keep listening on another page

// ---------- Details ----------
function renderDetails() {
  const box = $("details"), p = C.patient;
  if (!p) return (box.innerHTML = `<p class="muted pad">The patient's details appear here once you open or save a patient.</p>`);
  const unit = { weight: " kg" };
  const fact = (k) => {
    const h = fieldHistory(k, p, C.visits, C.changes);
    if (!h.length) return "";
    const val = `<span class="muted">${FIELD_LABELS[k]}</span><span>${esc(h[0].value)}${unit[k] ?? ""}${k === "weight" && bsa(h[0].value) ? ` <span class="muted">· BSA ${bsa(h[0].value)}</span>` : ""}</span>`;
    return h.length === 1 ? `<div class="fact">${val}</div>` : `<details class="fact"><summary>${val}<span class="count">${h.length - 1} earlier</span></summary><ul>${h.map((e) => `<li><span>${esc(e.value)}${unit[k] ?? ""}</span><span class="muted">${e.date ? `${e.until ? "until " : ""}${esc(dmy(e.date))}` : ""}</span></li>`).join("")}</ul></details>`;
  };
  const rx = C.visits.find((v) => v.rx?.length);
  const seen = new Set(), findings = C.visits.flatMap((v) => (v.history ?? []).map((l) => ({ text: l.text, date: v.visit_date }))).reverse().filter((l) => !seen.has(l.text) && seen.add(l.text)).reverse();
  const past = (list, title) => (list.length ? `<details class="fact"><summary><span class="muted">${title}</span><span class="count">${list.length}</span></summary><ul>${list.map((c) => `<li><span>${c.new ? "+ " : "− "}${esc(c.new ?? c.old)}</span><span class="muted">${esc(dmy(c.date))}</span></li>`).join("")}</ul></details>` : "");
  const field = (k, type = "text") => `<label>${FIELD_LABELS[k]}<input data-pf="${k}" type="${type}" value="${esc(p[k] ?? "")}" /></label>`;
  box.innerHTML = `
    <h2>${esc(p.name || "Unnamed")}</h2><p class="muted small">${esc(patientNo(p.pno))}</p>
    ${["diagnosis", "weight", "concomitant_disease", "age", "sex", "reg_no", "phone", "blood_group", "address", "name"].filter((k) => k !== "name" || C.changes.some((c) => c.field === "name")).map(fact).join("")}
    <h3>Current medicines</h3>
    ${rx ? `<p class="muted small">${esc([rxId(rx.seq), dmy(rx.visit_date)].filter(Boolean).join(" · "))}</p><ol class="plain">${rx.rx.map((l) => `<li>${esc(l.text)}</li>`).join("")}</ol>` : `<p class="muted small">None yet.</p>`}
    ${past(medicineHistory(C.visits, C.changes), "Started (+) and stopped (−)")}
    <h3>History and tests</h3>
    ${findings.length ? `<ul class="plain">${findings.map((l) => `<li>${esc(l.text)} <span class="muted small">${esc(dmy(l.date))}</span></li>`).join("")}</ul>` : `<p class="muted small">None yet.</p>`}
    ${past(C.changes.filter((c) => c.field === "history").map((c) => ({ ...c, date: dayOf(c.created_at) })), "Edited lines")}
    <h3>Visits <span class="muted">${C.visits.length}</span></h3>
    ${C.visits.map((v) => `<a class="visit" href="#/v/${v.id}">${v.photo_key ? `<img src="/api/photos/${v.photo_key}" alt="" loading="lazy" />` : `<span class="noimg">${icon("pen")}</span>`}
      <span><span class="vdate">${esc(dmy(v.visit_date) || "No date")}</span> <span class="muted small">${esc(rxId(v.seq))}</span><br /><span class="small">${esc(v.summary || v.diagnosis || "")}</span></span></a>`).join("")}
    <details class="edit"><summary>Edit details</summary>
      <form id="patient-form" class="grid"><div class="wide">${field("name")}</div>${field("age")}<label>Sex${sexSelect(p.sex, "data-pf")}</label>${field("reg_no")}${field("phone", "tel")}${field("blood_group")}<div class="wide">${field("address")}</div>
        <div class="wide row"><button class="btn primary" type="submit">${icon("check")}Save details</button></div></form>
      <div class="row"><button class="btn ghost small" data-do="clear-chat">Clear conversation</button><button class="btn ghost small danger" data-do="del-patient">${icon("trash")}Delete patient</button></div>
    </details>`;
}
$("details").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = Object.fromEntries([...e.target.querySelectorAll("[data-pf]")].map((i) => [i.dataset.pf, i.value]));
  try {
    await api(`patients/${C.patient.id}`, { method: "PATCH", body });
    await loadRecord(C);
    if (C.draft?.patient_id === C.patient.id) C.draft.patient = patientFields();
    toast("Saved");
    render();
    loadPeople();
  } catch (err) { toast(err.message, true); }
});

// ---------- Events ----------
// The photo after Done was someone else's: the recording goes along with it, and the scribe runs there.
const moveRecording = () => (C.scribe ? { scribe: C.scribe, log: [{ role: "model", text: "(Recorded appointment)", data: { recording: C.scribe } }] } : {});
const pickPhoto = () => (C.draft ? toast("Save or discard the prescription on screen first.", true) : C.busy || C.reading ? toast("One moment, still working on the last one.", true) : $("photo-input").click());
// Only one prescription can be open, so switching patients drops an unsaved one.
const mayLeave = () => !C.draft || confirm(`The unsaved prescription for ${C.patient?.name || "this patient"} will be lost. Switch anyway?`);
const actions = {
  ...recActions,
  photo: pickPhoto,
  "new-chat": newChat,
  prescription() {
    if (C.draft) return;
    startDraft();
    renderLog();
  },
  "save-update": (b) => saveUpdate(C.log[b.dataset.i]),
  async dismiss(b) { const m = C.log[b.dataset.i]; m.data = { ...m.data, status: "dismissed" }; await keepStatus(m); },
  reopen: (b) => { const m = C.log[b.dataset.i]; return takeUpdate(normalizeUpdate(m.data.update), m, m.data.heard); },
  "save-draft": () => saveDraft(false),
  "print-draft": () => saveDraft(true),
  async discard() {
    if (!confirm("Discard this? Nothing on it is saved.")) return;
    const m = C.draft.msg;
    C.draft = null;
    if (m) { m.data = { ...m.data, status: "dismissed" }; await keepStatus(m); }
  },
  "rx-empty": () => { const d = C.draft; d.visit.rx = d.visit.rx.filter((l) => !d.carried.includes(l.text)); d.carried = null; },
  "confirm-ai": (b) => { C.draft.visit.rx[b.dataset.i].ai = false; },
  "drop-ai": (b) => { C.draft.visit.rx.splice(b.dataset.i, 1); },
  alt: (b) => { Object.assign(C.draft.visit[b.dataset.key][b.dataset.i], { text: b.dataset.text, conf: 1 }); },
  "same-yes": (b) => go(C.draft.matches[b.dataset.i].patient.id, { draft: C.draft, log: C.log }),
  "same-new": () => { C.draft.answered = true; },
  "switch-to": (b) => { if (!mayLeave()) return; const { matches, photo, reading, text, heard } = C.ask; go(matches[b.dataset.i].patient.id, { photo, reading, text, heard, ...moveRecording() }); },
  async "switch-new"() {
    if (!mayLeave()) return;
    const { photo, reading, text, heard } = C.ask, move = moveRecording();
    if (move.scribe) { await api(`recordings/${move.scribe}`, { method: "PATCH", body: { detach: true } }); keepOpen(move.scribe); }
    go(null, { photo, reading, text, heard, isNew: true, ...move });
  },
  async "switch-stay"() {
    const { photo, reading, text, heard, scribe } = C.ask;
    C.ask = null;
    if (scribe && !reading) { C.scribe = null; return say("", { scribe, heard, same: true }); }
    if (reading) await usePhoto(photo, reading, [], true);
    else await say(text, { same: true, heard });
  },
  async "print-visit"(b) {
    const { visit, patient } = await api(`visits/${b.dataset.id}`);
    printEd({ seq: visit.seq, patient, visit });
  },
  async "clear-chat"() {
    if (!confirm("Clear this conversation? The record itself is not changed.")) return;
    await api(`chat?patient=${C.patient.id}`, { method: "DELETE" });
    C.log = [];
  },
  async "del-patient"() {
    if (!confirm("Delete this patient with all their prescriptions, photos, history and chat? This cannot be undone.")) return;
    await api(`patients/${C.patient.id}`, { method: "DELETE" });
    go(null);
  },
};
$("shell").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-do],[data-say]");
  if (!b || b.disabled) return;
  if (b.dataset.say) return say(b.dataset.say);
  const me = C, quiet = ["photo", "new-chat", "print-visit", "same-yes", "switch-to", "switch-new", "switch-stay"].includes(b.dataset.do);
  b.disabled = true; // no double saves
  try { await actions[b.dataset.do](b); } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
  if (me === C && !quiet) { renderLog(); renderDetails(); }
});
$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("chat-q").value.trim();
  if (!text || C.busy) return;
  if (C.ask) return toast("First choose who this is about.", true);
  $("chat-q").value = "";
  say(text, { heard: spoken });
  spoken = false;
});
$("chat-q").addEventListener("input", (e) => { if (!e.target.value) spoken = false; });
$("chat-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("chat-form").requestSubmit(); }
});
let searchTimer;
$("search").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(loadPeople, 250); });

// Phones: the list and the details slide over the chat.
const pane = (name) => { document.body.dataset.pane = document.body.dataset.pane === name ? "" : name; };
$("nav-people").addEventListener("click", () => (document.body.classList.contains("page") ? (location.hash = href(chatPatientId())) : pane("people")));
$("nav-details").addEventListener("click", () => pane("details"));
$("scrim").addEventListener("click", () => pane(""));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") pane(""); });
$("people").addEventListener("click", (e) => { if (e.target.closest("a, [data-do=new-chat]")) pane(""); });
for (const [id, name] of [["new-chat", "plus"], ["photo-btn", "camera"], ["rx-btn", "pen"], ["mic-btn", "mic"], ["send-btn", "send"], ["search-label", "search"]]) $(id).insertAdjacentHTML("afterbegin", icon(name));
