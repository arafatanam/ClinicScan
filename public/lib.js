// Pure helpers shared by the page and the Worker (no DOM, no network), tested by `node test.mjs`.

export const PATIENT_FIELDS = ["name", "age", "sex", "reg_no", "phone", "blood_group", "address"];
export const VISIT_FIELDS = ["visit_date", "weight", "bsa", "concomitant_disease", "diagnosis", "summary"];
export const HISTORY_KINDS = ["diagnosis", "hp", "ihc", "investigation", "operation", "other"]; // also the print order

export const DEFAULT_SETTINGS = {
  clinic_name: "",
  doctor_name: "",
  doctor_title: "",   // degrees and posts, one per line
  clinic_address: "", // address and phone, one per line
  visiting_hours: "",
  id_prefix: "RX-",
  preprinted: false,  // print only the typed text, for pads with a printed header
  common_rx: ["Lexel 2.5mg", "Ositag 80mg", "Tamoxi 20mg", "Capecitabine 500mg", "Napadol (1+0+1)", "Daflon 500mg", "Mezest 160mg", "Rex (0+0+1)", "Syp. Mezest", "Cora Dx"],
  common_history: ["Ca Rt. Breast", "c̄ Axillary Mets", "Tru-Cut Biopsy Rt. Breast Lump", "Inv. Ductal Carcinoma NST Gr-II", "ER: , PR: , HER2: , Ki 67: ", "USG", "MRM", "BCS", "ALND", "Total Mastectomy"],
  model: "gemini-3.5-flash-lite",      // scanning. Free tier; read the test prescription right in ~8 s (gemini-3.8-flash timed out, Dec 2026)
  chat_model: "gemini-3.5-flash-lite", // chat. Free tier
};

export const CHAT_SYSTEM = `You are ClinicScan, an assistant to a doctor at a clinic in Bangladesh. The doctor is asking about one patient. Their saved record is below as JSON: the patient's details and their prescriptions (each with an id like RX-12 and a date). A photo of the prescription may be attached.

Rules:
- Answer from the record and the photo only. If something is not there, say so plainly. Never invent patient data.
- When you use a prescription, name it by its id and date, e.g. (RX-12, 12-01-2027). Never show any other internal id.
- Write every date as dd-mm-yyyy.
- Be brief, like a clinician's handover note: short bullet lists, standard abbreviations, **bold** for key values. No preamble.
- For a summary give: a one-line summary, diagnosis and receptor/biomarker results, treatment so far in date order, current medicines, and anything to double-check.
- Point out possible errors (an implausible dose, a line marked unclear) and missing information when relevant.
- You may discuss guidelines in general terms, but do not give orders or a prognosis. The doctor decides.`;

export const EXTRACTION_SYSTEM = `You read doctors' prescriptions for a clinic in Bangladesh, photographed on a phone. They are usually handwritten, in English, Bangla or both.

Your job is transcription: copy what the doctor wrote into the fields below. You do not diagnose or suggest treatment.

Fields:
- patient: name (keep Mr./Mrs. if written), age as written, sex, reg_no (patient ID or registration number), phone, address, blood_group.
- visit_date as "YYYY-MM-DD", or null.
- weight: kilograms as a plain number string (e.g. "58"), or null.
- concomitant_disease: e.g. "DM, HTN", or null.
- diagnosis: the diagnosis as written (e.g. "Ca Rt. Breast c̄ axillary mets"), or null. Do not repeat it in history.
- history: every other line of clinical history, findings, investigations, biopsy/histopathology, IHC or receptor results, operations and treatment so far, in the order written. kind is one of ${JSON.stringify(HISTORY_KINDS)}: hp = biopsy, FNAC, histopathology; ihc = IHC, receptors, markers; investigation = imaging and lab tests.
- summary: 2 to 4 plain lines for a busy doctor: who the patient is and the diagnosis (with stage and receptor status if written), key findings and treatment so far, current medicines in brief, and what is advised next. Only what is written; no Markdown.
- rx: every prescribed medicine with form, dose, frequency and duration exactly as written (e.g. "Tab. Napa 500mg 1+0+1 x 7 days"), then advice and follow-up lines.

Rules:
- Keep text as written, including shorthand (Ca, c/o, h/o, O/E, Rx, Adv, HPE, IHC, FNAC, -ve/+ve, 1+0+1, c̄). Never silently fix anything. If a dose or unit looks wrong, keep it, lower the confidence and add a flag.
- conf is your reading confidence for that line, 0 to 1. Below 0.6 means the doctor must check it.
- When handwriting allows more than one reading, put the best in text and the others in alt. Never choose the clinically sensible reading if the handwriting does not support it.
- Crossed-out text is not a line.
- One line per medicine: a dose, frequency, duration or "cont." written under a medicine belongs on that medicine's line.

Reply with ONLY a JSON object:
{
  "patient": {"name": string|null, "age": string|null, "sex": "female"|"male"|"other"|null, "reg_no": string|null, "phone": string|null, "address": string|null, "blood_group": string|null},
  "visit_date": string|null, "weight": string|null, "concomitant_disease": string|null, "diagnosis": string|null, "summary": string|null,
  "history": [{"text": string, "kind": string, "conf": number, "alt": [string]}],
  "rx": [{"text": string, "conf": number, "alt": [string]}],
  "legibility_issues": [string],
  "flags": [{"severity": "high"|"medium"|"low", "message": string}]
}`;

