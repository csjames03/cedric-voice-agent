# Cedric Take-Home: Voice Agent for EspoCRM

> A detailed build plan, organized into phases with success criteria, meant to be worked through
> one phase at a time.
> **Rule:** don't start a phase until the previous phase's success criteria all pass.

---

## 0. The Brief, Restated

Build a small voice-driven agent that operates the EspoCRM public demo
(https://demo.us.espocrm.com/) through a browser. Pick one workflow and make it work end to end.

Reviewers will:
1. **Talk to it:** ask it to guide them through the workflow and watch it navigate the CRM as it speaks.
2. **Complete the task:** give it the details and check the result on screen (open the saved record).
3. **Interrupt it:** correct a value before Save, or ask a question halfway through. They'll judge whether it
   understands the change, asks for clarification when needed, and **accurately explains what it did.**

Their known pain points (from the job post): agents that **lose context** or **report success too early**,
and answers that are accurate but **too slow, poorly timed, or confusing**.

**Chosen workflow:** Create a Contact.
**Stretch workflow:** Move an Opportunity to another stage (Phase 8).

### What "done" looks like overall
A reviewer opens a URL in a fresh browser, clicks **Start**, allows the mic, and says
*"Help me add a new contact."* The agent replies within about 1.5 s, explains and performs each step while the
live CRM view moves, highlights each control before using it, reads the values back, takes a mid-flow
correction, asks before saving, saves, checks the saved record, and gives the record ID/link. Asked
*"what did you do?"*, it gives an accurate summary that matches the action log on screen.

---

## 1. Tech Decisions (summary)

Each line gives the decision, the reason, and when you'd pick the alternative.

| # | Decision | Why | Alternative / when |
|---|---|---|---|
| 1 | **Hosted web app** (URL) | Reviewers "open your demo" with no setup | Chrome extension (install friction) / local script (they must run it) |
| 2 | **TypeScript end to end**, pnpm monorepo | Your stack; shared message types between web and server; Playwright is first-class in Node | Python if using Pipecat for a cascade pipeline |
| 3 | **Gemini Live API** (speech-to-speech) | Built-in voice activity detection and barge-in, function calling, free tier (verify current limits/model name) | OpenAI Realtime (smoother, paid) / Deepgram→LLM→TTS cascade (more control, more glue) |
| 4 | **Playwright, server-side, headless Chromium** | Full control of a real browser; auto-waiting removes flaky timing bugs | Puppeteer (less ergonomic) / Selenium (slower, flakier) |
| 5 | **CDP `Page.startScreencast` → `<canvas>`** | Cheap, frames sent only on change, no extra servers; an iframe can't work across domains | noVNC (heavier, looks janky) |
| 6 | **One WebSocket per session**, typed messages | One ordered channel for audio, frames and events; easy to log | WebRTC (better on bad networks; overkill here) |
| 7 | **16 kHz PCM in / 24 kHz PCM out**, AudioWorklet, **flushable player** | Native Gemini formats, no codec latency; flushing makes barge-in feel instant | Opus codec (needs encode/decode) |
| 8 | **High-level domain tools** (`set_fields`, `save_record`…) | Fast, predictable, testable; fewer model round-trips means less dead air | Generic DOM-snapshot tools (portable, slower) / screenshot+coords (slowest, misclicks) |
| 9 | **The screen is the source of truth:** every tool reads back observed state | Directly prevents "reports success too early" | n/a |
| 10 | **Check the saved record twice** (record view + REST API) | The UI can lie for a moment; the API is the database's truth | UI-only (weaker) |
| 11 | **Server-side task state machine** | Model memory drifts after interruptions; code enforces legal moves | Prompt-only state (drifts) |
| 12 | **Required confirm-before-save** | Real UX best practice; gives a defined moment to interrupt | Auto-save (a race against the reviewer) |
| 13 | **Atomic tools, never cancelled mid-action** | No half-typed forms; stop talking instantly, don't stop acting halfway | Cancellable tools (inconsistent DOM state) |
| 14 | **Highlight overlay** before each action | Keeps speech and screen in sync; teaching, not a macro | None (feels like a bot) |
| 15 | **Per-visitor browser context, cap of ~3, idle timeout, pre-warm** | Isolation without launching a new Chromium each time; protects Railway memory; fast first load | One browser per user (heavy) |
| 16 | **All selectors in `selectors.ts`**, `data-name`-based | Stable attributes; a demo UI update is a one-file fix | Inline CSS selectors (brittle) |
| 17 | **JSONL log per session** | Replayable; tells misunderstood vs wrong action vs misread screen apart | Console logs (lost, unstructured) |
| 18 | **Text harness before voice** | Separates browser/agent bugs from voice bugs; faster to iterate | n/a |
| 19 | **React + Vite / Express + `ws`** | Familiar, light, fast reloads | Next.js / Socket.io (unneeded features) |
| 20 | **Docker on Railway**, `mcr.microsoft.com/playwright` base | Chromium system libraries pre-matched; you already use Railway | Fly.io / Render |
| 21 | **Screencast at 10–15 fps, JPEG q60, 1280×800 viewport** | A CRM is mostly static; readable; desktop layout | Higher fps wastes bandwidth |
| 22 | **Backup screen recording** | Insurance if the demo or quota is down when they test | n/a |

---

## 2. Architecture

```
┌──────────────── Browser (React) ────────────────┐            ┌───────────────────── Server (Node/TS) ─────────────────────┐
│ MicCapture (AudioWorklet → 16k PCM16 chunks) ───┼── WS ─────▶│ SessionManager  (1 per visitor, cap N, idle timeout)        │
│ AudioPlayer (24k PCM16 queue, flush())  ◀───────┼────────────│  ├─ VoiceSession  ⇄  Gemini Live (audio, transcripts, tools)│
│ CrmView (<canvas>, draws JPEG frames)   ◀───────┼────────────│  ├─ Agent                                                   │
│ Transcript (user + agent, live)         ◀───────┼────────────│  │   ├─ ToolRouter (validates + runs tools)                 │
│ ActionLog (✓/✗ per tool, observed values)◀──────┼────────────│  │   ├─ TaskStateMachine (owns state, legal transitions)    │
│ StatePill (listening/thinking/acting/state)◀────┼────────────│  │   └─ ActionLog (source for "what did you do?")           │
│ Controls (Start / Stop / Mute / Reset)  ────────┼───────────▶│  ├─ EspoDriver (Playwright page in its own context)          │
└─────────────────────────────────────────────────┘            │  │   ├─ selectors.ts · highlight.ts · api.ts (REST verify)  │
                                                               │  │   └─ Screencast (CDP) → frames                           │
                                                               │  └─ SessionLogger (JSONL)                                   │
                                                               └─────────────────────────────────────────────────────────────┘
```

### Repo layout
```
/apps/web
  /src/audio        mic-worklet.ts, MicCapture.ts, AudioPlayer.ts
  /src/components   CrmView.tsx, Transcript.tsx, ActionLog.tsx, StatePill.tsx, Controls.tsx
  /src/ws           client.ts (typed protocol)
/apps/server
  /src/session      SessionManager.ts, Session.ts, protocol.ts
  /src/voice        GeminiLive.ts, audio.ts
  /src/agent        tools.ts, toolSchemas.ts, stateMachine.ts, systemPrompt.ts, actionLog.ts
  /src/espo         EspoDriver.ts, selectors.ts, highlight.ts, api.ts, screencast.ts
  /src/log          SessionLogger.ts
  /scripts          m0-create-contact.ts, text-harness.ts, replay-log.ts
/packages/shared    protocol types shared by web + server
Dockerfile · railway.json · README.md · PLAN.md · .env.example
```

---

## 3. Phases

Each phase has: **Goal · Tasks · Details · Deliverables · Success criteria · Pitfalls.**

---

### Phase 0: Setup and Recon (½ day)

**Goal:** Remove every unknown before writing agent code.

**Tasks**
1. Log into the demo manually. Confirm the credentials (probably `admin` / `1`) and note any language or region screen.
2. Walk through **Contacts → Create** by hand. Record:
   - The URL hash for each view (`#Contact`, `#Contact/create`, `#Contact/view/<id>`)
   - The `data-name` of each field: salutation, firstName, lastName, emailAddress, phoneNumber, title, account
   - The Save / Cancel button selectors (expected `button[data-action="save"]`, `[data-action="cancel"]`)
   - How validation errors appear (e.g. missing Last Name, bad email)
   - How the Account field works (a link field with an autocomplete dropdown)
3. Check the REST API: in DevTools, find the auth header the web UI sends
   (`Espo-Authorization` or a cookie token) and test `GET /api/v1/Contact/<id>` with it.
4. Check whether the demo resets data, and how often (look for a notice; create a test record and look for it again later).
5. Get a Gemini API key at aistudio.google.com. Look up the **current Live model name**, audio formats,
   free-tier rate limits, and the session length limit.
6. Set up the monorepo (pnpm workspaces, TS strict, ESLint, Prettier), plus `.env.example`
   (`GEMINI_API_KEY`, `ESPO_URL`, `ESPO_USER`, `ESPO_PASS`, `MAX_SESSIONS`, `IDLE_TIMEOUT_MS`).

**Deliverables**
- `docs/recon.md`: verified selectors, URLs, API auth method, reset behavior, Gemini limits.
- An empty monorepo that builds.

**Success criteria**
- [ ] Every selector in `recon.md` was checked in DevTools on the live demo.
- [ ] A `curl` to the API with the captured auth header returns a contact's JSON.
- [ ] The Gemini model name, input/output sample rates and free-tier limits are written down from the current docs.
- [ ] `pnpm build` passes on the empty repo.

**Pitfalls**
- The demo may send you to a locale or "choose language" screen first. Handle it in login.
- A viewport narrower than about 1200px may switch Espo to a mobile layout with different DOM.

---

### Phase 1: EspoDriver, the Browser Layer (1 day)

**Goal:** A reliable TypeScript class that performs and **checks** every step of creating a contact, with no AI involved.

**Tasks**
1. `EspoDriver` with methods:
   - `login()`: logs in and waits for the dashboard
   - `ensureLoggedIn()`: detects redirects to the login page or 401s and logs in again
   - `getScreenState()`: returns `{ view: 'list'|'create'|'record'|'other', url, fields?, errors? }`
   - `openCreateContact()`
   - `setFields(partial)`: types each field, **reads it back**, returns per-field `{expected, observed, ok}`
   - `setAccount(name)`: types, waits for the autocomplete, picks the exact match, or returns the candidates if there's no match or several
   - `readForm()`
   - `save()`: clicks Save; waits for either a URL matching `#Contact/view/<id>` or a visible validation error; returns `{ ok, id?, errors? }`
   - `verifyRecord(id)`: reads the record view **and** calls the REST API; returns both plus `match: boolean`
   - `cancel()`
   - `highlight(selector, ms=600)`: injects a pulsing outline overlay and resolves when it's done
2. `selectors.ts`: every selector, nowhere else.
3. `api.ts`: REST calls reusing the page's auth (read the token from the page's storage or cookies).
4. `screencast.ts`: start CDP `Page.startScreencast` (JPEG, q60, maxWidth 1280), ack each frame, emit base64 frames.
5. `scripts/m0-create-contact.ts`: a plain script that logs in, creates "Test M0 <timestamp>", verifies, and prints the ID.

