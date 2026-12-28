# F3Go30 Spreadsheet — Sheet Reference

**Source spreadsheet:** 2026-03-T3 Go30
(Extracted 2026-04-01 from the most recent `copyAndInit` log entry)

This document explains the purpose and mechanics of every sheet in the F3Go30 tracker
spreadsheet. Sheets are grouped by role: PAX-facing, operator/admin, scoring, and legacy/archive.

---

## PAX-Facing Sheets

### Tracker

**Tab color:** Green  
**Who uses it:** Every registered PAX, every day of the month.

This is the heart of the spreadsheet. Each row is one PAX. Each column from the first date
onward is one day of the month. PAX navigate to their row and enter `1` (completed workout) or
`0` (missed) in the cell for each day.

**How a PAX row gets added**

When a PAX signs up on the Go30 sign-up page, the sign-up webapp's save
(`handleSignupSave_()`, `signupWebapp.js`) writes the sign-up to the Responses sheet and then
ensures a Tracker row (the retired Google Form / `onFormSubmit` path no longer exists — ADR-024).
For the Tracker it:

1. Takes the F3 Name from the sign-up.
2. Checks whether that name already exists in the Tracker. If it does, updates that row's data
   in place (no duplicate rows are created).
3. Finds the next empty row in column A (starting at row 4) and writes the F3 Name there.
4. Copies all formulas and formatting from the previous PAX row down to the new row, so
   every new PAX immediately has correct score formulas, bonus columns, and date cells.
5. Clears any plain numeric values in the new row (avoiding carry-over of another PAX's
   day-by-day data).
6. Re-sorts rows 4 onward by team (column B) then name (column A), so the leaderboard stays
   organized.

**Column layout (row 3 is the header row)**

| Column | Label | How it works |
|--------|-------|-------------|
| A | F3 Name | Written by the sign-up webapp's save (`handleSignupSave_()`). PAX's F3 handle. |
| B | Goal / Team | `=IFNA(VLOOKUP($A4,'Goals by HIM'!A:B,2,0),"")` — pulls the PAX's stated goal or team from the Goals by HIM sheet. |
| C | Fellowship *(hidden)* | `=SUMIFS(UBonus_Multiplier, UBonus_Name, $A4, UBonus_Type, C$3, ...)` — sum of fellowship bonus points earned. Hidden to reduce visual clutter. |
| D | Q-Point | Sum of Q-Point bonuses earned this month. |
| E | Inspire | Sum of Inspire bonuses earned. |
| F | EHing FNG | Sum of EHing FNG bonuses earned. |
| G | Raw Score | `=SUMIF(SDTracker_Data_Header,"<>Bonus",I4:AS4)` — sum of all day columns that are NOT bonus columns. One point per workout day completed. |
| H | Score | `=SUM($I4:$AS4)` — total score including raw + all bonus points. |
| I… | Date columns | One column per calendar day, orange fill. PAX enter `1` or `0`. |
| Bonus cols | Bonus *(green fill)* | Period bonus columns (one per week). See below. |
| AT–AW | Bonus by type *(hidden region)* | Per-type bonus summaries used by the HIM Score and Team Score queries. |

**Period / Bonus columns**

Row 2 carries period numbers (1–5) above the Bonus columns. Each Bonus column appears
immediately after Saturday and again after the last day of the month. The value in each Bonus
cell is:

```
=SUMIFS(UBonus_Multiplier, UBonus_Name, $A4, UBonus_Period, P$2, UBonus_Complete, TRUE)
```

This sums every Bonus Tracker entry for this PAX in the matching period where `Complete = TRUE`.
The period number comes from the Periods sheet, which maps each date to its week-within-month
number.

**Row 1 decorations**

- Column B: `=NOW()` — shows the current date/time, effectively a "last refreshed" timestamp.
- Column H (merged across H1:AW1): A rotating inspiration quote pulled from the Inspiration
  sheet. The formula uses `LET` + `MOD(NOW(),1)*86400` to cycle through all quotes in the
  Inspiration sheet, changing every 10 seconds based on the time of day.

---

### Bonus Tracker

**Tab color:** Purple  
**Who uses it:** PAX, to record bonus activities throughout the month.

PAX submit bonus entries directly into this sheet (rows 2 onward). Each row is one bonus claim.

**User-entered columns**

| Column | Label | What PAX enter |
|--------|-------|----------------|
| A | Name | Their F3 name (must match Tracker exactly) |
| F | Type | Bonus type selected from dropdown: EHing FNG, Fellowship, Q Point, Inspire |
| G | When | Date the activity occurred |
| H | What/Where/Who | Free-text description of the activity |
| I | Slack Link | Required for some bonus types — a link to the backblast, Slack post, or evidence. For Inspire, the web app also accepts the F3 name of a new PAX here |

