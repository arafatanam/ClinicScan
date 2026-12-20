# Chat-first ClinicScan

Date: 2026-12-19. Status: approved and built 19-12-2026. Replaces the "Screens" section and the "no AI diagnosis" non-goal of `2026-12-15-shared-records-design.md`.

Items marked *(my call)* were not stated by the owner.

## Why

The owner wants the app to be more intuitive and to act like an assistant doctor. The doctor or assistant doctor photographs a prescription and talks to the app. It takes down the details, discusses the case, keeps each patient's record up to date and knows everything in it.

## Goals

- The app opens on a chat with a message box and a photo button.
- Patients are listed on one side. The open patient's full details are on the other.
- Photos and details given in chat become record updates, saved with one tap.
- A patient who seems to be already saved is asked about in the chat.
- One patient's information never ends up in another patient's chat.
- Every changed value keeps its past values with dates.
- The doctor can make, change and print a prescription by talking.
- Very simple to use: take a picture, discuss, print.
- The AI discusses the case: possible diagnoses, next tests, treatment options, and things to double-check.

## Non-goals

- Reading lab-report or scan photos with their own layout. The photo button reads prescriptions, as today. *(my call)*
- Chat about several patients at once, such as "who has HER2+?". *(my call)*
- Voice input, separate staff roles, and login changes. *(my call)*

## Anti-goals (a failure even if it works)

- Anything enters a record without a tap on Save.
- A visit or detail is saved to the wrong patient, or discussed in the wrong patient's chat.
- A medicine or dose is printed that the doctor did not ask for or confirm.
- An old value is lost when a new one is saved.
- An AI suggestion appears in the record as if the doctor wrote it.

## Approaches

1. **One AI call that answers and proposes updates (picked).** Each chat reply can carry a structured "proposed update" next to its text, using Gemini function calling. The app shows it as a card with Save. One request per message.
2. **Two AI calls per message**, one to answer and one to pull out details. Simpler prompts, but twice the requests on a limited free plan, and the two can disagree.
3. **New look only.** The home screen becomes a chat, but details still go in through forms. Least work, but it does not do what the owner asked for: talking does not update the record.

The owner talks about outcomes and left the method open, so approach 1 is the recommendation, to be confirmed with this document.

## Design

### Layout

```
┌ Patients ─────┬ Chat ──────────────────────┬ Patient details ┐
│ + New chat    │ [photo]                    │ Rahima, 45 F    │
│ [search]      │ What I read: …             │ Diagnosis       │
│ Rahima Begum  │ Is this Rahima Begum,      │ Medicines       │
│ Karim Uddin   │ P-0012?  [Yes] [New]       │ History, tests  │
│               │ [photo button] Message…    │ Prescriptions   │
└───────────────┴────────────────────────────┴─────────────────┘
```

- The chat always shows three actions: **Photo**, the message box, and **Prescription** (opens the current draft, or starts one). Everything else is one tap away in the side panels.
- On a phone the chat fills the screen. Two header buttons slide the patient list and the details over it. *(my call)*
- Details panel: patient details, latest diagnosis, current medicines (from the latest prescription that has any), history and tests, then every prescription with date, photo and summary. *(my call)*
- The existing form stays for detailed editing, writing a prescription, moving it to another patient, printing and PDF. It opens from a card or from the details panel. *(my call)*
- Settings, the visual style and the printed pad do not change.

### Scanning

1. The photo appears in the chat. The existing reader (`/api/read`) reads it.
2. A card shows what was read. Unclear lines are highlighted with the other possible readings, as in today's form. Lines can be corrected through **Edit**, which opens the form.
3. If the patient may already be saved, the chat asks (below).
4. **Save** files it. Save is disabled until the patient question is answered.
5. After saving, the AI comments on the case using the whole record, including earlier visits.

### Is this the same patient?

- **One possible match:** "Is this the same patient as Rahima Begum, P-0012?" with **Yes** and **New patient**.
- **Several:** a list to pick from, plus **New patient**. Each row shows patient number, age, sex, mobile, last visit and diagnosis, so people with the same name can be told apart.
- **None:** the card says it will be saved as a new patient.
- All matches are listed, in a scrolling list. The current limit of 5 is removed, since common names can exceed it. The database query's limit of 100 stays.
- After **Yes** or a pick, the same chat continues as that patient's chat and everything goes to their record.
- The same question is asked when a new chat starts with typed details instead of a photo.

### Wrong patient's chat

When X's chat is open and a photo or message is about someone else, nothing is added to X. The chat says so and offers to switch:

- **Not on record:** "This looks like a new patient, Y. Move to a new chat?" **Yes** / **No, this is X**.
- **One match:** "Y is already on record (P-0012). Switch to their chat?" **Yes** / **New patient** / **No, this is X**.
- **Several matches:** "This patient may already be in our records." The list of matches, then **New patient with the same name**, then **No, this is X**.

