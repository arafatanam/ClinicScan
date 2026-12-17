import { escapeHtml as esc, bsa, ageLabel, sexFromName, sortHistory, guessKind, dmy, parseDmy, renderMarkdown, PATIENT_FIELDS } from "./lib.js";
import { icon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const view = $("view");
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time; shown as dd-mm-yyyy
const rxId = (seq) => (seq ? `${settings.id_prefix}${seq}` : "");
let settings = {};
let ed = null;       // the prescription open in the editor
let photoFor = null; // patient a scan is for, when started from their page
let lastPatient = null; // {patient, visits} of the patient page on screen

// ---------- Server ----------
async function api(path, { method = "GET", body } = {}) {
  const r = await send(path, method, body);
  if (!(r.headers.get("content-type") ?? "").includes("json")) throw new Error(`Server error ${r.status}. Reload the page.`);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? `Error ${r.status}`);
  return data;
}
async function send(path, method, body) {
  try {
    return await fetch(`/api/${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the server. Check the internet connection and try again.");
  }
}

function toast(msg, isError) {
  const t = $("toast");
  t.textContent = msg;
  t.className = `no-print show ${isError ? "error" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "no-print"), isError ? 6000 : 2500);
}

// ---------- Routing: #/ list, #/p/<id> patient, #/v/<id> prescription, #/new, #/settings ----------
document.querySelector("[data-nav=settings]").insertAdjacentHTML("afterbegin", icon("settings"));

async function route() {
  const [, page, id] = location.hash.split("/");
  if (page !== "new") ed = null; // #/new shows the editor prepared by a scan or "New prescription"
  closeChat();
  document.querySelector("[data-nav=settings]").classList.toggle("on", page === "settings");
  try {
    if (page === "p") await showPatient(id);
    else if (page === "v") await showVisit(id);
    else if (page === "new") showEditor(ed ?? blankEditor());
    else if (page === "settings") showSettings();
    else await showList();
  } catch (e) {
    view.innerHTML = `<div class="note error">${esc(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}

// Don't lose an unsaved prescription to a stray click or a closed tab.
const dirty = () => ed?.dirty;
document.addEventListener("click", (e) => {
  if (e.target.closest("a[href^='#']") && dirty() && !confirm("Leave without saving this prescription?")) e.preventDefault();
}, true);
window.addEventListener("beforeunload", (e) => { if (dirty()) e.preventDefault(); });

// ---------- Patient list ----------
async function showList(q = "") {
  view.innerHTML = `
    <div class="head">
      <h1>Patients</h1>
      <div class="actions">
        <a class="btn" href="#/new">${icon("pen")}Write prescription</a>
        <button class="btn primary" data-act="scan">${icon("camera")}Scan prescription</button>
      </div>
    </div>
    <label class="search">${icon("search")}<input id="search" type="search" placeholder="Search by name, patient no., patient ID or mobile" value="${esc(q)}" autocomplete="off" aria-label="Search patients" /></label>
    <div id="list"><p class="muted">Loading…</p></div>`;
  await fillList(q);
}

async function fillList(q) {
  const rows = await api(`patients?q=${encodeURIComponent(q)}`);
  $("list").innerHTML = rows.length ? `
    <div class="table" role="table">
      <div class="tr th" role="row"><span>Last visit</span><span>Name</span><span>Age</span><span>Weight · BSA</span><span>Diagnosis</span><span>Patient no.</span></div>
      ${rows.map((p) => `
        <a class="tr" role="row" href="#/p/${p.id}">
          <span class="muted">${esc(dmy(p.visit_date))}</span>
          <span class="name">${esc(p.name || "Unnamed")}</span>
          <span>${esc(ageLabel(p.age, p.sex))}</span>
          <span>${p.weight ? `${esc(p.weight)} kg${p.bsa ? ` · ${esc(p.bsa)}` : ""}` : ""}</span>
          <span class="dx">${esc(p.diagnosis ?? "")}</span>
          <span class="muted">${esc(patientNo(p.pno))}</span>
        </a>`).join("")}
    </div>` : `<div class="empty">${q ? "No patient matches that search." : "No patients yet. Scan or write a prescription to add the first one."}</div>`;
}

// ---------- Patient page ----------
async function showPatient(id) {
  const { patient: p, visits } = await api(`patients/${id}`);
  lastPatient = { patient: p, visits };
  const field = (k, lbl, type = "text") => `<label>${lbl}<input data-pf="${k}" type="${type}" value="${esc(p[k] ?? "")}" /></label>`;
  view.innerHTML = `
    <a href="#/" class="back">${icon("back")}All patients</a>
    <div class="head">
      <div><h1>${esc(p.name || "Unnamed patient")}</h1>
        <p class="meta">${esc([patientNo(p.pno), ageLabel(p.age, p.sex), p.reg_no && `ID ${p.reg_no}`, p.phone, p.blood_group && `Blood ${p.blood_group}`].filter(Boolean).join(" · "))}</p></div>
      <div class="actions">
        <button class="btn" data-act="chat">${icon("chat")}Ask</button>
        <button class="btn" data-act="new-for">${icon("pen")}New prescription</button>
        <button class="btn primary" data-act="scan" data-for="1">${icon("camera")}Scan</button>
      </div>
    </div>
    <h2>Prescriptions <span class="muted">${visits.length}</span></h2>
    <div class="visits">${visits.map((v) => `
      <a class="visit" href="#/v/${v.id}">
        ${v.photo_key ? `<img src="/api/photos/${v.photo_key}" alt="" loading="lazy" />` : `<span class="noimg">${icon("pen")}</span>`}
        <span class="vdate">${esc(dmy(v.visit_date) || "No date")}</span>
        <span class="dx">${esc(v.diagnosis ?? "")}</span>
        <span class="muted">${esc(rxId(v.seq))}</span>
        ${v.summary ? `<span class="vsum">${esc(v.summary)}</span>` : ""}
      </a>`).join("") || `<div class="empty">No prescriptions yet.</div>`}</div>
    <details class="section"><summary>Patient details</summary>
      <form id="patient-form" class="grid">
        ${field("name", "Name")}${field("age", "Age")}
        <label>Sex${sexSelect(p.sex, "data-pf")}</label>
        ${field("reg_no", "Patient ID")}${field("phone", "Mobile", "tel")}${field("blood_group", "Blood group")}
        <div class="wide">${field("address", "Address")}</div>
        <div class="wide row"><button class="btn primary" type="submit">${icon("check")}Save details</button><button type="button" class="btn ghost danger" data-act="del-patient" data-id="${p.id}">${icon("trash")}Delete patient</button></div>
      </form>
    </details>`;
  $("patient-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries([...e.target.querySelectorAll("[data-pf]")].map((i) => [i.dataset.pf, i.value]));
    try { await api(`patients/${p.id}`, { method: "PATCH", body }); toast("Saved"); showPatient(p.id); } catch (err) { toast(err.message, true); }
  });
}

function sexSelect(value, attr) {
  return `<select ${attr}="sex">${["", "female", "male", "other"].map((s) => `<option value="${s}" ${(value ?? "") === s ? "selected" : ""}>${s ? s[0].toUpperCase() + s.slice(1) : "Not set"}</option>`).join("")}</select>`;
}

// ---------- Editor ----------
function blankEditor(patient = null, last = null) {
  return {
    visit_id: null, seq: null, patient_id: patient?.id ?? null, match: null, photo: null, photo_key: null, dirty: false,
    patient: Object.fromEntries(PATIENT_FIELDS.map((k) => [k, patient?.[k] ?? ""])),
    // A follow-up usually repeats the last prescription: start from it.
    visit: {
      visit_date: today(), weight: last?.weight ?? "", concomitant_disease: last?.concomitant_disease ?? "", diagnosis: last?.diagnosis ?? "",
      rx: structuredClone(last?.rx ?? []), history: structuredClone(last?.history ?? []), flags: [], legibility_issues: [],
    },
  };
}

async function showVisit(id) {
  const { visit, patient } = await api(`visits/${id}`);
  showEditor({
    visit_id: visit.id, seq: visit.seq, patient_id: patient.id, match: null, photo: null, photo_key: visit.photo_key, dirty: false,
    patient: Object.fromEntries(PATIENT_FIELDS.map((k) => [k, patient[k] ?? ""])),
    saved_patient: patient,
    visit: { ...visit, visit_date: visit.visit_date ?? "" },
  });
}

function showEditor(e) {
  ed = e;
  const v = ed.visit, p = ed.patient;
  const f = (path, lbl, extra = "") => {
    const [obj, k] = path.split(".");
    return `<label>${lbl}<input data-f="${path}" value="${esc(ed[obj][k] ?? "")}" ${extra} /></label>`;
  };
  // Long text grows to show all of it.
  const ta = (path, lbl, extra = "") => {
    const [obj, k] = path.split(".");
    return `<label>${lbl}<textarea class="grow" rows="1" data-f="${path}" ${extra}>${esc(ed[obj][k] ?? "")}</textarea></label>`;
  };
  const photoSrc = ed.photo ?? (ed.photo_key ? `/api/photos/${ed.photo_key}` : null);
  view.innerHTML = `
    <a href="${ed.patient_id ? `#/p/${ed.patient_id}` : "#/"}" class="back">${icon("back")}${ed.patient_id ? `Back to ${esc(ed.saved_patient?.name || p.name || "patient")}` : "All patients"}</a>
    <div class="editor ${photoSrc ? "with-photo" : ""}">
      ${photoSrc ? `<figure class="photo"><a href="${esc(photoSrc)}" target="_blank" rel="noopener" title="Open full size"><img src="${esc(photoSrc)}" alt="Prescription photo" /></a></figure>` : ""}
      <div class="form">
        <div id="match">${matchBanner()}</div>
        ${v.flags?.length || v.legibility_issues?.length ? `<div class="note warn">${icon("alert")}<div>
          ${(v.flags ?? []).map((x) => `<p>${esc(x.message)}</p>`).join("")}
          ${(v.legibility_issues ?? []).map((x) => `<p>${esc(x)}</p>`).join("")}</div></div>` : ""}
        <section class="section">
          <div class="grid">
            <div class="wide">${f("patient.name", "Name")}</div>
            ${f("patient.age", "Age")}<label>Sex${sexSelect(p.sex, "data-f-sex")}</label>
            <label>Prescription date<input data-date value="${esc(dmy(v.visit_date))}" placeholder="dd-mm-yyyy" inputmode="numeric" /></label>
            ${f("patient.reg_no", "Patient ID")}
            ${f("visit.weight", "Weight (kg)", `inputmode="decimal" required`)}<label>BSA (Costeff)<output id="bsa">${bsa(v.weight) || "–"}</output></label>
            ${f("patient.blood_group", "Blood group")}${f("patient.phone", "Mobile", `type="tel"`)}
            <div class="wide">${ta("visit.concomitant_disease", "Concomitant disease")}</div>
            <div class="wide">${ta("patient.address", "Address")}</div>
            <div class="wide">${ta("visit.diagnosis", "Diagnosis")}</div>
          </div>
        </section>
        <section class="section">
          <div class="section-head"><h3>Summary</h3><button class="btn ghost small" data-act="summarize">${icon("pen")}${v.summary ? "Rewrite with AI" : "Write with AI"}</button></div>
          ${ta("visit.summary", "", `aria-label="Summary" placeholder="A few lines on this prescription and the patient. Edit as needed."`)}
        </section>
        ${lineSection("rx", "Rx", settings.common_rx)}
        ${lineSection("history", "Clinical history", settings.common_history)}
        <div class="savebar">
          ${ed.visit_id ? `<button class="btn ghost danger" data-act="del-visit" aria-label="Delete prescription">${icon("trash")}</button>` : ""}
          <span class="muted small">${ed.seq ? esc(rxId(ed.seq)) : "Not saved"}</span>
          ${ed.patient_id ? `<button class="btn" data-act="chat" aria-label="Ask">${icon("chat")}<span class="lbl">Ask</span></button>` : ""}
          <button class="btn" data-act="print" aria-label="Print">${icon("printer")}<span class="lbl">Print</span></button>
          <button class="btn primary" data-act="save">${icon("check")}Save</button>
        </div>
      </div>
    </div>`;
  fitAll();
}

// Safari and Firefox lack CSS field-sizing, so size text boxes to their content by hand there.
const fit = (t) => { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; };
const fitAll = () => { if (!CSS.supports("field-sizing", "content")) view.querySelectorAll("textarea").forEach(fit); };
const patientNo = (n) => (n ? `P-${String(n).padStart(4, "0")}` : "");

function lineSection(key, title, chips) {
  const lines = ed.visit[key];
  return `<section class="section lines" data-section="${key}">
    <div class="section-head"><h3>${title}</h3>${key === "history" && lines.length > 1 ? `<button class="btn ghost small" data-act="sort">${icon("sort")}Sort</button>` : ""}</div>
    ${lines.map((l, i) => `
      <div class="line ${l.conf < 0.6 ? "unsure" : ""}">
        <textarea rows="1" data-line="${key}.${i}" aria-label="${title} line ${i + 1}">${esc(l.text)}</textarea>
        <span class="line-btns">
          <button class="icon-btn" data-act="up" data-line="${key}.${i}" aria-label="Move up" ${i ? "" : "disabled"}>${icon("up")}</button>
          <button class="icon-btn" data-act="down" data-line="${key}.${i}" aria-label="Move down" ${i < lines.length - 1 ? "" : "disabled"}>${icon("down")}</button>
          <button class="icon-btn" data-act="remove" data-line="${key}.${i}" aria-label="Remove line">${icon("x")}</button>
        </span>
        ${l.conf < 0.6 ? `<div class="alts">Hard to read, please check against the photo.${(l.alt ?? []).map((a) => ` <button class="link" data-act="alt" data-line="${key}.${i}" data-text="${esc(a)}">Use “${esc(a)}”</button>`).join("")}</div>` : ""}
      </div>`).join("")}
    <div class="tags">
      <button class="tag add" data-act="add" data-key="${key}">${icon("plus")}Add line</button>
      ${chips.map((c) => `<button class="tag" data-act="add" data-key="${key}" data-text="${esc(c)}">${esc(c)}</button>`).join("")}
    </div>
  </section>`;
}

function matchBanner() {
  if (ed.changing) return `<div class="picker">
    <div class="picker-head"><h3>${ed.visit_id ? "Move to another patient" : "Choose the patient"}</h3>
      <button class="icon-btn" data-act="pick-cancel" aria-label="Cancel">${icon("x")}</button></div>
    <label class="search">${icon("search")}<input id="pick-q" type="search" placeholder="Name, patient no., ID or mobile" autocomplete="off" aria-label="Find patient" /></label>
    <div id="pick-list" class="pick-list"><p class="muted small">Start typing to find the patient.</p></div>
    ${ed.visit_id ? "" : `<button class="btn small" data-act="pick-new">${icon("plus")}Save as a new patient instead</button>`}
  </div>`;
  const who = (x) => `<strong>${esc(x.name || "Unnamed")}</strong> <span class="muted">${esc([patientNo(x.pno), ageLabel(x.age, x.sex), x.reg_no && `ID ${x.reg_no}`, x.phone].filter(Boolean).join(" · "))}</span>`;
  const ms = ed.matches ?? [];
  // Never merge on our own: if the reading looks like any saved patient, the user says which (or new).
  if (ms.length && !ed.patient_id && !ed.answered) return `<div class="note warn choose">${icon("user")}<div>
    <p><strong>${ms.length > 1 ? "This may be one of these saved patients." : "This may be a saved patient."}</strong> Is it the same person?</p>
    ${ms.map((m, i) => `<div class="cand"><span>${who(m.patient)}<br /><span class="muted small">Same ${esc(m.by)}${m.likely ? " · likely the same person" : ""}${m.patient.last_visit ? `<br />Last visit ${esc(dmy(m.patient.last_visit))}${m.patient.last_diagnosis ? ` · ${esc(m.patient.last_diagnosis)}` : ""}` : ""}</span></span>
      <button class="btn small ${m.likely && !i ? "primary" : ""}" data-act="match-yes" data-i="${i}">Yes, this patient</button></div>`).join("")}
    <div class="row"><button class="btn" data-act="pick-new">No, new patient</button><button class="btn ghost" data-act="change">${icon("search")}Someone else</button></div></div></div>`;
  if (ed.visit_id) return `<div class="match">${icon("user")}<span>Prescription of ${who(ed.saved_patient ?? ed.patient)}</span><button class="link" data-act="change">Move to another patient</button></div>`;
  const label = ed.patient_id ? `Saving to ${who(ed.saved_patient ?? ed.patient)}` : `Saving as a <strong>new patient</strong>`;
  return `<div class="match">${icon("user")}<span>${label}</span><button class="link" data-act="change">Change</button></div>`;
}

function usePatient(p) {
  const moving = !!ed.visit_id && p.id !== ed.patient_id;
  Object.assign(ed, { patient_id: p.id, saved_patient: p, answered: true, changing: false, dirty: true });
  // Moving a saved prescription: take the other patient's record as it is.
  // New reading: the saved name and ID are the reference; other fields take the newest reading.
  for (const k of PATIENT_FIELDS) ed.patient[k] = moving ? p[k] ?? "" : k === "name" || k === "reg_no" ? p[k] || ed.patient[k] : ed.patient[k] || p[k] || "";
  showEditor(ed);
  if (moving) toast(`Press Save to move this prescription to ${p.name || "that patient"}.`);
}

async function save() {
  const w = ed.visit.weight;
  if (!w || !bsa(w)) { toast("Enter the weight in kg. It is needed for the BSA.", true); view.querySelector("[data-f='visit.weight']")?.focus(); return false; }
  if (ed.dateText != null && ed.dateText.trim() && !parseDmy(ed.dateText)) { toast("Enter the date as dd-mm-yyyy.", true); view.querySelector("[data-date]")?.focus(); return false; }
  if (ed.matches?.length && !ed.patient_id && !ed.answered) { toast("First choose: is this a saved patient or a new one?", true); $("match").scrollIntoView({ block: "center" }); return false; }
  const body = { patient_id: ed.patient_id, patient: ed.patient, visit: { ...ed.visit, bsa: bsa(w) }, photo: ed.visit_id ? undefined : ed.photo ?? undefined };
  const btn = view.querySelector("[data-act=save]");
  btn.disabled = true;
  try {
    const r = await api(ed.visit_id ? `visits/${ed.visit_id}` : "visits", { method: ed.visit_id ? "PUT" : "POST", body });
    Object.assign(ed, { visit_id: r.visit_id, seq: r.seq, patient_id: r.patient_id, photo_key: ed.photo ? r.visit_id : ed.photo_key, dirty: false, matches: null, dateText: null });
    ed.saved_patient = { id: r.patient_id, ...ed.patient };
    history.replaceState(null, "", `#/v/${r.visit_id}`);
    showEditor(ed);
    toast("Saved");
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  } finally {
    btn.disabled = false;
  }
}

// ---------- Printing ----------
function renderPad() {
  const p = ed.patient, v = ed.visit, s = settings;
  const lines = (t) => t.split("\n").filter(Boolean).map(esc).join("<br>");
  const row = (pairs) => `<div class="pad-row">${pairs.filter(([, val]) => val).map(([k, val]) => `<span><b>${k}:</b> ${esc(val)}</span>`).join("")}</div>`;
  $("pad").innerHTML = `
    ${s.preprinted ? `<div class="pad-space"></div>` : `<header class="pad-head">
      <div><div class="pad-dr">${esc(s.doctor_name)}</div><div>${lines(s.doctor_title)}</div></div>
      <div class="pad-clinic"><div class="pad-cn">${esc(s.clinic_name)}</div><div>${lines(s.clinic_address)}</div></div>
    </header>`}
    <div class="pad-pt">
      ${row([["Name", p.name], ["Age", ageLabel(p.age, p.sex)], ["Date", dmy(v.visit_date)], ["ID", rxId(ed.seq)]])}
      ${row([["Blood group", p.blood_group], ["Weight", v.weight && `${v.weight} kg`], ["BSA", bsa(v.weight) && `${bsa(v.weight)} m²`], ["Patient ID", p.reg_no]])}
      ${row([["Concomitant disease", v.concomitant_disease], ["Address", p.address], ["Mobile", p.phone]])}
    </div>
    <div class="pad-cols">
      <section><h4>Current medication / Rx</h4><ol>${v.rx.map((l) => `<li>${esc(l.text)}</li>`).join("")}</ol></section>
      <section><h4>Clinical history &amp; diagnosis</h4>
        ${v.diagnosis ? `<p><b>Diagnosis:</b> ${esc(v.diagnosis)}</p>` : ""}
        <ul>${v.history.map((l) => `<li>${esc(l.text)}</li>`).join("")}</ul></section>
    </div>
    ${s.preprinted || !s.visiting_hours ? "" : `<footer class="pad-foot">${esc(s.visiting_hours)}</footer>`}`;
  // Doctor and clinic names stay on one line each: shrink a long one until it fits its half of the page.
  const pad = $("pad");
  pad.classList.add("measure");
  for (const el of pad.querySelectorAll(".pad-dr, .pad-cn")) for (let pt = 14; el.scrollWidth > el.clientWidth && pt > 8; ) el.style.fontSize = `${(pt -= 0.5)}pt`;
  pad.classList.remove("measure");
}

// ---------- Chat about a patient or one prescription ----------
let chatState = null; // {patient_id, name, visit_id, visit_label, scope}

function openChat() {
  const fromEditor = !!ed?.patient_id;
  chatState = fromEditor
    ? { patient_id: ed.patient_id, name: ed.saved_patient?.name || ed.patient.name, visit_id: ed.visit_id, visit_label: [dmy(ed.visit.visit_date), rxId(ed.seq)].filter(Boolean).join(" · "), scope: ed.visit_id ? "visit" : "patient" }
    : { patient_id: lastPatient.patient.id, name: lastPatient.patient.name, visit_id: null, scope: "patient" };
  document.body.classList.add("chat-open");
  $("chat").hidden = false;
  loadChat();
}

function closeChat() {
  chatState = null;
  document.body.classList.remove("chat-open");
  $("chat").hidden = true;
}

const chatPath = () => `chat?patient=${chatState.patient_id}${chatState.scope === "visit" ? `&visit=${chatState.visit_id}` : ""}`;

async function loadChat() {
  const c = chatState;
  $("chat").innerHTML = `
    <div class="chat-head">
      <div><h2>Ask about ${esc(c.name || "this patient")}</h2>
        ${c.visit_id ? `<div class="seg" role="group" aria-label="What to ask about">
          <button data-scope="visit" aria-pressed="${c.scope === "visit"}">This prescription</button>
          <button data-scope="patient" aria-pressed="${c.scope === "patient"}">All prescriptions</button></div>` : ""}</div>
      <button class="icon-btn" data-chat="close" aria-label="Close">${icon("x")}</button>
    </div>
    <div class="chat-log" id="chat-log"><p class="muted">Loading…</p></div>
    <form class="chat-input" id="chat-form">
      <textarea id="chat-q" rows="1" placeholder="${c.scope === "visit" ? "Ask about this prescription" : "Ask about this patient"}" aria-label="Question"></textarea>
      <button class="btn primary icon-only" type="submit" aria-label="Send">${icon("send")}</button>
    </form>`;
  try {
    const msgs = await api(chatPath());
    if (c !== chatState) return;
    renderChatLog(msgs);
  } catch (e) { $("chat-log").innerHTML = `<div class="note error">${esc(e.message)}</div>`; }
  $("chat-q").focus();
}

function renderChatLog(msgs) {
  const sugg = chatState.scope === "visit"
    ? ["Summarise this prescription", "Anything to double-check?", "Explain each medicine and its dose"]
    : ["Case summary", "Treatment timeline", "Current medicines", "Anything to double-check?"];
  $("chat-log").innerHTML = msgs.length
    ? msgs.map((m) => `<div class="msg ${m.role}">${m.role === "user" ? esc(m.text) : renderMarkdown(m.text)}</div>`).join("") + `<button class="link small clear" data-chat="clear">Clear conversation</button>`
    : `<div class="suggest"><p class="muted">Answers come only from the saved record${chatState.scope === "visit" ? " and the photo" : ""}. Try:</p>${sugg.map((s) => `<button class="tag" data-ask="${esc(s)}">${esc(s)}</button>`).join("")}</div>`;
  $("chat-log").scrollTop = $("chat-log").scrollHeight;
}

async function ask(text) {
  const c = chatState, log = $("chat-log");
  if (!text || c.busy) return;
  c.busy = true;
  log.querySelector(".suggest")?.remove();
  log.querySelector(".clear")?.remove();
  log.insertAdjacentHTML("beforeend", `<div class="msg user">${esc(text)}</div><div class="msg model"><span class="typing"><i></i><i></i><i></i></span></div>`);
  const out = log.lastElementChild;
  log.scrollTop = log.scrollHeight;
  let answer = "";
  try {
    const r = await send(chatPath(), "POST", { text });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `Error ${r.status}`);
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      answer += value;
      if (c === chatState) { out.innerHTML = renderMarkdown(answer); log.scrollTop = log.scrollHeight; }
    }
    if (!answer.trim()) out.innerHTML = `<p class="muted">No answer came back. Please ask again.</p>`;
  } catch (e) {
    out.innerHTML = `<p class="error-text">${esc(e.message)}</p>`;
  } finally {
    c.busy = false;
    if (c === chatState) log.insertAdjacentHTML("beforeend", `<button class="link small clear" data-chat="clear">Clear conversation</button>`);
  }
}

