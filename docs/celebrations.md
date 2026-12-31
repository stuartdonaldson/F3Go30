# Celebrations

Status: button level built (F3Go30-koqf.2); slide-up, pop-up, full screen, bonus and telemetry not
built (F3Go30-koqf.3), so a milestone currently plays the daily animation. Design: F3Go30-koqf. Decision on state: `adr/025-celebrations-derived-on-the-phone.md`.
Mock-up: `static-pages/src/inspire/checkin-celebrations.html` (delete once the feature ships).

## Milestones

| Moment | Rule | Level |
|---|---|---|
| Daily hit, daily miss | a check-in for today or yesterday; older days get a plain checkmark | button |
| Second miss in a row | calm line and a plain checkmark, no joke | button |
| Streak broke | a miss ending a run of 5 or more | button |
| Streak | 5, 10, 20 or 30 hits in a row; can repeat in a month after a broken run | 5, 10: slide-up; 20, 30: pop-up |
| Complete week | all seven days Sunday–Saturday are hits, counted across a month end; late entries count | slide-up |
| Halfway | hits reach half the month's days, rounded up | pop-up |
| Beat last month | first hit above last month's total, when that total is 10 or more | pop-up |
| Bonus saved | a new entry that is complete and counts; errors, edits and entries earning no point get nothing | slide-up |
| Go30 complete | every day of the month is a hit | full screen |

Levels: **button** (animation at the check-in button), **slide-up** (from the bottom), **pop-up**
(middle of the screen), **full screen**.

## Behaviour

- The daily animation plays at the tap, before the server confirms, so it can occasionally be
  wrong; a save that fails ends it and restores the previous status.
- Milestones wait for the server's confirmation and may follow the daily animation a few seconds
  later rather than replace it. Several milestones make one celebration: the highest level leads and
  the others are listed under it.
- Button animations play on the check-in screen. Higher levels play on the check-in or dashboard
  screen. Nothing plays over an open form or pop-up.
- Days not known to the phone are never treated as earning a milestone.
- The month-end sign-up reminder waits for the celebration to finish. A celebration that fails or
  does not finish within 8 seconds does not hold it.
- Reduced motion shows a still icon and the line.
- A site-wide Config switch `Celebrations` turns the feature on without a redeploy; it is off unless the value is `on`.
- Telemetry: one record per milestone, shown or skipped with a reason; none for daily animations.

## Daily variations

Seventeen variations (10 hit, 7 miss; 7 of them rare) as listed in the mock-up. The pick is
derived from the date and the PAX name, so a re-tap repeats it and nothing is stored.

## Build notes

- `static-pages/src/celebrations.js` and `.css`, loaded with a deferred script tag; `index.html`
  makes four guarded calls: `before()` and `tap()` around painting the tap, `after()` on
  confirmation, `failed()` on a failed save. A failure in celebration code must never block or
  revert a check-in.
- The mock-up's hooks into the app are not to be copied; see the review findings on the F3Go30-koqf
  build tasks.
- `computeStreakLocal_` reads `null` as a broken streak and the month grid includes future days:
  convert blanks to `''` and cut at today first. The rules build their own day map this way
  (`buildDayMap`).
- A run bounded by a day the phone does not know earns no streak milestone. An empty prior-month
  history counts as blank days only when the dashboard response says `priorMonthAbsent: true` (the
  prior month was read and has no row for the PAX). A failed read or no prior tracker is unknown.
- `Celebrations.after()` returns a promise that resolves when the animation and any milestone are
  over (at once when nothing plays); `index.html` arms the sign-up reminder from it
  (`armSignupReminderAfter_`). A renderer's returned promise is waited on the same way.
- A resent check-in (saved on a later launch) is not animated and earns no milestone.
- A second miss counts a Failed day as a miss.
- `index.html` also has one line in `applyServerConfig_` that stores the `Celebrations` switch.
- A higher level plugs in with `Celebrations.setMilestoneRenderer(fn(result, ctx))`. It is called
  only with confirmed values (a day still unconfirmed counts as what it last confirmed), after the
  daily animation. `rules.judge` already returns every milestone with a session id, and
  `rules.bonusEarns` covers the bonus moment.
