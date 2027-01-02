const assert = require('node:assert/strict');
const { test } = require('node:test');
const { resolveLocalCheckinSession_ } = require('../script/CheckinSessions.js');
const { resolveTemplateSpreadsheet_, resolveContextDate_, resolveTrackerForContextDate } = require('../script/go30tools.js');
const { handleCheckinTeamContacts_, selectCheckinTeamContacts_, checkinTeamYesterdayEligible_,
  selectTeamNotSignedUp_, selectNotSignedUpContacts_ } = require('../script/dashboardWebapp.js');
const { formatRegistrationMonth_ } = require('../script/trackerSheet.js');
const responseHeaders = ['F3 Name', 'Email Address', 'Cell Phone Number', 'Are you currently participating in Go30?', 'Team',
  'Other team name', 'WHO do you ultimately want to become?', 'WHAT is your Go30 Challenge?',
  'HOW are you going to be successful this month?', 'NAG Email?'];

test('contact details come only from unique live teammate registrations, with the session email matched', () => {
  const headers = ['F3 Name', 'Email Address', 'Cell Phone Number', 'Are you currently participating in Go30?', 'NAG Email?'];
  const columns = { F3_NAME: 0, EMAIL: 1, PHONE: 2, PARTICIPATION: 3, NAG_EMAIL: 4 };
  const roster = ['Viewer', 'Alpha', 'Deleted', 'NoPhone', 'Invalid', 'Duplicate', 'SharedNumber']
    .map(name => [name, 'Crucible']).concat([['Outsider', 'Other']]);
  const responses = [
    ['Viewer', 'viewer@example.test', '202-555-0100'],
    ['Alpha', 'alpha@example.test', '+1 (202) 555-0101'],
    ['Deleted', 'deleted@example.test', '2025550102', 'DELETED'],
    ['NoPhone', 'nophone@example.test', ''],
    ['Invalid', 'invalid@example.test', '1234567?body=unexpected'],
    ['Duplicate', 'first@example.test', '2025550103'],
    ['Duplicate', 'second@example.test', '2025550104'],
    ['SharedNumber', 'shared@example.test', '(202) 555-0100'],
    ['Outsider', 'outside@example.test', '2025550106'],
  ].map(row => [row[0], row[1], row[2], row[3] || '', 'Yes']);
  responses.push(['Declined', 'declined@example.test', '2025550107', '', 'No'], ['Unasked', 'unasked@example.test', '2025550108']);
  roster.push(['Declined', 'Crucible'], ['Unasked', 'Crucible']);
  const select = email => selectCheckinTeamContacts_(roster, responses, columns, headers, { f3Name: ' viewer ', email });
  assert.deepEqual(select(' VIEWER@example.test '), {
    team: 'crucible', members: [
      { name: 'Alpha', phone: '+12025550101' },
      { name: 'SharedNumber', phone: '2025550100', excludeFromGroup: true },
    ],
  });
  assert.equal(select('someone-else@example.test'), null);
  const solo = roster.map(([name]) => [name, 'SOLO (no team)']);
  assert.equal(selectCheckinTeamContacts_(solo, responses, columns, headers, { f3Name: 'Viewer', email: 'viewer@example.test' }), null);
});

test('a contact lookup requires a non-stale session from the requested namespace', () => {
  const now = new Date().toISOString();
  const stale = new Date(Date.now() - 61 * 86400000).toISOString();
  const sheet = rows => ({ getLastRow: () => rows.length + 1, getRange: () => ({ getValues: () => rows }) });
  const namespace = rows => ({ getSheetByName: name => name === 'CheckinSessions' ? sheet(rows) : null });
  const here = namespace([['good', 'Viewer', 'viewer@example.test', now, now], ['stale', 'Viewer', 'viewer@example.test', stale, stale]]);
  assert.equal(resolveLocalCheckinSession_(here, 'good').f3Name, 'Viewer');
  const untrusted = { f3Name: 'Viewer', email: 'viewer@example.test', team: 'Crucible', resolvedContext: { f3Name: 'Viewer' } };
  const unavailable = { ok: false, error: 'team_contacts_unavailable' };
  assert.deepEqual(handleCheckinTeamContacts_(here, { ...untrusted, token: 'stale' }), unavailable);
  assert.deepEqual(handleCheckinTeamContacts_(namespace([]), { ...untrusted, token: 'good' }), unavailable);
  assert.deepEqual(handleCheckinTeamContacts_(here, untrusted), unavailable);
  global.SpreadsheetApp = { getActiveSpreadsheet: () => here };
  try {
    assert.equal(resolveTemplateSpreadsheet_({}, { ns: 'unregistered' }, true), null);
    assert.equal(resolveTemplateSpreadsheet_({}, { ns: 'unregistered' }), here);
    assert.equal(resolveTemplateSpreadsheet_({}, {}, true), here);
  } finally {
    delete global.SpreadsheetApp;
  }
});

