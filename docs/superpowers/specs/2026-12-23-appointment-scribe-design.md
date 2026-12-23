# Appointment scribe

Date: 2026-12-23. Status: approved 23-12-2026, built 23-12-2026. Builds on `2026-12-19-chat-first-design.md` and the voice messages added on 20-12-2026.

Items marked *(my call)* were not stated by the owner.

## Why

The doctor sees patients with a laptop on the desk. They want the app to work as a medical scribe: record the whole appointment, mostly in Bangla, and collect every important detail into the patient's record, without the doctor typing. The prescription is photographed with a phone at the end and joins the same conversation. Consent for recording is taken by the doctor.

## Goals

- **Record appointment** in a chat on the laptop. The words appear in the chat while people talk, about every half minute.
- **Pause / Resume** for when someone comes in to talk about something else.
- The AI marks talk that is not about this patient as **set aside**: greyed out, left out of the record, and brought back with one tap. One tap also sets aside a line the AI kept.
- **Done** stops the recording and opens a pop-up for the prescription photo, with **Skip**.
- In the pop-up, a **QR code**: the phone scans it, the camera opens, and the photo appears on the laptop a few seconds later, with nothing to sign in to or search for on the phone. A "choose a file" link stays for a photo already on the laptop.
- After Done, the conversation and the photo come together in the chat, one after the other. As a scribe, the AI then fills in a draft: complaints, findings, history, weight, diagnosis, medicines and advice from the conversation, together with what the photo shows.
- **Crucial missing details in red** as a reminder. The doctor fills them in by typing or speaking.
- **Continue later:** starting the recording again in the same chat adds a new part to the same conversation. Done works the same way again.
- Nothing goes into the record without the doctor's tap, as now.

## Non-goals

- Two laptops, or a phone and a laptop, showing the same chat live. Only the photo passes from phone to laptop. *(owner, 23-12-2026)*
- Spoken replies from the AI.
- More than one photo per prescription. *(my call: one photo is how the app works today)*
- A consent reminder. *(owner: consent is taken)*

## Anti-goals

- Talk set aside as off-topic is lost. It is never deleted: it stays greyed and can be brought back.
- Another person's conversation ends up in the patient's record without anyone noticing.
- A dose or medicine name that was misheard is saved without anyone looking. Medicines from the recording need **Confirm**, like voice messages today.
- A closed laptop or a dropped connection loses more than the last half minute of the appointment.
- A photo sent from the phone ends up with the wrong patient.

## Constraints

- Free Gemini plan until the owner pays: 15 requests a minute and about 500 a day for `gemini-3.5-flash-lite`. Live writing uses about 2 requests a minute while recording, so about 25 ten-minute appointments a day. The owner expects about 20 a day and will switch to paid soon.
- Cloudflare Worker, Neon Postgres and R2 as now. No new paid services and no new app dependencies, except one small vendored QR-code file (below).
- There is no login yet. **Recordings of real patients must not go in until the login is on**, because anyone with the link could play them. The QR link would then need the phone to log in once too.
- Laptop browser: Chrome or Edge. Phone: any camera phone with a browser.

## Approaches considered

1. **Live (chosen by the owner):** the recording is cut into pieces of about half a minute, each uploaded and written down as it arrives. Words and set-aside parts appear while talking. About 20 requests per 10-minute appointment.
2. **Write down at Done:** pieces are uploaded as safety copies, and one request writes everything at Done. About 3 requests per appointment, but nothing to read while talking, and Done takes 10 to 20 seconds. The owner chose live, since they are going paid. Live also lets the doctor catch a mistake while the patient is still there.
3. **Browser speech-to-text:** free and live, but poor with Bangla mixed with English medicine names, and it keeps no recording to check. Dropped.

For the photo: **QR code** (chosen) over "attach a file" (the photo must reach the laptop some other way first) and "open the patient on the phone" (someone has to find the right patient each time, so mistakes are likely).

## How it works

### Recording

