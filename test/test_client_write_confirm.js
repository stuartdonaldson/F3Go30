const assert = require('node:assert/strict');
const {
  readStaticPage_, extractTransportBlock_, extractFunction_, makeFakeLocalStorage_, makeFakeClock_,
} = require('./helpers/staticPageExtract');

// F3Go30-5c2a.7: a transport failure on a check-in POST is not evidence the write failed (ADR-022:
// doPost runs to completion before the redirect hop the response is lost on). The client keeps
// the optimistic value, asks the server what it holds (a monthGrid read-back), and only shows the
// failure banner when the server says the write is not there.
//
// Runs the REAL confirmWrite_ (transport block), the REAL submitCheckinWrite_/ackCheckinWrite_/
// checkinProbe_/confirmCheckinWrite_, and the REAL showApiError_/captureClientError_ against
// injected fetch / clock stand-ins — same extraction pattern as test_client_transport_resilience.js
// and test_client_reconnect_telemetry.js, no re-implementations.

var CHECKIN_FUNCTIONS_ = [
  'hideApiError_', 'setButtonLoading_', 'valueToStatus_', 'monthKeyOf_', 'parseIsoDate_', 'showApiError_',
  'submitCheckinWrite_', 'ackCheckinWrite_', 'checkinProbe_', 'confirmCheckinWrite_', 'setWriteConfirmNotice_',
  'bonusProbe_', 'applyBonusSaved_', 'confirmBonusWrite_', 'submitBonusSave_', 'armSignupReminderAfter_',
  // F3Go30-4zjj: the stored-check-in and resend functions
  'readLocal_', 'writeLocal_', 'statusToValue_', 'formatNavDate_', 'pendingStoreKey_', 'pendingOwner_', 'pendingKeyFor_',
  'loadPendingCheckins_', 'savePendingCheckins_', 'rememberPendingCheckin_', 'forgetPendingCheckin_', 'unsavedDays_',
  'isLatestTap_', 'submitCheckin_', 'failCheckinWrite_', 'noteResend_', 'resendPendingCheckins_', 'resendOne_',
];

function makeHarness_(opts) {
  opts = opts || {};
  var src = readStaticPage_();
  // bonusFormGen_ / BONUS_ERROR_TEXT_ are file-level vars the extracted bonus functions close over.
  var body = 'var resendingCheckins_ = false; var resendNotes_ = {}; var PENDING_CHECKIN_MAX_AGE_MS_ = 72 * 3600000; var CAL_STATUS_LABELS_ = { done: "Hit it", missed: "Missed it", pending: "No check-in", absent: "Failed" };\n' +
    'var SIGNUP_REMINDER_CELEBRATION_MAX_MS_ = 8000; var bonusFormGen_ = 0; var BONUS_ERROR_TEXT_ = { locked: "Bonus Tracker is busy right now", invalid_link: "bad link", pax_not_new: "not new" };\n' +
    extractFunction_(src, 'hashString_') + '\n' + extractTransportBlock_(src) + '\n' +
    CHECKIN_FUNCTIONS_.map(function(n) { return extractFunction_(src, n); }).join('\n');

  var clock = makeFakeClock_();
  var fetchCalls = [];
  var els = {};
  function el(id) {
    if (!els[id]) {
      els[id] = {
        id: id, textContent: '', href: '', hidden: true, dataset: {}, disabled: false,
        classList: {
          add: function(c) { if (c === 'hidden') els[id].hidden = true; },
          remove: function(c) { if (c === 'hidden') els[id].hidden = false; },
          toggle: function(c, on) { if (c === 'hidden') els[id].hidden = !!on; },
        },
      };
    }
    return els[id];
  }
  var state = {
    currentStep: 'checkin', f3Name: 'Little John', email: 'lj@example.test', resolvedContext: null,
    locallyWrittenIso: {}, writeGenByIso_: {}, board: {}, pendingSelfWrites: {}, calMonthKey: '2026-09',
    monthGrid: [], lastEditedDayIso: null,
  };
  var calls = { bonusInvalidate: [], bonusClosed: 0, bonusList: 0, bonusReport: [], revert: [], apply: [], boardMonthGrid: 0, snapshotPatch: [], paints: [] };
  var fakeLocalStorage = opts.localStorage || makeFakeLocalStorage_();

  var factory = new Function(
    'WEBAPP_URL', 'CMD_', 'NS_', 'CONTEXT_DATE_', 'STATIC_BUILD_VERSION_',
    'fetch', 'setTimeout', 'clearTimeout', 'Date', 'AbortController', '$', 'window', 'localStorage', 'navigator',
    'state', 'SITE_Q_NAME', 'SITE_Q_EMAIL', 'applyOwnDayWrite_', 'revertOwnDayWrite_', 'boardMonthGrid_',
    'loadDashboard_', 'loadCalMonth_', 'loadBonusList_', 'isoDate_', 'patchCheckinSnapshot_', 'SAVED_IDENTITY_TOKEN', 'armSignupReminder_',
    'invalidateMonthCacheFor_', 'closeBonusForm_', 'reportBonusSaveOutcome_',
    'paintCheckinDay_', 'paintPendingMarks_', 'shownStatusFor_', 'rollCheckinDays_',
    body +
    '\nreturn { confirmWrite_: confirmWrite_, submitCheckinWrite_: submitCheckinWrite_, submitCheckin_: submitCheckin_, checkinProbe_: checkinProbe_,' +
    '\n  hideApiError_: hideApiError_, setWriteConfirmNotice_: setWriteConfirmNotice_, bonusProbe_: bonusProbe_,' +
    '\n  resendPendingCheckins_: resendPendingCheckins_, loadPendingCheckins_: loadPendingCheckins_,' +
    '\n  submitBonusSave_: submitBonusSave_, bumpBonusFormGen_: function() { bonusFormGen_++; } };'
  );
  var fns = factory(
    'https://example.test/exec', 'checkin', 'testns', '', '2.6.6.0',
    function(url, fetchOpts) {
      var call = { url: url, body: JSON.parse(fetchOpts.body) };
      fetchCalls.push(call);
      return opts.fetchImpl(call, fetchCalls.length);
    },
    clock.setTimeout, clock.clearTimeout, clock.Date, AbortController, el,
    { addEventListener: function() {}, Celebrations: opts.celebrations }, fakeLocalStorage, { onLine: true },
    state, 'Test Q', 'q@example.test',
    function(dateIso, value) { calls.apply.push([dateIso, value]); },
    function(dateIso) { calls.revert.push(dateIso); },
    function() { calls.boardMonthGrid++; return []; },
    function() {}, function() {}, function() { calls.bonusList++; return Promise.resolve(); }, String,
    function(token, dateIso, status) { calls.snapshotPatch.push([token, dateIso, status]); }, 'tok-lj',
    function() { calls.armReminder = (calls.armReminder || 0) + 1; },
    function(iso) { calls.bonusInvalidate.push(iso); },
    function() { calls.bonusClosed++; },
    function(rowIndex, whenIso) { calls.bonusReport.push([rowIndex, whenIso]); },
    function(dateIso, status) { calls.paints.push([dateIso, status]); },
    function() {},
    function() { return 'pending'; }, // the status on screen before the tap
    function() {} // the day roll: tests/playwright/optimistic-checkin.spec.js
  );

  return Object.assign(fns, {
    clock: clock, fetchCalls: fetchCalls, el: el, state: state, calls: calls,
    /** Every kind:'error' telemetry record captured (still queued — nothing here acks them). */
    errorRecords: function() {
      return JSON.parse(fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]')
        .filter(function(r) { return r.kind === 'error'; });
    },
    /** Every kind:'tap' telemetry record captured (F3Go30-2hr6). */
    tapRecords: function() {
      return JSON.parse(fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]')
        .filter(function(r) { return r.kind === 'tap'; });
    },
    fetchCallsFor: function(action) { return fetchCalls.filter(function(c) { return c.body.action === action; }); },
  });
}

