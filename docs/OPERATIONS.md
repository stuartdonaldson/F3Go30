# OPERATIONS — F3Go30

## Deployment

### Model

The script is bound to the Go30 Template spreadsheet and has no standalone deployment. Script
files live in `script/` and are pushed to Google Apps Script via `pnpm run deploy:prod` (which invokes `tools/manage-deployments.js`).

Since ADR-010, the Template is the **only** runtime container — all triggers and dispatch logic
run there. Monthly tracker copies are pure data spreadsheets with no bound logic of their own, so
there is nothing to push or initialize on them. A push to the Template's script takes effect
immediately for every past, current, and future tracker. **This also means the Template is live
production, not a safe test environment** — see §Testing for the dev/test spreadsheet plan.

**Mid-month patch procedure:** there is no separate "month" deploy target or workflow — a fix
needed partway through a live month is delivered the same way as any other change: validate on
SIT (`pnpm run deploy:sit`), then `pnpm run deploy:prod` (or `pnpm run release:patch`) to the
Template. It takes effect immediately for the in-progress month tracker (and every other tracker)
with no extra step. (A separate `monthScriptId`/`deploy:month` target existed before ADR-010,
when the monthly copy still ran its own bound script; it was retired in F3Go30-shsx and no longer
applies — see `docs/deployment-model.md` for the historical context.)

### Prerequisites

- Template spreadsheet is created and owned by the operator (this is the Go30 Template spreadsheet used by `copyAndInit`).
- `clasp` is installed and authenticated before pushing: `clasp_config_auth=~/.clasprc-f3go30.json clasp login`. The same env var (or `--auth <file>`) is required by every other clasp command too — see project CLAUDE.md §clasp.

### Installation

```bash
pnpm run deploy:prod   # full deploy: push code + update named deployment URL
```

`tools/manage-deployments.js` writes `.clasp.json` automatically before each push — do not
edit `.clasp.json` by hand. Both `deploy:prod` and `deploy:sit` do a full deploy (code push
plus named deployment URL update); `pnpm run push` is a kept alias for `deploy:prod`.

**Before changing a web app request or response shape, read §API compatibility with installed
clients below** — the deploy pushes the backend and the static client together, but they do not
land on a PAX's device together.

### API compatibility with installed clients

A plain web page self-corrects on the next visit. An **installed** PWA may not re-fetch its
document for days — Android resumes the existing task on home-screen launch, iOS suspends and
resumes — so we no longer control when a client updates. `pnpm run deploy:*` pushes the GAS
backend and the static build together, but they *land on the client* at different times, leaving
an open-ended version-skew window. A stale client posting to a new server must keep working.

The standing rule for the two JSON dispatchers — `handleCheckinPost_` and `handleSignupPost_`
(`script/WebApp.js`), the entire blast radius of this constraint:

- **Additive response fields are safe.**
- **Renaming or removing a response field an older client reads is a breaking change.**
- **A request field a newer client sends must remain OPTIONAL server-side.**
- **Behaviour changes to an existing action must be backward-compatible, or ship as a new
  action.**

**Seeing which builds are still live before making a breaking change:** every `callApi` POST
stamps the client's build as `clientVersion` (F3Go30-833s.15), which `WebApp.js` lifts into the
request log — query it in Axiom (`tools/query_axiom.py`) to find the oldest build still posting.
Clients missing the field log as `legacy`.

**Client telemetry piggyback (F3Go30-ga01), an example of the rule:** every `callApi` request
except `clientTelemetry` carries an optional `clientRequestId` (logged on the `doPost` row, and
stamped on any client error record for that request) and, when the client's queue is non-empty,
an optional `telemetry: { records: [...] }` (≤ 5 records, ~2KB). `handleCheckinPost_` logs those
records before running the action and returns `telemetryAck: [ids]` on every JSON response,
`ok:false` included. The client dequeues only acked ids. An old client sends neither field and is
unchanged. A new client on an old server gets no `telemetryAck` and falls back to the standalone
`clientTelemetry` upload. Server dedupe is per-id CacheService keys (6h TTL, fast path) backed by a sharded UserProperties store holding ids for 8 days (F3Go30-5c2a.16; not ScriptProperties, which is read whole on every request). The retired
`CLIENT_TELEMETRY_DEDUPE_SEEN_IDS` Script Property is no longer read or written and can be deleted.

**Team roster (ADR-023), an example of the rule:** identify adds `teamList` (the TeamDB
suggestions) and keeps returning `aoList`/`goalList` — both set to that same list — so a pre-ADR-023
installed client's AO dropdown and custom-team datalist each still show the roster. Prefilled
`data.teamType` is `'other'` for any non-blank team, routing an old client to its free-text field.
Save ignores any `teamType` it receives; the team is snapped to its TeamDB spelling server-side.

**Inspire PAX names (F3Go30-5dt9), an example of the rule:** `bonusAdd`/`bonusEdit` accept an F3
name in the existing `link` field. A refused name returns `error: 'invalid_link'`, which older
clients already show inline, plus an additive `reason` (`pax_is_self`, `pax_not_signed_up`,
`pax_not_new`, `pax_already_claimed`) that current clients turn into the specific message. The name
is stored exactly as sent because clients confirm a lost write by comparing `link` exactly.

Clients also *self-heal* once they do reach the server: an identify response's `config.appVersion`
is compared against the document's own `STATIC_BUILD_VERSION_`, and a mismatch raises a
dismissible "newer version available — reload" banner (F3Go30-833s.18). That shortens the skew
window; it does not close it, since a client that never reaches the server never sees the banner.

---

## Configuration

### Config Sheet

Runtime values read by the script at execution time. Located in the spreadsheet tab named
`Config`. Column A is the variable name, column B is the primary value, column C is the
secondary value.