export const SUMMARY_SYSTEM = `Write a short summary of one prescription for a busy oncologist, from the RECORD given.
2 to 4 plain lines: the patient (name, age, sex) and diagnosis with stage or receptor status if written; key findings and treatment so far; current medicines in brief; what is advised next (tests, follow-up).
Use only what the record says. Do not add diagnoses, advice or prognosis. Keep the doctor's shorthand. Dates as dd-mm-yyyy. Plain text: no Markdown, no bullet symbols.`;

export function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Text of a Gemini response, without thought parts. */
export function textOf(resp) {
  return (resp?.candidates?.[0]?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("");
}

export function parseJSON(text) {
  return JSON.parse(String(text).replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, ""));
}

const str = (v) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, 2000));
const arr = (v) => (Array.isArray(v) ? v : []);

/** Prescription lines from the model or the browser: untrusted, so coerce. */
export function normalizeLines(v, withKind) {
  return arr(v).slice(0, 200).map((l) => (typeof l === "string" ? { text: l } : l)).filter((l) => str(l?.text)).map((l) => ({
    text: str(l.text).replace(/^\d{1,2}[.)]\s+/, ""), // the pad numbers lines itself
    ...(withKind ? { kind: HISTORY_KINDS.includes(l.kind) ? l.kind : guessKind(l.text) } : {}),
    conf: l.conf == null ? 1 : Math.min(1, Math.max(0, Number(l.conf) || 0)),
    alt: arr(l.alt).map(String).slice(0, 5),
  }));
}

export function normalizePatient(p = {}) {
  const out = Object.fromEntries(PATIENT_FIELDS.map((k) => [k, str(p?.[k])]));
  if (!["female", "male", "other"].includes(out.sex)) out.sex = sexFromName(out.name);
  return out;
}

export function normalizeVisit(v = {}) {
  const out = Object.fromEntries(VISIT_FIELDS.map((k) => [k, str(v?.[k])]));
  if (out.visit_date && !/^\d{4}-\d{2}-\d{2}$/.test(out.visit_date)) out.visit_date = null;
  return {
    ...out,
    rx: normalizeLines(v?.rx, false),
    history: normalizeLines(v?.history, true),
    legibility_issues: arr(v?.legibility_issues).map(String),
    flags: arr(v?.flags).map((f) => ({ severity: ["high", "medium", "low"].includes(f?.severity) ? f.severity : "medium", message: String(f?.message ?? f) })),
  };
}

/** The model's reading of a photo, in the shape the editor uses. */
export function normalizeReading(raw) {
  return { patient: normalizePatient(raw?.patient), ...normalizeVisit(raw) };
}

/** "Mr. Karim" → male, "Mrs. Rahima" → female, as the clinic's old app did. */
export function sexFromName(name) {
  if (/^\s*(mr|md)\b\.?/i.test(name ?? "")) return "male";
  if (/^\s*(mrs|ms|miss|mst)\b\.?/i.test(name ?? "")) return "female";
  return null;
}

export function guessKind(text) {
  const t = String(text).toLowerCase();
  if (/\b(ihc|er|pr|her-?2|ki-?\s?67|pd-?l1|triple)\b/.test(t)) return "ihc";
  if (/biopsy|fnac|hpe|h\/p|histo|carcinoma|\bgr-?\s?i/.test(t)) return "hp";
  if (/ectomy|\b(bcs|alnd|mrm|slnb|op[nt]?|operation|surgery)\b/.test(t)) return "operation";
  if (/\b(usg|ct|cect|mri|pet|x-?ray|cbc|lft|rft|s\.? ?creatinine|echo|ecg|mammo\w*)\b/.test(t)) return "investigation";
  if (/\bca\b|mets|δ|diagnosis|cancer|tumou?r/.test(t)) return "diagnosis";
  return "other";
}

export function sortHistory(lines) {
  return [...lines].sort((a, b) => HISTORY_KINDS.indexOf(a.kind ?? guessKind(a.text)) - HISTORY_KINDS.indexOf(b.kind ?? guessKind(b.text)));
}

/** Body surface area, Costeff formula: (4W + 7) / (W + 90). */
export function bsa(weight) {
  const w = parseFloat(weight);
  return w > 0 && w < 400 ? ((4 * w + 7) / (w + 90)).toFixed(2) : "";
}

