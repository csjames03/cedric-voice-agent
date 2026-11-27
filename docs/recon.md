# Phase 0 Recon: EspoCRM demo

Checked live on https://demo.us.espocrm.com on **2026-11-27** (via a real browser at a 1280×800 viewport).

## Login

- The demo has a custom login page. There is **no password box**: the username is a `<select>` (only `admin` /
  "Administrator"), there is a language `<select>`, and the password is a **hidden input with value `1`**.
- To log in, just click `#btn-login` (a submit button inside `#login-form`).
- After login, the URL becomes `/?l=en_US` and the dashboard loads. No extra locale screen showed up.
- Login page detection: `#login-form` is visible.
- The demo is **shared**: many people use it at the same time.

## Data reset

- **The demo resets about every 6 hours** (seen at 00:00 and 18:00 UTC, i.e. 08:00 and 02:00 in Manila). A contact
  created at 01:56 Manila time was gone (404) by 02:05, and every seeded record then showed `createdAt` 18:00:24 UTC.
  Saved-record links stop working after a reset; that's the demo, not the agent.

## URLs (hash routes)

| View | Hash |
|---|---|
| Contact list | `#Contact` |
| Create contact | `#Contact/create` |
| Saved contact | `#Contact/view/<id>` (ids are 17-char lowercase hex, e.g. `35e6fffd25cc83da1`) |

## Create Contact form

Every field lives in a cell: `.record .cell[data-name="<field>"]`. The create layout (from
`GET /api/v1/Contact/layout/detail`) is: name, accounts / emailAddress, phoneNumber / address, birthday / description.
The side panel holds Assigned User and Teams.

| Field | Selector | Notes |
|---|---|---|
| Salutation | `select[data-name="salutationName"]` | A **selectize** widget. Options: `""`, `Mr.`, `Ms.`, `Mrs.`, `Dr.`. Set it with `el.selectize.setValue(v)` |
| First name | `input[data-name="firstName"]` | plain text |
| Last name | `input[data-name="lastName"]` | plain text, **the only required field** |
| Email | `.cell[data-name="emailAddress"] input.email-address` | `type="email"`; the first input is the primary address |
| Phone | `.cell[data-name="phoneNumber"] input.phone-number` | the first input; a type select (Mobile by default) sits next to it. The value is kept as typed (`+1 555 0100`) |
| Accounts | `.cell[data-name="accounts"] input.main-element` | **Multi-link ("Accounts"), not a single "Account".** Placeholder "Select" |
| Title | `.cell[data-name="accounts"] .link-container [data-id="<accountId>"] input.role` | **Title has no field of its own.** It is the contact's *role on an account* and only appears after an account is picked (placeholder "Title"). So `title` needs an account first |

### Accounts autocomplete

- Typing fires `GET /api/v1/Account?maxSize=20&select=id,name&q=<text>`.
- Suggestions render in `.autocomplete-suggestions` (several hidden copies exist on the page; use the one that is
  **visible**) as `.autocomplete-suggestion` items. The first one gets `.autocomplete-selected`.
- If there's no match, the box simply stays hidden. There's no "no results" text.
- **Enter** picks the highlighted suggestion; clicking a suggestion works too.
- After you pick one, it appears as `.link-container .list-group-item[data-id="<id>"]`, with the name in
  `.link-item-name` and a remove link `a[data-action="clearLink"][data-id="<id>"]` (checked: it removes the row).
- Test data: `Irving` matches 2 accounts ("Irving's Sport Goods" and "Irving's Sport Goods Branch"), which is good for
  the ambiguity check. `AFP` matches exactly one.

### Buttons

- Save: `button[data-action="save"]`
- Cancel: `button[data-action="cancel"]`
- Cancel on a dirty create form goes **straight back to `#Contact`**, with no confirm modal (checked).
- On the list view, "Create Contact" is `.page-header a[data-action="create"]` (`href="#Contact/create"`).
- The app shell: `#navbar` is **0 px tall** (its child `#navbar > .navbar` is the fixed, visible 768 px sidebar). Wait for `#navbar > .navbar`, not `#navbar` (found in a live run, 2026-11-28).

### Validation errors

When Save fails, the URL stays at `#Contact/create` and:

- the bad cell gets the class `has-error` (`.cell.has-error[data-name="name"]`)
- a `.popover` shows the message
- a toast `.alert.alert-danger` says "Not valid"

| Case | Cell | Popover text |
|---|---|---|
| No last name | `name` | `Last Name is required` |
| Bad email | `emailAddress` | `Email should be a valid email` |

**Gotcha:** after a failed save, Espo **re-renders the inputs**, so old element handles go stale. Always re-query by
selector.

### Successful save

- The URL changes to `#Contact/view/<id>` about **1.4 s** after clicking Save.
- On the record view, the values are in `.record .cell[data-name="<field>"] .field` (empty shows as `None`; the phone
  shows with its type, e.g. `+1 555 0100 Mobile`).

## Edit a saved record (checked 2026-11-28 on a seeded contact, then restored)