**Auto-calculated hidden columns**

Columns B, C, D, E are hidden from PAX view but drive all Tracker scoring:

| Column | Label | Formula |
|--------|-------|---------|
| B | Period | `=VLOOKUP($G2:$G892, Periods!B:C, 2, 0)` — looks up the date in column G and returns the week-within-month period number (1–5). This determines which Bonus column in the Tracker gets credited. |
| C | Uncapped Points | For uncapped types (EHing FNG) this is the entry's Slack Link (column I), not a point value — its job is to make the row distinct from another submission for `UNIQUE()` (see below), not to hold a score. For capped types, this is blank. **Effect:** two entries for the same PAX/period/type that also share the identical Slack Link collapse into one counted row — correct, intentional duplicate-evidence protection, not a weekly cap (confirmed live 2026-08-04, F3Go30-fkox/design-review-2026-08-04.md DR-03). A different link for each entry is never capped. |
| D | Multiplier | `=VLOOKUP(F, Controls!A:B, 2, FALSE)` — the point value for this bonus type, from the Controls sheet. |
| E | Complete | `TRUE` if all requirements for this bonus type are satisfied. For types that require a link, `Complete = TRUE` only when column I (Slack Link) is non-blank. For types with no link requirement (Fellowship), `Complete = TRUE` whenever column A is non-empty. |

**Bonus type rules (from Controls sheet)**

| Bonus Type | Points | Link Required? | Capped per period? | Notes |
|------------|--------|----------------|--------------------|-------|
| EHing FNG | 5 | Yes | No (uncapped) | Must provide a Slack link as evidence. Can claim multiple per week — every FNG you bring earns 5 points, as long as each entry's Slack Link differs from every other entry for that PAX/period (see column C above). |
| Fellowship | 1 | No | Yes | No evidence link needed. Capped — one per period maximum (enforced by the capped/uncapped logic). |
| Q Point | 1 | Yes | Yes | Must provide a link to the backblast for the Q you led. One Q per week maximum. |
| Inspire | 1 | Yes | Yes | Must provide a link to a post or share, or the F3 name of a new PAX brought into Go30. Capped per period. |

**How bonus points flow to the Tracker**

1. PAX fills in Name, Type, When, and (if required) Slack Link in Bonus Tracker.
2. The hidden formulas auto-calculate Period, Multiplier, and Complete.
3. The Tracker's Bonus column formula uses `SUMIFS` against the UBonus Tracker named ranges
   (which deduplicate the Bonus Tracker via `=UNIQUE()`). It sums `Multiplier` where
   `Name = this PAX`, `Period = this period`, and `Complete = TRUE`.
4. Only `Complete = TRUE` rows contribute to the score, so an entry with no link provided
   shows in the Bonus Tracker but earns zero points until the link is added.

**Correcting a bad entry**

A PAX can return to the Bonus Tracker and edit their row directly. There is no separate
correction flow — editing column I to add a missing link will immediately change `Complete`
to `TRUE` and update the Tracker score on next recalculation.

**Managing entries via the check-in web app**

