const assert = require('node:assert/strict');
const {
  readStaticPage_, extractTransportBlock_, extractFunction_, makeFakeLocalStorage_, makeFakeClock_,
} = require('./helpers/staticPageExtract');

// PROD hotfix 2.6.12 (F3Go30-5c2a.12, extends F3Go30-5c2a.8): a bonusAdd whose response is lost is
// confirmed by a bonusList read-back (bonusAddProbe_ via confirmWrite_) and NEVER blindly re-sent
// (a second bonusAdd would append a duplicate row). Landed -> success; missing/unknown -> the
// error, with confirmExtra for showApiError_. Real page functions, injected fetch/clock.

var FNS_ = ['hideApiError_', 'showApiError_', 'bonusAddProbe_', 'saveBonusWithRecovery_', 'setWriteConfirmNotice_', 'monthKeyOf_', 'parseIsoDate_'];

function makeHarness_(fetchImpl, initialEntries) {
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
  var state = { f3Name: 'Foley', email: 'f@example.test', resolvedContext: null, bonusEntries: initialEntries || [], bonusListContextIso: '2026-12-01' };
  var ls = makeFakeLocalStorage_();
  var factory = new Function(
    'WEBAPP_URL', 'CMD_', 'NS_', 'CONTEXT_DATE_', 'STATIC_BUILD_VERSION_',
    'fetch', 'setTimeout', 'clearTimeout', 'Date', 'AbortController', '$', 'window', 'localStorage', 'navigator',
    'state', 'SITE_Q_NAME', 'SITE_Q_EMAIL', 'loadDashboard_', 'loadCalMonth_', 'loadBonusList_', 'isoDate_',
    body + '\nreturn { saveBonusWithRecovery_: saveBonusWithRecovery_, showApiError_: showApiError_ };'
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
var PAYLOAD_ = { f3Name: 'Foley', email: 'f@example.test', type: 'Fellowship', whenIso: '2026-12-10', message: 'coffee', link: '' };
function entry_() { return { rowIndex: 7, type: 'Fellowship', whenIso: '2026-12-10', message: 'coffee', link: '' }; }
function payload_() { return Object.assign({}, PAYLOAD_); }
async function test(name, fn) { await fn(); console.log('  ok - ' + name); }

(async function main() {
  await test('lost bonusAdd, read-back shows the new entry: success, no re-send, loss still recorded', async function() {
    var h = makeHarness_(function(call) {
      if (call.body.action === 'bonusAdd') return lost_();
      return ok_({ ok: true, entries: [entry_()] });
    });
    var res = await h.clock.drain(h.saveBonusWithRecovery_('bonusAdd', payload_()));
    assert.equal(res.ok, true);
    assert.equal(h.calls('bonusAdd').length, 1, 'never re-sent');
    assert.equal(h.calls('bonusList')[0].body.dateISO, '2026-12-10');
    assert.equal(h.errorRecords()[0].confirmOutcome, 'landed');
  });

  await test('an identical entry that pre-existed is not mistaken for the new one', async function() {
    var h = makeHarness_(function(call) {
      if (call.body.action === 'bonusAdd') return lost_();
      return ok_({ ok: true, entries: [entry_()] });
    }, [entry_()]);
    await assert.rejects(h.clock.drain(h.saveBonusWithRecovery_('bonusAdd', payload_())), function(err) {
      assert.equal(err.confirmExtra.confirmOutcome, 'missing');
      return true;
    });
  });

  await test('lost bonusAdd, entry absent: rejects with the transport error (missing)', async function() {
    var h = makeHarness_(function(call) {
      if (call.body.action === 'bonusAdd') return lost_();
      return ok_({ ok: true, entries: [] });
    });
    await assert.rejects(h.clock.drain(h.saveBonusWithRecovery_('bonusAdd', payload_())), function(err) {
      assert.equal(err.isTransport, true);
      assert.equal(err.confirmExtra.confirmOutcome, 'missing');
      return true;
    });
    assert.equal(h.calls('bonusAdd').length, 1);
  });

  await test('read-back lost every time: unknown', async function() {
    var h = makeHarness_(function() { return lost_(); });
    await assert.rejects(h.clock.drain(h.saveBonusWithRecovery_('bonusAdd', payload_())), function(err) {
      assert.equal(err.confirmExtra.confirmOutcome, 'unknown');
      return true;
    });
  });

  await test('a server-answered bonusAdd error is rethrown untouched, no read-back', async function() {
    var h = makeHarness_(function() { return ok_({ ok: false, error: 'locked' }); });
    await assert.rejects(h.clock.drain(h.saveBonusWithRecovery_('bonusAdd', payload_())), /locked/);
    assert.equal(h.calls('bonusList').length, 0);
  });

  await test('bonusEdit is unchanged: a transport failure is rethrown with no read-back', async function() {
    var h = makeHarness_(function() { return lost_(); });
    await assert.rejects(h.clock.drain(h.saveBonusWithRecovery_('bonusEdit', payload_())), function(err) {
      assert.equal(err.isTransport, true);
      return true;
    });
    assert.equal(h.calls('bonusList').length, 0);
  });

  console.log('test_client_bonus_add_recovery.js: all assertions passed');
})().catch(function(e) { console.error(e); process.exit(1); });