function transportError_() { return Object.assign(new Error('Failed to fetch'), { isTransport: true }); }
function json_(body) {
  return Promise.resolve({ ok: true, status: 200, json: function() { return Promise.resolve(body); } });
}
function flush_() { return new Promise(function(r) { setImmediate(r); }); }
function grid_(dateIso, status) { return { ok: true, registered: true, monthGrid: [{ dateIso: dateIso, status: status }] }; }

/** A probe stub: `steps` is consumed one per call; an Error rejects, a function runs (and may
 * advance the clock), anything else resolves. Records the call count. */
function scriptedProbe_(steps) {
  var p = { calls: 0 };
  p.probe = function() {
    var step = steps[Math.min(p.calls, steps.length - 1)];
    p.calls++;
    if (typeof step === 'function') return step();
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
  };
  return p;
}
var landedIfTrue_ = function(json) { return json === true; };

// ── AC1: confirmWrite_'s loop ─────────────────────────────────────────────────────────────────

async function testLanded_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var p = scriptedProbe_([true]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'landed');
  assert.equal(r.attempts, 1);
  assert.equal(r.elapsedMs, 0);
}

async function testMissing_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var p = scriptedProbe_([false]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'missing', 'an answer that says the write is absent is terminal');
  assert.equal(p.calls, 1);
}

async function testLostProbesThenLanded_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var p = scriptedProbe_([transportError_(), transportError_(), true]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'landed', 'a lost probe is not an answer — try again');
  assert.equal(r.attempts, 3);
  assert.equal(r.elapsedMs, 8000, 'two lost probes wait WRITE_CONFIRM_INTERVAL_MS_ (4s) each');
}

async function testAttemptCapIsUnknownNeverMissing_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var p = scriptedProbe_([transportError_()]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'unknown', 'every probe lost must never read as "missing" (Little John case)');
  assert.equal(r.attempts, 3);
  assert.equal(p.calls, 3);
}

async function testDeadlineIsUnknown_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  // Each lost probe burns 40s (a read that ran its retries): 40s, wait 4s, 40s more = 84s > 60s.
  var p = scriptedProbe_([function() { h.clock.advance(40000); return Promise.reject(transportError_()); }]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'unknown');
  assert.equal(r.attempts, 2, 'the deadline stops a third probe even though the attempt cap is not reached');
}

// Spec clarification (post F3Go30-5c2a.9): the deadline is checked only BEFORE starting a probe;
// a probe already in flight when it passes is allowed to finish and its answer is honoured.
async function testInFlightProbeAnswerHonouredAfterDeadline_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var p = scriptedProbe_([function() { h.clock.advance(70000); return Promise.resolve(true); }]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'landed', 'a probe that answers after the deadline elapsed still counts');
  assert.equal(r.attempts, 1);
  assert.equal(r.elapsedMs, 70000);
}

async function testServerErrorProbeIsUnknownImmediately_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var p = scriptedProbe_([new Error('Server reported an error')]);
  var r = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: p.probe, landed: landedIfTrue_ }));
  assert.equal(r.outcome, 'unknown');
  assert.equal(r.attempts, 1, 'a server that answered with an error is not re-asked');
}