A PAX can also list, add, and edit their own rows from the check-in web app (`?cmd=checkin`,
`bonusList`/`bonusAdd`/`bonusEdit` actions — `script/bonusWebapp.js`, dispatched from
`dashboardWebapp.js`'s `handleCheckinPost_`) instead of editing the sheet directly. It writes
only the PAX-entered columns (A, F, G, H, I); B:E (Period/Uncapped Points/Multiplier/Complete)
need no writing at all — they're a single spilled array formula anchored at B2 that recalculates
automatically as soon as a row's PAX-entered columns are filled in, so a webapp-submitted row
scores the same as a manually typed one. The
link-required rule (EHing FNG/Q Point/Inspire yes, Fellowship no) is enforced both client- and
server-side, mirroring the Complete-formula logic above — there's no live Controls-sheet column
for that flag, so `bonusWebapp.js`'s `BONUS_TYPE_RULES_` is a manual mirror kept in sync by hand.

**Naming a new PAX on an Inspire entry (F3Go30-5dt9).** The name is stored in column I as typed.
Column E only tests whether I is blank, so a name counts exactly like a link and the sheet needs no
change. The web app checks the name once, when it writes the entry (`rejectBonusPaxName_`): signed
up for the activity's month or the next, first Go30 month (per PaxDB) no earlier than the month
before the activity, not the claimant, and not already claimed by the same claimant. Scoring never
looks the name up. A name typed straight into the sheet is not checked.

---

### Responses

**Visibility:** Visible  
**Who uses it:** Written only by the sign-up webapp (`handleSignupSave_()`), never by Google Forms (retired, ADR-024); read by the Goals by HIM query and the dashboard/check-in lookups.

One row per sign-up. The column layout is inherited from the old Google Form's response sheet. Columns E ("Team type") and G ("Goal/Other team") are legacy — written blank since ADR-023. Columns:

| Col | Question |
|-----|---------|
| A | Timestamp |
| B | Email Address |
| C | Are you currently participating in Go30? |
| D | **F3 Name** ← key field, used as the Tracker row identifier |
| E | Team preference (AO-based vs goal-based) |
| F | **Team** ← used in Goals by HIM and the Tracker sort |
| G | Goal selection from list |
| H | WHO do you ultimately want to become? |
| I | WHAT is your Go30 Challenge? |
| J | HOW are you going to be successful this month? |
| K | Cell Phone Number |
| L | Constructive Comments |
| M | Success Story |

**Important:** The F3 Name field (column D) is the key that links a response to a Tracker row.
If a PAX signs up again with the same F3 name, the existing Responses and Tracker rows are
updated in place; no second Tracker row is added. If an operator changes an F3 name in Responses
by hand, the Tracker row keyed on the original name will **not** update automatically — update the
Tracker cell to match.

A legacy "Form Responses 1" sheet (the old Google Form's destination, where one exists in a
historical tracker) is no longer written.

---

### Help

**Tab color:** Black  
**Who uses it:** PAX and operators looking for tutorials and resources.

A simple reference sheet. Row 1 is a heading ("Here are resources to help you in Go30").
Subsequent rows contain clickable resource links, currently including a YouTube tutorial video.
This sheet should be kept in sync with current documentation and updated as new video content
is published.

---

## Scoring and Display Sheets

### HIM Score

**Tab color:** Green  
**Who uses it:** PAX checking individual standings.

A live leaderboard of individual PAX, sorted by total Score descending. Driven by a single
Google Sheets QUERY formula:

```
QUERY(Tracker!$A$3:Z$79,
  "SELECT A, C, D, E, F, G, H ORDER BY H DESC", 1)
```

Columns displayed: F3 Name, Fellowship, Q-Point, Inspire, EHing FNG, Raw Score, Score.
Updates in real time as PAX enter daily data and bonus entries.

---

### Team Score

**Tab color:** Blue  
**Who uses it:** PAX checking team standings; operators for end-of-month reports.

A team leaderboard, driven by a nested QUERY that:
1. Groups the Tracker by team (column B).
2. Counts members per team.
3. Averages Score, Raw Score, Fellowship, Q-Point, Inspire, and EHing FNG across team members.
4. Filters to teams with more than 1 member.
5. Sorts by average Score descending.

Columns: Team, Score (avg), Raw Score (avg), Fellowship (avg), Q-Point (avg), Inspire (avg),
EHing FNG (avg).

---

### Goals by HIM

**Tab color:** Red  
**Who uses it:** Operators; also referenced by the Tracker (column B goal/team lookup).

A QUERY view of the Responses sheet showing each PAX's signup goals, sorted by F3 Name:

```
QUERY(Responses!$A1:$L70,
  "select D, F, H, I, J, K where D IS NOT NULL ORDER BY D, F", 1)
```

Columns: F3 Name, Team, WHO/WHAT/HOW goals, Cell Phone Number.

The Tracker column B formula does `VLOOKUP($A4, 'Goals by HIM'!A:B, 2, 0)` to pull each
PAX's team or goal into the Tracker row, where it's used for the team sort and Team Score query.

---

## Configuration and Automation Support Sheets

### Config

**Visibility:** Hidden  
**Who uses it:** GAS functions only — not for direct editing during normal operations.

Stores the three runtime configuration values that GAS functions read at startup:

| Variable | Column B | Column C | Purpose |
|----------|----------|----------|---------|
| NameSpace | `T3 Go30` | — | Region identifier appended to new spreadsheet names (e.g., `2026-03-T3 Go30`) |
| Site Q | `Little John` | `stu@asyn.com` | Operator name and email. The email receives the monthly confirmation message from `autoGenerateNextMonthTracker()`. |
| LogFile | Drive URL | — | Google Drive URL of the append-only log file used by all GAS functions for operational logging. |

---

### Controls

**Visibility:** Hidden  
**Who uses it:** Formulas in Bonus Tracker and UBonus Tracker — not for direct editing.

The lookup table that defines the rules for each bonus type. Every Bonus Tracker formula
that calculates Multiplier, Complete, and Uncapped Points references this sheet:

| Bonus Type | Multiplier | Link Required? | Uncapped? |
|------------|-----------|----------------|-----------|
| EHing FNG | 5 | Yes | Yes |
| Fellowship | 1 | No | No |
| Q Point | 1 | Yes | No |
| Inspire | 1 | Yes | No |

Column E contains variable names used by named range definitions (e.g., `Bonus`).
Column G contains a month-name formula that is currently showing a `#REF!` error — likely
a leftover from a named-range migration and not in active use.

---

### Periods

**Visibility:** Hidden  
**Who uses it:** Bonus Tracker period lookup — not for direct editing.

Maps every date in the current month to its period number (week within month, 1–5).
Column A contains the period number for the first date of each new week. Column B contains the
date. Column C calculates the period:

```
=WEEKNUM(B1, 1) - WEEKNUM(DATE(YEAR(B1), MONTH(B1), 1), 1) + 1
```

This gives week-of-month numbering starting at 1, regardless of the calendar year. The dates
in column B are populated by a Google Sheets QUERY that transposes the date header row from the
Tracker — when the Tracker is initialized with a new month's dates, Periods updates automatically.

The Bonus Tracker's Period formula does `VLOOKUP(date, Periods!B:C, 2, 0)` to convert each
bonus entry's date into its period number, which the Tracker then uses to credit the correct
Bonus column.

---

### UBonus Tracker

**Visibility:** Hidden  
**Who uses it:** Named range source for Tracker SUMIFS formulas — not for direct editing.

A deduplicated mirror of the Bonus Tracker, created by a single array formula:

```
=UNIQUE('Bonus Tracker'!A:F)
```

All rows except header and unique entries are hidden. The five columns are exposed as named
ranges (`UBonus_Name`, `UBonus_Period`, `UBonus_Multiplier`, `UBonus_Complete`, `UBonus_Type`)
that the Tracker's Bonus column SUMIFS formulas reference by name rather than by cell address.
This indirection means the Tracker formulas do not need to change if the Bonus Tracker moves
or grows.

---

### Inspiration

**Visibility:** Hidden  
**Who uses it:** Tracker row 1 rotating quote display.

A two-column table of motivational quotes (Quote in column A, Author in column B). Populates the top of the  Tracker with a changing quote each time someone loads the tracker.  See cell Tracker!H1 for the `LET` formula that computes an index from the current time of day modulo the number of
available quotes.

---

### TeamDB

**Visibility:** Template only — `Delete` in the tracker sheet disposition, never copied to trackers.
**Who uses it:** `teamRoster.js` (ADR-023); admins edit it to fix spelling, alias, or hide teams.

| Col | Field | Notes |
|-----|-------|-------|
| A | Team | Canonical spelling written to Responses on save |
| B | Aliases | Comma/semicolon-separated alternate spellings that snap to Team |
| C | Status | `active` (blank = active) or `hidden` (excluded from suggestions) |
| D | LastUsed | Date of the most recent save using this team |
| E | UseCount | Number of saves using this team |
| F | Possible Duplicate | Computed — the other roster team this row probably duplicates (blank if none) |

Matching is case- and whitespace-insensitive on Team and every alias. Suggestions = active rows
with LastUsed within Config `TeamSuggestWindowDays` (default 90) plus pinned `SOLO (no team)`.
Supersedes `ListDB` for sign-up (ListDB is read only by the `seedTeamDb` admin action).
**Editing a Team cell reconciles:** an installable edit trigger renames the team — or merges it
into an existing team when the new name already exists — and moves its PAX in the current/next
month's tracker (docs/OPERATIONS.md §TeamDB team roster).

---

### Activity

**Visibility:** Hidden  
**Who uses it:** Written by `logActivity()` GAS function; readable by operators for audit purposes.

An append-only log of automation events. Four columns: Datetime, User (F3 name or function
identifier), Message (description of the operation), Sheetname. Currently holds ~494 rows of
historical activity. Used for debugging and auditing — for example, every form submission logs
a `Response` entry with the PAX's F3 name.

---

## Legacy and Archive Sheets


### Goals by AO

**Visibility:** Hidden  
**Who uses it:** Legacy — not shown to PAX or operators in current workflow.

The predecessor to Goals by HIM. Queries `Responses` instead of the current Responses
sheet. Orders by AO then F3 Name. Kept for historical continuity but not actively used in
current scoring or display.
