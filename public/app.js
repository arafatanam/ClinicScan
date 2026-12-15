import { escapeHtml as esc, bsa, ageLabel, sexFromName, sortHistory, guessKind, waLink, PATIENT_FIELDS } from "./lib.js";

const $ = (id) => document.getElementById(id);
const view = $("view");
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time
const dmy = (d) => (d ? d.split("-").reverse().join("/") : "");
const rxId = (seq) => (seq ? `${settings.id_prefix}${seq}` : "");
let settings = {};
let ed = null; // the prescription open in the editor
let photoFor = null; // patient a scan is for, when started from their page

// ---------- Server ----------
async function api(path, { method = "GET", body } = {}) {
  let r;
  try {
    r = await fetch(`/api/${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the server. Check the internet connection, or reload the page to log in again.");
  }
  if (!(r.headers.get("content-type") ?? "").includes("json")) throw new Error(`Server error ${r.status}. Reload the page to log in again.`);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? `Error ${r.status}`);
  return data;
}

function toast(msg, isError) {
  const t = $("toast");
  t.textContent = msg;
  t.className = `show ${isError ? "error" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = ""), isError ? 6000 : 2500);
}

// ---------- Routing: #/ list, #/p/<id> patient, #/v/<id> prescription, #/new, #/settings ----------
async function route() {
  const [, page, id] = location.hash.split("/");
  if (page !== "new") ed = null; // #/new shows the editor prepared by a scan or "New prescription"
  try {
    if (page === "p") await showPatient(id);
    else if (page === "v") await showVisit(id);
    else if (page === "new") showEditor(ed ?? blankEditor());
    else if (page === "settings") showSettings();
    else await showList();
  } catch (e) {
    view.innerHTML = `<div class="box error">${esc(e.message)}</div>`;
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
    <div class="actions-big">
      <button class="primary big" data-act="scan">📷 Scan prescription</button>
      <a class="button big" href="#/new">✎ Write prescription</a>
    </div>
    <input id="search" class="search" type="search" placeholder="Search name, patient ID or mobile" value="${esc(q)}" autocomplete="off" />
    <div id="list"><p class="muted">Loading…</p></div>`;
  await fillList(q);
}

async function fillList(q) {
  const rows = await api(`patients?q=${encodeURIComponent(q)}`);
  $("list").innerHTML = rows.length ? `
    <div class="table">
      <div class="tr th"><span>ID</span><span>Date</span><span>Name</span><span>Age / Sex</span><span>Weight · BSA</span><span>Diagnosis</span></div>
      ${rows.map((p) => `
        <a class="tr" href="#/p/${p.id}">
          <span class="muted">${esc(rxId(p.seq) || p.reg_no || "")}</span>
          <span>${esc(dmy(p.visit_date))}</span>
          <strong>${esc(p.name || "Unnamed")}</strong>
          <span>${esc(ageLabel(p.age, p.sex))}</span>
          <span>${p.weight ? `${esc(p.weight)} kg${p.bsa ? ` · ${esc(p.bsa)} m²` : ""}` : ""}</span>
          <span class="dx">${esc(p.diagnosis ?? "")}</span>
        </a>`).join("")}
    </div>` : `<p class="muted empty">${q ? "No patient matches that." : "No patients yet. Scan or write a prescription to add the first one."}</p>`;
}

// ---------- Patient page ----------
async function showPatient(id) {
  const { patient: p, visits } = await api(`patients/${id}`);
  const field = (k, lbl, type = "text") => `<label>${lbl}<input data-pf="${k}" type="${type}" value="${esc(p[k] ?? "")}" /></label>`;
  view.innerHTML = `
    <a href="#/" class="back">← Patients</a>
    <h1>${esc(p.name || "Unnamed patient")} <span class="muted">${esc(ageLabel(p.age, p.sex))}</span></h1>
    <div class="actions-big">
      <button class="primary big" data-act="scan" data-for="${p.id}">📷 Scan prescription</button>
      <button class="big" data-act="new-for" data-id="${p.id}">✎ New prescription</button>
    </div>
    <details class="box"><summary>Patient details</summary>
      <form id="patient-form" class="grid">
        ${field("name", "Name")}${field("age", "Age")}
        <label>Sex${sexSelect(p.sex, "data-pf")}</label>
        ${field("reg_no", "Patient ID")}${field("phone", "Mobile", "tel")}${field("blood_group", "Blood group")}
        ${field("address", "Address")}
        <div class="row"><button class="primary" type="submit">Save details</button><button type="button" class="danger" data-act="del-patient" data-id="${p.id}">Delete patient</button></div>
      </form>
    </details>
    <h2>Prescriptions (${visits.length})</h2>
    <div class="visits">${visits.map((v) => `
      <a class="visit" href="#/v/${v.id}">
        ${v.photo_key ? `<img src="/api/photos/${v.photo_key}" alt="" loading="lazy" />` : `<span class="noimg">✎</span>`}
        <span><strong>${esc(dmy(v.visit_date) || "No date")}</strong> <span class="muted">${esc(rxId(v.seq))}</span><br>${esc(v.diagnosis ?? "")}</span>
      </a>`).join("") || `<p class="muted">None yet.</p>`}</div>`;
  $("patient-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = Object.fromEntries([...e.target.querySelectorAll("[data-pf]")].map((i) => [i.dataset.pf, i.value]));
    try { await api(`patients/${p.id}`, { method: "PATCH", body }); toast("Saved"); showPatient(p.id); } catch (err) { toast(err.message, true); }
  });
  showPatient.last = { patient: p, visits };
}

function sexSelect(value, attr) {
  return `<select ${attr}="sex">${["", "female", "male", "other"].map((s) => `<option value="${s}" ${(value ?? "") === s ? "selected" : ""}>${s || "—"}</option>`).join("")}</select>`;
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
    visit: { ...visit, visit_date: visit.visit_date ?? "" },
  });
}

function showEditor(e) {
  ed = e;
  const v = ed.visit, p = ed.patient;
  const f = (path, lbl, type = "text", extra = "") => {
    const [obj, k] = path.split(".");
    return `<label>${lbl}<input data-f="${path}" type="${type}" value="${esc(ed[obj][k] ?? "")}" ${extra} /></label>`;
  };
  const photoSrc = ed.photo ?? (ed.photo_key ? `/api/photos/${ed.photo_key}` : null);
  view.innerHTML = `
    <a href="${ed.patient_id ? `#/p/${ed.patient_id}` : "#/"}" class="back">← ${ed.patient_id ? "Patient" : "Patients"}</a>
    <div class="editor ${photoSrc ? "with-photo" : ""}">
      ${photoSrc ? `<figure class="photo"><a href="${esc(photoSrc)}" target="_blank" rel="noopener"><img src="${esc(photoSrc)}" alt="Prescription photo" /></a><figcaption class="muted small">Tap to open full size</figcaption></figure>` : ""}
      <div class="form">
        <div id="match">${matchBanner()}</div>
        ${v.flags?.length || v.legibility_issues?.length ? `<div class="box warn">
          ${(v.flags ?? []).map((x) => `<div><b>${esc(x.severity)}</b> ${esc(x.message)}</div>`).join("")}
          ${(v.legibility_issues ?? []).map((x) => `<div>⚠ ${esc(x)}</div>`).join("")}</div>` : ""}
        <div class="grid">
          ${f("patient.name", "Name")}${f("visit.visit_date", "Date", "date")}
          ${f("patient.age", "Age")}<label>Sex${sexSelect(p.sex, "data-f-sex")}</label>
          ${f("patient.blood_group", "Blood group")}${f("patient.reg_no", "Patient ID")}
          ${f("visit.weight", "Weight (kg) *", "text", `inputmode="decimal" required`)}<label>BSA (Costeff)<output id="bsa">${bsa(v.weight) || "—"}</output></label>
          ${f("visit.concomitant_disease", "Concomitant disease")}${f("patient.phone", "Mobile", "tel")}
          <div class="wide">${f("patient.address", "Address")}</div>
          <div class="wide">${f("visit.diagnosis", "Diagnosis")}</div>
        </div>
        ${lineSection("rx", "Rx / medication", settings.common_rx)}
        ${lineSection("history", "Clinical history", settings.common_history)}
        <div class="savebar">
          ${ed.visit_id ? `<button class="danger" data-act="del-visit">Delete</button>` : ""}
          <span class="muted small">${ed.seq ? esc(rxId(ed.seq)) : "Not saved yet"}</span>
          <button data-act="whatsapp">WhatsApp</button>
          <button data-act="print">Print / PDF</button>
          <button class="primary" data-act="save">Save</button>
        </div>
      </div>
    </div>`;
}

function lineSection(key, title, chips) {
  const lines = ed.visit[key];
  return `<section class="lines" data-section="${key}">
    <div class="lines-head"><h3>${title}</h3>${key === "history" ? `<button class="small" data-act="sort">⇅ Sort</button>` : ""}</div>
    ${lines.map((l, i) => `
      <div class="line ${l.conf < 0.6 ? "unsure" : ""}">
        <textarea rows="1" data-line="${key}.${i}" aria-label="${title} line ${i + 1}">${esc(l.text)}</textarea>
        <span class="line-btns">
          <button class="icon" data-act="up" data-line="${key}.${i}" aria-label="Move up" ${i ? "" : "disabled"}>↑</button>
          <button class="icon" data-act="down" data-line="${key}.${i}" aria-label="Move down" ${i < lines.length - 1 ? "" : "disabled"}>↓</button>
          <button class="icon" data-act="remove" data-line="${key}.${i}" aria-label="Remove line">×</button>
        </span>
        ${l.conf < 0.6 ? `<div class="alts">Unclear handwriting, please check.${(l.alt ?? []).map((a) => ` <button class="chip" data-act="alt" data-line="${key}.${i}" data-text="${esc(a)}">or “${esc(a)}”?</button>`).join("")}</div>` : ""}
      </div>`).join("")}
    <div class="chips">
      <button class="chip add" data-act="add" data-key="${key}">+ New line</button>
      ${chips.map((c) => `<button class="chip" data-act="add" data-key="${key}" data-text="${esc(c)}">+ ${esc(c)}</button>`).join("")}
    </div>
  </section>`;
}

function matchBanner() {
  if (ed.changing) return `<div class="box">
    <label>Find the patient<input id="pick-q" type="search" placeholder="Name, patient ID or mobile" autocomplete="off" /></label>
    <div id="pick-list"></div>
    <div class="row"><button data-act="pick-new">New patient</button><button data-act="pick-cancel">Cancel</button></div></div>`;
  const m = ed.match;
  const who = (x) => `<strong>${esc(x.name || "Unnamed")}</strong> ${esc([ageLabel(x.age, x.sex), x.reg_no && `ID ${x.reg_no}`, x.phone].filter(Boolean).join(" · "))}`;
  if (m && !m.auto && !ed.patient_id && !ed.answered) return `<div class="box ask">
    Same ${esc(m.by)} as a saved patient. Is this ${who(m.patient)}?
    <div class="row"><button class="primary" data-act="match-yes">Yes, same patient</button><button data-act="pick-new">No, new patient</button></div></div>`;
  const label = ed.patient_id
    ? `Saving to ${who(ed.saved_patient ?? (m?.patient.id === ed.patient_id ? m.patient : ed.patient))}${m?.auto && m.patient.id === ed.patient_id ? ` <span class="tag">matched by ${esc(m.by)}</span>` : ""}`
    : `Saving as a <strong>new patient</strong>`;
  return `<div class="box match">${label} <button class="link" data-act="change">change</button></div>`;
}

function usePatient(p) {
  ed.patient_id = p.id;
  ed.saved_patient = p;
  ed.answered = true;
  ed.changing = false;
  // The saved record's name and ID are the reference; other fields take the newest reading.
  for (const k of PATIENT_FIELDS) ed.patient[k] = k === "name" || k === "reg_no" ? p[k] || ed.patient[k] : ed.patient[k] || p[k] || "";
  ed.dirty = true;
  showEditor(ed);
}

async function save() {
  const w = ed.visit.weight;
  if (!w || !bsa(w)) { toast("Enter the weight in kg (needed for BSA).", true); document.querySelector("[data-f='visit.weight']")?.focus(); return false; }
  const body = { patient_id: ed.patient_id, patient: ed.patient, visit: { ...ed.visit, bsa: bsa(w) }, photo: ed.visit_id ? undefined : ed.photo ?? undefined };
  const btn = view.querySelector("[data-act=save]");
  btn.disabled = true;
  try {
    const r = await api(ed.visit_id ? `visits/${ed.visit_id}` : "visits", { method: ed.visit_id ? "PUT" : "POST", body });
    Object.assign(ed, { visit_id: r.visit_id, seq: r.seq, patient_id: r.patient_id, photo_key: ed.photo ? r.visit_id : ed.photo_key, dirty: false, match: null });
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
        ${v.diagnosis ? `<p><b>Δ</b> ${esc(v.diagnosis)}</p>` : ""}
        <ul>${v.history.map((l) => `<li>${esc(l.text)}</li>`).join("")}</ul></section>
    </div>
    ${s.preprinted || !s.visiting_hours ? "" : `<footer class="pad-foot">${esc(s.visiting_hours)}</footer>`}`;
}

function prescriptionText() {
  const p = ed.patient, v = ed.visit;
  return [settings.clinic_name, settings.doctor_name, "", `${p.name ?? ""}${p.age ? `, ${ageLabel(p.age, p.sex)}` : ""}`, `Date: ${dmy(v.visit_date)}  ${rxId(ed.seq)}`,
    v.diagnosis && `Diagnosis: ${v.diagnosis}`, "", "Rx:", ...v.rx.map((l, i) => `${i + 1}. ${l.text}`)].filter((x) => x != null).join("\n").trim();
}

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

$("photo-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const forPatient = photoFor;
  let photo;
  try { photo = await shrink(file); } catch (err) { return toast(`Could not open the photo: ${err.message}`, true); }
  view.innerHTML = `<div class="reading"><img src="${esc(photo)}" alt="" /><p><span class="spinner"></span> Reading the prescription… this takes about 10–30 seconds.</p></div>`;
  try {
    const { reading, match } = await api("read", { method: "POST", body: { photo } });
    const e2 = blankEditor();
    Object.assign(e2, { photo, match, dirty: true, patient: { ...e2.patient, ...nonEmpty(reading.patient) } });
    Object.assign(e2.visit, { ...nonEmpty(reading), rx: reading.rx, history: reading.history, flags: reading.flags, legibility_issues: reading.legibility_issues, visit_date: reading.visit_date || today() });
    delete e2.visit.patient;
    ed = e2;
    if (forPatient) usePatient(forPatient);
    else if (match?.auto) usePatient(match.patient);
    else showEditor(ed);
    if (location.hash !== "#/new") history.replaceState(null, "", "#/new");
  } catch (err) {
    view.innerHTML = `<div class="box error">${esc(err.message)}</div><div class="actions-big"><button class="primary big" data-act="scan">📷 Try again</button><a class="button big" href="#/">Back</a></div>`;
  }
});
const nonEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));

