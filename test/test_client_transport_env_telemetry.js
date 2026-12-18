const assert = require('node:assert/strict');
const { readStaticPage_, extractTransportBlock_, extractFunction_, makeFakeLocalStorage_, makeFakeClock_ } = require('./helpers/staticPageExtract');

// PROD hotfix 2.6.12 (F3Go30-5c2a.13): additive telemetry only. A below-HTTP fetch failure keeps the
// ORIGINAL fetch error name+message (truncated) and the page environment at send and at failure —
// visibilityState, ms the page was hidden during the attempt, connection type, display mode — in
// err.ctx, and the lostResponse record carries them. No behaviour change, no PII.

function fire_(h) { h.docListeners.visibilitychange.forEach(function(f) { f(); }); }

function makeHarness_(opts) {
  var src = readStaticPage_();
  var body = extractFunction_(src, 'hashString_') + '\n' + extractTransportBlock_(src);
  var clock = makeFakeClock_();
  var ls = makeFakeLocalStorage_();
  var docListeners = {};
  if (opts.noDocument) delete globalThis.document; else globalThis.document = { visibilityState: opts.visibility || 'visible', addEventListener: function(t, f) { (docListeners[t] = docListeners[t] || []).push(f); } };
  var factory = new Function(
    'WEBAPP_URL', 'CMD_', 'NS_', 'CONTEXT_DATE_', 'STATIC_BUILD_VERSION_',
    'fetch', 'setTimeout', 'clearTimeout', 'Date', 'AbortController', '$', 'window', 'localStorage', 'navigator',
    body + '\nreturn { fetchAttempt_: fetchAttempt_, callApi: callApi };'
  );
  var el = function() { return { classList: { add: function() {}, remove: function() {}, toggle: function() {} }, dataset: {}, textContent: '' }; };
  var fns = factory('https://example.test/exec', 'checkin', 'ns', '', '2.6.12', opts.fetch, clock.setTimeout, clock.clearTimeout,
    clock.Date, AbortController, el,
    { addEventListener: function() {}, matchMedia: function(q) { return { matches: !!opts.standalone && /standalone/.test(q) }; }, navigator: {} },
    ls, opts.navigator || { onLine: true });
  return Object.assign(fns, { clock: clock, docListeners: docListeners,
    records: function() { return JSON.parse(ls.getItem('go30ClientTelemetryQueue:v1') || '[]'); } });
}

(async function main() {
  // 1. fetchAttempt_ keeps the fetch error and the environment on ctx.
  var h = makeHarness_({
    standalone: true,
    navigator: { onLine: true, connection: { effectiveType: '4g', type: 'cellular' } },
    fetch: function() { h.clock.advance(5000); return Promise.reject(Object.assign(new TypeError('Load failed'), {})); },
  });
  var err = await h.fetchAttempt_('https://example.test/exec', '{}', 25000).then(function() { assert.fail('should reject'); }, function(e) { return e; });
  assert.equal(err.isTransport, true);
  assert.equal(err.message, 'Couldn’t reach the server. Check your internet connection and try again.', 'PAX-facing message unchanged');
  assert.equal(err.ctx.fetchErrName, 'TypeError');
  assert.equal(err.ctx.fetchErrMsg, 'Load failed');
  assert.equal(err.ctx.visAtSend, 'visible');
  assert.equal(err.ctx.visAtFail, 'visible');
  assert.equal(err.ctx.hiddenMs, 0);
  assert.equal(err.ctx.conn, '4g/cellular');
  assert.equal(err.ctx.display, 'standalone');
  assert.equal(err.ctx.connAtSend, '4g/cellular');
  assert.equal(err.ctx.spannedHidden, false);
  console.log('  ok - fetch error + environment kept on ctx');

  // 2. hidden time during the attempt is measured; long messages truncated; browser display mode.
  var hidden = makeHarness_({
    fetch: function() {
      globalThis.document.visibilityState = 'hidden'; fire_(hidden);
      hidden.clock.advance(7000);
      globalThis.document.visibilityState = 'visible'; fire_(hidden);
      return Promise.reject(new Error('x'.repeat(500)));
    },
  });
  var err2 = await hidden.fetchAttempt_('https://example.test/exec', '{}', 25000).then(function() { assert.fail(); }, function(e) { return e; });
  assert.equal(err2.ctx.hiddenMs, 7000);
  assert.ok(err2.ctx.fetchErrMsg.length <= 120);
  assert.equal(err2.ctx.display, 'browser');
  assert.equal(err2.ctx.conn, '');
  assert.equal(err2.ctx.connAtSend, '', 'navigator.connection absent: empty, no throw');
  assert.equal(err2.ctx.spannedHidden, true, 'hidden during the attempt');
  console.log('  ok - hiddenMs measured, message truncated, browser mode');

  // 3. the lostResponse telemetry record carries them (a write: single attempt, no retry).
  var h3 = makeHarness_({ fetch: function() { return Promise.reject(new TypeError('Failed to fetch')); } });
  await h3.callApi('checkin', { day: 'today', value: 1 }).then(function() { assert.fail(); }, function() {});
  var lost = h3.records().filter(function(r) { return r.kind === 'lostResponse'; });
  assert.equal(lost.length, 1);
  assert.equal(lost[0].ctx.fetchErrName, 'TypeError');
  assert.equal(lost[0].ctx.visAtSend, 'visible');
  assert.equal(lost[0].ctx.mode, 'network', 'existing fields unchanged');
  assert.equal(lost[0].ctx.connAtSend, '');
  assert.equal(lost[0].ctx.spannedHidden, false);
  console.log('  ok - lostResponse record carries the fields');

  // 4. no document / navigator.connection (older browsers): still a plain transport error.
  var h4 = makeHarness_({ noDocument: true, fetch: function() { return Promise.reject(new Error('nope')); } });
  delete globalThis.document;
  var err4 = await h4.fetchAttempt_('https://example.test/exec', '{}', 25000).then(function() { assert.fail(); }, function(e) { return e; });
  assert.equal(err4.isTransport, true);
  console.log('  ok - no document / connection tolerated');

  // 5. connection type at send differs from failure time; still hidden at failure counts as spanned.
  var nav5 = { onLine: true, connection: { effectiveType: 'wifi' } };
  var h5 = makeHarness_({ navigator: nav5, fetch: function() {
    nav5.connection = { effectiveType: '3g', type: 'cellular' };
    globalThis.document.visibilityState = 'hidden'; fire_(h5);
    return Promise.reject(new TypeError('Load failed'));
  } });
  var err5 = await h5.fetchAttempt_('https://example.test/exec', '{}', 25000).then(function() { assert.fail(); }, function(e) { return e; });
  assert.equal(err5.ctx.connAtSend, 'wifi');
  assert.equal(err5.ctx.conn, '3g/cellular');
  assert.equal(err5.ctx.spannedHidden, true, 'hidden at failure');
  // hidden at send, visible by failure
  var h6 = makeHarness_({ visibility: 'hidden', fetch: function() { globalThis.document.visibilityState = 'visible'; fire_(h6); return Promise.reject(new Error('x')); } });
  var err6 = await h6.fetchAttempt_('https://example.test/exec', '{}', 25000).then(function() { assert.fail(); }, function(e) { return e; });
  assert.equal(err6.ctx.spannedHidden, true, 'hidden at send');
  console.log('  ok - connAtSend vs failure-time conn; spannedHidden at send/fail');
  console.log('test_client_transport_env_telemetry.js: all assertions passed');
})().catch(function(e) { console.error(e); process.exit(1); });
