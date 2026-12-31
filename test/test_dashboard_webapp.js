const assert = require('node:assert/strict');

function makeFakeScriptCache_() {
  var store = {};
  return {
    get: function(key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
    put: function(key, value) { store[key] = value; },
    remove: function(key) { delete store[key]; },
    _store: store,
  };
}

var fakeScriptCache_ = makeFakeScriptCache_();
global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
global.GasLogger = { log: function() {}, logError: function() {}, run: function(name, fn) { return fn(); } };

// In-memory stand-in for PropertiesService.getScriptProperties() — needed transitively by
// PaxCache.js/CheckinSessions.js, both of which store state via PropertiesService
// (F3Go30-xj1q.1's handleCheckinIdentify_ PaxDB-fallback tests below).
// getProperties() mirrors the same always-empty contract as getProperty() (F3Go30-45qt:
// getPaxRosterIndex_/getPaxCacheRow_ now read through the per-execution whole-store memo).
var fakeScriptProperties_ = { getProperty: function() { return null; }, getProperties: function() { return {}; } };
global.PropertiesService = { getScriptProperties: function() { return fakeScriptProperties_; } };

// Default always-granted script lock — PaxCache's post-write row refresh (F3Go30-xg8f) takes one
// on every check-in write. Tests that care about lock behavior install their own via
// installFakeLockService_ below.
global.LockService = {
  getScriptLock: function() { return { waitLock: function() {}, releaseLock: function() {} }; },
};

// resolveContextDate_ (go30tools.js, F3Go30-31w5.1) isn't required by this file — these tests
// don't exercise contextDate override behavior (see test_context_date.js for that), so a plain
// real-clock stub keeps existing "what day is it" call sites working unchanged.
global.resolveContextDate_ = function() { return new Date(); };

const {
  classifyTrackerColumns_,
  findDateColumnIndex_,
  findTrackerRowIndexByName_,
  computeStreak_,
  computeMaxStreak_,
  countOutcomes_,
  needsYesterdayCheckin_,
  dayValueStatus_,
  groupByTeam_,
  firstActiveDayIndex_,
  computeRawScoreFromDayValues_,
  sumBonusPillValues_,
  buildDashboardPaxRow_,
  getPaxHistoryWindowValues_,
  buildDaySegments_,
  buildRollingAverage_,
  lastReportedDayCount_,
  getCachedTrackerLayoutOnly_,
  trackerLayoutCacheKey_,
  serializeRow3ForCache_,
  serializeSheetValuesForCache_,
  deserializeSheetValuesFromCache_,
  getCachedSheetValuesOnly_,
  setCachedSheetValues_,
  trackerValuesCacheKey_,
  responsesValuesCacheKey_,
  invalidateFullRosterCache_,
  handleCheckinIdentify_,
  checkinClientConfig_dw_,
  resolveActiveAnnouncement_dw_,
  checkNextMonthRegistration_,
  resolveSignupReminder_dw_,
  annotateNextMonthSignedUp_dw_,
  resolveNextMonthRegistrationStatus_dw_,
  resetNextMonthRegistrationStatusMemo_,
  buildMonthGridEntries_,
  isStrictlyPastCalendarDate_,
  validateCheckinSubmitDayValue_,
  handleCheckinSubmit_,
  handleCheckinDashboard_,
  buildResolvedContextHandle_,
  reloadPaxCacheForCurrentAndPriorMonth_,
  buildRosterFromTrackerValues_,
  monthInfoFromHandle_,
  resolveLeanIdentityFromHandle_,
  resolveFullIdentityFromHandle_,
  buildTrackerValuesFromPaxCache_,
  makeLazySpreadsheet_dw_,
  responsesLayoutCacheKey_,
  getCachedResponsesLayoutOnly_,
  getResponsesLayout_,
  resolveCheckinIdentityLean_,
  handleMonthGrid_,
  handlePaxGoals_,
  paxHistoryScopeId_dw_,
  buildMonthNavigationPayload_dw_,
  handleBonusAdd_,
  handleBonusEdit_,
  handleBonusList_,
  handleSiteFeedback_,
} = require('../script/dashboardWebapp.js');

var { upsertPaxGoalsForMonth_: upsertPaxGoalsForMonth_dwTest_ } = require('../script/PaxCache.js');

// ── classifyTrackerColumns_ ──────────────────────────────────────────────
// Row layout mirrors CreateNewTracker.js populateTrackerSheet: columns A-H (idx 0-7) are
// fixed (Name, Team, Fellowship, Q-Point, Inspire, EHing FNG, Raw Score, Score); day columns
// start at idx 8 (column I); a 'Bonus' column (row3='Bonus', row2=period number) follows each
// Saturday's date column and a trailing one follows the last day of the month.
(function testClassifyTrackerColumns() {
  var row2 = ['', '', '', '', '', '', '', '', '', '', '', 1, '', '', 2];
  var row3 = [
    'F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score',
    new Date(2026, 5, 1), new Date(2026, 5, 2), new Date(2026, 5, 3),
    'Bonus',
    new Date(2026, 5, 4), new Date(2026, 5, 5),
    'Bonus',
  ];
  var result = classifyTrackerColumns_(row2, row3);
  assert.equal(result.dayCols.length, 5);
  assert.deepEqual(result.dayCols.map(function(d) { return d.col; }), [8, 9, 10, 12, 13]);
  assert.equal(result.bonusCols.length, 2);
  assert.deepEqual(result.bonusCols.map(function(b) { return b.col; }), [11, 14]);
  assert.equal(result.bonusCols[0].period, 1);
  assert.equal(result.bonusCols[1].period, 2);
})();

// ── findDateColumnIndex_ ──────────────────────────────────────────────────
(function testFindDateColumnIndex() {
  var dayCols = [
    { col: 8, date: new Date(2026, 5, 1) },
    { col: 9, date: new Date(2026, 5, 2) },
    { col: 10, date: new Date(2026, 5, 3) },
  ];
  assert.equal(findDateColumnIndex_(dayCols, new Date(2026, 5, 2)), 9);
  // Time-of-day on the target date must not matter — only the calendar date.
  assert.equal(findDateColumnIndex_(dayCols, new Date(2026, 5, 2, 23, 59)), 9);
  assert.equal(findDateColumnIndex_(dayCols, new Date(2026, 5, 30)), -1);
})();

// ── findTrackerRowIndexByName_ ────────────────────────────────────────────
(function testFindTrackerRowIndexByName() {
  var names = ['Dredd', 'Blaze', ''];
  assert.equal(findTrackerRowIndexByName_(names, ' blaze '), 1);
  assert.equal(findTrackerRowIndexByName_(names, 'Nobody'), -1);
})();

// ── computeStreak_ ─────────────────────────────────────────────────────────
(function testComputeStreak() {
  // Trailing blanks (not-yet-reported days) are ignored; streak counts backward from the
  // last reported day while it's a 1, stopping at the first 0/-1.
  assert.equal(computeStreak_([1, 1, 1, 0, -1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]), 13);
  assert.equal(computeStreak_([1, 1, 0]), 0);
  assert.equal(computeStreak_([1, 1, 1, '', '']), 3);
  assert.equal(computeStreak_(['', '', '']), 0);
  assert.equal(computeStreak_([]), 0);
})();

// ── computeMaxStreak_ ────────────────────────────────────────────────────
(function testComputeMaxStreak() {
  // Longest run of 1's anywhere in the array, not just the trailing run (contrast computeStreak_).
  assert.equal(computeMaxStreak_([1, 1, 0, 1, 1, 1, 0, 1]), 3);
  assert.equal(computeMaxStreak_([1, 1, 1, '', '']), 3); // trailing blanks trimmed first
  assert.equal(computeMaxStreak_([]), 0);
  assert.equal(computeMaxStreak_([0, -1, 0]), 0);
  // windowDays restricts to the trailing N reported values — "max streak in the last 30 days".
  var monthOfOnes = new Array(40).fill(1);
  monthOfOnes[5] = 0;
  assert.equal(computeMaxStreak_(monthOfOnes, 30), 30); // last 30 entries (idx 10..39) are unaffected by idx 5
})();

// ── countOutcomes_ ─────────────────────────────────────────────────────────
(function testCountOutcomes() {
  assert.deepEqual(countOutcomes_([1, 1, 1, 0, -1, 1, '']), { done: 4, missed: 1, absent: 1 });
  assert.deepEqual(countOutcomes_([]), { done: 0, missed: 0, absent: 0 });
})();

// ── needsYesterdayCheckin_ ───────────────────────────────────────────────
(function testNeedsYesterdayCheckin() {
  assert.equal(needsYesterdayCheckin_(''), true);
  assert.equal(needsYesterdayCheckin_(undefined), true);
  assert.equal(needsYesterdayCheckin_(0), false);
  assert.equal(needsYesterdayCheckin_(1), false);
  assert.equal(needsYesterdayCheckin_(-1), false);
})();

// ── dayValueStatus_ ──────────────────────────────────────────────────────
(function testDayValueStatus() {
  assert.equal(dayValueStatus_(1), 'done');
  assert.equal(dayValueStatus_(0), 'missed');
  assert.equal(dayValueStatus_(-1), 'absent');
  // Blank/not-yet-reported is 'pending' — never treated as an error or as the -1 outcome.
  assert.equal(dayValueStatus_(''), 'pending');
  assert.equal(dayValueStatus_(undefined), 'pending');
  assert.equal(dayValueStatus_(null), 'pending');
})();

// ── groupByTeam_ ───────────────────────────────────────────────────────────
(function testGroupByTeam() {
  var rows = [
    { name: 'Dredd', team: 'Alpha', score: 12 },
    { name: 'Blaze', team: 'alpha ', score: 18 },
    { name: 'Cowboy', team: 'Bravo', score: 5 },
    { name: 'Archie', team: '', score: 3 },
  ];
  var groups = groupByTeam_(rows);
  // Groups sorted by average score descending; blank team collected under 'Unassigned'.
  assert.equal(groups.length, 3);
  assert.equal(groups[0].name, 'Alpha');
  assert.equal(groups[0].members.length, 2);
  // Members within a group sorted by score descending.
  assert.equal(groups[0].members[0].name, 'Blaze');
  assert.equal(groups[1].name, 'Bravo');
  assert.equal(groups[2].name, 'Unassigned');
})();

// F3Go30-9ywo (REVIEW-260910 finding 6): the avgScore sort had no tiebreak, so two groups tied
// on average (every team is 0.0 early in a month) fell to Array.prototype.sort's behaviour on
// equal keys — order could flicker between two loads with identical data. localeCompare on the
// team name makes the order deterministic.
(function testGroupByTeamTiebreaksEqualAvgScoreByName() {
  var rows = [
    { name: 'Dredd', team: 'Zulu', score: 10 },
    { name: 'Blaze', team: 'Alpha', score: 10 },
    { name: 'Cowboy', team: 'Mike', score: 10 },
  ];
  var groups = groupByTeam_(rows);
  assert.deepEqual(groups.map(function(g) { return g.name; }), ['Alpha', 'Mike', 'Zulu'],
    'AC: teams tied on avgScore must sort alphabetically by name, not by insertion/hash order');
})();

(function testGroupByTeamTiebreakOnlyAppliesToGenuineTies() {
  var rows = [
    { name: 'Dredd', team: 'Zulu', score: 20 },
    { name: 'Blaze', team: 'Alpha', score: 5 },
  ];
  var groups = groupByTeam_(rows);
  assert.deepEqual(groups.map(function(g) { return g.name; }), ['Zulu', 'Alpha'],
    'AC: the name tiebreak must never override a genuine avgScore difference');
})();

// ── buildDashboardPaxRow_ ──────────────────────────────────────────────────
// F3Go30-y55y: the team/board view only ever showed day-grid/score/streak — bonusByType is a
// per-PAX board field, same as score/streak, not something only the logged-in PAX's own tile
// gets (that was the bug: handleCheckinDashboard_ only ever computed it once, for the
// identified PAX, never per-row in the allPaxRows loop this function backs).
(function testBuildDashboardPaxRowIncludesBonusByType() {
  var bonusByType = { fe: 3, q: 2, ins: 1, eh: 5 };
  var row = buildDashboardPaxRow_('Crazy Ivan', 'Crucible', 25, 11, 4, [1, 1, 0, 1], 30, 4, bonusByType);
  assert.deepEqual(row.bonusByType, bonusByType);
})();

(function testBuildDashboardPaxRowDefaultsBonusByTypeWhenOmitted() {
  // A caller that doesn't pass bonusByType (shouldn't happen post-fix, but must not throw)
  // gets the all-zero shape.
  var row = buildDashboardPaxRow_('Little John', 'Crucible', 8, 8, 2, [1, 1], 30, 2);
  assert.deepEqual(row.bonusByType, { fe: 0, q: 0, ins: 0, eh: 0 });
})();

// ── firstActiveDayIndex_ (F3Go30-nhge.1) ────────────────────────────────────
(function testFirstActiveDayIndexFindsFirstOneOrZero() {
  assert.equal(firstActiveDayIndex_([-1, -1, 1, 0, 1]), 2);
  assert.equal(firstActiveDayIndex_([-1, 0, -1]), 1);
  assert.equal(firstActiveDayIndex_(['', '', 1]), 2);
})();

(function testFirstActiveDayIndexReturnsMinusOneWhenNoneFound() {
  assert.equal(firstActiveDayIndex_([-1, -1, -1]), -1);
  assert.equal(firstActiveDayIndex_([]), -1);
  assert.equal(firstActiveDayIndex_(['', '']), -1);
})();

// ── computeRawScoreFromDayValues_ / sumBonusPillValues_ (F3Go30-h8tt) ───────
// The caller (handleCheckinDashboard_) only ever passes an already-cutoff-limited dayValues
// array (days at/before today) — these two just count/sum what they're handed. The cutoff
// itself is reportedDayCols'/reportedCutoff's job, covered by the future-dated-entry
// integration test in this file.
(function testComputeRawScoreFromDayValuesCountsOnlyOnes() {
  assert.equal(computeRawScoreFromDayValues_([1, 1, 0, 1]), 3);
  assert.equal(computeRawScoreFromDayValues_([0, -1, '']), 0);
  assert.equal(computeRawScoreFromDayValues_([]), 0);
  assert.equal(computeRawScoreFromDayValues_(undefined), 0);
})();

(function testSumBonusPillValuesSumsAllTypes() {
  assert.equal(sumBonusPillValues_({ fe: 3, q: 2, ins: 1, eh: 0 }), 6);
  assert.equal(sumBonusPillValues_({}), 0);
  assert.equal(sumBonusPillValues_(null), 0);
  assert.equal(sumBonusPillValues_(undefined), 0);
})();

// ── buildDashboardPaxRow_ scorePct: per-PAX denominator (F3Go30-nhge.1) ─────
(function testBuildDashboardPaxRowScorePctAnchoredAtMidMonthJoin() {
  // PAX joined on day 3 (idx 2): days 0-1 are '' (not yet enrolled), day 2 is the first real
  // check-in. Denominator is currentDay(4) - firstActiveIdx(2) = 2, not currentDay(4).
  var row = buildDashboardPaxRow_('Mid Joiner', 'Crucible', 2, 2, 2, ['', '', 1, 1], 30, 4);
  assert.equal(row.scorePct, 100); // score 2 / denom 2 == 100%, not 2/4 == 50%
})();

(function testBuildDashboardPaxRowScorePctUnchangedForDayOneJoiner() {
  // PAX active since day 0 — firstActiveIdx is 0, so denom === currentDay, same as before.
  var row = buildDashboardPaxRow_('Day One', 'Crucible', 3, 3, 3, [1, 1, 1, 0], 30, 4);
  assert.equal(row.scorePct, Math.round((3 / 4) * 100));
})();

(function testBuildDashboardPaxRowScorePctFallsBackWhenNoActiveDay() {
  // No 1/0 found at all (denom -1 -> denom 0 case) keeps the existing score>=0?100:0 fallback.
  var row = buildDashboardPaxRow_('Never Checked In', 'Crucible', 0, 0, 0, ['', '', '', ''], 30, 4);
  assert.equal(row.scorePct, 100);
})();

// ── buildDashboardPaxRow_ scorePct: anchor-through-today denominator (F3Go30-nhge.2) ───────
// Exercises the 8 cases from the parent bug's (F3Go30-nhge) AC, using a 30-day month (indices
// 0..29, idx 29 = today). Cases 2 and 5 assert what the shipped nhge.1 implementation actually
// does, which diverges from the parent bug's literal AC text (no blank-today denom adjustment;
// firstActiveDayIndex_ ignores leading -1 entirely rather than anchoring on it). Per nhge.2
// resolution, nhge.1's simpler shipped behavior was kept rather than reopened/rewritten to
// match the older design — these tests lock in the real behavior, not the aspirational one.
(function testScorePctCanonicalJoinerPerfectIncludingToday() {
  // Case 1: joined day 10 (idx 9), perfect every day through today (idx 29).
  var dayValues = new Array(9).fill('').concat(new Array(21).fill(1));
  var row = buildDashboardPaxRow_('Joiner', 'Crucible', 21, 21, 21, dayValues, 30, 30);
  assert.equal(row.scorePct, 100);
})();

(function testScorePctJoinerPerfectThroughYesterdayBlankToday() {
  // Case 2 (deviates from parent AC's literal "100%"): joined day 10, perfect through
  // yesterday, hasn't checked in yet today (idx 29 blank). The shipped denom has no blank-
  // today adjustment, so today's still-blank cell stays in the denominator -> <100%.
  var dayValues = new Array(9).fill('').concat(new Array(20).fill(1)).concat(['']);
  var row = buildDashboardPaxRow_('Joiner', 'Crucible', 20, 20, 20, dayValues, 30, 30);
  assert.equal(row.scorePct, Math.round((20 / 21) * 100)); // 95, not 100
})();

(function testScorePctActivePaxBlankYesterdayCheckedInToday() {
  // Case 3: active since day 1, blank yesterday (idx 28, not yet marked missed), checked in
  // today (idx 29). Blank yesterday stays in the denominator without adding to the numerator.
  var dayValues = new Array(28).fill(1).concat(['', 1]);
  var row = buildDashboardPaxRow_('Active', 'Crucible', 29, 29, 1, dayValues, 30, 30);
  assert.equal(row.scorePct, Math.round((29 / 30) * 100));
  assert.ok(row.scorePct < 100);
})();

(function testScorePctJoinedTodayCheckedInToday() {
  // Case 4: joined today (idx 29 is the only non-blank cell) -> denom 1, pre-join yesterday
  // (and every earlier day) excluded entirely.
  var dayValues = new Array(29).fill('').concat([1]);
  var row = buildDashboardPaxRow_('Brand New', 'Crucible', 1, 1, 1, dayValues, 30, 30);
  assert.equal(row.scorePct, 100);
})();

(function testScorePctEnrolledSlackerLeadingAbsences() {
  // Case 5 (deviates from parent AC's literal "<100%, penalized"): enrolled since day 1 with
  // 3 leading -1 (no-show) days, then perfect. firstActiveDayIndex_ ignores -1 entirely and
  // anchors at the first 1/0 (idx 3), so the leading -1's fall OUTSIDE the window and are NOT
  // penalized under the shipped behavior.
  var dayValues = [-1, -1, -1].concat(new Array(27).fill(1));
  var row = buildDashboardPaxRow_('Slacker', 'Crucible', 27, 27, 27, dayValues, 30, 30);
  assert.equal(row.scorePct, 100);
})();

(function testScorePctNoRecordedDaysFallback() {
  // Case 6: no recorded days at all -> firstActiveIdx -1 -> denom 0 -> existing fallback.
  var dayValues = new Array(30).fill('');
  var row = buildDashboardPaxRow_('Ghost', 'Crucible', 0, 0, 0, dayValues, 30, 30);
  assert.equal(row.scorePct, 100);
})();

(function testScorePctFullMonthPaxUnchangedFromOldFormula() {
  // Case 7: no leading blanks, active since day 1, mix of hits/misses -> denom === currentDay,
  // matching the pre-nhge score/currentDay formula exactly (no regression for this case).
  var dayValues = new Array(25).fill(1).concat(new Array(5).fill(0));
  var row = buildDashboardPaxRow_('Veteran', 'Crucible', 25, 25, 0, dayValues, 30, 30);
  assert.equal(row.scorePct, Math.round((25 / 30) * 100));
})();

(function testScorePctChangeDoesNotAffectOtherFields() {
  // Case 8: streak/maxStreak30/rollingAverage/daySegments are computed independently of the
  // scorePct/anchor logic -- guard that the anchor computation only changes scorePct.
  var dayValues = new Array(9).fill('').concat(new Array(21).fill(1));
  var row = buildDashboardPaxRow_('Joiner', 'Crucible', 21, 21, 21, dayValues, 30, 30);
  assert.equal(row.streak, 21);
  assert.equal(row.maxStreak30, 21);
  assert.deepEqual(row.daySegments, new Array(9).fill('pending').concat(new Array(21).fill('done')));
  assert.equal(row.rollingAverage.length, dayValues.length);
})();

// ── buildDaySegments_ ──────────────────────────────────────────────────────
(function testBuildDaySegments() {
  // Reported days map to their outcome; days beyond what's been reported (future days, or a
  // total-days count longer than what's been read so far) are 'upcoming'.
  assert.deepEqual(
    buildDaySegments_([1, 0, -1], 5),
    ['done', 'missed', 'absent', 'upcoming', 'upcoming']
  );
  // A blank cell within the reported range (e.g. today's own cell before check-in) is
  // 'pending' — distinct from 'absent' (an explicit −1) and 'upcoming' (day hasn't arrived).
  assert.deepEqual(buildDaySegments_([1, ''], 3), ['done', 'pending', 'upcoming']);
  assert.deepEqual(buildDaySegments_([], 2), ['upcoming', 'upcoming']);
})();

// ── buildRollingAverage_ ───────────────────────────────────────────────────
(function testBuildRollingAverage() {
  var raw = [1, 1, 1, 0, -1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
  var series = buildRollingAverage_(raw, 7);
  assert.equal(series.length, raw.length);
  assert.equal(series[0], 1);
  assert.equal(series[3], 0.75); // window [1,1,1,0]
  assert.ok(Math.abs(series[4] - 0.4) < 1e-9); // window [1,1,1,0,-1]
  assert.equal(series[17], 1); // last 7 days all 1s

  // Blank cells (not-yet-reported) within the window are excluded from the average, not
  // treated as 0.
  var withBlank = [1, '', 0];
  var series2 = buildRollingAverage_(withBlank, 2);
  assert.equal(series2[0], 1);
  assert.equal(series2[1], 1); // window [1, ''] -> only 1 counts
  assert.equal(series2[2], 0); // window ['', 0] -> only 0 counts
})();

// F3Go30-7p61: values are rounded to 3 decimals before they are serialized — the client renders
// them into an SVG polyline where nothing past ~2 decimals is visible, while a raw IEEE double
// costs ~19 JSON bytes per point, on every roster row, on every dashboard load.
(function testBuildRollingAverageRoundsToThreeDecimals() {
  assert.equal(buildRollingAverage_([1, 1, 0], 3)[2], 0.667);   // 2/3, not 0.6666666666666666
  assert.equal(buildRollingAverage_([1, 0, -1, 1, 1, 1, 1], 7)[6], 0.571); // 4/7
  buildRollingAverage_([1, 0, -1, 1, 1, 1, 1, 0, -1, 1], 7).forEach(function(v) {
    assert.equal(v, Math.round(v * 1000) / 1000, 'no value may carry more than 3 decimals');
    assert.equal(typeof v, 'number', 'stays a plain number for installed clients');
  });
  // Exact values that already fit in 3 decimals are unchanged, not perturbed by the round-trip.
  assert.deepEqual(buildRollingAverage_([1, 1, 1, 0], 4), [1, 1, 1, 0.75]);
})();

// ── buildDashboardPaxRow_ rollingAverage (F3Go30-uz9e.1) ────────────────────
// rollingAverage must be sourced from historyValues (spans the month boundary), the same way
// maxStreak30 already is (F3Go30-5uk2) — not from dayValues (this month only), which is what
// produced the truncated 1-3-point chart for early-month teammate/board rows.
(function testBuildDashboardPaxRowRollingAverageCrossesMonthBoundary() {
  // Day 2 of a new month: dayValues alone would only average [1, 0] (window of 2). historyValues
  // carries 5 trailing days from last month ahead of that, so it should be a true 7-day window.
  var dayValues = [1, 0]; // first 2 days of the new month
  var historyValues = [1, 1, 1, 1, 1].concat(dayValues); // last 5 days of prior month + this month
  var row = buildDashboardPaxRow_('Anchor', 'Crucible', 0.5, 5, 2, dayValues, 2, 2, null, historyValues);
  assert.equal(row.rollingAverage.length, dayValues.length); // aligned to dayValues, not historyValues
  // Day 1: window = last 5 prior + day1 = [1,1,1,1,1,1] -> 1
  assert.equal(row.rollingAverage[0], 1);
  // Day 2: window = last 5 prior + day1 + day2 = [1,1,1,1,1,1,0] (7 days) -> 6/7
  assert.ok(Math.abs(row.rollingAverage[1] - 6 / 7) <= 5e-4); // 3-decimal rounding (F3Go30-7p61)
})();

(function testBuildDashboardPaxRowRollingAverageFallsBackToDayValuesWithoutHistory() {
  // A caller that doesn't pass historyValues (e.g. exercising this function directly) — matches
  // plain buildRollingAverage_(dayValues, ...), same fallback maxStreak30 already has.
  var dayValues = [1, 0, 1];
  var row = buildDashboardPaxRow_('Anchor', 'Crucible', 0.5, 5, 2, dayValues, 3, 3, null, undefined);
  assert.deepEqual(row.rollingAverage, buildRollingAverage_(dayValues, 7)); // ROLLING_AVERAGE_WINDOW_DAYS_
})();

// ── buildDashboardPaxRow_ rollingAverage: stop at pending trailing days (F3Go30-3uvp) ───────
// buildRollingAverage_ used to compute a value for every index in dayValues, including trailing
// blank (not-yet-reported) days — as the window slid past them, an older real value aged out
// with zero new check-in activity, making the line visibly rise on no data.
(function testLastReportedDayCountTrimsTrailingPendingOnly() {
  assert.equal(lastReportedDayCount_([1, 0, 1, 1, 1, 1, 0, '', '']), 7);
  assert.equal(lastReportedDayCount_([1, 0, 1]), 3); // no trailing blanks -> unchanged
  assert.equal(lastReportedDayCount_(['', '', 1]), 3); // leading blanks don't count as trailing
  assert.equal(lastReportedDayCount_(['', '']), 0);
  assert.equal(lastReportedDayCount_([]), 0);
})();

(function testBuildDashboardPaxRowRollingAverageStopsAtLastReportedDay() {
  // Regression for the example in F3Go30-3uvp: [1,0,1,1,1,1,0,'',''] must not produce a
  // rollingAverage entry for either trailing blank day.
  var dayValues = [1, 0, 1, 1, 1, 1, 0, '', ''];
  var row = buildDashboardPaxRow_('Pending Tail', 'Crucible', 6, 6, 1, dayValues, 9, 9);
  assert.equal(row.rollingAverage.length, 7, 'no entry for either pending trailing day');
  assert.deepEqual(row.rollingAverage, buildRollingAverage_(dayValues, 7).slice(0, 7));
  // daySegments still marks the trailing days 'pending' — only rollingAverage stops early.
  assert.equal(row.daySegments[7], 'pending');
  assert.equal(row.daySegments[8], 'pending');
})();

// Every row (not just the viewer) now carries priorMonthDayValues, sourced from the same
// historyValues rolling window — this is what lets the client-side pax-detail popup pad a
// teammate's chart display window across a month boundary (renderPaxDetail_), mirroring what
// the viewer's own chart already did before this fix.
(function testBuildDashboardPaxRowPriorMonthDayValuesPopulatedForAnyRow() {
  var dayValues = [1, 0];
  var historyValues = [1, 1, 1, 1, 1].concat(dayValues);
  var row = buildDashboardPaxRow_('Anchor', 'Crucible', 0.5, 5, 2, dayValues, 2, 2, null, historyValues);
  assert.deepEqual(row.priorMonthDayValues, [1, 1, 1, 1, 1]);
})();

(function testBuildDashboardPaxRowPriorMonthDayValuesEmptyWithoutHistory() {
  var dayValues = [1, 0, 1];
  var row = buildDashboardPaxRow_('Anchor', 'Crucible', 0.5, 5, 2, dayValues, 3, 3, null, undefined);
  assert.deepEqual(row.priorMonthDayValues, []);
})();

// F3Go30-koqf.2: the Config `Celebrations` switch — off unless the row says on.
(function testCheckinClientConfigCelebrationsSwitch() {
  [[[], false], [[['Celebrations', '', '']], false], [[['Celebrations', ' ON ', '']], true], [[['Celebrations', 'off', '']], false]].forEach(function(c) {
    global.openConfigSheet = function() { return makeFakeConfigSheet_test_(c[0]); };
    assert.equal(checkinClientConfig_dw_({}, null).celebrations, c[1], JSON.stringify(c[0]));
  });
  delete global.openConfigSheet;
})();

// ── getCachedTrackerLayoutOnly_ ──────────────────────────────────────────
// This is the fast-path check getPriorMonthTailValues_ uses to decide whether it can skip
// SpreadsheetApp.openById entirely on a repeat view of a prior month's tracker.
(function testGetCachedTrackerLayoutOnlyMiss() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  assert.equal(getCachedTrackerLayoutOnly_('no-such-sheet'), null);
})();

(function testGetCachedTrackerLayoutOnlyHit() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var row2 = ['', 1, 2];
  var row3 = ['F3 Name', new Date(2026, 5, 1), 'Bonus'];
  fakeScriptCache_.put(trackerLayoutCacheKey_('sheetA'), JSON.stringify({
    row2: row2, row3: serializeRow3ForCache_(row3),
  }));

  var layout = getCachedTrackerLayoutOnly_('sheetA');
  assert.deepEqual(layout.row2, row2);
  assert.equal(layout.row3[0], 'F3 Name');
  assert.ok(layout.row3[1] instanceof Date);
  assert.equal(layout.row3[1].getTime(), row3[1].getTime());
})();

