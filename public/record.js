// Recording an appointment: written down piece by piece while people talk, Pause, and Done with the photo pop-up, then the scribe.
import { escapeHtml as esc, dmy, dayOf } from "./lib.js";
import { icon } from "./icons.js";
import { $, api, toast, asDataUrl } from "./core.js";
import { chat, renderLog, readPhoto, runScribe } from "./chat.js";

const PIECE_MIN = 20, PIECE_MAX = 45, QUIET_MS = 600; // seconds, seconds, ms: cut at a pause so words are rarely split
const KEY = "clinicscan-recording"; // a new chat's recording, to find again after a reload
const WHO = { doctor: "Doctor", patient: "Patient", other: "Other" };
let R = null; // the recording in progress: {id, chat, state, stream, ctx, mr, n, seconds, queue, timer}

export const recordingNow = () => R;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const type = () => ["audio/webm;codecs=opus", "audio/mp4"].find((t) => window.MediaRecorder?.isTypeSupported(t));
const unfinished = (C) => Object.values(C.recs).find((r) => r.status !== "done" && r.id !== R?.id);

// ---------- In the chat ----------
export function recordingHtml(rec) {
  if (!rec) return `<p class="muted small">Recording not found.</p>`;
  const at = new Date(rec.started_at), seconds = rec.parts.reduce((s, p) => s + (p.seconds ?? 0), 0), live = rec.status !== "done";
  const lines = rec.parts.map((p) => `<div class="rec-part">
      <button class="icon-btn rec-play" data-do="rec-play" data-id="${rec.id}" data-n="${p.n}" aria-label="Play this part">${icon("play")}</button>
      <div>${p.lines.map((l, i) => `<p class="rl${l.aside ? " aside" : ""}"><b class="who-${l.who}">${WHO[l.who] ?? "Other"}</b> ${esc(l.text)}
        <button class="link" data-do="rec-aside" data-id="${rec.id}" data-n="${p.n}" data-i="${i}">${l.aside ? "Set aside · bring back" : "Set aside"}</button></p>`).join("")}
      ${p.status === "waiting" ? `<p class="muted small"><span class="spinner"></span>Writing down…</p>`
        : p.status === "failed" ? `<p class="error-text small">This part was not written down. <button class="link" data-do="rec-retry" data-id="${rec.id}" data-n="${p.n}">Try again</button></p>`
        : !p.lines.length ? `<p class="muted small">Nothing said.</p>` : ""}</div></div>`).join("");
  return `<details class="card rec" ${live ? "open" : ""}><summary>${icon("mic")}<strong>Appointment recording</strong>
      <span class="muted small">${esc(dmy(dayOf(at)))} ${at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${clock(seconds)}${live ? " · not finished" : ""}</span></summary>
    <div class="rec-lines">${lines || `<p class="muted small">Listening…</p>`}</div></details>`;
}

/** The bar in the chat's title: start, or the controls of the recording in progress. */
export function renderRecBar() {
  const C = chat(), bar = $("rec-bar");
  if (R && R.chat !== C && C.recs[R.id]) R.chat = C; // the same patient's chat, opened again
  const mine = R && R.chat === C;
  const btn = (act, label, cls = "") => `<button class="btn small ${cls}" data-do="${act}">${label}</button>`;
  const left = !mine && unfinished(C);
  bar.innerHTML = !mine ? (left ? `<span class="muted small">Recording not finished</span>${btn("rec-resume", `${icon("mic")}Resume`)}${btn("rec-done", `${icon("check")}Done`, "primary")}`
      : R ? "" : btn("rec-start", `${icon("mic")}Record appointment`))
    : R.state === "finishing" ? `<span class="muted small"><span class="spinner"></span>Writing down the last part…</span>`
    : `<span class="rec-on ${R.state}"><span class="rec-dot"></span><span id="rec-time">${clock(R.seconds)}</span> ${R.state === "paused" ? "Paused" : ""}</span>
      ${R.state === "paused" ? btn("rec-resume", `${icon("mic")}Resume`) : btn("rec-pause", "Pause")}${btn("rec-done", `${icon("check")}Done`, "primary")}`;
}

// ---------- Recording ----------
async function microphone() {
  if (!navigator.mediaDevices || !type()) throw new Error("This browser can't record. Use Chrome or Edge.");
  try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch (e) {
    throw new Error(e.name === "NotAllowedError" ? "The microphone is blocked. Allow it for this site in the browser's settings." : "No microphone was found.");
  }
}

async function start() {
  const C = chat();
  if (R) return toast("Another recording is on. Finish it first.", true);
  if (C.busy || C.reading) return toast("One moment, still working on the last one.", true);
  const stream = await microphone();
  try {
    const rec = await api("recordings", { method: "POST", body: { patient_id: C.patient?.id } });
    C.recs[rec.id] = rec;
    const m = { role: "model", text: "(Recorded appointment)", data: { recording: rec.id } };
    if (C.patient) await api(`messages?patient=${C.patient.id}`, { method: "POST", body: { messages: [m] } });
    else localStorage.setItem(KEY, rec.id);
    C.log.push(m);
    R = { id: rec.id, chat: C, n: 0, seconds: 0, queue: Promise.resolve() };
    listen(stream);
  } catch (e) { stream.getTracks().forEach((t) => t.stop()); throw e; }
}

