# Chat-first ClinicScan: build plan

**Goal:** the chat becomes the app: photo, discuss, print, with each patient's record and history beside it.
**Spec:** `docs/superpowers/specs/2026-12-19-chat-first-design.md`. Built inline in one session, then deployed (owner's instruction, 19-12-2026).
**Constraints:** no new dependency; database changes only add; model output goes through `normalize…` and `escapeHtml`; nothing is saved without a tap.

## Files
- `public/lib.js`: pure rules and prompts. `public/core.js` (new): server calls, shared state, saving, printing. `public/chat.js` (new): patient list, chat, details. `public/app.js`: routes, form, settings.
- `worker/index.js`: API. `test.mjs`: checks on `lib.js`.

## Tasks
1. **Rules in `lib.js`, with tests**
   - `samePerson(read, saved)`: false when patient ID, name or mobile disagrees; an equal patient ID settles it.
   - `matchPatients`: no limit of 5.
   - `applyUpdate({patient, visit}, update)` → `{patient, visit, rows, missed}`; `rows` is what the card shows, `missed` is lines it could not find to remove.
   - `diffRecord(before, after)` → `{patient: [{field, old, new}], visit: […]}`; `fieldHistory(field, patient, visits, changes)` → `[{value, date, until}]`, newest first.
   - `takeSSE` also returns function calls.
2. **API**: `changes` table, `messages.data`; `POST match`, `POST messages`, `PATCH messages/:id`; `chat` streams JSON lines, offers the tools `update_record` and `other_patient`, and works without a patient. Gate: function calling with streaming works on the live model.
3. **Interface**: three panes, draft card, update card, same-patient and wrong-chat questions, history, phone layout.
4. **Check in a browser** with made-up patients on desktop and phone sizes, delete them, update README, deploy, check live.

## Review focus
- A photo of Y in X's chat: nothing reaches X. (1, 4)
- Removing a medicine the AI misquotes: the card says it was not found. (1)
- Six patients with one name: all listed. (1)
- A medicine the AI chose: cannot be saved until confirmed. (3, 4)
- Changing a value twice in one day: both old values kept. (1)
