const assert = require('node:assert/strict');

const {
  findSignupMatch_,
  findSignupMatchByF3NameOnly_,
  trackerHasF3Name_,
  findEmptyTrackerSlotIndex_,
  buildResponseRowFromForm_,
  parseLinksRows_,
  resolveSignupMonths_,
  selectTargetMonth_,
  handleSignupFeedback_,
} = require('../script/signupWebapp.js');

const { resolveResponseColumns } = require('../script/response_utils.js');

// --- findSignupMatch_ — §6.1: F3 Name AND Email must both match (anti-enumeration) ---

const RESPONSE_COLUMNS = { F3_NAME: 0, EMAIL: 1 };
const ROWS = [
  ['Splinter', 'splinter@example.com'],
  ['Anchor', 'anchor@example.com'],
];

// Both match -> returns the row
assert.deepEqual(
  findSignupMatch_(ROWS, 'Splinter', 'splinter@example.com', RESPONSE_COLUMNS),
  { rowIndex: 0, row: ROWS[0] }
);

// Case-insensitive / trimmed on both fields
assert.deepEqual(
  findSignupMatch_(ROWS, '  SPLINTER  ', ' Splinter@Example.com ', RESPONSE_COLUMNS),
  { rowIndex: 0, row: ROWS[0] }
);

// F3 Name matches but email differs -> no match (do not leak partial match)
assert.equal(findSignupMatch_(ROWS, 'Splinter', 'someone-else@example.com', RESPONSE_COLUMNS), null);

// Email matches but F3 Name differs -> no match
assert.equal(findSignupMatch_(ROWS, 'NotSplinter', 'splinter@example.com', RESPONSE_COLUMNS), null);

// Neither matches -> no match
assert.equal(findSignupMatch_(ROWS, 'Nobody', 'nobody@example.com', RESPONSE_COLUMNS), null);

// --- trackerHasF3Name_ — case-insensitive, trim-normalised dedup (signupWebapp.js §8, §11) ---

const TRACKER_NAME_ROWS = [['Splinter'], ['Anchor'], ['']];

assert.equal(trackerHasF3Name_(TRACKER_NAME_ROWS, 'Splinter'), true);
assert.equal(trackerHasF3Name_(TRACKER_NAME_ROWS, 'splinter'), true);   // case-insensitive
assert.equal(trackerHasF3Name_(TRACKER_NAME_ROWS, ' Splinter '), true); // trim-normalised
assert.equal(trackerHasF3Name_(TRACKER_NAME_ROWS, 'Nobody'), false);

// --- findEmptyTrackerSlotIndex_ — fills initSheets' blank row-4 template row instead of
// skipping past it (F3Go30 implementation miss: webapp save left row 4 permanently blank) ---

assert.equal(findEmptyTrackerSlotIndex_([['']]), 0, 'fresh tracker — row 4 itself is the empty slot');
assert.equal(findEmptyTrackerSlotIndex_(TRACKER_NAME_ROWS), 2, 'first blank slot among occupied rows');
assert.equal(findEmptyTrackerSlotIndex_([['Splinter'], ['Anchor']]), -1, 'no empty slot — caller must append');
assert.equal(findEmptyTrackerSlotIndex_([]), -1);

// --- buildResponseRowFromForm_ — maps webapp form fields into a Responses row array ---

const FULL_HEADERS = [
  'Timestamp', 'Email Address', 'Are you currently participating in Go30?', 'F3 Name',
  'Team type', 'Team', 'Goal or other team name', 'WHO do you ultimately want to become?',
  'WHAT is your Go30 Challenge?', 'HOW are you going to be successful this month?',
  'Cell Phone Number', 'NAG email?', 'Constructive Comments',
];
const FULL_COLUMNS = resolveResponseColumns(FULL_HEADERS);

// --- findSignupMatchByF3NameOnly_ — detects an email change (ADR-008: keyed on F3 Name so a
// PAX can change their email) so handleSignupSave_ can retire the old row instead of leaving
// it sitting as an active duplicate alongside the new one ---

function buildFullRow(overrides) {
  var row = new Array(FULL_HEADERS.length).fill('');
  Object.keys(overrides || {}).forEach(function(key) { row[FULL_COLUMNS[key]] = overrides[key]; });
  return row;
}

const EMAIL_CHANGE_ROWS = [
  buildFullRow({ F3_NAME: 'Splinter', EMAIL: 'old@example.com', PARTICIPATION: 'Yes' }),
  buildFullRow({ F3_NAME: 'Anchor', EMAIL: 'anchor@example.com', PARTICIPATION: 'Yes' }),
  buildFullRow({ F3_NAME: 'Sapper', EMAIL: 'sapper-old@example.com', PARTICIPATION: 'DELETED' }),
];