test('a valid session reads only its current team, ignoring caller-supplied identity and month', () => {
  const now = new Date().toISOString();
  const current = new Date(2026, 0, 1);
  const sheet = rows => ({ getDataRange: () => ({ getValues: () => rows.map(row => row.slice()) }) });
  const template = {
    getSheetByName(name) {
      if (name === 'TrackerDB') return sheet([['SheetId', 'StartDate'], ['current-tracker', current], ['next-tracker', new Date(2026, 1, 1)]]);
      if (name === 'CheckinSessions') return {
        getLastRow: () => 2,
        getRange: () => ({ getValues: () => [['session', 'Viewer', 'viewer@example.test', now, now]] }),
      };
      return null;
    },
  };
  const grid = [
    responseHeaders,
    ['Viewer', 'viewer@example.test', '2025550100', '', 'Crucible'],
    ['Alpha', 'alpha@example.test', '2025550101', '', 'Crucible', '', '', '', '', 'Yes'],
    ['Other', 'other@example.test', '2025550102', '', 'Elsewhere', '', '', '', '', 'Yes'],
  ].map(row => responseHeaders.map((_, i) => row[i] || ''));
  const tracker = {
    getSheetByName: name => name !== 'Responses' ? null : {
      getLastRow: () => grid.length,
      getLastColumn: () => responseHeaders.length,
      getRange: (row, col, rows) => ({ getValues: () => grid.slice(row - 1, row - 1 + rows).map(r => r.slice()) }),
    },
  };
  const cached = new Map();
  let opened = 0;
  global.CacheService = { getScriptCache: () => ({
    get: key => cached.get(key) || null, put: (key, value) => cached.set(key, value), remove: key => cached.delete(key),
  }) };
  Object.assign(global, { resolveContextDate_, resolveTrackerForContextDate, formatRegistrationMonth_ });
  global.SpreadsheetApp = { openById(id) { assert.equal(id, 'current-tracker'); opened++; return tracker; } };
  try {
    assert.deepEqual(handleCheckinTeamContacts_(template, {
      token: 'session', contextDate: '2026-01-03', dateISO: '2026-02-03', f3Name: 'Other', team: 'Elsewhere',
    }), {
      ok: true, monthKey: '2026-01', team: 'crucible', members: [{ name: 'Alpha', phone: '2025550101' }],
    });

    assert.equal(opened, 1);
    assert.equal(handleCheckinTeamContacts_(template, { token: 'session', contextDate: '2026-01-03' }).members.length, 1);
    assert.equal(opened, 1, 'a warm cache opens no tracker');

    test('only confirmed enrollment by yesterday can produce a missing check-in warning', () => {
      const sheet = { getDataRange: () => ({ getValues: () => [
        [...responseHeaders, 'Timestamp'],
        ['Alpha', '', '', '', '', '', '', '', '', '', new Date(2025, 11, 31, 23, 30)],
        ['Newcomer', '', '', '', '', '', '', '', '', '', new Date(2026, 0, 1)],
        ['Deleted', '', '', 'Deleted', '', '', '', '', '', '', new Date(2025, 11, 31)],
        ['Unknown', '', '', '', '', '', '', '', '', '', ''],
      ] }) };
      const blank = new Set(['alpha', 'newcomer', 'deleted', 'unknown']);
      assert.deepEqual(checkinTeamYesterdayEligible_(sheet, '2025-12-31', blank), ['alpha']);
    });
  } finally {
    for (const key of ['SpreadsheetApp', 'CacheService', 'resolveContextDate_', 'resolveTrackerForContextDate', 'formatRegistrationMonth_']) delete global[key];
  }
});

test('last month teammates are those absent from this month by name, whatever their email', () => {
  const prior = [['Pogo-x', 'Crucible'], ['Pogo-x', 'Crucible'], ['Moved', 'crucible '], ['Back', 'Crucible'],
    ['', 'Crucible'], ['Elsewhere', 'Other']];
  const current = [['Pogo', 'Crucible'], [' back ', 'Crucible'], ['Moved', 'Other']];
  assert.deepEqual(selectTeamNotSignedUp_(prior, current, 'crucible'), ['Pogo-x']);
});

test('numbers for unsigned teammates go only to a viewer who was on that team last month', () => {
  const columns = { F3_NAME: 0, EMAIL: 1, PHONE: 2, TEAM: 3, PARTICIPATION: 4, NAG_EMAIL: 5 };
  const headers = ['F3 Name', 'Email Address', 'Cell Phone Number', 'Team', 'Are you currently participating in Go30?'];
  const rows = [
    ['OldViewerName', 'viewer@example.test', '2025550100', 'Crucible'],
    ['Pogo-x', 'viewer@example.test', '2025550101', 'Crucible'],
    ['Removed', 'r@example.test', '2025550102', 'Crucible', 'DELETED'],
    ['Twice', 'a@example.test', '2025550103', 'Crucible'],
    ['Twice', 'b@example.test', '2025550104', 'Crucible'],
    ['Left', 'l@example.test', '2025550105', 'Other'],
  ].map(row => [row[0], row[1], row[2], row[3], row[4] || '', 'yes']);
  rows.push(['Quiet', 'q@example.test', '2025550109', 'Crucible', '', 'No']);
  const names = ['Pogo-x', 'Removed', 'Twice', 'Left', 'Quiet'];
  const select = email => selectNotSignedUpContacts_(names, rows, columns, headers, 'crucible', email);
  assert.deepEqual(select('viewer@example.test'), [{ name: 'Pogo-x', phone: '2025550101' }]);
  assert.equal(select('newcomer@example.test'), null);
});
