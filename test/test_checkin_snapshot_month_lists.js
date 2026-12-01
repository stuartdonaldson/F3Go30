const assert = require('node:assert/strict');
const { readStaticPage_, extractFunction_, makeFakeLocalStorage_ } = require('./helpers/staticPageExtract');

// F3Go30-bsfh: the instant-paint snapshot did not store availableMonths/registeredMonthKeys, so a
// cold launch replayed [] and the month calendar showed "You're not signed up for <raw key> yet"
// for a registered PAX until the live identify landed. Real functions extracted from index.html.

function extractBlock_(src, startMarker, endMarker) {
  var s = src.indexOf(startMarker), e = src.indexOf(endMarker);
  assert.ok(s !== -1 && e !== -1 && e > s, 'markers not found: ' + startMarker);
  return src.slice(s, e);
}

function makeFakeEl_() {
  var elements = {};
  function fakeEl_(id) {
    if (!elements[id]) {
      elements[id] = {
        hidden: null, textContent: '', disabled: false,
        classList: {
          add: function(c) { if (c === 'hidden') elements[id].hidden = true; },
          remove: function(c) { if (c === 'hidden') elements[id].hidden = false; },
        },
        set innerHTML(v) {},
      };
    }
    return elements[id];
  }
  return { fakeEl_: fakeEl_, elements: elements };
}

function makeHarness_(state, callApiImpl) {
  var src = readStaticPage_();
  var body =
    extractBlock_(src, '  function isoDate_(d) {', '  function monthKeyOf_(d) {') +
    extractBlock_(src, '  var CHECKIN_SNAPSHOT_KEY_', '  // F3Go30-833s.1: the check-in token itself') +
    extractFunction_(src, 'applyMonthListsFromIdentify_') + '\n' +
    extractBlock_(src, '// ── Step: checkin — Month-to-month navigation (F3Go30-k5fn.2) ──────────', "$('calPrevMonthBtn').addEventListener");
  var ls = makeFakeLocalStorage_();
  var fe = makeFakeEl_();
  var calls = { callApi: 0 };
  var factory = new Function(
    'localStorage', 'clearTokenFromStorage_', 'state', '$', 'callApi', 'hideApiError_', 'showApiError_',
    'renderCalendar_', 'renderSelectionPanel_', 'boardRecord_', 'boardMonthGrid_', 'patchBoardDayFacts_',
    'function noteCalAwaitingLists_() {}\n' + body + '\nreturn { saveCheckinSnapshot_, loadCheckinSnapshot_, patchCheckinRegisteredMonth_, applyMonthListsFromIdentify_, loadCalMonth_ };'
  );
  var fns = factory(ls, function() {}, state, fe.fakeEl_,
    function() { calls.callApi++; return (callApiImpl || function() { return Promise.resolve({ registered: true, monthGrid: [] }); })(); },
    function() {}, function(a, e) { throw e; }, function() {}, function() {},
    function() { return null; }, function() { return []; }, function() {});
  return { fns: fns, elements: fe.elements, store: ls._store, calls: calls };
}

function freshState_() {
  return { availableMonths: [], registeredMonthKeys: [], registeredMonthsKnown: false, calMonthKey: null, calLoading: false, monthGrid: [], board: {} };
}

