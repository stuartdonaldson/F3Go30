const assert = require('node:assert/strict');
const { readStaticPage_, extractTransportBlock_, extractFunction_, makeFakeLocalStorage_, makeFakeClock_ } = require('./helpers/staticPageExtract');

// PROD hotfix 2.6.12 (F3Go30-5c2a.13): additive telemetry only. A below-HTTP fetch failure keeps the
// ORIGINAL fetch error name+message (truncated) and the page environment at send and at failure —
// visibilityState, ms the page was hidden during the attempt, connection type, display mode — in
// err.ctx, and the lostResponse record carries them. No behaviour change, no PII.

function fire_(h) { h.docListeners.visibilitychange.forEach(function(f) { f(); }); }
function setVis_(h, vis) { globalThis.document.visibilityState = vis; fire_(h); }
function flush_() { return new Promise(function(r) { setImmediate(r); }); }

/** F3Go30-5c2a.20: moves the fake clock forward `ms`, firing every timer that comes due on the
 * way, earliest first, as a live (not frozen) event loop would. A frozen page is modelled with
 * clock.advance() instead, which moves time without firing anything. */
async function runFor_(h, ms) {
  var target = h.clock.nowMs() + ms;
  for (var guard = 0; guard < 500; guard++) {
    await flush_(); await flush_();
    var due = h.clock.pending().filter(function(t) { return t.due <= target; }).sort(function(a, b) { return a.due - b.due; })[0];
    if (!due) break;
    h.clock.clearTimeout(due.id);
    if (due.due > h.clock.nowMs()) h.clock.advance(due.due - h.clock.nowMs());
    due.fn();
  }
  if (target > h.clock.nowMs()) h.clock.advance(target - h.clock.nowMs());
  await flush_(); await flush_();
}

