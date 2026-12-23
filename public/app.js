import { escapeHtml as esc, bsa, ageLabel, sexFromName, sortHistory, guessKind, aiNote, dmy, parseDmy, PATIENT_FIELDS } from "./lib.js";
import { icon } from "./icons.js";
import { $, api, toast, settings, today, rxId, patientNo, sexSelect, fillFromSaved, findMatches, saveEd, printEd, shrink } from "./core.js";
import { openChat, currentDraft, draftSaved, chatUnsaved, chatPatientId } from "./chat.js";

const view = $("view");
let ed = null; // the prescription open in the form

// ---------- Routing: #/ new chat, #/p/<id> a patient's chat, #/v/<id> a prescription's form, #/new the chat's draft in the form, #/settings ----------
for (const [id, name] of [["nav-people", "users"], ["nav-details", "file"], ["nav-settings", "settings"]]) $(id).insertAdjacentHTML("afterbegin", icon(name));

async function route() {
  const [, page, id] = location.hash.split("/");
  const inChat = !["v", "new", "settings", "snap"].includes(page);
  document.body.classList.toggle("snap", page === "snap");
  ed = null;
  document.body.dataset.pane = "";
  document.body.classList.toggle("page", !inChat);
  $("nav-settings").classList.toggle("on", page === "settings");
  try {
    if (page === "v") await showVisit(id);
    else if (page === "new") currentDraft() ? showEditor(currentDraft()) : location.replace("#/");
    else if (page === "settings") showSettings();
    else if (page === "snap") await showSnap(id);
    else await openChat(page === "p" ? id : null);
  } catch (e) {
    if (inChat) { document.body.classList.add("page"); }
    view.innerHTML = `<div class="note error">${esc(e.message)}</div><div class="row"><a class="btn" href="#/">${icon("chat")}New chat</a></div>`;
  }
  window.scrollTo(0, 0);
}

// Don't lose an unsaved prescription to a stray click or a closed tab. A chat's draft survives a visit to the form or Settings.
const chatHref = () => (chatPatientId() ? `#/p/${chatPatientId()}` : "#/");
const formUnsaved = () => ed?.dirty && !ed.inChat;
document.addEventListener("click", (e) => {
  const to = e.target.closest("a[href^='#']")?.getAttribute("href");
  if (to == null) return;
  const leavesChat = /^#\/(p\/|$)/.test(to) && to !== chatHref();
  if ((formUnsaved() || (leavesChat && chatUnsaved())) && !confirm("Leave without saving? What is not saved will be lost.")) e.preventDefault();
}, true);
window.addEventListener("beforeunload", (e) => { if (formUnsaved() || chatUnsaved()) e.preventDefault(); });

// ---------- Editor ----------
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
    <a href="${ed.inChat ? chatHref() : `#/p/${ed.patient_id}`}" class="back">${icon("back")}Back to chat</a>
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
function lineSection(key, title, chips) {
  const lines = ed.visit[key];
  return `<section class="section lines" data-section="${key}">
    <div class="section-head"><h3>${title}</h3>${key === "history" && lines.length > 1 ? `<button class="btn ghost small" data-act="sort">${icon("sort")}Sort</button>` : ""}</div>
    ${lines.map((l, i) => `
      <div class="line ${l.conf < 0.6 || l.ai ? "unsure" : ""}">
        <textarea rows="1" data-line="${key}.${i}" aria-label="${title} line ${i + 1}">${esc(l.text)}</textarea>
        <span class="line-btns">
          <button class="icon-btn" data-act="up" data-line="${key}.${i}" aria-label="Move up" ${i ? "" : "disabled"}>${icon("up")}</button>
          <button class="icon-btn" data-act="down" data-line="${key}.${i}" aria-label="Move down" ${i < lines.length - 1 ? "" : "disabled"}>${icon("down")}</button>
          <button class="icon-btn" data-act="remove" data-line="${key}.${i}" aria-label="Remove line">${icon("x")}</button>
        </span>
        ${l.ai ? `<div class="alts">${aiNote(l)} <button class="link" data-act="confirm-ai" data-line="${key}.${i}">Confirm it</button></div>` : ""}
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
  fillFromSaved(ed, p);
  // Moving a saved prescription: take the other patient's record as it is.
  if (moving) for (const k of PATIENT_FIELDS) ed.patient[k] = p[k] ?? "";
  Object.assign(ed, { changing: false, dirty: true });
  showEditor(ed);
  if (moving) toast(`Press Save to move this prescription to ${p.name || "that patient"}.`);
}