async function testNeverThrows_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var r1 = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: function() { throw new Error('sync'); }, landed: landedIfTrue_ }));
  assert.equal(r1.outcome, 'unknown');
  var r2 = await h.clock.drain(h.confirmWrite_({ action: 'checkin', probe: function() { return Promise.resolve(1); }, landed: function() { throw new Error('bad'); } }));
  assert.equal(r2.outcome, 'unknown');
  assert.equal(h.errorRecords().length, 0, 'confirmWrite_ never captures telemetry itself');
}

// ── AC2: the check-in prober ──────────────────────────────────────────────────────────────────

async function testCheckinProbeReadsMonthGridLiveAndMatchesDateAndStatus_() {
  var h = makeHarness_({ fetchImpl: function() { return json_(grid_('2026-09-14', 'done')); } });
  h.state.board['2026-09'] = { stale: true }; // must never be consulted
  var d = h.checkinProbe_('2026-09-14', 'done');
  assert.equal(d.action, 'checkin');
  assert.equal(d.landed(await d.probe()), true);
  assert.equal(h.fetchCalls.length, 1);
  assert.equal(h.fetchCalls[0].body.action, 'monthGrid');
  assert.equal(h.fetchCalls[0].body.monthKey, '2026-09');
  assert.equal(h.fetchCalls[0].body.f3Name, 'Little John');
  assert.equal(d.landed(grid_('2026-09-14', 'missed')), false, 'the old value is "missing"');
  assert.equal(d.landed(grid_('2026-09-13', 'done')), false, 'a different day does not count');
  assert.equal(d.landed({ ok: true, registered: false, monthGrid: [{ dateIso: '2026-09-14', status: 'done' }] }), false);
}

// ── AC3-AC7: the wired-in behaviour, through the real submitCheckinWrite_ ───────────────────────

/** checkin POST is dropped (a transport error); monthGrid is answered by `monthGridImpl`. */
function makeCheckinHarness_(monthGridImpl) {
  return makeHarness_({ fetchImpl: function(call) {
    if (call.body.action === 'checkin') return Promise.reject(new TypeError('Failed to fetch'));
    return monthGridImpl(call);
  } });
}

// F3Go30-koqf.2 AC: celebration code that throws, at either call, leaves the check-in saved.
async function testThrowingCelebrationLeavesCheckinSaved_() {
  var thrown = 0;
  var boom = function() { thrown++; throw new Error('celebration bug'); };
  var h = makeHarness_({ celebrations: { before: boom, tap: boom, after: boom, failed: boom }, fetchImpl: function() { return json_({ ok: true }); } });
  var s = submit_(h, '2026-09-14', 1);
  await flush_(); await flush_();
  assert.equal(thrown, 3, 'every call ran');
  assert.deepEqual(s.painted(), ['done']);
  assert.deepEqual(h.loadPendingCheckins_(), {}, 'confirmed, so no longer stored');
  assert.deepEqual(h.calls.revert, []);
  assert.equal(h.calls.armReminder, 1);
}

function makeBtn_() {
  return { dataset: {}, textContent: 'Yes', disabled: false };
}

function submit_(h, dateIso, value) {
  var btn = makeBtn_();
  h.submitCheckinWrite_({ btn: btn, dateIso: dateIso, value: value });
  return { btn: btn, painted: function() {
    return h.calls.paints.filter(function(p) { return p[0] === dateIso; }).map(function(p) { return p[1]; });
  } };
}

async function settle_(h) {
  // Drives the clock until nothing scheduled by the confirmation is left before a poll timer.
  for (var i = 0; i < 40; i++) {
    await flush_();
    if (h.clock.pending().length === 0) return;
    var pending = h.clock.pending().sort(function(a, b) { return a.due - b.due; });
    // Do not run the reconnect poll (10s) — only the confirmation's own 4s waits.
    if (pending[0].ms !== 4000) return;
    h.clock.advance(pending[0].ms);
    h.clock.clearTimeout(pending[0].id);
    pending[0].fn();
  }
}

async function testTransportFailedButLandedShowsNoBannerAndKeepsValue_() {
  var h = makeCheckinHarness_(function() { return json_(grid_('2026-09-14', 'done')); });
  var s = submit_(h, '2026-09-14', 1);
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, true, 'no error banner at any point');
  assert.deepEqual(h.calls.revert, [], 'the optimistic value is kept');
  assert.equal(h.state.locallyWrittenIso['2026-09-14'], 'done');
  assert.deepEqual(s.painted(), ['done'], 'painted at the tap; confirmation repaints nothing');
  assert.deepEqual(h.loadPendingCheckins_(), {});
  assert.deepEqual(h.calls.snapshotPatch, [['tok-lj', '2026-09-14', 'done']], 'F3Go30-a747: a landed write is patched into the cold-launch snapshot');
  assert.equal(h.state.lastEditedDayIso, '2026-09-14');
  assert.equal(h.state.writeGenByIso_['2026-09-14'], 0);
  assert.equal(h.el('writeConfirmNotice').hidden, true, 'the confirming notice is hidden again');
  assert.equal(s.btn.textContent, 'Yes', 'no "Saving…" label');
  var recs = h.errorRecords();
  assert.equal(recs.length, 1, 'exactly one kind:error record');
  assert.equal(recs[0].action, 'checkin');
  assert.equal(recs[0].isTransport, true);
  assert.equal(recs[0].confirmOutcome, 'landed');
  assert.equal(recs[0].confirmAttempts, 1);
  assert.equal(typeof recs[0].confirmElapsedMs, 'number');
  ['errorText', 'elapsedMs', 'abortedAtTimeout', 'echoKeyHash', 'clientRequestId', 'redirected'].forEach(function(f) {
    assert.ok(Object.prototype.hasOwnProperty.call(recs[0], f), 'the record keeps its existing field ' + f);
  });
}