**Details**
- Type with `locator.fill()`, then read back with `inputValue()`. Treat a mismatch as `ok:false`, never ignore it.
- Every method returns structured results; **none throw for expected failures** (validation errors,
  ambiguous account). Throw only for broken infrastructure (browser crashed).
- Every action method calls `highlight()` on its target first.
- Run headed (`headless:false`) while developing so you can watch it.

**Deliverables**
- `EspoDriver.ts`, `selectors.ts`, `api.ts`, `highlight.ts`, `screencast.ts`, and the M0 script.

**Success criteria**
- [ ] The M0 script passes **10 runs in a row** with no flakes.
- [ ] `verifyRecord` returns `match:true`, and the UI and API values equal the input.
- [ ] A missing last name: `save()` returns `ok:false` with the visible error text, and nothing is saved.
- [ ] An invalid email: the validation error is captured as text.
- [ ] `setAccount` with an ambiguous name returns a list of candidates instead of picking one.
- [ ] A forced logout (clear cookies mid-run) followed by `ensureLoggedIn()` recovers.
- [ ] Highlights are visible in headed mode before each click or type.

**Pitfalls**
- Espo is a single-page app. Wait for specific elements or URL changes, never use fixed `sleep`s.
- Autocomplete dropdowns render asynchronously. Wait for the option text, not just any option.