(function testGetCachedTrackerLayoutOnlyCorruptEntryIsTreatedAsMiss() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  fakeScriptCache_.put(trackerLayoutCacheKey_('sheetB'), 'not json');
  assert.equal(getCachedTrackerLayoutOnly_('sheetB'), null);
})();

(function testGetCachedTrackerLayoutOnlyIsSheetIdScoped() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  fakeScriptCache_.put(trackerLayoutCacheKey_('sheetA'), JSON.stringify({ row2: ['x'], row3: ['y'] }));
  assert.equal(getCachedTrackerLayoutOnly_('sheetC'), null);
})();

// ── serializeSheetValuesForCache_ / deserializeSheetValuesFromCache_ ─────
(function testSerializeSheetValuesRoundTripsDatesAndPlainValues() {
  var values = [
    ['Little John', 'Crucible', new Date(2026, 6, 1), 1],
    ['Crazy Ivan', '', '', 0],
  ];
  var restored = deserializeSheetValuesFromCache_(JSON.parse(JSON.stringify(serializeSheetValuesForCache_(values))));
  assert.equal(restored[0][0], 'Little John');
  assert.ok(restored[0][2] instanceof Date);
  assert.equal(restored[0][2].getTime(), values[0][2].getTime());
  assert.equal(restored[1][2], '');
  assert.equal(restored[1][3], 0);
})();

// ── getCachedSheetValuesOnly_ / setCachedSheetValues_ / invalidateFullRosterCache_ ──
// Backs resolveCheckinIdentityFull_'s Responses/Tracker full-range reads — see that function's
// doc for why an uncached read here was the dashboard's actual bottleneck ("should be cached,
// nothing's touched it in days" turned out to mean "there is no cache for this path at all").
(function testGetCachedSheetValuesOnlyMissThenHitAfterSet() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var key = trackerValuesCacheKey_('sheet-roster');
  assert.equal(getCachedSheetValuesOnly_(key), null);

  var values = [['Little John', 'Crucible', 1, 0, '']];
  setCachedSheetValues_(key, values);
  assert.deepEqual(getCachedSheetValuesOnly_(key), values);
})();

(function testGetCachedSheetValuesOnlyCorruptEntryIsTreatedAsMiss() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  fakeScriptCache_.put(responsesValuesCacheKey_('sheet-corrupt'), 'not json');
  assert.equal(getCachedSheetValuesOnly_(responsesValuesCacheKey_('sheet-corrupt')), null);
})();

(function testTrackerAndResponsesValuesCacheKeysAreDistinctAndSheetScoped() {
  assert.notEqual(trackerValuesCacheKey_('sheetA'), responsesValuesCacheKey_('sheetA'));
  assert.notEqual(trackerValuesCacheKey_('sheetA'), trackerValuesCacheKey_('sheetB'));
})();

(function testInvalidateFullRosterCacheClearsBothKeysForItsSheetOnly() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  setCachedSheetValues_(trackerValuesCacheKey_('sheet-x'), [['a']]);
  setCachedSheetValues_(responsesValuesCacheKey_('sheet-x'), [['b']]);
  setCachedSheetValues_(trackerValuesCacheKey_('sheet-y'), [['untouched']]);

  invalidateFullRosterCache_('sheet-x');

  assert.equal(getCachedSheetValuesOnly_(trackerValuesCacheKey_('sheet-x')), null);
  assert.equal(getCachedSheetValuesOnly_(responsesValuesCacheKey_('sheet-x')), null);
  assert.deepEqual(getCachedSheetValuesOnly_(trackerValuesCacheKey_('sheet-y')), [['untouched']]);
})();

// ── handleCheckinIdentify_ PaxDB fallback (F3Go30-xj1q.1) ──────────────────────────────────
// A PAX known to PaxDB from a prior signup, but absent from the CURRENT month's tracker, gets
// knownPaxNotRegistered:true instead of a dead-end "we couldn't find you" — the client uses
// this to auto-carry them into signup instead of stranding them. No TrackerDB sheet means
// getCurrentAndNextMonths_ resolves no current month, so resolveCheckinIdentity_ misses fast
// (dashboardWebapp.js:597) without needing a full Responses/Tracker fixture — exactly what lets
// this test isolate the new PaxDB-fallback branch on its own.
function makeFakePaxDbSpreadsheet_(paxDbRows) {
  return {
    getSheetByName: function(name) {
      if (name === 'PaxDB') {
        return { getDataRange: function() { return { getValues: function() { return paxDbRows; } }; } };
      }
      return null; // no TrackerDB -> months.current undefined -> resolveCheckinIdentity_ misses fast
    },
  };
}

var PAXDB_HEADERS_ = ['F3 Name', 'Email', 'SheetId', 'Team', 'WHO', 'WHAT', 'HOW', 'Team Type', 'Other Team', 'Phone', 'NAG Email'];

(function testHandleCheckinIdentifyPaxDbHitReturnsKnownPaxNotRegistered() {
  var fakeSpreadsheet = makeFakePaxDbSpreadsheet_([
    PAXDB_HEADERS_,
    ['LateSignupTest', 'latesignup@example.com', 'sheet-prior', 'Crucible', 'w', 'wh', 'ho', 'ao', '', '', ''],
  ]);
  var res = handleCheckinIdentify_(fakeSpreadsheet, { f3Name: 'LateSignupTest', email: 'latesignup@example.com' });
  assert.equal(res.matched, false);
  assert.equal(res.knownPaxNotRegistered, true);
  assert.equal(res.f3Name, 'LateSignupTest');
  assert.equal(res.email, 'latesignup@example.com');
  assert.equal(res.tokenInvalid, false);
  // No team/who/what/how leaked — signup re-fetches its own prefill (see the plan's Stage 2 note).
  assert.equal(res.team, undefined);
  assert.equal(res.who, undefined);
})();

(function testHandleCheckinIdentifyPaxDbMissLeavesMatchedFalseUnchanged() {
  var fakeSpreadsheet = makeFakePaxDbSpreadsheet_([PAXDB_HEADERS_]); // header only, no rows
  var res = handleCheckinIdentify_(fakeSpreadsheet, { f3Name: 'TrulyUnknown', email: 'unknown@example.com' });
  assert.equal(res.matched, false);
  assert.equal(res.knownPaxNotRegistered, undefined);
  assert.equal(res.f3Name, undefined);
})();

(function testHandleCheckinIdentifyPaxDbFallbackRequiresExactBothFieldsMatch() {
  // Anti-enumeration: a name-only or email-only match must not trigger the fallback — only an
  // EXACT match on both fields (findPaxDbMatch_'s existing rule, reused as-is here).
  var fakeSpreadsheet = makeFakePaxDbSpreadsheet_([
    PAXDB_HEADERS_,
    ['LateSignupTest', 'latesignup@example.com', 'sheet-prior', 'Crucible', 'w', 'wh', 'ho', 'ao', '', '', ''],
  ]);
  var nameOnly = handleCheckinIdentify_(fakeSpreadsheet, { f3Name: 'LateSignupTest', email: 'someone-else@example.com' });
  assert.equal(nameOnly.knownPaxNotRegistered, undefined);
  var emailOnly = handleCheckinIdentify_(fakeSpreadsheet, { f3Name: 'NotLateSignupTest', email: 'latesignup@example.com' });
  assert.equal(emailOnly.knownPaxNotRegistered, undefined);
})();

(function testHandleCheckinIdentifyTokenInvalidNeverConsultsPaxDb() {
  // The tokenInvalid branch (untrusted client-decoded f3Name/email) must never reach the PaxDB
  // fallback — that would turn it into a name+email enumeration oracle. A malformed token
  // (verifyIdentityToken_ returns null before ever needing a real signing key) exercises this.
  var paxDbCalled = false;
  var fakeSpreadsheet = {
    getSheetByName: function(name) {
      if (name === 'PaxDB') paxDbCalled = true;
      return null;
    },
  };
  var res = handleCheckinIdentify_(fakeSpreadsheet, { token: 'not-a-real-token', f3Name: 'LateSignupTest', email: 'latesignup@example.com' });
  assert.equal(res.matched, false);
  assert.equal(res.tokenInvalid, true);
  assert.equal(res.knownPaxNotRegistered, undefined);
  assert.equal(paxDbCalled, false);
})();

// F3Go30-ez8v: tail-of-month case — a PAX who signed up for NEXT month (not current) gets
// knownPaxNextMonthRegistered:true instead of being silently carried into a signup wizard
// defaulted to the current month with no acknowledgement of what they already did.
var LINKS_HEADERS_TEST_ = ['Date Modified', 'StartDate', 'SpreadsheetName', 'TrackerURL', 'SheetId'];
function linksRow_(sheetId, startDateIso) {
  var row = new Array(LINKS_HEADERS_TEST_.length).fill('');
  row[LINKS_HEADERS_TEST_.indexOf('StartDate')] = startDateIso;
  row[LINKS_HEADERS_TEST_.indexOf('SheetId')] = sheetId;
  row[LINKS_HEADERS_TEST_.indexOf('TrackerURL')] = 'https://x/' + sheetId;
  return row;
}
var EMPTY_RESPONSES_HEADERS_TEST_ = [
  'Timestamp', 'Email Address', 'Are you currently participating in Go30?', 'F3 Name',
  'Team type', 'Team', 'Goal or other team name', 'WHO do you ultimately want to become?',
  'WHAT is your Go30 Challenge?', 'HOW are you going to be successful this month?',
  'Cell Phone Number', 'NAG email?', 'Constructive Comments',
];
function makeFakeEmptyResponsesSheet_() {
  return {
    getRange: function(row) { return { getValues: function() { return row === 1 ? [EMPTY_RESPONSES_HEADERS_TEST_] : []; } }; },
    getLastRow: function() { return 1; },
    getLastColumn: function() { return EMPTY_RESPONSES_HEADERS_TEST_.length; },
  };
}
function makeFakeCrossMonthSpreadsheet_(paxDbRows) {
  return {
    getSheetByName: function(name) {
      if (name === 'TrackerDB') {
        return makeFakeDataRangeSheet_test_([
          LINKS_HEADERS_TEST_,
          linksRow_('sheet-jul', new Date(2026, 6, 1)),
          linksRow_('sheet-aug', new Date(2026, 7, 1)),
        ]);
      }
      if (name === 'PaxDB') return makeFakeDataRangeSheet_test_([PAXDB_HEADERS_].concat(paxDbRows));
      return null;
    },
  };
}
function makeFakeDataRangeSheet_test_(rows) {
  return { getDataRange: function() { return { getValues: function() { return rows; } }; } };
}

(function testHandleCheckinIdentifyFlagsNextMonthAlreadyRegistered() {
  global.SpreadsheetApp = { openById: function() { return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeEmptyResponsesSheet_() : null; } }; } };
  // The module-level resolveContextDate_ stub (top of file) ignores payload.contextDate and
  // always returns real "now" — fine for tests that don't care, but this one needs "current
  // month" pinned to July (fixture only has a July/August TrackerDB) regardless of what day this
  // suite happens to run on, so it must honor the override explicitly like the date-nav tests
  // below do.
  global.resolveContextDate_ = function(spreadsheet, contextDateOverride) {
    return contextDateOverride ? new Date(contextDateOverride) : new Date();
  };
  var fakeSpreadsheet = makeFakeCrossMonthSpreadsheet_([
    ['LateSignupTest', 'latesignup@example.com', 'sheet-aug', 'Crucible', 'w', 'wh', 'ho', 'ao', '', '', ''],
  ]);
  var res = handleCheckinIdentify_(fakeSpreadsheet, {
    f3Name: 'LateSignupTest', email: 'latesignup@example.com', contextDate: '2026-07-15',
  });
  assert.equal(res.matched, false);
  assert.equal(res.knownPaxNotRegistered, true);
  assert.equal(res.knownPaxNextMonthRegistered, true);
  assert.ok(res.currentMonthLabel);
  assert.ok(res.nextMonthLabel);
  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

(function testHandleCheckinIdentifyDoesNotFlagWhenNotRegisteredForNextMonthEither() {
  global.SpreadsheetApp = { openById: function() { return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeEmptyResponsesSheet_() : null; } }; } };
  // PaxDB row exists but for neither the current (July) nor next (August) month — e.g. a stale
  // prior-month record. This must NOT trip knownPaxNextMonthRegistered.
  var fakeSpreadsheet = makeFakeCrossMonthSpreadsheet_([
    ['LateSignupTest', 'latesignup@example.com', 'sheet-jun', 'Crucible', 'w', 'wh', 'ho', 'ao', '', '', ''],
  ]);
  var res = handleCheckinIdentify_(fakeSpreadsheet, {
    f3Name: 'LateSignupTest', email: 'latesignup@example.com', contextDate: '2026-07-15',
  });
  assert.equal(res.knownPaxNotRegistered, true);
  assert.equal(res.knownPaxNextMonthRegistered, false);
  delete global.SpreadsheetApp;
})();

console.log('test_dashboard_webapp.js: PaxDB-fallback assertions passed');

// ── checkNextMonthRegistration_'s nudge-window gate (F3Go30 hardening work 2026-07) ─────────
// Don't push a PAX to sign up for next month more than NEXT_MONTH_SIGNUP_NUDGE_WINDOW_DAYS_ (3)
// days before it starts — showing up 3 weeks early reads as noise, not a helpful reminder.
(function testCheckNextMonthRegistrationSkipsWhenFarInAdvance() {
  var farFuture = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000); // 20 days out
  // No SpreadsheetApp global at all — if the date gate doesn't short-circuit before ever
  // opening a spreadsheet, this throws a ReferenceError and fails loudly rather than silently.
  var result = checkNextMonthRegistration_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: farFuture } }, 'Anchor');
  assert.equal(result, null);
})();

(function testCheckNextMonthRegistrationProceedsWithinWindow() {
  // F3Go30-nclp: resolveNextMonthRegistrationStatus_dw_ is now memoized per (sheetId, f3Name) for
  // one execution — several blocks below reuse 'sheet-next'/'Anchor' with different fake
  // SpreadsheetApp fixtures and different expected results, so each must start from a clean memo.
  resetNextMonthRegistrationStatusMemo_();
  var soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000); // 2 days out — inside the window
  var responsesHeaders = [
    'Timestamp', 'Email Address', 'Are you currently participating in Go30?', 'F3 Name',
    'Team type', 'Team', 'Goal or other team name', 'WHO do you ultimately want to become?',
    'WHAT is your Go30 Challenge?', 'HOW are you going to be successful this month?',
    'Cell Phone Number', 'NAG email?', 'Constructive Comments',
  ];
  var fakeResponsesSheet = {
    getRange: function(row, col, numRows, numCols) {
      if (row === 1) return { getValues: function() { return [responsesHeaders]; } };
      return { getValues: function() { return []; } };
    },
    getLastRow: function() { return 1; }, // header only — this PAX has no row yet
    getLastColumn: function() { return responsesHeaders.length; },
  };
  global.SpreadsheetApp = {
    openById: function() { return { getSheetByName: function(name) { return name === 'Responses' ? fakeResponsesSheet : null; } }; },
  };
  var result = checkNextMonthRegistration_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: soon } }, 'Anchor');
  assert.deepEqual(result, { registered: false, monthLabel: 'August 2026' });
  delete global.SpreadsheetApp;
})();

console.log('test_dashboard_webapp.js: nudge-window assertions passed');

// ── resolveSignupReminder_dw_ (F3Go30-xyvs: SignupReminder popup) ────────────────────────────
// Shares checkNextMonthRegistration_'s underlying Responses lookup (resolveNextMonthRegistrationStatus_dw_)
// and, since F3Go30-8eoh, its own day-window gate — SIGNUP_REMINDER_POPUP_WINDOW_DAYS_ (5), wider
// than the inline nudge's 3 but no longer "the whole month". A popup that opens over the dashboard
// three weeks early reads as noise; the two windows stay separate constants on purpose.
function makeFakeResponsesSheetWithF3Names_(names) {
  var rows = names.map(function(name) {
    var row = new Array(EMPTY_RESPONSES_HEADERS_TEST_.length).fill('');
    row[3] = name; // F3 Name column, per EMPTY_RESPONSES_HEADERS_TEST_'s layout
    return row;
  });
  return {
    getRange: function(row) {
      if (row === 1) return { getValues: function() { return [EMPTY_RESPONSES_HEADERS_TEST_]; } };
      return { getValues: function() { return rows; } };
    },
    getLastRow: function() { return 1 + rows.length; },
    getLastColumn: function() { return EMPTY_RESPONSES_HEADERS_TEST_.length; },
  };
}

(function testResolveSignupReminderReturnsNullWithNoNextMonthTracker() {
  resetNextMonthRegistrationStatusMemo_();
  // No SpreadsheetApp global at all — if the !months.next guard doesn't short-circuit, this
  // throws a ReferenceError and fails loudly rather than silently.
  assert.equal(resolveSignupReminder_dw_({ next: null }, 'Anchor'), null);
  assert.equal(resolveSignupReminder_dw_(null, 'Anchor'), null);
})();

(function testResolveSignupReminderSkipsWhenFarInAdvance() {
  resetNextMonthRegistrationStatusMemo_();
  var farFuture = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000); // 20 days out
  // No SpreadsheetApp global at all — if the date gate doesn't short-circuit before ever opening
  // a spreadsheet, this throws a ReferenceError and fails loudly rather than silently.
  var result = resolveSignupReminder_dw_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: farFuture } }, 'Anchor');
  assert.equal(result, null, 'F3Go30-8eoh: the popup must not open more than 5 days before the month starts');
})();

(function testResolveSignupReminderFiresInsideItsOwnWiderWindow() {
  resetNextMonthRegistrationStatusMemo_();
  // 4 days out — outside checkNextMonthRegistration_'s 3-day inline-nudge window, inside the
  // popup's own 5-day one. This is the gap the two separate constants exist to express.
  var soon = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
  global.SpreadsheetApp = {
    openById: function() { return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeEmptyResponsesSheet_() : null; } }; },
  };
  var result = resolveSignupReminder_dw_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: soon } }, 'Anchor');
  assert.deepEqual(result, { monthLabel: 'August 2026', signUpDefault: false },
    'F3Go30-qy0m: 4 days out is popup-only AND still "Remind me later" by default');
  assert.equal(checkNextMonthRegistration_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: soon } }, 'Anchor'), null,
    'the inline nudge keeps its narrower 3-day window — 4 days out is popup-only');
  delete global.SpreadsheetApp;
})();

// ── annotateNextMonthSignedUp_dw_ (F3Go30-iy5p: signed-up-for-next-month icon) ───────────────
(function testAnnotateNextMonthSignedUpFlagsRosterRows() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var opens = 0;
  global.SpreadsheetApp = {
    openById: function(id) { opens++; assert.equal(id, 'sheet-next'); return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeResponsesSheetWithF3Names_(['anchor', ' Slaw ', '']) : null; } }; },
  };
  var rows = [{ name: 'Anchor' }, { name: 'Slaw' }, { name: 'Brisket' }];
  var months = { current: { sheetId: 'sheet-cur' }, next: { sheetId: 'sheet-next', label: 'August 2026' } };
  annotateNextMonthSignedUp_dw_(rows, months, 'sheet-cur');
  assert.deepEqual(rows.map(function(r) { return r.nextMonthSignedUp; }), [true, true, false]);
  assert.equal(opens, 1, 'one Responses read for the whole roster, not one per PAX');

  // F3Go30-iy5p: cached — a second dashboard load opens no spreadsheet at all...
  var again = [{ name: 'Anchor' }, { name: 'Brisket' }];
  annotateNextMonthSignedUp_dw_(again, months, 'sheet-cur');
  assert.deepEqual(again.map(function(r) { return r.nextMonthSignedUp; }), [true, false]);
  assert.equal(opens, 1, 'a warm Responses cache means zero spreadsheet opens');
  // ...until a signup write invalidates the shared Responses cache (write-through), then it re-reads.
  invalidateFullRosterCache_('sheet-next');
  annotateNextMonthSignedUp_dw_(again, months, 'sheet-cur');
  assert.equal(opens, 2, 'a signup write must invalidate the cached list so the new signup shows');
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  opens = 1;

  // Not the real current month (date-nav into the past) or no next-month tracker: no flag at all.
  var other = [{ name: 'Anchor' }];
  annotateNextMonthSignedUp_dw_(other, months, 'sheet-older');
  annotateNextMonthSignedUp_dw_(other, { current: months.current, next: null }, 'sheet-cur');
  annotateNextMonthSignedUp_dw_(other, null, 'sheet-cur');
  assert.ok(!('nextMonthSignedUp' in other[0]), 'no flag unless viewing the current month with a next-month tracker');
  assert.equal(opens, 1);

  // A read failure must never break the dashboard: rows are left unflagged.
  global.SpreadsheetApp = { openById: function() { throw new Error('boom'); } };
  var failed = [{ name: 'Anchor' }];
  annotateNextMonthSignedUp_dw_(failed, months, 'sheet-cur');
  assert.ok(!('nextMonthSignedUp' in failed[0]));
  delete global.SpreadsheetApp;
})();

(function testResolveSignupReminderMakesSignUpTheDefaultInTheFinalTwoDays() {
  // F3Go30-qy0m: inside SIGNUP_REMINDER_SIGNUP_DEFAULT_DAYS_ (2) of month-end the popup's default
  // action flips from "Remind me later" to "Sign Up" — the window itself stays 5 days.
  global.SpreadsheetApp = {
    openById: function() { return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeEmptyResponsesSheet_() : null; } }; },
  };
  [[1.5, true], [2, true], [2.5, false], [4, false]].forEach(function(c) {
    resetNextMonthRegistrationStatusMemo_();
    var start = new Date(Date.now() + c[0] * 24 * 60 * 60 * 1000 - 1000);
    var result = resolveSignupReminder_dw_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: start } }, 'Anchor');
    assert.equal(result.signUpDefault, c[1], c[0] + ' days out -> signUpDefault ' + c[1]);
  });
  delete global.SpreadsheetApp;
})();

(function testResolveSignupReminderReturnsNullWhenAlreadyRegistered() {
  resetNextMonthRegistrationStatusMemo_();
  var soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000); // inside the window — so a null here
  // can only mean "already registered", never "gated out by the date window".
  global.SpreadsheetApp = {
    openById: function() { return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeResponsesSheetWithF3Names_(['Anchor']) : null; } }; },
  };
  var result = resolveSignupReminder_dw_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: soon } }, 'Anchor');
  assert.equal(result, null, 'already registered for next month — nothing to remind about');
  delete global.SpreadsheetApp;
})();

(function testResolveSignupReminderReturnsNullWithNoResponsesSheet() {
  resetNextMonthRegistrationStatusMemo_();
  global.SpreadsheetApp = { openById: function() { return { getSheetByName: function() { return null; } }; } };
  var result = resolveSignupReminder_dw_({ next: { sheetId: 'sheet-next', label: 'August 2026', startDate: new Date() } }, 'Anchor');
  assert.equal(result, null);
  delete global.SpreadsheetApp;
})();

// F3Go30-nclp: resolveNextMonthRegistrationStatus_dw_ is memoized per (sheetId, f3Name) for one
// execution — checkNextMonthRegistration_ and resolveSignupReminder_dw_ each call it
// independently (same shape as handleCheckinIdentify_'s own back-to-back calls), and the second
// call for the same (months, f3Name) must be served from the memo, not open the spreadsheet again.
(function testResolveNextMonthRegistrationStatusIsMemoizedPerSheetIdAndF3Name() {
  resetNextMonthRegistrationStatusMemo_();
  var openByIdCalls = 0;
  global.SpreadsheetApp = {
    openById: function() {
      openByIdCalls++;
      return { getSheetByName: function(name) { return name === 'Responses' ? makeFakeEmptyResponsesSheet_() : null; } };
    },
  };
  var months = { next: { sheetId: 'sheet-memo', label: 'September 2026', startDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000) } };

  var fromNudge = checkNextMonthRegistration_(months, 'Anchor');
  var fromReminder = resolveSignupReminder_dw_(months, 'Anchor');

  assert.equal(openByIdCalls, 1, 'the second call for the same (sheetId, f3Name) must be a memo hit, not a second SpreadsheetApp.openById');
  assert.deepEqual(fromNudge, { registered: false, monthLabel: 'September 2026' });
  assert.deepEqual(fromReminder, { monthLabel: 'September 2026', signUpDefault: true });

  // A different f3Name (same sheetId) must NOT be served from the other name's memo entry.
  var thirdCall = resolveNextMonthRegistrationStatus_dw_(months, 'Someone Else');
  assert.equal(openByIdCalls, 2, 'a different f3Name is a fresh lookup, not served from another PAX\'s memo entry');
  assert.equal(thirdCall.registered, false);

  delete global.SpreadsheetApp;
  resetNextMonthRegistrationStatusMemo_();
})();

console.log('test_dashboard_webapp.js: signup reminder assertions passed');

// ── buildMonthGridEntries_ (F3Go30-th22.2, Decision 2) ────────────────────
(function testBuildMonthGridEntriesMapsDayColsToStatuses() {
  var dayCols = [
    { col: 8, date: new Date(2026, 5, 1) },
    { col: 9, date: new Date(2026, 5, 2) },
    { col: 10, date: new Date(2026, 5, 3) },
  ];
  var trackerRow = [];
  trackerRow[8] = 1; trackerRow[9] = 0; trackerRow[10] = '';
  var grid = buildMonthGridEntries_(dayCols, trackerRow);
  assert.deepEqual(grid, [
    { dateIso: '2026-06-01', status: 'done' },
    { dateIso: '2026-06-02', status: 'missed' },
    { dateIso: '2026-06-03', status: 'pending' },
  ]);
})();

(function testBuildMonthGridEntriesHandlesFutureAndAbsentDays() {
  var dayCols = [{ col: 8, date: new Date(2026, 5, 30) }];
  var trackerRow = []; trackerRow[8] = -1;
  assert.deepEqual(buildMonthGridEntries_(dayCols, trackerRow), [{ dateIso: '2026-06-30', status: 'absent' }]);
  assert.deepEqual(buildMonthGridEntries_([], []), []);
})();

// ── isStrictlyPastCalendarDate_ (F3Go30-th22.2, Decision 1 -1 date gate) ──
(function testIsStrictlyPastCalendarDate() {
  var today = new Date(2026, 6, 15, 9, 30); // time-of-day must not matter
  assert.equal(isStrictlyPastCalendarDate_(new Date(2026, 6, 14, 23, 59), today), true);
  assert.equal(isStrictlyPastCalendarDate_(new Date(2026, 6, 15, 0, 0), today), false); // today itself
  assert.equal(isStrictlyPastCalendarDate_(new Date(2026, 6, 16), today), false); // future
})();

// ── validateCheckinSubmitDayValue_ (F3Go30-th22.2, Decision 1 write contract) ──
(function testValidateCheckinSubmitDayValueAcceptsTodayYesterdayLiterals() {
  var r1 = validateCheckinSubmitDayValue_({ day: 'today', value: 1 });
  assert.equal(r1.ok, true);
  assert.equal(r1.explicitDate, null);
  var r2 = validateCheckinSubmitDayValue_({ day: 'yesterday', value: 0 });
  assert.equal(r2.ok, true);
  assert.equal(r2.explicitDate, null);
})();

(function testValidateCheckinSubmitDayValueAcceptsExplicitIsoDate() {
  var r = validateCheckinSubmitDayValue_({ day: '2026-06-15', value: -1 });
  assert.equal(r.ok, true);
  assert.ok(r.explicitDate instanceof Date);
  assert.equal(r.explicitDate.getFullYear(), 2026);
  assert.equal(r.explicitDate.getMonth(), 5);
  assert.equal(r.explicitDate.getDate(), 15);
})();

(function testValidateCheckinSubmitDayValueRejectsMalformedDay() {
  assert.deepEqual(validateCheckinSubmitDayValue_({ day: 'tomorrow', value: 1 }), { ok: false, error: 'invalid_day' });
  assert.deepEqual(validateCheckinSubmitDayValue_({ day: '2026-13-40', value: 1 }), { ok: false, error: 'invalid_day' });
  assert.deepEqual(validateCheckinSubmitDayValue_({ day: '', value: 1 }), { ok: false, error: 'invalid_day' });
})();

(function testValidateCheckinSubmitDayValueAcceptsAllFourValues() {
  [0, 1, null, -1].forEach(function(v) {
    assert.equal(validateCheckinSubmitDayValue_({ day: 'today', value: v }).ok, true);
  });
})();

(function testValidateCheckinSubmitDayValueRejectsOtherValues() {
  assert.deepEqual(validateCheckinSubmitDayValue_({ day: 'today', value: 2 }), { ok: false, error: 'invalid_value' });
  assert.deepEqual(validateCheckinSubmitDayValue_({ day: 'today', value: 'yes' }), { ok: false, error: 'invalid_value' });
  assert.deepEqual(validateCheckinSubmitDayValue_({ day: 'today', value: undefined }), { ok: false, error: 'invalid_value' });
})();