$("chat").addEventListener("click", async (e) => {
  const t = e.target.closest("[data-chat],[data-scope],[data-ask]");
  if (!t) return;
  if (t.dataset.chat === "close") closeChat();
  else if (t.dataset.chat === "clear") {
    if (!confirm("Clear this conversation? The record itself is not changed.")) return;
    try { await api(chatPath(), { method: "DELETE" }); renderChatLog([]); } catch (err) { toast(err.message, true); }
  } else if (t.dataset.scope) { chatState.scope = t.dataset.scope; loadChat(); }
  else if (t.dataset.ask) ask(t.dataset.ask);
});
$("chat").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("chat-q");
  ask(q.value.trim());
  q.value = "";
});
$("chat").addEventListener("keydown", (e) => {
  if (e.target.id === "chat-q" && e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("chat-form").requestSubmit(); }
});

// ---------- Scanning ----------
async function shrink(file) {
  try { // phone photos: about 2000 px is plenty to read and quick to upload
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.88);
  } catch { // e.g. HEIC the browser can't decode: send as-is
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
  }
}
const nonEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));

$("photo-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const forPatient = photoFor;
  let photo;
  try { photo = await shrink(file); } catch (err) { return toast(`Could not open the photo: ${err.message}`, true); }
  closeChat();
  view.innerHTML = `<div class="reading"><img src="${esc(photo)}" alt="" /><p><span class="spinner"></span>Reading the prescription. This usually takes 5 to 30 seconds.</p></div>`;
  try {
    const { reading, matches } = await api("read", { method: "POST", body: { photo } });
    const e2 = blankEditor();
    Object.assign(e2, { photo, matches, dirty: true, patient: { ...e2.patient, ...nonEmpty(reading.patient) } });
    Object.assign(e2.visit, { ...nonEmpty(reading), rx: reading.rx, history: reading.history, flags: reading.flags, legibility_issues: reading.legibility_issues, visit_date: reading.visit_date || today() });
    delete e2.visit.patient;
    ed = e2;
    if (location.hash !== "#/new") history.replaceState(null, "", "#/new");
    if (forPatient) usePatient(forPatient);
    else showEditor(ed);
  } catch (err) {
    view.innerHTML = `<div class="note error">${esc(err.message)}</div><div class="row"><button class="btn primary" data-act="scan">${icon("camera")}Try again</button><a class="btn" href="#/">Back</a></div>`;
  }
});