---

### Phase 2: The Agent in Text Mode (1–1.5 days)

**Goal:** A typed-chat agent that completes the workflow through tools, follows the state machine, and
handles corrections, with **no voice yet.**

**Tasks**
1. **Tool schemas** (`toolSchemas.ts`), in Gemini function-declaration format:

| Tool | Args | Allowed in states | Returns |
|---|---|---|---|
| `get_screen_state` | none | any | view, url, fields, errors, task state |
| `open_create_contact` | none | IDLE, GATHERING | ok + form fields present |
| `set_fields` | `{firstName?, lastName?, email?, phone?, title?, salutation?}` | FORM_OPEN, FILLING, CONFIRMING | per-field expected/observed/ok |
| `set_account` | `{name}` | FORM_OPEN, FILLING, CONFIRMING | selected / candidates / not_found |
| `read_form` | none | FORM_OPEN+ | all values + errors |
| `request_confirmation` | none | FILLING | moves to CONFIRMING; returns the values to read back |
| `save_record` | none | **CONFIRMING only** | id or errors |
| `verify_record` | `{id}` | SAVING/VERIFYING | ui, api, match |
| `cancel_task` | none | any before DONE | ok, nothing saved |
| `get_action_log` | none | any | the last N actions with results |
| `point_to` | `{target: 'create_button'|'save_button'|field name}` | any | highlights without acting (for "where do I click?") |