console.log('test_dashboard_webapp.js: month-grid / write-contract assertions passed');

// ── Resolved-context handle: identify → checkin/dashboard fast path (F3Go30-qi26.1) ──────────
// identify returns a lightweight handle (target sheetId, PAX rowIndex, monthKey, canonical F3
// name); checkin/dashboard echo it back and, when it still validates, skip resolveMonths + the
// identity re-lookup and go straight to the known row. A stale handle (row no longer names this
// PAX, missing sheet) transparently falls back to full resolution.

// A fuller in-memory PropertiesService than the getProperty-only stub above — PaxCache's
// setPaxCacheRow_/setPaxCacheRowsBulk_ (called on the handle fast path to keep per-PAX rows warm)
// wrap their writes in try/catch, but back them with a real store so a warmed row round-trips.
//
// F3Go30-45qt: also resets ScriptProperties.js's per-execution whole-store memo every time this
// swaps in a fresh backing store. getPaxRosterIndex_/getPaxCacheRowsBulk_ etc. now read through
// that memo — without this reset here, a later call in THIS test process would keep serving a
// snapshot fetched against a PREVIOUS test's (now-replaced) store object, exactly the staleness
// window the real memo can never have in production (Apps Script re-evaluates it fresh every
// execution; see that file's header). This models that same fresh-execution guarantee for tests.
function installFakePropertiesStore_() {
  var store = {};
  global.PropertiesService = {
    getScriptProperties: function() {
      return {
        getProperty: function(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setProperty: function(k, v) { store[k] = String(v); },
        deleteProperty: function(k) { delete store[k]; },
        getProperties: function() { return Object.assign({}, store); },
        getKeys: function() { return Object.keys(store); },
        setProperties: function(batch) { Object.keys(batch).forEach(function(k) { store[k] = String(batch[k]); }); },
      };
    },
  };
  require('../script/ScriptProperties.js').resetScriptPropertiesSnapshot_();
  return store;
}

// Minimal Tracker sheet: row2 (bonus period numbers), row3 (F3 Name + date/'Bonus' headers), and
// data rows from row 4. setValue/clearContent record what was written so a submit can be asserted,
// AND apply it to the backing rows — a write path that re-reads the row it just wrote
// (F3Go30-xg8f) can only be tested against a sheet whose reads reflect its own writes.
//
// _afterNextRowRead: one-shot hook fired right after the next single-row data read, used to
// simulate a CONCURRENT execution's write landing between this request's read and its own write
// (see the lost-update tests). It receives the backing paxRows so a test can mutate the sheet
// out from under the in-flight request, exactly as a second GAS execution would.
function makeFakeTrackerSheet_(row2, row3, paxRows) {
  var width = [row2, row3].concat(paxRows).reduce(function(m, r) { return Math.max(m, r.length); }, 0);
  var writes = [];
  var sheet = {
    getLastRow: function() { return 3 + paxRows.length; },
    getLastColumn: function() { return width; },
    _fullRangeReadCount: 0,
    _singleRowReadCount: 0,
    _afterNextRowRead: null,
    _paxRows: paxRows,
    getRange: function(row, col, numRows) {
      if (row === 4 && numRows > 1) sheet._fullRangeReadCount++;
      return {
        getValues: function() {
          if (row === 2) return [row2.slice()];
          if (row === 3) return [row3.slice()];
          var out = [];
          for (var i = 0; i < (numRows || 1); i++) out.push((paxRows[row - 4 + i] || []).slice());
          if ((numRows || 1) === 1) {
            sheet._singleRowReadCount++;
            var hook = sheet._afterNextRowRead;
            if (hook) { sheet._afterNextRowRead = null; hook(paxRows); }
          }
          return out;
        },
        setValue: function(v) {
          writes.push({ row: row, col: col, value: v });
          if (paxRows[row - 4]) paxRows[row - 4][col - 1] = v;
        },
        clearContent: function() {
          writes.push({ row: row, col: col, value: null });
          if (paxRows[row - 4]) paxRows[row - 4][col - 1] = '';
        },
      };
    },
    _writes: writes,
  };
  return sheet;
}

function installFakeSpreadsheetById_(bySheetId) {
  global.SpreadsheetApp = {
    openById: function(id) {
      if (!Object.prototype.hasOwnProperty.call(bySheetId, id)) throw new Error('no such spreadsheet: ' + id);
      return bySheetId[id];
    },
    // No-op: the fake sheets apply writes to their backing rows immediately, so there's nothing
    // pending to flush. Present because the post-write cache refresh calls it (PaxCache.js
    // refreshPaxCacheRowFromSheet_ — real GAS needs it for formula recalc to be readable back).
    flush: function() {},
  };
}

// Shared fixture: a July 2026 tracker with two day columns (Jul 1, Jul 2) and two PAX.
function makeHandleFixture_() {
  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score',
    new Date(2026, 6, 1), new Date(2026, 6, 2)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, ''],   // rowIndex 0
    ['Slaw', 'Impala', '', '', '', '', 3, 0.3, 0, 1],         // rowIndex 1
  ];
  var trackerSheet = makeFakeTrackerSheet_(row2, row3, paxRows);
  installFakeSpreadsheetById_({ 'sheet-jul': { getSheetByName: function(n) { return n === 'Tracker' ? trackerSheet : null; } } });
  var monthInfo = { sheetId: 'sheet-jul', trackerUrl: 'https://example/jul', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  return { trackerSheet: trackerSheet, monthInfo: monthInfo };
}

// buildResolvedContextHandle_ / monthInfoFromHandle_ round-trip
(function testHandleRoundTrip() {
  var monthInfo = { sheetId: 'sheet-jul', trackerUrl: 'https://x/jul', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 1, 'Anchor');
  assert.equal(handle.sheetId, 'sheet-jul');
  assert.equal(handle.monthKey, '2026-07');
  assert.equal(handle.startDateIso, '2026-07-01');
  assert.equal(handle.rowIndex, 1);
  assert.equal(handle.f3Name, 'Anchor');
  var back = monthInfoFromHandle_(handle);
  assert.equal(back.sheetId, 'sheet-jul');
  assert.equal(back.label, 'July 2026');
  assert.equal(back.startDate.getFullYear(), 2026);
  assert.equal(back.startDate.getMonth(), 6);
  assert.equal(back.startDate.getDate(), 1);
  // A handle missing the fields needed to be trusted yields null (never a half-built monthInfo).
  assert.equal(monthInfoFromHandle_(null), null);
  assert.equal(monthInfoFromHandle_({ sheetId: 'x' }), null);
})();

// resolveLeanIdentityFromHandle_ — valid handle resolves without any month/Responses lookup
(function testLeanFromHandleValid() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  var identity = resolveLeanIdentityFromHandle_(handle);
  assert.ok(identity, 'valid handle should resolve');
  assert.equal(identity.matched, true);
  assert.equal(identity.fromHandle, true);
  assert.equal(identity.trackerRowIndex, 0);
  assert.equal(identity.trackerRow[0], 'Anchor');
  assert.equal(identity.monthInfo.sheetId, 'sheet-jul');
  delete global.SpreadsheetApp;
})();

// resolveLeanIdentityFromHandle_ — stale rowIndex (row no longer names this PAX) → null (fallback)
(function testLeanFromHandleStaleNameMismatch() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  makeHandleFixture_();
  // rowIndex 1 is 'Slaw', but the handle claims 'Anchor' lives there — a roster edit shifted rows.
  var handle = buildResolvedContextHandle_({ sheetId: 'sheet-jul', label: 'July 2026', startDate: new Date(2026, 6, 1) }, 1, 'Anchor');
  assert.equal(resolveLeanIdentityFromHandle_(handle), null);
  delete global.SpreadsheetApp;
})();

// resolveLeanIdentityFromHandle_ — unopenable sheet / out-of-range row / malformed handle → null
(function testLeanFromHandleInvalidInputs() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  makeHandleFixture_();
  assert.equal(resolveLeanIdentityFromHandle_({ sheetId: 'sheet-gone', startDateIso: '2026-07-01', rowIndex: 0, f3Name: 'Anchor' }), null);
  assert.equal(resolveLeanIdentityFromHandle_({ sheetId: 'sheet-jul', startDateIso: '2026-07-01', rowIndex: 99, f3Name: 'Anchor' }), null);
  assert.equal(resolveLeanIdentityFromHandle_({ sheetId: 'sheet-jul', startDateIso: '2026-07-01', f3Name: 'Anchor' }), null); // no rowIndex
  delete global.SpreadsheetApp;
})();

// handleCheckinSubmit_ with a valid handle writes to the known row WITHOUT resolveMonths — proven
// by giving it a templateSpreadsheet whose getSheetByName always throws: any fall-through to
// resolveCheckinIdentity_ (getCurrentAndNextMonths_) would blow up on it, so a clean write means
// the fast path was taken.
(function testSubmitUsesHandleAndSkipsFullResolution() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); }; // "today" = Jul 2
  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');
  var hostileTemplate = { getSheetByName: function() { throw new Error('full resolution must not run'); } };

  var res = handleCheckinSubmit_(hostileTemplate, { f3Name: 'Anchor', email: 'a@x.com', day: '2026-07-02', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true);
  // Jul 2 is col index 9 (0-based) -> sheet col 10; Anchor is rowIndex 0 -> sheet row 4.
  assert.deepEqual(fx.trackerSheet._writes, [{ row: 4, col: 10, value: 1 }]);
  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// handleCheckinSubmit_ with a STALE handle falls back to full resolution transparently — here the
// fallback itself has no TrackerDB (getSheetByName returns null), so it just reports not_found
// rather than erroring: the stale handle produced no user-visible crash.
(function testSubmitStaleHandleFallsBackNoCrash() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };
  makeHandleFixture_();
  // rowIndex 1 is 'Slaw', handle claims 'Anchor' -> stale -> lean-from-handle returns null.
  var staleHandle = buildResolvedContextHandle_({ sheetId: 'sheet-jul', label: 'July 2026', startDate: new Date(2026, 6, 1) }, 1, 'Anchor');
  var noTrackerDbTemplate = { getSheetByName: function() { return null; } };
  var res = handleCheckinSubmit_(noTrackerDbTemplate, { f3Name: 'Anchor', email: 'a@x.com', day: '2026-07-02', value: 1, resolvedContext: staleHandle });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'not_found');
  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// resolveFullIdentityFromHandle_ — valid handle returns the full roster + the handle's rowIndex
(function testFullFromHandleValid() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 1, 'Slaw');
  var identity = resolveFullIdentityFromHandle_(handle);
  assert.ok(identity);
  assert.equal(identity.matched, true);
  assert.equal(identity.rowIndex, 1);
  assert.equal(identity.trackerValues.length, 2);
  assert.equal(identity.trackerValues[identity.rowIndex][0], 'Slaw');
  delete global.SpreadsheetApp;
})();

// resolveFullIdentityFromHandle_ — a shifted rowIndex still resolves by re-deriving from the
// freshly-built roster index (self-heals within the correct month); a wholly-absent PAX → null.
(function testFullFromHandleStaleRowSelfHealsThenNull() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  makeHandleFixture_();
  // Handle says Anchor is at rowIndex 1, but Anchor is really at 0 — re-derive from the roster.
  var shifted = buildResolvedContextHandle_({ sheetId: 'sheet-jul', label: 'July 2026', startDate: new Date(2026, 6, 1) }, 1, 'Anchor');
  var healed = resolveFullIdentityFromHandle_(shifted);
  assert.ok(healed);
  assert.equal(healed.rowIndex, 0);

  var gone = buildResolvedContextHandle_({ sheetId: 'sheet-jul', label: 'July 2026', startDate: new Date(2026, 6, 1) }, 0, 'GhostPax');
  assert.equal(resolveFullIdentityFromHandle_(gone), null);
  delete global.SpreadsheetApp;
})();

// resolveFullIdentityFromHandle_ — the whole-roster read stays (the board needs every PAX's row),
// and never touches DriveApp at all — freshness is solely write-through + onEdit-driven now
// (the per-request Drive-modtime probe was retired, F3Go30-o39s.7).
(function testFullFromHandleNeverProbesDriveOnColdOrWarmCache() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var driveCalls = 0;
  global.DriveApp = { getFileById: function() { driveCalls++; return { getLastUpdated: function() { return new Date(1000); } }; } };

  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 1, 'Slaw');

  var cold = resolveFullIdentityFromHandle_(handle);
  assert.ok(cold);
  assert.equal(cold.trackerValues.length, 2);
  assert.equal(cold.rowIndex, 1);
  assert.equal(driveCalls, 0);

  var warm = resolveFullIdentityFromHandle_(handle);
  assert.ok(warm);
  assert.equal(warm.trackerValues.length, 2);
  assert.equal(driveCalls, 0);

  delete global.DriveApp;
  delete global.SpreadsheetApp;
})();

// ── Lazy spreadsheet open (F3Go30-440b.6) ────────────────────────────────
// A full PaxCache/layout cache hit must never call SpreadsheetApp.openById — that's the whole
// point of the lazy wrapper. Every test below proves it with a throw-if-opened stub, the same
// "hostileTemplate" convention already used for TrackerDB-skip tests in this file.

function installThrowingSpreadsheetApp_() {
  global.SpreadsheetApp = {
    openById: function() { throw new Error('SpreadsheetApp.openById must not be called — full cache hit expected'); },
  };
}

function installCountingSpreadsheetApp_(bySheetId) {
  var calls = [];
  global.SpreadsheetApp = {
    openById: function(id) {
      calls.push(id);
      if (!Object.prototype.hasOwnProperty.call(bySheetId, id)) throw new Error('no such spreadsheet: ' + id);
      return bySheetId[id];
    },
    // Same no-op as installFakeSpreadsheetById_'s — present so a counting fixture can also be
    // used on write-touching paths (PaxCache's post-write refresh calls it).
    flush: function() {},
  };
  return calls;
}

(function testMakeLazySpreadsheetOpensOnlyOnFirstGet() {
  var calls = installCountingSpreadsheetApp_({ 'sheet-x': { marker: 'x' } });
  var lazy = makeLazySpreadsheet_dw_('sheet-x');
  assert.equal(lazy.getOpenMs(), 0, 'openMs stays 0 before .get() is ever called');
  assert.equal(calls.length, 0);

  var ss1 = lazy.get();
  assert.equal(ss1.marker, 'x');
  assert.equal(calls.length, 1);
  assert.ok(lazy.getOpenMs() >= 0);

  var ss2 = lazy.get();
  assert.equal(ss2, ss1, 'second .get() reuses the memoized handle');
  assert.equal(calls.length, 1, 'openById is called exactly once regardless of how many times .get() is called');
  delete global.SpreadsheetApp;
})();

// ── Responses header layout cache (F3Go30-440b.6) — mirrors getTrackerLayout_/
// getCachedTrackerLayoutOnly_'s cache-only/full-read split exactly.
var RESPONSES_HEADERS_FIXTURE_ = [
  'Timestamp', 'Email Address', 'Are you currently participating in Go30?', 'F3 Name',
  'Team type', 'Team', 'Goal or other team name', 'WHO do you ultimately want to become?',
  'WHAT is your Go30 Challenge?', 'HOW are you going to be successful this month?',
  'Cell Phone Number', 'NAG email?', 'Constructive Comments',
];

(function testGetCachedResponsesLayoutOnlyMissThenGetResponsesLayoutPopulatesIt() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  assert.equal(getCachedResponsesLayoutOnly_('sheet-r'), null);

  var readCount = 0;
  var fakeResponsesSheet = {
    getLastColumn: function() { return RESPONSES_HEADERS_FIXTURE_.length; },
    getRange: function() {
      readCount++;
      return { getValues: function() { return [RESPONSES_HEADERS_FIXTURE_]; } };
    },
  };
  var layout = getResponsesLayout_(fakeResponsesSheet, 'sheet-r');
  assert.equal(readCount, 1);
  assert.equal(layout.columns.F3_NAME, 3);
  assert.deepEqual(layout.headers, RESPONSES_HEADERS_FIXTURE_);

  var cached = getCachedResponsesLayoutOnly_('sheet-r');
  assert.deepEqual(cached, layout);
  // A second getResponsesLayout_ call for the same sheetId must not re-read the sheet.
  var again = getResponsesLayout_(fakeResponsesSheet, 'sheet-r');
  assert.equal(readCount, 1, 'cache hit — no second live read');
  assert.deepEqual(again, layout);
})();

(function testGetCachedResponsesLayoutOnlyIsSheetIdScopedAndCorruptIsTreatedAsMiss() {
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  fakeScriptCache_.put(responsesLayoutCacheKey_('sheet-a'), JSON.stringify({ headers: ['x'], columns: {} }));
  assert.equal(getCachedResponsesLayoutOnly_('sheet-b'), null);
  fakeScriptCache_.put(responsesLayoutCacheKey_('sheet-c'), 'not json');
  assert.equal(getCachedResponsesLayoutOnly_('sheet-c'), null);
})();

// Fixture: a Responses sheet (one PAX, 'Anchor') + Tracker sheet (reuses makeFakeTrackerSheet_,
// defined below in the handle-fixture section) for exercising resolveCheckinIdentityLean_
// directly, bypassing resolveMonths_ (monthInfo is passed straight in).
function makeLeanIdentityResponsesSheet_(rows) {
  var readCount = { header: 0, rows: 0 };
  return {
    _readCount: readCount,
    getLastColumn: function() { return RESPONSES_HEADERS_FIXTURE_.length; },
    getLastRow: function() { return 1 + rows.length; },
    getRange: function(row, col, numRows) {
      if (row === 1) {
        readCount.header++;
        return { getValues: function() { return [RESPONSES_HEADERS_FIXTURE_]; } };
      }
      readCount.rows++;
      return {
        getValues: function() {
          var out = [];
          for (var i = 0; i < (numRows || 1); i++) out.push((rows[row - 2 + i] || []).slice());
          return out;
        },
      };
    },
  };
}

// resolveCheckinIdentityLean_ — full cache hit (Responses layout + Tracker layout + roster +
// row, both kinds) never calls SpreadsheetApp.openById at all (F3Go30-440b.6).
(function testResolveCheckinIdentityLeanFullCacheHitNeverOpens() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var monthInfo = { sheetId: 'sheet-lean', trackerUrl: 'https://x/lean', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var responsesRow = ['', 'anchor@x.com', 'Yes', 'Anchor', '', 'Crucible', '', 'Who', 'What', 'How', '', '', ''];

  // Warm every cache piece via a real (counting) SpreadsheetApp first.
  var opens = installCountingSpreadsheetApp_({
    'sheet-lean': {
      getSheetByName: function(n) {
        if (n === 'Responses') return makeLeanIdentityResponsesSheet_([responsesRow]);
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, '']]
          );
        }
        return null;
      },
    },
  });
  var warmup = resolveCheckinIdentityLean_(monthInfo, 'Anchor', 'anchor@x.com', null);
  assert.equal(warmup.matched, true);
  assert.ok(opens.length >= 1, 'the warm-up call itself needs a live open');

  // Now swap in a throwing SpreadsheetApp — every piece resolveCheckinIdentityLean_ needs
  // (Responses layout, Tracker layout, roster index for both kinds, per-PAX row for both kinds)
  // is now cache-warm, so a repeat call must resolve WITHOUT ever calling openById.
  installThrowingSpreadsheetApp_();
  var identity = resolveCheckinIdentityLean_(monthInfo, 'Anchor', 'anchor@x.com', null);
  assert.equal(identity.matched, true);
  assert.equal(identity.trackerRow[0], 'Anchor');
  assert.equal(identity.targetSs.getOpenMs(), 0, 'openById was never called on the full-cache-hit path');

  delete global.SpreadsheetApp;
})();

// resolveCheckinIdentityLean_ — a cold cache (nothing warm) opens the spreadsheet exactly once,
// not once per gap (Responses layout miss + Tracker layout miss + two roster misses + two row
// misses would be 6 separate opens without memoization inside the lazy wrapper).
(function testResolveCheckinIdentityLeanColdCacheOpensExactlyOnce() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var monthInfo = { sheetId: 'sheet-cold', trackerUrl: 'https://x/cold', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var responsesRow = ['', 'slaw@x.com', 'Yes', 'Slaw', '', 'Impala', '', 'Who', 'What', 'How', '', '', ''];
  var opens = installCountingSpreadsheetApp_({
    'sheet-cold': {
      getSheetByName: function(n) {
        if (n === 'Responses') return makeLeanIdentityResponsesSheet_([responsesRow]);
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)],
            [['Slaw', 'Impala', '', '', '', '', 3, 0.3, 0, 1]]
          );
        }
        return null;
      },
    },
  });

  var identity = resolveCheckinIdentityLean_(monthInfo, 'Slaw', 'slaw@x.com', null);
  assert.equal(identity.matched, true);
  assert.equal(identity.trackerRow[0], 'Slaw');
  assert.deepEqual(opens, ['sheet-cold'], 'one open reused (memoized) across the Responses AND Tracker live reads');

  delete global.SpreadsheetApp;
})();

// resolveCheckinIdentityLean_(..., needGoals=false) — checkin-submit's fallback and bonus both
// resolve identity/write without ever consuming goals/emailMismatch (F3Go30-o39s.9 audit, F9), so
// passing needGoals=false must skip the per-PAX Responses row fetch entirely (no rows-read, no
// PaxCache 'responses' row write) while still resolving matched/trackerRow via the Responses
// match + Tracker lookup, same as the needGoals=true path.
(function testResolveCheckinIdentityLeanNeedGoalsFalseSkipsResponsesRowRead() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var monthInfo = { sheetId: 'sheet-needgoals', trackerUrl: 'https://x/needgoals', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var responsesRow = ['', 'bonus@x.com', 'Yes', 'BonusPax', '', 'Crucible', '', 'Who', 'What', 'How', '', '', ''];
  var responsesSheetInstance = makeLeanIdentityResponsesSheet_([responsesRow]);
  installCountingSpreadsheetApp_({
    'sheet-needgoals': {
      getSheetByName: function(n) {
        if (n === 'Responses') return responsesSheetInstance;
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)],
            [['BonusPax', 'Crucible', '', '', '', '', 5, 0.5, 1, '']]
          );
        }
        return null;
      },
    },
  });

  var identity = resolveCheckinIdentityLean_(monthInfo, 'BonusPax', 'bonus@x.com', null, false);
  assert.equal(identity.matched, true);
  assert.equal(identity.trackerRow[0], 'BonusPax', 'Tracker resolution still happens without goals');
  assert.equal(identity.goals, undefined, 'goals omitted when needGoals=false');
  assert.equal(identity.emailMismatch, undefined, 'emailMismatch omitted when needGoals=false');
  // 1 read = the roster-index build (needed for matching); the per-PAX row fetch that
  // needGoals=true would additionally pay for never happens.
  assert.equal(responsesSheetInstance._readCount.rows, 1, 'only the roster-index read happens; the per-PAX Responses row fetch is skipped when needGoals=false');

  delete global.SpreadsheetApp;
})();

// ── F3Go30-a2hq: a stale roster index must never bind a PAX to another PAX's row ─────────
// The live defect: signup appends the new PAX at the bottom, patches the roster index with that
// offset, then sortTrackerSheet_ re-sorts the whole sheet — moving the new PAX up and leaving
// the cached offset pointing at whoever now sits at the bottom. identify then reported that
// other PAX's f3Name/team under the caller's own email, and handleCheckinSubmit_ (which writes
// at rowIndex+4) would have written a check-in into their row.
//
// Fixture reproduces the exact post-sort state: 'Newbie' really lives at offset 0, but the
// cached index still says offset 1, where 'Bystander' now sits.
(function testResolveCheckinIdentityLeanRejectsStaleRosterBind() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var monthInfo = { sheetId: 'sheet-stale', trackerUrl: 'https://x/stale', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var responsesRows = [
    ['', 'newbie@x.com', 'Yes', 'Newbie', '', 'Crucible', '', 'Who', 'What', 'How', '', '', ''],
    ['', 'bystander@x.com', 'Yes', 'Bystander', '', '', '', 'W2', 'W2', 'W2', '', '', ''],
  ];
  // Post-sort truth: Newbie (team Crucible) sorted above Bystander (blank team sorts last).
  var trackerRows = [
    ['Newbie', 'Crucible', '', '', '', '', 5, 0.5, 1, ''],
    ['Bystander', '', '', '', '', '', 9, 0.9, 1, 1],
  ];
  installCountingSpreadsheetApp_({
    'sheet-stale': {
      getSheetByName: function(n) {
        if (n === 'Responses') return makeLeanIdentityResponsesSheet_(responsesRows);
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)],
            trackerRows
          );
        }
        return null;
      },
    },
  });

  // Poison exactly as the pre-fix signup+sort sequence left it: Newbie -> the bottom offset.
  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxRosterIndex_('tracker', 'sheet-stale', { newbie: 1, bystander: 0 });

  var identity = resolveCheckinIdentityLean_(monthInfo, 'Newbie', 'newbie@x.com', null);
  assert.equal(identity.matched, true, 'Newbie is on the roster and must still resolve');
  assert.equal(identity.trackerRow[0], 'Newbie', 'must return Newbie\'s own row, never Bystander\'s');
  assert.equal(identity.trackerRowIndex, 0, 'rowIndex drives the check-in WRITE — it must point at Newbie');
  assert.equal(identity.trackerRow[1], 'Crucible', 'team comes from the correct row too');

  // The poisoned index was purged, not merely worked around — otherwise every later request
  // pays the same detour and any path lacking the guard stays exposed.
  var repaired = PaxCache.getPaxRosterIndex_('tracker', 'sheet-stale');
  assert.equal(repaired && repaired.newbie, 0, 'roster index rebuilt with the correct offset');

  delete global.SpreadsheetApp;
})();


// F3Go30-om0t: the Responses-row read is rowIndex-derived too, and carries goals — a stale
// Responses roster index must never serve (or cache) another PAX's goals under the requested name.
// Poisoned exactly like the Tracker case above: Newbie's cached Responses offset points at
// Bystander's row.
(function testResolveCheckinIdentityLeanRejectsStaleResponsesBind() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var monthInfo = { sheetId: 'sheet-stale-resp', trackerUrl: 'https://x/stale', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var responsesRows = [
    ['', 'newbie@x.com', 'Yes', 'Newbie', '', 'Crucible', '', 'NewbieWho', 'NewbieWhat', 'NewbieHow', '', '', ''],
    ['', 'bystander@x.com', 'Yes', 'Bystander', '', '', '', 'ByWho', 'ByWhat', 'ByHow', '', '', ''],
  ];
  var trackerRows = [
    ['Newbie', 'Crucible', '', '', '', '', 5, 0.5, 1, ''],
    ['Bystander', '', '', '', '', '', 9, 0.9, 1, 1],
  ];
  installCountingSpreadsheetApp_({
    'sheet-stale-resp': {
      getSheetByName: function(n) {
        if (n === 'Responses') return makeLeanIdentityResponsesSheet_(responsesRows);
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)],
            trackerRows
          );
        }
        return null;
      },
    },
  });
  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxRosterIndex_('responses', 'sheet-stale-resp', { newbie: 1, bystander: 0 });

  var events = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { events.push({ name: name, payload: payload }); };
  var identity;
  try {
    identity = resolveCheckinIdentityLean_(monthInfo, 'Newbie', null, {}, true);
  } finally {
    global.GasLogger.log = realLog;
  }
  assert.equal(identity.matched, true);
  assert.deepEqual(identity.goals, { who: 'NewbieWho', what: 'NewbieWhat', how: 'NewbieHow' }, 'must return Newbie\'s own goals, never Bystander\'s');
  var cachedRow = PaxCache.getPaxCacheRow_('responses', 'sheet-stale-resp', 'Newbie');
  assert.equal(cachedRow && cachedRow[3], 'Newbie', 'the cached Responses row under Newbie must be Newbie\'s');
  assert.equal(PaxCache.getPaxRosterIndex_('responses', 'sheet-stale-resp').newbie, 0, 'roster index rebuilt');
  assert.ok(events.some(function(e) { return e.name === 'checkinWebapp.resolveIdentity.staleBind' && e.payload.kind === 'responses'; }),
    'a staleBind event with kind=responses is logged');

  // AC2: a row that STILL doesn't match after the live retry is a miss, never a wrong-row match.
  // Poison both the index and the cached row entry; the live sheet then has Newbie missing from
  // the roster index rebuild entirely (name blanked as DELETED).
  installFakePropertiesStore_();
  responsesRows[0][2] = 'DELETED';
  responsesRows[0][3] = 'Newbie';
  PaxCache.setPaxRosterIndex_('responses', 'sheet-stale-resp', { newbie: 1 });
  var gone = resolveCheckinIdentityLean_(monthInfo, 'Newbie', null, {}, true);
  assert.equal(gone.matched, false, 'no live row for the PAX -> matched:false, not Bystander\'s row');

  delete global.SpreadsheetApp;
})();
// Companion to the above: a PAX genuinely absent from the Tracker must still report a clean
// miss. The retry loop must not turn "not on this roster" into a wrong-row match.
(function testResolveCheckinIdentityLeanStillMissesForAbsentPax() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var monthInfo = { sheetId: 'sheet-absent', trackerUrl: 'https://x/absent', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  installCountingSpreadsheetApp_({
    'sheet-absent': {
      getSheetByName: function(n) {
        if (n === 'Responses') return makeLeanIdentityResponsesSheet_([['', 'ghost@x.com', 'Yes', 'Ghost', '', 'Crucible', '', 'W', 'W', 'W', '', '', '']]);
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)],
            [['Someone Else', 'Crucible', '', '', '', '', 5, 0.5, 1, '']]
          );
        }
        return null;
      },
    },
  });

  // Signed up (Responses has Ghost) but never landed on the Tracker, with a stale index
  // pointing at the only row present.
  require('../script/PaxCache.js').setPaxRosterIndex_('tracker', 'sheet-absent', { ghost: 0 });

  var identity = resolveCheckinIdentityLean_(monthInfo, 'Ghost', 'ghost@x.com', null);
  assert.equal(identity.matched, false, 'must report a miss rather than bind to Someone Else');

  delete global.SpreadsheetApp;
})();