// ---------- Editor and page events ----------
view.addEventListener("input", (e) => {
  const t = e.target;
  if (!ed) return;
  if (t.dataset.f) {
    const [obj, k] = t.dataset.f.split(".");
    ed[obj][k] = t.value;
    ed.dirty = true;
    if (k === "weight") $("bsa").textContent = bsa(t.value) || "—";
    if (k === "name" && sexFromName(t.value) && !ed.patient.sex) { ed.patient.sex = sexFromName(t.value); view.querySelector("[data-f-sex]").value = ed.patient.sex; }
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
      const rows = await api(`patients?q=${encodeURIComponent(t.value.trim())}`).catch((err) => (toast(err.message, true), []));
      $("pick-list").innerHTML = rows.slice(0, 8).map((p, i) => `<button class="pick" data-act="pick" data-i="${i}">${esc(p.name || "Unnamed")} <span class="muted">${esc([ageLabel(p.age, p.sex), p.reg_no, p.phone].filter(Boolean).join(" · "))}</span></button>`).join("") || `<p class="muted small">No match.</p>`;
      view.pickRows = rows;
    }, 250);
  } else if (t.id === "search") {
    clearTimeout(view.searchTimer);
    view.searchTimer = setTimeout(() => fillList(t.value.trim()).catch((err) => toast(err.message, true)), 250);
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
    photoFor = b.dataset.for ? showPatient.last.patient : null;
    $("photo-input").click();
  } else if (act === "new-for") {
    const { patient, visits } = showPatient.last;
    ed = blankEditor(patient, visits[0]);
    location.hash = "#/new";
  } else if (act === "del-patient") {
    if (!confirm("Delete this patient and all their prescriptions and photos? This cannot be undone.")) return;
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
    if (!text) view.querySelector(`[data-section=${b.dataset.key}] .line:last-of-type textarea`)?.focus();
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
    $("match").innerHTML = matchBanner();
  } else if (act === "match-yes") {
    usePatient(ed.match.patient);
  } else if (act === "save") {
    await save();
  } else if (act === "print") {
    if (ed.dirty && !(await save())) return;
    renderPad();
    const title = document.title;
    document.title = `${(ed.patient.name ?? "Patient").replace(/[^\w]+/g, "_")}_${rxId(ed.seq)}_Prescription`; // the PDF's file name
    window.print();
    document.title = title;
  } else if (act === "whatsapp") {
    if (ed.dirty && !(await save())) return;
    window.open(waLink(ed.patient.phone, prescriptionText()), "_blank", "noopener");
  } else if (act === "del-visit") {
    if (!confirm("Delete this prescription and its photo?")) return;
    try { await api(`visits/${ed.visit_id}`, { method: "DELETE" }); const pid = ed.patient_id; ed = null; location.hash = `#/p/${pid}`; } catch (err) { toast(err.message, true); }
  } else if (act === "export") {
    try {
      const data = await api("backup");
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
      Object.assign(document.createElement("a"), { href: url, download: `clinicscan-backup-${today()}.json` }).click();
      URL.revokeObjectURL(url);
    } catch (err) { toast(err.message, true); }
  }
});

