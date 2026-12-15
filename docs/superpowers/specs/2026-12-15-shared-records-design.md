# Shared patient records: scan, review, save

Date: 2026-12-15. Status: draft for approval.

## Why

Typing patient records by hand takes the clinic too long. Staff should be able to photograph a prescription and have the AI fill in the record. The doctor then checks it, corrects it and saves it. A new patient gets a new record. A returning patient's visit is added to their existing record. Staff and the doctor use different devices, so records must live in a shared database instead of one browser.

## Goals

- Photo → AI reading → editable review form → Save. Nothing is saved before Save.
- Returning patients are found and matched automatically when that is safe.
- One shared database behind a login, usable from a phone and a computer.
- A generic name and a simpler interface than the current chat.

## Non-goals

- The AI does not make its own diagnosis. It copies the diagnosis the doctor wrote (as the current prompt does). *(My call. The owner did not answer this; flagged for confirmation.)*
- No separate staff and doctor roles: everyone who can log in can review and save. Each saved visit records who saved it. *(My call.)*
- No offline mode and no syncing of the old browser-only records, except a one-time import of a backup file. *(My call.)*

## Anti-goals (a failure even if it works)

- A visit saved to the wrong patient.
- Patient records reachable without logging in.
- The AI's reading saved without a person checking it.

## Approaches considered

1. **Supabase**: database, login and photo storage in one service; the site talks to it directly. Little new code, but a second provider, and free projects pause after 7 idle days.
2. **Cloudflare only (D1 + R2 + Access)**: one provider, no login code, but D1 is SQLite and the owner preferred Postgres.
3. **Neon + Cloudflare (chosen by the owner)**: Neon Postgres for the records; Cloudflare for everything else: hosting, the AI service, photo storage (R2) and login (Access). Neon sleeps when idle and wakes in under a second.

## Design

### Hosting and login
- The existing Worker (renamed, see Name) serves the site's static files as Worker assets, as well as the API and the AI service. GitHub Pages is retired. Because the site and API share one address, CORS and `ALLOWED_ORIGINS` go away.
- **Cloudflare Access** guards the Worker's whole address: each user logs in with their email and a one-time code. The owner manages the allowed emails in the Cloudflare dashboard.
- The Worker also verifies the `Cf-Access-Jwt-Assertion` token on every `/api` request, using the team's public keys and audience tag. It rejects the request if the token is missing or invalid, and takes the user's email from it. Access in front is not enough on its own.

### Data (Neon Postgres, from the Worker via `@neondatabase/serverless`, secret `DATABASE_URL`)
```sql
patients(id uuid pk, name text, age text, sex text, reg_no text, phone text, notes text,
         created_at timestamptz, updated_at timestamptz)
visits(id uuid pk, patient_id uuid fk → patients on delete cascade, visit_date date,
       title text, diagnosis text, facts jsonb, flags jsonb, photo_key text,
       saved_by text, created_at timestamptz)
index on patients(reg_no), patients(phone), lower(patients.name)
```
`facts` keeps today's fact shape (category, label, value, source_quote, confidence, alternative_readings) as an array.

### Photos (Cloudflare R2, bound to the Worker)
- One object per visit, key = visit id. The browser shrinks images to about 2000 px before upload (existing `prepare`).
- The photo is served only through `GET /api/photos/:key`, behind the same login check.

### API (in the Worker)
- `POST /api/read`: takes a photo and returns the AI's reading plus a **match suggestion**. Nothing is stored.
- `POST /api/visits`: saves the photo to R2, creates the patient (if new) or updates them, and inserts the visit, in one database transaction.
- `GET /api/patients?q=` (search by name, Reg. no. or phone), `GET /api/patients/:id` (with visits), `PATCH /api/patients/:id`, `DELETE /api/patients/:id`, `DELETE /api/visits/:id`.
- `POST /api/import`: takes an old backup JSON and turns each old patient into a patient with one visit per document.

### Matching a returning patient (pure function in `lib.js`, tested in `test.mjs`)
- The Reg. no. matches exactly (ignoring spaces and case) → **auto-match**.
- The phone matches (last 10 digits) **and** the name matches loosely → **auto-match**.
- Only the phone or only the name matches → **ask**: "Is this Rahima Begum, 45F?" (Yes / New patient).
- Nothing matches → new patient.
- Phone alone never auto-matches, because family members often share one phone.
- The review form always shows "Saving to: X (matched by Reg. no.) · change", so the doctor can fix a wrong match before saving.

### AI reading
- Same Gemini call and JSON shape as today, with the prompt broadened from oncology to general practice: the shorthand list is kept and the oncology examples become examples among others. *(My call, following the rename.)* Adds a `diagnosis` string (the written diagnosis, or null).

### Prescription writing (features carried over from the clinic's current app)
The clinic's current app (himuprescripton.netlify.app) is a prescription writer: the doctor types a prescription, prints it on the clinic pad, and the visit is saved. ClinicScan covers the same job with its own design. **One editor screen serves both routes**: a scan pre-fills it, or the doctor starts from blank. Save stores the visit. Print/PDF produces the pad.