- A **Record appointment** button sits in the chat's title bar, in a new chat or a patient's chat. Voice messages (the mic by the message box) stay as they are for short notes.
- While recording, the title bar shows a red dot, the time, **Pause** and **Done**. Each written piece appears in the chat as it comes, labelled by who seems to be talking: Doctor, Patient (or the person with them), or Other. Labels are a best guess. *(my call)*
- Pieces are cut at a pause in speech after about 20 seconds, and always by 45 seconds, so words are rarely cut in half. *(my call)* Each piece is a complete audio file, so it can be written down and played on its own.
- Each piece is uploaded as soon as it is cut. The server keeps the audio, writes it down with the text of the piece before for context, and returns lines of `{who, text, aside}`. A piece that fails, for example because of the per-minute limit, is tried again. Its audio is already safe, so Done waits for it or offers **Try again**.
- The same writing-down rules as voice messages apply: Bangla in Bangla script, English medicine names, English digits, [unclear] for anything not heard.
- **Set aside:** the AI marks lines that are clearly not about this patient's care, such as a staff question about another patient or a phone call. Greeting and small talk with the patient stay. Set-aside lines are greyed with "Set aside" and a tap to bring back. Any line can be set aside with a tap.
- If the laptop is closed or reloaded during a recording, reopening the chat shows the recording so far with **Resume** and **Done**. For a new chat that was not saved yet, the browser remembers the open recording. *(my call)*
- Opening another patient's chat pauses the recording; going to the form or Settings does not.
- Each piece's audio has a small play button. Recordings are deleted automatically after 30 days by a storage rule. *(my call)*

### Done

1. The recording stops. The last piece is uploaded.
2. A pop-up asks for the prescription photo: a QR code, "or choose a file on this computer", and **Skip**.
3. **On the phone:** the QR code opens a page showing the patient's name, or "new patient", and a **Take photo** button that opens the camera. After the photo there is **Send** or **Retake**, then "Sent. You can close this page." The link works for 15 minutes and for one photo. *(my call)*
4. **On the laptop:** the pop-up checks every 2 seconds and closes when the photo arrives. The photo is then read exactly as a photo taken in the chat is today, with the same patient checks.
5. Once every piece is written down, and the photo is read or skipped, the conversation goes to the AI as one scribe request, with the photo's draft if there is one. The AI fills the draft, or on a patient's chat with no photo, starts today's prescription from the last one, as today. Medicines from the conversation that the photo does not have are added with "Added by voice: check the name and dose" and need Confirm. A medicine whose dose in the conversation differs from the photo is shown as a red point, not changed. *(my call)*
6. The chat shows, in order: the conversation (folded to a few lines, tap to see it all), the photo with what was read, the draft with the scribe's additions, and the red list.

### Red list: crucial missing details *(my call, owner may change the list)*

Checked by the app's own code, not left to the AI, so it is the same every time:

- Patient name, age, sex.
- Weight, needed for the BSA.
- Diagnosis.
- Every medicine: a strength, how often, and for how long or "continue".
- A dose in the conversation that differs from the photo.

Each item shows in red above the draft's buttons, and goes away when it is filled in by typing, speaking or the form. Saving is still allowed with red items, because the doctor decides. *(my call)*

### Continuing

Pressing **Record appointment** again in the same chat starts a new part, shown under the earlier one with its time. Its Done opens the photo pop-up again, where Skip is usual. Its scribe request uses only the new part, plus the saved record and the earlier conversation as context.

### Data

- `recordings`: id, patient_id (empty until a new chat is saved to a patient), started_at, ended_at, status (recording, paused, done).
- `recording_parts`: recording_id, n, audio key in R2, seconds, status (waiting, written, failed), lines (JSON `[{who, text, aside}]`).
- `photo_links`: token (random, 128 bits), recording_id or patient_id, expires_at, photo key in R2, used.
- The chat log gets one message per recording that points to it, so it shows in order with the photo and the AI's replies.
- Saving a new chat to a patient also attaches its recordings to that patient. When the photo shows someone else and the doctor switches chats, the recording moves along with the photo, like the conversation does today. *(my call)*
- Backup: the written conversation is included and the audio is not, the same as photos. *(my call)*

### QR code

A small open-source QR encoder (qrcode-generator by Kazuhiko Arase, MIT licence, one file; plain JavaScript, so no build step) copied into `public/`, so no outside service sees the link. *(my call)*

## Left to the builder

- Exact wording on screen, and the look of the recording bar and pop-up, within the current style.
- The pause detection threshold, tuned by testing with real Bangla speech.
- How the scribe request is worded, tested on made-up recorded appointments before release, including one with an interruption.
- How set-aside lines are passed to the AI: they are left out of the scribe request and of later chat context.

## Open risks

- Who-is-speaking labels and set-aside decisions will sometimes be wrong. The design makes both visible and one tap to fix, but it has not been tried with a real clinic room's noise and voices.
- A laptop's built-in microphone may pick up a quiet patient poorly. A cheap USB or clip-on microphone may be needed.
- Free-plan limits: about 25 appointments a day, and two recordings at once plus chat can reach the per-minute limit. Pieces wait and retry, so nothing is lost, but words may appear late.
