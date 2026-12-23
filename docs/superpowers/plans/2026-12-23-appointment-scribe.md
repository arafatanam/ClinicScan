# Appointment scribe Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record a whole appointment live in a chat, set aside off-topic talk, take the prescription photo by QR code from a phone at Done, then fill the draft as a scribe with crucial gaps in red.

**Architecture:** The page cuts the microphone audio into complete pieces at pauses and uploads each one. The Worker stores it in R2, writes it down with Gemini and keeps the lines in Postgres. Done reuses the photo flow and the chat endpoint (a `scribe` request in place of typed text), so the dose checks, the patient checks and "Confirm" all apply unchanged.

**Tech Stack:** Plain JS page, Cloudflare Worker, Neon Postgres, R2, Gemini `gemini-3.5-flash-lite`, MediaRecorder + Web Audio, vendored `qrcode-generator` (MIT, one file).

**Spec:** `docs/superpowers/specs/2026-12-23-appointment-scribe-design.md`

## Global Constraints

- Nothing goes into the record without the doctor's tap; medicines from a recording are marked `ai: "heard"` and need Confirm.
- Set-aside lines are never deleted; they are left out of the scribe request and of later chat context.
- A closed tab loses at most the piece being recorded (cut at a pause after 20 s, always by 45 s).
- Photo links: 128-bit random token, valid 15 minutes, one photo.
- Audio under R2 prefix `rec/`, deleted after 30 days by a bucket lifecycle rule; photo-link uploads under `snap/`, deleted after 1 day.
- No new dependencies except `public/qrcode.js`.

## Review Focus

- Two recordings open at once (laptop reloaded mid-recording): reopening shows the unfinished one with Resume and Done, never starts a second silently.
- A piece fails on the per-minute limit: it is retried, Done waits for it, the scribe never runs on a partial conversation without saying so.
- The photo at Done is of another patient: the recording moves with it to that patient's chat, and the scribe runs there.
- The phone opens an expired or used link: a clear message, no upload.
- Silence or room noise only: no lines and no scribe changes are invented.

---

### Task 1: Pure helpers (lib.js)

**Files:** Modify `public/lib.js`, `test.mjs`

**Interfaces — Produces:**
- `RECORD_SYSTEM: string` — writing down one piece: returns JSON `{lines: [{who: "doctor"|"patient"|"other", text, aside: boolean}]}`; same script and digit rules as `VOICE_SYSTEM`.
- `SCRIBE_PROMPT(transcript: string): string` — the scribe request.
- `transcriptText(parts): string` — non-aside lines as `Doctor: …` lines, in order.
- `missingDetails(patient, visit): string[]` — Name, Age, Sex, Weight, Diagnosis, then per medicine line "Strength of X", "How often: X", "How long: X".
- `UPDATE_TOOL` gains `conflicts: string[]` (conversation vs open draft); `normalizeUpdate` keeps it.

- [ ] Tests: `missingDetails({name:"A",age:"5",sex:"female"}, {weight:"58", diagnosis:"Ca", rx:[{text:"Tab. Napa 500mg 1+1+1 x 5 days"},{text:"Cap. Seclo"}]})` equals `["Strength of Seclo","How often: Seclo","How long: Seclo"]`; advice lines ("Drink plenty of water") are not checked; Bangla "চলবে"/"দিন" count as a duration; `transcriptText` drops aside lines.
- [ ] Implement, `node test.mjs` passes, commit.

### Task 2: Worker API

**Files:** Modify `worker/index.js`

- Tables `recordings (id uuid, patient_id uuid null, status text, started_at, ended_at)`, `recording_parts (recording_id, n int, seconds int, status text, lines jsonb, error text, primary key (recording_id, n))`, `photo_links (token text pk, patient_name text, expires_at, photo_key text, used boolean)`.
- `POST /api/recordings {patient_id?}` → `{id}`; `GET /api/recordings/:id` → `{recording, parts}`; `PATCH /api/recordings/:id {status?, patient_id?}`.
- `POST /api/recordings/:id/parts {n, seconds, audio?}`: with audio, store `rec/<id>/<n>`; then write down (context: the previous part's text) → part. Failure saves `status: "failed"` and returns the error status; a call without audio retries from R2.
- `PATCH /api/recordings/:id/parts/:n {lines}`; `GET /api/recordings/:id/parts/:n/audio`.
- `GET /api/patients/:id` also returns `recordings: [{…recording, parts}]`.
- `POST /api/messages`: a message whose `data.recording` is set moves that recording (and its message) to this patient.
- `chat` takes `scribe: <recording id>`: text = `SCRIBE_PROMPT(transcriptText(parts))`, tools `[UPDATE_TOOL]`, no user message stored; history substitutes each recording message with its transcript.
- `POST /api/photo-links {patient_name}` → `{token}`; `GET /api/photo-links/:token` → `{patient_name, status}` (`waiting|sent|expired|used`); `PUT /api/photo-links/:token {photo}`; `GET /api/photo-links/:token/photo` → `{photo}` once, then `used`.
- Patient delete removes its `rec/` audio; backup includes recordings and lines.
- [ ] Check with curl against `wrangler dev --remote` using generated Bangla audio; commit.

### Task 3: Recording in the chat (record.js, chat.js, styles)

**Files:** Create `public/record.js`; modify `public/chat.js`, `public/index.html`, `public/styles.css`

- **Record appointment** button in the chat title bar; while on: red dot, time, Pause/Resume, Done.
- Pieces cut at ≥ 600 ms below the noise level after 20 s, always at 45 s; uploads queued in order, retried every 10 s up to 10 times, then **Try again**.
- A recording message `{role: "model", text: "", data: {recording}}` in the log renders the block: lines by speaker, set-aside greyed with **Bring back**, **Set aside** on each line, a play button per piece, folded after Done.
- Unfinished recording on load (patient chat: status not done; new chat: id in `localStorage`) shows Resume/Done.
- Leaving the chat while recording asks first, then pauses.
- [ ] Browser test with a fake microphone (generated Bangla conversation with an interruption); commit.

### Task 4: Done, photo by QR, scribe, red list

**Files:** Modify `public/record.js`, `public/chat.js`, `public/app.js`, `public/styles.css`; create `public/qrcode.js`

- Done → wait for pieces → pop-up: QR of `<origin>/#/snap/<token>`, "choose a file on this computer", **Skip**; polls every 2 s.
- Photo → the existing `usePhoto` flow; then `say("", {scribe: id, heard: true})`. Skip → scribe straight away. A switch to another patient carries `{recording, scribe}`.
- `#/snap/<token>` page on the phone: name, **Take photo** (camera), **Send**/**Retake**, sent / expired messages.
- Red list above the draft's buttons from `missingDetails` plus `conflicts`.
- [ ] Browser test: full appointment, QR page in a second tab, Skip path, other-patient photo; commit.

### Task 5: Release

- [ ] R2 lifecycle rules (`rec/` 30 days, `snap/` 1 day); README; screen sweep; tests; deploy; push.
- [ ] Bangla test conversation file for the owner; quick English tutorial video.