async function resume() {
  const C = chat(), rec = R?.chat === C ? C.recs[R.id] : unfinished(C);
  if (!rec) return;
  if (R && R.id !== rec.id) return toast("Another recording is on. Finish it first.", true);
  const stream = await microphone();
  R ??= { id: rec.id, chat: C, queue: Promise.resolve() };
  Object.assign(R, { chat: C, n: Math.max(-1, ...rec.parts.map((p) => p.n)) + 1, seconds: rec.parts.reduce((s, p) => s + (p.seconds ?? 0), 0) });
  listen(stream);
  api(`recordings/${R.id}`, { method: "PATCH", body: { status: "recording" } }).catch(() => {});
}

/** Records in pieces: each a complete file, cut at a pause after PIECE_MIN seconds, or at PIECE_MAX. */
function listen(stream) {
  const ctx = new AudioContext(), an = ctx.createAnalyser(), buf = new Float32Array((an.fftSize = 2048));
  ctx.createMediaStreamSource(stream).connect(an);
  Object.assign(R, { stream, ctx, state: "recording" });
  let floor = 1, quiet = 0, ticks = 0;
  const piece = () => {
    const mr = new MediaRecorder(stream, { mimeType: type(), audioBitsPerSecond: 32000 }), chunks = [], n = R.n++, t0 = Date.now(), r = R;
    mr.ondataavailable = (e) => chunks.push(e.data);
    mr.onstop = () => { const s = Math.round((Date.now() - t0) / 1000); if (s >= 1) queue(r, n, new Blob(chunks, { type: mr.mimeType }), s); };
    mr.start();
    Object.assign(R, { mr, t0 });
  };
  piece();
  R.timer = setInterval(() => {
    an.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((s, x) => s + x * x, 0) / buf.length);
    floor = Math.min(rms, floor + 0.0002); // the room's noise level, rising slowly
    quiet = rms < Math.max(floor * 2, 0.004) ? quiet + 100 : 0;
    const age = (Date.now() - R.t0) / 1000;
    if (age >= PIECE_MAX || (age >= PIECE_MIN && quiet >= QUIET_MS)) { R.mr.stop(); piece(); quiet = 0; }
    if (++ticks % 10 === 0) { R.seconds++; const t = $("rec-time"); if (t) t.textContent = clock(R.seconds); }
  }, 100);
  renderLog();
}

/** Stops the microphone. Resolves once the piece being recorded is queued to be sent. */
function stopMic() {
  clearInterval(R.timer);
  const mr = R.mr, queued = mr?.state === "recording" ? new Promise((r) => mr.addEventListener("stop", () => r(), { once: true })) : Promise.resolve();
  if (mr?.state === "recording") mr.stop();
  R.stream?.getTracks().forEach((t) => t.stop());
  R.ctx?.close().catch(() => {});
  return queued;
}
export function pauseRecording() {
  if (R?.state !== "recording") return;
  stopMic();
  R.state = "paused";
  api(`recordings/${R.id}`, { method: "PATCH", body: { status: "paused" } }).catch(() => {});
  renderLog();
}

// ---------- Pieces: sent in order, each written down with the one before as context ----------
function queue(r, n, blob, seconds) {
  setPart(r.id, { n, seconds, status: "waiting", lines: [] });
  r.queue = r.queue.then(() => send(r.id, n, blob, seconds));
}
async function send(id, n, blob, seconds) {
  const audio = await asDataUrl(blob);
  for (let i = 0; ; i++) { // the per-minute limit and a weak connection pass: try for about two minutes
    try { return setPart(id, await api(`recordings/${id}/parts/${n}`, { method: "POST", body: { audio, seconds } })); } catch (e) {
      if (i >= 11) return setPart(id, { n, seconds, status: "failed", lines: [], error: e.message });
      await sleep(10000);
    }
  }
}
function setPart(id, p) {
  for (const C of new Set([R?.id === id ? R.chat : null, chat()])) {
    const rec = C?.recs[id];
    if (!rec) continue;
    const i = rec.parts.findIndex((x) => x.n === p.n);
    if (i < 0) rec.parts.push(p); else rec.parts[i] = { ...rec.parts[i], ...p };
    rec.parts.sort((a, b) => a.n - b.n);
  }
  if (R?.id !== id || R.chat === chat()) renderLog();
}