const emailChangeMatch = findSignupMatchByF3NameOnly_(EMAIL_CHANGE_ROWS, 'Splinter', FULL_COLUMNS);
assert.equal(emailChangeMatch.rowIndex, 0);
assert.equal(findSignupMatchByF3NameOnly_(EMAIL_CHANGE_ROWS, 'splinter', FULL_COLUMNS).rowIndex, 0, 'case-insensitive');
assert.equal(findSignupMatchByF3NameOnly_(EMAIL_CHANGE_ROWS, 'Sapper', FULL_COLUMNS), null, 'a DELETED row is never matched');
assert.equal(findSignupMatchByF3NameOnly_(EMAIL_CHANGE_ROWS, 'Nobody', FULL_COLUMNS), null);

const AO_FORM_DATA = {
  participation: 'Yes',
  f3Name: 'Splinter', email: 'splinter@example.com',
  team: 'Crucible',
  who: 'A leader', what: 'A challenge', how: 'Daily effort', phone: '555-1234', nag: true,
};

// New row (no existing row) — ADR-023: TEAM holds the (already canonical) team; Team type and
// OTHER_TEAM are written blank — the AO/goal/other distinction no longer exists
const newRow = buildResponseRowFromForm_(null, FULL_COLUMNS, AO_FORM_DATA).row;
assert.equal(newRow[FULL_COLUMNS.PARTICIPATION], 'Yes');
assert.equal(newRow[FULL_COLUMNS.F3_NAME], 'Splinter');
assert.equal(newRow[FULL_COLUMNS.EMAIL], 'splinter@example.com');
assert.equal(newRow[FULL_COLUMNS.TEAM_TYPE], '');
assert.equal(newRow[FULL_COLUMNS.TEAM], 'Crucible');
assert.equal(newRow[FULL_COLUMNS.OTHER_TEAM], '');
assert.equal(newRow[FULL_COLUMNS.WHO], 'A leader');
assert.equal(newRow[FULL_COLUMNS.WHAT], 'A challenge');
assert.equal(newRow[FULL_COLUMNS.HOW], 'Daily effort');
assert.equal(newRow[FULL_COLUMNS.PHONE], '555-1234');
assert.equal(newRow[FULL_COLUMNS.NAG_EMAIL], 'Yes');

// A legacy client still sending teamType ('ao'/'other') gets the same row — teamType is ignored
const legacyRow = buildResponseRowFromForm_(null, FULL_COLUMNS, {
  ...AO_FORM_DATA, teamType: 'other', team: 'My Custom Team',
}).row;
assert.equal(legacyRow[FULL_COLUMNS.TEAM_TYPE], '');
assert.equal(legacyRow[FULL_COLUMNS.TEAM], 'My Custom Team');
assert.equal(legacyRow[FULL_COLUMNS.OTHER_TEAM], '');

// Updating an old row clears its stale Team type / Other team values
const staleTypeRow = buildResponseRowFromForm_(
  ['2026-01-01', 'old@example.com', 'Yes', 'Splinter', 'Other', 'Old Team', 'Old Team'],
  FULL_COLUMNS, AO_FORM_DATA).row;
assert.equal(staleTypeRow[FULL_COLUMNS.TEAM_TYPE], '');
assert.equal(staleTypeRow[FULL_COLUMNS.OTHER_TEAM], '');

// Update in place — existing row's untouched columns (e.g. Timestamp at index 0) are preserved
const existingRow = ['2026-01-01 00:00:00', 'old@example.com', 'Yes', 'Splinter', 'Other', '', 'Old Team', 'old who', 'old what', 'old how', '111', 'No', 'old comment'];
const updatedRow = buildResponseRowFromForm_(existingRow, FULL_COLUMNS, AO_FORM_DATA).row;
assert.equal(updatedRow[0], '2026-01-01 00:00:00', 'untouched/unmapped column preserved');
assert.equal(updatedRow[FULL_COLUMNS.TEAM], 'Crucible', 'team overwritten');
assert.equal(updatedRow[FULL_COLUMNS.NAG_EMAIL], 'Yes', 'nag overwritten');

// Partial update (feedback-only call) — fields absent from formData must be left untouched,
// not blanked. This is what handleSignupFeedback_ relies on: it only ever sends
// {feedbackRating, feedbackComment}, never re-sends f3Name/team/who/etc.
const feedbackOnlyRow = buildResponseRowFromForm_(existingRow, FULL_COLUMNS, {
  feedbackRating: 4, feedbackComment: 'Loved it',
}).row;
assert.equal(feedbackOnlyRow[FULL_COLUMNS.F3_NAME], 'Splinter', 'F3 Name untouched by partial update');
assert.equal(feedbackOnlyRow[FULL_COLUMNS.TEAM_TYPE], 'Other', 'Team type untouched by partial update');
assert.equal(feedbackOnlyRow[FULL_COLUMNS.WHO], 'old who', 'WHO untouched by partial update');
assert.equal(feedbackOnlyRow[FULL_COLUMNS.NAG_EMAIL], 'No', 'NAG untouched by partial update');
assert.equal(feedbackOnlyRow[FULL_COLUMNS.FEEDBACK_COMMENT], 'Loved it', 'feedback comment applied');

