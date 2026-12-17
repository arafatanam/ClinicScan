// Run: node test.mjs
import assert from "node:assert/strict";
import { parseJSON, normalizeReading, normalizeVisit, matchPatients, bsa, sexFromName, guessKind, sortHistory, waLink, ageLabel, escapeHtml, dmy, parseDmy, takeSSE, chatRecord, renderMarkdown } from "./public/lib.js";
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

assert.equal(waLink("01711-223344", "hi"), "https://wa.me/8801711223344?text=hi");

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

console.log("all checks passed");
