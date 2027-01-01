const assert = require('node:assert/strict');

// Stubbed before CopyTemplate.js binds them (gasRequire_ reads these exports at load time).
require('../script/signupWebapp.js').getCurrentAndNextMonths_ = function(spreadsheet) {
  return { current: { sheetId: spreadsheet.templateId === 'dstTemplate' ? 'dst' : 'src' } };
};
require('../script/PaxCache.js').wipePaxCacheAndRelatedCachesForSheet_ = function() {};

const {
  TRACKER_DATA_SHEET_NAMES_,
  planTrackerDataSheetCopy_,
  planTrackerDataColumnOverlay_,
  copyCurrentMonthTrackerDataFromSource_
} = require('../script/CopyTemplate.js');

// F3Go30-956l AC5: fixed sheet set is Tracker, Bonus Tracker, Responses (source-of-truth for
// what gets replaced).
assert.deepEqual(TRACKER_DATA_SHEET_NAMES_, ['Tracker', 'Bonus Tracker', 'Responses']);

// All three present on source -> all planned to copy.
assert.deepEqual(
  planTrackerDataSheetCopy_(TRACKER_DATA_SHEET_NAMES_, { 'Tracker': true, 'Bonus Tracker': true, 'Responses': true }),
  [
    { name: 'Tracker', action: 'copy' },
    { name: 'Bonus Tracker', action: 'copy' },
    { name: 'Responses', action: 'copy' }
  ]
);

// AC5: a sheet missing from the source is planned to skip, not a hard failure.
assert.deepEqual(
  planTrackerDataSheetCopy_(TRACKER_DATA_SHEET_NAMES_, { 'Tracker': true, 'Bonus Tracker': true }),
  [
    { name: 'Tracker', action: 'copy' },
    { name: 'Bonus Tracker', action: 'copy' },
    { name: 'Responses', action: 'skip' }
  ]
);

// Empty/undefined presence map -> everything skipped, no throw.
assert.deepEqual(
  planTrackerDataSheetCopy_(TRACKER_DATA_SHEET_NAMES_, {}),
  [
    { name: 'Tracker', action: 'skip' },
    { name: 'Bonus Tracker', action: 'skip' },
    { name: 'Responses', action: 'skip' }
  ]
);

// F3Go30-956l live-fix: an all-plain column on both sides is safe to copy whole.
assert.deepEqual(
  planTrackerDataColumnOverlay_(
    [['', ''], ['', '']],
    [['', ''], ['', '']],
    2, 2
  ),
  [{ col: 0, action: 'copy' }, { col: 1, action: 'copy' }]
);

// A column containing a formula ANYWHERE in the destination (e.g. one row's calculated total)
// is skipped in its entirety -- never partially overwritten, which would have destroyed the
// formula when written back via one Range.setValues() call (the bug this replaces).
assert.deepEqual(
  planTrackerDataColumnOverlay_(
    [['', ''], ['', '']],
    [['', ''], ['', '=SUM(A1:A1)']],
    2, 2
  ),
  [{ col: 0, action: 'copy' }, { col: 1, action: 'skip' }]
);

// A column containing a formula anywhere in the SOURCE is likewise skipped entirely -- its
// formula text must never be copied in literally.
assert.deepEqual(
  planTrackerDataColumnOverlay_(
    [['', ''], ['', '=SUM(A1:A1)']],
    [['', ''], ['', '']],
    2, 2
  ),
  [{ col: 0, action: 'copy' }, { col: 1, action: 'skip' }]
);

// Source has more columns than destination -> plan extends to cover the extra column(s).
assert.deepEqual(
  planTrackerDataColumnOverlay_(
    [['', '', '']],
    [['', '']],
    3, 2
  ),
  [{ col: 0, action: 'copy' }, { col: 1, action: 'copy' }, { col: 2, action: 'copy' }]
);

