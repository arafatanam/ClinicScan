// Shared by the chat and the form: server calls, settings, saving and printing a prescription.
import { escapeHtml as esc, bsa, ageLabel, dmy, PATIENT_FIELDS } from "./lib.js";

export const $ = (id) => document.getElementById(id);
export const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time; shown as dd-mm-yyyy
export const settings = {}; // filled at start, updated in place
export const rxId = (seq) => (seq ? `${settings.id_prefix}${seq}` : "");
export const patientNo = (n) => (n ? `P-${String(n).padStart(4, "0")}` : "");

// ---------- Server ----------
export async function api(path, { method = "GET", body } = {}) {
  const r = await send(path, method, body);
  if (!(r.headers.get("content-type") ?? "").includes("json")) throw new Error(`Server error ${r.status}. Reload the page.`);
  const data = await r.json();
  if (!r.ok) throw new Error(data.error ?? `Error ${r.status}`);
  return data;
}
export async function send(path, method, body) {
  try {
    return await fetch(`/api/${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) });
  } catch {
    throw new Error("Can't reach the server. Check the internet connection and try again.");
  }
}

export function toast(msg, isError) {
  const t = $("toast");
  t.textContent = msg;
  t.className = `no-print show ${isError ? "error" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "no-print"), isError ? 6000 : 2500);
}

export function sexSelect(value, attr) {
  return `<select ${attr}="sex">${["", "female", "male", "other"].map((s) => `<option value="${s}" ${(value ?? "") === s ? "selected" : ""}>${s ? s[0].toUpperCase() + s.slice(1) : "Not set"}</option>`).join("")}</select>`;
}

// ---------- A prescription being edited: {visit_id, patient_id, patient, visit, photo, …} ----------
export function blankEditor(patient = null, last = null) {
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

/** Puts a reading under a saved patient: the saved name and ID are the reference; other fields take the newest reading. */
export function fillFromSaved(ed, p) {
  Object.assign(ed, { patient_id: p.id, saved_patient: p, answered: true, matches: null });
  for (const k of PATIENT_FIELDS) ed.patient[k] = k === "name" || k === "reg_no" ? p[k] || ed.patient[k] : ed.patient[k] || p[k] || "";
}

/** Asks the server who a new prescription could belong to, again whenever the name, ID or mobile changes. */
export async function findMatches(ed) {
  const who = JSON.stringify([ed.patient.name, ed.patient.reg_no, ed.patient.phone]);
  if (ed.patient_id || who === ed.who) return;
  const { matches } = await api("match", { method: "POST", body: ed.patient });
  Object.assign(ed, { who, matches, answered: false });
}

export async function saveEd(ed) {
  const body = { patient_id: ed.patient_id, patient: ed.patient, visit: { ...ed.visit, bsa: bsa(ed.visit.weight) }, photo: ed.visit_id ? undefined : ed.photo ?? undefined };
  const r = await api(ed.visit_id ? `visits/${ed.visit_id}` : "visits", { method: ed.visit_id ? "PUT" : "POST", body });
  Object.assign(ed, { visit_id: r.visit_id, seq: r.seq, patient_id: r.patient_id, photo_key: ed.photo ? r.visit_id : ed.photo_key, dirty: false, matches: null, dateText: null });
  return r;
}

// ---------- Printing ----------
function renderPad(ed) {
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

export function printEd(ed) {
  renderPad(ed);
  const title = document.title;
  document.title = `${(ed.patient.name || "Patient").replace(/[^\p{L}\p{M}\p{N}]+/gu, "_")}_${rxId(ed.seq)}_Prescription`; // the PDF's file name
  window.print();
  document.title = title;
}

// ---------- Photos ----------
export async function shrink(file) {
  try { // phone photos: about 2000 px is plenty to read and quick to upload
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement("canvas"), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.88);
  } catch { // e.g. HEIC the browser can't decode: send as-is
    return asDataUrl(file);
  }
}
export const asDataUrl = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
export const nonEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));