async function testButtonReleasedAndNoticeShownWhileConfirming_() {
  var release;
  var h = makeCheckinHarness_(function() {
    return new Promise(function(resolve) { release = function() { resolve({ ok: true, status: 200, json: function() { return Promise.resolve(grid_('2026-09-14', 'done')); } }); }; });
  });
  var s = submit_(h, '2026-09-14', 1);
  await flush_(); await flush_();
  assert.equal(s.btn.disabled, false, 'the button is never locked');
  assert.equal(Object.keys(h.loadPendingCheckins_()).length, 1, 'stored until confirmed');
  assert.equal(h.el('writeConfirmNotice').hidden, false, 'the calm notice shows while confirming');
  assert.equal(h.el('apiErrorBanner').hidden, true);
  release();
  await settle_(h);
  assert.equal(h.el('writeConfirmNotice').hidden, true);
}

async function testTransportFailedAndNotLandedShowsTheSameBannerAndReverts_() {
  var h = makeCheckinHarness_(function() { return json_(grid_('2026-09-14', 'pending')); });
  var s = submit_(h, '2026-09-14', 1);
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, false);
  assert.equal(h.el('apiErrorHeadline').textContent, 'Couldn’t reach the server.', 'the original transport banner copy');
  assert.match(h.el('apiErrorDetail').textContent, /Error: .*/);
  assert.deepEqual(h.calls.apply[h.calls.apply.length - 1], ['2026-09-14', null], 'the server answer is put back');
  assert.deepEqual(h.calls.snapshotPatch, [], 'F3Go30-a747 AC5: a reverted write never reaches the snapshot');
  assert.equal(h.state.locallyWrittenIso['2026-09-14'], undefined);
  assert.deepEqual(s.painted(), ['done', 'pending']);
  assert.equal(Object.keys(h.loadPendingCheckins_()).length, 1, 'kept for a later resend');
  assert.equal(h.el('writeConfirmNotice').hidden, true);
  var recs = h.errorRecords();
  assert.equal(recs.length, 1, 'showApiError_ captures it — no double capture');
  assert.equal(recs[0].confirmOutcome, 'missing');
  assert.equal(recs[0].confirmAttempts, 1);
  assert.equal(recs[0].isTransport, true);
}

async function testConfirmationExhaustedIsConservative_() {
  var h = makeCheckinHarness_(function() { return Promise.reject(new TypeError('Failed to fetch')); });
  submit_(h, '2026-09-14', 1);
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, false, 'unknown behaves like missing');
  assert.deepEqual(h.calls.apply[h.calls.apply.length - 1], ['2026-09-14', null], 'the last confirmed value is put back');
  var recs = h.errorRecords();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].confirmOutcome, 'unknown');
  assert.equal(recs[0].confirmAttempts, 3);
  assert.equal(h.fetchCallsFor('checkin').length, 1, 'the write is never replayed');
}

async function testSupersededWriteAbandonsItsConfirmationSilently_() {
  var release;
  var h = makeCheckinHarness_(function() {
    return new Promise(function(resolve) { release = function() { resolve({ ok: true, status: 200, json: function() { return Promise.resolve(grid_('2026-09-14', 'done')); } }); }; });
  });
  var s = submit_(h, '2026-09-14', 1);
  await flush_(); await flush_();
  h.state.unsavedByIso_['2026-09-14'].id = 'a-newer-tap';
  release();
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, true, 'no banner');
  assert.deepEqual(s.painted(), ['done'], 'nothing repainted');
  assert.equal(h.el('writeConfirmNotice').hidden, true, 'the notice is hidden');
  assert.equal(h.errorRecords().length, 0);
}

async function testSupersededBeforeConfirmationStartsNeverProbes_() {
  var h = makeCheckinHarness_(function() { return json_(grid_('2026-09-14', 'done')); });
  submit_(h, '2026-09-14', 1);
  h.state.unsavedByIso_['2026-09-14'].id = 'a-newer-tap'; // synchronous, before the POST rejection lands
  await settle_(h);
  assert.equal(h.fetchCallsFor('monthGrid').length, 0, 'no probe for a write that is already superseded');
  assert.equal(h.el('apiErrorBanner').hidden, true);
}

async function testServerAnsweredErrorIsUnchanged_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: false, error: 'Unknown PAX' }); } });
  var s = submit_(h, '2026-09-14', 1);
  await settle_(h);
  // Not fetchCalls.length: since F3Go30-2hr6 the write intent rides this request as piggybacked
  // telemetry, and this stub's reply carries no telemetryAck (an "old server"), which makes the
  // client follow up with a standalone clientTelemetry upload. Only the checkin POST and the
  // (absent) read-back probe are what this assertion is about.
  assert.equal(h.fetchCallsFor('checkin').length, 1, 'a server that answered is not confirmed by read-back');
  assert.equal(h.fetchCallsFor('monthGrid').length, 0, 'a server that answered is not confirmed by read-back');
  assert.equal(h.el('apiErrorBanner').hidden, false);
  assert.equal(h.el('apiErrorHeadline').textContent, 'Something went wrong.');
  assert.deepEqual(s.painted(), ['done', 'pending'], 'the last confirmed value is restored on screen');
  assert.deepEqual(h.loadPendingCheckins_(), {}, 'a rejection is final: nothing to resend');
  var recs = h.errorRecords();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].confirmOutcome, undefined);
}

