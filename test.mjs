// Run: node test.mjs
import assert from "node:assert/strict";
import { parseJSON, normalizeReading, normalizeVisit, matchPatients, bsa, sexFromName, guessKind, sortHistory, ageLabel, escapeHtml, dmy, parseDmy, takeSSE, chatRecord, renderMarkdown, samePerson, normalizeUpdate, applyUpdate, diffRecord, fieldHistory, touchesRx, checkDoses, hasChanges, medicineHistory, addMissedRemovals, missingDetails, transcriptText, dropUnsaidContinue } from "./public/lib.js";
import { verifyAccessJwt } from "./worker/auth.js";

assert.deepEqual(parseJSON('```json\n{"x":1}\n```'), { x: 1 });
assert.equal(escapeHtml(`<b a="x">`), "&lt;b a=&quot;x&quot;&gt;");

// Model output is coerced, not trusted.
const r = normalizeReading({ patient: { name: "Mrs. Rahima Begum", sex: "F" }, visit_date: "12/12/2026", rx: ["Tab. Napa", { text: " ", conf: 1 }, { text: "Cap. X", conf: 7 }], history: [{ text: "ER: 80%", kind: "zzz" }], flags: ["check"] });
assert.equal(r.patient.sex, "female"); // from "Mrs."
assert.equal(r.visit_date, null);
assert.deepEqual(r.rx.map((l) => [l.text, l.conf]), [["Tab. Napa", 1], ["Cap. X", 1]]);
assert.equal(normalizeVisit({ rx: ["2. Tab. Rex 0+0+1"] }).rx[0].text, "Tab. Rex 0+0+1");
assert.equal(r.history[0].kind, "ihc");
assert.deepEqual(r.flags, [{ severity: "medium", message: "check" }]);
assert.equal(normalizeVisit({ visit_date: "2026-12-15" }).visit_date, "2026-12-15");

assert.equal(sexFromName("Mr. Karim"), "male");
assert.equal(sexFromName("Mrs Rahima"), "female");
assert.equal(sexFromName("Rahima"), null);
assert.equal(bsa("60"), "1.65"); // (4*60+7)/(60+90)
assert.equal(bsa(""), "");
assert.equal(ageLabel("40", "female"), "40 Yrs [F]");

assert.equal(guessKind("Tru-Cut Biopsy Rt. Breast Lump"), "hp");
assert.equal(guessKind("ER: 80%, PR: 76%, Ki 67: 50%"), "ihc");
assert.equal(guessKind("MRM"), "operation");
assert.equal(guessKind("USG of W/A"), "investigation");
assert.equal(guessKind("Ca Rt. Breast"), "diagnosis");
assert.deepEqual(sortHistory([{ text: "MRM" }, { text: "Ca Rt. Breast" }, { text: "ER: 80%" }]).map((l) => l.text), ["Ca Rt. Breast", "ER: 80%", "MRM"]);


// Matching a returning patient.
const saved = [
  { id: "a", name: "Mrs. Rahima Begum", reg_no: "CSCR-1023", phone: "01711223344" },
  { id: "b", name: "Karim Uddin", reg_no: null, phone: "+8801811000000" },
];
assert.deepEqual(matchPatients({ reg_no: "cscr 1023", name: "Rahima Begum" }, saved), [{ patient: saved[0], by: "patient ID and name", likely: true }]);
assert.equal(matchPatients({ name: "Rahima Begum", phone: "01711-223344" }, saved)[0].likely, true);
assert.deepEqual(matchPatients({ name: "Fatema Begum", phone: "01711223344" }, saved).map((m) => [m.by, m.likely]), [["mobile", false]]); // shared family phone
assert.deepEqual(matchPatients({ name: "Mr. Karim Uddin" }, saved), [{ patient: saved[1], by: "name", likely: false }]);
assert.deepEqual(matchPatients({ name: "Someone Else" }, saved), []);
// Two saved patients with the same name: both offered.
assert.equal(matchPatients({ name: "Karim Uddin" }, [...saved, { id: "c", name: "Karim Uddin", phone: "01900000000" }]).length, 2);