/** A fetch stub whose attempts stay open until resolved by the test or aborted via their signal. */
function controlledFetch_() {
  var attempts = [];
  return { attempts: attempts, impl: function(url, opts) {
    return new Promise(function(resolve, reject) {
      attempts.push({ signal: opts.signal, resolve: function(json) { resolve({ ok: true, status: 200, json: function() { return Promise.resolve(json); } }); } });
      opts.signal.addEventListener('abort', function() { var e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e); });
    });
  } };
}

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

  // ── F3Go30-5c2a.20: transport timers count page-VISIBLE time only ──────────────────────────
  // PROD: attempt 1 frozen while the page was hidden (up to 34 min); on resume the overdue hedge
  // timer launched attempt 2 and the overdue deadline aborted it ~13 ms later. A timer must not
  // charge hidden/frozen time against a request.

  // A. frozen-then-resumed read (visibilitychange delivered before the overdue timers).
  var cA = controlledFetch_();
  var hA = makeHarness_({ fetch: cA.impl });
  var pA = hA.callApi('identify', {});
  await runFor_(hA, 2000);
  setVis_(hA, 'hidden');
  hA.clock.advance(34 * 60 * 1000);           // frozen: no timer fires while frozen
  setVis_(hA, 'visible');
  await runFor_(hA, 0);                        // resume: overdue timers run now
  assert.equal(cA.attempts.length, 1, 'A: no hedge launched on resume — only 2s of the 12s hedge budget was visible');
  assert.equal(cA.attempts[0].signal.aborted, false, 'A: the frozen attempt is not aborted by the overdue deadline');
  await runFor_(hA, 9999);
  assert.equal(cA.attempts.length, 1, 'A: hedge waits for the remaining 10s of visible time');
  await runFor_(hA, 1);
  assert.equal(cA.attempts.length, 2, 'A: hedge fires after 12s of visible time');
  await runFor_(hA, 50);
  assert.equal(cA.attempts[1].signal.aborted, false, 'A: the fresh hedge attempt is NOT cancelled moments after launch');
  cA.attempts[1].resolve({ ok: true, who: 'second' });
  var resA = await pA;
  assert.equal(resA.who, 'second');
  assert.equal(hA.records().filter(function(r) { return r.kind === 'lostResponse'; }).length, 0, 'A: nothing recorded as lost');
  console.log('  ok - frozen-then-resumed read: no abort of the fresh attempt, hedge re-armed from visible time');

  // A2. same, but the overdue timers run BEFORE visibilitychange reaches the page.
  var cA2 = controlledFetch_();
  var hA2 = makeHarness_({ fetch: cA2.impl });
  var pA2 = hA2.callApi('dashboard', {});
  await runFor_(hA2, 1000);
  setVis_(hA2, 'hidden');
  hA2.clock.advance(184 * 1000);
  await runFor_(hA2, 0);                       // timers fire first, page still reports hidden
  setVis_(hA2, 'visible');
  await runFor_(hA2, 0);
  assert.equal(cA2.attempts.length, 1, 'A2: no hedge launched by an overdue timer');
  assert.equal(cA2.attempts[0].signal.aborted, false, 'A2: no abort by an overdue deadline');
  cA2.attempts[0].resolve({ ok: true, who: 'first' });
  assert.equal((await pA2).who, 'first', 'A2: the frozen attempt\'s answer is used');
  console.log('  ok - overdue timers before visibilitychange: still re-armed, not fired');

  // B. visible throughout: a genuinely slow request still times out exactly at its deadline.
  var cB = controlledFetch_();
  var hB = makeHarness_({ fetch: cB.impl });
  var pB = hB.callApi('checkin', { day: 'today', value: 1 }).then(function() { assert.fail('B: must reject'); }, function(e) { return e; });
  await runFor_(hB, 24999);
  assert.equal(cB.attempts[0].signal.aborted, false, 'B: not aborted before 25s');
  await runFor_(hB, 1);
  var errB = await pB;
  assert.equal(cB.attempts[0].signal.aborted, true, 'B: write aborted at exactly 25s');
  assert.equal(errB.isTransport, true);
  assert.equal(cB.attempts.length, 1, 'B: a write is never re-sent');
  var lostB = hB.records().filter(function(r) { return r.kind === 'lostResponse'; });
  assert.equal(lostB.length, 1, 'B: a visible timeout is still a lost response');
  assert.equal(lostB[0].ctx.mode, 'timeout');
  var cB2 = controlledFetch_();
  var hB2 = makeHarness_({ fetch: cB2.impl });
  var pB2 = hB2.callApi('identify', {}).then(function() { assert.fail(); }, function(e) { return e; });
  await runFor_(hB2, 12000);
  assert.equal(cB2.attempts.length, 2, 'B: read hedges at 12s');
  await runFor_(hB2, 12000);
  assert.equal(cB2.attempts.length, 3, 'B: read hedges again at 24s');
  await runFor_(hB2, 11999);
  assert.ok(cB2.attempts.every(function(a) { return !a.signal.aborted; }), 'B: nothing aborted before 36s');
  await runFor_(hB2, 1);
  var errB2 = await pB2;
  assert.ok(cB2.attempts.every(function(a) { return a.signal.aborted; }), 'B: every attempt aborted at 36s');
  assert.equal(errB2.ctx.attempts, 3);
  console.log('  ok - visible slow write aborts at 25s; visible read hedges 12s/24s, aborts at 36s');

  // C. a hidden period SHORTER than the deadline (timers still firing while hidden) is not charged.
  var cC = controlledFetch_();
  var hC = makeHarness_({ fetch: cC.impl });
  var pC = hC.callApi('checkin', { day: 'today', value: 1 }).then(function() { assert.fail(); }, function(e) { return e; });
  await runFor_(hC, 10000);
  setVis_(hC, 'hidden');
  await runFor_(hC, 20000);                    // the 25s timer comes due while hidden
  assert.equal(cC.attempts[0].signal.aborted, false, 'C: not aborted while hidden');
  setVis_(hC, 'visible');
  await runFor_(hC, 14999);
  assert.equal(cC.attempts[0].signal.aborted, false, 'C: only 24.999s of visible time so far');
  await runFor_(hC, 1);
  await pC;
  assert.equal(cC.attempts[0].signal.aborted, true, 'C: aborted after 25s of VISIBLE time (wall 45s)');
  var recC = hC.records();
  assert.equal(recC.filter(function(r) { return r.kind === 'lostResponse'; }).length, 0, 'C: an attempt that spanned hidden is not a lostResponse');
  var hidC = recC.filter(function(r) { return r.kind === 'hiddenAttempt'; });
  assert.equal(hidC.length, 1, 'C: recorded as hiddenAttempt instead');
  assert.equal(hidC[0].ctx.spannedHidden, true, 'C: passive spannedHidden telemetry kept');
  assert.equal(hidC[0].ctx.hiddenMs, 20000);
  assert.equal(hidC[0].ctx.mode, 'timeout');
  console.log('  ok - short hidden period not charged; recorded as hiddenAttempt with spannedHidden');

  // D. a hidden period LONGER than the deadline (frozen write) does not consume it: the response
  // that arrives after resume is used — no false "couldn't reach the server" for a saved check-in.
  var cD = controlledFetch_();
  var hD = makeHarness_({ fetch: cD.impl });
  var pD = hD.callApi('checkin', { day: 'today', value: 1 });
  await runFor_(hD, 5000);
  setVis_(hD, 'hidden');
  hD.clock.advance(10 * 60 * 1000);
  setVis_(hD, 'visible');
  await runFor_(hD, 0);
  assert.equal(cD.attempts[0].signal.aborted, false, 'D: overdue write timer does not abort on resume');
  await runFor_(hD, 3000);
  cD.attempts[0].resolve({ ok: true, saved: true });
  assert.equal((await pD).saved, true, 'D: the write\'s real answer reaches the PAX');
  assert.equal(cD.attempts.length, 1, 'D: sent once');
  var cD2 = controlledFetch_();
  var hD2 = makeHarness_({ fetch: cD2.impl });
  var pD2 = hD2.callApi('checkin', { day: 'today', value: 1 }).then(function() { assert.fail(); }, function(e) { return e; });
  await runFor_(hD2, 5000);
  setVis_(hD2, 'hidden');
  hD2.clock.advance(10 * 60 * 1000);
  setVis_(hD2, 'visible');
  await runFor_(hD2, 19999);
  assert.equal(cD2.attempts[0].signal.aborted, false, 'D: 24.999s visible — still open');
  await runFor_(hD2, 1);
  await pD2;
  assert.equal(cD2.attempts[0].signal.aborted, true, 'D: aborted once the remaining 20s of visible time elapse');
  console.log('  ok - long hidden period not charged; deadline resumes from the remaining visible budget');

  // E. a read attempt that failed while spanning hidden does not consume a MAX_READ_ATTEMPTS_ slot
  // (one exemption per call, so a page stuck hidden cannot loop).
  var nE = 0;
  var hE = makeHarness_({ fetch: function() {
    nE++;
    if (nE === 1) { setVis_(hE, 'hidden'); hE.clock.advance(60000); setVis_(hE, 'visible'); }
    return Promise.reject(new TypeError('Load failed'));
  } });
  await hE.callApi('identify', {}).then(function() { assert.fail(); }, function() {});
  assert.equal(nE, 4, 'E: the hidden-spanning failure is not charged — 3 visible attempts still follow');
  var recE = hE.records();
  assert.equal(recE.filter(function(r) { return r.kind === 'hiddenAttempt'; }).length, 1);
  assert.equal(recE.filter(function(r) { return r.kind === 'lostResponse'; }).length, 3);
  var nE2 = 0;
  var hE2 = makeHarness_({ visibility: 'visible', fetch: function() {
    nE2++;
    if (nE2 === 1) setVis_(hE2, 'hidden');     // stays hidden: every attempt spans hidden
    return Promise.reject(new TypeError('Load failed'));
  } });
  await hE2.callApi('identify', {}).then(function() { assert.fail(); }, function() {});
  assert.equal(nE2, 4, 'E: at most one exemption per call (MAX_READ_ATTEMPTS_ + 1), never a loop');
  console.log('  ok - hidden-spanning read failure not charged to the retry budget (capped at one)');

  console.log('test_client_transport_env_telemetry.js: all assertions passed');
})().catch(function(e) { console.error(e); process.exit(1); });