function today_() {
  var d = new Date();
  var p = function(n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function identify_(extra) {
  return Object.assign({
    f3Name: 'Ivan', email: 'i@example.com', team: 'Red', monthLabel: 'December 2026',
    goals: [], resolvedContext: {}, monthGrid: [{ dateIso: today_(), status: 'pending' }],
    todayStatus: 'pending', yesterdayStatus: null, yesterdayAvailable: false, config: {},
  }, extra || {});
}

var MONTHS = [{ monthKey: '2026-11', label: 'November 2026' }, { monthKey: '2026-12', label: 'December 2026' }];

// AC1: round trip through save/load/replay restores both lists and marks them known.
(function testSnapshotRoundTripRestoresMonthLists() {
  var state = freshState_();
  var h = makeHarness_(state);
  h.fns.saveCheckinSnapshot_('tok', identify_({ availableMonths: MONTHS, registeredMonthKeys: ['2026-12'] }));
  var snap = h.fns.loadCheckinSnapshot_('tok');
  h.fns.applyMonthListsFromIdentify_(snap);
  assert.deepEqual(state.availableMonths, MONTHS);
  assert.deepEqual(state.registeredMonthKeys, ['2026-12']);
  assert.equal(state.registeredMonthsKnown, true);
  return h.fns.loadCalMonth_('2026-12').then(function() {
    assert.notEqual(h.elements.calSignupPrompt.hidden, false, 'registered month must not show the signup gate');
    console.log('✓ snapshot round trip restores month lists; no gate');
  });
})();

// AC2: previous-release fixture (no list fields) loads, lists unknown, NO gate, loading label.
(async function testPreviousReleaseSnapshotShowsLoadingNotGate() {
  var state = freshState_();
  var h = makeHarness_(state);
  // Exactly the fields the previous release wrote.
  var prev = identify_();
  delete prev.availableMonths; delete prev.registeredMonthKeys;
  h.fns.saveCheckinSnapshot_('tok', prev);
  var snap = h.fns.loadCheckinSnapshot_('tok');
  assert.ok(snap, 'previous-release snapshot must still load');
  h.fns.applyMonthListsFromIdentify_(snap);
  assert.equal(state.registeredMonthsKnown, false, 'absent lists are unknown');
  await h.fns.loadCalMonth_('2026-12');
  assert.notEqual(h.elements.calSignupPrompt && h.elements.calSignupPrompt.hidden, false, 'gate must not be shown while unknown');
  assert.equal(h.elements.calMonthNavLabel.textContent, 'Loading…');
  assert.equal(h.calls.callApi, 0, 'no monthGrid RPC while lists are unknown');

  // Live identify lands with real lists: registered month, no gate; unregistered month, gate.
  h.fns.applyMonthListsFromIdentify_({ availableMonths: MONTHS, registeredMonthKeys: ['2026-12'] });
  await h.fns.loadCalMonth_('2026-12');
  assert.equal(h.elements.calMonthNavLabel.textContent, 'December 2026');
  assert.notEqual(h.elements.calSignupPrompt.hidden, false);
  await h.fns.loadCalMonth_('2026-11');
  assert.equal(h.elements.calSignupPrompt.hidden, false, 'genuinely unregistered month shows the gate');
  assert.match(h.elements.calSignupPromptText.textContent, /November 2026/);
  console.log('✓ previous-release snapshot: loading while unknown, gate only for a genuinely unregistered month');
})();

// Unknown is distinct from legitimately empty.
(function testEmptyRegisteredListIsKnown() {
  var state = freshState_();
  var h = makeHarness_(state);
  h.fns.applyMonthListsFromIdentify_({ availableMonths: MONTHS, registeredMonthKeys: [] });
  assert.equal(state.registeredMonthsKnown, true);
  return h.fns.loadCalMonth_('2026-12').then(function() {
    assert.equal(h.elements.calSignupPrompt.hidden, false, 'known-empty registration still gates');
    console.log('✓ known-empty registeredMonthKeys still shows the gate');
  });
})();

// AC3: in-session signup is written through to the stored snapshot, savedAt untouched.
(function testInSessionSignupPatchesSnapshot() {
  var state = freshState_();
  var h = makeHarness_(state);
  h.fns.saveCheckinSnapshot_('tok', identify_({ availableMonths: MONTHS, registeredMonthKeys: ['2026-11'] }));
  h.fns.patchCheckinRegisteredMonth_('tok', '2026-12');
  h.fns.patchCheckinRegisteredMonth_('tok', '2026-12'); // idempotent
  var snap = h.fns.loadCheckinSnapshot_('tok');
  assert.deepEqual(snap.registeredMonthKeys, ['2026-11', '2026-12']);
  // A legacy snapshot (lists unknown) must stay unknown, not become a one-element "known" list.
  var h2 = makeHarness_(freshState_());
  var prev = identify_(); h2.fns.saveCheckinSnapshot_('tok', prev);
  h2.fns.patchCheckinRegisteredMonth_('tok', '2026-12');
  assert.equal(h2.fns.loadCheckinSnapshot_('tok').registeredMonthKeys, undefined);
  console.log('✓ in-session signup patches stored snapshot; legacy stays unknown');
})();