// Access login token: signed by a test key.
const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const jwks = { keys: [{ ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "k1" }] };
const b64u = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
async function token(claims, kid = "k1") {
  const body = `${b64u({ alg: "RS256", kid })}.${b64u(claims)}`;
  return `${body}.${Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(body))).toString("base64url")}`;
}
const opts = { aud: "AUD", iss: "https://t.cloudflareaccess.com", now: 1000 };
const good = { aud: ["AUD"], iss: opts.iss, exp: 2000, email: "dr@clinic.bd" };
assert.equal((await verifyAccessJwt(await token(good), jwks, opts)).email, "dr@clinic.bd");
await assert.rejects(verifyAccessJwt(await token({ ...good, aud: ["OTHER"] }), jwks, opts), /audience/);
await assert.rejects(verifyAccessJwt(await token({ ...good, exp: 999 }), jwks, opts), /expired/);
await assert.rejects(verifyAccessJwt(await token(good, "k2"), jwks, opts), /unknown signing key/);
{ // tamper with a middle signature character (the last one partly encodes padding, so changing it can leave the bytes the same)
  const t = await token(good), i = t.lastIndexOf(".") + 20;
  await assert.rejects(verifyAccessJwt(t.slice(0, i) + (t[i] === "A" ? "B" : "A") + t.slice(i + 1), jwks, opts), /signature/);
}
await assert.rejects(verifyAccessJwt(null, jwks, opts), /missing/);

// Dates are always shown dd-mm-yyyy.
assert.equal(dmy("2026-12-10"), "10-12-2026");
assert.equal(parseDmy("10-12-2026"), "2026-12-10");
assert.equal(parseDmy("1/2/27"), "2027-02-01");
assert.equal(parseDmy("31-02-2026"), null);
assert.equal(parseDmy("2026-12-10"), null);

// Chat stream: a chunk split mid-line is kept for the next read; a bad line is skipped.
const chunk = (t) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}`;
const sse = `${chunk("Hel")}\n\ndata: {oops\n${chunk("lo")}\n\n`;
const s1 = takeSSE(sse.slice(0, 40)), s2 = takeSSE(s1.rest + sse.slice(40));
assert.equal([...s1.texts, ...s2.texts].join(""), "Hello");

// The chat model sees no internal ids, dates as dd-mm-yyyy, unclear lines marked.
const rec = chatRecord({ id: "uuid-1", name: "A" }, [{ id: "uuid-2", seq: "7", visit_date: "2026-12-10", rx: [{ text: "Tab. Rex", conf: 0.4, alt: ["Rax"] }], history: [] }], "RX-");
assert.equal(rec.prescriptions[0].id, "RX-7");
assert.equal(rec.prescriptions[0].date, "10-12-2026");
assert.match(rec.prescriptions[0].rx[0], /unclear handwriting; could be Rax/);
assert.ok(!JSON.stringify(rec).includes("uuid-"));

// Model output must never inject HTML.
assert.ok(!renderMarkdown("<img src=x onerror=alert(1)> **b**").includes("<img"));
assert.equal(renderMarkdown("- a\n- **b**\n\nok"), "<ul><li>a</li><li><strong>b</strong></li></ul><p>ok</p>");

assert.equal(renderMarkdown("- a\n  - b"), '<ul><li>a</li><li class="sub">b</li></ul>');

// A common name can have any number of saved patients: all are offered.
assert.equal(matchPatients({ name: "Rahima Begum" }, Array.from({ length: 8 }, (_, i) => ({ id: i, name: "Rahima Begum" }))).length, 8);

// Is a photo taken in X's chat of X?
const X = { name: "Mrs. Rahima Begum", reg_no: "CS-1", phone: "01711223344" };
assert.equal(samePerson({ name: "Rahima Begum" }, X), true);
assert.equal(samePerson({ name: "Karim Uddin" }, X), false);
assert.equal(samePerson({ name: "Rahima Begum", phone: "01900000000" }, X), false); // namesake
assert.equal(samePerson({ name: "Rohima Bgm", reg_no: "cs 1" }, X), true); // the ID settles a misread name
assert.equal(samePerson({ name: "Rahima Begum", reg_no: "CS-2" }, X), false);
assert.equal(samePerson({}, X), true); // nothing to compare

// Function calls arrive in the same stream as text.
assert.deepEqual(takeSSE(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "ok" }, { functionCall: { name: "update_record", args: { weight: "70" } } }] } }] })}\n`).calls, [{ name: "update_record", args: { weight: "70" } }]);

