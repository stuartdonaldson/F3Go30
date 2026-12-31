const assert = require('node:assert/strict');

const {
  planDesiredEditTriggers_,
  MAX_EDIT_TRIGGERS_,
  clearAllPerTrackerTriggersBySheetId_,
  ttlMonthStart_,
  ttlMergeTrackerRowsAcrossNamespaces_
} = require('../script/TrackerTriggerLifecycle.js');

// ── planDesiredEditTriggers_ — pure decision function (F3Go30-n2yi) ────────────────────────

var today = new Date('2026-07-17T00:00:00');

function noneTrashed_() { return false; }
function row_(sheetId, month, name) {
  return { sheetId: sheetId, startDate: month ? new Date(month + '-01T00:00:00') : '', spreadsheetName: name || 'Go30 ' + sheetId };
}
function desired_(bound, ns, on, trashed) {
  return planDesiredEditTriggers_(bound, ns || [], on || today, trashed || noneTrashed_).desired;
}

// The window is previous/current/next month, ordered current, next, previous.
assert.deepEqual(desired_([row_('prev', '2026-06'), row_('cur', '2026-07'), row_('next', '2026-08')]), ['cur', 'next', 'prev']);
// Aged out, not yet active, and rows without a sheetId are not desired.
assert.deepEqual(desired_([row_('stale', '2026-05'), row_('far', '2026-09'), row_('', '2026-07')]), []);
// December/January boundary.
assert.deepEqual(
  desired_([row_('nov', '2026-11'), row_('dec', '2026-12'), row_('jan', '2027-01'), row_('feb', '2027-02'), row_('mar', '2027-03')],
    [], new Date('2027-01-05T00:00:00')),
  ['jan', 'feb', 'dec']);
// Re-created (Expired) and (Smoke) trackers are not desired.
assert.deepEqual(desired_([row_('e', '2026-07', 'Go30 (Expired)'), row_('s', '2026-07', 'Go30 (Smoke)')]), []);
// Trashed or gone is not desired, and Drive is only asked about otherwise-eligible rows.
(function() {
  var asked = [];
  var got = desired_([row_('gone', '2026-07'), row_('ok', '2026-07'), row_('old', '2025-01')], [], today,
    function(id) { asked.push(id); return id === 'gone'; });
  assert.deepEqual(got, ['ok']);
  assert.deepEqual(asked, ['gone', 'ok']);
})();
// An unparseable StartDate is not treated as aged out; it is just cut first.
assert.deepEqual(desired_([row_('undated', null), row_('prev', '2026-06')]), ['prev', 'undated']);
// Never more than the limit, and a bound tracker is never cut for a namespace one. A sheetId in
// both sources counts once.
(function() {
  var ns = [];
  for (var i = 0; i < 20; i++) ns.push(row_('ns' + i, '2026-07'));
  var plan = planDesiredEditTriggers_([row_('b-prev', '2026-06'), row_('ns0', '2026-07')], ns, today, noneTrashed_);
  assert.equal(MAX_EDIT_TRIGGERS_, 12);
  assert.equal(plan.desired.length, MAX_EDIT_TRIGGERS_);
  assert.deepEqual(plan.desired.slice(0, 2), ['ns0', 'b-prev']);
  assert.equal(plan.overLimit.length, 21 - MAX_EDIT_TRIGGERS_);
  assert.equal(plan.overLimit.indexOf('b-prev'), -1);
})();

// ttlMonthStart_ — first-of-month arithmetic used to compute the "previous month" cutoff.
assert.equal(ttlMonthStart_(new Date('2026-07-17T00:00:00'), -1).getTime(), new Date('2026-06-01T00:00:00').getTime());
assert.equal(ttlMonthStart_(new Date('2026-01-05T00:00:00'), -1).getTime(), new Date('2025-12-01T00:00:00').getTime());

// ── clearAllPerTrackerTriggersBySheetId_ — direct ScriptApp filtering, no spreadsheet open ──