Rules:
- After the choice, the photo or message moves to the right chat and the conversation continues there. It is not kept in X's chat or sent to the AI as part of X's conversation.
- The AI does not discuss Y in X's chat. It only offers the switch.
- **No, this is X** is needed for misread or differently spelled names. *(my call)*
- Photos are checked in code: the name, patient ID or mobile disagrees with X. A photo with none of these is treated as X's, and its card names X. *(my call)*
- Typed messages are judged by the AI. Relatives in a family history ("her sister Karima had Ca breast") are not a switch. A message that names nobody cannot be detected, so every Save button names the patient: "Save to Rahima Begum, P-0012". *(my call)*
- Patients with the same name are separate records told apart by patient number, age and mobile. No "4" is added to the name, because the name prints on the prescription. *(my call)*

### Details given in chat

- When the user states a fact ("weight is 58 now", "Hb came back 9.2"), the reply carries an update card, e.g. "Weight: 56 → 58 kg. **Save** / **Dismiss**".
- Patient fields update the patient. Weight, diagnosis, history lines and medicines go to today's visit, which is created if there isn't one. *(my call)*
- Only what the card shows changes. Lines can be added, changed or removed this way.
- Weight is no longer required to save from the chat. The card notes when it is missing, and the form still requires it, so it is there for BSA and printing. *(my call)*

### History of changes

- The latest value is the one shown. Tapping it shows the past values with their dates, e.g. "Weight 70 kg · 19-12-2026", then "58 kg · 12-12-2026".
- Covers patient details, weight, diagnosis, concomitant disease, and added, changed or removed medicines and history lines.
- Every save is tracked, from a scan, the chat or the form, with who saved it once the login is on.
- Values already on earlier prescriptions show as history from the start. Past patient details (an old mobile number, say) were never kept, so their history starts at release.
- An earlier visit's prescription keeps the values it was saved with. A new weight goes on today's visit.
- The AI sees this history, so it can answer "how has her weight changed?".

### Prescriptions by chat

- "Make me a prescription with these", "add this", "remove that": the chat shows a draft laid out like the printed pad, and each request updates it.
- A follow-up starts from the last prescription, as today.
- The doctor can also type straight into the draft (**Edit** opens today's form).
- **Print** saves, then opens the print window, where it can also be saved as a PDF. **Save** saves without printing.
- The AI puts in only what the doctor asked for. If a dose or frequency is missing, it asks and never fills one in. If the doctor asks it to choose a medicine, that line is marked as an AI suggestion until the doctor confirms it. *(my call)*

### The AI's analysis

- The assistant may suggest possible diagnoses, next tests and treatment options. Each such answer is labelled "AI suggestion", says what in the record it is based on and what is missing, and points out urgent warning signs first.
- It never invents patient data. Doses it suggests come with a reminder to check them against the clinic's reference.
- Suggestions stay in the chat. One reaches the record only if the doctor asks for it to be added and taps Save.
- The photo reader keeps its rule: copy what is written, never correct or diagnose.

### Conversations

- One conversation per patient, shared by all staff. Today's separate "this prescription" chats appear in it, in time order.
- Before the patient is known, the conversation exists only in the open tab. The first Save attaches it to the patient. Leaving earlier asks for confirmation. *(my call)*
- Cards are stored with their message, so a reopened chat shows what was saved, dismissed or left waiting.
- A saved scan's messages follow the prescription if it is moved to another patient, as today.

### AI model

- Default stays `gemini-3.5-flash-lite`, for scanning and chat. Checked on 2026-12-19: scan 2.3 s and summary 0.8 s on a made-up, clearly written prescription.
- Before release, compare its analysis with `gemini-3.8-flash` on made-up cases. That model timed out on scans in Dec 2026, so it would be for chat only.
- A scan uses two requests (read, then comment) and a message uses one.

### Errors

- If reading fails, the photo stays in the chat with **Try again**.
- If saving fails, the card stays with its contents and shows the reason.
- If the AI's proposed update is malformed, the text answer still shows and no card appears.

## Constraints

- Same stack: plain JS page, Cloudflare Worker, Neon, R2, Gemini Flash models. No new dependency.
- Existing records, photos and chats are kept. Database changes only add.
- Model output is untrusted: it goes through the existing `normalize…` helpers and HTML escaping.
- Before real patients: turn on the login and Gemini billing (README).

## Changes made while building

- The model invented a dose for "add omeprazole" despite its instructions, so code now checks every number on a new medicine (`checkDoses`), and catches removals the model forgets (`addMissedRemovals`).
- An unsaved scan or draft stays only in the open tab; the app warns before it is lost. Proposed changes are kept with the conversation as designed.
- Choosing **Yes** for an existing patient moves the conversation to their chat at once, before Save. The record still changes only on Save.
- On the free tier `gemini-3.8-flash` mostly timed out, so `gemini-3.5-flash-lite` stays the default for chat.

## Left to the builder

- Splitting `public/app.js`, the shape of the proposed-update call, the storage of cards, and wording.
- First step: confirm that function calling works with streaming on `gemini-3.5-flash-lite`. If it doesn't, come back to the approach before building on it.
- Tests in `test.mjs`: applying an update to a record, checking a photo's details against the open patient, recording past values, and matching more than 5 people with one name. Then a full run in the browser with made-up patients, on desktop and phone sizes.
- README updates: how it works, and the line "It does not diagnose".