// ---------- Settings ----------
function showSettings() {
  const s = settings;
  const f = (k, lbl, hint = "") => `<label>${lbl}<input data-s="${k}" value="${esc(s[k] ?? "")}" />${hint && `<small class="muted">${hint}</small>`}</label>`;
  const area = (k, lbl, hint) => `<label>${lbl}<textarea data-s="${k}" rows="4">${esc(Array.isArray(s[k]) ? s[k].join("\n") : s[k] ?? "")}</textarea><small class="muted">${hint}</small></label>`;
  view.innerHTML = `
    <h1>Settings</h1>
    <form id="settings-form" class="stack">
      <h2>Prescription pad</h2>
      ${f("doctor_name", "Doctor's name")}
      ${area("doctor_title", "Degrees and posts", "One per line.")}
      ${f("clinic_name", "Clinic / hospital name")}
      ${area("clinic_address", "Address and phone", "One per line.")}
      ${f("visiting_hours", "Footer (e.g. visiting hours)")}
      ${f("id_prefix", "Prescription ID prefix", "e.g. CSCR- gives CSCR-12")}
      <label class="check"><input type="checkbox" data-s="preprinted" ${s.preprinted ? "checked" : ""} /> Printing on pads that already have the header (print only the typed text)</label>
      <h2>One-tap lines</h2>
      ${area("common_rx", "Common medicines", "One per line. They appear as + buttons under Rx.")}
      ${area("common_history", "Common history lines", "One per line. They appear as + buttons under Clinical history.")}
      <h2>AI</h2>
      ${f("model", "Gemini model", "gemini-3.5-flash-lite is fast (about 10 s). gemini-3.8-flash may read messy handwriting better but can be slow; if it takes over 45 s the fast model is used.")}
      <div class="row"><button class="primary" type="submit">Save settings</button></div>
    </form>
    <h2>Backup</h2>
    <p class="muted">Records are stored in the clinic database. Download a copy now and then; photos stay in storage and are not in the file.</p>
    <div class="row"><button data-act="export">Download backup</button><label class="button">Restore backup<input id="restore" type="file" accept="application/json" hidden /></label></div>`;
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
    try { const r = await api("restore", { method: "POST", body: JSON.parse(await file.text()) }); toast(`Restored ${r.patients} patients, ${r.visits} prescriptions`); } catch (err) { toast(err.message, true); }
  });
}

// ---------- Start ----------
window.addEventListener("hashchange", route);
try {
  settings = await api("settings");
  route();
} catch (e) {
  view.innerHTML = `<div class="box error">${esc(e.message)}</div>`;
}