// resolveFullIdentityFromHandle_ — full cache hit never calls SpreadsheetApp.openById either.
(function testFullFromHandleFullCacheHitNeverOpens() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.DriveApp = { getFileById: function() { return { getLastUpdated: function() { return new Date(1000); } }; } };

  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 1, 'Slaw');

  // Cold read warms the Tracker layout cache + PaxCache's roster/rows.
  var cold = resolveFullIdentityFromHandle_(handle);
  assert.ok(cold);

  // Warm repeat call must never open the spreadsheet.
  installThrowingSpreadsheetApp_();
  var warm = resolveFullIdentityFromHandle_(handle);
  assert.ok(warm);
  assert.equal(warm.trackerValues.length, 2);
  assert.equal(warm.targetSs.getOpenMs(), 0, 'openById was never called on the full-cache-hit path');

  delete global.DriveApp;
  delete global.SpreadsheetApp;
})();

// handleCheckinDashboard_ wiring: a valid handle whose month matches the requested date resolves
// the dashboard WITHOUT ever consulting the TrackerDB (resolveDashboardMonth_). A hostile
// templateSpreadsheet whose getSheetByName throws proves it: resolveDashboardMonth_ would swallow
// that into a no_tracker_for_date miss, so a clean ok:true means the fast path was taken. A
// handle for a DIFFERENT month than the requested date must NOT be used — it falls back to
// resolveDashboardMonth_, which on the hostile template misses.
(function testDashboardUsesHandleForOwnMonthAndFallsBackOffMonth() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); }; // "today" = Jul 2
  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor'); // monthKey '2026-07'
  var hostileTemplate = { getSheetByName: function() { throw new Error('TrackerDB must not be consulted'); } };

  // Requested date (Jul 2) is in the handle's month -> fast path, TrackerDB never touched.
  var ownMonth = handleCheckinDashboard_(hostileTemplate, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-07-02', resolvedContext: handle });
  assert.equal(ownMonth.ok, true);
  assert.equal(ownMonth.f3Name, 'Anchor');
  assert.equal(ownMonth.monthKey, '2026-07');

  // Requested date (Aug 3) is NOT in the handle's month -> must fall back to resolveDashboardMonth_,
  // which on the hostile template resolves nothing -> no_tracker_for_date (never wrongly reuses
  // the handle's July sheet for an August view).
  var offMonth = handleCheckinDashboard_(hostileTemplate, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-08-03', resolvedContext: handle });
  assert.equal(offMonth.ok, false);
  assert.equal(offMonth.error, 'no_tracker_for_date');
  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// handleCheckinDashboard_ — a fully warm cache (identity + tracker roster + bonus entries all
// cached) never calls SpreadsheetApp.openById at all, for any reason (F3Go30-440b.6). Proves the
// Bonus Tracker lookup went cache-first too, not just the identity resolution.
(function testHandleCheckinDashboardFullyWarmNeverOpensSpreadsheet() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.DriveApp = { getFileById: function() { return { getLastUpdated: function() { return new Date(1000); } }; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); }; // "today" = Jul 2

  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 1), new Date(2026, 6, 2)];
  var paxRows = [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, '']];
  var trackerSheet = makeFakeTrackerSheet_(row2, row3, paxRows);
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-warm-dash': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return trackerSheet;
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });
  var monthInfo = { sheetId: 'sheet-warm-dash', trackerUrl: 'https://x/warm', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Anchor');

  // Warm-up call populates the Tracker layout cache, PaxCache roster/rows, and the bonus-entries cache.
  var warmup = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-07-02', resolvedContext: handle });
  assert.equal(warmup.ok, true);

  // Now swap to a throwing SpreadsheetApp — a fully warm call must resolve without opening anything.
  installThrowingSpreadsheetApp_();
  var warm = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-07-02', resolvedContext: handle });
  assert.equal(warm.ok, true);
  assert.equal(warm.f3Name, 'Anchor');

  delete global.DriveApp;
  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// ── F3Go30-5uk2: f3Name-keyed rolling history window (cross-month streak for EVERY row) ────────

// getPaxHistoryWindowValues_ — cache hit never consults getPriorMonthTailValues_/TrackerDB at all.
(function testGetPaxHistoryWindowValuesCacheHitSkipsFallback() {
  installFakePropertiesStore_();
  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-02', days: '111011' });

  var throwingTemplate = { getSheetByName: function() { throw new Error('must not consult TrackerDB on a cache hit'); } };
  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Slaw', [1, 1], monthInfo, throwingTemplate, '2026-08-02');
  assert.deepEqual(values, [1, 1, 1, 0, 1, 1]);
})();

// getPaxHistoryWindowValues_ — cold start (no cache entry yet) self-heals via the same
// current-month + prior-month-tail computation the old viewer-only override used to run, then
// persists the result so a second read never touches SpreadsheetApp again.
(function testGetPaxHistoryWindowValuesSelfHealsAndPersists() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var julRow2 = ['', '', '', '', '', '', '', '', '', ''];
  var julRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 6, 30), new Date(2026, 6, 31)];
  var julTrackerRows = [['Newbie', 'Crucible', '', '', '', '', 5, 0.5, 1, 1]]; // Jul 30 + Jul 31 both done
  installFakeSpreadsheetById_({
    'sheet-jul': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(julRow2, julRow3, julTrackerRows) : null; } },
  });
  // resolveDashboardMonth_ -> resolveTrackerForContextDate (go30tools.js) isn't required by this
  // file (same convention as the cross-month handleCheckinSubmit_ test above) — stub it directly
  // rather than building a full TrackerDB fixture.
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 6) {
      return { sheetId: 'sheet-jul', trackerUrl: 'https://x/jul', startDate: new Date(2026, 6, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var templateSpreadsheet = {};
  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var currentMonthDayValues = [1, 1]; // Aug 1 + Aug 2, both done

  var values = getPaxHistoryWindowValues_('Newbie', currentMonthDayValues, monthInfo, templateSpreadsheet, '2026-08-02');
  assert.deepEqual(values, [1, 1, 1, 1]); // Jul30, Jul31, Aug1, Aug2 — spans the month boundary

  var PaxCache = require('../script/PaxCache.js');
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Newbie'), { historyEndDate: '2026-08-02', days: '1111' });

  installThrowingSpreadsheetApp_();
  var warm = getPaxHistoryWindowValues_('Newbie', currentMonthDayValues, monthInfo, templateSpreadsheet, '2026-08-02');
  assert.deepEqual(warm, [1, 1, 1, 1]);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// getPaxHistoryWindowValues_ — F3Go30-b6jy: coverage, not just agreement, gates the cache-hit
// early return. Reproduces the 1-2 Sept rollover shape: a stored window truncated to the single
// day the new month has had so far trivially "agrees" with the Tracker row (nothing outside the
// overlap to disagree with), but has no lead — nothing before Sept 1 — so it must fall through to
// the backfill rather than being served as-is (which would render an empty history/average).
(function testGetPaxHistoryWindowValuesRejectsAgreeingButUncoveredWindow() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var PaxCache = require('../script/PaxCache.js');
  // Truncated at rollover: one day, agreeing trivially with the one day Sept has had so far.
  PaxCache.setPaxHistoryEntry_('', 'Rollover', { historyEndDate: '2026-09-01', days: '1' });

  var augRow2 = ['', '', '', '', '', '', '', '', '', ''];
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 30), new Date(2026, 7, 31)];
  var augTrackerRows = [['Rollover', 'Crucible', '', '', '', '', 5, 0.5, 1, 1]]; // Aug 30 + Aug 31 both done
  installFakeSpreadsheetById_({
    'sheet-aug': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(augRow2, augRow3, augTrackerRows) : null; } },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'August 2026'; };

  var templateSpreadsheet = {};
  var monthInfo = { sheetId: 'sheet-sep', startDate: new Date(2026, 8, 1) };
  var currentMonthDayValues = [1]; // Sept 1 only

  var values = getPaxHistoryWindowValues_('Rollover', currentMonthDayValues, monthInfo, templateSpreadsheet, '2026-09-01');
  // Rebuilt from Tracker: Aug30, Aug31, Sept1 — spans the month boundary instead of the bare [1]
  // the uncovered cache entry would have returned.
  assert.deepEqual(values, [1, 1, 1]);

  var rebuilt = PaxCache.getPaxHistoryEntry_('', 'Rollover');
  assert.deepEqual(rebuilt, { historyEndDate: '2026-09-01', days: '111' });

  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// handleCheckinDashboard_ integration — F3Go30-kyyy: checkinWebapp.dashboard must carry
// trackerFromCache plus a per-load count/duration of getPaxHistoryWindowValues_ calls that fell
// through to the prior-month backfill, so a rollover-driven latency spike is diagnosable from
// Axiom alone rather than needing a live reproduction (the reasoning §prior-month-bulk's operator
// check in docs/staging/pax-history-model.md relies on).
(function testDashboardLogsHistoryBackfillTelemetryAndTrackerFromCache() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 8, 1, 9, 0); }; // "today" = Sept 1

  var augRow2 = ['', '', '', '', '', '', '', '', '', ''];
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 30), new Date(2026, 7, 31)];
  var augTrackerRows = [['Rollover', 'Crucible', '', '', '', '', 5, 0.5, 1, 1]];
  var sepRow2 = ['', '', '', '', '', '', '', ''];
  var sepRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1)];
  var sepTrackerRows = [['Rollover', 'Crucible', '', '', '', '', 1, 1.0, 1]];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(augRow2, augRow3, augTrackerRows) : null; } },
    'sheet-sep': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(sepRow2, sepRow3, sepTrackerRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'August 2026'; };

  var PaxCache = require('../script/PaxCache.js');
  // Truncated at rollover, same shape as F3Go30-b6jy's regression test — agrees but doesn't
  // cover, so getPaxHistoryWindowValues_ must fall through to the backfill exactly once.
  PaxCache.setPaxHistoryEntry_('', 'Rollover', { historyEndDate: '2026-09-01', days: '1' });

  var monthInfo = { sheetId: 'sheet-sep', trackerUrl: 'https://x/sep', label: 'September 2026', startDate: new Date(2026, 8, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Rollover');

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  var result;
  try {
    result = handleCheckinDashboard_({}, { f3Name: 'Rollover', email: 'r@x.com', dateISO: '2026-09-01', resolvedContext: handle });
  } finally {
    global.GasLogger.log = realLog;
  }
  assert.equal(result.ok, true);

  var dashboardEvent = loggedEvents.find(function(e) { return e.name === 'checkinWebapp.dashboard'; });
  assert.ok(dashboardEvent, 'checkinWebapp.dashboard must be logged');
  assert.equal(typeof dashboardEvent.payload.trackerFromCache, 'boolean');
  assert.equal(dashboardEvent.payload.historyBackfillCount, 1, 'the one uncovered window must count as one backfill invocation');
  assert.equal(typeof dashboardEvent.payload.historyBackfillMs, 'number');
  assert.ok(dashboardEvent.payload.historyBackfillMs >= 0);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// handleCheckinDashboard_ integration — F3Go30-xzm2: the prior-month backfill is hoisted OUT of
// the roster loop. Three PAX all carrying a truncated (agreeing-but-uncovered) window at rollover
// each need the prior month's tail, but the prior month must be resolved ONCE per request
// (resolveTrackerForContextDate) and its Tracker opened ONCE (SpreadsheetApp.openById), not once
// per PAX — while every PAX still gets exactly the same cross-month values the per-PAX path
// produced. Before the hoist this fixture opened sheet-aug three times (layout cached after the
// first PAX, but each subsequent PAX still opened the spreadsheet for its own single row).
(function testDashboardResolvesPriorMonthOncePerRequestForWholeRoster() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 8, 1, 9, 0); }; // "today" = Sept 1

  var augRow2 = ['', '', '', '', '', '', '', '', '', ''];
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 30), new Date(2026, 7, 31)];
  var augTrackerRows = [
    ['Rollover', 'Crucible', '', '', '', '', 5, 0.5, 1, 1],
    ['Slaw', 'Crucible', '', '', '', '', 3, 0.3, 1, 0],
    ['Anchor', 'Crucible', '', '', '', '', 4, 0.4, 0, 1],
  ];
  var sepRow2 = ['', '', '', '', '', '', '', ''];
  var sepRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1)];
  var sepTrackerRows = [
    ['Rollover', 'Crucible', '', '', '', '', 1, 1.0, 1],
    ['Slaw', 'Crucible', '', '', '', '', 1, 1.0, 1],
    ['Anchor', 'Crucible', '', '', '', '', 1, 1.0, 1],
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  var opens = installCountingSpreadsheetApp_({
    'sheet-aug': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(augRow2, augRow3, augTrackerRows) : null; } },
    'sheet-sep': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(sepRow2, sepRow3, sepTrackerRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });
  var monthResolves = 0;
  global.resolveTrackerForContextDate = function(targetDate) {
    monthResolves++;
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'August 2026'; };

  var PaxCache = require('../script/PaxCache.js');
  ['Rollover', 'Slaw', 'Anchor'].forEach(function(name) {
    PaxCache.setPaxHistoryEntry_('', name, { historyEndDate: '2026-09-01', days: '1' });
  });

  var monthInfo = { sheetId: 'sheet-sep', trackerUrl: 'https://x/sep', label: 'September 2026', startDate: new Date(2026, 8, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Rollover');

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  var result;
  try {
    result = handleCheckinDashboard_({}, { f3Name: 'Rollover', email: 'r@x.com', dateISO: '2026-09-01', resolvedContext: handle });
  } finally {
    global.GasLogger.log = realLog;
  }
  assert.equal(result.ok, true);

  // Equivalence: every PAX's window is the prior month's own two days plus Sept 1, exactly what
  // the per-PAX path produced.
  var byName = {};
  result.myTeam.forEach(function(r) { byName[r.name] = r; });
  assert.equal(byName.Rollover.streak, 3);   // 1,1,1
  assert.equal(byName.Slaw.streak, 1);       // 1,0,1 -> current streak is Sept 1 alone
  assert.equal(byName.Anchor.streak, 2);     // 0,1,1
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Rollover'), { historyEndDate: '2026-09-01', days: '111' });
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Slaw'), { historyEndDate: '2026-09-01', days: '101' });
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Anchor'), { historyEndDate: '2026-09-01', days: '011' });

  // The hoist itself: one prior-month resolution and one prior-month Tracker open for the whole
  // roster, not three of each.
  assert.equal(monthResolves, 1, 'prior month must be resolved once per request, not once per PAX');
  var augOpens = opens.filter(function(id) { return id === 'sheet-aug'; }).length;
  assert.equal(augOpens, 1, 'prior month Tracker must be opened once per request, not once per PAX');

  var dashboardEvent = loggedEvents.find(function(e) { return e.name === 'checkinWebapp.dashboard'; });
  assert.equal(dashboardEvent.payload.historyBackfillCount, 3, 'all three PAX still fall through to the backfill');
  assert.equal(dashboardEvent.payload.priorMonthResolves, 1);
  assert.equal(dashboardEvent.payload.priorMonthOpens, 1);

  // A second request in the same execution re-resolves (the memo is dropped at request entry) but
  // now serves every PAX from the warmed layout + PaxCache rows: no prior-month open at all.
  opens.length = 0;
  monthResolves = 0;
  ['Rollover', 'Slaw', 'Anchor'].forEach(function(name) {
    PaxCache.setPaxHistoryEntry_('', name, { historyEndDate: '2026-09-01', days: '1' });
  });
  var second = handleCheckinDashboard_({}, { f3Name: 'Rollover', email: 'r@x.com', dateISO: '2026-09-01', resolvedContext: handle });
  assert.equal(second.ok, true);
  assert.equal(monthResolves, 1, 'the memo is request-scoped: a fresh request resolves once again');
  assert.equal(opens.filter(function(id) { return id === 'sheet-aug'; }).length, 0,
    'a warm prior month is served from the layout + PaxCache rows the first request stored');

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.resolveContextDate_ = function() { return new Date(); };
})();


// handleCheckinDashboard_ integration — F3Go30-btcq: a PAX absent from the prior month's Tracker
// (joined this month) or never active at all must pay the prior-month backfill at most ONCE per
// (PAX, prior-month sheetId). Before the fix the rebuilt window was exactly as long as this
// month's own day values (no lead to cover), or not stored at all (all '.'), so coverage failed
// on every read and every dashboard load re-read the prior month's roster.
(function testDashboardCachesAbsentPriorMonthOutcomePerPriorSheetId() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 8, 2, 9, 0); }; // "today" = Sept 2

  var augRow2 = ['', '', '', '', '', '', '', '', '', ''];
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 30), new Date(2026, 7, 31)];
  var augTrackerRows = [['Veteran', 'Crucible', '', '', '', '', 5, 0.5, 1, 1]];
  var sepRow2 = ['', '', '', '', '', '', '', '', ''];
  var sepRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)];
  var sepTrackerRows = [
    ['Veteran', 'Crucible', '', '', '', '', 2, 1.0, 1, 1],
    ['Newjoin', 'Crucible', '', '', '', '', 1, 0.5, 0, 1], // absent from August, active in Sept
    ['Ghost', 'Crucible', '', '', '', '', 0, 0, '', ''],    // absent from August, never active
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  var augSheet = { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(augRow2, augRow3, augTrackerRows) : null; } };
  var opens = installCountingSpreadsheetApp_({
    'sheet-aug': augSheet,
    'sheet-aug-regen': augSheet,
    'sheet-sep': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(sepRow2, sepRow3, sepTrackerRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });
  var priorSheetId = 'sheet-aug';
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: priorSheetId, trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'August 2026'; };

  var monthInfo = { sheetId: 'sheet-sep', trackerUrl: 'https://x/sep', label: 'September 2026', startDate: new Date(2026, 8, 1) };
  function load() {
    var events = [];
    var realLog = global.GasLogger.log;
    global.GasLogger.log = function(name, payload) { events.push({ name: name, payload: payload }); };
    var result;
    try {
      result = handleCheckinDashboard_({}, { f3Name: 'Newjoin', email: 'n@x.com', dateISO: '2026-09-02', resolvedContext: buildResolvedContextHandle_(monthInfo, 1, 'Newjoin') });
    } finally {
      global.GasLogger.log = realLog;
    }
    assert.equal(result.ok, true);
    return { result: result, event: events.find(function(e) { return e.name === 'checkinWebapp.dashboard'; }).payload };
  }
  function rendered(result) {
    var byName = {};
    result.myTeam.forEach(function(r) { byName[r.name] = { streak: r.streak, maxStreak30: r.maxStreak30 }; });
    return { byName: byName, rollingAverage: result.rollingAverage, priorMonthDayValues: result.priorMonthDayValues, priorMonthAbsent: result.priorMonthAbsent };
  }

  var first = load();
  // F3Go30-koqf.2: the prior month was read and Newjoin has no row in it.
  assert.equal(first.result.priorMonthAbsent, true);
  assert.equal(first.event.historyBackfillCount, 3, 'cold start: every PAX backfills once');
  assert.equal(first.event.priorMonthOpens, 1);

  // AC1 + AC2: the absent PAX (Newjoin) and the never-active PAX (Ghost) are served from the
  // stored window on the next read — no backfill, no prior-month roster read.
  opens.length = 0;
  var second = load();
  assert.equal(second.event.historyBackfillCount, 0, 'warm load must not re-run the backfill for PAX absent from the prior month');
  assert.equal(second.event.priorMonthOpens, 0, 'warm load must not re-read the prior month roster');
  assert.equal(opens.filter(function(id) { return id === 'sheet-aug'; }).length, 0);
  // AC5: rendered output identical before and after.
  assert.deepEqual(rendered(second.result), rendered(first.result));

  // The marker survives a check-in write-through (advancePaxHistoryEntry_) for the same PAX.
  var PaxCache = require('../script/PaxCache.js');
  var advanced = PaxCache.advancePaxHistoryEntry_(PaxCache.getPaxHistoryEntry_('', 'Newjoin'), '2026-09-02', 1);
  assert.equal(advanced.priorChecked, 'sheet-aug', 'a check-in write must keep the prior-month marker');

  // AC3: the prior month is regenerated (new sheetId) — the marker no longer applies, so the
  // absent/never-active PAX backfill exactly once more.
  priorSheetId = 'sheet-aug-regen';
  var third = load();
  assert.equal(third.event.historyBackfillCount, 2, 'a changed prior-month sheetId invalidates the absent-PAX marker');
  var fourth = load();
  assert.equal(fourth.event.historyBackfillCount, 0);

  // F3Go30-koqf.2: a prior month that cannot be read is unknown, not a confirmed absence.
  ['sheet-aug-unreadable', null].forEach(function(id) {
    priorSheetId = id;
    if (!id) global.resolveTrackerForContextDate = function() { throw new Error('no prior tracker'); };
    var unknown = load();
    assert.deepEqual(unknown.result.priorMonthDayValues, []);
    assert.equal(unknown.result.priorMonthAbsent, undefined);
  });
  assert.deepEqual(rendered(fourth.result), rendered(first.result));

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.resolveContextDate_ = function() { return new Date(); };
})();
// handleCheckinDashboard_ integration — the actual bug this issue fixes: EVERY board row's
// streak/maxStreak30 must reflect the cross-month rolling window, not just the logged-in viewer's.
// With the old computeStreak_(dayValues) (this month's own 2 tracker columns only), a teammate's
// streak would read 2 regardless of how long their real streak actually is.
(function testDashboardTeamTileStreakSpansMonthBoundaryForEveryPax() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 2, 9, 0); }; // "today" = Aug 2

  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 1], // rowIndex 0 — viewer
    ['Slaw', 'Crucible', '', '', '', '', 3, 0.3, 1, 1],   // rowIndex 1 — teammate
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug-team': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var PaxCache = require('../script/PaxCache.js');
  // Both PAX already carry a 7-day rolling window (write-through already folded in today's own
  // Aug 2 check-in), the first 5 of those 7 days having landed in the prior calendar month.
  PaxCache.setPaxHistoryEntry_('', 'Anchor', { historyEndDate: '2026-08-02', days: '1111111' });
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-02', days: '1111111' });

  var monthInfo = { sheetId: 'sheet-aug-team', trackerUrl: 'https://x/aug-team', label: 'August 2026', startDate: new Date(2026, 7, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Anchor');

  var result = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-08-02', resolvedContext: handle });
  assert.equal(result.ok, true);

  var slawRow = result.myTeam.filter(function(r) { return r.name === 'Slaw'; })[0];
  assert.ok(slawRow, 'Slaw must appear on myTeam');
  assert.equal(slawRow.streak, 7, 'teammate streak must span the month boundary, not just this month\'s 2 tracker columns');
  assert.equal(slawRow.maxStreak30, 7);

  // The viewer's own top-level figures come from the same shared per-row computation now — no
  // separate override block left to disagree with it (F3Go30-5uk2 AC: no regression here).
  assert.equal(result.streak, 7);
  assert.equal(result.maxStreak30, 7);

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// handleCheckinDashboard_ integration (F3Go30-h8tt): a PAX who has pre-marked a FUTURE calendar
// day 1 in the Tracker sheet must not get an inflated score/rawScore on the dashboard, even
// though the sheet's own Raw Score/Score (G/H) formulas already sum that future day (they span
// the whole row with no date cutoff — docs/sheet-reference.md). "today" is Aug 2; the row also
// has an Aug 3 (future) day column marked 1, and the sheet-provided Raw Score/Score cells (5/5)
// already reflect all three 1s. The served rawScore/score must reflect only the two days at or
// before today (2/2), not the sheet's 5/5.
(function testDashboardScoreExcludesFutureDatedTrackerEntries() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 2, 9, 0); }; // "today" = Aug 2

  var row2 = ['', '', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2), new Date(2026, 7, 3)];
  // Sheet's own Raw Score/Score (cols G/H) sum ALL three day columns (Aug1, Aug2, and the
  // future Aug3), same as the real =SUM($I4:$AS4)/=SUMIF(...) formulas would.
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 5, 5, 1, 1, 1],
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug-future': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var monthInfo = { sheetId: 'sheet-aug-future', trackerUrl: 'https://x/aug-future', label: 'August 2026', startDate: new Date(2026, 7, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Anchor');

  var result = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-08-02', resolvedContext: handle });
  assert.equal(result.ok, true);
  assert.equal(result.rawScore, 2, 'rawScore must count only days at/before today (Aug1+Aug2), not the sheet\'s future-inclusive 5');
  assert.equal(result.score, 2, 'score must likewise exclude the future-dated day, not the sheet\'s future-inclusive 5');

  var anchorRow = result.myTeam.filter(function(r) { return r.name === 'Anchor'; })[0];
  assert.ok(anchorRow, 'Anchor must appear on myTeam');
  assert.equal(anchorRow.rawScore, 2);
  assert.equal(anchorRow.score, 2);

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// handleCheckinDashboard_ integration (F3Go30-uz9e.1) — the rollingAverage counterpart to the
// streak test above: EVERY board row's 7-day rolling average must reflect the cross-month
// history window, not just the logged-in viewer's. Uses a mixed (not all-1) history so a
// same-month-only average (the pre-fix bug) would produce a visibly different number than the
// cross-month one, rather than 1 either way.
(function testDashboardTeamTileRollingAverageSpansMonthBoundaryForEveryPax() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 2, 9, 0); }; // "today" = Aug 2

  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 1], // rowIndex 0 — viewer
    ['Slaw', 'Crucible', '', '', '', '', 3, 0.3, 1, 1],   // rowIndex 1 — teammate
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug-ravg': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var PaxCache = require('../script/PaxCache.js');
  // 5 missed days in late July, then Aug 1 + Aug 2 both done — a same-month-only average would
  // read 1 (both reported days done); the true 7-day window should read well below that.
  PaxCache.setPaxHistoryEntry_('', 'Anchor', { historyEndDate: '2026-08-02', days: '0000011' });
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-02', days: '0000011' });

  var monthInfo = { sheetId: 'sheet-aug-ravg', trackerUrl: 'https://x/aug-ravg', label: 'August 2026', startDate: new Date(2026, 7, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Anchor');

  var result = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-08-02', resolvedContext: handle });
  assert.equal(result.ok, true);

  var slawRow = result.myTeam.filter(function(r) { return r.name === 'Slaw'; })[0];
  assert.ok(slawRow, 'Slaw must appear on myTeam');
  assert.equal(slawRow.rollingAverage.length, 2, 'aligned to this month\'s 2 reported days, not the 7-day history window');
  // Aug 1 (history index 5): window = [0,0,0,0,0,1] (6 days available) -> 1/6
  assert.ok(Math.abs(slawRow.rollingAverage[0] - 1 / 6) <= 5e-4,
    'teammate rollingAverage must span the month boundary, not just this month\'s 1 reported day so far');
  // Aug 2 (history index 6): window = [0,0,0,0,0,1,1] (full 7 days) -> 2/7
  assert.ok(Math.abs(slawRow.rollingAverage[1] - 2 / 7) <= 5e-4);
  // F3Go30-uz9e.1: the teammate's own priorMonthDayValues must also be populated — this is what
  // lets the client-side pax-detail popup pad Slaw's chart display window across the month
  // boundary too, not just the viewer's (the live SIT symptom this issue was reopened for).
  assert.deepEqual(slawRow.priorMonthDayValues, [0, 0, 0, 0, 0]);

  // The viewer's own top-level rollingAverage comes from the same shared per-row computation now
  // — no separate userRollingAverage override left to disagree with it.
  assert.equal(result.rollingAverage.length, 2);
  assert.ok(Math.abs(result.rollingAverage[0] - 1 / 6) <= 5e-4);
  assert.ok(Math.abs(result.rollingAverage[1] - 2 / 7) <= 5e-4);
  // priorMonthDayValues (client date-nav padding) is still populated for the viewer, now sourced
  // from the already-fetched historyValues rather than a second getPriorMonthTailValues_ call.
  assert.deepEqual(result.priorMonthDayValues, [0, 0, 0, 0, 0]);

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// ── F3Go30-uz9e.2: the window is anchored to the caller's context date on read ─────────────────
//
// getPaxHistoryWindowValues_'s asOfIso was only ever used to stamp a cache WRITE; the hit path
// returned whatever the last write happened to leave, then buildDashboardPaxRow_ tail-aligned it
// against dayValues as though it ended today. These cover the read-side anchoring that makes the
// signature's own promise true.

// Symptom 1: a pre-marked future day advanced historyEndDate past today and padded the skipped
// days with '.'. Anchoring back to the context date drops the days that haven't happened yet.
(function testGetPaxHistoryWindowValuesTrimsPreMarkedFutureDays() {
  installFakePropertiesStore_();
  var PaxCache = require('../script/PaxCache.js');
  // 7-day streak through Aug 2, then Aug 5 pre-marked: '.' for Aug 3-4, '1' for Aug 5.
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-05', days: '1111111..1' });

  var throwingTemplate = { getSheetByName: function() { throw new Error('must not consult TrackerDB on a usable cache hit'); } };
  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Slaw', [1, 1], monthInfo, throwingTemplate, '2026-08-02');
  assert.deepEqual(values, [1, 1, 1, 1, 1, 1, 1]);
  assert.equal(computeStreak_(values), 7, 'a pre-marked future day must not collapse the streak to 1');
})();

// Symptom 3: nothing has been written for this PAX for two days. Padding at the tail is correct
// because computeStreak_ trims trailing blanks — "not reported yet" is not a broken streak — and
// it keeps the tail-alignment against dayValues honest.
(function testGetPaxHistoryWindowValuesPadsAStaleWindow() {
  installFakePropertiesStore_();
  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-02', days: '11101' });

  var throwingTemplate = { getSheetByName: function() { throw new Error('must not consult TrackerDB on a usable cache hit'); } };
  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  // dayValues covers Aug 1-4; the window's last two real days (0, 1) are Aug 1 and Aug 2, so the
  // overlapping tail agrees and no rebuild is triggered.
  var values = getPaxHistoryWindowValues_('Slaw', [0, 1, '', ''], monthInfo, throwingTemplate, '2026-08-04');
  assert.deepEqual(values, [1, 1, 1, 0, 1, '', '']);
})();

// The anchor is unreachable from the stored window (symptom 2's shape: a June view loaded in
// August). Falling through to the tracker path is the only honest answer — a tail-aligned
// August window rendered as June figures is worse than a slower read.
(function testGetPaxHistoryWindowValuesFallsThroughWhenAnchorUnreachable() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-02', days: '1111111' });

  // No prior tracker resolvable -> getPriorMonthTailValues_ degrades to [], so the rebuilt window
  // is this month's own dayValues. The point is that it is NOT the cached August window.
  var monthInfo = { sheetId: 'sheet-jun', startDate: new Date(2026, 5, 1) };
  var values = getPaxHistoryWindowValues_('Slaw', [1, 0, 1], monthInfo, {}, '2026-06-30');
  assert.deepEqual(values, [1, 0, 1]);
  // The live August window must not be clobbered by a backward date-nav read.
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Slaw'), { historyEndDate: '2026-08-02', days: '1111111' });
})();

// Reconciliation (F3Go30-uz9e.2 §B): go30hist and the Tracker row are two representations of the
// same day values written by two independent write-through calls, with nothing checking they
// agree. Where the overlapping tail disagrees, the sheet wins and the window is rebuilt — this is
// also what puts a pre-marked day's real value back once that day arrives, since the nightly
// minus-one job only ever writes EMPTY cells and would never rewrite it.
(function testGetPaxHistoryWindowValuesRebuildsOnTrackerMismatch() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var PaxCache = require('../script/PaxCache.js');
  // The window has Aug 2 as unknown ('.') — e.g. it was padded past by a pre-marked Aug 3 write —
  // but the Tracker says the PAX checked in that day.
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-03', days: '1.1' });

  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Slaw', [1, 1, 1], monthInfo, {}, '2026-08-03');
  assert.deepEqual(values, [1, 1, 1]);
  assert.equal(computeStreak_(values), 3);
  // Rebuilt and persisted, so the next read is a plain (now-correct) hit rather than a second rebuild.
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Slaw'), { historyEndDate: '2026-08-03', days: '111' });

  delete global.CacheService;
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
})();