Kept:
- Visit fields: Name, Date, Age, Sex, Blood group, Patient ID, **Weight (kg, required)**, **BSA (auto: Costeff, (4W+7)/(90+W))**, Concomitant disease, Address, Mobile.
- Typing "Mr."/"Mrs." in the name sets Sex.
- **Rx list** (left column) and **Clinical history & diagnosis list** (right column). Both are ordered lines: add, edit, delete, move up and down. A "sort" button orders history as Diagnosis → H/P → IHC → Investigation → Operation.
- **Quick-add chips**: the doctor's common medicines and common history lines, one tap to add. They are editable in Settings, not hard-coded.
- **Print on A4 pad**, with a "pre-printed pad" switch that prints only the typed text, no header. Overflow continues on a second page ("Clinical notes (continued)").
- **PDF**: the browser's print → Save as PDF, with the file named `Name_ID_Prescription`. No PDF library.
- **WhatsApp**: on a phone, the share sheet sends the PDF. On a computer, WhatsApp opens to the patient's number with the prescription as text. *(My call. The old "online view link" would make records public, so it is dropped.)*
- **Saved patients list** with Code, Date, Name, Age/Sex, Weight & BSA, Diagnosis, plus **search** (which the old app lacked).
- **Backup export / restore** (JSON).
- **Pad header in Settings**: clinic name, doctor name and degrees, address, phone, visiting hours, and the prescription ID prefix (e.g. "CSCR-"). None of it is hard-coded.

Dropped as unnecessary: the Google Apps Script URL and sync setup (replaced by the database), "download index.html", the sample-patient buttons, the live/refresh status, and the paste-JSON converter with its "copy Gemini prompt" step (replaced by Scan).

Schema additions: `patients.blood_group, address`; `visits.weight, bsa, concomitant_disease, rx jsonb (ordered lines), history jsonb (ordered lines), seq serial` (prescription number). Settings (pad header, chips) go in one `settings` row (jsonb).

### Screens (replace the chat)
```
┌ Patients ──────────────── [ 📷 Scan prescription ] ┐
│ 🔍 search name / Reg. no. / phone                  │
│ Rahima Begum · 45F · Reg 1023 · last visit 12 Dec  │
│ Karim Uddin  · 60M · Reg 0988 · last visit 10 Dec  │
└────────────────────────────────────────────────────┘

┌ Review ─────────────────────────────────────────────┐
│ [photo, tap to zoom]                                │
│ Saving to: Rahima Begum (matched by Reg. no.) change │
│ Name [....] Age [..] Sex [..] Reg [....] Phone [...]│
│ Visit date [....]  Diagnosis [..................]   │
│ Medications   [Napa 500mg] [1+0+1] [7 days]     ×   │
│ Other details [label] [value]                   ×   │
│ ⚠ low-confidence values highlighted, "or …?" shown   │
│ [+ add row]                     [Discard] [ Save ]  │
└─────────────────────────────────────────────────────┘

┌ Rahima Begum · 45F · Reg 1023 · 017… ──── [edit] ──┐
│ Diagnosis (latest): …                              │
│ Visits: 12 Dec — title — diagnosis  [photo] [open] │
│         02 Nov — …                                 │
└────────────────────────────────────────────────────┘
```
- One-handed on a phone: big Scan button; the camera opens directly (`<input type=file accept=image/* capture=environment>`).
- The chat and its streaming code are removed. *(My call, for simplicity. The owner can ask to keep a "question about this patient" box.)*

The Review screen above *is* the prescription editor: Rx and history become ordered line lists with quick-add chips, and Print / PDF / WhatsApp sit next to Save.

### Name
- **ClinicScan** (owner confirmed). Repo: github.com/arafatanam/ClinicScan. Worker: clinicscan.arafatanam.workers.dev.

### Setup the owner does once (documented in README)
1. Create a Neon project in region **AWS Singapore**, then run `schema.sql` in its SQL editor. Set it as a secret: `wrangler secret put DATABASE_URL`.
2. Create an R2 bucket (Cloudflare may ask for a card to enable R2) and bind it in `wrangler.jsonc`.
3. Deploy the Worker. In Zero Trust, turn on Access for its workers.dev address and add the staff emails. Put the team domain and audience tag in `wrangler.jsonc` vars.
4. Keep the Gemini key secret as today. Patient data now leaves the browser, so **turn on Gemini billing** (the free tier lets Google use the data).

## Left to the builder
- Exact file layout (`public/` for the assets is fine), CSS details and empty states.
- Upload limits (reject photos over about 10 MB server-side) and error messages.
- Whether to validate the Access token by hand with WebCrypto or with a small library.
- Tests: the matching function and fact normalisation in `test.mjs`; manual end-to-end test with `wrangler dev` against a Neon dev branch.