// Updates from chat.
const base = { patient: { name: "A", phone: null }, visit: { weight: "58", rx: [{ text: "Tab. Napa 500mg 1+0+1" }, { text: "Tab. Tamoxi 20mg 0+0+1" }], history: [] } };
const up = applyUpdate(base, normalizeUpdate({ weight: "70 kg", rx_remove: ["napa", "Tab. Zzz"], rx_add: ["Cap. Rex 1+0+0", "Tab. Chosen 5mg 1+0+0"], rx_ai: ["Tab. Chosen 5mg 1+0+0"], history_add: ["Hb 9.2"] }));
assert.equal(up.visit.weight, "70");
assert.deepEqual(applyUpdate(base, normalizeUpdate({ rx_add: ["Cap. Rex 1+0+0"], history_add: ["Hb 9.2"] }), true).visit.rx.map((l) => l.ai ?? false), [false, false, "heard"]); // sound-alike names: voice needs confirming
assert.deepEqual(up.visit.rx.map((l) => [l.text, !!l.ai]), [["Tab. Tamoxi 20mg 0+0+1", false], ["Cap. Rex 1+0+0", false], ["Tab. Chosen 5mg 1+0+0", true]]);
assert.deepEqual(up.missed, ["Tab. Zzz"]);
assert.deepEqual(up.rows[0], { field: "weight", old: "58", new: "70" });
assert.equal(base.visit.rx.length, 2); // the saved record is not touched
assert.deepEqual(applyUpdate(base, normalizeUpdate({ rx_remove: ["Tab."] })).missed, ["Tab."]); // could mean either: remove neither
assert.equal(normalizeUpdate({ weight: "heavy" }).weight, null);
assert.equal(touchesRx(normalizeUpdate({ weight: "70" })), false);

// A dose nobody gave never gets in as if the doctor said it (gemini-3.5-flash-lite invented one for "add omeprazole", Dec 2026).
const doses = (u, ctx) => { const c = checkDoses(normalizeUpdate(u), { said: [], saved: [], suggested: [], ...ctx }); return [c.update.rx_add, c.update.rx_ai, c.ask]; };
const ome = "Cap. Omeprazole 20mg 1+0+1 x 7 days";
assert.deepEqual(doses({ rx_add: [ome] }, { said: ["add omeprazole"], saved: ["Tab. Tamoxi 20mg 0+0+1"] }), [[], [], ["Omeprazole"]]); // another medicine's 20mg does not count
assert.deepEqual(doses({ rx_add: [ome] }, { said: ["add omeprazole 20mg 1+0+1 for 7 days"] }), [[ome], [], []]);
assert.deepEqual(doses({ rx_add: [ome] }, { said: ["add omeprazole 20mg", "twice a day for 7 days"] }), [[ome], [], []]); // given over two messages
assert.deepEqual(doses({ rx_add: [ome] }, { said: ["omeprazole 20mg 1+0+1"] })[2], ["Omeprazole"]); // the 7 days were made up
assert.deepEqual(doses({ rx_add: [ome] }, { said: ["repeat the omeprazole"], saved: [ome] }), [[ome], [], []]);
assert.deepEqual(doses({ rx_add: [ome] }, { said: ["yes add it"], suggested: [`Consider ${ome}`] }), [[ome], [ome], []]); // agreed to the AI's idea: needs confirming
assert.deepEqual(doses({ rx_add: [ome], rx_ai: [ome] }, { said: ["you choose"] }), [[ome], [ome], []]);
assert.deepEqual(doses({ rx_add: ["Omeprazole"] }, { said: ["add omeprazole"] }), [[], [], ["Omeprazole"]]);
assert.deepEqual(doses({ rx_add: ["Drink plenty of water"] }, { said: ["tell her to drink water"] })[0], ["Drink plenty of water"]);
assert.deepEqual(doses({ rx_add: ["Adv: CBC after 1 month"] }, { said: ["advise CBC in a month"] })[2], []);
assert.deepEqual(checkDoses(normalizeUpdate({ rx_add: ["Tab. Napa 650mg 1+1+1"], rx_remove: ["Tab. Napa 500mg"] }), { said: ["increase the napa"], saved: ["Tab. Napa 500mg"], suggested: [] }).update.rx_remove, []);
assert.equal(hasChanges(normalizeUpdate({})), false);
const removed = (said, u = { rx_add: ["x"] }) => addMissedRemovals(normalizeUpdate(u), said, ["Tab. Napa 500mg 1+0+1", "Tab. Tamoxi 20mg 0+0+1"]).rx_remove;
assert.deepEqual(removed("make today's prescription: remove the napa, and add Cap. Seclo 20mg"), ["Tab. Napa 500mg 1+0+1"]);
assert.deepEqual(removed("stop napa and tamoxi"), ["Tab. Napa 500mg 1+0+1", "Tab. Tamoxi 20mg 0+0+1"]);
assert.deepEqual(removed("remove napa but keep tamoxi"), ["Tab. Napa 500mg 1+0+1"]);
assert.deepEqual(removed("do not stop napa, add Seclo"), []);
assert.deepEqual(removed("remove napa", { rx_remove: ["Tab. Napa"] }), ["Tab. Napa"]);