async function save(print = false) {
  const w = ed.visit.weight;
  if (!w || !bsa(w)) { toast("Enter the weight in kg. It is needed for the BSA.", true); view.querySelector("[data-f='visit.weight']")?.focus(); return false; }
  if (ed.dateText != null && ed.dateText.trim() && !parseDmy(ed.dateText)) { toast("Enter the date as dd-mm-yyyy.", true); view.querySelector("[data-date]")?.focus(); return false; }
  if (ed.visit.rx.some((l) => l.ai)) { toast("Confirm or remove the medicines marked yellow first.", true); return false; }
  const btn = view.querySelector("[data-act=save]");
  btn.disabled = true;
  try {
    await findMatches(ed);
    if (ed.matches?.length && !ed.patient_id && !ed.answered) {
      $("match").innerHTML = matchBanner();
      $("match").scrollIntoView({ block: "center" });
      toast("First choose: is this a saved patient or a new one?", true);
      return false;
    }
    const isNew = !ed.visit_id, r = await saveEd(ed);
    toast("Saved");
    if (ed.inChat) { if (print) printEd(ed); await draftSaved(ed, r, isNew); return true; }
    ed.saved_patient = { id: r.patient_id, ...ed.patient };
    showEditor(ed);
    if (print) printEd(ed);
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  } finally {
    btn.disabled = false;
  }
}

// ---------- Editor and page events ----------
view.addEventListener("input", (e) => {
  const t = e.target;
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
    Object.assign(ed.visit[key][i], { text: t.value, conf: 1, ai: false, ...(key === "history" ? { kind: guessKind(t.value) } : {}) });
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

  if (act === "up" || act === "down") {
    const j = act === "up" ? +i - 1 : +i + 1;
    [list[i], list[j]] = [list[j], list[i]];
    redraw();
  } else if (act === "remove") {
    list.splice(+i, 1);
    redraw();
  } else if (act === "alt") {
    Object.assign(list[i], { text: b.dataset.text, conf: 1 });
    redraw();
  } else if (act === "confirm-ai") {
    list[i].ai = false;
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
    if (ed.dirty || !ed.visit_id) await save(true);
    else printEd(ed);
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

// ---------- The phone's page from the QR code: one photo for the laptop ----------
async function showSnap(token) {
  const { patient_name, status } = await api(`photo-links/${token}`);
  const page = (body) => (view.innerHTML = `<div class="snap-page"><p class="brand">Clinic<span>Scan</span></p>${body}</div>`);
  const ended = { expired: "This code has expired. Press Done again on the laptop for a new one.", sent: "The photo was sent. You can close this page.", used: "The photo was sent. You can close this page." };
  if (ended[status]) return page(`<p class="snap-msg">${esc(ended[status])}</p>`);
  const take = (label, cls) => `<label class="btn ${cls} big">${icon("camera")}${label}<input type="file" accept="image/*" capture="environment" hidden /></label>`;
  page(`<h1>Prescription photo</h1><p class="muted">For ${esc(patient_name || "a new patient")}</p>${take("Take photo", "primary")}`);
  let photo = null;
  view.onchange = async (e) => {
    if (!e.target.files?.[0]) return;
    photo = await shrink(e.target.files[0]).catch(() => null);
    if (!photo) return toast("This photo could not be opened. Please take it again.", true);
    page(`<h1>Prescription photo</h1><p class="muted">For ${esc(patient_name || "a new patient")}</p><img class="snap-img" src="${esc(photo)}" alt="The photo" />
      <div class="row"><button class="btn primary big" id="snap-send">${icon("send")}Send</button>${take("Retake", "")}</div>`);
  };
  view.onclick = async (e) => {
    const b = e.target.closest("#snap-send");
    if (!b) return;
    b.disabled = true;
    try { await api(`photo-links/${token}`, { method: "PUT", body: { photo } }); page(`<p class="snap-msg">${icon("check")}Sent. You can close this page.</p>`); view.onchange = view.onclick = null; }
    catch (err) { toast(err.message, true); b.disabled = false; }
  };
}

// ---------- Settings ----------
function showSettings() {
  const s = settings;
  const f = (k, lbl, hint = "") => `<label>${lbl}<input data-s="${k}" value="${esc(s[k] ?? "")}" />${hint && `<small>${hint}</small>`}</label>`;
  const area = (k, lbl, hint) => `<label>${lbl}<textarea data-s="${k}" rows="4">${esc(Array.isArray(s[k]) ? s[k].join("\n") : s[k] ?? "")}</textarea><small>${hint}</small></label>`;
  view.innerHTML = `
    <a href="${chatHref()}" class="back">${icon("back")}Back to chat</a>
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
    try { Object.assign(settings, await api("settings", { method: "PUT", body })); toast("Settings saved"); } catch (err) { toast(err.message, true); }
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
  Object.assign(settings, await api("settings"));
  await route();
} catch (e) {
  document.body.classList.add("page");
  view.innerHTML = `<div class="note error">${esc(e.message)}</div>`;
}