function testNoticeAndBannerAreIndependent_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  h.el('apiErrorBanner').hidden = false;
  h.setWriteConfirmNotice_(true);
  h.setWriteConfirmNotice_(false);
  assert.equal(h.el('apiErrorBanner').hidden, false, 'hiding the notice must never clear an error another action raised');
  h.setWriteConfirmNotice_(true);
  h.hideApiError_();
  assert.equal(h.el('writeConfirmNotice').hidden, false, 'hideApiError_ must not touch the notice');
}

// ── F3Go30-4zjj: quick re-taps, the stored check-in, and the resend ─────────────────────────────

/** checkin POSTs are held until released with a chosen reply. */
function makeHeldHarness_() {
  var held = [];
  var h = makeHarness_({ fetchImpl: function(call) {
    if (call.body.action !== 'checkin') return json_({ ok: true });
    return new Promise(function(resolve) { held.push(function(body) { resolve({ ok: true, status: 200, json: function() { return Promise.resolve(body); } }); }); });
  } });
  h.reply = async function(body) { held.shift()(body); for (var i = 0; i < 6; i++) await flush_(); };
  return h;
}

async function testReplyForASupersededTapRepaintsNothing_() {
  var h = makeHeldHarness_();
  var s = submit_(h, '2026-09-14', 1);
  submit_(h, '2026-09-14', 0);
  assert.deepEqual(s.painted(), ['done', 'missed'], 'each tap paints at once');
  await h.reply({ ok: true }); // the Hit
  assert.deepEqual(s.painted(), ['done', 'missed']);
  assert.equal(Object.keys(h.loadPendingCheckins_()).length, 1, 'the Miss is still unconfirmed');
  await h.reply({ ok: false, error: 'boom' }); // the Miss
  assert.deepEqual(s.painted(), ['done', 'missed', 'done'], 'a failure restores what was last confirmed');
}

async function testTwoDaysAreStoredBeforeEitherIsSent_() {
  var stored = [];
  var storage = makeFakeLocalStorage_();
  var h = makeHarness_({ localStorage: storage, fetchImpl: function() { stored.push(Object.keys(h.loadPendingCheckins_()).length); return new Promise(function() {}); } });
  submit_(h, '2026-09-14', 1);
  submit_(h, '2026-09-13', 0);
  assert.equal(h.fetchCallsFor('checkin').length, 1, 'one write in flight at a time');
  assert.equal(Object.keys(h.loadPendingCheckins_()).length, 2, 'both already stored');
}

// F3Go30-4zjj AC9: a send that waits behind an earlier one and leaves after midnight must still
// address the day the PAX tapped. The fake server resolves 'today'/'yesterday' against ITS date at
// receipt, as handleCheckinSubmit_ does.
async function testQueuedSendAcrossMidnightKeepsTheTappedDate_() {
  var serverToday = '2026-09-14';
  var written = [], release = [];
  function resolveOnServer(day) {
    var back = { today: 0, yesterday: 1 }[day];
    if (back === undefined) return day;
    var d = new Date(serverToday + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() - back);
    return d.toISOString().slice(0, 10);
  }
  var h = makeHarness_({ fetchImpl: function(call) {
    if (call.body.action !== 'checkin') return json_({ ok: true });
    written.push([resolveOnServer(call.body.day), call.body.value]);
    return new Promise(function(r) { release.push(function() { r(json_({ ok: true })); }); });
  } });
  h.state.todayIso = '2026-09-14';
  h.state.yesterdayIso = '2026-09-13';
  h.submitCheckin_(makeBtn_(), 'yesterday', 0); // in flight
  h.submitCheckin_(makeBtn_(), 'today', 1);     // queued behind it

  serverToday = '2026-09-15';                   // midnight passes; the screen then re-renders
  h.state.todayIso = '2026-09-15';
  h.state.yesterdayIso = '2026-09-14';
  h.submitCheckin_(makeBtn_(), 'today', 0);     // a tap on the NEW day must not replace the queued one

  for (var i = 0; i < 6; i++) { if (release.length) release.shift()(); await flush_(); await flush_(); }
  assert.deepEqual(written, [['2026-09-13', 0], ['2026-09-14', 1], ['2026-09-15', 0]]);
}

/** A page relaunched with one stored Hit for 2026-09-14 (screen then showed blank). */
async function relaunch_(serverStatus, opts) {
  opts = opts || {};
  var storage = makeFakeLocalStorage_();
  var first = makeHarness_({ localStorage: storage, fetchImpl: function() { return new Promise(function() {}); } });
  submit_(first, '2026-09-14', 1);
  var h = makeHarness_({ localStorage: storage, fetchImpl: function(call) {
    if (call.body.action === 'monthGrid') return json_(opts.monthGrid || grid_('2026-09-14', serverStatus));
    return json_({ ok: true });
  } });
  if (opts.f3Name) h.state.f3Name = opts.f3Name;
  if (opts.ageMs) h.clock.advance(opts.ageMs);
  h.resendPendingCheckins_();
  for (var i = 0; i < 12; i++) await flush_();
  return h;
}

async function testMissingCheckinIsResentByDateAndAnnounced_() {
  var h = await relaunch_('pending');
  var sent = h.fetchCallsFor('checkin');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.day, '2026-09-14', 'the actual date, never "today"');
  assert.equal(sent[0].body.value, 1);
  assert.match(h.el('resendNotice').textContent, /had not saved\. It is saved now\./);
  assert.equal(h.el('resendNotice').hidden, false);
  assert.deepEqual(h.loadPendingCheckins_(), {});
}