| Variable | Column B | Column C | Used by |
|----------|----------|----------|---------|
| `Site Q` | Site Q display name | Site Q email address | `copyAndInit()`, `autoGenerateNextMonthTracker()` — form confirmation message and email notifications |
| `Email Test Mode` | `Yes` or `No` | Optional backup toggle value | Shared outbound email wrapper — when enabled, app emails are sent only to the Site Q email and include the intended recipient list in the message body |
| `NameSpace` | Region identifier (e.g. `F3Waxhaw`) | — | `copyAndInit()`, `autoGenerateNextMonthTracker()` — drives spreadsheet name (`YYYY-MM-NameSpace`) and URL aliases |
| `LogFile` | Drive file URL (written automatically on first use) | — | `copyAndInit()` — appends structured JSON log entries for UC-5 developer verification |
| `Context Date` | `YYYY-MM-DD` override (optional, blank = unset) | — | `resolveContextDate_()` (go30tools.js) — namespace-scoped fallback "today" for the webapp's month-boundary/date-navigation logic (F3Go30-31w5.1); set via the `setContextDate` admin action or the Template's "Set Test Context Date..." menu item. Ignored outright on PROD. |
| `TeamSuggestWindowDays` | Positive number of days (optional; default 90) | — | `readTeamRosterView_()` (teamRoster.js, ADR-023) — sign-up team suggestions are the active `TeamDB` teams whose `LastUsed` falls within this many days, then every `pinned` team (Solo is one, listed last). Template-resolved Config row. |
| `Announce.<day>` (e.g. `Announce.11`) | Splash-notice **title** (plain text) | Splash-notice **body** (rendered as HTML — links/formatting allowed) | `checkinClientConfig_dw_` / `resolveActiveAnnouncement_dw_` (dashboardWebapp.js, F3Go30-g9bi) — pushes a blocking splash notice ("HC moved to Saturday") to the check-in app for pax. `<day>` is the integer day-of-month the notice starts on; it auto-expires after day+3 (server-computed against `resolveContextDate_`'s "today", so it honors a `Context Date` override on SIT). A **blank title** is treated as an unconfigured/empty entry and is never shown, even if the body column has leftover text — the title is the "is this row filled in" signal. The body may be blank (title-only notice) and, when present, is rendered as HTML (`innerHTML`, not escaped text) so it can include a link — safe only because this column is Site-Q/admin-edited, never PAX-supplied. Same scope as `Context Date` above — the ns/Template-resolved Config sheet, shared by every monthly tracker under that namespace, not a per-monthly-tracker-copy row. Set/clear via the `setConfigValue` admin action (e.g. `setConfigValue --body '{"key":"Announce.11","primary":"HC Moved","secondary":"Moved to <a href=\"...\">Saturday</a> this week"}'`) rather than hand-editing the sheet. If more than one row's window is active at once, the newest (highest) day wins — only one shows at a time. Dismissal is client-only (localStorage) in V1 — clearing/editing this row on an already-open PAX device closes the splash on their next identify/dashboard/resume-refresh (no manual client-side reset needed). |
| `Celebrations` | `on` to turn check-in celebrations on; blank or no row means off | — | `checkinClientConfig_dw_` (dashboardIdentity.js, F3Go30-koqf.2) — site-wide switch for the check-in animations, no redeploy needed. Set with `setConfigValue --body '{"key":"Celebrations","primary":"on"}'`. A phone picks it up on its next identify. Same scope as `Context Date` above. |

### Environments

Two script projects exist. **Default environment is SIT** unless PROD is stated explicitly.

| Label | `local.settings.json` key | Spreadsheet key | Purpose |
|-------|--------------------------|-----------------|---------|
| **SIT** (System Integration Test) | `testScriptId` | `testSpreadsheetId` | Development and pre-release testing |
| **PROD** | `templateScriptId` | `templateSpreadsheetId` | Live production — the real Go30 Template |

Use `pnpm run deploy:sit` for SIT; `pnpm run deploy:prod` / `pnpm run release:*` for PROD. (`deploy:test` and `push` are kept as aliases.) Never push to PROD without first passing SIT validation.

### Smoke Mode

Smoke mode lets you test the full go-live flow (tracker creation, signup, check-in, bonus,
dashboard) against a disposable, namespace-provisioned copy of the Template — not the bound
SIT/PROD spreadsheet — so a smoke run can never contaminate real TrackerDB/PaxDB data. Run on
SIT first; repeat on PROD before go-live. This supersedes the legacy `SMOKE_MODE`/
`SMOKE_TRACKER_ID` single-shared-tracker mechanism (ADR-014; F3Go30-4wv9/i5md.7).

**Automated workflow (recommended):**

```bash
node tools/smokeTestNamespace.js [--env sit|prod] [--template prod|sit]
# Default: --env sit --template prod
```

`--env` and `--template` are independent (ADR-014 D6) and answer two different questions:
- `--env` — which scriptProject+hostSpreadsheet **registers and runs** the namespace (which
  deployment's `NamespaceDB` the new namespace is added to, and which webapp URL the smoke run's
  HTTP calls hit). Defaults to `sit` — only pass `--env prod` on explicit instruction.
- `--template` — which spreadsheet is **copied from** to build the namespace's Template + recent
  trackers: `prod` copies `templateSpreadsheetId` (the live PROD Template — the real, current F3
  data), `sit` copies `testSpreadsheetId` (SIT's own Template — whatever test data currently
  lives there). Defaults to `prod`, so a default run (`--env sit`, no `--template` flag)
  registers its namespace under SIT but still provisions it from **PROD's real recent
  trackers** — this is deliberate (see CopyTemplate step 1 below) and predates the `--template`
  flag; it is not a SIT-only test against SIT's own data unless you pass `--template sit`
  explicitly.

One command does the whole lifecycle:
1. Disposes any stale `Kind='smoke'` `NamespaceDB` row left behind by a prior crashed/aborted
   run, before provisioning a new one.
2. Provisions a fresh namespace (`copyTemplateToNewEnvironment_`, `kind: 'smoke'`) — a Template
   copy + 3 recent real trackers, in its own sibling Drive folder, registered in `NamespaceDB`.
3. Live-verifies signup, check-in, dashboard render, bonus add/list, and cross-month bonus-edit
   relocation against that namespace (via `ns=<namespace>` / `targetMonth: 'current'|'explicit'`
   — see "Addressing a namespace tracker" below).
4. On success, tears its own namespace down automatically (`teardownEnvironment`,
   `trashFolder: true`) — no human pause needed.
5. On any scenario failure, leaves the namespace in place and prints manual cleanup steps
   (Drive folder to trash + `NamespaceDB` row to delete) instead of tearing it down, so there's
   always something to inspect.

If a run needs cleaning up outside the normal flow:
```bash
node tools/callWebapp.js teardownEnvironment --env <env> --body '{"nameSpace":"<ns>","trashFolder":true}'
```

**Addressing a namespace tracker deterministically:** pass `ns: "<namespace>"` on any webapp
request (or `--ns <namespace>` via `tools/callWebapp.js`) to resolve entry points against that
namespace's own `TrackerDB`/`PaxDB` instead of the bound spreadsheet's (ADR-014 D1/D2). Within a
namespace, address a specific copied month with `targetMonth: 'current'` (the namespace's own
current month) or `targetMonth: 'explicit'` + `targetSheetId: "<sheetId>"` for any other month it
copied — e.g. to put the same test PAX in two separate months at once for cross-month
bonus-relocation coverage. An `ns` not present in `NamespaceDB` is rejected, never opened
directly (anti-enumeration — F3Go30-i5md.5).

**Source qualification (F3Go30-xj1q.2):** `scanTrackers()` excludes any file in the *bound*
deployment's own folder named with `(Smoke)`/`(Expired)` from every scan by default — belt-and-
braces protection against a manually mislabeled artifact, independent of namespace provisioning
(a namespace environment lives in its own sibling folder and is never a candidate for the bound
deployment's folder walk in the first place). It logs one `scanTrackers.smokeArtifactsExcluded`
warning (visible via `tools/query_axiom.py` or Stackdriver) listing what it skipped.

### Verifying the check-in "known but unregistered" fallthrough (F3Go30-xj1q.1)

Manual/SIT verification for the PaxDB fallback: a PAX known from a prior month's sign-up but
absent from the CURRENT month's tracker should be auto-carried into a prefilled sign-up, not
shown a dead-end "not found" message. There's no separate smoke toggle for this — it just needs
a PAX present in `PaxDB` (any prior month, scanned in via `runScanTrackers`) but absent from the
current month's Tracker roster.

```bash
# 1. Confirm a fixture PAX exists in PaxDB but not on the current tracker (see the
#    "known-but-unregistered" fixture note below for how one is established/reused).
node tools/callWebapp.js getSheet --env sit --body '{"sheetName":"PaxDB"}'
node tools/callWebapp.js getSheet --env sit --body '{"sheetName":"Tracker"}'   # current tracker's roster

# 2. Call identify directly against cmd=checkin with that PAX's f3Name/email — expect
#    { ok: true, matched: false, knownPaxNotRegistered: true, f3Name, email } (no tokenInvalid).
curl -s -X POST "https://script.google.com/macros/s/<deploymentId>/exec?cmd=checkin" \
  --data-raw '{"action":"identify","f3Name":"<fixture name>","email":"<fixture email>"}'

# 3. In a browser (or tests/playwright/static-signup.spec.js's month-boundary test), confirm the
#    check-in identify form auto-redirects to ?cmd=signup&targetMonth=current&autoStart=1 with
#    the name/email prefilled, rather than showing the generic "we couldn't find you" message.
```

`runScanTrackers` must have run (PaxDB is scan-derived, not written synchronously by sign-up)
after any fixture PAX's tracker is placed and before this check. A truly-unknown F3 Name + Email
(present in neither PaxDB nor the current tracker) must still show the generic message with no
auto-redirect — the two cases are deliberately visually indistinguishable except for that
redirect, preserving the anti-enumeration property described in `docs/DESIGN.md`.

**Established SIT fixture (F3Go30-xj1q.1, Stage 4):** `LateSignupTest` /
`latesignup@example.com`, signed up for the "next" month only. There was no supported way to
write a PAX row directly into an existing prior-month tracker (no admin action for it, and
hand-editing a live spreadsheet via browser automation was correctly refused as an unsanctioned
write path) — a normal `save` signup call against a freshly created "next" month tracker gives
the same fixture shape (`PaxDB` entry tied to a non-current `sheetId`) via a fully supported
path:
```bash
# One-time setup (already done on SIT as of 2026-07; re-run only if the fixture needs
# re-establishing, e.g. after the "next" month becomes "current" and rolls this PAX in):
node tools/callWebapp.js createTrackerForMonth --env sit --body '{"startDateIso":"2026-08-01"}'
node tools/callWebapp.js save --cmd signup --env sit --body \
  '{"f3Name":"LateSignupTest","email":"latesignup@example.com","targetMonth":"next",
    "teamType":"AO","team":"Crucible","who":"Fixture WHO for known-but-unregistered test",
    "what":"Fixture WHAT for known-but-unregistered test","how":"Fixture HOW for known-but-unregistered test"}'
node tools/callWebapp.js runScanTrackers --env sit
```
This PAX is intentionally left in place (same rationale as `Go30-Demo-Script.md`'s NoSadClown) —
it's reused by both `tests/playwright/static-signup.spec.js`'s month-boundary test and
`tests/playwright/demo-screenshots.spec.js`'s `06b-checkin-known-not-enrolled.png` shot. It will
need to be re-established once "next" rolls forward into "current" (at that point it would start
resolving as registered, breaking the fixture) — watch for that if these tests start failing
after a month boundary passes.

### CopyTemplate — standing up a new environment

`node tools/copyTemplate.js <folderName> [--env sit|prod] [--tracker-count 3]
[--source-template-id <id>] [--kind smoke|regional|demo]` stands up the *files* for a
brand-new, fully isolated environment (e.g. a different F3 region) and registers it, without
deploying or initializing anything:

1. Copies **`--source-template-id`** (defaults to PROD's `templateSpreadsheetId` from
   `local.settings.json`) into a new sibling Drive folder named `<folderName>` — the bound
   Apps Script project comes along automatically (Drive file copies of a container-bound
   spreadsheet duplicate the bound script too). Per ADR-014 D6, source and destination are
   deliberately decoupled: `--env` picks the deployment that *executes* the request and owns
   the destination `NamespaceDB` registry (typically SIT); `--source-template-id` picks what
   gets copied *from* (typically PROD). Running `--env sit` never copies SIT itself.
2. Forces the copied Template's Config sheet to safe defaults — **`Email Test Mode` = `Yes`**
   (fail-safe; the operator never has to remember to set this) and **`NameSpace` = `<folderName>`**
   (the copy gets its own identity instead of inheriting PROD's — `<folderName>` is one
   identifier used for the folder name, the Template-copy name suffix, the Config `NameSpace`,
   and the tracker-rename marker below). These are the *only* Config values that differ from a
   verbatim PROD copy — see `CopyTemplate.js`'s module header for why that must stay true.
3. Copies the N most recent **real** (non-smoke, non-expired) monthly tracker spreadsheets from
   TrackerDB into that same new folder, each renamed to `<original name> (<folderName>)` so a
   copied tracker is never visually indistinguishable from its PROD original.
4. Rebuilds the new Template copy's `TrackerDB`/`PaxDB` sheets from scratch, using only the
   copied trackers' new SheetIds — the raw copy would otherwise carry over the *entire* source
   TrackerDB/PaxDB history (both live inside the Template spreadsheet), pointing at the old
   trackers' original SheetIds instead of the copies.
5. Registers the new environment as a row in the **destination** (`--env`) deployment's
   `NamespaceDB` sheet — `NameSpace=<folderName>`, `TemplateId=<new copy's id>`,
   `Kind=<--kind, default smoke>`. Trigger fan-out opt-in columns (`NagEnabled`,
   `MinusOneEnabled`, `AutoGenerateEnabled`, `CleanupSessionsEnabled`) default to blank/off. **Per
   ADR-020, setting these columns to Enabled currently has no effect** — ADR-014 D4's fan-out loop
   (parent Template + Enabled `NamespaceDB` rows, each in its own try/catch) was never
   implemented; every time-based trigger still runs once, against the bound Template only. A
   `smoke`-kind environment never lives long enough for this to matter. Do **not** register a
   `regional`/`demo` tenant expecting nightly −1 marking, nag emails, monthly auto-generation, or
   stale-session cleanup until that fan-out loop lands. This is what makes the new environment
   addressable via `ns=<folderName>` on webapp/admin requests (ADR-014 D1) — request-driven paths
   are unaffected by this gap.

Edit triggers: the copy ends with the trigger sync, which gives a `demo`/`regional` namespace's
trackers edit triggers (within the limit of 12, DESIGN.md) and a `smoke` namespace none. `Kind`
defaults to `smoke`, so pass `--kind demo` for an environment that will be edited by hand.

Deliberately out of scope: other triggers, TinyURL short links, Script Properties,
and any deployment. Bringing the new environment live (initializing triggers, deploying its own
web app) is a separate, manual step — see `script/CopyTemplate.js`'s file
header. Teardown (removing the `NamespaceDB` row and optionally trashing the folder) is the
`teardownEnvironment` admin action / `teardownNamespaceEnvironment_` — see ADR-014 D6.

### TeamDB team roster (ADR-023, F3Go30-qeuu)

The Template's `TeamDB` sheet is the sign-up team roster (`Team | Aliases | Status | LastUsed |
UseCount | Possible Duplicate`); trackers never get a copy. Seed or refresh it from `ListDB` + `PaxDB` — idempotent,
it only ever raises `LastUsed`/`UseCount`, never renames or re-statuses a row:

```
node tools/callWebapp.js seedTeamDb --env <env>     # -> {ok, added, updated, total}
```

**Reconciling near-duplicate teams is a sheet edit (F3Go30-qeuu.7).** When two people type
slightly different names for the same team, the **Possible Duplicate** column flags it (the other
roster team it probably duplicates — same letters ignoring case/spaces/punctuation, or a typo or
two; recomputed whenever a sign-up adds a team and after every merge/rename). To fix it, **edit
the misspelled row's `Team` cell to the correct name**:

- If the new name is already a roster team, the row is **merged** into it — every PAX on the old
  spelling in the current (and next, if it exists) month's tracker moves to the correct team
  (Responses + PaxDB), the old spelling becomes an alias, and the misspelled row is deleted.
- Otherwise the row is **renamed** (old name kept as an alias) and its PAX are rewritten the same way.
- A toast in the sheet reports what happened ("Merged … — 3 PAX moved").

This runs from an installable edit trigger on the Template (`handleTeamDbEdit_`, installed by
`syncTrackerTriggers`, which every deploy runs). Edit **one Team cell at a time** — a multi-cell
paste is not reconciled (a toast says so). Clearing a Team cell restores it. Editing `Aliases` only
affects future saves. Earlier months keep their historical spelling.

**`Status` controls the sign-up suggestion list** (any case; a sign-up save never changes it):

| Status | Suggested at sign-up | "Did you mean" / save matching |
|--------|----------------------|--------------------------------|
| `active` (or blank) | Only if `LastUsed` is within `TeamSuggestWindowDays` (Config, default 90), sorted A–Z | Yes |
| `pinned` | Always, at the **end** of the list, in TeamDB row order — reorder the rows to reorder them (F3Go30-qeuu.9) | Yes |
| `hidden` | Never — PAX already on it keep it, and an exact name/alias match still joins it | Save matching only |

To add an always-suggested team, add a row with the `Team` name and `Status` `pinned`
(`LastUsed`/`UseCount` can stay blank).

`SOLO (no team)` has no special handling in the list: it is a `pinned` row, kept as the **last**
pinned row so the list leads with teams and ends with Solo. `seedTeamDb` adds it (pinned, last)
when TeamDB has no Solo row, but never changes an existing row's Status — if Solo is `active`,
set it to `pinned` and move it below the other pinned rows. Deleting or hiding the Solo row removes
Solo from the list.

The same rename/merge is available from the command line as `renameTeam`:

```
node tools/callWebapp.js renameTeam --env <env> --body '{"from":"Hawks Nest","to":"Hawk'"'"'s Nest"}'
# -> {ok, merged, team, responsesUpdated, paxDbUpdated, trackersChanged}
```

If `to` is already a roster team (by name or alias), `from` is **merged** into it (from's name and
aliases become aliases of `to`, UseCount summed, from's row deleted); otherwise `from` is
**renamed** and its old name kept as an alias. The current-month tracker (and next month's, if it
exists) has its Responses Team / Other team cells and PaxDB rows rewritten, is re-sorted, and its
caches wiped, so the dashboard regroups on the next read. Earlier months keep their historical
spelling. An unknown `from` returns `{ok:false, error:"unknown_team"}` and changes nothing.

### Retiring the HC Form (ADR-024, F3Go30-61ln)

The HC Google Form is retired; the static sign-up page is the only sign-up path and new trackers
are created without a Form. `closeHcForms` closes the Forms that already exist (the Template's
linked Form and every `TrackerDB` `FormId`): each stops accepting responses and shows "The Go30
sign-up form has moved. Sign up (or update your goals) here: <static sign-up URL>", then the
Template's Form is unlinked. Forms and response sheets stay in Drive (closed, not trashed).

**Ordering, per environment: deploy the no-Form build first, THEN run `closeHcForms`.** Unlinking
the Template's Form before that build is live would make the next `autoGenerateNextMonthTracker`
throw. Run SIT first, then PROD.

```
node tools/callWebapp.js closeHcForms --env <env> --body '{"dryRun":true}'   # report only, changes nothing
node tools/callWebapp.js closeHcForms --env <env>                            # real run
# -> {ok, dryRun, closed, alreadyClosed, missing, messageFailed, templateFormId, templateUnlinked}
```

| Field | Meaning |
|-------|---------|
| `closed` | Forms closed by this call (would be closed, under `dryRun`) |
| `alreadyClosed` | Forms that were already closed — nothing changed |
| `missing` | `FormId`s that could not be opened (deleted/inaccessible) |
| `messageFailed` | `{formId, error}` for Forms that were closed but rejected the closed-message text (Forms can return "Invalid data updating form"); the Form is still closed. Retry with a different `--body '{"message":"..."}'` |
| `templateFormId` | The Template's linked Form, if any |
| `templateUnlinked` | Whether the Template's Form was unlinked |

The action is idempotent: a rerun reports everything under `alreadyClosed` and changes nothing.
**SIT result (2026-10-02):** all Forms closed and the Template Form unlinked, but Google Forms
rejected *every* closed-message text (`messageFailed`, "Invalid data updating form." — with or
without a URL) when set on an already-closed Form; those Forms show Google's default "no longer
accepting responses" text. The action now sets the message *before* closing, so the PROD run
(Forms still open) is the first test of that order — check `messageFailed` in its result.
If `callWebapp` prints a bare "❌" with no message, prefix the command with
`NODE_OPTIONS=--dns-result-order=ipv4first` (client-side IPv6 connect failure, not a server error).
`cleanupTracker` still trashes a Form-era tracker's linked Form.

### Refreshing SIT's current-month tracker with PROD data (F3Go30-956l)

Unlike CopyTemplate above (which stands up whole new *files*), `copyProdTrackerToSit` refreshes
the *data* in SIT's own already-existing current-month tracker — for when SIT needs a realistic
snapshot of this month's real signups/scores without a full namespace stand-up:

```bash
node tools/callWebapp.js copyProdTrackerToSit --env sit \
  --body '{"sourceTemplateId":"<PROD templateSpreadsheetId>"}'
```

1. Resolves the **source**'s current-month tracker (via `getCurrentAndNextMonths_` against the
   opened `sourceTemplateId` spreadsheet — pass PROD's `templateSpreadsheetId` from
   `local.settings.json`) and the **destination**'s (SIT's own) current-month tracker the same
   way. Either side missing a current-month tracker fails outright
   (`source_current_tracker_not_found` / `destination_current_tracker_not_found`) — it never
   creates one (use `createTrackerForMonth` first if SIT has none for the target month).
2. Overlays PROD's `Tracker`, `Bonus Tracker` and `Responses` cell *values* onto SIT's
   already-existing same-named sheets, in place, one whole column at a time — it never deletes or
   replaces the destination sheet itself. A COLUMN is skipped entirely (left completely untouched)
   if a formula appears anywhere in it on either side, so a calculated column is never clobbered
   and a source formula's text is never copied in literally (column-, not cell-, granularity: a
   per-cell merge that is still written back with one `Range.setValues()` call has no way to skip
   individual cells — that call silently overwrites every formula cell in its range with a plain
   value, an earlier version of this tool did exactly that live). Any data validation on a copied
   column is cleared before writing, since a destination validation rule (e.g. a dropdown list)
   copied from the Template can otherwise reject a legitimate value from the real source data. This
   also means the destination sheet's identity, formatting, tab position, and any linked Google
   Form survive untouched (F3Go30-956l live-test finding: the original whole-sheet copy+delete
   approach failed live because Sheets refuses to delete a sheet with a linked Form — SIT's
   Responses sheet has one). A sheet missing on the source, or missing on the destination, is
   skipped (logged), not a hard failure; a failure partway through one sheet's columns is reported
   with that sheet's name attached (`Failed copying "<name>" sheet: ...`).
   Because formula columns are never overlaid, the action then extends the `Tracker` formulas to
   every data row (4 through the last row), copying from the data row that has the most of them
   (F3Go30-nxx4). Rows below the source's last row keep their earlier SIT names and data.
3. Wipes PaxCache and the dependent dashboard caches for the destination sheetId, then runs
   `scanTrackers()` so `TrackerDB`/`PaxDB` metrics reflect the copied data immediately — a
   programmatic sheet copy fires no `onEdit` trigger, so without this the caches would go stale
   until their TTL expired.

**Refuses outright on PROD** (`APP_DEPLOY_TARGET === 'TEMPLATE'`), same rationale as
`setContextDate`/`setConfigValue` — this is a SIT-refresh tool, never a PROD write path. Never
copies FROM SIT — `sourceTemplateId` always names the spreadsheet to copy *from*, and running
this action only ever writes to the deployment it's called against (`--env sit`).

### Performance Testing — Check-in Round-Trip Harness (F3Go30-qi26.5)

`tools/measureCheckinPerformance.js` provides a repeatable performance measurement harness for the
returning-user check-in flow (page load → auto-identify → check-in → dashboard). Use this to
capture before/after timings for optimization work.

```bash
node tools/measureCheckinPerformance.js <F3Name> [--env sit|prod] [--rounds N]
```

**Usage:**
- `node tools/measureCheckinPerformance.js TestPax` — single run against SIT
- `node tools/measureCheckinPerformance.js TestPax --env prod --rounds 3` — 3 runs against PROD

**Output:**
1. Per-round-trip timing table, broken down by GAS (`script.google.com`) and
   `googleusercontent.com` hosts, showing HTTP status, TTFB (time-to-first-byte), and total
   time for each request.
2. Axiom correlation window (start + end timestamps) for filtering GAS logs with
   `tools/query_axiom.py` — e.g.

   ```bash
   python tools/query_axiom.py --since 30m --where "_time >= '...' and _time <= '...'"
   ```

   to correlate the measurement run's network performance with server-side GAS execution logs.

**Notes:**
- Each round mints a unique identity token, so successive rounds measure independent sessions.
- Headless Chromium is used (no display required).
- Defaults to SIT environment; always test there first before running against PROD.

### Script Properties

Set in Apps Script Project Settings → Script Properties.

| Property | Required | Default | Description |
|----------|----------|---------|-------------|
| `TINYURL_ACCESS_TOKEN` | Yes (for URL shortening) | None | TinyURL API token |
| `BITLY_ACCESS_TOKEN` | No | None | Bitly API token; only needed if switching from TinyURL |
| `ADMIN_SHARED_SECRET` | Yes (for admin POST) | None | Secret required in `adminSecret` field of admin POST payloads |

---

## Running

All operations are initiated from the **F3 Go30** custom menu in Google Sheets. The menu is
visible only when the spreadsheet is opened by the owner account.

| Menu Item | Function | When to Use |
|-----------|----------|------------|
| Copy and Initialize | `copyAndInit()` | Start of each new month (manual). Registers the new tracker in `TrackerDB` — no per-tracker trigger step needed on the copy. |
| Initialize Template Dispatch Triggers (Template only!) | `initializeTemplateDispatchTriggers()` | Once, on the Template only — installs the daily minus-one, nag-email, check-in session cleanup, and PaxCache purge dispatch triggers. Warns if run elsewhere. |
| Initialize Monthly Trigger | `initializeMonthlyTrigger()` | Once on the template spreadsheet to schedule auto-generate |
| Reinitialize this spreadsheet | `reinitializeSheets()` | Development or reset |
| Run test function (DEV) | `testFunction()` | Developer use only |

> **Removed:** "Initialize Triggers" / `initializeTriggers()` is no longer part of the monthly
> workflow. No form-submit trigger is installed for any tracker (ADR-024); daily −1 marking and nag-email triggers are installed once,
> on the Template, via "Initialize Template Dispatch Triggers". Both dispatch to the correct
> tracker by resolving against `TrackerDB` or the firing event (ADR-010). A fourth trigger,
> `cleanupStaleCheckinSessions` (`CheckinSessions.js`), and `purgeStalePaxCache` below, are also
> installed by the trigger sync whenever absent (every deploy, nightly, tracker creation;
> F3Go30-30gp), so no menu step is needed for them. The session cleanup prunes
> abandoned (never revisited, 14 days) and stale (unused, 60 days) check-in bookmark sessions
> nightly; a `Last Used At` set in the future (e.g. 2099) marks a session that never expires, and
> neither a revisit nor the cleanup changes it. Rows may be re-sorted by hand. The cleanup does not resolve a tracker, since the
> `CheckinSessions` sheet lives on the Template itself. A fifth trigger, `purgeStalePaxCache`
> (`PaxCache.js`, F3Go30-440b.2), also runs nightly on the Template and purges PaxCache
> Script Properties entries (`go30pax:`/`go30idx:`, plus `go30hist:` — the rolling history window,
> DR-01/ADR-020) four ways: wholesale, for any `TrackerDB` sheet whose tracker month started more
> than ~60 days ago; per-PAX, on sheets too recent for that wholesale wipe, for any PAX who no
> longer has a row in `CheckinSessions` (reusing that sheet's own nightly prune as an activity
> signal, scoped to the bound spreadsheet's own `go30hist:` entries only — another namespace's
> window is untouched by this pass); an orphan sweep, for any `go30pax:`/`go30idx:`/`go30hist:`
> entry whose sheetId/namespace scopeId has no `TrackerDB`/`NamespaceDB` row anywhere at all — a
> single deleted tracker (`cleanupTracker`) or a whole torn-down namespace
> (`teardownEnvironment`); and, for `go30hist:` specifically, that same orphan sweep also catches
> an entirely torn-down namespace's history windows now that the key carries a scope
> discriminator (previously, per the design review, `go30hist:` entries carried no
> sheet/namespace discriminator at all, so a torn-down namespace's windows leaked past every pass
> until this fix). PaxCache's Script Properties store is shared by the one deployed script
> regardless of which `ns` a request targeted, but `TrackerDB` is not (each namespace from
> `copyTemplate`/ADR-014 has its own copied spreadsheet with its own `TrackerDB`), so the orphan
> sweep first unions the bound Template's own id + `TrackerDB` with every registered namespace's
> own id + `TrackerDB` (via `NamespaceDB`) before treating a sheetId/scopeId as truly gone — see
> PaxCache.js's `purgeStalePaxCache_`/`collectKnownTrackerSheetIds_` docstrings. Callable on
> demand for testing via the `runPaxCachePurge` admin action
> (`node tools/callWebapp.js runPaxCachePurge --env <env>`).

### LogFile Verification (UC-5)

After running **Copy and Initialize**, the script appends a JSON log entry to a Drive file.
Use `test/log_channel.py` to download and assert on its contents.

**Setup (first run only):**
1. Run "Copy and Initialize" on the template spreadsheet.
2. Open the Config sheet — note the URL written to the `LogFile` row (Column B).
3. Save this URL; it is reused across all subsequent log reads.

**Asserting on log output:**
```bash
pip install requests
python test/log_channel.py "https://drive.google.com/file/d/FILE_ID/view?usp=sharing"
```

Or in a test script:
```python
from test.log_channel import fetch_log_entries

entries = fetch_log_entries(log_file_url)
latest = entries[-1]
assert latest["trigger"] == "copyAndInit"
assert "trackerUrl" in latest["payload"]
```

**Log entry payload keys (copyAndInit):**

| Key | Value |
|-----|-------|
| `spreadsheetName` | New spreadsheet name (e.g. `2026-04-F3Waxhaw`) |
| `startDateIso` | Start date entered by Q in `YYYY-MM-DD` format; written to the `TrackerDB` sheet's StartDate column |
| `trackerUrl` | Short URL to the Tracker sheet |
| `slackMessage` | Ready-to-paste Slack message text (tracker URL) |
| `siteQName` | Site Q display name from Config |
| `siteQEmail` | Site Q email from Config |
| `templateSpreadsheetId` | File ID of the template spreadsheet; used by test scripts to verify the `TrackerDB` sheet |
| `error` | Present only on failure; contains error message |
| `warning` | Present in a separate entry when URL shortening falls back to raw URL; includes `alias` (attempted TinyURL alias) and `rawUrl` (raw URL returned) |

**Security:** The LogFile URL grants read access to anyone with the link. It contains Site Q
email and spreadsheet URLs. Do not share publicly or commit the URL to version control.

---

## Failure Modes

| Failure | Symptom | Recovery |
|---------|---------|---------|
| Menu does not appear | User is not the spreadsheet owner | Open with the owner account |
| URL shortening fails | Sidebar shows full URL instead of short URL | Check `TINYURL_ACCESS_TOKEN` in Script Properties; use full URL manually |
| Copy and Initialize stops mid-run | Sidebar log shows last completed step | Note the step; complete remaining steps manually using Apps Script editor |
| −1 not appearing for missed days | Nightly trigger not firing, or `TrackerDB` lookup failing for that tracker | Verify the Template's daily dispatcher trigger for `markEmptyCellsAsMinusOne` exists in its Triggers panel; verify the tracker's date range in `TrackerDB` actually covers the missed date |
| Auto-generate fails | Site Q receives failure email with error details and orphaned spreadsheet ID | Delete orphaned spreadsheet from Drive; run "Copy and Initialize" manually; check Config sheet for missing NameSpace or Site Q rows |
| Email test mode blocks delivery | A mail-sending workflow logs a delivery failure and no email is sent | If `Email Test Mode` is enabled, verify the `Site Q` row has a valid email address in column C; otherwise disable `Email Test Mode` |
| A `regional`/`demo` namespace gets no nightly −1 marking, nag emails, auto-generate, or session cleanup | `NamespaceDB`'s per-trigger opt-in columns are set to Enabled but nothing runs, silently | Expected today (ADR-020, DR-02) — ADR-014 D4's fan-out loop was never implemented; every time-based trigger still only runs against the bound Template. Implement the fan-out before relying on those columns |
| A save, bonus add or check-in shows "Couldn't reach the server" but the work landed | Response lost on the Google redirect hop (5c2a); signup save also runs the confirmation email inside the request (5-65s) | Client reads back (check-in `monthGrid`, bonus add `bonusList`, signup save cmd=signup `identify`). Signup save is replayed ONCE with the same `clientRequestId`; the server's `signupSaveReplay:v2:<id>` CacheService entry (10 min, bound to a fingerprint of the save fields so a reused id with a different save never gets it) returns the original result, so no second confirmation email; a replay answered `save_in_progress` (original still running) re-asks every 5s for up to 60s. "We couldn't confirm..." copy appears only when the read-back itself was lost (`confirmOutcome: unknown`); a `kind:error` record with `confirmOutcome: landed` is a recovered loss, not a user-visible error. `lostResponse`/`error` ctx now carries `fetchErrName/Msg`, `visAtSend/visAtFail`, `hiddenMs`, `spannedHidden` (page hidden at any point send-to-failure; exclude frozen-page artifacts), `conn` (at failure), `connAtSend`, `display` |
| A request fails right after the PAX returns to the app (resume from background/lock) | Clients built before 5c2a.20: a page frozen while hidden ran its overdue hedge + deadline timers on resume, so the deadline aborted a hedge attempt launched ~10 ms earlier (`lostResponse` mode `timeout`, elapsedMs ~8-13, `spannedHidden: true`; ~23% of PROD loss records, 5c2a.20) | Fixed client-side (5c2a.20): every transport timer (write abort 25s, read hedge 12s, read deadline 36s) counts page-visible time only (`setVisibleTimeout_`); a timer whose interval included hidden time re-arms for the visible time still owed, so a resumed request keeps its remaining budget and a fresh attempt is never cancelled on resume. An attempt that failed while spanning hidden time is recorded as `kind: hiddenAttempt` (same ctx as `lostResponse`), not `lostResponse`, so the health report's loss metrics exclude it; a read does not charge it to the 3-attempt budget (one exemption per call). Old installed clients keep emitting the artifact as `lostResponse` until they update — filter those on `spannedHidden`. No server change. |

---

## Testing

### GasLogger live test (F3Go30-kq0t)

Confirms the GAS → logging-sink pipe is actually delivering data in a given environment.
`test/test_gas_logger_axiom.py` picks its check the same way `GasLogger.flush()` picks its
sink (script/GasLogger.js): Axiom exclusively when `axiomDataset`/`axiomQueryToken` are set
in `local.settings.json` (the local proxy for the live `AXIOM_TOKEN`/`AXIOM_DATASET` script
properties — same pair `tools/query_axiom.py` gates on), else the Drive LogFile channel
(ADR-007).

It is **passive** — it does not trigger a dedicated GAS execution. It queries for *recent*
`side=='gas'` activity (default: last 15 minutes) on the assumption this runs as part of a
regression pass that already exercised the webapp moments earlier (checkin/signup/dashboard,
each wrapped in `GasLogger.run()`). `pnpm run test:live` (and therefore `test:regression`) runs
it last, after the live Playwright tier, for exactly that reason. There is no dedicated-execution variant: an earlier version of
this test drove `testGasLogger()` through the Apps Script editor via Playwright and polled the
Drive file for it — retired (2026-08-21, kq0t) because browser automation of the editor added
flakiness this pipe check doesn't need, and `buildAxiomRows_`'s own flush/newLog/execId
behavior is already covered by the Node unit test (`test/test_gas_logger.js`).

**Running the test:**
```bash
pnpm run test:gaslogger
# or directly: python test/test_gas_logger_axiom.py --env sit [--since 15m] [--min-count 1]
```

**If it fails:**
- No recent Axiom rows → run `pnpm run test:live` (or one of its live-check specs) first, or
  widen `--since`
- Axiom query errors → check `axiomQueryToken` in `local.settings.json` hasn't expired
- Falls back to Drive polling and `GAS_LOGGER_LOCAL_PATH` isn't mounted → ensure Google Drive
  for Desktop is running and mounted (only relevant when Axiom isn't configured)

### Axiom dataset field budget (F3Go30-u7nk)

Axiom caps a dataset at 256 fields. A batch that introduces a field past the cap is rejected
**whole** — every row in it is lost, and `GasLogger` only sees a non-2xx. Symptom: an execution's
rows never appear in Axiom while a near-identical one does. Since F3Go30-u7nk `GasLogger._postToAxiom`
retries once with a `gasLogger.ingestRejected` row (`count` = rows lost, `error` = status + body), so
the loss is query-able: `python tools/query_axiom.py --name gasLogger.ingestRejected`.

- **Budget is deliberate.** `test/fixtures/axiomFieldRegistry.json` lists every top-level log field;
  `test/test_axiom_field_registry.js` fails when code logs a name not in it. Add a name only after
  `python tools/axiom_admin.py schema` shows headroom.
- **New tag-specific data goes under `ctx`.** `GasLogger.log('tag', { ctx: { a: 1, b: 2 } })` —
  `ctx` is a map field, so its keys are free; query as `['ctx']['a']`. Only fields that are hot,
  cross-tag, or already queried at top level (e.g. `durationMs`) justify a new top-level name.
- **Open-ended objects are map fields.** `parameter`/`parameters` (request query params, arbitrary
  keys), `postData`, `reloaded` and `ctx` are declared Axiom *map fields* so their keys share one field. Declare with
  `python tools/axiom_admin.py apply-registry` (or `map <name>`). Only new data follows the map
  shape; legacy flattened columns (`parameter.cmd`) keep counting until the dataset is trimmed.
  Query with `['parameter']['cmd']`; `tools/activity_log.py` already reads the nested form.
- **`tools/axiom_admin.py`** is the one place for dataset administration (`check`, `schema`,
  `fields`, `mapfields`, `map`, `unmap`, `apply-registry`). It uses `axiomManageToken`, which needs
  `datasets: read` + `update` (map fields); freeing legacy fields (trim/vacuum) is done in the Axiom
  console or with a token that can also do that.

### Dropped check-in detection (F3Go30-2hr6)

The static client records every button press (`clientTelemetry`, `kind=tap`, `action` = the button
id) and, before each check-in POST, a `kind=tap action=checkinWrite` intent carrying the request's
`clientRequestId`, `day` and `value`. Records are written to the device's localStorage queue
before the request or the button handler runs, and upload with the next request, the hide-time
beacon, or the next launch — so they survive the app closing mid-write. `f3Name` is masked
(`C...n`) in these rows; the `clientRequestId` join below does not depend on it.

A check-in intent whose `clientRequestId` has no server `doPost` row never arrived (lost in transit,
superseded in the client's coalescing queue, or the app died first). Allow a day for late uploads:

```bash
/mnt/c/dev/venvs/uv1/bin/python tools/query_axiom.py --sync --env prod
/mnt/c/dev/venvs/uv1/bin/python tools/query_axiom.py --local --env prod --sql "
  select t._time, t.f3Name, json_extract_string(t.data,'\$.day') day, json_extract_string(t.data,'\$.value') value,
         json_extract_string(t.data,'\$.clientRequestId') rid
  from events t
  where t.name='clientTelemetry' and t.kind='tap' and t.action='checkinWrite'
    and not exists (select 1 from events s where s.name='doPost'
        and json_extract_string(s.data,'\$.clientRequestId') = json_extract_string(t.data,'\$.clientRequestId'))
  order by 1 desc"
```

`tools/activity_log.py` shows both record types as `TAP` lines inside the PAX's session. Taps are
capped at 15 in the client queue (errors are never evicted by them) and add no Axiom field names.

Identify timing and calendar waits (F3Go30-0vzq): `kind=identifyTiming` (`ctx.issuedTs`, `receivedTs`,
`paintedFromSnapshot`, `matched`; `receivedTs` null = no response) is one record per identify round
trip, token and manual paths. `kind=calAwaitingLists` records once per launch when the calendar
shows "Loading..." (`ctx.sinceLaunchMs`) and again when the lists arrive (`ctx.waitedMs`). Both are
shed before errors when the client queue is full, and render in `tools/activity_log.py` as
`IDENTIFY` / `CAL WAIT` lines. Query: `--local --sql "select ... from events where name='clientTelemetry' and kind='identifyTiming'"`.

### Periodic health report (F3Go30-lsoj)

`tools/activity_log.py --health` aggregates one environment's Axiom events into a comparison
**by version** (server `version` / browser `clientVersion`, normalised to x.y.z), **by week**
(Sunday start, UTC) and **by hour of day** (Pacific, DST-aware, the whole window folded into 24
rows — for spotting failures tied to time-of-day server load; traffic varies widely by hour, so
read the percentages, and in `md` each rate's change is vs the whole window, not the previous
hour), each count shown absolute and as a percent of its natural denominator, and lists
rule-based findings under *Needs attention*. Read-only; safe on PROD.

Formats (`--format`): `text` (default — plain-text findings then aligned tables, for reading in a
terminal or a saved file), `md` (markdown; tables also show the change vs the previous row in
pp), `json` (everything, plus a `tools/query_axiom.py` drill-down query per finding — the
hand-off for follow-up analysis).

```
/mnt/c/dev/venvs/uv1/bin/python tools/activity_log.py --health --env prod                  # last 4 whole weeks + current
/mnt/c/dev/venvs/uv1/bin/python tools/activity_log.py --health --env prod --weeks 8
/mnt/c/dev/venvs/uv1/bin/python tools/activity_log.py --health --env prod --format json --out /tmp/prod-health.json
/mnt/c/dev/venvs/uv1/bin/python tools/activity_log.py --health --env prod --view version   # just the by-version tables (also: week, hour)
/mnt/c/dev/venvs/uv1/bin/python tools/activity_log.py --version-users 2.6.5 --env prod     # who is on app v2.6.5, how recently
```

- **`--view version|week|hour`** prints only that view's server and app tables (no findings); `json`
  keeps only `meta` and that view.
- **`--version-users X.Y.Z`** (F3Go30-barg) lists every PAX seen on that app version in the window,
  newest last-seen first: requests, telemetry events, first/last seen (PT), days since, and the
  newest version that PAX has since been seen on (`same` = still on it). Requests (`doPost`) carry
  no PAX name, so each is matched to a PAX through any other event in the same server execution;
  masked names (`C...c`) and capitalisation variants merge into one PAX; `(unknown)` = requests
  nothing matched. Same window/`--format`/`--out` options as `--health`; local store only.

- **Flags** (thresholds are constants at the top of `tools/activity_health.py`): `log-loss`
  (`gasLogger.ingestRejected` — every other number undercounts), `rate-regression` (latest
  version/complete week vs the previous, worse direction only, both sides need ≥20 trials),
  `latency-regression` (login p95 ≥1.25×), `volume-drop` (POSTs/day halves), `event-gap` (an event
  present before and after a complete week all but vanishes in it — a stopped code path or lost
  logs), `server-error`, `new-event` / `new-client-error` (only seen in the last 7 days),
  `stale-client` (older client versions still posting in the last 7 days), `repeat-failures`
  (a PAX with ≥10 client failures in the last 7 days), `hour-hotspot` (an hour of day whose
  failure rate is ≥1.5× and ≥1pp above the whole window's, ≥5 occurrences over ≥20 trials, or
  whose login p95 is ≥1.25× the window's — F3Go30-k624).
- **Partial weeks** (the current one, or one clipped by `--since`/`--start`) are shown but never
  compared.
- **App version lifespan** (app by-version table, F3Go30-4k27): *First* = first day the version
  sent a request in the whole local store (`<=` when that is the store's first day, so it may be
  older); *Mostly gone* = the day after its last day at ≥5% of that day's requests (≥5 of its
  own) — `in use` while that is still within a day of the newest data, `–` if it never reached
  it. Thresholds: `GONE_SHARE` / `GONE_MIN` in `tools/activity_health.py`.
- **Client failures are placed by when they happened**, not when they reached the server: each
  `clientTelemetry` row is timed by the browser's own capture time (`ts`) — offline failures are
  relayed later (about half of PROD's arrive over an hour late, some days late), so arrival time
  would smear them into the wrong hour/week. Requests (`doPost`) are server-timed, which is when
  they happened.
- **A 0 is not always healthy**: a metric older versions never emitted (`lostResponse` before
  2.6.6) reads 0 — a `rate-regression` whose previous period was 0 says "possibly newly
  instrumented".
- **Further analysis**: hand the `--format json` output to an LLM session and have it run the
  `drill` queries for the findings worth chasing.
- Unit tests (network-free): `/mnt/c/dev/venvs/uv1/bin/python test/test_activity_health.py` —
  Python, so not part of the glob-discovered node tier in `pnpm run test:local`.

### Local Axiom store (F3Go30-43qv)

Axiom's free plan keeps 30 days. `tools/axiom_store.py` mirrors each environment's events into
local Parquet files so PROD metrics persist, and the reports run against them.

- **Dependency**: DuckDB (Python package `duckdb`, 1.5.6 as of 2026-10-05) in the `uv1` venv — the
  only non-stdlib package the Axiom tools need. Install or upgrade:
  `uv pip install --python /mnt/c/dev/venvs/uv1/bin/python duckdb`. Without it, `activity_log.py`
  (narrative and `--health`) prints a stderr WARNING and falls back to live Axiom — last 30 days
  only, no persisted history, no sync (`activity_health.fetch_live()` is the APL twin of the SQL
  `fetch()`; the two must change together). `query_axiom.py --sync/--local` have no live
  equivalent and exit with the install command; live `--apl` queries never need duckdb. No `pytz`:
  TIMESTAMPTZ values are returned as ISO strings by `axiom_store.rows()`.
- **Location**: `data/axiom/<env>/events/<YYYY-MM>.parquet` (zstd) and
  `data/axiom/prod/timing_daily/<YYYY-MM>.parquet`. Gitignored and **local only — not backed up**;
  deleting it just means the next sync re-pulls Axiom's last 30 days (anything older is gone).
- **Deduped client telemetry (F3Go30-5c2a.16)**: the same client record (`data.id`) can land as
  several raw `clientTelemetry` rows (~20% of PROD rows; re-uploads 6h-7d after the first, past the
  server's old 6h CacheService window). Query `client_events` (clientTelemetry only) or
  `events_dedup` (all events, duplicates removed) instead of `events` for any client-event count:
  one row per `(env, data.id)`, earliest `_time` kept, id-less rows kept. `--health` reads
  `events_dedup` and reclassifies `lostResponse` rows whose `ctx.spannedHidden` is true (a wait that
  spanned the page being hidden) as kind `hiddenAttempt`, shown as its own "Hidden (not a loss)"
  column and excluded from lost/affected rates. The live-APL fallback (`fetch_live`) applies the
  `hiddenAttempt` split but cannot dedupe by id.
  Server side the dedupe window is now 8 days (client queue keeps 7): `ctlSeenLong:<0-31>`
  UserProperties shards of `{idPrefix: isoMinute}`, ~4KB each at today's ~350 ids/day, oldest
  dropped if a shard nears the 9KB value cap.
- **Sync**: `python tools/query_axiom.py --sync --env prod|sit` pulls rows newer than the stored
  watermark (minus a 1h overlap, up to now-10m) in 1-day chunks and prints
  `{fetched, added, pruned, rolled_up}`; re-running adds 0 (row-hash dedup). A first sync backfills
  30 days. `activity_log.py` (narrative and `--health`) syncs the selected env(s) itself — both when
  `--env` is omitted — and `--no-sync` reads the store as it is, with no network. If the stored
  watermark is older than 30 days, sync warns on stderr naming the unrecoverable gap window.
- **Retention** (applied after every sync): SIT rows older than 30 days are deleted; PROD
  `*.timing` rows older than 30 days are replaced by daily rows in `timing_daily`
  (`day, name, kind, version, n, p50, p95, max` over `durationMs`, or `totalMs` for the multi-phase
  timings); all other PROD rows are kept forever.
- **Querying**: `python tools/query_axiom.py --local [--env prod|sit] --sql "select name, count(*) n
  from events group by 1 order by 2 desc" --format tsv`. Views `events` and `timing_daily`, each with
  an `env` column; the columns are `_time`, the typed fields the reports use (`name, kind, target,
  side, version, clientVersion, execId, f3Name, action, outcome, message, errorText, matched,
  durationMs, count`), `data` (JSON of every other field, e.g. `json_extract_string(data,
  '$.ctx.mode')`) and `row_hash`.
- **Health-report drill-down commands** are still live APL, so they reach only Axiom's last 30 days;
  use `--local --sql` for older findings.
- Versus the old live-APL health report: percentiles are interpolated (`quantile_cont`) rather than
  t-digest estimates, distinct users are exact and no longer count an empty `f3Name` as a user, and
  the newest ~10 minutes (ingest lag) are not yet in the store.
- Unit tests (network-free): `/mnt/c/dev/venvs/uv1/bin/python test/test_axiom_store.py`.

### Axiom monitor on `bootstrapAdminSecret_` (F3Go30-4xgj, REVIEW-260910 finding 15)

`bootstrapAdminSecret_` (`script/WebApp.js`) is an unauthenticated race by design — the webapp is
deployed `ANYONE_ANONYMOUS`, so bootstrap must work before any secret exists (§3.2 above). In
steady-state PROD this is closed (the property is set and stays set); the exposure is any window
where it isn't. Two log events now exist to make that window observable:

- `bootstrapAdminSecret_.bootstrapped` — a secret was just set. On PROD, after initial go-live,
  this should never fire again; if it does, something reset the property (a recreated
  deployment, a cleared script property, or a genuine attacker who found the window) and it needs
  attention within minutes, not whenever someone happens to read the logs.
- `bootstrapAdminSecret_.alreadyBootstrapped` (added by F3Go30-4xgj) — someone called
  `bootstrapSecret` on a deployment that already has one. A single occurrence is unremarkable
  (a stale client retry); a *pattern* of them is exactly the probing REVIEW-260910 finding 15
  flagged as invisible before this change.

**This repo cannot create the actual Axiom monitor object.** `tools/query_axiom.py` and
`GasLogger.js`'s ingest path use `axiomQueryToken`/`axiomToken` — dataset-scoped read/ingest
tokens (`local.settings.json`), not an org-scoped API token with monitor-management
(`monitors:write`) permission. Creating alerting infrastructure in a third-party paid service is
also not something to do unattended from a coding session. The monitor itself is therefore an
**operator step**, done once in the Axiom console (or via its API with a suitably-scoped token,
if preferred) against the `axiomDataset` from `local.settings.json`:

```
# Suggested Axiom Monitor definition (APL, Monitors -> New Monitor -> Threshold):
['<axiomDataset>']
| where name == 'bootstrapAdminSecret_.bootstrapped'
```
Threshold: **count > 0** in the shortest evaluation window Axiom's plan allows (e.g. 5 minutes),
notifying whatever channel the team already uses for other Axiom alerts. On PROD this should
almost never fire post-go-live, so any hit is worth looking at immediately. A second monitor on
`bootstrapAdminSecret_.alreadyBootstrapped` (count > N over a longer window, e.g. 1 hour) is
optional — a low, steady trickle is expected noise (stale/misconfigured clients), a spike is the
probing pattern worth paging on.

Until that console step is done, `tools/query_axiom.py --name bootstrapAdminSecret_` is the
manual equivalent:
```bash
python tools/query_axiom.py --name bootstrapAdminSecret_ --since 1h
```

### Axiom monitor on prior-month dashboard backfill (F3Go30-o7nx)

`F3Go30-btcq` (the dashboard re-running the prior-month history backfill on *every* load for a
PAX absent from the prior month, instead of once) went unnoticed for weeks even though
`historyBackfillCount` / `priorMonthOpens` were already logged on every
`checkinWebapp.dashboard` event (`script/dashboardWebapp.js`, added for exactly this
visibility). Nothing watched them. This monitor closes that gap: it watches the *ratio* of warm
loads that still pay for a backfill, not any single event, so a regression like btcq shows up as
a sustained pattern rather than requiring someone to eyeball counters row by row.

**This repo cannot create the actual Axiom monitor object** (same constraint as
`bootstrapAdminSecret_` above — `axiomQueryToken` is dataset-scoped read-only, not
`monitors:write`). The monitor itself is an **operator step**, done once in the Axiom console (or
via its API with a suitably-scoped token) against the `axiomDataset` from
`local.settings.json`:

```
# Suggested Axiom Monitor definition (APL, Monitors -> New Monitor -> Threshold), PROD only:
['<axiomDataset>']
| where name == 'checkinWebapp.dashboard' and target == 'TEMPLATE'
| extend localTime = datetime_add('hour', -7, _time)
| where dayofmonth(localTime) > 2
| summarize loads = count(), backfillLoads = countif(historyBackfillCount > 0 or priorMonthOpens > 0) by bin(_time, 1h)
| extend backfillRatio = backfillLoads * 1.0 / loads
| where loads >= 5 and backfillRatio > 0.5
```
Threshold: **any row** (i.e. count of result rows > 0) in an hourly evaluation window.

**Thresholds and rationale:**
- `loads >= 5` — a floor so a quiet hour (1-2 loads, all backfilling) can't trip the alert; needs
  a real burst of warm traffic behaving badly.
- `backfillRatio > 0.5` — majority of loads in the hour paying the backfill cost. A one-off
  straggler (a PAX who genuinely just joined, or a client retry) doesn't cross this; a systemic
  re-run (btcq's actual bug — the backfill re-running for every PAX with no prior-month row, on
  every request) does.
- `target == 'TEMPLATE'` restricts this to PROD; SIT's traffic is low-volume/synthetic and would
  either never reach `loads >= 5` or trip on test-script noise unrelated to real usage.
- **Rollover suppression (`dayofmonth(localTime) > 2`)**: the first loads after month rollover,
  and the first load after a new PAX joins, legitimately pay the backfill once — that's expected,
  not a regression. PAX operate in Pacific time, so the suppression window must be evaluated
  against Pacific calendar days, not UTC: `_time` is shifted with `datetime_add('hour', -7,
  _time)` (PDT, UTC-7) before `dayofmonth()`. This under-shifts by an hour for the few weeks a
  year PST (UTC-8) is in effect, which only widens the suppressed window by up to an hour at the
  PST/PDT boundary — never narrows it — so it never masks a real regression, only very rarely
  extends the grace period slightly. Re-check the offset if this monitor is still in use across a
  DST transition and the extra hour matters.
- Optional second monitor: hourly `percentile(totalMs, 90) > 8000` on the same `where` clause
  (same `target`/rollover suppression), for the render-time symptom independent of the backfill
  counters, in case a future regression shows up as slowness without tripping the counter fields
  directly.

**Tested** (`tools/query_axiom.py`/ad-hoc APL against `go30-tracker`, 2026-09-21..2026-09-28,
btcq present but not yet deployed): the primary query fired in **37 of 37** PROD hourly bins that
cleared the `loads >= 5` floor over that week — every qualifying bin had `backfillRatio == 1`,
i.e. it would have caught btcq from day one, continuously, not as an occasional blip. The same
query against SIT (`target == 'TEST'`) over the same window never fired — SIT only logged 3
`checkinWebapp.dashboard` events total in the period, never enough volume in any hour to clear
`loads >= 5`; a quiet SIT window is expected and not itself evidence the fix works — re-run this
same query on PROD after btcq deploys (AC3) to confirm it goes to zero hits outside the rollover
window.

Until the console monitor exists, the manual check is the raw rows (`tools/query_axiom.py` has no
`summarize` support, so aggregate by eye or paste the APL above into the Axiom query console):
```bash
/mnt/c/dev/venvs/uv1/bin/python tools/query_axiom.py --name checkinWebapp.dashboard --since 1h
```


### Testing the Web App (cmd=signup, cmd=checkin, and similar)

Use the **SIT environment** (`testScriptId` / `testSpreadsheetId`) for all web app testing.
`getCurrentAndNextMonths_()` resolves "current month" against the SIT TrackerDB, so write-capable
actions (`save`, `feedback`, `checkin`) against the current month hit the SIT spreadsheet, not PROD.
For go-live validation, use Smoke mode (see §Smoke Mode above).

`cmd=checkin` (`node tools/callWebapp.js <action> --cmd checkin`) actions: `identify`
(`{f3Name,email}`, read-only, anti-enumeration — response shape is identical whether or not the
PAX is found except for the presence of data), `checkin` (`{f3Name,email,day,value}` where
`day` is `'today'|'yesterday'` and `value` is `1|0` — writes a single Tracker day cell for the
current month), `dashboard` (`{f3Name,email}`, read-only), and the bonus-point actions `bonusList`
(`{f3Name,email}`, read-only), `bonusAdd`/`bonusEdit` (write a PAX's Bonus Tracker entry).
`checkin`/`bonusAdd`/`bonusEdit` write real Tracker data — never call them against a real PAX's
name/email outside a namespace-provisioned smoke environment (§Smoke Mode above).

**Always confirm the environment before writing:** pass `--env sit|prod` explicitly and, when
addressing a namespace, `ns`/`--ns` — there is no bound-deployment "which environment am I
talking to" check beyond that. `identify` is read-only and safe against either environment.

**curl gotcha:** when POSTing to the deployed `/exec` URL, do not pass an explicit `-X POST` —
Google's web app endpoint responds with a 302 redirect to a GET-only
`script.googleusercontent.com/macros/echo` endpoint, and `-X POST` pins that method through the
redirect, producing a misleading "Page Not Found" (actually a 405). Let `--data`/`-d` imply POST
on the first request and omit `-X` so curl naturally downgrades to GET on the redirect. Always
pass `-L` to follow the redirect at all.

```bash
curl -s -L "https://script.google.com/macros/s/<DEPLOYMENT_ID>/exec?cmd=signup" \
  --data-raw '{"action":"identify","f3Name":"Some Name","email":"some@example.com"}' \
  -H "Content-Type: text/plain"
```

### Verifying a static-page deploy has propagated (F3Go30-g9bi)

`pnpm run deploy:sit`/`deploy:prod` push the built static front end to the sibling `f3go30/
static-pages` repo, which GitHub Pages serves from — but Pages/its CDN has propagation lag, so
the public URL (`https://f3go30.github.io/static-pages/dist/<sit|prod>/`) can still answer with
the *previous* build for a while after a deploy returns. Manually opening/screenshotting that URL
right after a deploy without accounting for this can make a real fix look like it didn't ship.

```bash
node tools/wait-for-static-deploy.js --env sit    # polls the live page's version stamp; exits 0 once it matches the just-deployed build
```

Options: `--version X.Y.Z[.B]` (default: whatever `script/version.js` currently has, i.e. the
build that was just stamped), `--interval <seconds>` (default 5), `--timeout <seconds>` (default
180). Not needed before the checked-in Playwright live-check specs (`tests/playwright/
*-live-check.spec.js`) — those serve `static-pages/src/` from a local throwaway HTTP server
straight against the live GAS backend, bypassing GitHub Pages entirely, so staleness never
applies to them.

### Producing a sign-up or check-in link (post-ADR-019)

Since ADR-019 the link an operator hands out is a **static-origin** URL, not a
`script.google.com` one. Nothing is hand-assembled — three builders in `script/Utilities.js`
produce every link the system emits. None of them carry the GAS deployment URL in the link
itself (F3Go30-9jsa) — the static build already bakes each env's own `/exec` URL in as its
default backend (F3Go30-6bl6), so the page already knows which API to call without it. An
explicit `?webapp=` still works as a client-side override for older bookmarked links that
carry it, or for the unbuilt page in local/Playwright testing.

| Builder | Produces | Used by |
|---------|----------|---------|
| `buildStaticSignupUrl_(webAppBaseUrl, opts)` | static page opened on the sign-up step (`&cmd=signup`, plus optional `targetMonth`/`autoStart`) | `ensureSignupShortUrl_` (CreateNewTracker.js), `signupEmail.js`, the dashboard's "Sign up for next month" nudge |
| `buildStaticCheckinUrl_(webAppBaseUrl, opts)` | static page on its default check-in step; `opts.id` bakes in a PAX's check-in session guid | `signupEmail.js`, `nag.js`, the home route |
| `buildStaticRedirectUrl_(builder, webAppBaseUrl, parameter)` | the above, with an arriving GAS request's own query params forwarded and `from=gas` appended | the `doGet` redirect for all three routes |

Both URL builders return `''` when the static host isn't configured or no webapp URL is
available; every caller falls back to the old `?cmd=signup` / `?cmd=checkin` GAS URL in that
case.

**The advertised sign-up link is a short URL, and it is re-pointed, not re-minted.** Each
namespace has one stable TinyURL alias recorded in the Config sheet's `Signup Short URL` row.
`ensureSignupShortUrl_` (CreateNewTracker.js) runs on tracker creation and, since
F3Go30-833s.11, resolves the alias's current target and **re-points the existing alias** at the
static signup URL rather than minting a new one — this short URL is what gets pasted into Slack,
making it the single most widely distributed link in the system, and minting a fresh alias would
migrate nobody who saved the old one. If the alias exists but resolves somewhere unexpected, the
mismatch is logged (`ensureSignupShortUrl_.mismatch`) rather than silently overwritten.

**Old links keep working.** A `?cmd=signup` / `?cmd=checkin` / bare-home URL distributed before
the migration — bookmark, home-screen icon, Slack post, or a short URL that was never
re-pointed — lands on the GAS origin and is answered with a query-preserving redirect to the
equivalent static URL, carrying `id`/`ns`/`contextDate`/`targetMonth`/`autoStart` across intact.
The destination shows a one-time "this link moved, update your bookmark" banner (triggered by
the `from=gas` marker the redirect appends).

### GAS-rendered pages removed (DR-04, 2026-08-04)

`F3Go30-90l5` decided the GAS-rendered signup/check-in UI was scheduled for removal, on a soak
trigger (`F3Go30-wjpu`: one full tracker month of static-only use after the redirect defaults
landed in PROD). On explicit human instruction the same day this finding was reviewed, that soak
period was skipped and the removal executed immediately — see `design-review-2026-08-04.md`'s
DR-04 for the full record. `script/SignupApp.html`, `script/CheckinApp.html`, and
`script/IdentityCore.html` are deleted; `?static=0` (the developer/legacy opt-out that used to
render them, ADR-019 — since superseded by ADR-021) is gone too, since there is nothing left to
opt into. A plain GET at the GAS origin — `?cmd=signup`, `?cmd=checkin`, or the bare home route
(no `cmd`) — now **always** redirects to the equivalent static-page URL
(`buildStaticRedirectUrl_`/`renderStaticRedirect_`, one shared implementation behind all three
routes, script/Utilities.js + script/WebApp.js). The `?cmd=admin`/`?cmd=signup`/`?cmd=checkin`
JSON `doPost` API — the static front end's own backend — is unaffected; only the GAS **doGet**
HTML rendering was removed.

If a static URL genuinely can't be built (STATIC_PAGES_BASE_URL_ unconfigured — practically
Node-test-only; every real deployment has one), the route renders `renderStaticUnavailable_`
(`WebApp.js`) — a minimal "unavailable" page — rather than reintroducing the removed template.

### Testing month-boundary fallback (contextDate override, F3Go30-31w5.1)

Every webapp entry point resolves "today" via `resolveContextDate_()` (go30tools.js), which lets
a developer pin that resolution to an explicit date instead of waiting for a real month rollover
to test fallback logic (e.g. "yesterday" correctly falling back to the *previous* month's
tracker on day 1 of a new month). Precedence: PROD always uses the real clock, full stop; then a
per-request `contextDate` field wins; then a namespace's stored Config sheet "Context Date" row;
then the real clock.

- **Scripted/API calls:** pass `contextDate` (`YYYY-MM-DD`) in the JSON body, e.g.
  `node tools/callWebapp.js identify --cmd checkin --env sit --body '{"f3Name":"...","email":"...","contextDate":"2026-08-01"}'`.
- **Set a session default for a namespace:** `setContextDate` admin action —
  `node tools/callWebapp.js setContextDate --env sit --body '{"ns":"<ns>","contextDate":"2026-08-01"}'`
  (empty `contextDate` clears it). Refuses on PROD.
- **Driving the browser UI manually:** append `?contextDate=YYYY-MM-DD` to the `cmd=checkin`/
  `cmd=signup` URL — it's read server-side on page load and auto-echoed on every subsequent
  request for that page session (same mechanism as the `ns` namespace parameter). The Template
  spreadsheet's **F3 Go30 → Set Test Context Date...** menu item (owner-only) does this for you:
  it prompts for a date, sets the namespace's Config default, and hands back ready-to-open
  check-in/signup URLs with the param already filled in.

---

## References

- [Sheet reference](docs/sheet-reference.md) — detailed per-sheet descriptions, column layouts, formulas, and operator notes

