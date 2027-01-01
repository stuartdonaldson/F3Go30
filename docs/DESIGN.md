# DESIGN — F3Go30

## Solution Strategy

Spreadsheet creation follows a **copy-from-template** pattern: a working spreadsheet is duplicated rather than built from scratch each month. New tracker names are
auto-generated as `YYYY-MM-NameSpace` (e.g. `2026-04-F3Waxhaw`) using the start date and the
`NameSpace` value from the Config sheet; operators are not prompted for a name. This avoids the
complexity of programmatically creating Google Forms with correct ownership — a restriction
Google Apps Script does not fully support across accounts. The owner-only menu gate enforces that
only the authorized Q can trigger destructive or structural operations. A sidebar notification
panel (rather than `alert()` dialogs) allows the script to stream progress updates during
long-running copy operations without blocking execution.

Programmatic form generation was explored but deferred — the Google Forms API does not support
ownership transfer, making full automation impossible for cross-account regional bootstrapping.
See ADR-004. (Moot since ADR-024: the HC Google Form is retired and new trackers are created
without a Form.)

**Script execution is centralized** (ADR-010): only the spreadsheet-creation step above produces
a new physical spreadsheet. All triggers, dispatch, and logic run exclusively in the Template's
bound script. A monthly tracker copy is registered for execution by adding a row to `TrackerDB`
(spreadsheet ID, form ID, active date range) — it does not get its own triggers. Centrally-run
functions resolve "which spreadsheet do I operate on" by looking up a **context date** against
`TrackerDB`, then call `SpreadsheetApp.openById()` on the resolved target. This also means Script
Properties (Axiom token, GasLogger config, URL-shortener keys) are configured once, on the
Template, and are visible to every dispatched operation — they previously had to be re-entered
per copy because `SpreadsheetApp.copy()` never duplicates Script Properties.

**Edit triggers (F3Go30-n2yi)** are the one per-tracker trigger. `syncTrackerTriggers_`
(`TrackerTriggerLifecycle.js`) is their only creator and only sweep: it makes them match a desired
set rather than reacting to listed rows, so a skipped teardown or aborted copy heals on the next run.

- Desired: previous, current and next month, not "(Expired)"/"(Smoke)", not trashed, from the bound
  `TrackerDB` then from non-`smoke` namespaces.
- Limit: 12, bound trackers first, leaving room under Apps Script's 20-per-user-per-script cap for
  the six fixed triggers. A tracker over the limit can show stale cached values: PaxCache rows do
  not expire, so a value stays until that PAX's next check-in or the `invalidateAllCache` admin
  action.
- Runs on tracker creation, namespace copy and teardown, nightly, every deploy, and on demand
  (`syncTrackerTriggers`, always the bound spreadsheet).
- An empty bound `TrackerDB` read changes no per-tracker trigger.

**Namespace-scoped environments (ADR-014)** let a request redirect its spreadsheet resolution to
a registered `NamespaceDB` template copy instead of the bound Template — this is what
`tools/smokeTestNamespace.js` provisions today. Request-driven paths (signup, check-in, admin)
follow the namespace; the four time-based triggers above do **not** — each still runs once
against the bound Template only. ADR-014 D4 decided a per-namespace opt-in fan-out for those
triggers, but ADR-020 records that it was never built: the `NamespaceDB` opt-in columns
(`NagEnabled`/`MinusOneEnabled`/`AutoGenerateEnabled`/`CleanupSessionsEnabled`) exist and can be
set, but have no effect until that fan-out loop lands. Safe today because every registered
namespace is a short-lived smoke environment; becomes a real gap the day a `regional`/`demo`
tenant (ADR-014 D7) is registered expecting its own nightly maintenance.

---

## Runtime Architecture

```mermaid
%%{init: {'theme': 'architecture-beta'}}%%
graph TD
    A[Q opens spreadsheet] --> B[onOpen — owner check]
    B --> C{Owner?}
    C -- Yes --> D[F3 Go30 menu shown]
    C -- No --> E[No menu]
    D --> F[Copy and Initialize]
    F --> G[Copies spreadsheet — any Form the copy brings is unlinked + trashed]
    G --> H[initSheets — resets all sheets]
    H --> I[URL shortening]
    I --> TDB[Register row in TrackerDB]
    TDB --> J[Sidebar: links to new tracker]
    %% Q background tasks (manual, in-browser)
    J --> BG1[Verify Tracker sheet]
    J --> BG3[Update Go30 Links and Slack]
    %% Centralized dispatch — installed once on the Template
    L[Daily 1 AM trigger — Template only] --> LDB[Resolve context date against TrackerDB]
    LDB --> P[markEmptyCellsAsMinusOne — writes −1 for missed days, per resolved tracker]
    N[PAX signs up on the Go30 sign-up page] --> M[Sign-up webapp — cmd=signup]
    M --> MDB[Resolve namespace / current tracker via TrackerDB]
    MDB --> O[handleSignupSave_ — writes Responses, adds or updates PAX row in Tracker]
    D --> MT[Initialize Monthly Trigger]
    MT --> MTrig[Monthly trigger — 20th of month, Template only]
    MTrig --> AGS[autoGenerateNextMonthTracker]
    AGS --> EmailQ[Emails Site Q with links + Slack message]
classDef lightblue fill:#ADD8E6,stroke:#333,stroke-width:1px,color:#000
class A,B,C,D,E,F,G,H,I,TDB,J,L,LDB,M,MDB,N,O,P,MT,MTrig,AGS,EmailQ lightblue
classDef lightgreen fill:#90EE90,stroke:#333,stroke-width:1px,color:#000
class BG1,BG3 lightgreen
```

---

## Building Block View

### Level 1 — System Overview