// ---------- Editor and page events ----------
view.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "search") {
    clearTimeout(view.searchTimer);
    view.searchTimer = setTimeout(() => fillList(t.value.trim()).catch((err) => toast(err.message, true)), 250);
    return;
  }
  if (!ed) return;
  if (t.tagName === "TEXTAREA" && !CSS.supports("field-sizing", "content")) fit(t);
  if (t.dataset.f) {
    const [obj, k] = t.dataset.f.split(".");
    ed[obj][k] = t.value;
    ed.dirty = true;
    if (k === "weight") $("bsa").textContent = bsa(t.value) || "–";
    if (k === "name" && sexFromName(t.value) && !ed.patient.sex) { ed.patient.sex = sexFromName(t.value); view.querySelector("[data-f-sex]").value = ed.patient.sex; }
  } else if (t.dataset.date !== undefined) {
    ed.dateText = t.value;
    ed.visit.visit_date = parseDmy(t.value) ?? ed.visit.visit_date;
    t.classList.toggle("invalid", !!t.value.trim() && !parseDmy(t.value));
    ed.dirty = true;
  } else if (t.dataset.fSex !== undefined) {
    ed.patient.sex = t.value;
    ed.dirty = true;
  } else if (t.dataset.line) {
    const [key, i] = t.dataset.line.split(".");
    Object.assign(ed.visit[key][i], { text: t.value, conf: 1, ...(key === "history" ? { kind: guessKind(t.value) } : {}) });
    ed.dirty = true;
  } else if (t.id === "pick-q") {
    clearTimeout(view.pickTimer);
    view.pickTimer = setTimeout(async () => {
      const q = t.value.trim();
      // The patient it is already under is not a choice when moving.
      const rows = q ? (await api(`patients?q=${encodeURIComponent(q)}`).catch((err) => (toast(err.message, true), []))).filter((p) => !(ed.visit_id && p.id === ed.patient_id)) : [];
      $("pick-list").innerHTML = !q ? `<p class="muted small">Start typing to find the patient.</p>` : rows.slice(0, 8).map((p, i) => `<button class="pick" data-act="pick" data-i="${i}">
          <span class="pick-name">${esc(p.name || "Unnamed")}</span>
          <span class="muted small">${esc([patientNo(p.pno), ageLabel(p.age, p.sex), p.reg_no && `ID ${p.reg_no}`, p.phone].filter(Boolean).join(" · "))}</span>
          ${p.visit_date ? `<span class="muted small">Last visit ${esc(dmy(p.visit_date))}${p.diagnosis ? ` · ${esc(p.diagnosis)}` : ""}</span>` : ""}
        </button>`).join("") || `<p class="muted small">No patient matches “${esc(q)}”.</p>`;
      view.pickRows = rows;
    }, 250);
  }
});

