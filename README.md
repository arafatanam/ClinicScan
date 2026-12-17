# ClinicScan

Photograph a prescription and the AI fills in the patient's record. The doctor checks it, corrects anything wrong, and saves it. A new patient gets a new record. A returning patient is recognised and the visit is added to their record. The doctor can also write a prescription from scratch, print it on the clinic pad, save it as a PDF, or send it by WhatsApp.

**Live:** https://clinicscan.arafatanam.workers.dev

> **Testing phase: there is no login.** Anyone with the link can see, change and delete every record, and use the AI on your Gemini key. Use made-up test patients only. Turn the login on (below) before real patients go in.

## How it works

- **Scan prescription**: take or choose a photo. The AI reads it in about 10 seconds and opens it as a form next to the photo. Lines it couldn't read clearly are highlighted in yellow, with other possible readings to tap. Nothing is saved until you press **Save**.
- **Returning patients**: if a scan looks like any saved patient (same patient ID, mobile or name), the app lists them with their last visit and asks "Is it the same person?". Pick one, or "No, new patient". Nothing is merged without asking. Every patient gets a clinic number (P-0001, P-0002, …) that can be searched.
- **Filed under the wrong patient?** Open the prescription, click "Move to another patient", pick the right one and Save. If the old record has no prescriptions left, it is removed.
- **Summary**: each prescription has a short summary, filled in from the scan and editable. "Write with AI" makes one for typed or older prescriptions. Summaries show on the patient's page.
- **Prescription date** is the date written on the prescription (the visit date). The patient list shows each patient's last visit.
- **Write prescription**: the same form, blank. From a patient's page, **New prescription** starts from their last visit.
- **One-tap lines**: buttons for the doctor's common medicines and history lines (edit them in Settings). **Sort** orders the history: diagnosis, H/P, IHC, investigations, operations.
- **Print / PDF**: prints an A4 pad with the header from Settings. To get a PDF, choose "Save as PDF" in the print window; the file is named after the patient. **Pre-printed pads**: in Settings, choose to print only the text.
- **BSA** is worked out from the weight with the Costeff formula, (4W + 7) / (W + 90).
- The AI only copies what the doctor wrote. It does not diagnose.
- **Ask**: a chat panel on a patient's page (about all their prescriptions) and on a saved prescription (about that one, with its photo, or all of them). Answers come only from the record; conversations are saved for everyone to see. Clear one with "Clear conversation".
- **Dates** are always shown and typed as dd-mm-yyyy.

## Pieces

| Piece | Where | What it holds |
|---|---|---|
| Site + API | Cloudflare Worker `clinicscan` (`worker/`, site files in `public/`) | code only |
| Records | Neon Postgres (Singapore) | patients, prescriptions, settings |
| Photos | Cloudflare R2 bucket `clinicscan-photos` | one photo per scanned prescription |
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
- **Backup**: Settings → Download backup (records only; photos stay in R2). Neon also keeps its own history and can restore to any point in the last day on the free plan.
- **Change the AI models**: Settings → AI models (one for scanning, one for chat). Both default to the free `gemini-3.5-flash-lite`. On the free tier Google may use the data; turn on billing before real patients. If a model takes over 45 seconds, the app uses the fast one.

## Develop

```bash
node test.mjs                 # self-checks: matching, parsing, BSA, login token
cd worker && npm install
npx wrangler dev --remote --var AUTH:off   # http://localhost:8787, real database and bucket, no login
```

While `"AUTH": "off"` is in `wrangler.jsonc` the live site has no login either; remove it when testing ends.

`public/lib.js` holds the AI instructions and the pure helpers, shared by the page and the Worker. `public/app.js` is the interface. `worker/index.js` is the API.
