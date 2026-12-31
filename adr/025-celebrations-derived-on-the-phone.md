# ADR-025: Celebrations Are Derived on the Phone, With No Stored Report-Once State

Status: Accepted

Date: 2026-12-29

Supersedes: F3Go30 ADR-017 (Decision: celebration report-once state is a Tracker column)

Implementation: F3Go30-koqf

## Context

F3Go30 ADR-017 (Decision: celebration report-once state is a Tracker column) had the server detect
milestones at check-in and store a bitmask per PAX per month. Since then:

- A check-in reply can be lost and the write confirmed by read-back. A bit set on the server then
  marks a milestone as celebrated that the PAX never saw.
- The approved milestones include a weekly one (up to five a month, some spanning two trackers),
  which fits one column per monthly Tracker poorly.
- The phone already holds the month's day values and patches them on every write.

## Decision

The phone derives each milestone from the before and after day values of the write it just made,
and no report-once state is stored on the server or on the device.

Amended 2026-12-29 (F3Go30-4zjj): check-in is optimistic. The daily animation plays at the tap;
milestones are still derived only from a write the server has confirmed. The stored unsent check-in
is a write record, not report-once state.

A list held in memory for the session stops a repeat when a day is toggled. The only new data is
the viewer's `priorMonthDayValues` on the dashboard response, widened from 13 to 31 days.

## Consequences

Easier:
- No Tracker column, Template change, layout-cache change or extra cell write.
- A check-in confirmed by read-back still celebrates.
- A new milestone is a rule on the phone.

Harder, and accepted:
- Un-logging and re-logging a day after reopening the app, or on a second device, can replay a
  milestone.
- Nothing on the server records that a PAX was shown a celebration; diagnosis relies on client
  telemetry.
- A milestone that needs more history than the previous month is not possible from this data.
  The rolling history window (`go30hist:`) can be shortened by a rebuild, so it is not a safe
  source for one without further work.