// An agreeing window must NOT trigger a rebuild — '.' (never observed) and an empty Tracker cell
// are the same "no data" state, so a PAX with gaps must still read straight from cache.
(function testGetPaxHistoryWindowValuesTreatsBlankAndUnobservedAsAgreeing() {
  installFakePropertiesStore_();
  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-03', days: '11.0.' });

  var throwingTemplate = { getSheetByName: function() { throw new Error('must not rebuild when cache and tracker agree'); } };
  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Slaw', ['', 0, ''], monthInfo, throwingTemplate, '2026-08-03');
  assert.deepEqual(values, [1, 1, '', 0, '']);
})();

// AC: end-to-end, the symptom that started this issue — a PAX who pre-marks a day 3 out must
// keep their real streak on every team tile, not read as 1.
(function testDashboardPreMarkedFutureDayDoesNotCollapseTeamTileStreak() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 2, 9, 0); }; // "today" = Aug 2

  var row2 = ['', '', '', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score',
    new Date(2026, 7, 1), new Date(2026, 7, 2), new Date(2026, 7, 3), new Date(2026, 7, 5)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 1, '', ''],
    ['Slaw', 'Crucible', '', '', '', '', 3, 0.3, 1, 1, '', 1], // Aug 5 pre-marked
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug-premark': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Anchor', { historyEndDate: '2026-08-02', days: '1111111' });
  // Slaw's window as the pre-marking write left it: Aug 3-4 padded '.', Aug 5 '1'.
  PaxCache.setPaxHistoryEntry_('', 'Slaw', { historyEndDate: '2026-08-05', days: '1111111..1' });

  var monthInfo = { sheetId: 'sheet-aug-premark', trackerUrl: 'https://x/premark', label: 'August 2026', startDate: new Date(2026, 7, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Anchor');

  var result = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-08-02', resolvedContext: handle });
  assert.equal(result.ok, true);

  var slawRow = result.myTeam.filter(function(r) { return r.name === 'Slaw'; })[0];
  assert.equal(slawRow.streak, 7, 'pre-marking a future day must not collapse the streak');
  assert.equal(slawRow.maxStreak30, 7);
  // The month view reads the Tracker row directly and must keep showing the pre-marked day —
  // that asymmetry is exactly what made this bug hard to spot from the UI.
  assert.equal(slawRow.dayValues.length, 2, 'only reported (<= context date) day columns are sent');

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// rollingAverage must stay aligned 1:1 with dayValues/dayDates even when the history window is
// SHORTER than the viewed month — which it always is for a 31-day month (the window caps at
// MAX_STREAK_WINDOW_DAYS_ = 30) and for any prior-month date-nav view. Found live on SIT: a July
// view returned 13 rolling-average points against 31 day columns.
(function testRollingAverageStaysAlignedWhenHistoryIsShorterThanTheMonth() {
  var dayValues = [];
  for (var i = 0; i < 31; i++) dayValues.push(1);
  var historyValues = dayValues.slice(-13); // a window that reaches back only part of the month

  var row = buildDashboardPaxRow_('Slaw', 'Crucible', 20, 20, 5, dayValues, 31, 31, null, historyValues);
  assert.equal(row.rollingAverage.length, dayValues.length,
    'rollingAverage must have exactly one entry per reported day column');
  assert.deepEqual(row.priorMonthDayValues, [], 'no prior-month lead exists in a window this short');
  // Day 0 has only itself in its trailing window; by day 6 the full 7-day window is available.
  assert.equal(row.rollingAverage[0], 1);
  assert.equal(row.rollingAverage[30], 1);
})();

// AC: the window read is one batched PropertiesService call for the whole roster, not one
// getProperty per row (the read runs inside the per-row loop on a quota'd service).
(function testDashboardBatchesHistoryEntryReads() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 2, 9, 0); };

  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 1],
    ['Slaw', 'Crucible', '', '', '', '', 3, 0.3, 1, 1],
    ['Splinter', 'Impala', '', '', '', '', 3, 0.3, 1, 1],
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug-batch': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var PaxCache = require('../script/PaxCache.js');
  ['Anchor', 'Slaw', 'Splinter'].forEach(function(n) {
    PaxCache.setPaxHistoryEntry_('', n, { historyEndDate: '2026-08-02', days: '1111111' });
  });

  var perKeyHistoryReads = 0;
  var realGetProperty = global.PropertiesService.getScriptProperties().getProperty;
  var props = global.PropertiesService.getScriptProperties();
  global.PropertiesService.getScriptProperties = function() {
    return Object.assign({}, props, {
      getProperty: function(k) {
        if (String(k).indexOf('go30hist:') === 0) perKeyHistoryReads++;
        return realGetProperty.call(props, k);
      },
    });
  };

  var monthInfo = { sheetId: 'sheet-aug-batch', trackerUrl: 'https://x/batch', label: 'August 2026', startDate: new Date(2026, 7, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Anchor');
  var result = handleCheckinDashboard_({}, { f3Name: 'Anchor', email: 'a@x.com', dateISO: '2026-08-02', resolvedContext: handle });
  assert.equal(result.ok, true);
  assert.equal(perKeyHistoryReads, 0, 'history entries must come from one batched read, not one getProperty per roster row');

  installFakePropertiesStore_();
  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// F3Go30-csfe.1: a viewer with no row in an otherwise-valid month's Tracker (e.g. previewing a
// just-created next month's roster before signing up) must get the team roster back, not a hard
// not_found — this is the live SIT bug (Axiom checkinWebapp.dashboard.identityMiss, execId
// cc2f1d7d, 2026-08-31/09-01, f3Name 'Little John', monthKey '2026-09') behind the Scorecard's
// future-month roster view (renderScorecardRoster_, static-pages/src/index.html) always erroring
// instead of rendering the already-signed-up PAX.
(function testDashboardReturnsBoardOnlyRosterWhenViewerNotRegisteredInMonth() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 31, 17, 0); }; // "today" = Aug 31
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-sep-preview', trackerUrl: 'https://x/sep', startDate: new Date(2026, 8, 1) };
  };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };

  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 0, 0, '', ''],
    ['Slaw', 'Impala', '', '', '', '', 0, 0, '', ''],
  ];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-sep-preview': {
      getSheetByName: function(n) {
        // Little John hasn't signed up for September yet — absent from Responses AND Tracker.
        if (n === 'Responses') return makeFakeResponsesSheetWithF3Names_(['Anchor', 'Slaw']);
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var result = handleCheckinDashboard_({}, { f3Name: 'Little John', email: 'lj@x.com', dateISO: '2026-09-05' });

  assert.equal(result.ok, true, 'an unregistered-but-existing month must not hard-error');
  assert.equal(result.registered, false);
  assert.equal(result.monthKey, '2026-09');
  var names = [];
  (result.paxBoard || []).forEach(function(g) { (g.members || []).forEach(function(m) { names.push(m.name); }); });
  assert.deepEqual(names.sort(), ['Anchor', 'Slaw'], 'the roster must still list already-registered PAX');
  assert.equal(result.streak, undefined, 'no personal panel data for a viewer with no row in this month');
  assert.equal(result.myTeam, undefined);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// A fresh check-in write-through (handleCheckinSubmit_) advances the PAX's history window —
// verifies the wiring end to end, not just advancePaxHistoryDay_ in isolation (already unit
// tested in test_pax_cache.js).
(function testCheckinSubmitAdvancesHistoryWindow() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Anchor', { historyEndDate: '2026-07-01', days: '1' });

  var fx = makeHandleFixture_(); // 'Anchor' at rowIndex 0, sheet-jul, day columns Jul 1 + Jul 2
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  var result = handleCheckinSubmit_({}, { f3Name: 'Anchor', day: '2026-07-02', value: 1, resolvedContext: handle });
  assert.equal(result.ok, true);
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Anchor'), { historyEndDate: '2026-07-02', days: '11' });

  delete global.SpreadsheetApp;
})();

// ── Write-through PaxCache patch on check-in submit (F3Go30-5nfj.3) ─────────────────────────────
// handleCheckinSubmit_ patches the PAX's own PaxCache row in place instead of deleting it, and
// the dashboard's full-board read builds trackerValues from PaxCache's per-PAX rows + roster
// index instead of a whole-sheet CacheService blob — so a check-in write no longer forces the
// very next dashboard load (for ANY pax on that sheet) to pay for a live full-roster Sheet read.

// handleCheckinSubmit_ patches PaxCache directly — the updated row is readable back from
// PaxCache without any re-read, and the pre-existing full-resolution path is never touched
// (hostileTemplate throws if it is).
(function testSubmitPatchesPaxCacheRowInPlace() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); }; // "today" = Jul 2

  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');
  var hostileTemplate = { getSheetByName: function() { throw new Error('full resolution must not run'); } };

  var res = handleCheckinSubmit_(hostileTemplate, { f3Name: 'Anchor', email: 'a@x.com', day: '2026-07-02', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true);

  // Jul 2 is day-col index 9 (0-based) — the patched row must reflect it without deleting the entry.
  var patched = PaxCache.getPaxCacheRow_('tracker', 'sheet-jul', 'Anchor');
  assert.ok(patched, 'PaxCache row should be patched in place, not deleted');
  assert.equal(patched[9], 1);
  // The rest of the pre-write row is preserved untouched (a true patch, not a rebuilt row).
  assert.equal(patched[0], 'Anchor');
  assert.equal(patched[6], 5);

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// handleCheckinSubmit_'s clearContent (value: null) path patches the cache with an empty string,
// matching what a live re-read of an actually-cleared cell would return.
(function testSubmitClearPatchesPaxCacheWithEmptyString() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };

  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 1, 'Slaw'); // Slaw's Jul 2 (col 9) starts at 1
  var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
    { f3Name: 'Slaw', email: 's@x.com', day: '2026-07-02', value: null, resolvedContext: handle });
  assert.equal(res.ok, true);
  var patched = PaxCache.getPaxCacheRow_('tracker', 'sheet-jul', 'Slaw');
  assert.equal(patched[9], '');

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// End-to-end: once the dashboard's full-board read has warmed PaxCache's roster index + every
// pax's row (one live full-range read), a check-in submit for one pax followed by another
// dashboard read for the OTHER pax reflects the update WITHOUT any further full-range Sheet read
// — the whole point of this write-through patch (F3Go30-5nfj.3).
(function testCheckinWriteThroughAvoidsFullRosterRebuildOnNextDashboardRead() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.DriveApp = { getFileById: function() { return { getLastUpdated: function() { return new Date(1000); } }; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };

  var fx = makeHandleFixture_();

  // Cold dashboard read warms PaxCache's roster index + both pax rows via one live full-range read.
  var coldHandle = buildResolvedContextHandle_(fx.monthInfo, 1, 'Slaw');
  var cold = resolveFullIdentityFromHandle_(coldHandle);
  assert.ok(cold);
  assert.equal(fx.trackerSheet._fullRangeReadCount, 1);

  // Anchor checks in for Jul 2 — write-through patches ONLY Anchor's PaxCache row.
  var anchorHandle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');
  var submitRes = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
    { f3Name: 'Anchor', email: 'a@x.com', day: '2026-07-02', value: 1, resolvedContext: anchorHandle });
  assert.equal(submitRes.ok, true);

  // Slaw's dashboard read afterward assembles the board purely from PaxCache — zero additional
  // full-range Sheet reads — and sees Anchor's patched value in the assembled roster.
  var slawHandle = buildResolvedContextHandle_(fx.monthInfo, 1, 'Slaw');
  var warm = resolveFullIdentityFromHandle_(slawHandle);
  assert.ok(warm);
  assert.equal(fx.trackerSheet._fullRangeReadCount, 1, 'no additional full-roster read after the write-through patch');
  assert.equal(warm.trackerValues[0][9], 1); // Anchor's rowIndex 0, Jul 2 col 9

  delete global.SpreadsheetApp;
  delete global.DriveApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// buildTrackerValuesFromPaxCache_ directly: null on a cold/incomplete cache (no roster index, or
// an indexed pax missing its own row), assembled array in roster order once every row is warm.
(function testBuildTrackerValuesFromPaxCacheDirect() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();

  assert.equal(buildTrackerValuesFromPaxCache_('sheet-empty'), null);

  PaxCache.setPaxRosterIndex_('tracker', 'sheet-warm', { anchor: 0, slaw: 1 });
  // Roster index present but Slaw's own row isn't cached yet -> incomplete -> null.
  PaxCache.setPaxCacheRow_('tracker', 'sheet-warm', 'Anchor', ['Anchor', 'Crucible']);
  assert.equal(buildTrackerValuesFromPaxCache_('sheet-warm'), null);

  PaxCache.setPaxCacheRow_('tracker', 'sheet-warm', 'Slaw', ['Slaw', 'Impala']);
  var values = buildTrackerValuesFromPaxCache_('sheet-warm');
  assert.deepEqual(values, [['Anchor', 'Crucible'], ['Slaw', 'Impala']]);
})();

// ── PaxCache stats folded into checkinWebapp.resolveIdentity.timing (F3Go30-440b.1) ─────────────
// resolveLeanIdentityFromHandle_'s own GasLogger.log call must carry the same PaxCache
// hit/miss/wipe counters every other resolveIdentity.timing call site does — verified here by
// intercepting GasLogger.log rather than by inspecting PaxCache state directly, since the point
// of this issue is that the fields land IN the existing per-request log line, not just that
// PaxCache tracks them (that's test_pax_cache.js's job).
(function testResolveIdentityTimingLogCarriesPaxCacheStats() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  PaxCache.resetPaxCacheRequestStats_();

  var fx = makeHandleFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  try {
    var identity = resolveLeanIdentityFromHandle_(handle);
    assert.ok(identity, 'valid handle should resolve');
  } finally {
    global.GasLogger.log = realLog;
  }

  var timingEvent = loggedEvents.find(function(e) { return e.name === 'checkinWebapp.resolveIdentity.timing'; });
  assert.ok(timingEvent, 'resolveIdentity.timing must be logged');
  assert.equal(typeof timingEvent.payload.paxCacheWiped, 'boolean');
  assert.equal(typeof timingEvent.payload.paxRosterHit, 'number');
  assert.equal(typeof timingEvent.payload.paxRosterMiss, 'number');
  assert.equal(typeof timingEvent.payload.paxRowHit, 'number');
  assert.equal(typeof timingEvent.payload.paxRowMiss, 'number');

  delete global.SpreadsheetApp;
  PaxCache.resetPaxCacheRequestStats_();
})();

// Reset the module-level PropertiesService/CacheService stubs the earlier tests relied on, in case
// any later-added assertion in this file expects the original getProperty-only stub. getProperties()
// mirrors the same always-empty contract (F3Go30-45qt: getPaxRosterIndex_/getPaxCacheRow_ now read
// through the per-execution whole-store memo, not just getProperty()), and the memo itself is
// reset so nothing already warmed against the previous (real) store leaks into what follows.
global.PropertiesService = { getScriptProperties: function() { return { getProperty: function() { return null; }, getProperties: function() { return {}; } }; } };
require('../script/ScriptProperties.js').resetScriptPropertiesSnapshot_();
delete global.SpreadsheetApp;

console.log('test_dashboard_webapp.js: resolved-context handle assertions passed');

// handleCheckinSubmit_ — an explicit day OUTSIDE the identity's anchored month persists to that
// OTHER month's tracker (F3Go30-k5fn.3 AC3), exercising resolveCheckinDayTarget_'s cross-month
// fallback (dashboardWebapp.js) rather than the same-month fast path testSubmitUsesHandleAndSkips
// FullResolution_ above already covers. The July handle is left untouched by the write.
(function testSubmitExplicitDayInDifferentMonthPersistsToThatMonthsTracker() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); }; // "today" = Jul 2
  global.formatRegistrationMonth_ = function() { return 'August 2026'; };

  var fx = makeHandleFixture_(); // identity anchored to July ('sheet-jul'), no Aug day columns
  var augRow2 = ['', '', '', '', '', '', '', '', ''];
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 5)];
  var augPaxRows = [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, '']];
  var augTrackerSheet = makeFakeTrackerSheet_(augRow2, augRow3, augPaxRows);
  // Re-install SpreadsheetApp covering BOTH months — makeHandleFixture_'s own install only knows
  // about 'sheet-jul'; resolveCheckinDayTarget_'s cross-month fallback needs 'sheet-aug' too.
  installFakeSpreadsheetById_({
    'sheet-jul': { getSheetByName: function(n) { return n === 'Tracker' ? fx.trackerSheet : null; } },
    'sheet-aug': { getSheetByName: function(n) { return n === 'Tracker' ? augTrackerSheet : null; } },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };

  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor'); // anchored to July, rowIndex 0
  var hostileTemplate = { getSheetByName: function() { throw new Error('TrackerDB must not be consulted directly'); } };
  var res = handleCheckinSubmit_(hostileTemplate, {
    f3Name: 'Anchor', email: 'a@x.com', day: '2026-08-05', value: 1, resolvedContext: handle,
  });

  assert.equal(res.ok, true);
  // Aug 5 is augTrackerSheet's only day column (0-based idx 8 -> sheet col 9); Anchor is row 4.
  assert.deepEqual(augTrackerSheet._writes, [{ row: 4, col: 9, value: 1 }]);
  assert.deepEqual(fx.trackerSheet._writes, [], 'the July tracker (the identity\'s own anchored month) must not be touched');

  var patchedAug = require('../script/PaxCache.js').getPaxCacheRow_('tracker', 'sheet-aug', 'Anchor');
  assert.ok(patchedAug, 'the write-through patch must land in the AUGUST PaxCache entry, not July\'s');
  assert.equal(patchedAug[8], 1);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// ── Post-write cache derivation / lost update (F3Go30-xg8f, F3Go30-s1a5) ────────────────────
// A cached row derived from the request's PRE-write snapshot is wrong regardless of locking: two
// overlapping check-ins for the same PAX both snapshot the same row, patch different columns, and
// whichever writes the cache last silently drops the other's day (observed in SIT 2026-07-27 —
// spreadsheet correct, dashboard missing yesterday). The cache entry must instead be derived from
// the sheet AFTER the write, with a lock closing the residual ordering window.

/** Fake LockService. failWaitLock:true makes waitLock throw, exercising the lock-unavailable path. */
function installFakeLockService_(opts) {
  opts = opts || {};
  var state = { acquired: 0, released: 0 };
  global.LockService = {
    getScriptLock: function() {
      return {
        waitLock: function() {
          if (opts.failWaitLock) throw new Error('could not obtain lock');
          state.acquired++;
        },
        releaseLock: function() { state.released++; },
      };
    },
  };
  return state;
}

/** makeHandleFixture_ with both of July's day columns blank for Anchor — the "hasn't checked in
 *  for a couple of days" starting state from the original report. */
function makeUncheckedFixture_() {
  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score',
    new Date(2026, 6, 1), new Date(2026, 6, 2)];
  var paxRows = [
    ['Anchor', 'Crucible', '', '', '', '', 0, 0, '', ''],   // rowIndex 0 — Jul 1 (col 8) and Jul 2 (col 9) both blank
    ['Slaw', 'Impala', '', '', '', '', 3, 0.3, 0, 1],
  ];
  var trackerSheet = makeFakeTrackerSheet_(row2, row3, paxRows);
  installFakeSpreadsheetById_({ 'sheet-jul': { getSheetByName: function(n) { return n === 'Tracker' ? trackerSheet : null; } } });
  var monthInfo = { sheetId: 'sheet-jul', trackerUrl: 'https://example/jul', label: 'July 2026', startDate: new Date(2026, 6, 1) };
  return { trackerSheet: trackerSheet, monthInfo: monthInfo };
}

// AC1: the original incident. The TODAY request snapshots the row while both days are blank; the
// concurrent YESTERDAY request's write lands before TODAY's request writes its cache entry. The
// surviving cache entry must contain BOTH days.
(function testConcurrentCheckinsDoNotClobberEachOtherInPaxCache() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installFakeLockService_();
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); }; // "today" = Jul 2

  var fx = makeUncheckedFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  // The concurrent YESTERDAY execution: lands its Jul 1 write on the sheet right after THIS
  // request has read its identity row (so this request's snapshot predates it).
  fx.trackerSheet._afterNextRowRead = function(paxRows) { paxRows[0][8] = 1; };

  var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
    { f3Name: 'Anchor', email: 'a@x.com', day: 'today', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true);

  var cached = PaxCache.getPaxCacheRow_('tracker', 'sheet-jul', 'Anchor');
  assert.ok(cached, 'the PAX row should still be cached');
  assert.equal(cached[9], 1, "today's own write must be in the cached row");
  assert.equal(cached[8], 1, "the concurrent yesterday write must NOT be clobbered by this request's stale snapshot");

  delete global.SpreadsheetApp;
  delete global.LockService;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// AC2: the cached row is derived from post-write SHEET state, not the request's snapshot — proven
// on a column this request never touches. Raw Score (col 6) is formula-computed in the real sheet,
// so this is also F3Go30-s1a5's stale-score symptom: same root cause, same fix.
(function testCheckinCacheRowIsDerivedFromPostWriteSheetState() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installFakeLockService_();
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };

  var fx = makeUncheckedFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');
  // Stand-in for the sheet's own formula recalc after the write: Raw Score moves 0 -> 1 in a
  // column this request never writes to.
  fx.trackerSheet._afterNextRowRead = function(paxRows) { paxRows[0][6] = 1; };

  var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
    { f3Name: 'Anchor', email: 'a@x.com', day: 'today', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true);

  var cached = PaxCache.getPaxCacheRow_('tracker', 'sheet-jul', 'Anchor');
  assert.equal(cached[6], 1, 'cached row must carry the SHEET\'s post-write value, not the pre-write snapshot\'s');
  assert.equal(cached[9], 1);

  delete global.SpreadsheetApp;
  delete global.LockService;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// F3Go30-y0pw AC1/AC3: the WRITE-PATH portion of a steady-state (same-month, resolved-context
// handle) check-in — i.e. after resolveLeanIdentityFromHandle_'s own row read, which resolves
// identity and is unaffected by this bead (see resolveCheckinDayTarget_'s docstring: the target
// day/column/row all come from that already-resolved identity, at no extra Sheets cost) — issues
// exactly ONE further Sheets read (the post-write full-row re-read) and ONE Sheets write, sharing
// ONE lock acquisition. Total reads for the whole call are therefore 2 (1 identity + 1 post-write
// refresh), down from 2 today too — the removed cell.getFormula() probe was never a getValues()
// call, so it never showed up in this counter; makeFakeTrackerSheet_'s getRange() no longer even
// implements getFormula() (see its definition above), so this fixture would throw outright if the
// removed probe were ever reintroduced. The precise "one read, one write, one lock inside the
// write path itself" claim is unit-tested directly against refreshPaxCacheRowAndAdvanceHistoryForCheckin_
// in test_pax_cache.js, where there is no identity-resolution read to net out.
(function testCheckinSteadyStateReadWriteLockCounts() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var lockState = installFakeLockService_();
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };

  var fx = makeUncheckedFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
    { f3Name: 'Anchor', email: 'a@x.com', day: 'today', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true);

  assert.equal(fx.trackerSheet._singleRowReadCount, 2,
    'identity resolution\'s own row read (1) plus the post-write full-row re-read (1) — no cell.getFormula() read to add a third');
  assert.equal(fx.trackerSheet._writes.length, 1, 'exactly one Sheets write — the day cell');
  assert.equal(lockState.acquired, 1, 'exactly one LockService.getScriptLock() acquisition, down from two');
  assert.equal(lockState.released, 1, 'the one lock acquired must also be released exactly once');

  delete global.SpreadsheetApp;
  delete global.LockService;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// F3Go30-y0pw D3/AC5: the post-write re-read validates the row's own name column against the PAX
// this write was for. A row whose name no longer matches (e.g. an unrelated structural edit moved
// rows around after the write, without ever firing onEdit — D1's accepted residual risk) must
// never be cached: delete-and-log instead, same convention as the wrong-row-bind fix (F3Go30-a2hq).
(function testCheckinPostWriteRowNameMismatchDeletesCacheAndLogs() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installFakeLockService_();
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };

  var fx = makeUncheckedFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');
  // Simulate row 4 having been shifted to a different PAX between this request's identity
  // resolution and its post-write re-read (a structural edit that never fired onEdit).
  fx.trackerSheet._afterNextRowRead = function(paxRows) { paxRows[0][0] = 'SomeoneElse'; };

  // Prime a stale cached row for Anchor first, so we can prove it gets DELETED, not left in place.
  PaxCache.setPaxCacheRow_('tracker', 'sheet-jul', 'Anchor', ['Anchor', 'stale']);

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  var res;
  try {
    res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
      { f3Name: 'Anchor', email: 'a@x.com', day: 'today', value: 1, resolvedContext: handle });
  } finally {
    global.GasLogger.log = realLog;
  }
  assert.equal(res.ok, true, 'the check-in write itself still succeeds — only the cache write is refused');

  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul', 'Anchor'), null,
    'a name mismatch on the post-write re-read must delete the cache entry, never cache the wrong row');
  var mismatchLog = loggedEvents.find(function(e) { return e.name === 'refreshPaxCacheRowFromSheet_.rowNameMismatch'; });
  assert.ok(mismatchLog, 'the mismatch must be logged');
  assert.equal(mismatchLog.payload.expected, 'Anchor');
  assert.equal(mismatchLog.payload.actual, 'SomeoneElse');

  delete global.SpreadsheetApp;
  delete global.LockService;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// AC4: if the lock can't be acquired, the entry is DELETED rather than written from a derivation
// that can't be guaranteed ordered — the next reader rebuilds live. Correctness over cache hit.
(function testCheckinDropsCachedRowWhenLockUnavailable() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installFakeLockService_({ failWaitLock: true });
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };

  var fx = makeUncheckedFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
    { f3Name: 'Anchor', email: 'a@x.com', day: 'today', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true, 'a lock failure must not fail the check-in — the sheet write still succeeded');
  assert.deepEqual(fx.trackerSheet._writes, [{ row: 4, col: 10, value: 1 }], 'the day cell is still written');
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul', 'Anchor'), null,
    'cached row must be dropped, not written from an unordered derivation');
  // F3Go30-y0pw AC4: BOTH lock-failure fallbacks must survive the D4 merge into one lock
  // acquisition — the row above, and the history-window advance skipped here.
  assert.equal(PaxCache.getPaxHistoryEntry_('', 'Anchor'), null,
    'the history-window advance must also be skipped on a lock failure, not just the row refresh');

  delete global.SpreadsheetApp;
  delete global.LockService;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// F3Go30-dyj9: the checkinWebapp.checkin telemetry event must carry lockFailed count + lock wait