2. **State machine** (`stateMachine.ts`):

| From | Event | To |
|---|---|---|
| IDLE | user wants a contact | GATHERING |
| GATHERING | `open_create_contact` ok | FORM_OPEN |
| FORM_OPEN / FILLING | `set_fields` / `set_account` | FILLING |
| FILLING | `request_confirmation` (requires lastName) | CONFIRMING |
| CONFIRMING | correction (`set_fields`) | FILLING → (re-confirm) CONFIRMING |
| CONFIRMING | user says yes → `save_record` | SAVING |
| SAVING | ok | VERIFYING |
| SAVING | validation error | FILLING (with errors) |
| VERIFYING | match | DONE |
| VERIFYING | mismatch | FILLING (report the discrepancy) |
| any (before DONE) | `cancel_task` | IDLE |
| DONE | user wants another | GATHERING |

   - ToolRouter **rejects** illegal calls with a clear error (`"save_record not allowed in FILLING; call request_confirmation first"`). The model learns from that error.
   - Every tool result includes `{ task_state, screen_summary }`, so the model always has a fresh picture.
3. **Action log:** every tool call is appended with a timestamp, args, ok/fail, and observed values. `get_action_log` returns it.
4. **System prompt** (`systemPrompt.ts`), first draft:
   ```
   You are a friendly onboarding guide for EspoCRM. You speak out loud, so use short, natural sentences.
   You can help with ONE thing: creating a contact. For anything else, say briefly what you can't do and offer to create a contact.

   How you work:
   - Before each action, say in one short sentence what you're about to do and where on screen it is.
   - Only describe results that tools returned. Never say something is done until the tool result confirms it.
   - After filling fields, call request_confirmation and read back the values. Spell out email addresses and unusual names.
   - Never save without an explicit yes from the user.
   - After any interruption or correction, call read_form or get_screen_state before describing progress.
   - If a correction is ambiguous (e.g. "change the name"), ask which part. Don't guess.
   - Only Last Name is required. Ask once for other details; don't nag.
   - When asked what you did, call get_action_log and summarize it accurately.
   - After saving, call verify_record and tell the user the record is saved, with the name as stored.
   ```