view.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act;
  const [key, i] = (b.dataset.line ?? "").split(".");
  const list = key && ed?.visit[key];
  const redraw = () => { ed.dirty = true; showEditor(ed); };

  if (act === "scan") {
    photoFor = b.dataset.for ? lastPatient.patient : null;
    $("photo-input").click();
  } else if (act === "chat") {
    chatState ? closeChat() : openChat();
  } else if (act === "new-for") {
    ed = blankEditor(lastPatient.patient, lastPatient.visits[0]);
    location.hash = "#/new";
  } else if (act === "del-patient") {
    if (!confirm("Delete this patient with all their prescriptions, photos and chats? This cannot be undone.")) return;
    try { await api(`patients/${b.dataset.id}`, { method: "DELETE" }); location.hash = "#/"; } catch (err) { toast(err.message, true); }
  } else if (act === "up" || act === "down") {
    const j = act === "up" ? +i - 1 : +i + 1;
    [list[i], list[j]] = [list[j], list[i]];
    redraw();
  } else if (act === "remove") {
    list.splice(+i, 1);
    redraw();
  } else if (act === "alt") {
    Object.assign(list[i], { text: b.dataset.text, conf: 1 });
    redraw();
  } else if (act === "add") {
    const text = b.dataset.text ?? "";
    ed.visit[b.dataset.key].push({ text, conf: 1, alt: [], ...(b.dataset.key === "history" ? { kind: guessKind(text) } : {}) });
    redraw();
    if (!text) [...view.querySelectorAll(`[data-section=${b.dataset.key}] textarea`)].at(-1)?.focus();
  } else if (act === "sort") {
    ed.visit.history = sortHistory(ed.visit.history);
    redraw();
  } else if (act === "change") {
    ed.changing = true;
    $("match").innerHTML = matchBanner();
    $("pick-q").focus();
  } else if (act === "pick-cancel") {
    ed.changing = false;
    $("match").innerHTML = matchBanner();
  } else if (act === "pick") {
    usePatient(view.pickRows[+b.dataset.i]);
  } else if (act === "pick-new") {
    Object.assign(ed, { patient_id: null, saved_patient: null, answered: true, changing: false, dirty: true });
    showEditor(ed);
  } else if (act === "match-yes") {
    usePatient(ed.matches[+b.dataset.i].patient);
  } else if (act === "summarize") {
    b.disabled = true;
    try {
      const { summary } = await api("summary", { method: "POST", body: { patient: ed.patient, visit: ed.visit } });
      ed.visit.summary = summary;
      ed.dirty = true;
      const t = view.querySelector("[data-f='visit.summary']");
      t.value = summary;
      fitAll();
    } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
  } else if (act === "save") {
    await save();
  } else if (act === "print") {
    if (ed.dirty && !(await save())) return;
    renderPad();
    const title = document.title;
    document.title = `${(ed.patient.name ?? "Patient").replace(/[^\w]+/g, "_")}_${rxId(ed.seq)}_Prescription`; // the PDF's file name
    window.print();
    document.title = title;
  } else if (act === "del-visit") {
    if (!confirm("Delete this prescription, its photo and its chat?")) return;
    try { await api(`visits/${ed.visit_id}`, { method: "DELETE" }); const pid = ed.patient_id; ed = null; location.hash = `#/p/${pid}`; } catch (err) { toast(err.message, true); }
  } else if (act === "export") {
    try {
      const data = await api("backup");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      Object.assign(document.createElement("a"), { href: url, download: `clinicscan-backup-${dmy(today())}.json` }).click();
      URL.revokeObjectURL(url);
    } catch (err) { toast(err.message, true); }
  }
});