(function() {
  var deleted = [];
  function makeFakeTrigger(handlerFunction, sourceId) {
    return {
      getHandlerFunction: function() { return handlerFunction; },
      getTriggerSourceId: function() { return sourceId; }
    };
  }
  global.ScriptApp = {
    getProjectTriggers: function() {
      return [
        makeFakeTrigger('handleTrackerEdit_', 'tracker-a'),
        makeFakeTrigger('handleFormSubmit_', 'tracker-a'),
        makeFakeTrigger('onFormSubmit', 'tracker-a'), // legacy handler name
        makeFakeTrigger('handleTrackerEdit_', 'tracker-b'),
        makeFakeTrigger('someOtherHandler_', 'tracker-a')
      ];
    },
    deleteTrigger: function(trigger) { deleted.push(trigger); }
  };

  var removed = clearAllPerTrackerTriggersBySheetId_('tracker-a');
  assert.equal(removed, 3, 'removes edit + form-submit + legacy form-submit triggers for tracker-a only');
  assert.deepEqual(deleted.map(function(t) { return t.getHandlerFunction(); }).sort(),
    ['handleFormSubmit_', 'handleTrackerEdit_', 'onFormSubmit']);
})();

// ── removeRetiredFormSubmitTriggers_ — ADR-024 (F3Go30-61ln.2): the HC Form is retired, so the
// sweep deletes every form-submit trigger (current + legacy handler names) on ANY source, and
// nothing else ─────────────────────────────────────────────────────────────────────────────
(function() {
  const { removeRetiredFormSubmitTriggers_ } = require('../script/TrackerTriggerLifecycle.js');
  var deleted = [];
  function makeFakeTrigger(handlerFunction, sourceId) {
    return {
      getHandlerFunction: function() { return handlerFunction; },
      getTriggerSourceId: function() { return sourceId; }
    };
  }
  global.ScriptApp = {
    getProjectTriggers: function() {
      return [
        makeFakeTrigger('handleTrackerEdit_', 'tracker-a'),
        makeFakeTrigger('handleFormSubmit_', 'tracker-a'),
        makeFakeTrigger('handleFormSubmit_', 'tracker-live'),
        makeFakeTrigger('onFormSubmit', 'tracker-old'),
        makeFakeTrigger('autoGenerateNextMonthTracker', 'template')
      ];
    },
    deleteTrigger: function(trigger) { deleted.push(trigger); }
  };
  var removed = removeRetiredFormSubmitTriggers_();
  assert.deepEqual(removed, [
    { handlerFunction: 'handleFormSubmit_', sourceId: 'tracker-a' },
    { handlerFunction: 'handleFormSubmit_', sourceId: 'tracker-live' },
    { handlerFunction: 'onFormSubmit', sourceId: 'tracker-old' },
  ]);
  assert.deepEqual(deleted.map(function(t) { return t.getHandlerFunction(); }),
    ['handleFormSubmit_', 'handleFormSubmit_', 'onFormSubmit'], 'edit and other triggers untouched');
})();

// ── ttlMergeTrackerRowsAcrossNamespaces_ — multi-namespace sweep (F3Go30-jykq) ──────────────
// syncTrackerTriggers_ only ever read the bound (Template) spreadsheet's own TrackerDB, so a
// tracker created inside an ADR-014 namespace-provisioned copy (tools/smokeTestNamespace.js)
// was invisible to the sweep and its per-tracker triggers could never be cleaned up. This merge
// step unions the bound spreadsheet's TrackerDB rows with every registered namespace's own
// TrackerDB rows for planDesiredEditTriggers_ — same
// "enumerate NamespaceDB, best-effort per namespace" shape as PaxCache.js's
// collectKnownTrackerSheetIds_ (F3Go30-440b.2 follow-up).