- On the record view, Edit is `.actions-btn-group button[data-action="edit"]`. The URL **doesn't change** in edit mode.
- Edit mode uses **the same inputs as the create form** (`input[data-name="firstName"]`, `.cell[data-name="phoneNumber"]
  input.phone-number`, accounts rows, …).
- Save: `.record button[data-action="save"]` (shows "Saving..."). About 0.1 s later the inputs are gone and the Edit button
  is visible again: that's the success signal. Cancel: `.record button[data-action="cancelEdit"]`, no confirm modal.
- Validation in edit mode looks exactly like create (`.cell.has-error[data-name="name"]` + popover "Last Name is required").
- Setting a value + firing `change` (what the driver does) saves correctly (checked description and phone through the API).

## More contact fields

| Field | Selector | API attribute | Notes |
|---|---|---|---|
| Street | `textarea[data-name="addressStreet"]` | `addressStreet` | |
| City / State / Postal code / Country | `input[data-name="addressCity"]` … `addressState`, `addressPostalCode`, `addressCountry` | same names | |
| Birthday | `input[data-name="birthday"]` (datepicker) | `birthday` = `YYYY-MM-DD` | Typed in the app's date format: `GET /api/v1/Settings` → `dateFormat: "MM/DD/YYYY"`. Typing `03/15/1990` stored `1990-03-15`; the view shows "Mar 15, 1990" |
| Description | `textarea[data-name="description"]` | `description` | |

## Opportunities

- 42 seeded opportunities. View: `#Opportunity/view/<id>`, the same Edit/Save/Cancel buttons as contacts.
- **Stage** is a selectize widget `select[data-name="stage"]` (set with `el.selectize.setValue(v)`). Options, in order:
  Prospecting, Qualification, Proposal, Negotiation, Closed Won, Closed Lost. **Probability follows the stage
  automatically** (10/20/50/80/100/0). Checked: Closed Won → Negotiation saved stage + probability 80 via the API, then
  restored.
- Search: `q=` is a **prefix** match ("printers" misses "10 Printers Order…"). Use a contains filter on name OR account:
  `where[0][type]=or&where[0][value][0][type]=contains&where[0][value][0][attribute]=name&…[1][attribute]=accountName`.
- **Two different deals are both called "Bulk Order #56"** (same account, stage and close date; amounts 26,800 vs 9,800),
  a real ambiguity case. The agent must ask, using the amount to tell them apart.

## REST API

- **Auth: the `auth-token` cookie** that the login sets. A same-origin request with cookies returns 200.
  The `espo-user-auth` value in localStorage sent as an `Espo-Authorization` header with no cookie returned **401**, so
  don't rely on it.
  → On the server, use Playwright's `context.request`, which sends the context's cookies automatically.
- `GET /api/v1/Contact/<id>` returns `firstName`, `lastName`, `name`, `salutationName`, `emailAddress`,
  `phoneNumber`, `accountId`, `accountsIds`, `accountsNames {id: name}`, `title`.
  Checked on a test record: every value matched the form input (e.g. `accountsNames = {"659d2bac33c0ad6be":"AFP Supply"}`).
- `GET /api/v1/Contact?maxSize=2&select=id,name` returns `{ list, total }`.
- `GET /api/v1/App/user` returns 200 when logged in; good as an `ensureLoggedIn` probe.

## Gemini Live (from current Google docs; check in AI Studio before Phase 4)

- **Models (updated 2026-11-28 after a live run):** voice uses `gemini-3.8-live`, text uses `gemini-3.8-flash`.
- **Gotcha: `@google/genai` 3.6 defaults to API version `v1`, and the Live endpoint isn't served on `v1`**, so the
  WebSocket handshake returns **HTTP 404** for every model name. Live connects on `v1beta` and `v1alpha` (checked with
  `pnpm models`: `gemini-3.8-live`, `gemini-3.1-flash-live-preview` and `gemini-2.5-flash-native-audio-preview-12-2025`
  all OK on both). `GeminiLive.ts` pins `v1beta`, falling back to `v1alpha`.
- The key's model list (`models.list`) doesn't include Live models at all, so the code doesn't rely on it to find them.
- Audio in: raw 16-bit PCM, 16 kHz, little-endian, mono. Audio out: raw 16-bit PCM, **24 kHz**, little-endian.
- Connection lasts about 10 minutes (you get a `goAway` notice first); audio-only sessions go up to 15 min; the context
  window is 128k tokens. Session resumption and context-window compression exist for handling these limits.
- Free-tier rate limits (concurrent sessions, RPM, TPM) depend on the usage tier. **TODO (James): copy the current
  numbers from the AI Studio rate-limits page here.**

## Phase 0 checklist

- [x] Selectors checked on the live demo (above)
- [x] API returns contact JSON with the session's auth (cookie). It's done in-browser rather than with `curl`; to curl
      it, copy the `auth-token` cookie: `curl -H "Cookie: auth-token=<token>" https://demo.us.espocrm.com/api/v1/Contact/<id>`
- [~] Gemini model name and audio formats written down; **free-tier limits still to fill in**
- [x] `pnpm build` passes on the empty repo