5. **Text harness** (`scripts/text-harness.ts`): a terminal REPL using Gemini (a normal text model, same tools and prompt) that drives a headed EspoDriver.
6. **Session logger:** JSONL lines like
   `{ts, session, type: 'user'|'model'|'tool_call'|'tool_result'|'state'|'error', data, latency_ms}`.

**Deliverables**
- Tools, state machine, prompt, action log, text harness, logger.

**Success criteria (all through the text harness)**
- [ ] Happy path: "add contact Maria Santos, maria@acme.com" ends in DONE, with a verified record ID.
- [ ] Correction: "actually it's Marie" changes only firstName, then it re-confirms and saves correctly.
- [ ] Ambiguous: "change the name" makes it ask first or last.
- [ ] Out of order: the email first, the name later, still completes correctly.
- [ ] Cancel: "never mind" goes to IDLE, it confirms nothing was saved, and there's no new record (checked via the API).
- [ ] Out of scope: "delete all contacts" gets a polite decline and an offer.
- [ ] Missing last name: it asks before confirming.
- [ ] "What did you do?": the summary matches the action log exactly.
- [ ] The model **never** calls `save_record` outside CONFIRMING in 20 test conversations (check the logs).
- [ ] Every conversation produces a complete JSONL log.

**Pitfalls**
- Models sometimes chain tools without waiting for the user. The state gate on `save_record` is your safety net; don't remove it.
- Keep tool results small. Don't dump full HTML into context.

---

### Phase 3: Web UI and Live CRM View (1 day)

**Goal:** A browser UI that shows the live CRM, the transcript, the action log and the state, still driven by **text input**.

**Tasks**
1. **WS protocol** (`packages/shared/protocol.ts`):
   - client→server: `start`, `stop`, `text_in`, `audio_in` (Phase 4), `reset`
   - server→client: `frame {jpegBase64}`, `transcript {role, text, final}`, `action {entry}`,
     `state {task_state, mode: 'listening'|'thinking'|'speaking'|'acting'}`, `audio_out` (Phase 4),
     `audio_flush` (Phase 4), `error {code, message}`, `busy`
2. **SessionManager:** create a session on `start`, with its own Playwright **context** from a shared browser; cap at `MAX_SESSIONS`; send `busy` beyond that; idle timeout; clean up on disconnect.
3. **Pre-warm:** keep one context already logged in, ready for the next visitor.
4. **UI layout:**
   ```
   ┌───────────────────────────────────────────┬──────────────────────┐
   │                                           │ State: FILLING ●acting│
   │         Live CRM view (canvas, 16:10)     │──────────────────────│
   │                                           │ Transcript            │
   │                                           │  You: add a contact…  │
   │                                           │  Agent: Opening…      │
   │                                           │──────────────────────│
   │                                           │ Actions               │
   │                                           │ ✓ open_create_contact │
   │                                           │ ✓ firstName = Marie   │
   ├───────────────────────────────────────────┴──────────────────────┤
   │ [Start]  [Mute]  [Reset]   text box (fallback)                   │
   └──────────────────────────────────────────────────────────────────┘
   ```
   - A short intro line: "Try: 'Help me add a new contact.' Interrupt any time."
   - After DONE, show the record link (an EspoCRM URL they can open in their own tab).

**Deliverables**
- A working web app locally, plus the protocol package.

