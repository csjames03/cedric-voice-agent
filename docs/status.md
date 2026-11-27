# Status

Last updated 2026-11-28. "Mock" means tested against the offline copy of the demo (`scripts/mock-espo.ts`) and/or
fake model connections. "Live" items need the real EspoCRM demo and a Gemini key, and were not possible from the
build environment.

| Phase | Code | Automated checks | Live checks |
|---|---|---|---|
| 0 Recon | ✅ | — | ✅ checked on the real demo. TODO: Gemini free-tier limits |
| 1 EspoDriver | ✅ | ✅ m0 10/10, p1 7/7 (mock) | ☐ `pnpm m0 -- --runs 10`, `pnpm p1`, highlights headed |
| 2 Agent (text) | ✅ | ✅ p2 13/13 (mock) | ☐ text harness scenarios with Gemini, 20 conversations |
| 3 Web UI | ✅ | ✅ p3 8/8 (mock, offline model) | ☐ on the real demo |
| 4 Voice | ✅ | ✅ p4 9/9 (fake Live), p4:browser 6/6 (fake mic) | ☐ latency ≤1.5 s median, echo, 10-min session |
| 5 Robustness | ✅ recovery, audit, replay, prompt v2 | ✅ audit clean | ☐ test matrix 3/3 by voice (`test-results.md`) |
| 6 Deploy | ✅ Dockerfile, railway.json, /health, limits | ✅ production build runs and restarts cleanly | ☐ Railway deploy, phone on mobile data |
| 7 Docs | ✅ README | — | ☐ video, links in the form |

## Added after the first live run (2026-11-28)

- **More contact fields:** address (street, city, state, postal code, country), birthday, description.
- **Edit a saved contact** (`open_contact_for_edit`): fixes "Oops, the phone is wrong" after saving, with the same
  read-back → yes → save → check flow. Cancel leaves the record unchanged.
- **Move an opportunity to another stage** (`find_opportunity` → `open_opportunity` → `set_stage`): asks when names
  are ambiguous (the demo has two "Bulk Order #56"), confirms "from X to Y", and checks stage + probability through the API.
- **Narration before action:** actions wait until the agent's sentence has been playing ~0.7 s.
- **Faster navigation:** in-app hash changes instead of full page reloads (opening the form took 5.5 s on the live demo).
- **Live fixes:** `#navbar` is 0 px tall on the real demo; the SDK defaults to API `v1`, which doesn't serve Live;
  the text model call now times out after 25 s instead of hanging.

## Plan deviations (and why)

- **Accounts** is a multi-link on this demo, not a single Account. The driver keeps exactly one (it replaces the
  previous pick).
- **Title** isn't its own field: it's the contact's role on the picked account, so `title` needs an account first.
  The tool says so when called without one.
- **Scope grew from one workflow to three** (create, edit, move an opportunity), all on one state machine with the same
  safety steps. The plan had the opportunity flow as a stretch goal.
- **verify_record mismatch** stays in VERIFYING (the plan said FILLING) because after a save the form no longer
  exists. The agent reports the exact discrepancy instead.
- **save_record takes `user_confirmed: true`**, and the router also checks the form still equals what was read back,
  beyond the state gate.
- **Highlights**: 600 ms before clicks, 300 ms before typing into a field (so multi-field fills stay under the tool
  time budget).
- **Offline model** (`AGENT_MODEL=offline`): a rule-based stand-in so the UI, sessions and audio pipeline can be run
  and tested without Gemini. Not used in production.

## What to run first (on a machine that can reach the demo)

```bash
pnpm install && pnpm browsers && cp .env.example .env   # add GEMINI_API_KEY
pnpm m0 -- --runs 10 && pnpm p1 && pnpm p2             # Phase 1–2 against the live demo
pnpm harness                                           # talk to it in text
pnpm build && node apps/server/dist/src/index.js       # open http://localhost:8080, click Start talking
pnpm replay -- --audit logs/                           # after testing: audit + latency numbers
```
