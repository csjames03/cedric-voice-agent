# Voice guide for EspoCRM

A voice agent that operates a real CRM in a real browser while it talks you through the task.

You speak, and it opens the [EspoCRM public demo](https://demo.us.espocrm.com/), highlights each control before it
uses it, fills in the form, reads the values back, takes corrections at any point, and only says "saved" after it has
checked the saved record on screen **and** through the CRM's REST API. You watch the CRM move live in the page the whole
time.

It handles three tasks:

| Task | Example |
|---|---|
| **Create a contact** | "Add Maria Santos, maria at acme dot com, she lives in Iligan." |
| **Fix a saved contact** | "Oops, the phone number is wrong, it's 0917 123 4567." |
| **Move a deal to another stage** | "Move Bulk Order #56 to Negotiation." |

**Live demo:** https://54-79-181-209.sslip.io · **Technical notes (PDF):** [docs/technical-notes.pdf](docs/technical-notes.pdf) · **2-minute video:** `<video link>`

---

## Contents

- [Why it's built this way](#why-its-built-this-way)
- [Try it](#try-it)
- [How it works](#how-it-works)
- [The agent's tools](#the-agents-tools)
- [The task state machine](#the-task-state-machine)
- [Safety rules the code enforces](#safety-rules-the-code-enforces)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Commands](#commands)
- [Testing](#testing)
- [Tracing failures](#tracing-failures)
- [Latency](#latency)
- [Deploying](#deploying)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Limitations](#limitations)
- [What I'd do next](#what-id-do-next)

---

## Why it's built this way

Voice agents that drive software tend to fail in three ways: they **lose context** after an interruption, they
**report success too early**, and their answers are accurate but **slow, badly timed, or confusing**. Each design
choice here targets one of those:

| Problem | What this project does |
|---|---|
| Reports success too early | Every tool reads back what the screen actually shows. A save only counts once the record view **and** the REST API both match what you confirmed. An audit script checks every session log for "saved" claims made before that check. |
| Loses context | The task state lives on the server in a state machine, not in the model's memory. Every tool result includes the current state and a fresh summary of the screen. "What did you do?" is answered from an action log built from observed results. |
| Badly timed | The agent says what it's about to do, and the server holds each click until that sentence has been playing for about 0.7 s, so you hear "I'll click Save" *before* Save is clicked. A highlight outlines each control just before it's used. |
| Slow | Speech-to-speech in one hop (Gemini Live), high-level tools (one call fills a whole form), in-app navigation instead of page reloads, and a pre-warmed, logged-in browser waiting for the next visitor. |
| Confusing | Short spoken sentences, emails spelled out letter by letter, a read-back before every save, and a screen that shows the conversation, a progress stepper, and a receipt for every action. |

---

## Try it

Open the app, click **Start talking**, allow the microphone, and try:

1. *"Help me add a new contact: Maria Santos, maria at acme dot com."*
2. While it reads the values back, interrupt: *"Actually, it's Marie."* It changes only the first name and asks again.
3. Say *"yes"*. It saves, checks the record, and shows a link to it.
4. *"Oops, the phone is wrong, it's 0917 123 4567."* It reopens the contact, changes only the phone, reads back
   just that change, and saves after your yes.
5. *"Move Bulk Order #56 to Negotiation."* The demo has two deals with that name, so it lists them by amount and
   asks which one before touching anything.
6. Any time: *"Wait, what's the Account field?"* (it highlights it without clicking), *"Where would I click to do
   this myself?"*, or *"What did you just do?"*

No microphone? Click **Type instead**: it's the same agent, typed.

Add `?debug=1` to the URL to see live latency numbers under the controls.

---

## How it works

```
 Browser (React)                                         Server (Node.js + TypeScript, one service)
┌──────────────────────────────────┐                    ┌──────────────────────────────────────────────────────────┐
│ Mic → AudioWorklet (16 kHz PCM) ─┼──── WebSocket ────▶│ SessionManager  (one browser context per visitor, cap 3) │
│ Player (24 kHz PCM, flushable)  ◀┼────────────────────│  └─ Session                                              │
│ Canvas (live CRM frames)        ◀┼────────────────────│      ├─ GeminiLive ⇄ Gemini Live API (speech + tool calls)│
│ Conversation / receipts / steps ◀┼────────────────────│      ├─ ToolRouter → TaskStateMachine → ActionLog         │
│ Controls (start, mute, reset)   ─┼───────────────────▶│      ├─ EspoDriver (Playwright page) ──▶ EspoCRM demo     │
└──────────────────────────────────┘                    │      │    └─ CDP screencast → JPEG frames                 │
                                                        │      └─ SessionLogger (JSONL, one file per session)       │
                                                        └──────────────────────────────────────────────────────────┘
```

**Voice.** Gemini Live does speech-to-speech in one connection, with its own voice activity detection. When you start
talking over the agent, Gemini sends `interrupted` and the server tells your browser to drop its audio queue at once
(about 0.1 s to silence in tests). Gemini closes connections after roughly 10 minutes, so the server renews them with
session resumption; if that fails, it opens a fresh session and primes it with a summary of the task so far. Both sides
of the conversation are transcribed and shown live.

**Agent.** The model doesn't click around a screenshot. It calls high-level tools (`set_fields`, `save_record`, …)
that the server runs against the CRM. Each tool returns what the screen shows afterwards plus the task state, so the
model always works from a fresh picture.

**State machine.** The server decides which tools are allowed when. Calling `save_record` before a read-back gets a
clear refusal that says what to do instead (*"save_record not allowed in FILLING; call request_confirmation first"*),
and the model corrects itself. All three tasks share the same states and safety steps.

**Browser.** A headless Chromium runs on the server, with one isolated browser context per visitor (own cookies, own
CRM login), capped at 3 at a time. One context is kept logged in and ready so the next visitor sees the CRM in well
under 2 seconds. Every CSS selector lives in one file (`selectors.ts`), recorded from the live demo in
[`docs/recon.md`](docs/recon.md).

**Live view.** Chrome's screencast (`Page.startScreencast` over CDP) sends JPEG frames only when the page changes,
capped at 15 fps, drawn onto a canvas. An iframe wouldn't work: you can't embed and drive a cross-origin app from the
server.

**Timing.** The model often sends a tool call at the same moment as its "I'll click Create Contact" sentence. If the
server ran it at once, the click would land before you heard about it. So actions wait until that sentence has been
playing for about 0.7 s (or 0.9 s with no speech at all), and the lead is logged as `narration_lead_ms`.

---

## The agent's tools

| Tool | What it does |
|---|---|
| `open_create_contact` | Opens Contacts and clicks **Create Contact** |
| `open_contact_for_edit` | Opens a saved contact and clicks **Edit**. No arguments = the contact just saved. By name = searches, and returns candidates if several match |
| `set_fields` | Types into the open contact form: salutation, first/last name, email, phone, title, address (street, city, state, postal code, country), birthday, description. Returns what each field shows afterwards |
| `set_account` | Links an account by name. Picks only an exact match, otherwise returns the candidates |
| `find_opportunity` | Searches deals by name or account (contains, not prefix) |
| `open_opportunity` | Opens a deal and clicks **Edit**; returns its current stage and the allowed stages |
| `set_stage` | Sets the deal's stage (probability follows automatically) |
| `read_form` / `get_screen_state` | What the screen shows right now |
| `request_confirmation` | Reads the form and returns what to read back (only what changed, for edits) |
| `save_record` | Clicks **Save**. Needs `user_confirmed: true`, and the form must still match the read-back |
| `verify_record` | Checks the saved record on the record view **and** through the REST API |
| `cancel_task` | Leaves without saving (a saved record stays as it was) |
| `get_action_log` | The steps taken so far, for "what did you do?" |
| `point_to` | Highlights a control **without** clicking it |

---

## The task state machine

```
IDLE ──open──▶ GATHERING ──form open──▶ FORM_OPEN ──change──▶ FILLING ──read-back──▶ CONFIRMING
                                                                 ▲                        │
                                                                 └──── correction ◀────────┤
                                                                                          │ user says yes
                         DONE ◀──verified── VERIFYING ◀──saved── SAVING ◀─────────────────┘
                                                                   │
                                                 validation error ─┘──▶ FILLING
```

- `save_record` only runs in **CONFIRMING**.
- Any change after the read-back sends the task back to **FILLING**, so the user has to confirm again.
- `cancel_task` works until **SAVING**; after that the record exists and can't be "cancelled".
- From **DONE** you can start another task, including `open_contact_for_edit` to fix what was just saved.
- Tools that only fit one kind of task are refused on the others (e.g. `set_stage` on a contact).

---

## Safety rules the code enforces

These don't rely on the prompt; the server refuses anything else:

1. **No save without a read-back and an explicit yes.** The state gate, plus `user_confirmed: true`.
2. **No save if the form changed after the read-back.** The router compares the form with what was confirmed.
3. **No "saved" without a check.** `verify_record` compares the record view and the API with the confirmed values.
4. **No guessing between matches.** Accounts, contacts and deals with several matches come back as candidates.
5. **Tools run one at a time and are never cancelled halfway.** An interruption stops the talking, not the acting,
   so a form is never left half-typed.
6. **Expired CRM sessions are recovered.** If the demo logs the browser out mid-form, the server logs back in,
   reopens the form, re-enters the values, and asks for a fresh confirmation.

---

## Getting started

**Requirements:** Node.js 20+, pnpm 10, a Gemini API key from [AI Studio](https://aistudio.google.com/), and about
1–2 GB of disk for dependencies and Chromium.

```bash
git clone https://github.com/csjames03/cedric-voice-agent.git
cd cedric-voice-agent
pnpm install
pnpm browsers                 # downloads Playwright's Chromium (one time)
cp .env.example .env          # then put your GEMINI_API_KEY in .env
pnpm build
node apps/server/dist/src/index.js
```

Open **http://localhost:8080** and click **Start talking**. The microphone works on `localhost` without HTTPS.

For development with hot reload, run these in two terminals:

```bash
pnpm dev:server               # http://localhost:8080 (API + WebSocket)
pnpm dev:web                  # http://localhost:5173 (Vite, proxies /ws to the server)
```

No Gemini key yet? Set `AGENT_MODEL=offline` to swap the model for a small rule-based stand-in, then use **Type
instead**. The CRM, tools, state machine and UI are all real; only the "understanding" is a script. It's for
development and tests, not the product.

---

## Configuration

All settings live in `.env` (see [`.env.example`](.env.example)). The server also finds it at the repo root when a
script runs from `apps/server`.

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | (none) | Required for voice and text mode. Stays on the server; never sent to the browser |
| `GEMINI_LIVE_MODEL` | `gemini-3.8-live` | Voice model. If it isn't available to your key, the server tries other Live models and logs which one it used |
| `GEMINI_TEXT_MODEL` | `gemini-3.8-flash` | Model for **Type instead** and the text harness (same fallback) |
| `GEMINI_VOICE` | `Aoede` | Gemini voice name |
| `ESPO_URL` | `https://demo.us.espocrm.com` | The CRM to drive |
| `ESPO_USER` / `ESPO_PASS` | `admin` / `1` | CRM login (the public demo's) |
| `MAX_SESSIONS` | `3` | Visitors at once; a fourth sees "all demo slots are in use" |
| `IDLE_TIMEOUT_MS` | `300000` | Ends a session after 5 minutes of silence |
| `MAX_SESSION_MS` | `600000` | Hard cap per session (10 minutes) |
| `SESSIONS_PER_IP_PER_10MIN` | `6` | Abuse protection |
| `LOG_DIR` | `logs` | Where the JSONL session logs go |
| `PORT` | `8080` | HTTP + WebSocket port |
| `HEADLESS` | `true` | Set `false` to watch the server's browser |
| `CHROME_PATH` | (none) | Use an installed Chrome instead of Playwright's Chromium |
| `AGENT_MODEL` | (none) | `offline` = rule-based stand-in model, no key needed |
| `NARRATION_LEAD_MS` | `700` | How long the agent speaks before an action runs |

---

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | Builds the shared types, the server and the web app |
| `pnpm lint` / `pnpm typecheck` | ESLint / TypeScript across the workspace |
| `pnpm harness` | Chat with the agent in the terminal while it drives a visible browser |
| `pnpm models` | Lists the models your key can use and runs a real Live connection test for each |
| `pnpm m0 -- --runs 10` | Creates and verifies 10 contacts in a row on the live demo |
| `pnpm p1` | Browser-layer checks against the live demo |
| `pnpm p2` | Agent-layer checks: tools, state gate, corrections, edit and opportunity flows, recovery, logs |
| `pnpm --filter @cva/server p3` | Web UI end to end (the server must be running) |
| `pnpm --filter @cva/server p4` | Gemini Live handling, with a fake connection |
| `pnpm --filter @cva/server p4:browser` | Browser audio pipeline with Chrome's fake microphone |
| `pnpm replay logs/<file>.jsonl` | One session as a readable timeline |
| `pnpm replay -- --audit logs/` | Audit of every session, plus latency medians |
| `pnpm mock` | Offline copy of the demo on port 8099 |

---

## Testing

There are two layers of evidence.

**Automated suites.** These prove the code paths and safety nets. They run against the live demo, or offline against
[`scripts/mock-espo.ts`](apps/server/scripts/mock-espo.ts), a small copy of the demo's DOM and API shapes:

| Suite | What it covers | Result |
|---|---|---|
| `m0` | 10 contacts created and verified in a row | 10/10 |
| `p1` | Validation errors, ambiguous/unknown accounts, extra fields, edit mode, opportunity stages, deleted records, forced logout | 12/12 |
| `p2` | Save gate, corrections, out-of-order input, cancel, "oops" edits, edit by name, deals with duplicate names, session recovery, action log, JSONL | 19/19 |
| `p3` | UI end to end: live frames, saved link, receipts, stepper, two tabs, visitor cap, cleanup, pre-warm | 8/8 |
| `p4` | Live API handling: transcripts, barge-in, tool calls, reconnects, rate limits, model fallback, narration timing | 13/13 |
| `p4:browser` | Mic at 16 kHz, playback, barge-in to silence | 6/6 |

To run them offline:

```bash
pnpm mock                                         # terminal 1
ESPO_URL=http://localhost:8099 pnpm p1            # terminal 2 (PowerShell: $env:ESPO_URL="http://localhost:8099"; pnpm p1)
```

**Live voice tests.** The 22-scenario matrix in [`docs/test-results.md`](docs/test-results.md) is run by voice against
the real demo, three times each: corrections, barge-in, ambiguous matches, invalid input, silence, spelled names,
timing.

---

## Tracing failures

Every session writes `logs/<session>.jsonl`: user lines, model lines, tool calls and results with timings, state
transitions, and voice events. `pnpm replay logs/<file>.jsonl` prints it as a timeline, which makes it quick to tell
which kind of failure you're looking at:

- **Misunderstood:** the user's line is right, but the tool call or its arguments are wrong.
- **Wrong action:** the call is right, but the result is `ok:false` or shows an unexpected screen.
- **Misread screen:** the result is right, but the agent's next sentence contradicts it.

Real examples from building this, including two found on the live demo, are in
[`docs/test-results.md`](docs/test-results.md#failure-tracing-examples-from-development).

---

## Latency

From session logs (`pnpm replay -- --audit logs/`):

| Metric | Target | Measured |
|---|---|---|
| End of your speech → first agent audio | ≤ 1.5 s median | ~0.4 s median in the first live session |
| Tool time (excluding save/verify) | ≤ 800 ms median | `<fill in from live runs>` |
| Save + verify | ≤ 3 s | ~2 s in the first live session |
| Barge-in → silence | ≤ 200 ms | ~0.1 s in browser tests |

---

## Deploying

The [`Dockerfile`](Dockerfile) builds on `mcr.microsoft.com/playwright:v1.65.1-noble`, which already contains Chromium
and its system libraries. The tag must match the exact `playwright` version in `apps/server/package.json`, or you get
"browser not found". It runs one service that serves the web app, the WebSocket and `/health` (which also checks the
browser is alive).

### Oracle Cloud Always Free (free, recommended)

An Always Free Ampere VM (up to 4 CPUs and 24 GB RAM) runs the app plus [Caddy](https://caddyserver.com/) for automatic
HTTPS, with no domain needed: it serves on `https://<your-ip-with-dashes>.sslip.io`.

1. Create an Oracle Cloud account (Always Free tier) and an **Ampere A1 Flex** VM running **Ubuntu**, with a public IP.
2. In the VM's subnet **security list**, add ingress rules for TCP **80** and **443** from `0.0.0.0/0`.
3. SSH in and run:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/csjames03/cedric-voice-agent/main/deploy/oracle/setup.sh | bash
   ```
   It installs Docker, opens ports 80/443 in the VM's own firewall, clones the repo, asks for your Gemini key
   (stored in `.env` on the server only), builds the image, and starts the app behind HTTPS. It prints the URL at the
   end. Run it again any time to deploy the latest `main`.

Files: [`deploy/oracle/setup.sh`](deploy/oracle/setup.sh), [`docker-compose.yml`](deploy/oracle/docker-compose.yml),
[`Caddyfile`](deploy/oracle/Caddyfile). To use your own domain, point it at the server and run
`SITE_ADDRESS=voice.example.com bash setup.sh`.

### Hugging Face Spaces

Docker Spaces now need a paid Hugging Face plan; the setup is kept here in case yours allows it.

A CPU Space (2 vCPU, 16 GB RAM) runs the same Docker image. It sleeps after 48 hours without visitors and wakes
up on the next visit (about a minute).

1. Create a Space at [huggingface.co/new-space](https://huggingface.co/new-space): **Docker** SDK, **Blank**
   template, free **CPU Basic** hardware, **Public**.
2. In the Space's **Settings → Variables and secrets**, add the secret `GEMINI_API_KEY`.
3. From the repo, run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\push-to-huggingface.ps1 -Space <hf-username>/<space-name>
   ```
   It pushes `main` to the Space with the Space settings ([`deploy/huggingface/space-header.md`](deploy/huggingface/space-header.md))
   added to the top of the README. When git asks for a password, paste a Hugging Face token with write access.
4. Open `https://<hf-username>-<space-name>.hf.space` once the build finishes. Use that direct link rather than the
   embedded Space page, so the browser asks for the microphone normally.

The Dockerfile already handles Hugging Face's non-root user (ID 1000) with a writable log folder and `HOME`.

### Railway

On [Railway](https://railway.com/):

1. Create a service from this repo; [`railway.json`](railway.json) points it at the Dockerfile and the health check.
2. Set `GEMINI_API_KEY` (and anything else from the table above) in the service's variables.
3. Give it about 2 GB of memory (three browser contexts plus Chromium).
4. Open the Railway domain. It's HTTPS, which the microphone needs.

---

## Project structure

```
apps/
  server/
    src/
      espo/       EspoDriver (the browser layer), selectors, REST client, highlight overlay, screencast
      agent/      ToolRouter, state machine, tool schemas, system prompt, action log, text agent
      voice/      GeminiLive (everything Gemini-specific), model discovery, offline voice
      session/    SessionManager (cap, pre-warm, rate limit), Session (one per WebSocket)
      log/        JSONL session logger
    scripts/      test suites (m0, p1–p4), text harness, replay/audit, model check, mock EspoCRM
  web/
    src/          React UI, audio (worklet, player), WebSocket client, components
    public/       mic-worklet.js
packages/
  shared/         WebSocket protocol types shared by web and server
deploy/
  oracle/         one-command server setup: setup.sh, docker-compose.yml (app + Caddy HTTPS), Caddyfile
  huggingface/    Hugging Face Space settings header
  push-to-huggingface.ps1  deploys main to a Space
docs/
  recon.md        verified selectors, API notes and quirks of the live demo
  test-results.md test matrix and failure-tracing examples
  status.md       what's done, what changed from the plan, and why
PLAN.md           the original build plan, phase by phase
```

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Stuck on "Opening the CRM…" | The server couldn't log in to the demo. Check the terminal; make sure the demo loads in your own browser |
| "Gemini Live model … not found (HTTP 404)" | Run `pnpm models`. The connection test shows which Live models your key can open. Older SDK defaults (`v1`) don't serve Live; this project pins `v1beta` |
| Voice works but **Type instead** hangs or errors | The free text quota is small (e.g. 20 requests/day), and each message uses 2–5. Use voice, or wait for the quota to reset |
| A saved-record link shows 404 | The public demo resets about every 6 hours and wipes test records |
| The agent hears itself | Use Chrome; the app plays audio through a route Chrome's echo cancellation handles. Headphones avoid it entirely |
| "All demo slots are in use" | Three sessions are already open. Close one, or raise `MAX_SESSIONS` |

---

## Limitations

- Three tasks only: create a contact, change a saved contact, move a deal's stage. No deleting and no other record
  types; the agent says so.
- The demo is shared and resets about every 6 hours, so test records and their links disappear.
- Three visitors at a time.
- Names can be misheard. The agent spells names and emails back and accepts spelled corrections, but this is still the
  weakest spot.
- Gemini's free tier has rate limits, especially for text.
- The tools are specific to EspoCRM's forms and don't carry over to other apps without new selectors.

---

## What I'd do next

- A generic tool layer built on DOM/accessibility snapshots, so new workflows and apps don't need hand-written tools.
- Ingest help-center docs to map workflows automatically.
- More workflows (create opportunities, log calls) on the same confirm → save → verify pattern.
- Evaluation scripts that replay the test matrix against the agent on every change.