// copyCurrentMonthTrackerDataFromSource_ validates sourceTemplateId before touching any
// Drive/Sheets API (AC2's missing-id guard) — checkable without a live GAS environment.
assert.throws(
  function() { copyCurrentMonthTrackerDataFromSource_('', {}, null, function() {}); },
  /sourceTemplateId is required/
);
assert.throws(
  function() { copyCurrentMonthTrackerDataFromSource_(null, {}, null, function() {}); },
  /sourceTemplateId is required/
);

// F3Go30-nxx4: every named Tracker row has the score formulas after the copy, including rows the
// overlay added below the destination's existing formula rows (a column with a formula is never
// overlaid, so those rows would otherwise get none). Runs the real copy against grid-backed sheets.
(function() {
  function makeSheet(cells) { // cells[r][c]: value, or a string starting '=' for a formula
    cells = cells.map(function(r) { return r.slice(); });
    function range(row, col, numRows, numCols) {
      numRows = numRows || 1; numCols = numCols || 1;
      function read(fn) {
        return Array.from({ length: numRows }, function(_, r) {
          return Array.from({ length: numCols }, function(_, c) {
            return fn((cells[row - 1 + r] || [])[col - 1 + c] || '');
          });
        });
      }
      function write(r, c, v) {
        while (cells.length <= r) cells.push(cells[0].map(function() { return ''; }));
        cells[r][c] = v;
      }
      return {
        getValues: function() { return read(function(x) { return String(x).charAt(0) === '=' ? 0 : x; }); },
        getFormulas: function() { return read(function(x) { return String(x).charAt(0) === '=' ? x : ''; }); },
        clearDataValidations: function() {},
        setValues: function(values) {
          values.forEach(function(rowValues, r) {
            rowValues.forEach(function(v, c) { write(row - 1 + r, col - 1 + c, v); });
          });
        },
        // PASTE_FORMULA of one cell tiled down the target, shifting the relative row of $A<n>.
        copyTo: function(target, pasteType) {
          assert.equal(pasteType, 'PASTE_FORMULA');
          var formula = cells[row - 1][col - 1];
          for (var r = 0; r < target.numRows; r++) {
            write(target.row - 1 + r, target.col - 1, formula.replace('$A' + row, '$A' + (target.row + r)));
          }
        },
        row: row, col: col, numRows: numRows
      };
    }
    return {
      cells: cells,
      getRange: range,
      getLastRow: function() { return cells.length; },
      getLastColumn: function() { return cells[0].length; },
      getDataRange: function() { return range(1, 1, cells.length, cells[0].length); }
    };
  }

  var header = [['', ''], ['Period', ''], ['F3 Name', 'Score']];
  var source = makeSheet(header.concat([['Ann', '=SUM($A4)'], ['Bob', '=SUM($A5)'], ['Cal', '=SUM($A6)']]));
  // Destination: one formula row (not the last one), then a left-over named row without formulas.
  var destination = makeSheet(header.concat([['Old', ''], ['Old2', '=SUM($A5)'], ['Old3', ''], ['Stale', '']]));
  var books = {
    src: { getSheetByName: function(n) { return n === 'Tracker' ? source : null; } },
    dst: { getSheetByName: function(n) { return n === 'Tracker' ? destination : null; } }
  };
  global.SpreadsheetApp = {
    openById: function(id) { return books[id] || { templateId: id }; },
    CopyPasteType: { PASTE_FORMULA: 'PASTE_FORMULA' }
  };
  global.scanTrackers = function() { return {}; };

  copyCurrentMonthTrackerDataFromSource_('srcTemplate', { templateId: 'dstTemplate' });

  assert.deepEqual(destination.cells.slice(3), [
    ['Ann', '=SUM($A4)'], ['Bob', '=SUM($A5)'], ['Cal', '=SUM($A6)'], ['Stale', '=SUM($A7)']
  ]);
  assert.deepEqual(destination.cells.slice(0, 3), header);
})();

console.log('test_copy_prod_tracker_to_sit.js: all assertions passed');
