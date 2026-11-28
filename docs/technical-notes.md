---
title: "Voice guide for EspoCRM: technical notes"
subtitle: "Cedric take-home, by James Ocao"
date: "November 2026"
---

**Live demo:** <https://54-79-181-209.sslip.io>  ·  **Code:** <https://github.com/csjames03/cedric-voice-agent>

# 1. What it is

A voice agent that operates a real CRM in a real browser while it talks the user through the task. The user speaks;
the agent opens the [EspoCRM public demo](https://demo.us.espocrm.com/), highlights each control before using it,
fills in the form, reads the values back, accepts corrections at any point, and only says "saved" after it has checked
the stored record both on screen and through the CRM's REST API. The user watches the CRM move live in the page.

It handles three tasks: **create a contact**, **change a saved contact**, and **move a deal (opportunity) to another
stage**. Anything else (deleting, reports, other record types) is declined politely.

The design targets the three ways voice agents that drive software usually fail: they **lose context** after an
interruption, they **report success too early**, and they are **slow or badly timed**.

# 2. Stack

| Layer | Technology |
|---|---|
| Language | TypeScript end to end, pnpm monorepo (`apps/server`, `apps/web`, `packages/shared`) |
| Voice + reasoning | Google **Gemini Live** (`gemini-3.8-live`) via `@google/genai` 3.6: speech-to-speech in one connection, with built-in voice activity detection, transcription and function calling. API version pinned to `v1beta` (falls back to `v1alpha`) |
| Typed mode | `gemini-3.8-flash` with the same tools ("Type instead" button and the terminal harness) |
| Browser automation | **Playwright 1.65** driving headless **Chromium** on the server, one isolated browser context per visitor |
| Live view | Chrome DevTools Protocol `Page.startScreencast`: JPEG frames streamed to the page and drawn on a canvas |
| Server | Node.js, Express 5 (static web app + `/health`), `ws` WebSocket for audio, frames and events |
| Web client | React 18 + Vite. Mic captured with an **AudioWorklet** and resampled to 16 kHz PCM16; agent audio played at 24 kHz |
| CRM access | EspoCRM UI (DOM) for every action; EspoCRM REST API (`/api/v1`) for search and verification |
| Logging | One JSONL file per session; replay and audit scripts |
| Hosting | Docker image on `mcr.microsoft.com/playwright:v1.65.1-noble`, run with Docker Compose behind **Caddy** (automatic HTTPS) on an AWS EC2 `t4g.small` (Arm, 2 GB) in Sydney; hostname from sslip.io |

# 3. Architecture

```
 Browser (React)                                  Server (Node.js, one service)
+--------------------------------+               +------------------------------------------------------+
| Mic -> AudioWorklet (16 kHz) --+-- WebSocket ->| SessionManager (one browser context per visitor, x3) |
| Player (24 kHz, flushable)  <--+---------------|  `- Session                                          |
| Canvas (live CRM frames)    <--+---------------|      |- GeminiLive <-> Gemini Live API               |
| Transcript, receipts, steps <--+---------------|      |- ToolRouter -> TaskStateMachine -> ActionLog  |
| Start / mute / reset        ---+-------------->|      |- EspoDriver (Playwright) -> EspoCRM demo      |
+--------------------------------+               |      |     `- CDP screencast -> JPEG frames          |
                                                 |      `- SessionLogger (JSONL)                        |
                                                 +------------------------------------------------------+
```

One WebSocket per visitor carries everything: microphone audio up; agent audio, CRM frames, transcripts, task state,
action receipts and metrics down. The Gemini API key never leaves the server.

# 4. How the agent reads the interface

The model **does not look at screenshots** and does not pick pixels to click. It works from **structured readings of
the page** that the server takes with Playwright and returns as JSON. The screencast frames are only for the human.

**Selectors in one place.** Every EspoCRM selector lives in `espo/selectors.ts`, recorded and checked on the live demo
(`docs/recon.md`). Fields are found by stable attributes such as `input[data-name="firstName"]`,
`.cell[data-name="emailAddress"] input.email-address`, or `button[data-action="save"]`, not by layout or visible text.

**Screen state.** `get_screen_state` works out which view is on screen from the URL hash and DOM markers: `login`,
`list`, `create`, `edit`, `record`, `opportunity`, `opportunity_edit` or `not_found`. If a form is open, it also returns:

- the current value of every field, read directly from the inputs in one `page.evaluate` call;
- values held in widgets rather than plain inputs (salutation and deal stage are *selectize* widgets, read through
  their own API; linked accounts are read from the chips under the Accounts field, with their IDs);
- any validation errors: cells with Espo's `has-error` class, paired with the text of the error popover.

**Every tool reads back.** Each tool result contains what the screen shows *after* the action plus the current task
state. For example, `set_fields` returns, per field, the value requested, the value the input actually holds, and
whether they match. The model always reasons from a fresh observation instead of from what it assumes happened.

**The REST API as a second source.** The server's browser context is logged in, so it can call EspoCRM's REST API with
the same session cookie. The API is used to search (contacts and deals by name or account, with a *contains* match
because Espo's own `q=` search only matches prefixes) and to verify saved records. The Accounts autocomplete is read by
watching its own API response (`GET /api/v1/Account?q=...`): the result count tells the driver right away whether there
are zero, one or several matches, without waiting for a dropdown that never appears.

**Never guess.** When an account, contact or deal has several matches, the tool returns the candidates with what tells
them apart (account, amount, stage) and the agent asks the user. The demo has two deals both called "Bulk Order #56";
the agent lists both by amount before touching either.

# 5. How the agent interacts with the interface

**High-level tools, not clicks.** The model calls about 15 tools, each one a complete step:

| Tool | What it does |
|---|---|
| `open_create_contact` / `open_contact_for_edit` | Opens the Create Contact form, or a saved contact in edit mode |
| `set_fields` | Fills any of 13 contact fields in one call and reads each one back |
| `set_account` | Links an account through the autocomplete; exact match only, otherwise candidates |
| `find_opportunity` / `open_opportunity` / `set_stage` | Finds a deal, opens it for editing, sets its stage |
| `request_confirmation` | Reads the form and returns what to read back to the user (only the changes, for edits) |
| `save_record` / `verify_record` | Clicks Save (needs `user_confirmed: true`), then checks the record on screen **and** via the API |
| `read_form` / `get_screen_state` / `get_action_log` | Observation only |
| `point_to` | Highlights a control **without** clicking it, for "where would I click?" |
| `cancel_task` | Leaves without saving |

**One action, step by step.** For each click or field, the driver:

1. finds the element by its selector and scrolls it into view;
2. draws a pulsing orange outline over it (a fixed-position overlay that never changes Espo's own DOM), for about
   0.6 s before a click or 0.3 s before typing, so the user sees what is about to happen;
3. clicks, or fills the input and fires a `change` event (Espo reads some fields only on `change`);
4. reads the value back from the DOM and compares it with what was asked for. Birthdays are typed in the CRM's own date
   format, read from its settings at login.

**Waiting for outcomes, not for time.** After **Save**, the driver races three outcomes: the URL changes to
`#Contact/view/<id>` (saved), an error cell appears (validation failed, with Espo's message returned to the model),
or a timeout. Navigation uses Espo's hash routes inside the already-loaded app instead of full page loads, which cut
opening a form from about 5.5 s to a fraction of that.

**Speech before action.** The model often sends a tool call together with its sentence "I'll click Create Contact at
the top right." Run immediately, the click would land before the user hears about it. The server holds each action
until that sentence has played for about 0.7 s (at most 0.9 s if there is no speech), and logs the lead time as
`narration_lead_ms`. Read-only tools are not delayed.

**What the user sees.** Chrome's screencast sends a JPEG frame only when the page changes, throttled to 15 fps, and
the client draws it on a canvas. Next to it are the live transcript, a progress stepper, and a receipt for each action
(taken from tool results, not from what the model says).

# 6. Keeping it correct: state machine and safety rules

Task state lives on the server, not in the model's memory:

```
IDLE -> GATHERING -> FORM_OPEN -> FILLING -> CONFIRMING -> SAVING -> VERIFYING -> DONE
                                     ^           |
                                     +-----------+  any change after the read-back
```

Each tool is only allowed in certain states and for certain task kinds. A refused call gets a plain explanation the
model can act on (*"save_record not allowed in FILLING; call request_confirmation first"*). The server, not the
prompt, enforces:

1. **No save without a read-back and an explicit yes**: state gate plus `user_confirmed: true`.
2. **No save if the form changed after the read-back**: the router compares the form with the confirmed snapshot.
3. **No "saved" without a check**: `verify_record` compares the record view and the API with the confirmed values.
4. **No guessing between matches**: several matches always come back as candidates.
5. **Tools run one at a time and finish**: an interruption stops the talking, not the acting, so a form is never
   left half-typed.
6. **Recovery**: if the demo logs the browser out mid-form, the server logs back in, reopens the form, re-enters the
   values and asks for a fresh confirmation.

"What did you just do?" is answered from an **action log** built from tool results, so the agent can only report
steps that actually happened.

# 7. Voice pipeline

- **In:** the mic is captured with an AudioWorklet, resampled to 16 kHz 16-bit PCM and streamed over the WebSocket to
  Gemini Live. Echo cancellation stays on because agent audio is played through a MediaStream into an `<audio>` element,
  a path Chrome's echo canceller handles.
- **Out:** Gemini returns 24 kHz PCM, which the client queues and plays. Both sides are transcribed and shown live.
- **Barge-in:** when the user talks over the agent, Gemini sends `interrupted` and the server tells the client to
  drop its audio queue (82 ms to silence in browser tests).
- **Long sessions:** Live connections close after about 10 minutes. The server renews them with session resumption,
  or opens a fresh session primed with a summary of the task so far.
- **Model fallback:** if the configured model isn't available to the API key, the server tries other Live models
  and logs which one it used.
- **Prompt:** short and voice-first (one or two sentences at a time, spell emails letter by letter, never claim a
  result a tool didn't return).

# 8. Sessions and hosting

- Up to **3 visitors at once**, each with an isolated browser context (own cookies and CRM login). One context is
  kept logged in and ready, so a new visitor sees the CRM in well under 2 seconds.
- Limits: 5-minute idle timeout, 10-minute session cap, 6 sessions per IP per 10 minutes.
- `/health` also checks that the browser is alive.
- Deployment is one command (`deploy/oracle/setup.sh`): it installs Docker, clones the repo, asks for the Gemini key
  (stored only on the server), builds the image, and starts the app behind Caddy, which gets a Let's Encrypt
  certificate for `<ip-with-dashes>.sslip.io`. HTTPS is needed for microphone access.

# 9. Testing and observability

| Suite | Covers | Result |
|---|---|---|
| `m0` | 10 contacts created and verified in a row | 10/10 |
| `p1` | Browser layer: validation errors, ambiguous/unknown accounts, extra fields, edit mode, deal stages, deleted records, forced logout | 12/12 |
| `p2` | Agent layer: save gate, corrections, out-of-order input, cancel, edits, duplicate deal names, recovery, action log | 19/19 |
| `p3` | Web UI end to end: frames, receipts, stepper, visitor cap, pre-warm | 8/8 |
| `p4` / `p4:browser` | Gemini Live handling (fake connection) and the browser audio pipeline (fake mic) | 13/13, 6/6 |

The suites run against the live demo or against an offline copy of its DOM and API (`scripts/mock-espo.ts`). Every
session writes a JSONL log of user lines, model lines, tool calls with timings, state changes and voice events.
`pnpm replay` turns a log into a timeline, and `pnpm replay -- --audit` checks every log for "saved" claims made before
verification (0 found) and reports latency medians.

Measured: about **0.4 s** median from the end of the user's speech to the first agent audio, about **2 s** for save
plus double verification, and **82 ms** from barge-in to silence.

# 10. Limitations and next steps

- Three workflows only, written for EspoCRM's forms; new apps need new selectors and tools.
- The public demo is shared and resets about every 6 hours, so test records and their links disappear.
- Misheard names remain the weakest spot; the agent spells names and emails back and accepts spelled corrections.
- Next: a generic tool layer built on DOM and accessibility snapshots so new workflows don't need hand-written tools,
  help-center ingestion to map workflows automatically, and replaying the voice test matrix on every change.