// Feedback fields are skipped gracefully when the sheet has no Feedback Rating column — but
// the skip is reported, not silently dropped (F3Go30 implementation-miss fix). The caller
// (buildResponseRowWithSelfHeal_, GAS-only) is responsible for warning + self-healing.
assert.equal(FULL_COLUMNS.FEEDBACK_RATING, undefined);
const noFeedbackColumnResult = buildResponseRowFromForm_(null, FULL_COLUMNS, {
  ...AO_FORM_DATA, feedbackRating: 5, feedbackComment: 'Great program',
});
assert.equal(noFeedbackColumnResult.row[FULL_COLUMNS.FEEDBACK_COMMENT], 'Great program'); // comment column exists
assert.equal(noFeedbackColumnResult.row.length, FULL_HEADERS.length); // no extra column appended for the missing rating
assert.deepEqual(noFeedbackColumnResult.skippedFields, ['FEEDBACK_RATING']);

// The success case (column present) reports no skips.
const FULL_COLUMNS_WITH_RATING = resolveResponseColumns(FULL_HEADERS.concat('Feedback Rating'));
const withRatingResult = buildResponseRowFromForm_(null, FULL_COLUMNS_WITH_RATING, {
  ...AO_FORM_DATA, feedbackRating: 5, feedbackComment: 'Great program',
});
assert.deepEqual(withRatingResult.skippedFields, []);
assert.equal(withRatingResult.row[FULL_COLUMNS_WITH_RATING.FEEDBACK_RATING], 5);

// --- parseLinksRows_ / resolveSignupMonths_ — §6.3 current/next month resolution from Links ---

const LINKS_VALUES = [
  ['Date', 'StartDate', 'SpreadsheetName', 'ShortTracker', 'TrackerURL', 'ShortHC', 'HC URL', 'SheetId', 'FormId'],
  [new Date(2026, 3, 1), new Date(2026, 3, 1), '2026-04 F3 Go30', null, null, null, null, 'sheet-april', 'form-april'],
  [new Date(2026, 4, 4), new Date(2026, 4, 1), '2026-05-F3 Go30', null, null, null, null, 'sheet-may', 'form-may'],
  [new Date(2026, 4, 31), new Date(2026, 5, 1), '2026-06-F3-Go30a', null, null, null, null, 'sheet-june', 'form-june'],
  [new Date(2026, 5, 20), new Date(2026, 6, 1), '2026-07-F3-Go30a', null, null, null, null, 'sheet-july-v1', 'form-july-v1'],
  // Duplicate StartDate for July (re-run) — the later `Date` should win per row.
  [new Date(2026, 5, 22), new Date(2026, 6, 1), '2026-07-F3-Go30a', null, null, null, null, 'sheet-july-v2', 'form-july-v2'],
];

const parsedLinks = parseLinksRows_(LINKS_VALUES);
assert.equal(parsedLinks.length, 5);

const today = new Date(2026, 5, 24); // June 24, 2026
const months = resolveSignupMonths_(parsedLinks, today);

assert.equal(months.current.sheetId, 'sheet-june');
assert.equal(months.current.label, 'June 2026');
assert.ok(months.next, 'next month exists in fixture');
assert.equal(months.next.sheetId, 'sheet-july-v2', 'duplicate StartDate resolved to the latest Date');
assert.equal(months.next.label, 'July 2026');

// No next-month Links row yet -> next is null, not an error
const onlyThroughJune = parseLinksRows_(LINKS_VALUES.slice(0, 4));
const monthsNoNext = resolveSignupMonths_(onlyThroughJune, today);
assert.equal(monthsNoNext.current.sheetId, 'sheet-june');
assert.equal(monthsNoNext.next, null);

// --- selectTargetMonth_ — the shared 'current'|'next'|'explicit' selector signup and
// checkin action handlers both use. ---
assert.equal(selectTargetMonth_(months, undefined), months.current, 'default is current');
assert.equal(selectTargetMonth_(months, 'current'), months.current);
assert.equal(selectTargetMonth_(months, 'next'), months.next);