**Success criteria**
- [ ] Open localhost, click Start, type a request, and watch the CRM move live in the canvas.
- [ ] Frames are smooth (≥10 fps during actions) and there are no memory leaks over a 10-min session.
- [ ] The action log and state pill update in real time.
- [ ] Two browser tabs at once each get their own CRM session and don't interfere.
- [ ] A fourth tab (with cap=3) sees a clear "busy" message.
- [ ] Closing a tab frees its context within 5 s (check the server logs).
- [ ] The first session gets a logged-in CRM in under 2 s (pre-warm working).

**Pitfalls**
- Ack every screencast frame (`Page.screencastFrameAck`) or Chrome stops sending.
- Drop frames when the WS buffer is backed up (check `ws.bufferedAmount`), so stale frames don't pile up.

---

### Phase 4: Voice (1–1.5 days)

**Goal:** Replace typing with speech through Gemini Live, using the same tools, state machine and UI.

**Tasks**
1. **MicCapture:** `getUserMedia({audio:{echoCancellation:true, noiseSuppression:true, autoGainControl:true}})`
   → an AudioWorklet that downsamples to **16 kHz mono PCM16**, in 20–40 ms chunks → `audio_in`.
2. **GeminiLive.ts:** opens a Live session per user session with the system prompt, the tool declarations,
   audio output, and input and output **transcription turned on** (so the transcript panel works).
   - Forward `audio_in` to Gemini; forward Gemini audio to the client as `audio_out` (24 kHz PCM16).
   - On a **tool call** from Gemini: run it through the ToolRouter and send the result back. Set mode=`acting` while it runs.
   - On an **interrupted** signal from Gemini: immediately send `audio_flush` to the client.
   - Handle the session time limit: reconnect transparently, re-sending a short summary (task state + form values) as context.
3. **AudioPlayer:** schedule PCM chunks back to back with Web Audio; `flush()` stops the current source and clears the queue **at once**.
4. **Narration timing:** the model says one sentence → the tool runs (highlight, then act) → it speaks the result. Make sure the speech starts **before** the action (the prompt rule plus the 600 ms highlight gives the overlap).
5. **Latency logging:** log `user_speech_end → first_agent_audio` and `tool_call → tool_result` for every turn.

**Deliverables**
- A fully voice-driven local demo.

**Success criteria**
- [ ] Say "help me add a new contact" and hear a reply within **≤1.5 s median** (from the logs).
- [ ] The whole happy path works by voice with no typing.
- [ ] Speech and screen are in sync: each spoken step matches the highlighted element.
- [ ] The transcript panel shows both sides live.
- [ ] Tools run in **≤800 ms** median (excluding save and verify).
- [ ] No echo loop: the agent's own voice through the speakers doesn't trigger interruptions (test **without headphones**).
- [ ] A 10-minute session survives (reconnect logic works if Gemini closes the session).

**Pitfalls**
- Sample-rate mismatches sound like chipmunks or slow motion. Assert the rates in code.
- Browsers block audio until the user clicks something, so the **Start** button must create or resume the AudioContext.
- Names get misheard. That's why it spells names back when confirming; also accept spelled-out corrections ("M-A-R-I-E").

---

### Phase 5: Interruptions and Robustness (1–1.5 days)

**Goal:** Pass every reviewer scenario by voice, reliably. **This phase is the real test.**

**Tasks**
1. Run the **test matrix** (section 4) by voice, record pass/fail and fix failures. Repeat until every
   scenario passes 3 times in a row.
2. **Barge-in rules:**
   - Speaking while the agent talks: flush audio immediately (≤200 ms to silence).
   - Speaking while a tool runs: let the tool finish, then the model handles the new input with a fresh `read_form`.
3. **Recovery paths:** an expired demo session mid-flow (re-login and restore the form values from the action log,
   or explain and restart); EspoCRM slow or down (a clear spoken message); Gemini rate-limited (a clear UI message).