| Module | Files | Responsibility |
|--------|-------|---------------|
| Entry Points | `onOpen.js` | Custom menu |
| Tracker Lifecycle | `CreateNewTracker.js`, `CopyTemplate.js`, `trackerSheet.js`, `hcFormRetirement.js`, `markMinusOne.js`, `nag.js` | Copy-and-init workflow, template-copy mechanics, canonical Tracker sort (`trackerSheet.js`), retired-HC-Form cleanup and `closeHcForms` (`hcFormRetirement.js`, ADR-024), nightly miss marking, daily reminder email workflow — all triggers installed once on the Template and dispatching by `TrackerDB` lookup (ADR-010) |
| Dispatch / TrackerDB | `go30tools.js` | `TrackerDB`/`PaxDB` schema, cross-tracker aggregation, and (per ADR-010) the context-date → target-spreadsheet resolution used by every centrally-dispatched function |
| Static Front End (PRIMARY) | `static-pages/src/index.html` | The PAX-facing front end since ADR-019: one GitHub Pages document carrying every PAX flow — sign-up, daily check-in, dashboard, bonus entries, and the month calendar — as in-page steps, over the same `cmd=signup`/`cmd=checkin` JSON API the GAS pages post to. Check-in's Your Team panel reuses the dashboard's roster and day data; SMS recipients come from a separate current-team session lookup and are not persisted in the browser. Reached directly by its own URL (`buildStaticSignupUrl_`/`buildStaticCheckinUrl_`, `Utilities.js`); the build stamps each env's own GAS deployment URL in as the page's default backend (F3Go30-6bl6), so generated links no longer need to carry it as `?webapp=` (F3Go30-9jsa) — that param still works as a client-side override for older bookmarked links or the unbuilt page in local testing. Check-in celebrations are the one part outside that document: `static-pages/src/celebrations.js`/`.css`, called by two guarded lines around the check-in write (`docs/celebrations.md`, ADR-025) |
| Web Apps (JSON API + redirect) | `WebApp.js`, `signupWebapp.js`, `dashboardWebapp.js`, `HomeApp.html`, `bonusWebapp.js`, `ClientTelemetryLog.js` | `doGet`/`doPost` dispatcher by `cmd` query param (`signup`, `checkin`, `admin`). **`doPost` is the JSON API** — `signupWebapp.js` = HC sign-up; `dashboardWebapp.js` = daily check-in + PAX dashboard, reading/writing the current month's Tracker sheet directly (no separate data store); `bonusWebapp.js` = bonus-list/add/edit actions under the same `checkin` cmd — this is the one surface the static front end and any legacy client both call. **`doGet` is redirect-only** since ADR-019, and unconditionally so since DR-04 (2026-08-04, `design-review-2026-08-04.md`; ADR-021 supersedes ADR-019's `?static=0` claim): `?cmd=signup`, `?cmd=checkin`, and the bare home route answer with a query-preserving redirect to the equivalent static URL. `SignupApp.html`/`CheckinApp.html`/`IdentityCore.html` — the `HtmlService` pages DR-04 removed — no longer exist; there is no opt-out and nothing left to render them. `HomeApp.html` is unaffected (out of DR-04's scope) and still renders when no static URL can be built (practically Node-test-only). `ClientTelemetryLog.js` (F3Go30-xyri/n40u) = the `clientTelemetry` action under the same `checkin` cmd — receives the static page's captured client errors and reconnect-poll outcomes (see the static page's own transport-block comments), dedupes by client-minted record id via a PropertiesService store, and logs each new one to Axiom via `GasLogger` |
| Identity / Check-in | `CheckinSessions.js`, `IdentityToken.js` | Bookmarkable check-in link — `CheckinSessions.js` mints/resolves a server-stored GUID session so a returning PAX can reload the check-in/dashboard page without re-entering F3 Name + Email each visit; `IdentityToken.js`'s signed-token verify path is kept only to honor links minted before the rollout (see the decision below) |
| Bonus Rules | `BonusTypes.js` | Centralized bonus-type registry (rule definitions: points, link requirement, cap) consumed by `dashboardWebapp.js`/`bonusWebapp.js` chip rendering and validation |
| Email | `onboardingEmail.js`, `responseSettingsEmail.js`, `signupEmail.js` + matching `*Template.html` files | Site-Q onboarding email, response-settings confirmation email, and sign-up confirmation email |
| UI / Notifications | `NotificationSBCode.js`, `NotificationSidebar.html` | Sidebar panel: log streaming, prompts, HTML link generation |
| Utilities | `logActivity.js`, `urlShortener.js`, `Utilities.js`, `libSheets.js`, `response_utils.js`, `PaxCache.js`, `ScriptProperties.js`, `GasLogger.js`, `logFile.js`, `version.js` | Activity logging, URL shortening (TinyURL/Bitly), cell utilities, Config sheet reads, sheet-access helpers, response-parsing helpers, PAX lookup caching, the per-execution script-properties snapshot + the invalidating write facade every properties write goes through (`ScriptProperties.js`), Axiom log sink, log-file download support, version/About constants |

---

## Runtime View

Known code-level risks:

| Scenario | Risk | Status |
|----------|------|--------|
| URL shortener returns non-200 | Error caught but fallback URL not surfaced with actionable message | Known gap |
| `autoGenerateNextMonthTracker` installed on wrong spreadsheet | If installed on a monthly tracker instead of the template, copies from that tracker not the template | Install monthly trigger only on the template spreadsheet |
| Ambiguous or missing `TrackerDB` row match for a context date | A `TrackerDB` row with a duplicate StartDate, or no row at all covering a given date, leaves dispatch with no defined target | `resolveTrackerDbRowForContextDate_` (go30tools.js) throws rather than silently picking a row or no-op'ing (F3Go30-vr80) — an operator error (bad/missing `TrackerDB` row) still surfaces as a logged failure, not a misdirected write |
| A smoke or expired tracker spreadsheet left in the active spreadsheet's Drive folder | `scanTrackers()`'s folder walk scanned anything tracker-shaped with no filtering, so a stray smoke/expired file would land in `TrackerDB`/`PaxDB` as if real | `_qualifySourceFiles_` excludes by name (`(Smoke)`/`(Expired)`); headless runs log a warning and exclude, never silently include (F3Go30-xj1q.2) |
| Client telemetry (F3Go30-xyri) can't distinguish a request timeout/abort from an immediate network-level reject, or capture retry count / pre-failure HTTP status | Every transport failure funnels through the static page's single `makeTransportError_` path with one shared message — root-causing a client error from Axiom alone is coarser than the issue's original addendum wanted | Known gap, documented on the closed bd issue; candidate fast-follow if the data proves too coarse in practice |
| `tools/build-static-pages.js`'s CSP script-src hashing (`collectScriptHashes_`) must replace any embedded NUL (U+0000) with U+FFFD before hashing | The HTML5 spec's input-stream preprocessing does that same replacement before a browser's parser ever sees the bytes; hashing the raw byte (as `announceFingerprint_`'s field delimiter needs, since it genuinely is one) produces a hash that can never match what the browser computes — silently and permanently blocking that script under the CSP | Fixed and regression-tested (F3Go30-ah3v); `bd memories ah3v-csp-nul-hash` has the full writeup — the same class of bug can recur if a future inline script gains a new byte the HTML5 spec rewrites |

---

## Crosscutting Concepts

### Notification and Logging

Two logging channels serve different execution contexts:

- **Sidebar (`NoticeLog`, `NoticeLogInit`, `NoticePrompt`)** — active only after `NoticeLogInit()`
  opens the sidebar. Used inside `copyAndInit()` and `reinitializeSheets()`. Messages enqueue to
  `TO_CLIENT` PropertiesService; silently discarded if no sidebar is open.
- **Apps Script Logger (`Logger.log`)** — always available. Required for all trigger-fired and
  background functions (`markEmptyCellsAsMinusOne`, `autoGenerateNextMonthTracker`).
  Since these now run only in the Template (ADR-010), Logger output and `GasLogger`/Axiom sinks
  are visible in one place for every tracker's activity, not scattered across per-copy projects.

`NoticeLog()` mirrors to `Logger.log()` (HTML-stripped) regardless of sidebar state. Functions
that cannot guarantee a sidebar context must call `Logger.log()` directly.

### Caching

Freshness for every cache touching PAX/token data is driven by exactly **two**
mechanisms (ADR-016): **write-through** (every write this system performs —
webapp-driven and server-side/script-driven alike — patches or invalidates the
affected cache at the point of write) and **installable `onEdit`**
(`TrackerEditTrigger.js`, catches the one thing write-through cannot see: a
human editing `Tracker`, `Responses`, or `Bonus Tracker` directly in the
Sheets UI). The Drive-modtime poll (formerly `ensurePaxCacheFresh_`) and its
`go30asof:` freshness marker are retired from the codebase entirely
(F3Go30-o39s epic, C6/C7) now that write-through and onEdit cover every
writer between them. See ADR-016 for the full rationale and the accepted
residual risk (a manual edit made in the window before `onEdit` fires).

A write-through entry is derived from the sheet **after** the write, never from
the pre-write row the request read on the way in
(`refreshPaxCacheRowFromSheet_`, `PaxCache.js` — lock-guarded over the re-read
and the cache write, dropping the entry if the lock can't be taken). A
snapshot-derived entry is wrong two ways, both observed live: concurrent
writers to the same PAX row silently clobber each other's columns
(F3Go30-xg8f), and the sheet's formula-computed columns — Score, Raw Score,
bonus totals — keep their pre-write values (F3Go30-s1a5). The rule spans both
writers into a PAX's Tracker row: the check-in submit, which writes a day cell,
and the bonus add/edit, which writes only the `Bonus Tracker` sheet but moves
the Tracker's bonus/score formulas with it (`refreshTrackerRowAfterBonusWrite_`,
`dashboardWebapp.js`). A cross-month bonus edit refreshes both months' rows —
the entry leaves one tracker and arrives in the other.

Ten caches make up the PAX/token-data caching surface today (nine of these
were originally catalogued as ten in `docs/staging/caching-consolidation-
review.md`, then nine once that review's `asOf` marker row was removed; #10
below is the rolling history window, never catalogued in either count):

| # | Cache | Backing store | Granularity | Populated by | Invalidated by |
|---|-------|---------------|-------------|--------------|----------------|
| 1 | PaxCache per-PAX row (`kind=tracker`) | PropertiesService `go30pax:` | one PAX row | identity/full reads, check-in + bonus write-through | post-write row re-read (`refreshPaxCacheRowFromSheet_`); onEdit wipe; nightly purge |
| 2 | PaxCache per-PAX row (`kind=responses`) | PropertiesService `go30pax:` | one PAX row | identity/full reads | signup delete; onEdit wipe; nightly purge |
| 3 | PaxCache roster index | PropertiesService `go30idx:` | one map/sheet | roster rebuild, bulk write | signup patch; onEdit wipe |
| 4 | Tracker layout (row2/row3) | CacheService `go30dash:trackerLayout:` | one/sheet | `getTrackerLayout_` | TTL only (21600s); onEdit wipe |
| 5 | Responses layout (header+cols) | CacheService `go30dash:responsesLayout:` | one/sheet | `getResponsesLayout_` | TTL only; onEdit wipe |
| 6 | Tracker full-roster values | CacheService `go30dash:trackerValues:` | whole sheet | assembled from #1+#3 | `invalidateFullRosterCache_`; onEdit wipe |
| 7 | Responses full-roster values | CacheService `go30dash:responsesValues:` | whole sheet | full read | `invalidateFullRosterCache_`; onEdit wipe |
| 8 | Bonus entries (pill shape) | CacheService `go30dash:bonusEntries:` | whole sheet | `getAllBonusEntriesCached_` | `invalidateBonusEntriesCache_`; onEdit wipe |
| 9 | Bonus rows (client shape) | CacheService `go30dash:bonusRows:` | whole sheet | `getAllBonusRowsCached_` | `invalidateBonusEntriesCache_`; onEdit wipe |
| 10 | PAX rolling history window (streak/rollingAverage source, F3Go30-5uk2) | PropertiesService `go30hist:` | one `{namespace, PAX}` window | check-in/-1 write-through (`advancePaxHistoryDay_`), dashboard rebuild-on-miss/mismatch | `paxHistoryWindowMatchesTracker_` reconcile-on-read; nightly purge (per-scope inactivity pass + cross-namespace orphan sweep) |

Caches #8 and #9 are stamped with a per-sheet generation (CacheService `go30dash:bonusGen:`).
Reads take no lock, so one begun before a save can cache old data after it: a reader takes the
generation before reading the sheet, a write moves it on after flushing, invalidation removes it,
and a copy stamped with any other generation is ignored. The add-time duplicate and claim checks
read the sheet, not the cache (F3Go30-5c2a.21).

Four invalidation vocabularies touch these nine caches
(`invalidateFullRosterCache_`, `invalidateBonusEntriesCache_`,
`wipePaxCacheForSheet_`, `wipePaxCacheAndRelatedCachesForSheet_`) plus TTL,
plus onEdit, plus the nightly purge — down from the wider fragmentation
(poll, `asOf` marker) ADR-016's two-mechanism model converged on. The
F3Go30-o39s epic tracks the sequencing that got here: onEdit extended to
cover all three sheets, write-through added to the nightly sweep and
sign-up, onEdit provisioned on every tracker including namespace
copies, and the poll + `asOf` marker deleted once nothing depended on them.

## Decisions (short)

- **PAX motivation data source (F3Go30-r1b) — DECIDED:** Use the `FunFacts` sheet as the motivation source. Reminder emails will include a randomly-selected entry from the `FunFacts` sheet when personalization is desired. This removes the need for an additional per-person profile submission for basic motivational text; code must implement a random-row selector and include the chosen text in the email payload.

- **Notification scope (F3Go30-a45) — DECIDED:** Notification scope is *team* by default. Reminder emails will be addressed to the team (whole tracker or sub-team when a Team column is present), but the system MUST filter recipients to include only members who have explicitly opted in via the `NAG email?` response column on the HC form (opt-in consent). The reminder trigger implementation must consult the Responses/Preferences data to honor consent before sending any emails.

- **Current implementation status:** `nag.js` sends a team-scoped nag email to opted-in recipients and pulls motivational text from the `FunFacts` sheet, per the decision above.

- **Dashboard/check-in identity (F3Go30-ln1x) — DECIDED:** The check-in web app identifies a PAX
  by F3 Name + Email — the same pair the sign-up web app already uses — rather than adding a
  password. No password concept exists anywhere else in the data model; reusing the pair keeps a
  single trust boundary and lets `resolveCheckinIdentity_` reuse `signupWebapp.js`'s
  anti-enumeration `findSignupMatch_` check unchanged. Trade-off: no stronger authentication than
  "knows the PAX's name and email" — acceptable for this internal, low-sensitivity data.

- **Bookmarkable check-in link via GUID session, baked into the form's own `action` URL
  (`CheckinSessions.js`, `CheckinApp.html`, `SignupApp.html`) — DECIDED, supersedes the original
  token+redirect design:** The original approach (a signed `IdentityToken.js` token minted only
  *after* a typed identify resolved, then handed to the PAX via a script-triggered
  `window.top.location.href` redirect) intermittently failed to redirect at all — the redirect
  fires after an async API round trip, and a sandboxed iframe's "sticky user activation" for a
  script-triggered top-level navigation is a race against time, not a guarantee, so the gap
  between click and redirect could exceed it (confirmed via live incident correlation, F3Go30
  hardening work 2026-07). The fix flips the order: a random opaque session GUID is minted
  *before* identity is known and baked directly into the identify `<form target="_top">`'s own
  `action` URL at render time, so the address bar is already correct the instant the page loads —
  the form POST *is* the top-level navigation, with no separate redirect step afterward that
  could fail to fire. `CheckinSessions.js` is the server-side session store this trades in for
  (GUID → F3 Name/Email/Created At/Last Used At, PaxCache-style roster-index + per-row cache,
  nightly-pruned by `cleanupStaleCheckinSessions_`); `IdentityToken.js`'s verify path is kept
  only to honor links minted before this rollout (see `resolveCheckinToken_dw_` in
  `dashboardWebapp.js`) and can be retired once Axiom shows no more legacy-token hits. Sign-up's
  current-month save still hands off into a tokened check-in URL the same way. Once on the
  session URL, a one-time nudge (`#bookmarkHereNote`, gated by an exact Created-At-vs-Last-Used-
  At comparison rather than a time-window heuristic) tells the PAX to bookmark this page; it does
  not reappear on later visits to the same bookmarked link. The identity/HTTP client plumbing
  both apps share (`attemptTopRedirect_`, `saveIdentityToStorage_`/`loadIdentityFromStorage_`,
  `callApi`, `hideApiError_`, `setButtonLoading_`) was consolidated (F3Go30-xj1q.1) into one
  `IdentityCore.html` `<script>`-only partial, pulled into both `SignupApp.html` and
  `CheckinApp.html` via a new `include_(filename)` helper (`WebApp.js`,
  `HtmlService.createHtmlOutputFromFile(filename).getContent()`) — each page sets
  `var CMD_ = 'signup'|'checkin'` before the include so the shared `callApi()` posts to the
  right `?cmd=` endpoint. `showApiError_` was deliberately left page-specific (not extracted):
  a line-by-line diff of the two originals found it isn't actually identical — `CheckinApp`'s
  error banner includes a Site-Q mailto contact link that `SignupApp`'s doesn't — and collapsing
  it would have been a user-visible behavior change on one page or the other.

- **Check-in PaxDB fallback into sign-up (F3Go30-xj1q.1) — DECIDED:** A PAX known to the
  historical `PaxDB` roster (signed up in a prior month) but absent from the CURRENT month's
  Tracker no longer hits a dead end on check-in. `handleCheckinIdentify_`
  (`dashboardWebapp.js`), on a `resolveCheckinIdentity_` miss, now also calls
  `findPaxDbMatch_` (`signupWebapp.js`, reused unchanged) requiring an EXACT match on both F3
  Name and Email — the same anti-enumeration boundary the sign-up app's own `identify` already
  exposes, so this doesn't open a new probing surface. A hit returns
  `{ matched:false, knownPaxNotRegistered:true, f3Name, email }` — deliberately omitting
  team/goals, since sign-up re-fetches its own prefill via the shared localStorage handoff. This
  fallback is wired into the **miss branch only** (`resolveCheckinIdentity_` returning
  unmatched), never the **tokenInvalid branch** (a saved link that fails to verify — tampered,
  stale, or the PAX's roster entry changed): that branch's `f3Name`/`email` are decoded from an
  unverified client-supplied token payload, and a PaxDB lookup there would let a broken/guessed
  token probe PaxDB for names+emails without ever needing a valid signup. `CheckinApp.html`
  auto-redirects a `knownPaxNotRegistered` response into sign-up via the existing
  `attemptTopRedirect_`/localStorage handoff, landing on
  `?cmd=signup&targetMonth=current&autoStart=1` (mirroring the dashboard's existing "Sign up for
  next month" nudge, `openSignup_('current')`) — with a manual "Sign up" button as the
  redirect-blocked fallback. Sign-up itself needed zero changes: its existing
  `autoStart`+localStorage prefill path (`SignupApp.html`) already covers this hand-off.

- **Advanced whole-month check-in calendar (F3Go30-th22) — DECIDED:** The check-in page's
  `#advancedToggleBtn` reveals a full-month calendar (`#advancedGrid`, `CheckinApp.html`) as an
  alternative to the TODAY/YESTERDAY blocks — mutually exclusive views, never both shown at once.
  Four settable states now exist per day, not three: Hit (1), Miss (0), No-Check-in (blank), and
  Failed (−1) — `-1` was previously Q-only (`markMinusOne`'s automatic grace-period mark) and is
  now also a legitimate PAX-set honor-system value (e.g. reverting a system-applied −1 after a
  technical issue, or pre-marking a day they already know they'll miss). Only "Failed" is
  date-gated: a day can only be marked Failed once it's strictly in the past
  (`isStrictlyPastCalendarDate_`, `dashboardWebapp.js`) — nobody can honestly know today whether
  they failed tomorrow's workout. Hit/Miss/No-Check-in remain settable for any day, past or
  future, with no date restriction (the whole point of letting a PAX pre-mark a planned absence).
  **Write contract:** `handleCheckinSubmit_`'s `payload.day` now also accepts an explicit
  `"YYYY-MM-DD"` string alongside the existing `'today'`/`'yesterday'` literals (validated by the
  new pure `validateCheckinSubmitDayValue_`, unit-tested independently of any spreadsheet
  fixture); `payload.value` now also accepts `-1`, gated server-side (defense-in-depth, mirroring
  the client's `#selFailBtn` disable rule) by `isStrictlyPastCalendarDate_` — a replayed/
  manipulated request can't pre-mark a future or today's-own day Failed even though the client UI
  never offers that combination. No new error codes: the existing five (`invalid_day`,
  `invalid_value`, `not_found`, `day_column_not_found`, `cell_is_formula`) cover the widened
  contract unchanged. **Month source:** `handleCheckinIdentify_` now also returns `monthGrid`
  (`buildMonthGridEntries_`) — one `{dateIso, status}` entry per day column of the PAX's current
  identify month, built from data already in scope (no extra spreadsheet read) — which the client
  renders as the calendar and uses to seed the single unified selection panel (`#checkinSelectedDate`
  + 4 buttons) without any further round trip. Calendar cells reuse the existing `SEGMENT_COLORS_`
  palette verbatim (the same one already driving the month-progress ring/day-mini-bar) so the new
  view reads as the same status language, not an invented one. Full design record: bd issue
  F3Go30-th22.1.

- **Dashboard team grouping (F3Go30-ln1x) — DECIDED:** "My Team" and the PAX board group by
  whatever string currently lives in the Tracker's column B (Goal/Team), not a separately
  maintained team roster — there is no fixed team list in the data model. A group is exactly the
  set of PAX sharing that value at read time; renaming a PAX's team moves them to a new group on
  the next dashboard load with no migration step.

- **scanTrackers source qualification (F3Go30-xj1q.2) — DECIDED:** `scanTrackers()`
  (`go30tools.js`) walks the active spreadsheet's sibling Drive folder (same boundary for the
  Template, SIT, or any CopyTemplate-copied environment) and now runs every file found through
  `_qualifySourceFiles_` before scanning: a name containing `(Smoke)`/`(Expired)` is excluded by
  default — mirroring the filter `CopyTemplate.js`'s `selectRecentRealTrackerRows_` already
  applies to `TrackerDB` rows, but applied to the raw folder walk instead. Headless callers
  (the `runScanTrackers` admin action, any future time trigger) get silent exclusion plus one
  `GasLogger.log('scanTrackers.smokeArtifactsExcluded', ...)` warning enumerating what was
  skipped — never a prompt. `scanTrackers(opts)` also accepts `opts.interactive === true` for a
  future UI-context caller (e.g. an `onOpen` menu item): when smoke/expired artifacts are found
  it prompts per-artifact via `ui.alert(YES_NO_CANCEL)` — YES = include, NO = exclude (default),
  CANCEL = remove (calls `cleanupTrackerArtifact_`, the same removal logic
  `WebApp.js`'s `cleanupTracker` admin action uses, extracted into `go30tools.js` so the two
  entry points can't drift). No `onOpen` menu item calls `scanTrackers(...)` yet — that wiring
  is left to F3Go30-xj1q.3's planned collapse of `CopyTemplate`'s bespoke rebuild onto
  `scanTrackers` as the single populate path.

- **CopyTemplate safe-Config defaults + rename (F3Go30-xj1q.3) — DECIDED:**
  `copyTemplateToNewEnvironment_` (`CopyTemplate.js`) stands up a realistic-prod-data test/SIT
  environment by copying the Template (+ bound script) and recent trackers verbatim; the ONLY
  meaningful PROD→test delta it must apply is the Config sheet, so the copy can never be
  mistaken for PROD or silently send live email. `folderName` (operator-supplied) is unified as
  the single identifier for the new environment: it names the Drive folder, the copied
  Template's spreadsheet name suffix, the new Config `NameSpace` value, and the marker appended
  to every copied tracker's name. Right after the Template copy is made (before the tracker
  copy loop), `applySafeConfigDefaults_`/`computeSafeConfigDefaults_` force the copied Config's
  `Email Test Mode` to `Yes` (fail-safe, regardless of what PROD's Config carried) and its
  `NameSpace` to `folderName` — via `upsertConfigSheetRow_` (`Utilities.js`, now exported for
  Node/testing), same primary/secondary Config-row convention used everywhere else. Copied
  historical tracker spreadsheets are renamed via `buildRenamedTrackerName_`, which **appends**
  `" (<folderName>)"` to the source name rather than substituting the NameSpace segment of
  `"YYYY-MM-<oldNs>"` — appending was chosen as the safer default (bead's own design notes):
  it can't collide with or corrupt an unexpected source naming convention and keeps the
  original name fully intact for traceability back to PROD. The module header on
  `CopyTemplate.js` states this vision explicitly so a future maintainer does not "clean up"
  the copy's Config back toward PROD's values and silently re-arm live email. Out of scope for
  this bead (deferred, see the `scanTrackers` entry above): collapsing `CopyTemplate`'s bespoke
  TrackerDB/PaxDB rebuild (`buildCopiedTrackerDbRow_`/`ct_updateTrackerDB`/`ct_updatePaxDB`)
  onto qualified `scanTrackers` as the single populate path.

- **Check-in → dashboard round-trip reduction (F3Go30-qi26, ADR-015) — DECIDED:** Reduces the
  serialized Apps Script round trips and redundant identity/month re-resolution the returning-PAX
  check-in flow was paying for (baseline ~7.4s dashboard `totalMs`, measured via the harness
  below). Builds on ADR-013's rejected onEdit/queue directions by working entirely within each
  request's own live, synchronous execution — no new trigger or background-worker infrastructure.
  Four independent changes, each guarded to fall back to full resolution transparently:
  - **Resolved-context handle (qi26.1):** `handleCheckinIdentify_` (`dashboardWebapp.js`) returns
    a lean `resolvedContext` handle (`buildResolvedContextHandle_`) alongside its normal payload —
    the target tracker's `sheetId`, the PAX's Tracker `rowIndex` + canonical F3 name, and the
    `monthKey`/`label`/`startDate` needed to reconstruct a `monthInfo` without a `TrackerDB` scan.
    `CheckinApp.html` echoes it back on the follow-up `checkin`/`dashboard` POSTs. Every consumer
    treats it as a hint only: `resolveLeanIdentityFromHandle_` (submit path) and
    `resolveFullIdentityFromHandle_` (dashboard path) re-validate that the row at `rowIndex` still
    carries the handle's canonical name before trusting it, and return `null` — triggering
    transparent fallback to `resolveCheckinIdentity_`/`resolveCheckinIdentityFull_` — on a roster
    edit, month rollover, or stale/absent handle. This removes one `resolveMonths` `TrackerDB`
    scan and one Responses-sheet identity re-lookup per checkin/dashboard call.
  - **Dashboard prefetch (qi26.2):** `CheckinApp.html` fires `prefetchDashboard_()` (a `silent`
    `loadDashboard_` call using the just-returned handle) immediately after identify resolves,
    while the PAX is still reading the check-in step. The `dashboardBtn` click handler renders
    from `state.board` (renamed from `state.monthCache` by F3Go30-os03, which also merged in the
    former `state.calGridCache` — see that issue's DESIGN field for the full client-side state
    consolidation) — or rides the in-flight prefetch promise — instead of blocking on a
    fresh round trip, so "Continue to Dashboard" is effectively instant on the common path.
    - **Client-side write-through (F3Go30-5nfj.5):** the prefetch above raced a same-session
      check-in write: if the PAX clicked Hit/Miss before the background prefetch resolved,
      `invalidateMonthCacheFor_`'s delete was a no-op (nothing cached yet), and the prefetch then
      resolved afterward and unconditionally overwrote `state.board` with a payload that
      predated the write — the dashboard rendered stale until an unrelated nav forced a real
      refetch. Fixed by mirroring the server-side write-through pattern (PaxCache, bonus cache)
      client-side: `applyOwnDayWrite_` patches the PAX's own day directly into an already-cached
      payload (`patchOwnDayIntoPayload_`, touching top-level `dayValues`, the `myTeam` entry, and
      the matching `paxBoard` entry), or — if the month isn't cached yet — records the write in
      `state.pendingSelfWrites` for `loadDashboard_` to apply the moment its in-flight fetch
      lands, before it's stored/rendered. Closes the race regardless of arrival order. A failed
      write reverts via `revertOwnDayWrite_`, which falls back to the old invalidate-and-refetch
      (safest after an unknown-state failure). Implemented identically in both `CheckinApp.html`
      and its `static-pages/src/index.html` mirror.
  - **doGet title deferral (qi26.3):** the check-in page's first-paint `doGet` no longer opens the
    `CheckinSessions` sheet to resolve a bookmarked link's personalized `<title>`.
    `createOrTouchCheckinSession_` write-through-caches the guid→F3 Name pair
    (`cacheCheckinSessionTitle_`, `CacheService`, 6h TTL); `buildCheckinPageOutput_` reads it via
    the cache-only `getCachedCheckinSessionTitle_`. A cache miss (expiry, or a pre-rollout
    session) falls back to the generic namespace title rather than opening the sheet.
  - **Dashboard freshCheck deferral (qi26.4):** `resolveFullIdentityFromHandle_` and
    `resolveCheckinIdentityFull_` (`dashboardWebapp.js`) no longer pay `ensurePaxCacheFresh_`'s
    ~½s `DriveApp.getLastUpdated()` probe unconditionally. The probe only runs when a roster
    cache entry already exists to validate; when a read goes live (cold cache) instead, the row
    values just read are definitionally current, so `markPaxCacheFreshNow_` (`PaxCache.js`) stamps
    the freshness marker from the read moment with no Drive round trip. The whole-roster Tracker
    read itself stays on the critical path unconditionally and is documented in-code as such — the
    team board needs every PAX row; only the freshness *probe* is now conditional, not the read.
  - **Measurement (qi26.5):** `tools/measureCheckinPerformance.js`, a repeatable
    Playwright-driven harness, captures per-round-trip network timing (TTFB, total, by host) for
    the full page-load → identify → checkin → dashboard flow, plus the Axiom correlation window
    for cross-referencing server-side `GasLogger` timings via `tools/query_axiom.py` — see
    docs/OPERATIONS.md §Performance Testing.

  Trade-off: the resolved-context handle is duplicated client-side state that must be kept in
  sync with server-side row identity, and every fast path carries a second, parallel
  implementation (`resolveLeanIdentityFromHandle_`/`resolveFullIdentityFromHandle_`) alongside the
  original full-resolution function rather than a shared code path — deliberate, since each
  fast/slow pair has different inputs available and different Axiom timing needs (see
  `resolveFullIdentityFromHandle_`'s header comment). See ADR-015 for the full rationale.

- **One team field backed by TeamDB (ADR-023, F3Go30-qeuu) — DECIDED:** sign-up no longer has a
  team type. `handleSignupIdentify_` returns `teamList` (TeamDB suggestions; `aoList`/`goalList`
  kept equal to it for installed older clients) and the stored team snapped to its TeamDB spelling
  (`buildSignupIdentifyTeamFields_`). `handleSignupSave_` passes the typed team through
  `recordTeamUse_` (teamRoster.js) once, before any write, and uses the canonical result for
  Responses, PaxDB and the confirmation email; `TEAM_TYPE`/`OTHER_TEAM` are written blank.
  The HC Google Form path no longer exists (ADR-024).
- **TeamDB edit-to-reconcile (F3Go30-qeuu.7) — DECIDED:** editing a Template `TeamDB` Team cell
  is the reconcile action for near-duplicate teams — an installable Template onEdit trigger
  (`handleTeamDbEdit_`, teamDbEditTrigger.js, ensured by `syncTrackerTriggers_`) runs
  `renameTeamFromEdit_`, the same plan/apply as the `renameTeam` admin action (merge when the new
  name already exists, else rename), over the trackers `buildTeamRenameDeps_` names. Chosen over a
  menu item by the user (2026-10-03). The near-duplicate rule exists twice (sign-up page "Did you
  mean", server Possible Duplicate column) and is held equal by test_team_near_match_parity.js.
- **HC Google Form retired (ADR-024, F3Go30-61ln) — DECIDED:** the static sign-up page (`cmd=signup`)
  is the only sign-up path. New trackers are created without a Form (`createTrackerSpreadsheet_` calls
  `retireCopiedHcForm_`, which unlinks + trashes any Form the Template copy brings along); the form-submit
  pipeline (`handleFormSubmit_`/`onFormSubmit`, `signupReuse.js`) is deleted and `syncTrackerTriggers`
  removes any trigger still registered under the retired handler names. The `closeHcForms` admin action
  closes every existing Form with a pointer to the sign-up page and unlinks the Template's Form; it must
  run only after the no-Form build is deployed (docs/OPERATIONS.md §Retiring the HC Form).
- **Signup as a step of the static front end (F3Go30-833s.9) — DECIDED:** `static-pages/src/index.html`
  now carries the whole signup flow itself, over the same `cmd=signup` JSON API (`handleSignupPost_`,
  `WebApp.js`) `SignupApp.html` posts to. No server change: `handleSignupIdentify_` already returns
  `months`/`aoList`/`goalList` on both the matched and unmatched paths, which is everything
  `SignupApp.html` receives as server-injected template variables. See ADR-018 and
  docs/pwa-design.md §7 for the rationale.

  It replaces three paths that navigated the **top-level document** cross-origin to
  `?cmd=signup` — the goals "Edit" link, the "Sign up" buttons, and the auto-redirect on a
  `knownPaxNotRegistered` identify. On an installed home-screen app those handed the PAX off to
  Safari mid-flow; the third fired at a month boundary, ejecting a returning PAX before they ever
  reached the dashboard. In-page there is no navigation and therefore no identity handoff either:
  `SignupApp.html`'s `urlIdentityJson` (`WebApp.js`) exists solely to carry identity across that
  redirect, and has no static counterpart because the identity is already in memory.

  Two consequences worth naming:
  - **`cmd` carries two meanings on the static origin.** `?cmd=signup` on the *page* URL is page
    routing (open on the signup step, alongside `targetMonth`/`autoStart`) — the static half of the
    param contract `buildStaticCheckinUrl_` (`Utilities.js`) documents, which is what lets a signup
    link migrate between origins as a base-URL swap with the query string preserved. `CMD_` is the
    *API dispatcher* selector. Because one page now drives both dispatchers, `callApi()` takes a
    per-call `cmd` argument (defaulting to `CMD_`); left a page constant, signup actions would land
    in the check-in dispatcher and fail as `unknown_action`.
  - **`attemptTopRedirect_` is deliberately not carried over** into the static page's inlined copy
    of `IdentityCore.html`. It exists to break a GAS page out of its `HtmlService` sandbox iframe;
    the static page is already the top-level document, so from there it could only navigate the
    installed app away.

  At the time this decision was made, `SignupApp.html` stayed live only to serve the legacy-link
  redirect route (ADR-019) — not an availability fallback, with no PAX-facing flow entitled to it
  rendering. Retiring it was tracked as a separate decision (`F3Go30-90l5` decides the posture,
  `F3Go30-wjpu` executes), deferred until the static path had a month of real use. DR-04
  (2026-08-04, design-review-2026-08-04.md) closed that gap early on an explicit human call
  rather than waiting out the soak period — `SignupApp.html`, `CheckinApp.html`, and
  `IdentityCore.html` are gone; see the redirect-only bullet below for the current state.

- **GAS reduced to redirect-only, all three routes (F3Go30-ubwl) — DECIDED, then GAS-rendered
  pages removed outright (DR-04, 2026-08-04, superseded further by ADR-021):** ADR-019
  (superseding ADR-018's availability-fallback claim only, per `F3Go30-ys15`'s "unreachable-host
  fallback is not a requirement" finding) first made the static origin primary for **every**
  PAX-facing front end, with a `?static=0` developer/legacy escape hatch that could still render
  the GAS page. DR-04 (design-review-2026-08-04.md; F3Go30-wjpu) then removed
  `SignupApp.html`/`CheckinApp.html`/`IdentityCore.html` outright and the `?static=0` opt-out
  with them — a plain `doGet` arrival at `?cmd=signup`, `?cmd=checkin`, or the bare home route
  (no `cmd`) now **always** redirects to the equivalent static URL; there is nothing left to opt
  into.

  One shared mechanism serves all three routes rather than three (`buildStaticRedirectUrl_`,
  `script/Utilities.js`, generalized from signup's original `buildStaticSignupRedirectUrl_`):
  given a doGet's own `e.parameter` bag and whichever static-URL builder applies
  (`buildStaticSignupUrl_` or `buildStaticCheckinUrl_`), it forwards `id`/`ns`/`contextDate`/
  `targetMonth`/`autoStart` onto the static URL and appends `from=gas` (below). It returns `''`
  only when the static host can't be resolved (practically Node-test-only — every real
  deployment has one configured), in which case the caller renders `renderStaticUnavailable_`
  (`WebApp.js`) — a minimal "unavailable" page, not the removed template.
  `renderSignupPage_`/`renderCheckinPage_`/`renderHomePage_` (`WebApp.js` /
  `dashboardWebapp.js`) each call this once and, on a non-empty result, hand off to one shared
  renderer, `renderStaticRedirect_` (`WebApp.js`, generalized from the original
  `renderStaticSignupRedirect_`) — a "&lt;label&gt; has moved" page with a single tappable
  **Continue** button to the static URL, parameterized only by that label.
  Home reuses the check-in builder/URL rather than a third implementation: the static page's
  default (no-`cmd`) view already *is* check-in. (`HomeApp.html` itself is unaffected by DR-04 —
  out of its scope — and still renders on the rare unresolvable-static-host path.)

  **One deliberate tap, not an auto-redirect.** `renderStaticRedirect_` originally also fired
  `window.top.location.replace(...)` on load, with the link framed as a fallback ("Tap here if
  nothing happens"). That scripted hop could never fire for anyone: HtmlService serves the page
  inside an iframe sandboxed `allow-top-navigation-by-user-activation`, and a script running on
  load has no user gesture, so Chrome refuses the navigation for every visitor (observed as an
  uncaught SecurityError in the console on every legacy arrival). The tap was therefore the only
  path all along; the page now presents it as such and the dead `replace()` call is gone. Unlike
  this, `attemptTopRedirect_`'s identify→personal-link swap (`IdentityCore.html`, see Sign-up/
  Daily check-in in CONTEXT.md) fires from a click and can retain the gesture in a real browser —
  a genuinely different mechanism, not affected by this fix.

  **Bookmark advisory (F3Go30-ubwl.3):** every redirect appends `from=gas` to the destination URL
  so the static page (`static-pages/src/index.html`) can tell a PAX their old GAS link moved — a
  dismissible banner (`#gasMovedBanner`), shown only when `from=gas` is present and not previously
  dismissed (`localStorage['go30GasMovedDismissed']`). The marker is stripped from the address bar
  via `history.replaceState` immediately after the banner renders, so a PAX who bookmarks straight
  from the address bar doesn't carry `from=gas` forward and get nagged on a URL that never moved.
  The advisory necessarily lives on the static page, not the GAS interstitial — a PAX cannot
  bookmark a page they're not on.

- **Client-build staleness is surfaced, not assumed away (F3Go30-833s.18) — DECIDED:** an installed
  PWA rarely performs a real navigation (Android resumes the existing task; iOS suspends/resumes
  for days), so the document may never be re-fetched and a PAX can run a week-old build against a
  current server indefinitely. This is not an HTTP-caching problem — no request is made at all —
  and `silentResumeRefresh_` (F3Go30-833s.14) refreshes *data* on resume, never the *document*.

  Remediation needs no new plumbing: the authoritative version already arrives on every identify as
  `config.appVersion`, so `applyServerConfig_` compares it against the document's own build stamp
  (`STATIC_BUILD_VERSION_`, injected by `tools/build-static-pages.js`) and raises a dismissible
  "newer version available — reload" banner (`#updateBanner`) on mismatch. A null build stamp means
  unbuilt `src/` served directly (local dev + Playwright) and is never treated as staleness.
  Dismissal is recorded as the **version dismissed** (`localStorage['go30UpdateDismissed']`), not a
  boolean, so a later release can prompt again.

  The version footer was the same defect in reverse: it painted the *server's* `appVersion` over
  the build stamp, so a stale client displayed the current version and support questions about the
  footer were guaranteed to mislead. It now always reports the client's own build, naming the
  server's version alongside it only when the two differ.

  Both page-level banners share one `makeDismissibleBanner_` implementation (show-once / dismiss-
  to-`localStorage` / stay-down) rather than two hand-copied blocks; the gas-moved advisory passes
  no value and so dismisses forever, the update prompt passes the version. This constrains
  releases — see docs/OPERATIONS.md §API compatibility with installed clients: once PAX have
  installed, we no longer control when a client updates, so the two JSON dispatchers must stay
  backward-compatible for stale clients.

---

## Data Model

| Sheet | Purpose | Key Columns |
|-------|---------|-------------|
| Tracker | One row per PAX; daily check-in grid | A: F3 Name, B: Team/Goal (VLOOKUP), G: Raw Score, H: Score, columns I+ (row 3 header): a `Date` value = day column (PAX-entered 1/0, or −1 after nightly marking), the literal string `'Bonus'` = weekly bonus column (row 2 holds its period number, formula-computed); data rows 4+. `dashboardWebapp.js`'s `classifyTrackerColumns_` reads row 2/row 3 to tell day columns from bonus columns rather than hardcoding column letters. **G/H's own formulas sum every day column with no date cutoff** (docs/sheet-reference.md) — as of F3Go30-h8tt, `buildDashboardPaxRow_` no longer reads these two cells; it recomputes rawScore/score from the already-today-cutoff dayValues + bonus pills instead, so a PAX who pre-marks a future day doesn't get an inflated dashboard/leaderboard score. The cells themselves are untouched (still what `HIM Score`/`Team Score`'s spreadsheet-native `QUERY`s read, so those two sheets can diverge from the app's numbers for a PAX with a pre-marked future day) |
| Responses | Sign-up records, written only by the sign-up webapp (`handleSignupSave_`) | Col 4 (index 3): F3 Name, Col 6: Team |
| Config | Runtime configuration read by the script | A: variable name, B: primary value, C: secondary value |
| Help | Operational links and config values | A: Label, B: URL |
| Bonus Tracker | PAX bonus-point activity log | PAX-entered; not script-managed |
| Activity | Hidden audit log of script actions | A: Datetime, B: User email, C: Message, D: Sheet name |
| TrackerDB | Template-resident registry of every monthly tracker (formerly a separate `Links` sheet — consolidated, SheetId-keyed); aggregates cross-tracker metrics and (ADR-010) resolves which spreadsheet a centrally-dispatched function should target for a given context date | Date Modified, StartDate, SpreadsheetName, ShortTracker, TrackerURL, ShortHC, HC URL, SheetId, FormId (`ShortHC`/`HC URL`/`FormId` historical — blank for new trackers, ADR-024), TotalPAX, TotalTeams, AverageScore, LastSignupAt, TriggersInitializedAt, LastMinusOneRunAt, LastNagRunAt |
| PaxDB | Template-resident aggregate of individual PAX records across all trackers | Sheet ID, date, F3 Name, team, goal data, hit/miss/no-checkin stats |
| TeamDB | Template-resident sign-up team roster (ADR-023); never copied to trackers | Team, Aliases, Status (active/hidden), LastUsed, UseCount — `recordTeamUse_` (teamRoster.js) is the single save path: snaps a typed name to its canonical spelling by name/alias (case/whitespace-insensitive) and records the use, or appends a new active row |

## References

- [Sheet reference](docs/sheet-reference.md) — per-sheet layout, formulas, and operational notes referenced by runtime modules
- ADR-004 (form ownership decision)
- README.md (in-repo single-file canonical documentation)
- docs/framework/doc-standard.md (documentation standards and templates)