// --- resolveSignupMonths_ explicit-sheetId targeting (F3Go30-i5md.6/4j4o.2) — lets a
// namespace-scoped test caller address an arbitrary month (e.g. one of the ~3 real months a
// provisioned test environment copied) that isn't 'current'/'next', so the same PAX can be
// placed in two genuinely separate months at once for cross-month bonus-relocation coverage.
// Excluded from the current/next tie-break, reachable only via its own `explicit` slot /
// targetMonth: 'explicit'. ---
const monthsWithExplicit = resolveSignupMonths_(parsedLinks, today, 'sheet-april');
assert.equal(monthsWithExplicit.current.sheetId, 'sheet-june', 'explicit target does not disturb current');
assert.equal(monthsWithExplicit.next.sheetId, 'sheet-july-v2', 'explicit target does not disturb next');
assert.equal(monthsWithExplicit.explicit.sheetId, 'sheet-april', 'explicit target reachable via its own slot');
assert.equal(selectTargetMonth_(monthsWithExplicit, 'explicit'), monthsWithExplicit.explicit);

// Unknown/absent explicitSheetId -> explicit is null, not an error
assert.equal(resolveSignupMonths_(parsedLinks, today).explicit, null, 'no explicitSheetId: explicit absent');
assert.equal(resolveSignupMonths_(parsedLinks, today, 'sheet-does-not-exist').explicit, null, 'unknown explicitSheetId: explicit absent');

// --- handleSignupFeedback_ — blank rating + blank comment must not touch the sheet at all,
// since writing them would overwrite feedback already on file. The guard runs before any
// SpreadsheetApp call, so passing null as the spreadsheet proves nothing was touched. ---

assert.deepEqual(handleSignupFeedback_(null, { feedbackRating: 0, feedbackComment: '' }), { ok: true, skipped: true });
assert.deepEqual(handleSignupFeedback_(null, { feedbackRating: 0, feedbackComment: '   ' }), { ok: true, skipped: true }, 'whitespace-only comment counts as blank');
assert.deepEqual(handleSignupFeedback_(null, {}), { ok: true, skipped: true }, 'fields entirely absent counts as blank');

console.log('test_signup_webapp.js: PASS');

// --- buildSignupIdentifyTeamFields_ — ADR-023 identify team contract (F3Go30-qeuu.2) ---
{
  const { buildSignupIdentifyTeamFields_ } = require('../script/signupWebapp.js');
  const { parseTeamDbRows_, TEAM_DB_HEADERS_ } = require('../script/teamRoster.js');
  const roster = {
    suggestions: ['SOLO (no team)', 'Crucible', 'Shieldlock'],
    knownTeams: ['Ballard', 'Crucible', 'Shieldlock'],
    entries: parseTeamDbRows_([TEAM_DB_HEADERS_, ['Shieldlock', 'Shield-Lock', 'active', '', 1]]),
  };
  // Stored team snaps to the roster spelling; installed (pre-ADR-023) clients read aoList/goalList,
  // so both carry the roster and teamType 'other' routes an old client to its free-text field.
  assert.deepEqual(buildSignupIdentifyTeamFields_(roster, 'shield lock'), {
    teamList: roster.suggestions, knownTeams: roster.knownTeams, aoList: roster.suggestions, goalList: roster.suggestions,
    teamType: 'other', team: 'Shieldlock',
  });
  assert.deepEqual(buildSignupIdentifyTeamFields_(roster, '  Brand New '), {
    teamList: roster.suggestions, knownTeams: roster.knownTeams, aoList: roster.suggestions, goalList: roster.suggestions,
    teamType: 'other', team: 'Brand New',
  });
  const blank = buildSignupIdentifyTeamFields_(roster, '');
  assert.equal(blank.teamType, '');
  assert.equal(blank.team, '');
}

// F3Go30-yvjz: PaxDB rows in any order — the pre-fill comes from the latest month, not the last row.
{
  const { findPaxDbMatch_ } = require('../script/signupWebapp.js');
  const rows = [
    ['SheetId', 'Date', 'F3 Name', 'Email', 'WHAT'],
    ['dec', new Date(2026, 11, 1), 'Anchor', 'anchor@example.com', 'December goal'],
    ['aug', new Date(2026, 7, 1), 'Anchor', 'anchor@example.com', 'August goal'],
  ];
  const ss = { getSheetByName: (name) => name === 'PaxDB' ? { getDataRange: () => ({ getValues: () => rows }) } : null };
  const savedLogger = global.GasLogger;
  global.GasLogger = { log: () => {} };
  const match = findPaxDbMatch_(ss, ' anchor ', 'ANCHOR@example.com');
  global.GasLogger = savedLogger;
  assert.equal(match.what, 'December goal');
  assert.equal(match.sheetId, 'dec');
  console.log('PASS: findPaxDbMatch_ picks the latest Date whatever the row order');
}