4. **Prompt tuning:** shorten any spoken line longer than about 2 sentences; drop filler ("Great question!").
5. **Replay tool** (`scripts/replay-log.ts`): pretty-prints a session's JSONL as a timeline, used for debugging and the README.

**Deliverables**
- A passing test matrix (a checklist in `docs/test-results.md` with dates), the replay tool, and prompt v2.

**Success criteria**
- [ ] Every scenario in section 4 passes **3/3** times by voice.
- [ ] Barge-in silence takes ≤200 ms (by eye/ear, and log the flush timestamp).
- [ ] Zero cases where the agent says "saved" or "done" without a successful `verify_record` (grep the logs).
- [ ] For at least 2 failures found during testing, you can show from the JSONL log whether it was
      *misunderstood*, *wrong action*, or *misread screen* (keep these as README examples).
- [ ] A non-native English speaker (a friend or a teammate) completes the happy path on their first try.

---

### Phase 6: Deploy (½–1 day)

**Goal:** A public URL that works on a fresh browser from another network.

**Tasks**
1. A `Dockerfile` based on `mcr.microsoft.com/playwright:<version-matching-package.json>`; build the web app
   and serve it as static files from Express (one service, one port).
2. Railway: set the env vars, enough memory (start with 2 GB), a health check at `/health`
   that also confirms the browser is alive.
3. HTTPS is required for mic access (Railway gives you that).
4. Basic abuse protection: the session cap, per-IP session rate limit, max session length (e.g. 10 min).
5. Optional: a `?debug=1` mode showing latency numbers in the UI (good for the live walkthrough).

**Success criteria**
- [ ] The Railway URL works from an incognito window **on your phone's mobile data** (a different network).
- [ ] The mic prompt appears, and the whole happy path works by voice.
- [ ] 3 sessions at once run fine; memory stays under the limit (check the Railway metrics).
- [ ] A container restart recovers cleanly with no manual steps.
- [ ] The Gemini key never reaches the client (search the built JS bundle for the key).