async function testNightlyFailedMarkOnABlankIsStillResent_() {
  var h = await relaunch_('absent');
  assert.equal(h.fetchCallsFor('checkin').length, 1);
}

async function testSavedAfterAllIsClearedSilently_() {
  var h = await relaunch_('done');
  assert.equal(h.fetchCallsFor('checkin').length, 0);
  assert.equal(h.el('resendNotice').textContent, '');
  assert.deepEqual(h.loadPendingCheckins_(), {});
}

async function testNewerChangeElsewhereIsNotOverwritten_() {
  var h = await relaunch_('missed');
  assert.equal(h.fetchCallsFor('checkin').length, 0);
  assert.match(h.el('resendNotice').textContent, /changed since/);
  assert.deepEqual(h.calls.paints, [['2026-09-14', 'missed']]);
  assert.deepEqual(h.loadPendingCheckins_(), {});
}

async function testAnotherPaxNeverReplaysIt_() {
  var h = await relaunch_('pending', { f3Name: 'Robin Hood' });
  assert.equal(h.fetchCalls.length, 0);
  assert.equal(Object.keys(h.loadPendingCheckins_()).length, 1);
}

// A probe that cannot say (not registered, or the day not in the reply) is no answer: the stored
// check-in stays until a later probe answers or it ages out.
async function testInconclusiveProbeKeepsTheEntry_() {
  var replies = [{ ok: true, registered: false }, grid_('2026-09-13', 'pending')];
  for (var i = 0; i < replies.length; i++) {
    var h = await relaunch_(null, { monthGrid: replies[i] });
    assert.equal(h.fetchCallsFor('checkin').length, 0);
    assert.equal(Object.keys(h.loadPendingCheckins_()).length, 1, 'still stored');
    assert.equal(h.el('resendNotice').textContent, '');
  }
}

async function testServerErrorKeepsTheEntryAndARejectionDoesNot_() {
  var cases = [['server_error', 1], ['day_column_not_found', 0]];
  for (var i = 0; i < cases.length; i++) {
    var h = makeHarness_({ fetchImpl: function() { return json_({ ok: false, error: cases[i][0] }); } });
    var s = submit_(h, '2026-09-14', 1);
    for (var t = 0; t < 8; t++) await flush_();
    assert.deepEqual(s.painted(), ['done', 'pending'], cases[i][0] + ': the old value is put back');
    assert.equal(h.el('apiErrorBanner').hidden, false, cases[i][0] + ': banner');
    assert.equal(Object.keys(h.loadPendingCheckins_()).length, cases[i][1], cases[i][0]);
  }
}

async function testTooOldIsDroppedAndAnnounced_() {
  var h = await relaunch_('pending', { ageMs: 73 * 3600000 });
  assert.equal(h.fetchCallsFor('checkin').length, 0);
  assert.match(h.el('resendNotice').textContent, /too old to resend/);
  assert.deepEqual(h.loadPendingCheckins_(), {});
}

function testSuccessfulWriteIsUnchanged_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: true }); } });
  var s = submit_(h, '2026-09-14', 0);
  return flush_().then(flush_).then(function() {
    assert.deepEqual(s.painted(), ['missed']);
    assert.equal(h.fetchCallsFor('checkin').length, 1); // the 2hr6 intent piggybacks; an ack-less stub adds a telemetry upload
    assert.equal(h.el('apiErrorBanner').hidden, true);
    assert.equal(h.errorRecords().length, 0);
  });
}

// F3Go30-2hr6: the write INTENT is persisted before the request is sent, and carries the same
// clientRequestId the request does — so a tap with no matching server row is a dropped write.
function testCheckinWriteIntentIsRecordedBeforeSendAndJoinsTheRequest_() {
  var tapsAtFetch = null;
  var h;
  h = makeHarness_({ fetchImpl: function() { tapsAtFetch = h.tapRecords(); return json_({ ok: true }); } });
  submit_(h, '2026-09-14', 1);
  return flush_().then(flush_).then(function() {
    assert.equal(h.fetchCallsFor('checkin').length, 1);
    assert.ok(tapsAtFetch && tapsAtFetch.length === 1, 'the intent must already be queued when the request goes out');
    var tap = tapsAtFetch[0];
    assert.equal(tap.action, 'checkinWrite');
    assert.equal(tap.day, '2026-09-14');
    assert.equal(tap.value, 1);
    assert.ok(tap.clientRequestId, 'intent carries a clientRequestId');
    assert.equal(h.fetchCallsFor('checkin')[0].body.clientRequestId, tap.clientRequestId, 'same id on the wire as on the intent');
  });
}

function testCheckinWriteIntentSurvivesAFailedSend_() {
  var h = makeHarness_({ fetchImpl: function() { return Promise.reject(transportError_()); } });
  submit_(h, '2026-09-14', 0);
  return settle_(h).then(function() {
    var taps = h.tapRecords();
    assert.equal(taps.length, 1, 'the intent is recorded exactly once, whatever happens to the request');
    assert.equal(taps[0].value, 0);
  });
}

// ── F3Go30-5c2a.8: bonusAdd / bonusEdit via a bonusList probe ───────────────────────────────────

var BONUS_ADD_ = { f3Name: 'Little John', email: 'lj@example.test', type: 'EHing FNG', whenIso: '2026-09-09', message: 'Brought Bob', link: 'https://x.test/1' };
function bonusList_(entries) { return { ok: true, entries: entries }; }
function bonusEntry_(over) { return Object.assign({ rowIndex: 7, type: 'EHing FNG', whenIso: '2026-09-09', message: 'Brought Bob', link: 'https://x.test/1' }, over || {}); }

