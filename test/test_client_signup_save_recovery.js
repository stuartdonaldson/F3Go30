const assert = require('node:assert/strict');
const {
  readStaticPage_, extractTransportBlock_, extractFunction_, makeFakeLocalStorage_, makeFakeClock_,
} = require('./helpers/staticPageExtract');

// PROD hotfix 2.6.12 (F3Go30-5c2a.11): a signup save whose response is lost is not a failed save.
// saveSignupWithRecovery_ reads back (signupSaveProbe_ via confirmWrite_), retries ONCE with the
// SAME clientRequestId when the read-back does not prove it landed (the server's replay cache makes
// a replay of a landed save return the original result, no second email), and only claims
// "nothing was lost" when the read-back proved it. Runs the REAL page functions against injected
// fetch/clock, like test_client_write_confirm.js.

var FNS_ = ['hideApiError_', 'showApiError_', 'signupSaveProbe_', 'saveSignupWithRecovery_', 'setWriteConfirmNotice_'];

function makeHarness_(fetchImpl) {
  var src = readStaticPage_();
  var body = extractFunction_(src, 'hashString_') + '\n' + extractTransportBlock_(src) + '\n' +
    FNS_.map(function(n) { return extractFunction_(src, n); }).join('\n');
  var clock = makeFakeClock_();
  var fetchCalls = [];
  var els = {};
  function el(id) {
    if (!els[id]) {
      els[id] = { id: id, textContent: '', href: '', hidden: true, dataset: {}, disabled: false,
        classList: { add: function(c) { if (c === 'hidden') els[id].hidden = true; },
          remove: function(c) { if (c === 'hidden') els[id].hidden = false; },
          toggle: function(c, on) { if (c === 'hidden') els[id].hidden = !!on; } } };
    }
    return els[id];
  }
  var state = { f3Name: 'Foley', email: 'f@example.test', resolvedContext: null };
  var ls = makeFakeLocalStorage_();
  var factory = new Function(
    'WEBAPP_URL', 'CMD_', 'NS_', 'CONTEXT_DATE_', 'STATIC_BUILD_VERSION_',
    'fetch', 'setTimeout', 'clearTimeout', 'Date', 'AbortController', '$', 'window', 'localStorage', 'navigator',
    'state', 'SITE_Q_NAME', 'SITE_Q_EMAIL', 'loadDashboard_', 'loadCalMonth_', 'loadBonusList_', 'isoDate_',
    body + '\nreturn { saveSignupWithRecovery_: saveSignupWithRecovery_, signupSaveProbe_: signupSaveProbe_, showApiError_: showApiError_ };'
  );
  var fns = factory('https://example.test/exec', 'signup', 'testns', '', '2.6.12',
    function(url, o) { var call = { url: url, body: JSON.parse(o.body) }; fetchCalls.push(call); return fetchImpl(call, fetchCalls.length); },
    clock.setTimeout, clock.clearTimeout, clock.Date, AbortController, el,
    { addEventListener: function() {} }, ls, { onLine: true }, state, 'Q', 'q@example.test',
    function() {}, function() {}, function() {}, String);
  return Object.assign(fns, {
    clock: clock, fetchCalls: fetchCalls, el: el,
    calls: function(action) { return fetchCalls.filter(function(c) { return c.body.action === action; }); },
    errorRecords: function() { return JSON.parse(ls.getItem('go30ClientTelemetryQueue:v1') || '[]').filter(function(r) { return r.kind === 'error'; }); },
  });
}

function ok_(b) { return Promise.resolve({ ok: true, status: 200, json: function() { return Promise.resolve(b); } }); }
function lost_() { return Promise.reject(new Error('Failed to fetch')); }
var PAYLOAD_ = { f3Name: 'Foley', email: 'f@example.test', targetMonth: 'current', team: 'Alpha', who: 'w', what: 't', how: 'h', phone: '555', nag: true };
function landedIdentify_() {
  return { ok: true, matched: true, data: { f3Name: 'Foley', email: 'f@example.test', team: 'Alpha', who: 'w', what: 't', how: 'h', phone: '555', nag: true } };
}
var SAVED_ = { ok: true, savedMonth: 'December 2026', trackerUrl: 'https://t', checkinUrl: 'https://c' };
function payload_() { return Object.assign({}, PAYLOAD_); }

async function test(name, fn) { await fn(); console.log('  ok - ' + name); }