// duration, so whether the single global script lock is actually contended at current scale is
// answerable from data. Verified by intercepting GasLogger.log on the checkin event itself, the
// same convention testResolveIdentityTimingLogCarriesPaxCacheStats above uses for the
// resolveIdentity.timing event — the point is that the fields land IN the request's own log line.
(function testCheckinLogCarriesPaxLockStats() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installFakeLockService_({ failWaitLock: true });
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };
  PaxCache.resetPaxCacheRequestStats_();

  var fx = makeUncheckedFixture_();
  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor');

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  try {
    var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('full resolution must not run'); } },
      { f3Name: 'Anchor', email: 'a@x.com', day: 'today', value: 1, resolvedContext: handle });
    assert.equal(res.ok, true, 'a lock failure must not fail the check-in');
  } finally {
    global.GasLogger.log = realLog;
  }

  var checkinEvent = loggedEvents.find(function(e) { return e.name === 'checkinWebapp.checkin'; });
  assert.ok(checkinEvent, 'checkinWebapp.checkin must be logged');
  assert.equal(typeof checkinEvent.payload.paxLockFailed, 'number');
  assert.equal(typeof checkinEvent.payload.paxLockWaitMs, 'number');
  // F3Go30-y0pw D4/AC3: the PaxCache row refresh and the history-window advance now share ONE
  // lock acquisition on this write path (refreshPaxCacheRowAndAdvanceHistoryForCheckin_), down
  // from the two independent acquisitions this test used to pin — with the fake lock failing
  // every waitLock(), exactly one failure is now counted.
  assert.equal(checkinEvent.payload.paxLockFailed, 1);

  delete global.SpreadsheetApp;
  delete global.LockService;
  global.resolveContextDate_ = function() { return new Date(); };
  PaxCache.resetPaxCacheRequestStats_();
})();

// AC3: the cross-month branch of resolveCheckinDayTarget_ carries the identical hazard and must go
// through the same shared derivation — not a hand-copied second implementation.
(function testCrossMonthCheckinCacheRowIsAlsoDerivedFromPostWriteSheetState() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installFakeLockService_();
  global.resolveContextDate_ = function() { return new Date(2026, 6, 2, 9, 0); };
  global.formatRegistrationMonth_ = function() { return 'August 2026'; };

  var fx = makeHandleFixture_();
  var augTrackerSheet = makeFakeTrackerSheet_(
    ['', '', '', '', '', '', '', '', ''],
    ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 5), new Date(2026, 7, 6)],
    [['Anchor', 'Crucible', '', '', '', '', 0, 0, '', '']]
  );
  installFakeSpreadsheetById_({
    'sheet-jul': { getSheetByName: function(n) { return n === 'Tracker' ? fx.trackerSheet : null; } },
    'sheet-aug': { getSheetByName: function(n) { return n === 'Tracker' ? augTrackerSheet : null; } },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };

  // A concurrent execution marks Aug 6 (col 9) in the August sheet after this request has read
  // Anchor's August row.
  augTrackerSheet._afterNextRowRead = function(paxRows) { paxRows[0][9] = 1; };

  var handle = buildResolvedContextHandle_(fx.monthInfo, 0, 'Anchor'); // anchored to July
  var res = handleCheckinSubmit_({ getSheetByName: function() { throw new Error('TrackerDB must not be consulted directly'); } },
    { f3Name: 'Anchor', email: 'a@x.com', day: '2026-08-05', value: 1, resolvedContext: handle });
  assert.equal(res.ok, true);

  var cachedAug = PaxCache.getPaxCacheRow_('tracker', 'sheet-aug', 'Anchor');
  assert.ok(cachedAug);
  assert.equal(cachedAug[8], 1, "this request's own Aug 5 write");
  assert.equal(cachedAug[9], 1, 'the concurrent Aug 6 write must survive in the cross-month path too');

  delete global.SpreadsheetApp;
  delete global.LockService;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.resolveContextDate_ = function() { return new Date(); };
})();

console.log('test_dashboard_webapp.js: post-write cache derivation assertions passed');

// ── availableMonths / registeredMonthKeys + monthGrid action (F3Go30-k5fn.1) ──────────────

var TRACKER_DB_HEADERS_TEST_ = [
  'Date Modified', 'StartDate', 'SpreadsheetName', 'ShortTracker', 'TrackerURL', 'ShortHC', 'HC URL',
  'SheetId', 'FormId', 'TotalPAX', 'TotalTeams', 'AverageScore',
  'LastSignupAt', 'TriggersInitializedAt', 'LastMinusOneRunAt', 'LastNagRunAt',
];

function trackerDbRow_(sheetId, startDate) {
  var row = new Array(TRACKER_DB_HEADERS_TEST_.length).fill('');
  row[TRACKER_DB_HEADERS_TEST_.indexOf('SheetId')] = sheetId;
  row[TRACKER_DB_HEADERS_TEST_.indexOf('StartDate')] = startDate;
  row[TRACKER_DB_HEADERS_TEST_.indexOf('TrackerURL')] = 'https://x/' + sheetId;
  return row;
}

var PAX_DB_HEADERS_TEST_ = [
  'SheetId', 'Date', 'F3 Name', 'Team', 'WHO', 'WHAT', 'HOW', 'Comments',
  'Hit', 'Miss', 'NoCheckin', 'Fellowship', 'Q Point', 'Inspire', 'EHing FNG',
  'Email', 'Team Type', 'Other Team', 'Phone', 'NAG Email',
];

function paxDbRow_(sheetId, f3Name) {
  var row = new Array(PAX_DB_HEADERS_TEST_.length).fill('');
  row[PAX_DB_HEADERS_TEST_.indexOf('SheetId')] = sheetId;
  row[PAX_DB_HEADERS_TEST_.indexOf('F3 Name')] = f3Name;
  return row;
}

function makeFakeDataRangeSheet_(rows) {
  return { getDataRange: function() { return { getValues: function() { return rows; } }; } };
}

(function testBuildMonthNavigationPayloadOrdersAvailableMonthsChronologically() {
  global.formatRegistrationMonth_ = function(d) {
    return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][d.getMonth()] + ' ' + d.getFullYear();
  };
  var fakeSpreadsheet = {
    // F3Go30-m732: buildMonthNavigationPayload_dw_ now caches the derived availableMonths per
    // spreadsheet id — a distinct id per test fixture keeps this test's own TrackerDB read from
    // ever being served by another block's cached entry (all 4 blocks below share one
    // PropertiesService-backed fake store for the rest of this file's run).
    getId: function() { return 'ss-nav-chronological'; },
    getSheetByName: function(name) {
      if (name === 'TrackerDB') {
        return makeFakeDataRangeSheet_([
          TRACKER_DB_HEADERS_TEST_,
          trackerDbRow_('sheet-aug', new Date(2026, 7, 1)),
          trackerDbRow_('sheet-jun', new Date(2026, 5, 1)),
          trackerDbRow_('sheet-jul', new Date(2026, 6, 1)),
        ]);
      }
      if (name === 'PaxDB') {
        return makeFakeDataRangeSheet_([
          PAX_DB_HEADERS_TEST_,
          paxDbRow_('sheet-jun', 'Anchor'),
          paxDbRow_('sheet-jul', 'Anchor'),
          paxDbRow_('sheet-aug', 'Someone Else'),
        ]);
      }
      return null;
    },
  };

  // AC1: availableMonths covers every TrackerDB month, ascending chronological order.
  var nav = buildMonthNavigationPayload_dw_(fakeSpreadsheet, 'Anchor');
  assert.deepEqual(nav.availableMonths.map(function(m) { return m.monthKey; }), ['2026-06', '2026-07', '2026-08']);
  assert.equal(nav.availableMonths[0].label, 'June 2026');
  assert.equal(nav.availableMonths[0].startDateIso, '2026-06-01');
  // AC2: registeredMonthKeys lists only months where this PAX (Anchor) has a PaxDB row.
  assert.deepEqual(nav.registeredMonthKeys.sort(), ['2026-06', '2026-07']);

  delete global.formatRegistrationMonth_;
})();

(function testBuildMonthNavigationPayloadReadsPaxDbOnceNotPerMonth() {
  var paxDbReadCount = 0;
  global.formatRegistrationMonth_ = function() { return 'x'; };
  var fakeSpreadsheet = {
    getId: function() { return 'ss-nav-paxdb-once'; },
    getSheetByName: function(name) {
      if (name === 'TrackerDB') {
        return makeFakeDataRangeSheet_([
          TRACKER_DB_HEADERS_TEST_,
          trackerDbRow_('sheet-a', new Date(2026, 0, 1)),
          trackerDbRow_('sheet-b', new Date(2026, 1, 1)),
          trackerDbRow_('sheet-c', new Date(2026, 2, 1)),
        ]);
      }
      if (name === 'PaxDB') {
        paxDbReadCount++;
        return makeFakeDataRangeSheet_([PAX_DB_HEADERS_TEST_, paxDbRow_('sheet-b', 'Anchor')]);
      }
      return null;
    },
  };

  // AC3: a single Template-resident PaxDB read backs registeredMonthKeys, not a per-month loop —
  // three TrackerDB months above must still only cost one PaxDB getSheetByName/getDataRange call.
  buildMonthNavigationPayload_dw_(fakeSpreadsheet, 'Anchor');
  assert.equal(paxDbReadCount, 1);

  delete global.formatRegistrationMonth_;
})();

(function testBuildMonthNavigationPayloadNoNameNeverConsultsPaxDb() {
  var paxDbCalled = false;
  global.formatRegistrationMonth_ = function() { return 'x'; };
  var fakeSpreadsheet = {
    getId: function() { return 'ss-nav-no-name'; },
    getSheetByName: function(name) {
      if (name === 'TrackerDB') return makeFakeDataRangeSheet_([TRACKER_DB_HEADERS_TEST_, trackerDbRow_('sheet-jul', new Date(2026, 6, 1))]);
      if (name === 'PaxDB') { paxDbCalled = true; return makeFakeDataRangeSheet_([PAX_DB_HEADERS_TEST_]); }
      return null;
    },
  };
  var nav = buildMonthNavigationPayload_dw_(fakeSpreadsheet, '');
  assert.deepEqual(nav.registeredMonthKeys, []);
  assert.equal(paxDbCalled, false, 'no PaxDB read when f3Name is unknown (anti-enumeration)');

  delete global.formatRegistrationMonth_;
})();

// F3Go30-m732: the derived availableMonths (TrackerDB half only) is cached per spreadsheet id,
// write-through invalidated at TrackerDB mutation points — a second call for the SAME spreadsheet
// must not re-read TrackerDB at all, and invalidateTrackerDbAvailableMonthsCache_ (go30tools.js,
// called by _updateTrackerDB and CreateNewTracker.js's tracker-creation writer) must force a
// fresh read on the next call rather than keep serving the stale cached set.
(function testBuildMonthNavigationPayloadCachesAvailableMonthsPerSpreadsheet() {
  var invalidateTrackerDbAvailableMonthsCache_ = require('../script/go30tools.js').invalidateTrackerDbAvailableMonthsCache_;
  var trackerDbReadCount = 0;
  global.formatRegistrationMonth_ = function(d) { return 'Month ' + (d.getMonth() + 1); };
  var months = [
    TRACKER_DB_HEADERS_TEST_,
    trackerDbRow_('sheet-1', new Date(2026, 0, 1)),
  ];
  var fakeSpreadsheet = {
    getId: function() { return 'ss-nav-cache'; },
    getSheetByName: function(name) {
      if (name === 'TrackerDB') {
        trackerDbReadCount++;
        return makeFakeDataRangeSheet_(months);
      }
      return null;
    },
  };

  var first = buildMonthNavigationPayload_dw_(fakeSpreadsheet, '');
  var second = buildMonthNavigationPayload_dw_(fakeSpreadsheet, '');
  assert.equal(trackerDbReadCount, 1, 'the second call for the same spreadsheet must be a cache hit, not a second TrackerDB read');
  assert.deepEqual(second.availableMonths, first.availableMonths);

  // Simulate a TrackerDB mutation (a new month landing) and invalidate, as _updateTrackerDB /
  // CreateNewTracker.js's writer would.
  months.push(trackerDbRow_('sheet-2', new Date(2026, 1, 1)));
  invalidateTrackerDbAvailableMonthsCache_(fakeSpreadsheet);

  var third = buildMonthNavigationPayload_dw_(fakeSpreadsheet, '');
  assert.equal(trackerDbReadCount, 2, 'invalidation must force a fresh TrackerDB read on the next call');
  assert.deepEqual(third.availableMonths.map(function(m) { return m.monthKey; }), ['2026-01', '2026-02']);

  // A different spreadsheet must never be served from this one's cache entry.
  var otherSpreadsheet = {
    getId: function() { return 'ss-nav-cache-other'; },
    getSheetByName: function(name) {
      if (name === 'TrackerDB') return makeFakeDataRangeSheet_([TRACKER_DB_HEADERS_TEST_, trackerDbRow_('sheet-x', new Date(2026, 4, 1))]);
      return null;
    },
  };
  var other = buildMonthNavigationPayload_dw_(otherSpreadsheet, '');
  assert.deepEqual(other.availableMonths.map(function(m) { return m.monthKey; }), ['2026-05']);

  delete global.formatRegistrationMonth_;
})();

// handleMonthGrid_ — AC4-AC7: accepts {date|monthKey, f3Name, email}, delegates to
// resolveDashboardMonth_ / resolvePaxRowIndex_ / buildMonthGridEntries_, and returns
// registered:false (not an error) when the PAX has no row in an existing tracker.
(function testHandleMonthGridNoTrackerForDateReturnsError() {
  // No resolveTrackerForContextDate stub installed -> resolveDashboardMonth_'s try/catch swallows
  // the miss and returns null, exactly like a genuine "no TrackerDB row for this date" (AC5).
  var res = handleMonthGrid_({}, { monthKey: '2026-11', f3Name: 'Anchor', email: 'anchor@x.com' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'no_tracker_for_date');
})();

(function testHandleMonthGridRegisteredPaxReturnsMonthGridViaHelpers() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-sep', trackerUrl: 'https://x/sep', startDate: new Date(2026, 8, 1) };
  };
  installFakeSpreadsheetById_({
    'sheet-sep': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 0]]
          );
        }
        if (n === 'Responses') {
          return makeLeanIdentityResponsesSheet_([
            ['', 'anchor@x.com', 'Yes', 'Anchor', 'AO', 'Crucible', '', 'W', 'W', 'W', '', '', ''],
          ]);
        }
        return null;
      },
    },
  });

  var res = handleMonthGrid_({}, { monthKey: '2026-09', f3Name: 'Anchor', email: 'anchor@x.com' });
  assert.equal(res.ok, true);
  assert.equal(res.registered, true);
  assert.equal(res.monthKey, '2026-09');
  assert.equal(res.monthLabel, 'September 2026');
  assert.equal(res.trackerUrl, 'https://x/sep');
  assert.deepEqual(res.monthGrid, [
    { dateIso: '2026-09-01', status: 'done' },
    { dateIso: '2026-09-02', status: 'missed' },
  ]);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// Copilot review (PR#4 follow-up, F3Go30-9jsa): "registered" must mirror
// resolveCheckinIdentityLean_'s definition (a live, non-DELETED Responses row) — a Tracker row
// alone isn't enough. A DELETED Responses row (ADR-008 email-change convention) with a
// not-yet-cleaned-up Tracker row must still come back registered:false.
(function testHandleMonthGridDeletedResponsesRowIsNotRegisteredDespiteTrackerRow() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-sep-deleted', trackerUrl: 'https://x/sep', startDate: new Date(2026, 8, 1) };
  };
  installFakeSpreadsheetById_({
    'sheet-sep-deleted': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 0]]
          );
        }
        if (n === 'Responses') {
          return makeLeanIdentityResponsesSheet_([
            ['', 'anchor@x.com', 'DELETED', 'Anchor', 'AO', 'Crucible', '', 'W', 'W', 'W', '', '', ''],
          ]);
        }
        return null;
      },
    },
  });

  var res = handleMonthGrid_({}, { monthKey: '2026-09', f3Name: 'Anchor', email: 'anchor@x.com' });
  assert.equal(res.ok, true);
  assert.equal(res.registered, false, 'DELETED Responses row must not read as registered');
  assert.deepEqual(res.monthGrid, []);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// F3Go30-ilqx: a Tracker row exists for this PAX, but the month has no Responses sheet at all
// (or the layout cache is cold and the sheet is genuinely absent) — this success/notRegistered
// return previously logged nothing at all. Every other "not registered" outcome above already
// logs checkinWebapp.monthGrid.result; this closes the last silent success path.
(function testHandleMonthGridNoResponsesSheetLogsResultEvent() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.formatRegistrationMonth_ = function() { return 'November 2026'; };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-nov-noresp', trackerUrl: 'https://x/nov', startDate: new Date(2026, 10, 1) };
  };
  installFakeSpreadsheetById_({
    'sheet-nov-noresp': {
      getSheetByName: function(n) {
        if (n !== 'Tracker') return null; // no Responses sheet at all
        return makeFakeTrackerSheet_(
          ['', '', '', '', '', '', '', '', ''],
          ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 10, 1)],
          [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1]]
        );
      },
    },
  });

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  var res;
  try {
    res = handleMonthGrid_({}, { monthKey: '2026-11', f3Name: 'Anchor', email: 'anchor@x.com' });
  } finally {
    global.GasLogger.log = realLog;
  }

  assert.equal(res.ok, true);
  assert.equal(res.registered, false);

  var resultEvent = loggedEvents.find(function(e) { return e.name === 'checkinWebapp.monthGrid.result'; });
  assert.ok(resultEvent, 'checkinWebapp.monthGrid.result must be logged even with no Responses sheet');
  assert.equal(resultEvent.payload.registered, false);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

(function testHandleMonthGridUnregisteredPaxReturnsOkNotError() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.formatRegistrationMonth_ = function() { return 'October 2026'; };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-oct', trackerUrl: 'https://x/oct', startDate: new Date(2026, 9, 1) };
  };
  installFakeSpreadsheetById_({
    'sheet-oct': {
      getSheetByName: function(n) {
        if (n !== 'Tracker') return null;
        return makeFakeTrackerSheet_(
          ['', '', '', '', '', '', '', '', ''],
          ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 9, 1)],
          [['SomeoneElse', 'Crucible', '', '', '', '', 5, 0.5, 1]]
        );
      },
    },
  });

  // AC6: a tracker exists for this month, but the requesting PAX has no row in it -> ok:true,
  // registered:false — never an error response.
  var res = handleMonthGrid_({}, { monthKey: '2026-10', f3Name: 'Anchor', email: 'anchor@x.com' });
  assert.equal(res.ok, true);
  assert.equal(res.registered, false);
  assert.deepEqual(res.monthGrid, []);
  assert.equal(res.error, undefined);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

console.log('test_dashboard_webapp.js: month navigation / monthGrid assertions passed');

// ── handlePaxGoals_ (F3Go30-uz9e.4: PAX data model migration Slice 2) ────────────────────────
// New f3Name-keyed goals record read as a fast path ahead of the existing Responses-row fetch —
// a cache hit must skip resolveCheckinIdentityLean_/the Responses sheet entirely; a miss must
// fall straight through to today's existing behavior (invariant 8, §4: a missing entry is a
// miss, never rendered as an empty goals set).
//
// Several earlier tests in this file (the post-write cache derivation block above) `delete
// global.LockService` for their own lock-unavailable scenarios and never restore it — a
// pre-existing fixture-pollution gap (same class as F3Go30-lem7/vecg's signup-validation fixture
// pollution fix), not something this slice introduces. upsertPaxGoalsForMonth_ (PaxCache.js) is
// itself lock-guarded, so it surfaces that ambient pollution the moment a test here calls it;
// reinstalling a plain always-granted lock explicitly avoids depending on suite ordering.
global.LockService = { getScriptLock: function() { return { waitLock: function() {}, releaseLock: function() {} }; } };

(function testHandlePaxGoalsMissingF3NameIsAnError() {
  assert.deepEqual(handlePaxGoals_({}, {}), { ok: false, error: 'missing_f3Name' });
})();

(function testHandlePaxGoalsCacheHitSkipsResponsesFetchEntirely() {
  installFakePropertiesStore_();
  var templateSpreadsheet = {
    getId: function() { return 'scope-goals-hit'; },
    // Any attempt to open a spreadsheet on a cache hit is a bug — the whole point of the fast
    // path is skipping the Responses-row resolution.
    getSheetByName: function() { throw new Error('must not consult Config/TrackerDB on a goals cache hit'); },
  };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-throws', trackerUrl: 'https://x', startDate: new Date(2026, 8, 1) };
  };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  global.SpreadsheetApp = {
    openById: function() { throw new Error('must not open any spreadsheet on a goals cache hit'); },
  };

  upsertPaxGoalsForMonth_dwTest_(paxHistoryScopeId_dw_(templateSpreadsheet), 'Anchor', '2026-09', 'WhoVal', 'WhatVal', 'HowVal');

  var res = handlePaxGoals_(templateSpreadsheet, { f3Name: 'Anchor', monthKey: '2026-09' });
  assert.deepEqual(res, { ok: true, f3Name: 'Anchor', goals: { who: 'WhoVal', what: 'WhatVal', how: 'HowVal' } });

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

(function testHandlePaxGoalsMissFallsThroughToResponsesRow() {
  installFakePropertiesStore_();
  var templateSpreadsheet = { getId: function() { return 'scope-goals-miss'; } };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-sep-goals', trackerUrl: 'https://x/sep', startDate: new Date(2026, 8, 1) };
  };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  installFakeSpreadsheetById_({
    'sheet-sep-goals': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 0]]
          );
        }
        if (n === 'Responses') {
          return makeLeanIdentityResponsesSheet_([
            ['', 'anchor@x.com', 'Yes', 'Anchor', 'AO', 'Crucible', '', 'RespWho', 'RespWhat', 'RespHow', '', '', ''],
          ]);
        }
        return null;
      },
    },
  });

  // No goals record written — a genuine miss (no entry at all for this scope/name).
  var res = handlePaxGoals_(templateSpreadsheet, { f3Name: 'Anchor', monthKey: '2026-09' });
  assert.deepEqual(res, { ok: true, f3Name: 'Anchor', goals: { who: 'RespWho', what: 'RespWhat', how: 'RespHow' } });

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

(function testHandlePaxGoalsMonthKeyEntryPresentButWrongMonthStillFallsThrough() {
  installFakePropertiesStore_();
  var templateSpreadsheet = { getId: function() { return 'scope-goals-wrongmonth'; } };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-sep-goals2', trackerUrl: 'https://x/sep', startDate: new Date(2026, 8, 1) };
  };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  installFakeSpreadsheetById_({
    'sheet-sep-goals2': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 0]]
          );
        }
        if (n === 'Responses') {
          return makeLeanIdentityResponsesSheet_([
            ['', 'anchor@x.com', 'Yes', 'Anchor', 'AO', 'Crucible', '', 'RespWho', 'RespWhat', 'RespHow', '', '', ''],
          ]);
        }
        return null;
      },
    },
  });

  // An entry exists, but for a DIFFERENT month — exact-match only (findPaxGoalsForMonth_), no
  // nearest/most-recent fallback, so this is still a miss that falls through to Responses.
  upsertPaxGoalsForMonth_dwTest_(paxHistoryScopeId_dw_(templateSpreadsheet), 'Anchor', '2026-06', 'OldWho', 'OldWhat', 'OldHow');
  var res = handlePaxGoals_(templateSpreadsheet, { f3Name: 'Anchor', monthKey: '2026-09' });
  assert.deepEqual(res.goals, { who: 'RespWho', what: 'RespWhat', how: 'RespHow' });

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

(function testHandlePaxGoalsWithoutMonthKeyIsBackwardCompatible() {
  // An installed client that never sends monthKey must keep getting current-month goals via the
  // existing Responses-row path, unaffected by the new cache lookup (which simply misses since
  // nothing was ever written for this scope/name).
  installFakePropertiesStore_();
  var templateSpreadsheet = { getId: function() { return 'scope-goals-nomkey'; } };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-cur', trackerUrl: 'https://x/cur', startDate: new Date(2026, 8, 1) };
  };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  installFakeSpreadsheetById_({
    'sheet-cur': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 0]]
          );
        }
        if (n === 'Responses') {
          return makeLeanIdentityResponsesSheet_([
            ['', 'anchor@x.com', 'Yes', 'Anchor', 'AO', 'Crucible', '', 'RespWho', 'RespWhat', 'RespHow', '', '', ''],
          ]);
        }
        return null;
      },
    },
  });

  var res = handlePaxGoals_(templateSpreadsheet, { f3Name: 'Anchor' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.goals, { who: 'RespWho', what: 'RespWhat', how: 'RespHow' });

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// Code-review regression: an explicit payload.monthKey for a PAST month must win over an echoed
// resolvedContext handle describing the VIEWER's CURRENT month — the handle fast path is only a
// same-month shortcut, never a reason to ignore a different requested monthKey (that would defeat
// point-in-time reporting whenever a client happens to already hold a handle, i.e. almost always).
(function testHandlePaxGoalsExplicitMonthKeyOverridesCurrentMonthHandle() {
  installFakePropertiesStore_();
  var templateSpreadsheet = { getId: function() { return 'scope-goals-handle-override'; } };
  global.formatRegistrationMonth_ = function() { return 'June 2026'; };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-jun-goals', trackerUrl: 'https://x/jun', startDate: new Date(2026, 5, 1) };
  };
  installFakeSpreadsheetById_({
    'sheet-jun-goals': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 5, 1)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1]]
          );
        }
        if (n === 'Responses') {
          return makeLeanIdentityResponsesSheet_([
            ['', 'anchor@x.com', 'Yes', 'Anchor', 'AO', 'Crucible', '', 'JuneWho', 'JuneWhat', 'JuneHow', '', '', ''],
          ]);
        }
        return null;
      },
    },
    // The viewer's handle points at AUGUST — if it wins, this hostile fixture would be opened
    // and this test would fail loudly instead of silently returning the wrong month's goals.
    'sheet-aug-handle': {
      getSheetByName: function() { throw new Error('must not resolve the handle\'s month when payload.monthKey differs'); },
    },
  });

  var handle = { sheetId: 'sheet-aug-handle', monthKey: '2026-08', startDateIso: '2026-08-01', trackerUrl: 'https://x/aug', label: 'August 2026', rowIndex: 0, f3Name: 'Anchor' };
  var res = handlePaxGoals_(templateSpreadsheet, { f3Name: 'Anchor', monthKey: '2026-06', resolvedContext: handle, dateISO: '2026-08-15' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.goals, { who: 'JuneWho', what: 'JuneWhat', how: 'JuneHow' });

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

(function testHandlePaxGoalsNotFoundReturnsError() {
  installFakePropertiesStore_();
  var templateSpreadsheet = { getId: function() { return 'scope-goals-notfound'; } };
  global.resolveTrackerForContextDate = function() {
    return { sheetId: 'sheet-empty-goals', trackerUrl: 'https://x', startDate: new Date(2026, 8, 1) };
  };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  installFakeSpreadsheetById_({
    'sheet-empty-goals': {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1)],
            [['SomeoneElse', 'Crucible', '', '', '', '', 5, 0.5, 1]]
          );
        }
        return null;
      },
    },
  });

  var res = handlePaxGoals_(templateSpreadsheet, { f3Name: 'Anchor', monthKey: '2026-09' });
  assert.deepEqual(res, { ok: false, error: 'not_found' });

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();