// Past values are kept.
assert.deepEqual(diffRecord({ patient: X, visit: base.visit }, { patient: { ...X, phone: "018" }, visit: up.visit }).patient, [{ field: "phone", old: "01711223344", new: "018" }]);
assert.deepEqual(diffRecord({ patient: null, visit: null }, { patient: X, visit: base.visit }), { patient: [], visit: [] });
const vs = [{ id: "v2", visit_date: "2026-12-19", weight: "70" }, { id: "v1", visit_date: "2026-12-12", weight: "58" }, { id: "v0", visit_date: "2026-11-01", weight: "58" }];
const ch = [{ field: "weight", visit_id: "v2", old: "69", new: "70", created_at: "2026-12-19T06:00:00Z" }, { field: "weight", visit_id: "v2", old: "68", new: "69", created_at: "2026-12-19T05:00:00Z" }, { field: "phone", visit_id: null, old: "017", new: "018", created_at: "2026-12-18T20:00:00Z" }];
assert.deepEqual(fieldHistory("weight", {}, vs, ch).map((e) => [e.value, e.date]), [["70", "2026-12-19"], ["69", "2026-12-19"], ["68", "2026-12-19"], ["58", "2026-11-01"]]);
assert.deepEqual(fieldHistory("phone", { phone: "018" }, vs, ch), [{ value: "018", date: "2026-12-19" }, { value: "017", date: "2026-12-19", until: true }]);

// A medicine left out of the next prescription shows as stopped, even though no saved line was edited.
assert.deepEqual(medicineHistory([{ id: "b", visit_date: "2026-12-19", rx: [{ text: "T" }, { text: "R" }] }, { id: "w", visit_date: "2026-12-15", rx: [] }, { id: "a", visit_date: "2026-12-12", rx: [{ text: "N" }, { text: "T" }] }], []),
  [{ date: "2026-12-19", old: null, new: "R" }, { date: "2026-12-19", old: "N", new: null }]);

// The scribe's red list: crucial details still missing.
const pt = { name: "A", age: "50", sex: "female" };
assert.deepEqual(missingDetails(pt, { weight: "58", diagnosis: "Ca", rx: [{ text: "Tab. Napa 500mg 1+1+1 x 5 days" }, { text: "Cap. Seclo" }, { text: "Drink plenty of water" }] }), ["Strength of Seclo", "How often: Seclo", "How long: Seclo"]);
assert.deepEqual(missingDetails(pt, { weight: "58", diagnosis: "Ca", rx: [{ text: "Tab. Letrol 2.5 mg 0+0+1 চলবে" }, { text: "Cap. Seclo 20 mg 1+0+1 14 দিন" }, { text: "Inj. Zoledronic acid 4 mg every 3 weeks, 6 cycles" }] }), []);
assert.deepEqual(missingDetails({}, { rx: [] }), ["Name", "Age", "Sex", "Weight", "Diagnosis"]);
assert.deepEqual(missingDetails(pt, { weight: "58", diagnosis: "Ca", rx: [{ text: "Calcium tablet 1+0+0" }, { text: "Adv: tablets after meals" }] }), ["Strength of Calcium", "How long: Calcium"]);
assert.equal(transcriptText([{ lines: [{ who: "doctor", text: "কী সমস্যা?" }, { who: "other", text: "Sir, bed 4", aside: true }] }, { lines: [{ who: "patient", text: "বমি ভাব" }] }]), "Doctor: কী সমস্যা?\nPatient: বমি ভাব");
assert.deepEqual(normalizeUpdate({ conflicts: ["Seclo: 20 mg said, 40 mg written"] }).conflicts, ["Seclo: 20 mg said, 40 mg written"]);
assert.deepEqual(normalizeUpdate({ conflicts: ["Emistat: 8 mg 1+0+1 5 d said, 8 mg 1+0+1 5 d written", "Letrol: dose not specified in speech, cont. written"] }).conflicts, []);
assert.deepEqual(normalizeUpdate({ conflicts: [{ medicine: "Seclo", detail: "20 mg said, 40 mg written" }] }).conflicts, ["Seclo: 20 mg said, 40 mg written"]);
const talk = "Doctor: Letrol আগের মতো চলবে\nDoctor: আর ক্যালসিয়াম ট্যাবলেট প্রতিদিন একটা খাবেন\nDoctor: Calcium 500 mg daily";
assert.equal(dropUnsaidContinue("Calcium tablet 1+0+0 x cont.", talk), "Calcium tablet 1+0+0");
assert.equal(dropUnsaidContinue("Tab. Letrol 2.5 mg 0+0+1 - cont.", talk), "Tab. Letrol 2.5 mg 0+0+1 - cont.");
assert.equal(dropUnsaidContinue("Tab. Emistat 8 mg 1+0+1 x 5 days", talk), "Tab. Emistat 8 mg 1+0+1 x 5 days");

console.log("all checks passed");
