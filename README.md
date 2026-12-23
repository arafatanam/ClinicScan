# ClinicScan

Photograph a prescription, discuss the patient with an AI assistant, and print. The main screen is a chat: patients on the left, the open patient's details on the right. The assistant reads prescriptions, keeps each patient's record up to date, suggests diagnoses, tests and treatment, and writes prescriptions as you tell it. Nothing is saved without a tap.

**Live:** https://clinicscan.arafatanam.workers.dev

> **Testing phase: there is no login.** Anyone with the link can see, change and delete every record, and use the AI on your Gemini key. Use made-up test patients only. Turn the login on (below) before real patients go in.

## How it works

- **Photo**: the AI reads the prescription and shows what it read in the chat. Lines it couldn't read clearly are yellow, with other possible readings to tap. **Save** files it; the AI then comments on the case.
- **Record an appointment** (laptop, Chrome or Edge): **Record appointment** in the chat's title. The conversation is written down every half minute or so, by speaker (Doctor, Patient, Other; a best guess). Talk not about this patient (a staff question, a phone call) is greyed as **set aside**; tap any line to set it aside or bring it back. **Pause** when someone comes in. **Done** shows a QR code: scan it with the phone, take the prescription photo, and it appears on the laptop (or choose a file, or **Skip**). The AI then fills the draft from the conversation and the photo: medicines from the conversation need **Confirm**, the photo's lines are never changed, and differences show in red with crucial missing details (name, age, sex, weight, diagnosis, each medicine's strength, how often and how long). Record again in the same chat to continue. A reload during a recording offers **Resume**. If the conversation names another patient, the chat asks before anything goes in, and the recording moves with the choice. Each piece can be played back; audio is deleted after 30 days (R2 lifecycle rule on `rec/`), the written conversation stays. Free plan: about 2 AI requests a minute while recording, so about 25 ten-minute appointments a day.
- **Voice**: tap the microphone and speak, in Bangla, English or both (up to 3 minutes). The send arrow sends it straight away; **Done** puts the words in the message box to check first. From there it is the same as a typed message. Medicines added by voice must be confirmed before saving, because names can sound alike. Words it couldn't hear show as [unclear] and are never sent without a look. The recording goes to Gemini to be written down and is not kept by this app.
- **Same patient?** If the patient might already be saved (same patient ID, mobile or name), the chat asks: **Yes** or **New patient**, or a list to pick from when there are several. Patients with the same name are told apart by patient number (P-0001, …), age and mobile.
- **Wrong chat**: a photo or message about someone else in an open patient's chat is not added there. The chat offers to switch to the right patient's chat, or a new one, and takes the photo or message along. "No, this is …" keeps it. A message that names nobody can't be detected, so every Save button names the patient.
- **Tell it what changed** ("weight is 70 now", "Hb came back 9.2"): a card shows the change to save. It goes on today's visit. The latest value is live; earlier values stay with their dates under "earlier" in the details.
- **Prescription**: press the button, or say "make a prescription", "add …", "remove …". It starts from the last one. **Edit** opens the full form; **Print** saves and prints (choose "Save as PDF" for a PDF).
- **Doses**: the AI may not fill in a dose nobody gave. The code checks every number on a new medicine against what was typed or already saved, and the chat asks for what is missing. Medicines the AI chose must be confirmed before saving.
- **AI suggestions** are labelled and stay in the chat. The doctor decides. The photo reader only copies what is written; it does not diagnose.
- **One conversation per patient**, shared by everyone. "Clear conversation" is under Edit details. A new chat is kept only in the open tab until it is saved to a patient.
- **The form** also has one-tap lines (edit them in Settings), **Sort** for the history, the summary, and "Move to another patient" for a prescription filed under the wrong one.
- **Pre-printed pads**: in Settings, choose to print only the text. **BSA** is worked out from the weight with the Costeff formula, (4W + 7) / (W + 90). **Dates** are always dd-mm-yyyy.

## Pieces

| Piece | Where | What it holds |
|---|---|---|
| Site + API | Cloudflare Worker `clinicscan` (`worker/`, site files in `public/`) | code only |
| Records | Neon Postgres (Singapore) | patients, prescriptions, past values, conversations, settings |
| Photos | Cloudflare R2 bucket `clinicscan-photos` | one photo per scanned prescription; recordings under `rec/` (deleted after 30 days); phone photos under `snap/` (1 day) |
| Login | Cloudflare Access (Zero Trust) | the list of allowed staff emails |
| AI | Google Gemini, called by the Worker | nothing stored |

The Worker creates the database tables itself on first use.

## One-time setup

Done already: Neon project, `DATABASE_URL` and `GEMINI_API_KEY` secrets, R2 bucket.

**Login (Cloudflare Access)**: off for now (`"AUTH": "off"` in `worker/wrangler.jsonc`). To turn it on:
1. Cloudflare dashboard → **Zero Trust**. The first time, choose a team name (e.g. `arafatanam`) and the **Free** plan.
2. Workers & Pages → **clinicscan** → Settings → Domains & Routes → `workers.dev` → **Enable Cloudflare Access**.
3. Zero Trust → Access → Applications → the new clinicscan application → Policies: allow the **emails** of the doctor and staff.
4. In that application, copy the **Application Audience (AUD) Tag**. Put it and your team domain in `worker/wrangler.jsonc`:
   ```jsonc
   "ACCESS_TEAM_DOMAIN": "arafatanam.cloudflareaccess.com",
   "ACCESS_AUD": "<the AUD tag>"
   ```
   Delete the `"AUTH": "off"` line, then deploy (below).
5. Preview URLs are turned off in `wrangler.jsonc`, so the main address is the only way in.

**Gemini billing**: real patient data now goes to Gemini, and the free tier lets Google use it. Turn on billing in Google AI Studio and set a spending limit.

## Everyday tasks

- **Add or remove a staff member**: Zero Trust → Access → Applications → clinicscan → Policies.
- **Deploy after a change**: `cd worker && npm install && npx wrangler deploy`.
- **Backup**: Settings → Download backup (records and past values; photos and conversations are not in it). Neon also keeps its own history and can restore to any point in the last day on the free plan.
- **Change the AI models**: Settings → AI models (one for scanning, one for chat). Both default to the free `gemini-3.5-flash-lite`. On the free tier Google may use the data; turn on billing before real patients. The free tier allows 15 requests a minute for this model (Dec 2026); a scan uses two, a message one, a voice message two. The daily limit is in [AI Studio](https://aistudio.google.com/rate-limit). `gemini-3.8-flash` mostly timed out on the free tier when tested. If a model takes over 45 seconds, the app uses the fast one.

## Develop

```bash
node test.mjs                 # self-checks: matching, record changes, dose check, BSA, login token
cd worker && npm install
npx wrangler dev --remote --var AUTH:off   # http://localhost:8787, real database and bucket, no login
```

While `"AUTH": "off"` is in `wrangler.jsonc` the live site has no login either; remove it when testing ends.

`public/lib.js` holds the AI instructions and the pure helpers, shared by the page and the Worker. `public/chat.js` is the main screen, `public/record.js` recording an appointment and the QR pop-up, `public/qrcode.js` the QR encoder (qrcode-generator, MIT), `public/app.js` the form and settings, and `public/core.js` what both use. `worker/index.js` is the API.