(async function main() {
  await test('a lost save whose read-back says landed replays with the SAME id and returns the original result', async function() {
    var saves = 0;
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') { saves++; return saves === 1 ? lost_() : ok_(SAVED_); }
      return ok_(landedIdentify_());
    });
    var res = await h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'December 2026'));
    assert.deepEqual(res, SAVED_);
    var s = h.calls('save');
    assert.equal(s.length, 2);
    assert.ok(s[0].body.clientRequestId);
    assert.equal(s[1].body.clientRequestId, s[0].body.clientRequestId, 'the retry carries the original id');
    assert.equal(h.calls('identify').length, 1);
    assert.equal(h.errorRecords().length, 1, 'the recovered failure is still recorded');
    assert.equal(h.errorRecords()[0].confirmOutcome, 'landed');
  });

  await test('read-back missing: retried exactly once, same id, success', async function() {
    var saves = 0;
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') { saves++; return saves === 1 ? lost_() : ok_(SAVED_); }
      return ok_({ ok: true, matched: false });
    });
    var res = await h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'December 2026'));
    assert.deepEqual(res, SAVED_);
    assert.equal(h.calls('save').length, 2);
    assert.equal(h.calls('save')[1].body.clientRequestId, h.calls('save')[0].body.clientRequestId);
  });

  await test('a stale PaxDB row (different goals) is not "landed"', async function() {
    var h = makeHarness_(function() { return ok_(Object.assign(landedIdentify_(), { data: Object.assign(landedIdentify_().data, { who: 'older' }) })); });
    var d = h.signupSaveProbe_(payload_());
    assert.equal(d.landed(await d.probe()), false);
  });

  await test('missing, retry also lost, still missing: rejects, original copy, never a third save', async function() {
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') return lost_();
      return ok_({ ok: true, matched: false });
    });
    await assert.rejects(h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'x')), function(err) {
      assert.equal(err.isTransport, true);
      assert.equal(err.confirmExtra.confirmOutcome, 'missing');
      return true;
    });
    assert.equal(h.calls('save').length, 2);
  });

  await test('landed proven but the replay is lost too: degraded success, no error', async function() {
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') return lost_();
      return ok_(landedIdentify_());
    });
    var res = await h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'December 2026'));
    assert.equal(res.ok, true);
    assert.equal(res.savedMonth, 'December 2026');
    assert.equal(res.trackerUrl, '');
    assert.equal(res.checkinUrl, '');
    assert.equal(h.calls('save').length, 2);
  });

  await test('read-back itself lost every time: unknown, no blind retry', async function() {
    var h = makeHarness_(function() { return lost_(); });
    await assert.rejects(h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'x')), function(err) {
      assert.equal(err.isTransport, true);
      assert.equal(err.confirmExtra.confirmOutcome, 'unknown');
      return true;
    });
    assert.equal(h.calls('save').length, 1, 'unknown must not replay');
  });

  await test('a server-answered error is rethrown untouched with no read-back', async function() {
    var h = makeHarness_(function() { return ok_({ ok: false, error: 'invalid_target_month' }); });
    await assert.rejects(h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'x')), /invalid_target_month/);
    assert.equal(h.calls('identify').length, 0);
    assert.equal(h.calls('save').length, 1);
  });

  await test('save_in_progress forever, read-back missing: bounded re-asks, then unconfirmed (not a server error)', async function() {
    var saves = 0;
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') { saves++; return saves === 1 ? lost_() : ok_({ ok: false, error: 'save_in_progress' }); }
      return ok_({ ok: true, matched: false });
    });
    await assert.rejects(h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'x')), function(err) {
      assert.equal(err.confirmExtra.confirmOutcome, 'unknown');
      return true;
    });
    var s = h.calls('save');
    assert.ok(s.length > 2 && s.length <= 15, 'bounded re-asks, got ' + s.length);
    s.forEach(function(c) { assert.equal(c.body.clientRequestId, s[0].body.clientRequestId); });
  });

  await test('save_in_progress then the original finishes: the re-ask gets the cached result (the 20-65s save tail)', async function() {
    var saves = 0;
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') {
        saves++;
        if (saves === 1) return lost_();
        if (saves <= 3) return ok_({ ok: false, error: 'save_in_progress' });
        return ok_(SAVED_);
      }
      return ok_(landedIdentify_());
    });
    var res = await h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'December 2026'));
    assert.deepEqual(res, SAVED_);
    assert.equal(h.calls('save').length, 4);
    assert.equal(h.calls('save')[3].body.clientRequestId, h.calls('save')[0].body.clientRequestId);
  });

  await test('save_in_progress forever but the read-back proved landed: degraded success', async function() {
    var saves = 0;
    var h = makeHarness_(function(call) {
      if (call.body.action === 'save') { saves++; return saves === 1 ? lost_() : ok_({ ok: false, error: 'save_in_progress' }); }
      return ok_(landedIdentify_());
    });
    var res = await h.clock.drain(h.saveSignupWithRecovery_(payload_(), 'December 2026'));
    assert.equal(res.ok, true);
    assert.equal(res.savedMonth, 'December 2026');
  });

  await test('banner copy: "nothing was lost" only when not unconfirmed', async function() {
    var h = makeHarness_(function() { return ok_({}); });
    var transport = Object.assign(new Error('Couldn’t reach the server.'), { isTransport: true });
    h.showApiError_('save', transport, { confirmOutcome: 'unknown' });
    assert.doesNotMatch(h.el('apiErrorNetworkGuidance').textContent, /nothing was lost/);
    assert.match(h.el('apiErrorNetworkGuidance').textContent, /couldn.t confirm/i);
    h.showApiError_('save', transport, { confirmOutcome: 'missing' });
    assert.match(h.el('apiErrorNetworkGuidance').textContent, /nothing was lost/);
    h.showApiError_('monthGrid', transport);
    assert.match(h.el('apiErrorNetworkGuidance').textContent, /nothing was lost/);
  });

  console.log('test_client_signup_save_recovery.js: all assertions passed');
})().catch(function(e) { console.error(e); process.exit(1); });
