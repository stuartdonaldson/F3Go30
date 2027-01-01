// surveyDriveFolder (F3Go30-094i): the payload must carry no PAX name, email or free cell text.
const assert = require('node:assert/strict');
const survey = require('../script/driveSurvey.js');

const DATE = new Date('2026-06-02T10:00:00Z');

function fakeSheet(name, rows) {
  return {
    getName: () => name,
    getFormUrl: () => null,
    isSheetHidden: () => false,
    getLastRow: () => rows.length,
    getDataRange: () => ({ getValues: () => rows }),
    getRange: (row, col, numRows) => ({
      getValues: () => rows.slice(row - 1, row - 1 + numRows).map((r) => [r[col - 1]]),
    }),
  };
}

const sheets = [
  fakeSheet('Activity', [
    ['Datetime', 'User', 'Message', 'Sheetname'],
    ['2026-06-01 08:00:00', 'pax@example.com', 'Response', 'SecretName'],
    [DATE, 'pax@example.com', 'Redirect to static checkin (SecretName)', 'x'],
    [DATE, 'pax@example.com', 'SecretName did a thing', 'x'],
  ]),
  fakeSheet('Responses', [['Timestamp', 'Email', 'F3 Name'], [DATE, 'pax@example.com', 'SecretName']]),
  fakeSheet('TrackerDB', [['StartDate', 'SpreadsheetName', 'SheetId'], [DATE, '2026-07-F3-Go30a', 'abc']]),
];

global.SpreadsheetApp = {
  openById: () => ({
    getFormUrl: () => null,
    getSheets: () => sheets,
    getSheetByName: (name) => sheets.find((s) => s.getName() === name) || null,
  }),
};

const result = survey.surveySpreadsheet_('id1');
const json = JSON.stringify(result);
assert.ok(!json.includes('SecretName'), 'PAX name leaked');
assert.ok(!json.includes('example.com'), 'email leaked');
assert.deepEqual(Object.keys(result.activity).sort(), ['Redirect to static checkin', 'Response', 'other']);
assert.deepEqual(result.responses, { count: 1, latest: DATE.toISOString() });
assert.equal(result.trackerDb[0].sheetId, 'abc');

const log = survey.surveyLogFileTally_(
  '# header\n=== 2026-06-01T00:00:00.000Z copyAndInit ===\n{}\n\n=== 2026-06-03T00:00:00.000Z copyAndInit ===\n{}\n'
);
assert.deepEqual(log, { copyAndInit: { count: 2, latest: '2026-06-03T00:00:00.000Z' } });
assert.equal(survey.surveyDriveFolder_({ mode: 'list' }).ok, false);