export const normReg = (s) => String(s ?? "").toLowerCase().replace(/[\s\-/.#]/g, "");
export const phone10 = (s) => { const d = String(s ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
export const normName = (s) => String(s ?? "").toLowerCase().replace(/^\s*(mrs|mr|ms|miss|md|mst|dr)\b\.?/, "").replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Which saved patient this reading belongs to. auto = safe to save there without asking.
 * Phone alone never auto-matches: family members often share one phone.
 */
/** Saved patients a new reading could be, most likely first. Nothing is merged automatically: the user picks one or "new patient". */
export function matchPatients(p, candidates) {
  const reg = normReg(p?.reg_no), ph = phone10(p?.phone), nm = normName(p?.name);
  const loose = (a, b) => a && b && (a === b || (Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))));
  return candidates
    .map((c) => {
      const why = [reg && normReg(c.reg_no) === reg && "patient ID", ph && phone10(c.phone) === ph && "mobile", nm && loose(normName(c.name), nm) && "name"].filter(Boolean);
      const score = (why.includes("patient ID") ? 4 : 0) + (why.includes("mobile") ? 2 : 0) + (why.includes("name") ? 1 : 0);
      return { patient: c, by: why.join(", ").replace(/, ([^,]*)$/, " and $1"), likely: score >= 3, score };
    })
    .filter((m) => m.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ score, ...m }) => m);
}

/** wa.me link for a Bangladeshi mobile number (01XXXXXXXXX → 8801XXXXXXXXX). */
export function waLink(phone, text) {
  let d = String(phone ?? "").replace(/\D/g, "");
  if (/^01\d{9}$/.test(d)) d = "88" + d;
  else if (/^1\d{9}$/.test(d)) d = "880" + d;
  return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
}

export function ageLabel(age, sex) {
  if (!age) return "";
  return `${/^\d+$/.test(age) ? `${age} Yrs` : age}${sex ? ` [${sex[0].toUpperCase()}]` : ""}`;
}

/** "2026-12-10" → "10-12-2026". The clinic always reads dates as dd-mm-yyyy. */
export const dmy = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso ?? "") ? iso.split("-").reverse().join("-") : iso ?? "");

/** "10-12-2026", "10/12/26" or "10.12.2026" → "2026-12-10"; null if it is not a real date. */
export function parseDmy(s) {
  const m = /^\s*(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\s*$/.exec(s ?? "");
  if (!m) return null;
  const [d, mo, y] = [+m[1], +m[2], m[3].length === 2 ? 2000 + +m[3] : +m[3]];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCDate() !== d || t.getUTCMonth() !== mo - 1) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Split a server-sent-events buffer into complete chunks' text plus the unfinished remainder. */
export function takeSSE(buf) {
  const lines = buf.split(/\r?\n/);
  const rest = lines.pop();
  const texts = [];
  for (const l of lines) if (l.startsWith("data:")) { try { texts.push(textOf(JSON.parse(l.slice(5)))); } catch { /* not a JSON chunk */ } }
  return { texts, rest };
}

/** What the chat model sees: the record without internal ids, dates as dd-mm-yyyy, unclear lines marked. */
export function chatRecord(patient, visits, prefix) {
  const line = (l) => (l.conf < 0.6 ? `${l.text} (unclear handwriting${l.alt?.length ? `; could be ${l.alt.join(" / ")}` : ""})` : l.text);
  return {
    patient: Object.fromEntries(PATIENT_FIELDS.map((k) => [k, patient[k] ?? null])),
    prescriptions: visits.map((v) => ({
      id: `${prefix}${v.seq}`, date: dmy(v.visit_date) || null, weight_kg: v.weight, bsa: v.bsa, concomitant_disease: v.concomitant_disease,
      diagnosis: v.diagnosis, summary: v.summary ?? null, history: (v.history ?? []).map(line), rx: (v.rx ?? []).map(line), flags: (v.flags ?? []).map((f) => f.message),
    })),
  };
}

/** A small Markdown subset for chat answers. Escapes first, so model output can never inject HTML. */
export function renderMarkdown(src) {
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?![*\w])/g, "$1<em>$2</em>");
  let html = "", list = null;
  for (const line of escapeHtml(src).split("\n")) {
    const li = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)/);
    const tag = li ? (/\d/.test(li[1]) ? "ol" : "ul") : null;
    if (list && tag !== list) { html += `</${list}>`; list = null; }
    if (li) { if (!list) html += `<${(list = tag)}>`; html += `<li${/^\s{2,}/.test(line) ? ' class="sub"' : ""}>${inline(li[2])}</li>`; continue; } // indented = sub-point
    const h = line.match(/^#{1,4}\s+(.*)/);
    if (h) html += `<h4>${inline(h[1])}</h4>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  return list ? html + `</${list}>` : html;
}