// ---------- Settings ----------
function showSettings() {
  const s = settings;
  const f = (k, lbl, hint = "") => `<label>${lbl}<input data-s="${k}" value="${esc(s[k] ?? "")}" />${hint && `<small>${hint}</small>`}</label>`;
  const area = (k, lbl, hint) => `<label>${lbl}<textarea data-s="${k}" rows="4">${esc(Array.isArray(s[k]) ? s[k].join("\n") : s[k] ?? "")}</textarea><small>${hint}</small></label>`;
  view.innerHTML = `
    <div class="head"><h1>Settings</h1></div>
    <form id="settings-form" class="settings">
      <section class="section"><h2>Prescription pad</h2>
        ${f("doctor_name", "Doctor's name")}
        ${area("doctor_title", "Degrees and posts", "One per line.")}
        ${f("clinic_name", "Clinic or hospital")}
        ${area("clinic_address", "Address and phone", "One per line.")}
        ${f("visiting_hours", "Footer", "For example, visiting hours.")}
        ${f("id_prefix", "Prescription ID prefix", "CSCR- gives CSCR-12.")}
        <label class="check"><input type="checkbox" data-s="preprinted" ${s.preprinted ? "checked" : ""} />Pads already have the header printed: print only the typed text</label>
      </section>
      <section class="section"><h2>Quick lines</h2>
        ${area("common_rx", "Common medicines", "One per line. Each becomes a button under Rx.")}
        ${area("common_history", "Common history lines", "One per line. Each becomes a button under Clinical history.")}
      </section>
      <section class="section"><h2>AI models</h2>
        ${f("model", "Scanning", "Free: gemini-3.5-flash-lite. If a model takes over 45 seconds, the free one is used.")}
        ${f("chat_model", "Chat", "Free: gemini-3.5-flash-lite.")}
      </section>
      <div class="row"><button class="btn primary" type="submit">${icon("check")}Save settings</button></div>
    </form>
    <section class="section settings"><h2>Backup</h2>
      <p class="muted">Download a copy of all records now and then. Photos stay in storage and are not in the file.</p>
      <div class="row"><button class="btn" data-act="export">${icon("download")}Download backup</button><label class="btn">${icon("upload")}Restore backup<input id="restore" type="file" accept="application/json" hidden /></label></div>
    </section>`;
  $("settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {};
    for (const el of e.target.querySelectorAll("[data-s]")) {
      const k = el.dataset.s;
      body[k] = el.type === "checkbox" ? el.checked : Array.isArray(settings[k]) ? el.value.split("\n").map((x) => x.trim()).filter(Boolean) : el.value.trim();
    }
    try { settings = await api("settings", { method: "PUT", body }); toast("Settings saved"); } catch (err) { toast(err.message, true); }
  });
  $("restore").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file || !confirm("Restore this backup? Records in it replace the same records here; others are kept.")) return;
    try { const r = await api("restore", { method: "POST", body: JSON.parse(await file.text()) }); toast(`Restored ${r.patients} patients and ${r.visits} prescriptions`); } catch (err) { toast(err.message, true); }
  });
}

// ---------- Start ----------
window.addEventListener("hashchange", route);
try {
  settings = await api("settings");
  route();
} catch (e) {
  view.innerHTML = `<div class="note error">${esc(e.message)}</div>`;
}