function makeBonusHarness_(listImpl, action) {
  var h = makeHarness_({ fetchImpl: function(call) {
    if (call.body.action === 'bonusAdd' || call.body.action === 'bonusEdit') return Promise.reject(new TypeError('Failed to fetch'));
    return listImpl(call);
  } });
  h.el('bonusType').value = BONUS_ADD_.type;
  h.el('bonusWhen').value = BONUS_ADD_.whenIso;
  h.el('bonusMessage').value = '  ' + BONUS_ADD_.message + ' ';
  h.el('bonusLink').value = BONUS_ADD_.link;
  if (action === 'bonusEdit') {
    h.state.bonusEditingRowIndex = 7;
    h.state.bonusEditingOriginalWhenIso = '2026-09-01';
    h.state.bonusEditingOriginalSnapshot = { type: 'Other', whenIso: '2026-09-09', message: 'old', link: '' };
  }
  return h;
}

async function testBonusAddLandedShowsNoBannerAndRunsSuccessBody_() {
  var h = makeBonusHarness_(function() { return json_(bonusList_([bonusEntry_({ rowIndex: 12 })])); }, 'bonusAdd');
  var btn = makeBtn_();
  h.submitBonusSave_(btn);
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, true);
  assert.equal(h.fetchCallsFor('bonusList')[0].body.dateISO, '2026-09-09');
  assert.equal(h.fetchCallsFor('bonusAdd').length, 1, 'never replayed');
  assert.deepEqual(h.calls.bonusInvalidate, ['2026-09-09']);
  assert.equal(h.calls.bonusClosed, 1);
  assert.equal(h.calls.bonusList, 1);
  assert.deepEqual(h.calls.bonusReport, [[12, '2026-09-09']], 'rowIndex comes from the matched probe entry');
  assert.equal(h.el('writeConfirmNotice').hidden, true);
  assert.equal(btn.dataset.saving, undefined);
  var recs = h.errorRecords();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].action, 'bonusAdd');
  assert.equal(recs[0].confirmOutcome, 'landed');
}

async function testBonusEditLandedSameMonthRequiresSameRow_() {
  var h = makeBonusHarness_(function() { return json_(bonusList_([bonusEntry_({ rowIndex: 7 })])); }, 'bonusEdit');
  h.state.bonusEditingOriginalWhenIso = '2026-09-01';
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, true);
  assert.deepEqual(h.calls.bonusInvalidate, ['2026-09-09', '2026-09-01']);
  assert.equal(h.calls.bonusClosed, 1);
  assert.deepEqual(h.calls.bonusReport, [[7, '2026-09-09']]);
  assert.equal(h.errorRecords()[0].action, 'bonusEdit');
}

async function testBonusEditSameMonthIdenticalRowElsewhereIsNotLanded_() {
  var h = makeBonusHarness_(function() { return json_(bonusList_([bonusEntry_({ rowIndex: 99 })])); }, 'bonusEdit');
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, false, 'same-month edit rewrites in place: a different row is not our edit');
  assert.equal(h.errorRecords()[0].confirmOutcome, 'missing');
}

async function testBonusEditCrossMonthMatchesOnContentOnly_() {
  var h = makeBonusHarness_(function() { return json_(bonusList_([bonusEntry_({ rowIndex: 99 })])); }, 'bonusEdit');
  h.state.bonusEditingOriginalWhenIso = '2026-08-01';
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, true);
  assert.deepEqual(h.calls.bonusReport, [[99, '2026-09-09']]);
}

async function testBonusMissingShowsTodaysBanner_() {
  var h = makeBonusHarness_(function() { return json_(bonusList_([])); }, 'bonusAdd');
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, false);
  assert.equal(h.el('apiErrorHeadline').textContent, 'Couldn’t reach the server.');
  assert.equal(h.calls.bonusClosed, 0);
  assert.equal(h.errorRecords().length, 1);
  assert.equal(h.errorRecords()[0].confirmOutcome, 'missing');
}

async function testBonusUnknownWhenEveryProbeLost_() {
  var h = makeBonusHarness_(function() { return Promise.reject(new TypeError('Failed to fetch')); }, 'bonusAdd');
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('apiErrorBanner').hidden, false);
  assert.equal(h.errorRecords()[0].confirmOutcome, 'unknown');
  assert.equal(h.errorRecords()[0].confirmAttempts, 3);
  assert.equal(h.calls.bonusClosed, 0);
}

function testBonusPredicateRejectsSameDaySameTypeDifferentMessage_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({}); } });
  var d = h.bonusProbe_('bonusAdd', BONUS_ADD_, null);
  assert.equal(d.landed(bonusList_([bonusEntry_({ message: 'Something else' })])), false);
  assert.equal(d.landed(bonusList_([bonusEntry_({ link: 'https://x.test/2' })])), false);
  assert.equal(d.landed(bonusList_([bonusEntry_({ type: 'Other' })])), false);
  assert.equal(d.landed(bonusList_([bonusEntry_({ message: ' Brought Bob ' })])), true, 'trimmed comparison');
  assert.equal(d.landed({ ok: true }), false);
}

