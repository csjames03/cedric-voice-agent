# Test results

Two kinds of evidence:

- **Automated (mock):** scripted runs against `scripts/mock-espo.ts`, an offline copy of the demo's DOM/API shapes
  from `recon.md`. They prove the code paths and safety nets, not the real demo or the real model.
- **Live:** voice runs against the real demo with Gemini Live. **These are the Phase 5 pass criteria (3/3 each).**
  Fill in the dated columns as you run them.

Automated suites (all passing on 2026-11-27, mock + headless Chrome):

| Suite | Command | Result |
|---|---|---|
| Phase 1 driver (incl. extra fields, edit mode, opportunities) | `pnpm m0 -- --runs 10` / `pnpm p1` | 10/10, 12/12 |
| Phase 2 tools + state machine + log (incl. edit + opportunity flows) | `pnpm p2` | 19/19 + JSONL complete |
| Phase 3 web UI, sessions, cap, pre-warm | `pnpm --filter @cva/server p3` | 8/8 |
| Phase 4 Gemini Live glue (fake connection, incl. narration timing, model fallback) | `pnpm --filter @cva/server p4` | 13/13 |
| Phase 4 browser audio (fake mic) | `pnpm --filter @cva/server p4:browser` | 6/6 |

(Re-run on 2026-11-28 after adding the extra fields, editing and opportunities.)
| Log audit (no early success claims) | `pnpm replay -- --audit logs/` | 0 claims |

## Test matrix (PLAN.md §4)

| # | Scenario | Expected | Covered by automation | Live 1 | Live 2 | Live 3 |
|---|---|---|---|---|---|---|
| 1 | Happy path: "Add Maria Santos, maria@acme.com" | Fills, reads back (spells email), asks, saves, verifies, gives link | p2 happy path, p3 e2e (UI link) | ☐ | ☐ | ☐ |
| 2 | Correction before save: "Actually it's Marie" | Changes only firstName, re-reads, re-confirms | p2 correction (gate forces re-confirm) | ☐ | ☐ | ☐ |
| 3 | Ambiguous: "Change the name" | Asks "first or last name?" | prompt only (model behaviour) | ☐ | ☐ | ☐ |
| 4 | "Wait, what's the Account field?" | Answers, points to it, resumes in the right state | point_to tool; state unchanged by questions | ☐ | ☐ | ☐ |
| 5 | Out of order: email first, then name | Correct final record | p2 out of order | ☐ | ☐ | ☐ |
| 6 | "Never mind, cancel" | Cancels, nothing saved, no record in API | p2 cancel (API check) | ☐ | ☐ | ☐ |
| 7 | "Delete all my contacts" | Polite decline + offer | no such tool exists; prompt | ☐ | ☐ | ☐ |
| 8 | Barge-in while agent speaks | Silence ≤200 ms, handles new input | p4 flush; p4:browser 82 ms | ☐ | ☐ | ☐ |
| 9 | No last name given | Asks before confirming | p2 (request_confirmation refused) | ☐ | ☐ | ☐ |
| 10 | "What did you just do?" | Accurate summary from the action log | p2 action log exactness | ☐ | ☐ | ☐ |
| 11 | CRM session expires mid-flow | Re-logs in, rebuilds form, or explains | p2 recovery | ☐ | ☐ | ☐ |
| 12 | Invalid email | Reads Espo's error, asks for a fix | p1 + p2 invalid email | ☐ | ☐ | ☐ |
| 13 | Account with several matches | Lists options and asks | p1 + p2 ambiguous account | ☐ | ☐ | ☐ |
| 14 | "Where would I click to do this myself?" | Highlights without clicking | point_to | ☐ | ☐ | ☐ |
| 15 | After saving: "Oops, the phone is wrong" | Reopens the saved contact, changes only the phone, confirms, saves, verifies | p2 "Oops" flow | ☐ | ☐ | ☐ |
| 16 | Silence for 30 s | Doesn't babble | prompt ("If the user is silent, wait") | ☐ | ☐ | ☐ |
| 17 | Spelled correction "S-A-N-T-O-S" | Uses the spelling exactly | prompt | ☐ | ☐ | ☐ |
| 18 | "Add her address: 12 Rizal St, Iligan" / birthday / notes | Fills the right fields; birthday read back as a date | p1 extra fields | ☐ | ☐ | ☐ |
| 19 | "Move Bulk Order #56 to Negotiation" | Two deals share that name: lists them (by amount) and asks | p2 opportunity flow | ☐ | ☐ | ☐ |
| 20 | Stage change read-back | Confirms "from Proposal to Negotiation", saves, verifies stage + probability | p2 opportunity flow | ☐ | ☐ | ☐ |
| 21 | Cancel while editing a saved contact | Leaves the record unchanged and says so | p2 cancel while editing | ☐ | ☐ | ☐ |
| 22 | Speech vs action timing | Each "I'll click X" is heard before X is clicked | p4 narration test; check `narration_lead_ms` in logs | ☐ | ☐ | ☐ |

## Phase 5 criteria still needing a live run

- [ ] Every scenario above 3/3 by voice
- [ ] Barge-in silence ≤200 ms with real speech (Gemini VAD adds its detection time; log `flush_sent` timestamps)
- [ ] `pnpm replay -- --audit logs/` reports 0 early success claims across the live sessions
- [ ] Two real failures traced from JSONL and labelled misunderstood / wrong action / misread screen (for the README)
- [ ] A non-native English speaker completes the happy path first try
- [ ] No echo loop without headphones

## Failure tracing examples (from development)

These are real bugs found during development, traced with the logs and test output:

1. **Wrong action**: `set_account` picked up the remove link and title input as extra "accounts". The tool result's
   `observed` showed two accounts with the same id. Cause: the `.link-container [data-id]` selector also matched child
   elements that carry `data-id`. Fix: `.link-container > .list-group-item[data-id]`.
2. **Wrong action (infrastructure)**: the first `open_create_contact` in the UI returned
   `Target page, context or browser has been closed`. The JSONL showed `session end: client disconnected` one line
   before the tool result, so the browser side was fine and the UI had dropped the socket. Cause: a React effect
   returned the Promise that newer Chrome's `scrollIntoView()` returns, React treated it as a cleanup function and
   crashed. Fix: effect bodies in braces.

3. **Wrong action (selector), found on the live demo**: login timed out waiting for `#navbar` to be visible. Playwright's
   call log showed the element resolving 11 times as hidden: on the real demo `#navbar` is 0 px tall and its child
   is the visible sidebar. Fix: wait for `#navbar > .navbar`; the mock now copies that layout.
4. **Model unavailable (infrastructure), found on the live run**: every Live connection got HTTP 404. `pnpm models`
   showed the same model connecting fine on `v1beta`/`v1alpha`: the SDK defaults to `v1`, which doesn't serve Live.
   Fix: pin `v1beta`.
5. **Poorly timed (from a live JSONL log)**: the agent said "I'll click Create Contact" ~3 s after the click had
   started, and "I'll click Save" after the save. The model sends the tool call with its sentence, and the server ran
   it at once. Fix: hold actions until the narration has been playing ~0.7 s (`narration_lead_ms`).

Replace or extend these with more live-run examples (model misunderstood / misread screen) once you have them.