// ---------- Done ----------
async function done() {
  const C = chat(), rec = R?.chat === C ? C.recs[R.id] : unfinished(C);
  if (!rec) return;
  if (R?.id === rec.id) {
    const queued = R.state === "recording" ? stopMic() : null;
    R.state = "finishing";
    renderLog();
    await queued; // the last piece joins the queue when the recorder has stopped
    await R.queue;
    R = null;
  }
  const failed = rec.parts.filter((p) => p.status !== "written");
  if (failed.length && !confirm(`${failed.length} part${failed.length > 1 ? "s" : ""} of the recording could not be written down. Finish without ${failed.length > 1 ? "them" : "it"}? (Cancel to try again.)`)) {
    for (const p of failed) await retry(rec.id, p.n);
    return renderLog();
  }
  await api(`recordings/${rec.id}`, { method: "PATCH", body: { status: "done" } });
  rec.status = "done";
  if (localStorage.getItem(KEY) === rec.id) localStorage.removeItem(KEY);
  renderLog();
  askForPhoto(rec.id);
}
const retry = async (id, n) => {
  setPart(id, { n, status: "waiting" });
  try { setPart(id, await api(`recordings/${id}/parts/${n}`, { method: "POST", body: {} })); } catch (e) { setPart(id, { n, status: "failed", error: e.message }); toast(e.message, true); }
};

/** The pop-up for the prescription photo: a QR code for the phone, a file on this computer, or Skip. */
async function askForPhoto(id) {
  const C = chat(), dlg = $("photo-dialog");
  let link = null, alive = true;
  const close = (then) => { alive = false; dlg.close(); then?.(); };
  const draw = async () => {
    if (C.draft) {
      dlg.innerHTML = `<h2>Prescription photo</h2><p>A prescription is already open in the chat. The conversation will be added to it.</p>
        <div class="row"><button class="btn primary" data-x="skip">Continue</button></div>`;
      return;
    }
    dlg.innerHTML = `<h2>Prescription photo</h2><p class="muted">Scan the code with the phone's camera, then take the photo.</p><div class="qr"><span class="spinner"></span></div>
      <p id="qr-state" class="muted small" role="status">Waiting for the photo…</p>
      <div class="row"><button class="btn" data-x="file">${icon("image")}Choose a file on this computer</button><button class="btn ghost" data-x="skip">Skip</button></div>`;
    try {
      link = (await api("photo-links", { method: "POST", body: { patient_name: C.patient?.name ?? "" } })).token;
      const qr = qrcode(0, "M");
      qr.addData(`${location.origin}/#/snap/${link}`);
      qr.make();
      dlg.querySelector(".qr").innerHTML = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
    } catch (e) { dlg.querySelector("#qr-state").textContent = e.message; }
  };
  dlg.onclick = (e) => {
    const x = e.target.closest("[data-x]")?.dataset.x;
    if (x === "skip") close(() => runScribe(id));
    else if (x === "file") close(() => { C.scribe = id; $("photo-input").click(); });
    else if (x === "again") draw();
  };
  dlg.oncancel = (e) => { e.preventDefault(); close(() => runScribe(id)); }; // Esc is Skip
  await draw();
  dlg.showModal();
  while (alive && !C.draft) {
    await sleep(2000);
    if (!alive || !link) continue;
    try {
      const r = await api(`photo-links/${link}/photo`);
      if (r.photo) { close(); C.scribe = id; await readPhoto(r.photo); }
      else if (r.status === "expired") { dlg.querySelector("#qr-state").innerHTML = `The code has expired. <button class="link" data-x="again">New code</button>`; link = null; }
    } catch {} // a dropped connection: keep waiting
  }
}

// ---------- Lines ----------
let player = null;
export const recActions = {
  "rec-start": start,
  "rec-resume": resume,
  "rec-pause": pauseRecording,
  "rec-done": done,
  "rec-retry": (b) => retry(b.dataset.id, +b.dataset.n),
  async "rec-aside"(b) {
    const rec = chat().recs[b.dataset.id], p = rec.parts.find((x) => x.n === +b.dataset.n), l = p.lines[b.dataset.i];
    l.aside = !l.aside;
    try { await api(`recordings/${rec.id}/parts/${p.n}`, { method: "PATCH", body: { lines: p.lines } }); } catch (e) { l.aside = !l.aside; throw e; }
  },
  "rec-play"(b) {
    const src = `/api/recordings/${b.dataset.id}/parts/${b.dataset.n}/audio`, again = player?.src.endsWith(src) && !player.paused;
    player?.pause();
    if (again) return;
    player = new Audio(src);
    player.play().catch(() => toast("This part can't be played. Recordings are deleted after 30 days.", true));
  },
};

/** A recording now in a new chat, found again after a reload until it is saved to a patient. */
export const keepOpen = (id) => localStorage.setItem(KEY, id);
export const forgetOpen = () => { if (!R) localStorage.removeItem(KEY); };

/** A new chat's recording left open by a reload. */
export async function leftOpen(C) {
  const id = localStorage.getItem(KEY);
  if (!id || R) return;
  try {
    const rec = await api(`recordings/${id}`);
    if (rec.patient_id) return localStorage.removeItem(KEY);
    C.recs[id] = rec;
    C.log.push({ role: "model", text: "(Recorded appointment)", data: { recording: id } });
  } catch { localStorage.removeItem(KEY); }
}

window.addEventListener("beforeunload", (e) => { if (R?.state === "recording" || R?.state === "finishing") e.preventDefault(); });