// Unions bound + every namespace's rows, deduped by sheetId (first sighting wins).
(function testMergeUnionsBoundAndEveryNamespace() {
  var boundState = { bySheetId: { 'bound-1': { sheetId: 'bound-1', startDate: new Date('2026-07-01') } } };
  var namespaceRows = [
    { namespace: 'sit-smoke', templateId: 'ns-tmpl-1' },
    { namespace: 'sit-demo', templateId: 'ns-tmpl-2' }
  ];
  function readNamespaceTrackerStateFn(templateId) {
    if (templateId === 'ns-tmpl-1') {
      return { bySheetId: { 'ns1-tracker': { sheetId: 'ns1-tracker', startDate: new Date('2026-07-01') } } };
    }
    if (templateId === 'ns-tmpl-2') {
      return { bySheetId: { 'ns2-tracker': { sheetId: 'ns2-tracker', startDate: new Date('2026-07-01') } } };
    }
    throw new Error('unexpected templateId: ' + templateId);
  }
  var rows = ttlMergeTrackerRowsAcrossNamespaces_(boundState, namespaceRows, readNamespaceTrackerStateFn);
  assert.deepEqual(rows.map(function(r) { return r.sheetId; }).sort(),
    ['bound-1', 'ns1-tracker', 'ns2-tracker']);
})();

// A namespace whose spreadsheet can no longer be opened (trashed, or torn down but a stray
// NamespaceDB row survives) contributes nothing and is reported via the callback, not thrown —
// one unreachable namespace must never abort the whole sweep.
(function testMergeSkipsUnreachableNamespaceAndReportsIt() {
  var boundState = { bySheetId: { 'bound-1': { sheetId: 'bound-1', startDate: new Date('2026-07-01') } } };
  var namespaceRows = [{ namespace: 'gone', templateId: 'ns-tmpl-gone' }];
  function readNamespaceTrackerStateFn() { throw new Error('spreadsheet not found'); }
  var unreachable = [];
  var rows = ttlMergeTrackerRowsAcrossNamespaces_(boundState, namespaceRows, readNamespaceTrackerStateFn,
    function(nsRow, err) { unreachable.push({ namespace: nsRow.namespace, error: err.message }); });
  assert.deepEqual(rows.map(function(r) { return r.sheetId; }), ['bound-1']);
  assert.deepEqual(unreachable, [{ namespace: 'gone', error: 'spreadsheet not found' }]);
})();

// Same sheetId appearing in two sources (should never happen in practice — each tracker belongs
// to exactly one TrackerDB — but dedup must not double-count if it ever did) keeps one entry.
(function testMergeDedupesSameSheetIdAcrossSources() {
  var boundState = { bySheetId: { 'dup': { sheetId: 'dup', startDate: new Date('2026-06-01') } } };
  var namespaceRows = [{ namespace: 'ns', templateId: 'ns-tmpl' }];
  function readNamespaceTrackerStateFn() {
    return { bySheetId: { 'dup': { sheetId: 'dup', startDate: new Date('2026-08-01') } } };
  }
  var rows = ttlMergeTrackerRowsAcrossNamespaces_(boundState, namespaceRows, readNamespaceTrackerStateFn);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].startDate.getTime(), new Date('2026-06-01').getTime(), 'first sighting (bound) wins');
})();

// A namespace row with no templateId (malformed registry row) is skipped without attempting a read.
(function testMergeSkipsNamespaceRowWithNoTemplateId() {
  var boundState = { bySheetId: {} };
  var namespaceRows = [{ namespace: 'broken', templateId: '' }];
  function readNamespaceTrackerStateFn() { throw new Error('should never be called'); }
  var rows = ttlMergeTrackerRowsAcrossNamespaces_(boundState, namespaceRows, readNamespaceTrackerStateFn);
  assert.deepEqual(rows, []);
})();

// No namespaces registered at all — behaves exactly like the old single-spreadsheet read.
(function testMergeWithNoNamespacesReturnsJustBoundRows() {
  var boundState = { bySheetId: { 'bound-only': { sheetId: 'bound-only', startDate: new Date('2026-07-01') } } };
  var rows = ttlMergeTrackerRowsAcrossNamespaces_(boundState, [], function() { throw new Error('should never be called'); });
  assert.deepEqual(rows.map(function(r) { return r.sheetId; }), ['bound-only']);
})();

console.log('test_tracker_trigger_lifecycle.js: all assertions passed');