async function testBonusSupersededDoesNotCloseNewerForm_() {
  var release;
  var h = makeBonusHarness_(function() {
    return new Promise(function(resolve) { release = function() { resolve({ ok: true, status: 200, json: function() { return Promise.resolve(bonusList_([bonusEntry_()])); } }); }; });
  }, 'bonusAdd');
  h.submitBonusSave_(makeBtn_());
  await flush_(); await flush_();
  h.bumpBonusFormGen_(); // PAX reopened / cancelled the form while confirming
  release();
  await settle_(h);
  assert.equal(h.calls.bonusClosed, 0, 'the newer form is left alone');
  assert.deepEqual(h.calls.bonusInvalidate, ['2026-09-09'], 'caches still invalidated');
  assert.equal(h.calls.bonusList, 1, 'list still reloaded');
  assert.equal(h.el('apiErrorBanner').hidden, true);
}

async function testBonusButtonStaysLoadingUntilConfirmed_() {
  var release;
  var h = makeBonusHarness_(function() {
    return new Promise(function(resolve) { release = function() { resolve({ ok: true, status: 200, json: function() { return Promise.resolve(bonusList_([bonusEntry_()])); } }); }; });
  }, 'bonusAdd');
  var btn = makeBtn_();
  h.submitBonusSave_(btn);
  await flush_(); await flush_();
  assert.equal(btn.dataset.saving, '1', 'Save stays loading while confirming');
  assert.equal(h.el('writeConfirmNotice').hidden, false);
  release();
  await settle_(h);
  assert.equal(btn.dataset.saving, undefined);
}

async function testBonusServerAnsweredErrorStaysInlineAndNeverConfirms_() {
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: false, error: 'locked' }); } });
  h.el('bonusType').value = 'EHing FNG'; h.el('bonusWhen').value = '2026-09-09'; h.el('bonusMessage').value = 'm'; h.el('bonusLink').value = '';
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('bonusFormError').hidden, false);
  assert.equal(h.el('apiErrorBanner').hidden, true, 'not in the banner');
  assert.equal(h.fetchCallsFor('bonusList').length, 0, 'never enters confirmation');
  assert.equal(h.errorRecords().length, 0);
}

async function testBonusRejectedPaxNameShowsWhichRuleFailed_() {
  // F3Go30-5dt9: `reason` wins over the generic key older clients show.
  var h = makeHarness_({ fetchImpl: function() { return json_({ ok: false, error: 'invalid_link', reason: 'pax_not_new' }); } });
  h.el('bonusType').value = 'Inspire'; h.el('bonusWhen').value = '2026-12-28'; h.el('bonusMessage').value = 'm'; h.el('bonusLink').value = 'Sparky';
  h.submitBonusSave_(makeBtn_());
  await settle_(h);
  assert.equal(h.el('bonusFormError').textContent, 'not new');
  assert.equal(h.el('apiErrorBanner').hidden, true);
}

(async function main() {
  var tests = [
    testLanded_, testMissing_, testLostProbesThenLanded_, testAttemptCapIsUnknownNeverMissing_, testDeadlineIsUnknown_,
    testInFlightProbeAnswerHonouredAfterDeadline_, testServerErrorProbeIsUnknownImmediately_, testNeverThrows_,
    testCheckinProbeReadsMonthGridLiveAndMatchesDateAndStatus_,
    testTransportFailedButLandedShowsNoBannerAndKeepsValue_, testButtonReleasedAndNoticeShownWhileConfirming_,
    testTransportFailedAndNotLandedShowsTheSameBannerAndReverts_, testConfirmationExhaustedIsConservative_,
    testSupersededWriteAbandonsItsConfirmationSilently_, testSupersededBeforeConfirmationStartsNeverProbes_,
    testServerAnsweredErrorIsUnchanged_, testNoticeAndBannerAreIndependent_, testSuccessfulWriteIsUnchanged_,
    testCheckinWriteIntentIsRecordedBeforeSendAndJoinsTheRequest_, testCheckinWriteIntentSurvivesAFailedSend_,
    testThrowingCelebrationLeavesCheckinSaved_,
    testBonusAddLandedShowsNoBannerAndRunsSuccessBody_, testBonusEditLandedSameMonthRequiresSameRow_,
    testBonusEditSameMonthIdenticalRowElsewhereIsNotLanded_, testBonusEditCrossMonthMatchesOnContentOnly_,
    testBonusMissingShowsTodaysBanner_, testBonusUnknownWhenEveryProbeLost_,
    testBonusPredicateRejectsSameDaySameTypeDifferentMessage_, testBonusSupersededDoesNotCloseNewerForm_,
    testBonusButtonStaysLoadingUntilConfirmed_, testBonusServerAnsweredErrorStaysInlineAndNeverConfirms_,
    testBonusRejectedPaxNameShowsWhichRuleFailed_,
    testReplyForASupersededTapRepaintsNothing_, testTwoDaysAreStoredBeforeEitherIsSent_,
    testQueuedSendAcrossMidnightKeepsTheTappedDate_,
    testMissingCheckinIsResentByDateAndAnnounced_, testNightlyFailedMarkOnABlankIsStillResent_,
    testSavedAfterAllIsClearedSilently_, testNewerChangeElsewhereIsNotOverwritten_,
    testAnotherPaxNeverReplaysIt_, testTooOldIsDroppedAndAnnounced_,
    testInconclusiveProbeKeepsTheEntry_, testServerErrorKeepsTheEntryAndARejectionDoesNot_,
  ];
  for (var i = 0; i < tests.length; i++) {
    try { await tests[i](); } catch (e) { console.error('FAIL ' + tests[i].name); throw e; }
  }
  console.log('test_client_write_confirm.js: all assertions passed');
})().catch(function(e) { console.error(e); process.exit(1); });