// F3Go30-ni6z: every exit path of handlePaxGoals_ emits exactly one checkinWebapp.paxDetail event
// carrying an outcome, and the response shape is unchanged. Goal VALUES are never logged — only
// counts and, for an empty set read from Responses, the header names the goals were read from.
(function testHandlePaxGoalsLogsOneOutcomePerExitPath() {
  function capture(fn) {
    var events = [];
    var realLog = global.GasLogger.log;
    global.GasLogger.log = function(name, payload) { if (name === 'checkinWebapp.paxDetail') events.push(payload); };
    var out = { result: undefined, thrown: null };
    try { out.result = fn(); } catch (e) { out.thrown = e; } finally { global.GasLogger.log = realLog; }
    out.events = events;
    return out;
  }
  function installSep(sheetId, responsesRows, responsesThrows) {
    global.resolveTrackerForContextDate = function() {
      return { sheetId: sheetId, trackerUrl: 'https://x/sep', startDate: new Date(2026, 8, 1) };
    };
    global.formatRegistrationMonth_ = function() { return 'September 2026'; };
    var byId = {};
    byId[sheetId] = {
      getSheetByName: function(n) {
        if (n === 'Tracker') {
          return makeFakeTrackerSheet_(
            ['', '', '', '', '', '', '', '', '', ''],
            ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 8, 1), new Date(2026, 8, 2)],
            [['Anchor', 'Crucible', '', '', '', '', 5, 0.5, 1, 0], ['Blank', 'Crucible', '', '', '', '', 0, 0, '', '']]
          );
        }
        if (n === 'Responses') {
          if (responsesThrows) throw new Error('Responses unavailable');
          return makeLeanIdentityResponsesSheet_(responsesRows);
        }
        return null;
      },
    };
    installFakeSpreadsheetById_(byId);
  }
  function cleanup() {
    delete global.SpreadsheetApp;
    delete global.resolveTrackerForContextDate;
    delete global.formatRegistrationMonth_;
  }
  var rows = [
    ['', 'anchor@x.com', 'Yes', 'Anchor', 'AO', 'Crucible', '', 'SecretWho', 'SecretWhat', '', '', '', ''],
    ['', 'blank@x.com', 'Yes', 'Blank', 'AO', 'Crucible', '', '', '', '', '', '', ''],
  ];

  // missing_f3Name
  var c = capture(function() { return handlePaxGoals_({}, {}); });
  assert.deepEqual(c.result, { ok: false, error: 'missing_f3Name' });
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].outcome, 'missing_f3Name');

  // ok (Responses, 2 of 3 goals answered)
  installFakePropertiesStore_();
  installSep('sheet-ni6z-ok', rows);
  c = capture(function() { return handlePaxGoals_({ getId: function() { return 'scope-ni6z-ok'; } }, { f3Name: 'Anchor', monthKey: '2026-09' }); });
  assert.deepEqual(c.result, { ok: true, f3Name: 'Anchor', goals: { who: 'SecretWho', what: 'SecretWhat', how: '' } });
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].outcome, 'ok');
  assert.equal(c.events[0].goalCount, 2);
  assert.equal(c.events[0].goalsEmpty, false);
  assert.equal(c.events[0].source, 'responses');
  assert.equal(c.events[0].monthKey, '2026-09');
  assert.ok(!/Secret/.test(JSON.stringify(c.events[0])), 'goal text must never be logged');
  cleanup();

  // goals_empty (Responses row found, all three answers blank) — carries the resolved header names
  installFakePropertiesStore_();
  installSep('sheet-ni6z-empty', rows);
  c = capture(function() { return handlePaxGoals_({ getId: function() { return 'scope-ni6z-empty'; } }, { f3Name: 'Blank', monthKey: '2026-09' }); });
  assert.deepEqual(c.result, { ok: true, f3Name: 'Blank', goals: { who: '', what: '', how: '' } });
  assert.equal(c.events.length, 1);
  var ev = c.events[0];
  assert.equal(ev.outcome, 'goals_empty');
  assert.equal(ev.goalCount, 0);
  assert.equal(ev.goalsEmpty, true);
  assert.equal(ev.source, 'responses');
  assert.equal(ev.responsesRowFound, true);
  assert.deepEqual(Object.keys(ev.goalColumns).sort(), ['how', 'what', 'who']);
  Object.keys(ev.goalColumns).forEach(function(k) { assert.equal(typeof ev.goalColumns[k], 'string'); });
  cleanup();

  // ok from the paxGoalsRecord fast path
  installFakePropertiesStore_();
  var tpl = { getId: function() { return 'scope-ni6z-rec'; } };
  installSep('sheet-ni6z-rec', rows);
  upsertPaxGoalsForMonth_dwTest_(paxHistoryScopeId_dw_(tpl), 'Anchor', '2026-09', 'W', 'X', 'Y');
  c = capture(function() { return handlePaxGoals_(tpl, { f3Name: 'Anchor', monthKey: '2026-09' }); });
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].outcome, 'ok');
  assert.equal(c.events[0].source, 'paxGoalsRecord');
  assert.equal(c.events[0].goalCount, 3);
  cleanup();

  // not_found
  installFakePropertiesStore_();
  installSep('sheet-ni6z-nf', rows);
  c = capture(function() { return handlePaxGoals_({ getId: function() { return 'scope-ni6z-nf'; } }, { f3Name: 'Nobody', monthKey: '2026-09' }); });
  assert.deepEqual(c.result, { ok: false, error: 'not_found' });
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].outcome, 'not_found');
  cleanup();

  // no_tracker_for_date
  installFakePropertiesStore_();
  global.resolveTrackerForContextDate = function() { throw new Error('no tracker'); };
  global.formatRegistrationMonth_ = function() { return 'September 2026'; };
  c = capture(function() { return handlePaxGoals_({ getId: function() { return 'scope-ni6z-nt'; } }, { f3Name: 'Anchor', monthKey: '2026-09' }); });
  assert.deepEqual(c.result, { ok: false, error: 'no_tracker_for_date' });
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].outcome, 'no_tracker_for_date');
  cleanup();

  // thrown error: logged with outcome=error + errorText, then re-thrown unchanged
  installFakePropertiesStore_();
  installSep('sheet-ni6z-err', rows, true);
  c = capture(function() { return handlePaxGoals_({ getId: function() { return 'scope-ni6z-err'; } }, { f3Name: 'Anchor', monthKey: '2026-09' }); });
  assert.ok(c.thrown && /Responses unavailable/.test(c.thrown.message), 'the original error still propagates');
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0].outcome, 'error');
  assert.match(c.events[0].errorText, /Responses unavailable/);
  cleanup();
})();
console.log('test_dashboard_webapp.js: handlePaxGoals_ assertions passed');

// ── Bonus writes refresh the PAX's cached Tracker row (F3Go30-s1a5 item 2) ───────────────────
// A bonus entry recalculates the Tracker sheet's formula-computed Score/Raw Score/bonus-total
// columns, but the dashboard reads those out of the cached PaxCache tracker row — so a bonus
// write that leaves the cached row alone serves a pre-bonus score to every warm read until
// something else rebuilds it (observed 2026-07-22: bonus PILLS correct, score stale, one
// payload). Same fix as the check-in path (F3Go30-xg8f): re-derive the cached row from the
// sheet after the write, via the shared refreshPaxCacheRowFromSheet_.

/** Re-installs the always-granted default lock — earlier lock-behavior tests delete it. */
function installDefaultLockService_() {
  global.LockService = { getScriptLock: function() { return { waitLock: function() {}, releaseLock: function() {} }; } };
}

/**
 * Bonus Tracker stand-in. rows are full 9-column entered rows (A..I) starting at sheet row 2;
 * maxRows mirrors a real sheet's pre-formatted physical row count. onWrite fires after any
 * mutation, standing in for the Tracker sheet's own formula recalc — a real bonus write moves
 * Score/Raw Score in the PAX's Tracker row, which is exactly what the cached row must pick up.
 */
function makeFakeBonusSheet_(sheetId, maxRows, rows, onWrite) {
  var backing = rows.map(function(r) { return r.slice(); });
  function cell(r, c) {
    var row = backing[r - 2];
    if (!row) return '';
    var v = row[c - 1];
    return v === undefined ? '' : v;
  }
  function setCell(r, c, v) {
    if (!backing[r - 2]) backing[r - 2] = [];
    backing[r - 2][c - 1] = v;
    if (onWrite) onWrite();
  }
  return {
    _rows: backing,
    getMaxRows: function() { return maxRows; },
    getLastRow: function() { return backing.length + 1; },
    getParent: function() { return { getId: function() { return sheetId; } }; },
    getRange: function(row, col, numRows, numCols) {
      var nR = numRows || 1, nC = numCols || 1;
      return {
        getValues: function() {
          var out = [];
          for (var i = 0; i < nR; i++) {
            var line = [];
            for (var c = 0; c < nC; c++) line.push(cell(row + i, col + c));
            out.push(line);
          }
          return out;
        },
        getValue: function() { return cell(row, col); },
        setValue: function(v) { setCell(row, col, v); },
        setValues: function(values) {
          for (var i = 0; i < values.length; i++) {
            for (var c = 0; c < values[i].length; c++) setCell(row + i, col + c, values[i][c]);
          }
        },
        clearContent: function() {
          for (var i = 0; i < nR; i++) {
            for (var c = 0; c < nC; c++) setCell(row + i, col + c, '');
          }
        },
      };
    },
  };
}

/**
 * One month's tracker spreadsheet (Responses + Tracker + Bonus Tracker) wired so a Bonus Tracker
 * write bumps the Tracker row's Score (col idx 7) and Raw Score (col idx 6) to the given
 * post-bonus values, the way the sheet's own formulas would.
 */
function makeBonusMonthFixture_(opts) {
  var paxRows = [[opts.f3Name, 'Crucible', '', '', '', '', opts.rawScoreBefore, opts.scoreBefore, 1, '']];
  var trackerSheet = makeFakeTrackerSheet_(
    ['', '', '', '', '', '', '', '', '', ''],
    ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(opts.year, opts.month, 1), new Date(opts.year, opts.month, 2)],
    paxRows
  );
  var recalc = function() {
    paxRows[0][6] = opts.rawScoreAfter;
    paxRows[0][7] = opts.scoreAfter;
  };
  var bonusSheet = makeFakeBonusSheet_(opts.sheetId, 20, opts.bonusRows || [], recalc);
  var responsesSheet = makeLeanIdentityResponsesSheet_([
    ['', opts.email, 'Yes', opts.f3Name, '', 'Crucible', '', 'Who', 'What', 'How', '', '', ''],
  ]);
  return {
    sheetId: opts.sheetId,
    trackerSheet: trackerSheet,
    bonusSheet: bonusSheet,
    paxRows: paxRows,
    spreadsheet: {
      getSheetByName: function(n) {
        if (n === 'Tracker') return trackerSheet;
        if (n === 'Bonus Tracker') return bonusSheet;
        if (n === 'Responses') return responsesSheet;
        return null;
      },
    },
    monthInfo: {
      sheetId: opts.sheetId,
      trackerUrl: 'https://x/' + opts.sheetId,
      label: 'Month',
      startDate: new Date(opts.year, opts.month, 1),
    },
  };
}

// AC2 (bonusAdd): after a bonus add, the PAX's cached tracker row must carry the sheet's
// recalculated score — not the pre-bonus one it was warmed with.
(function testBonusAddRefreshesCachedTrackerRow() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var fx = makeBonusMonthFixture_({
    sheetId: 'sheet-jul-bonus', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 6, rawScoreBefore: 5, scoreBefore: 0.5, rawScoreAfter: 8, scoreAfter: 0.8,
  });
  global.resolveTrackerForContextDate = function() {
    return { sheetId: fx.sheetId, trackerUrl: fx.monthInfo.trackerUrl, startDate: fx.monthInfo.startDate };
  };
  installFakeSpreadsheetById_({ 'sheet-jul-bonus': fx.spreadsheet });

  // Warm the cache exactly as a preceding dashboard/bonus-list read would: the cached row now
  // holds the PRE-bonus score.
  var warm = resolveCheckinIdentityLean_(fx.monthInfo, 'Anchor', 'anchor@x.com', null, false);
  assert.equal(warm.matched, true);
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-bonus', 'Anchor')[7], 0.5);

  var res = handleBonusAdd_({}, {
    f3Name: 'Anchor', email: 'anchor@x.com',
    type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria',
  });
  assert.equal(res.ok, true);

  var cached = PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-bonus', 'Anchor');
  assert.ok(cached, 'the row should still be cached (or dropped — see the lock-failure test)');
  assert.equal(cached[7], 0.8, 'cached Score must reflect the post-bonus sheet value');
  assert.equal(cached[6], 8, 'cached Raw Score must reflect the post-bonus sheet value');

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// F3Go30-786l: checkinWebapp.bonusAdd previously logged a dedupe hit and a real append
// identically. addBonusEntry_ (bonusWebapp.js) now returns `duplicate` derived from its own
// branch; handleBonusAdd_ logs it and strips it from the client-facing response (AC3 — log-only,
// no response shape change).
(function testBonusAddLogsDuplicateFlagAndStripsItFromResponse() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var fx = makeBonusMonthFixture_({
    sheetId: 'sheet-jul-dup', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 6, rawScoreBefore: 5, scoreBefore: 0.5, rawScoreAfter: 8, scoreAfter: 0.8,
  });
  global.resolveTrackerForContextDate = function() {
    return { sheetId: fx.sheetId, trackerUrl: fx.monthInfo.trackerUrl, startDate: fx.monthInfo.startDate };
  };
  installFakeSpreadsheetById_({ 'sheet-jul-dup': fx.spreadsheet });

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  var first, retry;
  var payload = { f3Name: 'Anchor', email: 'anchor@x.com', type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria' };
  try {
    first = handleBonusAdd_({}, payload);
    retry = handleBonusAdd_({}, payload); // identical repeated payload -> dedupe hit
  } finally {
    global.GasLogger.log = realLog;
  }

  assert.equal(first.ok, true);
  assert.equal(retry.ok, true);
  // AC3: no response shape change — `duplicate` must never reach the client.
  assert.equal(first.duplicate, undefined, 'duplicate must not leak into the client response');
  assert.equal(retry.duplicate, undefined, 'duplicate must not leak into the client response');

  var bonusAddEvents = loggedEvents.filter(function(e) { return e.name === 'checkinWebapp.bonusAdd'; });
  assert.equal(bonusAddEvents.length, 2);
  assert.equal(bonusAddEvents[0].payload.duplicate, false, 'the first, genuine append must log duplicate:false');
  assert.equal(bonusAddEvents[1].payload.duplicate, true, 'the identical retry must log duplicate:true');

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// F3Go30-ilqx AC1: handleBonusList_ previously emitted no outcome event at all — a read-only
// action, but with real entry-count/failure-mode value in Axiom. No prior test existed for
// handleBonusList_ at all (coverage inventory: none found), so this is new coverage, not an
// extension.
(function testBonusListLogsOutcomeEventWithEntryCount() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var existing = ['Anchor', 1, 1, 1, true, 'Fellowship', new Date(2026, 6, 2), 'coffeeteria', ''];
  var fx = makeBonusMonthFixture_({
    sheetId: 'sheet-jul-list', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 6, rawScoreBefore: 5, scoreBefore: 0.5, rawScoreAfter: 5, scoreAfter: 0.5,
    bonusRows: [existing],
  });
  global.resolveTrackerForContextDate = function() {
    return { sheetId: fx.sheetId, trackerUrl: fx.monthInfo.trackerUrl, startDate: fx.monthInfo.startDate };
  };
  installFakeSpreadsheetById_({ 'sheet-jul-list': fx.spreadsheet });

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };
  var res;
  try {
    res = handleBonusList_({}, { f3Name: 'Anchor', email: 'anchor@x.com', dateISO: '2026-07-02' });
  } finally {
    global.GasLogger.log = realLog;
  }

  assert.equal(res.ok, true);
  assert.equal(res.entries.length, 1);

  var listEvent = loggedEvents.find(function(e) { return e.name === 'checkinWebapp.bonusList'; });
  assert.ok(listEvent, 'checkinWebapp.bonusList must be logged on success');
  assert.equal(listEvent.payload.f3Name, 'Anchor');
  assert.equal(listEvent.payload.entries, 1);

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// AC2 (bonusEdit, same month): editing an existing entry changes its points too (type/date
// changes move it between capped weeks), so the same guarantee has to hold on the edit path.
(function testBonusEditSameMonthRefreshesCachedTrackerRow() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var existing = ['Anchor', 1, 1, 1, true, 'Fellowship', new Date(2026, 6, 2), 'coffeeteria', ''];
  var fx = makeBonusMonthFixture_({
    sheetId: 'sheet-jul-edit', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 6, rawScoreBefore: 8, scoreBefore: 0.8, rawScoreAfter: 9, scoreAfter: 0.9,
    bonusRows: [existing],
  });
  global.resolveTrackerForContextDate = function() {
    return { sheetId: fx.sheetId, trackerUrl: fx.monthInfo.trackerUrl, startDate: fx.monthInfo.startDate };
  };
  installFakeSpreadsheetById_({ 'sheet-jul-edit': fx.spreadsheet });

  var warm = resolveCheckinIdentityLean_(fx.monthInfo, 'Anchor', 'anchor@x.com', null, false);
  assert.equal(warm.matched, true);
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-edit', 'Anchor')[7], 0.8);

  var res = handleBonusEdit_({}, {
    f3Name: 'Anchor', email: 'anchor@x.com',
    type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria, second round', rowIndex: 2,
    originalWhenIso: '2026-07-02',
    original: { type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria', link: '' },
  });
  assert.equal(res.ok, true);

  var cached = PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-edit', 'Anchor');
  assert.equal(cached[7], 0.9, 'cached Score must reflect the post-edit sheet value');

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// AC2 (bonusEdit across months): the entry is added to the new month and cleared from the old,
// so BOTH months' cached tracker rows go stale — both must be refreshed.
(function testBonusEditCrossMonthRefreshesBothCachedTrackerRows() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'Month'; };

  var oldEntry = ['Anchor', 1, 1, 1, true, 'Fellowship', new Date(2026, 6, 2), 'coffeeteria', ''];
  var july = makeBonusMonthFixture_({
    sheetId: 'sheet-jul-x', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 6, rawScoreBefore: 8, scoreBefore: 0.8, rawScoreAfter: 6, scoreAfter: 0.6,
    bonusRows: [oldEntry],
  });
  var august = makeBonusMonthFixture_({
    sheetId: 'sheet-aug-x', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 7, rawScoreBefore: 2, scoreBefore: 0.2, rawScoreAfter: 4, scoreAfter: 0.4,
  });
  global.resolveTrackerForContextDate = function(date) {
    return date.getMonth() === 7
      ? { sheetId: 'sheet-aug-x', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) }
      : { sheetId: 'sheet-jul-x', trackerUrl: 'https://x/jul', startDate: new Date(2026, 6, 1) };
  };
  installFakeSpreadsheetById_({ 'sheet-jul-x': july.spreadsheet, 'sheet-aug-x': august.spreadsheet });

  assert.equal(resolveCheckinIdentityLean_(july.monthInfo, 'Anchor', 'anchor@x.com', null, false).matched, true);
  assert.equal(resolveCheckinIdentityLean_(august.monthInfo, 'Anchor', 'anchor@x.com', null, false).matched, true);
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-x', 'Anchor')[7], 0.8);
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-aug-x', 'Anchor')[7], 0.2);

  var res = handleBonusEdit_({}, {
    f3Name: 'Anchor', email: 'anchor@x.com',
    type: 'Fellowship', whenIso: '2026-08-02', message: 'coffeeteria', rowIndex: 2,
    originalWhenIso: '2026-07-02',
    original: { type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria', link: '' },
  });
  assert.equal(res.ok, true);

  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-aug-x', 'Anchor')[7], 0.4,
    "the destination month's cached row must reflect the added entry");
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-x', 'Anchor')[7], 0.6,
    "the source month's cached row must reflect the cleared entry");

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// F3Go30-ilqx AC2: checkinWebapp.bonusEdit already fired on both branches (existed since
// v2.3.11, well before this bead) but only set movedMonths:true on the cross-month branch,
// leaving the same-month branch to signal "not moved" only by the field's ABSENCE. Now both
// branches set it explicitly, so a query never has to infer the same-month case.
(function testBonusEditLogsExplicitMovedMonthsOnBothBranches() {
  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); };

  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'Month'; };

  try {
    // Same-month branch.
    var existing = ['Anchor', 1, 1, 1, true, 'Fellowship', new Date(2026, 6, 2), 'coffeeteria', ''];
    var sameMonth = makeBonusMonthFixture_({
      sheetId: 'sheet-jul-mm', f3Name: 'Anchor', email: 'anchor@x.com',
      year: 2026, month: 6, rawScoreBefore: 8, scoreBefore: 0.8, rawScoreAfter: 9, scoreAfter: 0.9,
      bonusRows: [existing],
    });
    global.resolveTrackerForContextDate = function() {
      return { sheetId: sameMonth.sheetId, trackerUrl: sameMonth.monthInfo.trackerUrl, startDate: sameMonth.monthInfo.startDate };
    };
    installFakeSpreadsheetById_({ 'sheet-jul-mm': sameMonth.spreadsheet });
    var sameRes = handleBonusEdit_({}, {
      f3Name: 'Anchor', email: 'anchor@x.com',
      type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria, v2', rowIndex: 2,
      originalWhenIso: '2026-07-02',
      original: { type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria', link: '' },
    });
    assert.equal(sameRes.ok, true);

    // Cross-month branch.
    var oldEntry = ['Anchor', 1, 1, 1, true, 'Fellowship', new Date(2026, 6, 2), 'coffeeteria', ''];
    var july = makeBonusMonthFixture_({
      sheetId: 'sheet-jul-mm2', f3Name: 'Anchor', email: 'anchor@x.com',
      year: 2026, month: 6, rawScoreBefore: 8, scoreBefore: 0.8, rawScoreAfter: 6, scoreAfter: 0.6,
      bonusRows: [oldEntry],
    });
    var august = makeBonusMonthFixture_({
      sheetId: 'sheet-aug-mm2', f3Name: 'Anchor', email: 'anchor@x.com',
      year: 2026, month: 7, rawScoreBefore: 2, scoreBefore: 0.2, rawScoreAfter: 4, scoreAfter: 0.4,
    });
    global.resolveTrackerForContextDate = function(date) {
      return date.getMonth() === 7
        ? { sheetId: 'sheet-aug-mm2', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) }
        : { sheetId: 'sheet-jul-mm2', trackerUrl: 'https://x/jul', startDate: new Date(2026, 6, 1) };
    };
    installFakeSpreadsheetById_({ 'sheet-jul-mm2': july.spreadsheet, 'sheet-aug-mm2': august.spreadsheet });
    var crossRes = handleBonusEdit_({}, {
      f3Name: 'Anchor', email: 'anchor@x.com',
      type: 'Fellowship', whenIso: '2026-08-02', message: 'coffeeteria', rowIndex: 2,
      originalWhenIso: '2026-07-02',
      original: { type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria', link: '' },
    });
    assert.equal(crossRes.ok, true);
  } finally {
    global.GasLogger.log = realLog;
    delete global.SpreadsheetApp;
    delete global.resolveTrackerForContextDate;
    delete global.formatRegistrationMonth_;
  }

  var bonusEditEvents = loggedEvents.filter(function(e) { return e.name === 'checkinWebapp.bonusEdit'; });
  assert.equal(bonusEditEvents.length, 2);
  assert.equal(bonusEditEvents[0].payload.movedMonths, false, 'same-month edit must set movedMonths:false explicitly');
  assert.equal(bonusEditEvents[1].payload.movedMonths, true, 'cross-month edit must set movedMonths:true');
})();

// AC (shared with F3Go30-xg8f AC4): when the lock can't be taken the entry is DELETED rather than
// written from a derivation that can't be trusted — the bonus path inherits this from the shared
// helper, so a lock-starved bonus write must never leave a stale row behind.
(function testBonusAddWithoutLockDropsCachedTrackerRow() {
  var PaxCache = require('../script/PaxCache.js');
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var fx = makeBonusMonthFixture_({
    sheetId: 'sheet-jul-lock', f3Name: 'Anchor', email: 'anchor@x.com',
    year: 2026, month: 6, rawScoreBefore: 5, scoreBefore: 0.5, rawScoreAfter: 8, scoreAfter: 0.8,
  });
  global.resolveTrackerForContextDate = function() {
    return { sheetId: fx.sheetId, trackerUrl: fx.monthInfo.trackerUrl, startDate: fx.monthInfo.startDate };
  };
  installFakeSpreadsheetById_({ 'sheet-jul-lock': fx.spreadsheet });

  assert.equal(resolveCheckinIdentityLean_(fx.monthInfo, 'Anchor', 'anchor@x.com', null, false).matched, true);
  assert.ok(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-lock', 'Anchor'));

  // addBonusEntry_ takes its own lock first and would bail with 'locked' — only the refresh's
  // lock fails here, so the write still happens and only the cache derivation is untrustworthy.
  var calls = 0;
  global.LockService = {
    getScriptLock: function() {
      return {
        waitLock: function() { if (++calls > 1) throw new Error('could not obtain lock'); },
        releaseLock: function() {},
      };
    },
  };

  var res = handleBonusAdd_({}, {
    f3Name: 'Anchor', email: 'anchor@x.com',
    type: 'Fellowship', whenIso: '2026-07-02', message: 'coffeeteria',
  });
  assert.equal(res.ok, true, 'the bonus write itself still succeeds');
  assert.equal(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-lock', 'Anchor'), null,
    'an unverifiable derivation must drop the entry, not cache a stale row');

  global.LockService = { getScriptLock: function() { return { waitLock: function() {}, releaseLock: function() {} }; } };
  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// F3Go30-5dt9: Inspire entries that name a new PAX, through the real handlers across Dec 2026 /
// Jan 2027. The template fake serves TrackerDB + PaxDB; each month is its own fake tracker.
(function testInspirePaxNameThroughHandlersAcrossTheYearBoundary() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  installDefaultLockService_();
  global.formatRegistrationMonth_ = function() { return 'Month'; };

  function month(sheetId, year, m) {
    return makeBonusMonthFixture_({ sheetId: sheetId, f3Name: 'Anchor', email: 'anchor@x.com', year: year, month: m,
      rawScoreBefore: 1, scoreBefore: 1, rawScoreAfter: 1, scoreAfter: 2 });
  }
  global.resolveContextDate_ = function() { return new Date(2027, 0, 5, 9, 0); };
  var dec = month('nm-dec', 2026, 11), jan = month('nm-jan', 2027, 0);
  var opens = [];
  installFakeSpreadsheetById_({ 'nm-dec': dec.spreadsheet, 'nm-jan': jan.spreadsheet });
  var realOpen = global.SpreadsheetApp.openById;
  global.SpreadsheetApp.openById = function(id) { opens.push(id); return realOpen(id); };
  global.resolveTrackerForContextDate = function(date) {
    var fx = date.getMonth() === 0 ? jan : dec;
    return { sheetId: fx.sheetId, trackerUrl: '', startDate: fx.monthInfo.startDate };
  };

  var paxDbReads = 0;
  function table(rows) { return { getDataRange: function() { return { getValues: function() { return rows; } }; } }; }
  var template = {
    getId: function() { return 'nm-template'; },
    getSheetByName: function(name) {
      if (name === 'TrackerDB') return table([['StartDate', 'SheetId'],
        [new Date(2026, 9, 1), 'nm-oct'], [new Date(2026, 11, 1), 'nm-dec'], [new Date(2027, 0, 1), 'nm-jan']]);
      if (name === 'PaxDB') {
        paxDbReads++;
        return table([['SheetId', 'F3 Name'], ['nm-dec', 'Anchor'], ['nm-jan', 'Anchor'], ['nm-dec', 'Sparky'],
          ['nm-jan', 'Rookie'], ['nm-oct', 'Old Timer'], ['nm-dec', 'Old Timer'], ['nm-jan', 'Old Timer'], ['nm-dec', 1000]]);
      }
      return null;
    },
  };
  function entry(link, whenIso, over) {
    return Object.assign({ f3Name: 'Anchor', email: 'anchor@x.com', type: 'Inspire', whenIso: whenIso, message: 'm ' + link, link: link }, over);
  }
  function add(link, whenIso, over) { return handleBonusAdd_(template, entry(link, whenIso, over)); }

  try {
    assert.equal(add('https://x.test/1', '2026-12-30').ok, true);
    assert.equal(add('Sparky', '2026-12-30', { type: 'Fellowship' }).ok, true);
    assert.equal(add('Sparky', '2026-12-30', { message: '' }).error, 'message_required');
    assert.equal(paxDbReads, 0, 'only an entry that names a PAX pays for the roster read');

    assert.deepEqual(add('Old Timer', '2026-12-30'), { ok: false, error: 'invalid_link', reason: 'pax_not_new' });
    assert.equal(add('Nobody', '2026-12-30').reason, 'pax_not_signed_up');
    assert.equal(add('anchor', '2026-12-30').reason, 'pax_is_self');

    // December activity entered in January, naming a December-only PAX.
    paxDbReads = 0;
    var accepted = add('sparky', '2026-12-30');
    assert.deepEqual(accepted, { ok: true, rowIndex: accepted.rowIndex });
    assert.equal(paxDbReads, 1, 'one roster read per named entry');
    var row = dec.bonusSheet._rows[accepted.rowIndex - 2];
    assert.equal(row[8], 'sparky', 'stored as typed, so an exact read-back confirm still matches');
    assert.equal(add('1000', '2026-12-31').ok, true, 'all-digit F3 name');

    // Once per claimant across months: Rookie is claimed in December, then again in January.
    assert.equal(add('Rookie', '2026-12-31').ok, true, 'signed up for next month only');
    assert.equal(add('ROOKIE', '2027-01-02').reason, 'pax_already_claimed');

    // The neighbour month is served from the shared cached rows, not a fresh open.
    opens = [];
    assert.equal(add('Rookie', '2027-01-03').reason, 'pax_already_claimed');
    assert.equal(opens.indexOf('nm-dec'), -1, 'no cold open of the neighbouring tracker');

    // Editing the message alone neither re-reads the roster nor re-checks the name.
    paxDbReads = 0;
    var before = { type: 'Inspire', whenIso: '2026-12-30', message: 'm sparky', link: 'sparky' };
    assert.equal(handleBonusEdit_(template, entry('sparky', '2026-12-30',
      { message: 'fixed', rowIndex: accepted.rowIndex, originalWhenIso: '2026-12-30', original: before })).ok, true);
    assert.equal(paxDbReads, 0);
    // Changing the name does.
    var edited = Object.assign({}, before, { message: 'fixed' });
    assert.equal(handleBonusEdit_(template, entry('Old Timer', '2026-12-30',
      { rowIndex: accepted.rowIndex, originalWhenIso: '2026-12-30', original: edited })).reason, 'pax_not_new');

    // Moving the entry to January re-checks for the new month: Sparky is in December only.
    assert.equal(handleBonusEdit_(template, entry('sparky', '2027-01-02',
      { rowIndex: accepted.rowIndex, originalWhenIso: '2026-12-30', original: edited })).reason, 'pax_not_signed_up');
    // Rookie is fine there, and the entry being moved doesn't count as its own earlier claim.
    var rookie = { type: 'Inspire', whenIso: '2026-12-31', message: 'm Rookie', link: 'Rookie' };
    assert.equal(handleBonusEdit_(template, entry('Rookie', '2027-01-02',
      { originalWhenIso: '2026-12-31', original: rookie })).ok, true);
    assert.equal(add('Rookie', '2026-12-31', { message: 'again' }).reason, 'pax_already_claimed', 'and the move is seen from December');
  } finally {
    global.resolveContextDate_ = function() { return new Date(); };
    delete global.SpreadsheetApp;
    delete global.resolveTrackerForContextDate;
    delete global.formatRegistrationMonth_;
  }
})();

console.log('test_dashboard_webapp.js: bonus write-through cache assertions passed');

// ── F3Go30-uz9e.3: streak caps decoupled from history-window length ─────────────────────────
//
// Both displayed streak figures are capped at MAX_STREAK_WINDOW_DAYS_. maxStreak30 always was
// (computeMaxStreak_'s own windowDays slice); current streak was capped only as a side effect of
// getPaxHistoryWindowValues_ truncating its return to 30, so growing the stored window would have
// silently uncapped it. computeStreak_ now takes the same optional windowDays as computeMaxStreak_.

(function testComputeStreakHonoursWindowDays() {
  var fortyFiveOnes = new Array(45).fill(1);
  assert.equal(computeStreak_(fortyFiveOnes), 45);            // uncapped, as before
  assert.equal(computeStreak_(fortyFiveOnes, 30), 30);        // capped to the trailing window
  // Trailing blanks are trimmed BEFORE the window slice, same order as computeMaxStreak_ —
  // otherwise not-yet-reported days would eat into the window and under-report the streak.
  assert.equal(computeStreak_(new Array(45).fill(1).concat(['', '']), 30), 30);
  // A break inside the window still stops the count short of the cap.
  var broken = new Array(45).fill(1);
  broken[40] = 0;
  assert.equal(computeStreak_(broken, 30), 4);
})();

// getPaxHistoryWindowValues_ must hand back the WHOLE stored window, not a 30-day slice of it —
// rollingAverage and priorMonthDayValues are built from its leading (prior-month) portion, and
// the 30-day cap now belongs to the streak computations alone.
(function testGetPaxHistoryWindowValuesReturnsFullStoredWindow() {
  installFakePropertiesStore_();
  var PaxCache = require('../script/PaxCache.js');
  var days = new Array(45).fill('1').join('');
  PaxCache.setPaxHistoryEntry_('', 'Longtimer', { historyEndDate: '2026-08-02', days: days });

  var throwingTemplate = { getSheetByName: function() { throw new Error('must not consult TrackerDB on a cache hit'); } };
  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Longtimer', [1, 1], monthInfo, throwingTemplate, '2026-08-02');
  assert.equal(values.length, 45, 'the full stored window must survive the read, not a 30-day slice');
})();

// AC5/AC6 with a window longer than the month: rollingAverage stays 1:1 with dayValues (the
// alignment both server and client assume), and priorMonthDayValues stays bounded by the client's
// display window regardless of how much prior-month lead is now available.
(function testLongHistoryWindowKeepsRollingAverageAlignedAndPriorTailBounded() {
  var dayValues = [1, 1, 1];
  var historyValues = new Array(42).fill(1).concat(dayValues); // 42 days of prior-month lead
  var row = buildDashboardPaxRow_('Longtimer', 'Crucible', 3, 3, 3, dayValues, 31, 3, null, historyValues);
  assert.equal(row.rollingAverage.length, dayValues.length);
  assert.equal(row.priorMonthDayValues.length, 13); // DASHBOARD_DISPLAY_WINDOW_DAYS_ - 1
  assert.equal(row.maxStreak30, 30, 'maxStreak30 stays capped however long the window gets');
})();

// Integration: a PAX whose real streak exceeds the cap. With the longer window now reaching back
// a full prior month, the raw run is 45 days — both displayed figures must still read 30.
(function testDashboardStreaksStayCappedWithALongHistoryWindow() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 2, 9, 0); };

  var row2 = ['', '', '', '', '', '', '', '', '', ''];
  var row3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2)];
  var paxRows = [['Longtimer', 'Crucible', '', '', '', '', 5, 0.5, 1, 1]];
  var emptyBonusSheet = { getLastRow: function() { return 1; }, getRange: function() { return { getValues: function() { return []; } }; } };
  installFakeSpreadsheetById_({
    'sheet-aug-long': {
      getSheetByName: function(n) {
        if (n === 'Tracker') return makeFakeTrackerSheet_(row2, row3, paxRows);
        if (n === 'Bonus Tracker') return emptyBonusSheet;
        return null;
      },
    },
  });

  var PaxCache = require('../script/PaxCache.js');
  PaxCache.setPaxHistoryEntry_('', 'Longtimer', { historyEndDate: '2026-08-02', days: new Array(45).fill('1').join('') });

  var monthInfo = { sheetId: 'sheet-aug-long', trackerUrl: 'https://x/aug', label: 'August 2026', startDate: new Date(2026, 7, 1) };
  var handle = buildResolvedContextHandle_(monthInfo, 0, 'Longtimer');
  var result = handleCheckinDashboard_({}, { f3Name: 'Longtimer', email: 'l@x.com', dateISO: '2026-08-02', resolvedContext: handle });

  assert.equal(result.ok, true);
  assert.equal(result.streak, 30, 'current streak stays capped at MAX_STREAK_WINDOW_DAYS_');
  assert.equal(result.maxStreak30, 30);
  // F3Go30-koqf.2: the viewer gets a whole prior month for the celebration rules; board rows stay 13.
  assert.equal(result.priorMonthDayValues.length, 31);
  assert.equal(result.myTeam[0].priorMonthDayValues.length, 13);

  delete global.SpreadsheetApp;
  global.resolveContextDate_ = function() { return new Date(); };
})();