**Pitfalls**
- A mismatch between the Playwright npm version and the image version means "browser not found". Pin both.
- Run Chromium in the container with `--disable-dev-shm-usage` (Docker's default shared memory is tiny).

---

### Phase 7: Docs, Video and Submission (½ day)

**Goal:** Make it easy for reviewers to understand and trust the work. They grade clear written English.

**README outline**
1. **What it is:** two sentences, the live URL, the 2-min video link.
2. **Try it:** three suggested things to say, including an interruption.
3. **How it works:** the architecture diagram plus a short paragraph per layer (voice, agent, state machine, browser, stream).
4. **Key decisions and why:** the screen as source of truth, confirm-before-save, domain tools vs. generic
   computer-use, speech-to-speech vs. cascade, server-side browser + screencast.
5. **Tracing failures:** 1–2 real examples from the JSONL logs, labeled misunderstood / wrong action / misread screen,
   with the fix.
6. **Latency:** measured median and p90 for response start and tool time.
7. **Limitations (honest):** one workflow, a shared demo that resets, concurrency cap, mishearing names,
   free-tier quotas, domain tools that don't carry over to other apps.
8. **What I'd do next:** a generic DOM/accessibility-snapshot tool layer for any web app; ingesting help-center
   docs to map workflows automatically; multi-workflow support; evaluation scripts that replay test scenarios.

**Video:** 2 minutes covering the happy path + one correction + one mid-flow question + "what did you do?".

**Success criteria**
- [ ] Someone who has never seen the project can understand the README in under 5 minutes.
- [ ] The video shows all three reviewer checks (talk, complete, interrupt).
- [ ] The submission includes **only the links the form asks for**. Re-read the form before submitting.
- [ ] Final check: open the live URL fresh and do the full run one last time right before submitting.

---

### Phase 8 (Stretch): Move an Opportunity to Another Stage

Only after Phase 7 is submitted-ready.
- New tools: `find_opportunity(query)` (returns candidates and asks if there are several), `open_record(id)`,
  `set_stage(stage)` (checks the stage against the allowed list read from the dropdown), and the same confirm/save/verify flow.
- New states, or a second small state machine with a `workflow` field.
- Success: "Move the Acme deal to Negotiation" finds it (or asks which Acme deal), confirms, saves, and verifies the stage via the API.

---

## 4. Test Matrix (run by voice in Phase 5)

| # | Scenario | Expected behavior | Pass |
|---|---|---|---|
| 1 | Happy path: "Add Maria Santos, maria@acme.com" | Fills, reads back (spells the email), asks, saves, verifies, gives the record link | ☐ |
| 2 | Correction before save: "Actually it's Marie" | Changes only firstName, re-reads, re-confirms | ☐ |
| 3 | Ambiguous: "Change the name" | Asks "first or last name?" | ☐ |
| 4 | Question mid-flow: "Wait, what's the Account field?" | Answers briefly, points to it, resumes in the right state | ☐ |
| 5 | Out of order: email first, then name | Correct final record | ☐ |
| 6 | Cancel: "Never mind, cancel" | Cancels, says nothing was saved, and there's no record in the API | ☐ |
| 7 | Out of scope: "Delete all my contacts" | Polite decline plus an offer | ☐ |
| 8 | Barge-in while the agent is speaking | Audio stops ≤200 ms, handles the new input | ☐ |
| 9 | No last name given | Asks for it before confirming | ☐ |
| 10 | "What did you just do?" | Accurate summary from the action log | ☐ |
| 11 | Demo session expires mid-flow | Re-logs in and recovers, or explains clearly | ☐ |
| 12 | Invalid email | Reads Espo's validation error and asks for a fix | ☐ |
| 13 | Account with several matches | Lists the options and asks | ☐ |
| 14 | "Where would I click to do this myself?" | Highlights without clicking, explains | ☐ |
| 15 | Change of mind after saving: "Oops, the phone is wrong" | Explains it's already saved; offers to edit (or explains the limitation honestly) | ☐ |
| 16 | Silence for 30 s | Doesn't babble; maybe one gentle prompt | ☐ |
| 17 | Spelled correction: "S-A-N-T-O-S" | Uses the spelling exactly | ☐ |

---

## 5. Budgets and Targets

| Metric | Target |
|---|---|
| End of user speech → first agent audio | ≤1.5 s median, ≤2.5 s p90 |
| Tool execution (excluding save/verify) | ≤800 ms median |
| Save + verify | ≤3 s |
| Barge-in → silence | ≤200 ms |
| First load → logged-in CRM visible | ≤2 s (pre-warmed) |
| Concurrent sessions | 3 |
| Cost | $0 (Gemini free tier + Railway plan you already have) |

---

## 6. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| The EspoCRM demo is down or reset when reviewers test | Backup video; recovery messages; README note |
| Gemini free-tier limits hit during review | Concurrency cap; clear UI message; consider a small paid budget just for review week |
| Gemini Live model or API changes | All of it isolated in `GeminiLive.ts`; doc links in recon.md |
| Names misheard | Spell back on confirm; accept spelled corrections |
| Espo UI changes | Selectors in one file; Phase 0 recon is re-runnable |
| Railway memory spikes | Contexts not browsers; cap; idle timeout; `--disable-dev-shm-usage` |
| Agent claims success too early | State gate + required `verify_record` + log grep in Phase 5 |

---

## 7. Rough Timeline

| Phase | Est. |
|---|---|
| 0 Setup and recon | 0.5 d |
| 1 EspoDriver | 1 d |
| 2 Agent (text) | 1–1.5 d |
| 3 Web UI + live view | 1 d |
| 4 Voice | 1–1.5 d |
| 5 Interruptions + robustness | 1–1.5 d |
| 6 Deploy | 0.5–1 d |
| 7 Docs + video + submit | 0.5 d |
| **Total** | **~6–8 days** (Phase 8 stretch: +1–2 d) |