// A cold rebuild must populate back to the START of the prior month, not the trailing 29 days of
// it — that is what lets a 30-day streak be computed from the window alone, with no prior-month
// spreadsheet read, for the whole of the following month.
(function testColdRebuildBackfillsToStartOfPriorMonth() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  // July 2026: all 31 days present and done.
  var julRow2 = new Array(8 + 31).fill('');
  var julRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score'];
  for (var d = 1; d <= 31; d++) julRow3.push(new Date(2026, 6, d));
  var julRow = ['Newbie', 'Crucible', '', '', '', '', 31, 1].concat(new Array(31).fill(1));
  installFakeSpreadsheetById_({
    'sheet-jul-full': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(julRow2, julRow3, [julRow]) : null; } },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 6) {
      return { sheetId: 'sheet-jul-full', trackerUrl: 'https://x/jul', startDate: new Date(2026, 6, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'July 2026'; };

  var monthInfo = { sheetId: 'sheet-aug', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Newbie', [1, 1], monthInfo, {}, '2026-08-02');
  assert.equal(values.length, 33, 'all 31 prior-month days plus Aug 1-2, not a 30-day truncation');

  var PaxCache = require('../script/PaxCache.js');
  var stored = PaxCache.getPaxHistoryEntry_('', 'Newbie');
  assert.equal(stored.days.length, 33, 'the rebuild must STORE the full backfill, not a 30-day slice');
  assert.equal(stored.historyEndDate, '2026-08-02');

  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
})();

// ── F3Go30-uz9e.3: post-wipe cache reload ───────────────────────────────────────────────────
//
// wipeAllPaxCache_ left every PAX cold, so the first dashboard load after an admin
// invalidateAllCache / deploy paid a full rebuild — including a prior-month spreadsheet open per
// PAX for the cross-month streak. Its callers are all operator/deploy-time, never on a PAX
// request, so the reload is paid where nobody is waiting on it.

// AC10: the roster-index/rowsByName build was hand-copied at two call sites and the reload would
// have made three. One helper, three callers.
(function testBuildRosterFromTrackerValues() {
  var built = buildRosterFromTrackerValues_([
    ['Anchor', 'Crucible', 1],
    ['', 'Crucible', 1],        // blank name contributes nothing
    ['Slaw', 'Crucible', 0],
    ['anchor ', 'Other', 0],    // duplicate (normalized) — first occurrence wins in the index
  ]);
  assert.deepEqual(built.rosterIndex, { anchor: 0, slaw: 2 });
  assert.deepEqual(Object.keys(built.rowsByName).sort(), ['Slaw', 'anchor ', 'Anchor'].sort());
})();

// Shared fixture: July 2026 (31 days, all done) + August 2026 (2 day columns), two PAX.
function installReloadFixture_() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };

  var julRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score'];
  for (var d = 1; d <= 31; d++) julRow3.push(new Date(2026, 6, d));
  var julRows = [
    ['Anchor', 'Crucible', '', '', '', '', 31, 1].concat(new Array(31).fill(1)),
    ['Ghost', 'Crucible', '', '', '', '', 0, 0].concat(new Array(31).fill('')), // never active
  ];
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2)];
  var augRows = [
    ['Anchor', 'Crucible', '', '', '', '', 2, 1, 1, 1],
    ['Ghost', 'Crucible', '', '', '', '', 0, 0, '', ''],
  ];

  installFakeSpreadsheetById_({
    'sheet-jul-r': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(new Array(39).fill(''), julRow3, julRows) : null; } },
    'sheet-aug-r': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(new Array(10).fill(''), augRow3, augRows) : null; } },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 6) {
      return { sheetId: 'sheet-jul-r', trackerUrl: 'https://x/jul', startDate: new Date(2026, 6, 1) };
    }
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug-r', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'month'; };
}

function teardownReloadFixture_() {
  delete global.SpreadsheetApp;
  delete global.resolveTrackerForContextDate;
  delete global.formatRegistrationMonth_;
  global.LockService = { getScriptLock: function() { return { waitLock: function() {}, releaseLock: function() {} }; } };
}

(function testReloadWarmsCurrentAndPriorMonthRowsAndHistory() {
  installReloadFixture_();
  var PaxCache = require('../script/PaxCache.js');

  var result = reloadPaxCacheForCurrentAndPriorMonth_({}, new Date(2026, 7, 2, 9, 0));
  assert.equal(result.skipped, false);

  // Both months' roster indexes and per-PAX rows are warm — the prior month matters because the
  // cross-month streak reads it, so warming only the current month still forces a live read.
  assert.deepEqual(PaxCache.getPaxRosterIndex_('tracker', 'sheet-aug-r'), { anchor: 0, ghost: 1 });
  assert.deepEqual(PaxCache.getPaxRosterIndex_('tracker', 'sheet-jul-r'), { anchor: 0, ghost: 1 });
  assert.ok(PaxCache.getPaxCacheRow_('tracker', 'sheet-aug-r', 'Anchor'));
  assert.ok(PaxCache.getPaxCacheRow_('tracker', 'sheet-jul-r', 'Anchor'));

  // History window spans the boundary: all 31 July days + Aug 1-2.
  var entry = PaxCache.getPaxHistoryEntry_('', 'Anchor');
  assert.equal(entry.historyEndDate, '2026-08-02');
  assert.equal(entry.days, new Array(33).fill('1').join(''));

  // AC9: a PAX with nothing reported anywhere encodes to all-'.', which the miss path already
  // says for free — storing it would cost one Script Property per never-active PAX.
  assert.equal(PaxCache.getPaxHistoryEntry_('', 'Ghost'), null);

  // A dashboard read straight afterwards must be a pure cache hit — no spreadsheet opens at all.
  installThrowingSpreadsheetApp_();
  var monthInfo = { sheetId: 'sheet-aug-r', startDate: new Date(2026, 7, 1) };
  var values = getPaxHistoryWindowValues_('Anchor', [1, 1], monthInfo, {}, '2026-08-02');
  assert.equal(values.length, 33);

  teardownReloadFixture_();
})();

// AC8: the reload is a read-modify-write over the same rows the check-in write-through path
// patches, so it takes the same script lock. Failing to acquire it must skip the reload — the
// wipe still stands and the next reader rebuilds live — never write a pre-write snapshot back
// over a concurrent check-in (the documented LOST UPDATE, PaxCache.js).
(function testReloadSkipsWhenLockUnavailable() {
  installReloadFixture_();
  var PaxCache = require('../script/PaxCache.js');
  global.LockService = { getScriptLock: function() { return { waitLock: function() { throw new Error('busy'); }, releaseLock: function() {} }; } };

  var result = reloadPaxCacheForCurrentAndPriorMonth_({}, new Date(2026, 7, 2, 9, 0));
  assert.equal(result.skipped, true);
  assert.equal(PaxCache.getPaxRosterIndex_('tracker', 'sheet-aug-r'), null, 'nothing may be written without the lock');
  assert.equal(PaxCache.getPaxHistoryEntry_('', 'Anchor'), null);

  teardownReloadFixture_();
})();

// A missing prior month (the program's very first month) is not an error — the current month is
// still warmed, and the history window is simply this month's own days.
(function testReloadToleratesNoPriorMonth() {
  installFakePropertiesStore_();
  fakeScriptCache_ = makeFakeScriptCache_();
  global.CacheService = { getScriptCache: function() { return fakeScriptCache_; } };
  var augRow3 = ['F3 Name', 'Goal / Team', '', '', '', '', 'Raw Score', 'Score', new Date(2026, 7, 1), new Date(2026, 7, 2)];
  installFakeSpreadsheetById_({
    'sheet-aug-only': { getSheetByName: function(n) { return n === 'Tracker' ? makeFakeTrackerSheet_(new Array(10).fill(''), augRow3, [['Anchor', 'Crucible', '', '', '', '', 2, 1, 1, 1]]) : null; } },
  });
  global.resolveTrackerForContextDate = function(targetDate) {
    if (targetDate.getFullYear() === 2026 && targetDate.getMonth() === 7) {
      return { sheetId: 'sheet-aug-only', trackerUrl: 'https://x/aug', startDate: new Date(2026, 7, 1) };
    }
    throw new Error('no tracker for ' + targetDate);
  };
  global.formatRegistrationMonth_ = function() { return 'month'; };

  var result = reloadPaxCacheForCurrentAndPriorMonth_({}, new Date(2026, 7, 2, 9, 0));
  assert.equal(result.skipped, false);
  var PaxCache = require('../script/PaxCache.js');
  assert.deepEqual(PaxCache.getPaxRosterIndex_('tracker', 'sheet-aug-only'), { anchor: 0 });
  assert.deepEqual(PaxCache.getPaxHistoryEntry_('', 'Anchor'), { historyEndDate: '2026-08-02', days: '11' });

  teardownReloadFixture_();
})();

console.log('test_dashboard_webapp.js: post-wipe reload assertions passed');

// ── Announcement splash config (F3Go30-g9bi) ────────────────────────────────────────────────
// resolveActiveAnnouncement_dw_ takes already-fetched Config rows directly (no openConfigSheet
// call of its own) — checkinClientConfig_dw_ is the one that reads the sheet, once, and shares
// the rows across Site Q / NameSpace / announcement (perf follow-up, F3Go30-g9bi: 3 separate live
// Sheets API reads per identify collapsed to 1 — see that function's docstring).
function makeFakeConfigSheet_test_(rows) {
  return { getValues: function() { return rows; } };
}

(function testResolveActiveAnnouncementPicksWindowDayToDayPlus3() {
  var rows = [['Announce.11', 'HC Moved', 'HC moved to Saturday']];
  assert.equal(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 10)), null, 'day before the window is inactive');
  assert.deepEqual(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 11)), { day: 11, title: 'HC Moved', message: 'HC moved to Saturday' }, 'first day of the window is active');
  assert.deepEqual(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 14)), { day: 11, title: 'HC Moved', message: 'HC moved to Saturday' }, 'day+3 is still active (inclusive)');
  assert.equal(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 15)), null, 'day+4 has expired');
})();

(function testResolveActiveAnnouncementCrossesMonthBoundary() {
  // A day-30 announcement viewed on the 2nd of the following month is still within its +3 window
  // (real calendar-date arithmetic, not integer day-of-month comparison) — this is the whole
  // point of resolving via Date objects rather than comparing bare day numbers.
  var rows = [['Announce.30', 'Month End', 'Month-end reminder']];
  assert.deepEqual(resolveActiveAnnouncement_dw_(rows, new Date(2026, 8, 2)), { day: 30, title: 'Month End', message: 'Month-end reminder' });
  assert.equal(resolveActiveAnnouncement_dw_(rows, new Date(2026, 8, 3)), null);
})();

(function testResolveActiveAnnouncementNewestOverlappingDayWins() {
  var rows = [
    ['Announce.11', 'Older', 'Older notice'],
    ['Announce.14', 'Newer', 'Newer notice'],
  ];
  // Day 14 to 17 (below); 11 to 14 (above) — the 14th is where both windows are simultaneously
  // active, so the newer (higher) day must win, not sheet-row order.
  assert.deepEqual(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 14)), { day: 14, title: 'Newer', message: 'Newer notice' });
})();

(function testResolveActiveAnnouncementIgnoresBlankTitleEvenWithAMessage() {
  // F3Go30-g9bi follow-up: the title (column B / primary) is the "is this row filled in at all"
  // signal — a blank title must be treated as an unconfigured/empty entry and never shown, even
  // if the body column happens to carry text (e.g. left over from before the row was cleared).
  var rows = [
    ['Announce.11', '', 'Stray leftover body text'],
    ['Site Q', 'Someone', 'someone@example.com'],
  ];
  assert.equal(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 12)), null);
})();

(function testResolveActiveAnnouncementAllowsBlankMessageWithATitle() {
  // A title-only row (blank body) is still a deliberately-configured, active entry.
  var rows = [['Announce.11', 'Heads up', '']];
  assert.deepEqual(resolveActiveAnnouncement_dw_(rows, new Date(2026, 7, 12)), { day: 11, title: 'Heads up', message: '' });
})();

(function testResolveActiveAnnouncementToleratesMissingOrNullRows() {
  // checkinClientConfig_dw_ passes null through when its own Config-sheet read failed/threw —
  // must degrade to "no announcement", never throw.
  assert.equal(resolveActiveAnnouncement_dw_(null, new Date(2026, 7, 12)), null);
  assert.equal(resolveActiveAnnouncement_dw_([], new Date(2026, 7, 12)), null);
})();

(function testCheckinClientConfigThreadsContextDateIntoAnnouncementWindow() {
  // resolveContextDate_ is globally stubbed (top of file) to honor an explicit override, matching
  // the existing cross-month/date-nav tests above — proves contextDateOverride actually reaches
  // resolveActiveAnnouncement_dw_ rather than checkinClientConfig_dw_ always using real "now".
  global.resolveContextDate_ = function(spreadsheet, contextDateOverride) {
    return contextDateOverride ? new Date(contextDateOverride) : new Date();
  };
  global.openConfigSheet = function() { return makeFakeConfigSheet_test_([['Announce.11', 'HC Moved', 'HC moved to Saturday']]); };
  var withOverride = checkinClientConfig_dw_({}, '2026-08-12');
  assert.deepEqual(withOverride.announcement, { day: 11, title: 'HC Moved', message: 'HC moved to Saturday' });
  var outsideWindow = checkinClientConfig_dw_({}, '2026-08-20');
  assert.equal(outsideWindow.announcement, undefined, 'announcement key must be omitted entirely when no window is active');
  delete global.openConfigSheet;
  global.resolveContextDate_ = function() { return new Date(); };
})();

(function testCheckinClientConfigReadsTheConfigSheetExactlyOnce() {
  // F3Go30-g9bi perf follow-up: this used to be 3 separate live Sheets API reads per identify
  // (Site Q, NameSpace, announcement) — each is its own network round trip in real GAS, and a
  // PAX feels that as "sync taking forever" on every app open. Must be exactly 1 now.
  var openCalls = 0;
  global.openConfigSheet = function() {
    openCalls++;
    return makeFakeConfigSheet_test_([
      ['Site Q', 'Little John', 'lj@example.com'],
      ['NameSpace', 'F3Test', ''],
      ['Announce.11', 'HC Moved', 'HC moved to Saturday'],
    ]);
  };
  global.resolveContextDate_ = function() { return new Date(2026, 7, 12); };
  var cfg = checkinClientConfig_dw_({}, null);
  assert.equal(openCalls, 1, 'checkinClientConfig_dw_ must open the Config sheet exactly once, not once per lookup');
  assert.equal(cfg.siteQName, 'Little John');
  assert.equal(cfg.nameSpace, 'F3Test');
  assert.deepEqual(cfg.announcement, { day: 11, title: 'HC Moved', message: 'HC moved to Saturday' });
  delete global.openConfigSheet;
  global.resolveContextDate_ = function() { return new Date(); };
})();

(function testCheckinClientConfigSurvivesConfigSheetThrow() {
  // Best-effort contract (F3Go30-5nfj.2, extended by F3Go30-g9bi): a Config-sheet hiccup on the
  // announcement lookup must never break identify's config payload.
  global.openConfigSheet = function() { throw new Error('sheet API hiccup'); };
  var cfg = checkinClientConfig_dw_({}, null);
  assert.equal(cfg.announcement, undefined);
  assert.ok(cfg.bonusTypeRules, 'the rest of the config payload must still be populated');
  delete global.openConfigSheet;
})();

// ── handleSiteFeedback_ (F3Go30-1pqo.4) ──────────────────────────────────
// Reuses readEmailDeliveryPolicy_/sendConfiguredEmail_ (Utilities.js, already covered by
// test_nag.js) — these tests only check handleSiteFeedback_'s own contract: validation,
// site-Q resolution, and the email content it builds, not the delivery-policy internals.
function makeMockConfigSheetForFeedback_test_(rows) {
  const { ManagedConfigSheet } = require('../script/libSheets.js');
  return new ManagedConfigSheet({ getDataRange: () => ({ getValues: () => rows }) });
}

(function testHandleSiteFeedbackSendsEmailToSiteQWithIdentityAndVersion() {
  var sent = [];
  global.MailApp = { sendEmail: function(msg) { sent.push(msg); } };
  // sendConfiguredEmail_ (Utilities.js) logs the masked recipient via GasLogger.js's
  // maskRecipientListForLog_ — a real ambient global project-wide in GAS, but Utilities.js
  // doesn't require GasLogger.js in Node, so it must be stubbed here same as the other bare
  // GAS globals above (see test/test_gas_logger.js for the real implementation's own tests).
  global.maskRecipientListForLog_ = function(list) { return list; };
  global.openConfigSheet = function() {
    return makeMockConfigSheetForFeedback_test_([
      ['Site Q', 'Little John', 'lj@example.com'],
    ]);
  };
  global.APP_VERSION = '2.5.0.2';
  global.APP_VERSION_DATE = '2026-08-01T00:00:00.000Z';

  var res = handleSiteFeedback_({}, {
    f3Name: 'Splinter', email: 'splinter@example.com',
    rating: 4, comment: 'Loving the streak view.', clientVersion: '2.5.0.2',
  });

  assert.equal(res.ok, true);
  assert.equal(sent.length, 1, 'exactly one email sent');
  assert.equal(sent[0].to, 'lj@example.com', 'goes to the Config sheet Site Q address');
  assert.match(sent[0].subject, /Splinter/);
  assert.match(sent[0].body, /Splinter <splinter@example\.com>/, 'sender identity: F3 name + email');
  assert.match(sent[0].body, /Rating: 4\/5/);
  assert.match(sent[0].body, /Loving the streak view\./);
  assert.match(sent[0].body, /App version: 2\.5\.0\.2 \(2026-08-01T00:00:00\.000Z\)/, 'server APP_VERSION + APP_VERSION_DATE');
  assert.match(sent[0].body, /Client build: 2\.5\.0\.2/, 'client STATIC_BUILD_VERSION_, echoed as payload.clientVersion');
  // F3Go30-ckq7: handleSiteFeedback_ never supplies htmlBody, so the message object must not
  // carry the key at all (not even ''). An HTML-capable client renders a present-but-empty
  // htmlBody instead of the plain-text body above, which is exactly how this bug shipped
  // invisibly — this call site's own test only ever asserted against sent[0].body.
  assert.ok(!Object.prototype.hasOwnProperty.call(sent[0], 'htmlBody'), 'no htmlBody key when none was supplied — an empty one would blank the email in HTML-capable clients');

  delete global.MailApp;
  delete global.openConfigSheet;
  delete global.APP_VERSION;
  delete global.APP_VERSION_DATE;
  delete global.maskRecipientListForLog_;
})();

(function testHandleSiteFeedbackRejectsEmptyFeedback() {
  var sent = [];
  global.MailApp = { sendEmail: function(msg) { sent.push(msg); } };
  var res = handleSiteFeedback_({}, { f3Name: 'Splinter', email: 'splinter@example.com', rating: 0, comment: '   ' });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'empty_feedback');
  assert.equal(sent.length, 0, 'no rating and no comment means nothing is sent');
  delete global.MailApp;
})();

(function testHandleSiteFeedbackFailsSafeWithNoSiteQConfigured() {
  var sent = [];
  global.MailApp = { sendEmail: function(msg) { sent.push(msg); } };
  global.openConfigSheet = function() { return makeMockConfigSheetForFeedback_test_([]); };
  var res = handleSiteFeedback_({}, { f3Name: 'Splinter', rating: 5 });
  assert.equal(res.ok, false);
  assert.equal(res.error, 'site_q_not_configured');
  assert.equal(sent.length, 0);
  delete global.MailApp;
  delete global.openConfigSheet;
})();

// ── handleSiteFeedback_ idempotency dedupe (F3Go30-5c2a.3) ───────────────
// During the parent incident (F3Go30-5c2a) one report produced three emails: each send actually
// succeeded server-side, but the client reported the 2nd/3rd as failures, so the PAX resubmitted
// by hand. Fix is server-side dedupe on a client-minted feedbackKey (stable across a resubmission
// of the exact same report, new once the report is edited — see siteFeedbackKey_,
// static-pages/src/index.html, test/test_site_feedback_key.js), reusing ClientTelemetryLog.js's
// generic PropertiesService dedupe-store primitives (AC2) rather than a second hand-rolled store.
function setUpSiteFeedbackDedupeFixture_() {
  var sent = [];
  global.MailApp = { sendEmail: function(msg) { sent.push(msg); } };
  global.maskRecipientListForLog_ = function(list) { return list; };
  global.openConfigSheet = function() {
    return makeMockConfigSheetForFeedback_test_([['Site Q', 'Little John', 'lj@example.com']]);
  };
  installFakePropertiesStore_();
  return sent;
}

function tearDownSiteFeedbackDedupeFixture_() {
  delete global.MailApp;
  delete global.openConfigSheet;
  delete global.maskRecipientListForLog_;
}

(function testHandleSiteFeedbackSuppressesRepeatKeyWithoutSendingSecondEmail() {
  var sent = setUpSiteFeedbackDedupeFixture_();
  var report = { f3Name: 'Splinter', email: 'splinter@example.com', rating: 4, comment: 'Loving the streak view.', feedbackKey: 'key-1' };

  var loggedEvents = [];
  var realLog = global.GasLogger.log;
  global.GasLogger.log = function(name, payload) { loggedEvents.push({ name: name, payload: payload }); realLog(name, payload); };
  var first, second;
  try {
    first = handleSiteFeedback_({}, report);
    second = handleSiteFeedback_({}, report); // hand-retried resubmission, unedited report
  } finally {
    global.GasLogger.log = realLog;
  }

  assert.equal(first.ok, true);
  assert.equal(second.ok, true, 'AC3: a repeat submission must still report ok to the client');
  assert.equal(sent.length, 1, 'AC2: the repeat key must not send a second email');

  // F3Go30-ilqx: the dedupe-hit success return previously logged nothing at all.
  var dedupeSkipped = loggedEvents.filter(function(e) { return e.name === 'dashboardWebapp.siteFeedback.dedupeSkipped'; });
  assert.equal(dedupeSkipped.length, 1, 'the dedupe-hit path must emit exactly one outcome event');
  assert.equal(dedupeSkipped[0].payload.f3Name, 'Splinter');

  tearDownSiteFeedbackDedupeFixture_();
})();

(function testHandleSiteFeedbackSendsForANewKey() {
  var sent = setUpSiteFeedbackDedupeFixture_();

  var a = handleSiteFeedback_({}, { f3Name: 'Splinter', email: 'splinter@example.com', rating: 4, comment: 'Report A', feedbackKey: 'key-a' });
  var b = handleSiteFeedback_({}, { f3Name: 'Ovechkin', email: 'ovi@example.com', rating: 5, comment: 'Report B', feedbackKey: 'key-b' });

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(sent.length, 2, 'AC1: distinct keys are distinct reports, both must be sent');

  tearDownSiteFeedbackDedupeFixture_();
})();

(function testHandleSiteFeedbackSendsAgainWhenReportTextEditedProducesNewKey() {
  var sent = setUpSiteFeedbackDedupeFixture_();

  handleSiteFeedback_({}, { f3Name: 'Splinter', email: 'splinter@example.com', rating: 4, comment: 'Loving the streak view.', feedbackKey: 'key-original' });
  // Same submitter, edited comment before resubmitting: the client would mint a different
  // feedbackKey (siteFeedbackKey_ is content-derived) — simulated here by passing a new key.
  handleSiteFeedback_({}, { f3Name: 'Splinter', email: 'splinter@example.com', rating: 4, comment: 'Loving the streak view even more now.', feedbackKey: 'key-edited' });

  assert.equal(sent.length, 2, 'AC4: an edited report must send even though the same PAX resubmitted');

  tearDownSiteFeedbackDedupeFixture_();
})();

console.log('test_dashboard_webapp.js: handleSiteFeedback_ assertions passed');

console.log('test_dashboard_webapp.js: announcement splash config assertions passed');

console.log('test_dashboard_webapp.js: history-window/streak-cap assertions passed');

console.log('test_dashboard_webapp.js: all assertions passed');
