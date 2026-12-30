const assert = require('node:assert/strict');
const { readStaticPage_, extractTransportBlock_, extractFunction_, makeFakeLocalStorage_ } = require('./helpers/staticPageExtract');

// F3Go30-xyri (client-side error telemetry) + F3Go30-n40u (background reconnect poll) — both
// live in the static page's transport block (static-pages/src/index.html), extracted and run
// here as REAL code against injected stand-ins, same pattern as
// test_client_transport_resilience.js.

/**
 * Builds the transport block with injected stand-ins, exposing the F3Go30-xyri/n40u surface
 * (captureClientTelemetry_, flushClientTelemetryQueue_, startReconnectPoll_/stopReconnectPoll_)
 * alongside callApi, matching makeTransportHarness_'s shape in
 * test_client_transport_resilience.js.
 */
function makeReconnectHarness_(opts) {
  opts = opts || {};
  var src = readStaticPage_();
  // hashString_ is declared above the transport block's own start marker (it's shared with
  // TOKEN_STORAGE_KEY_'s namespacing too), so extractTransportBlock_'s slice doesn't include it —
  // extractEchoKeyInfo_ (F3Go30-5c2a.1) needs it in scope, same real implementation, not a
  // test-authored stand-in.
  var body = extractFunction_(src, 'hashString_') + '\n' + extractTransportBlock_(src);

  var fetchCalls = [];
  var timers = [];
  var clearedIds = [];
  var pageHandlers = {};
  var domHandlers = {};
  var docHandlers = {};
  var els = {};

  function el(id) {
    if (!els[id]) {
      els[id] = {
        id: id, hidden: true,
        classList: {
          add: function(c) { if (c === 'hidden') els[id].hidden = true; },
          remove: function(c) { if (c === 'hidden') els[id].hidden = false; },
          toggle: function(c, on) { if (c === 'hidden') els[id].hidden = !!on; },
        },
        addEventListener: function(evt, fn) { (domHandlers[id] = domHandlers[id] || {})[evt] = fn; },
      };
    }
    return els[id];
  }

  var fakeWindow = {
    addEventListener: function(evt, fn) { (pageHandlers[evt] = pageHandlers[evt] || []).push(fn); },
    crypto: { randomUUID: function() { return 'fixed-uuid-' + (fakeWindow._uuidCalls = (fakeWindow._uuidCalls || 0) + 1); } },
  };

  // F3Go30-f1cr: visibilitychange lives on `document`, not `window` — a minimal stand-in so the
  // hide-triggered flush can be exercised the same way pageHandlers already exercises pagehide.
  var fakeDocument = {
    visibilityState: 'visible',
    addEventListener: function(evt, fn) { (docHandlers[evt] = docHandlers[evt] || []).push(fn); },
  };

  // sendBeacon stand-in: records each call (url + the JSON body read back off the Blob) and, by
  // default, reports success. opts.sendBeacon: false simulates an old browser with no sendBeacon
  // at all (flushClientTelemetryOnHide_'s fallback path); opts.sendBeaconReturns: false simulates
  // the browser refusing the beacon (over quota).
  var sendBeaconCalls = [];
  var fakeNavigatorBase = Object.prototype.hasOwnProperty.call(opts, 'navigator') ? opts.navigator : { onLine: true };
  if (opts.sendBeacon !== false) {
    fakeNavigatorBase = Object.assign({}, fakeNavigatorBase, {
      sendBeacon: function(url, blob) {
        sendBeaconCalls.push({ url: url, blob: blob });
        return opts.sendBeaconReturns !== false;
      },
    });
  }

  var fakeSetTimeout = function(fn, ms) {
    var id = timers.length + 1;
    timers.push({ fn: fn, ms: ms, id: id });
    return id;
  };
  var fakeClearTimeout = function(id) { clearedIds.push(id); };

  var fetchImpl = opts.fetchImpl || function() { return Promise.reject(new Error('no fetchImpl configured')); };
  var wrappedFetch = function(url, fetchOpts) {
    fetchCalls.push({ url: url, opts: fetchOpts, body: JSON.parse(fetchOpts.body) });
    return fetchImpl(url, fetchOpts, fetchCalls.length);
  };

  var fakeLocalStorage = opts.localStorage || makeFakeLocalStorage_();
  var fakeNavigator = fakeNavigatorBase;
  var fakeState = opts.state || { currentStep: 'dashboard', f3Name: 'Test Pax', email: '' };

  // Stand-ins for the read-view loaders repaintCurrentView_ calls — these live outside the
  // transport block in the real file, so the harness supplies trackable stubs.
  var loadCalls = { loadDashboard_: 0, loadCalMonth_: 0, loadBonusList_: 0, hideApiError_: 0, resendPendingCheckins_: 0 };
  var loadDashboard_ = function() { loadCalls.loadDashboard_++; };
  var loadCalMonth_ = function() { loadCalls.loadCalMonth_++; };
  var loadBonusList_ = function() { loadCalls.loadBonusList_++; };
  var isoDate_ = function(d) { return String(d); };
  // hideApiError_ itself lives just outside the extracted transport block in the real file (it's
  // the block's own end marker) — stubbed here so runReconnectPollAttempt_'s success path has
  // something to call; el('apiErrorBanner') is asserted directly instead.
  var hideApiError_ = function() { loadCalls.hideApiError_++; el('apiErrorBanner').classList.add('hidden'); };

  var factory = new Function(
    'WEBAPP_URL', 'CMD_', 'NS_', 'CONTEXT_DATE_', 'STATIC_BUILD_VERSION_',
    'fetch', 'setTimeout', 'clearTimeout', 'AbortController', '$', 'window', 'document',
    'localStorage', 'navigator', 'state', 'loadDashboard_', 'loadCalMonth_', 'loadBonusList_', 'isoDate_', 'hideApiError_',
    'resendPendingCheckins_',
    body +
    '\nreturn {' +
    '\n  callApi: callApi,' +
    '\n  captureClientTelemetry_: captureClientTelemetry_,' +
    '\n  captureClientError_: captureClientError_,' +
    '\n  extractEchoKeyInfo_: extractEchoKeyInfo_,' +
    '\n  flushClientTelemetryQueue_: flushClientTelemetryQueue_,' +
    '\n  flushClientTelemetryOnHide_: flushClientTelemetryOnHide_,' +
    '\n  startReconnectPoll_: startReconnectPoll_,' +
    '\n  stopReconnectPoll_: stopReconnectPoll_,' +
    '\n  isPolling_: function() { return !!reconnectPollState_; },' +
    '\n  pollAttempts_: function() { return reconnectPollState_ ? reconnectPollState_.attempts : 0; },' +
    '\n};'
  );

  var fns = factory(
    'https://example.test/exec', 'checkin', 'testns', '', '2.4.7.6',
    wrappedFetch, fakeSetTimeout, fakeClearTimeout, AbortController,
    el, fakeWindow, fakeDocument, fakeLocalStorage, fakeNavigator, fakeState,
    loadDashboard_, loadCalMonth_, loadBonusList_, isoDate_, hideApiError_,
    function() { loadCalls.resendPendingCheckins_++; } // F3Go30-4zjj: lives outside the transport block
  );

  return Object.assign(fns, {
    fetchCalls: fetchCalls,
    timers: timers,
    clearedIds: clearedIds,
    loadCalls: loadCalls,
    el: el,
    sendBeaconCalls: sendBeaconCalls,
    /** Simulates the page being backgrounded (tab switch, PWA minimised) — fires the
     * visibilitychange listener with document.visibilityState = 'hidden'. */
    fireVisibilityHidden: function() {
      fakeDocument.visibilityState = 'hidden';
      (docHandlers.visibilitychange || []).forEach(function(fn) { fn(); });
    },
    /** Simulates actual page teardown — fires the pagehide listener. */
    firePageHide: function() {
      (pageHandlers.pagehide || []).forEach(function(fn) { fn(); });
    },
    fakeLocalStorage: fakeLocalStorage,
    fireTimers: function() {
      var due = timers.splice(0, timers.length);
      due.forEach(function(t) { if (clearedIds.indexOf(t.id) === -1) t.fn(); });
    },
  });
}

function jsonResponse_(body, meta) {
  meta = meta || {};
  return Promise.resolve({
    ok: true,
    url: meta.url || 'https://example.test/exec?cmd=checkin',
    redirected: !!meta.redirected,
    json: function() { return Promise.resolve(Object.assign({ ok: true }, body)); },
  });
}

/** F3Go30-ga01: a current server — acks every telemetry record the request carried piggyback. */
function ackingJsonResponse_(fetchOpts, body, meta) {
  var sent = JSON.parse(fetchOpts.body);
  var carried = (sent.telemetry && sent.telemetry.records) || [];
  var ack = carried.length ? { telemetryAck: carried.map(function(r) { return r.id; }) } : {};
  return jsonResponse_(Object.assign({}, body, ack), meta);
}

/** Every distinct echoKey sample the client ever captured: still queued, or already sent
 * piggyback / standalone (F3Go30-ga01 drains the queue as it goes). */
function echoKeySamplesEverCaptured_(h) {
  var byId = {};
  var queued = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]');
  var sent = [];
  h.fetchCalls.forEach(function(c) {
    sent = sent.concat((c.body.telemetry && c.body.telemetry.records) || [], c.body.records || []);
  });
  queued.concat(sent).forEach(function(rec) { if (rec.kind === 'echoKey') byId[rec.id] = rec; });
  return Object.keys(byId).map(function(id) { return byId[id]; });
}

function httpErrorResponse_(status, meta) {
  meta = meta || {};
  return Promise.resolve({
    ok: false,
    status: status,
    url: meta.url || 'https://example.test/exec?cmd=checkin',
    redirected: !!meta.redirected,
    json: function() { return Promise.resolve({}); },
  });
}

function transportRejection_() {
  return Promise.reject(Object.assign(new Error('Failed to fetch'), { isTransport: true }));
}

// ── F3Go30-xyri: capture + bounded queue ────────────────────────────────────────────────────

function testCaptureClientErrorQueuesARecord() {
  var h = makeReconnectHarness_();
  h.captureClientError_('identify', new Error('boom'));
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue.length, 1);
  assert.equal(queue[0].kind, 'error');
  assert.equal(queue[0].action, 'identify');
  assert.equal(queue[0].errorText, 'boom');
  assert.equal(queue[0].ns, 'testns');
  assert.equal(queue[0].clientVersion, '2.4.7.6');
  assert.ok(queue[0].id, 'a captured record must carry a unique id');
}

// AC: no PAX-identifying content beyond existing conventions — f3Name is captured (reused from
// already-resolved client state), but nothing extra.
function testCaptureIncludesKnownIdentity() {
  var h = makeReconnectHarness_({ state: { currentStep: 'dashboard', f3Name: 'Little John', email: 'lj@example.test' } });
  h.captureClientError_('checkin', new Error('x'));
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue[0].f3Name, 'Little John');
}

// AC: capture must never throw, even if localStorage is completely unusable.
function testCaptureNeverThrowsWhenStorageUnavailable() {
  var h = makeReconnectHarness_({ localStorage: makeFakeLocalStorage_({ throwOnSet: true }) });
  assert.doesNotThrow(function() { h.captureClientError_('identify', new Error('boom')); });
}

// AC: local storage use is bounded by count so a persistently-offline client doesn't grow
// storage without limit.
function testQueueIsBoundedByCount() {
  var h = makeReconnectHarness_();
  for (var i = 0; i < 40; i++) h.captureClientError_('identify', new Error('err' + i));
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue.length, 25, 'queue must be capped at CLIENT_TELEMETRY_QUEUE_MAX_ (25)');
  // The oldest records are dropped, not the newest.
  assert.equal(queue[queue.length - 1].errorText, 'err39');
}

// AC: local storage use is bounded by age.
function testQueueIsBoundedByAge() {
  var fakeLs = makeFakeLocalStorage_();
  var eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
  fakeLs.setItem('go30ClientTelemetryQueue:v1', JSON.stringify([
    { id: 'stale-1', ts: eightDaysAgo, kind: 'error', action: 'identify' },
  ]));
  var h = makeReconnectHarness_({ localStorage: fakeLs });
  h.captureClientError_('checkin', new Error('fresh'));
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue.length, 1, 'a record older than the max age must be pruned on the next capture');
  assert.equal(queue[0].action, 'checkin');
}

// ── F3Go30-xyri: upload / flush ──────────────────────────────────────────────────────────────

function testFlushUploadsQueuedRecordsAndClearsOnAck() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return jsonResponse_({ logged: 1, skipped: 0 }); } });
  h.captureClientError_('identify', new Error('boom'));
  h.flushClientTelemetryQueue_(); // fire-and-forget — drive the microtask queue below to let it settle
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]');
    assert.equal(queue.length, 0, 'an acknowledged record must be removed from the queue');
    assert.equal(h.fetchCalls.length, 1);
    assert.equal(h.fetchCalls[0].body.action, 'clientTelemetry');
    assert.equal(h.fetchCalls[0].body.records.length, 1);
  });
}

function testFlushKeepsQueueOnUploadFailure() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.captureClientError_('identify', new Error('boom'));
  h.flushClientTelemetryQueue_();
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]');
    assert.equal(queue.length, 1, 'a record must stay queued when the upload itself fails');
  });
}

// AC: uploading must never block/degrade the flow that triggered a capture — flush is
// fire-and-forget (does not return a promise the caller is meant to await).
function testFlushDoesNotReturnAPromise() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return jsonResponse_({}); } });
  h.captureClientError_('identify', new Error('boom'));
  var result = h.flushClientTelemetryQueue_();
  assert.equal(result, undefined);
}

// ── F3Go30-5c2a.1: echo-redirect key identity ───────────────────────────────────────────────
// Evidence gap this closes: neither side today logs which script.googleusercontent.com/macros/
// echo?user_content_key=... target a request's 302 actually resolved to, which blocks
// confirming/killing the "stale cached redirect" hypothesis on the parent (F3Go30-5c2a). Only a
// short non-reversible hash of the key is ever recorded (AC2/AC5) — never the raw token.

function testExtractEchoKeyInfoParsesRedirectedUrlAndHashesKey() {
  var h = makeReconnectHarness_();
  var info = h.extractEchoKeyInfo_({
    url: 'https://script.googleusercontent.com/macros/echo?user_content_key=abc123&lib=xyz',
    redirected: true,
  });
  assert.equal(info.redirected, true, 'AC1: res.redirected must be read off the Response');
  assert.ok(info.echoKeyHash, 'AC2: a key present in the URL must produce a hash');
  assert.notEqual(info.echoKeyHash, 'abc123', 'AC2/AC5: the raw key must never be the recorded value');
}

function testExtractEchoKeyInfoIsStableForSameKeyDifferentForDifferentKey() {
  var h = makeReconnectHarness_();
  var a1 = h.extractEchoKeyInfo_({ url: 'https://x.test/echo?user_content_key=key-one', redirected: true });
  var a2 = h.extractEchoKeyInfo_({ url: 'https://x.test/echo?user_content_key=key-one', redirected: true });
  var b = h.extractEchoKeyInfo_({ url: 'https://x.test/echo?user_content_key=key-two', redirected: true });
  assert.equal(a1.echoKeyHash, a2.echoKeyHash, 'AC2: the same key must hash to the same value, so reuse is detectable');
  assert.notEqual(a1.echoKeyHash, b.echoKeyHash, 'AC2: different keys must hash differently, so reuse is distinguishable from fresh');
}

function testExtractEchoKeyInfoHandlesMissingUrlOrParamWithoutThrowing() {
  var h = makeReconnectHarness_();
  assert.doesNotThrow(function() {
    assert.deepEqual(h.extractEchoKeyInfo_(null), { redirected: false, echoKeyHash: '' });
    assert.deepEqual(h.extractEchoKeyInfo_({}), { redirected: false, echoKeyHash: '' });
    var noParam = h.extractEchoKeyInfo_({ url: 'https://example.test/exec', redirected: false });
    assert.equal(noParam.echoKeyHash, '', 'no user_content_key in the URL must yield no hash');
  });
}

function testCaptureClientErrorIncludesRedirectFieldsFromErr() {
  var h = makeReconnectHarness_();
  var err = Object.assign(new Error('Server returned HTTP 404'), { redirected: true, echoKeyHash: 'h123' });
  h.captureClientError_('checkin', err);
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue[0].redirected, true, 'AC3: captureClientTelemetry_ records must carry the redirect fields');
  assert.equal(queue[0].echoKeyHash, 'h123');
}

function testCaptureClientErrorOmitsRedirectFieldsWhenErrHasNone() {
  var h = makeReconnectHarness_();
  // A genuine below-HTTP transport failure never gets a Response, so there is nothing to report —
  // distinguishing "no evidence" from "evidence: no redirect" matters for the hypothesis (see
  // issue's "What confirms or kills" section).
  var err = Object.assign(new Error('Failed to fetch'), { isTransport: true });
  h.captureClientError_('identify', err);
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue[0].echoKeyHash, '', 'no Response means no key to report');
}

function testHttpErrorResponseCarriesRedirectInfoOntoTheThrownError() {
  var h = makeReconnectHarness_({
    fetchImpl: function() {
      return httpErrorResponse_(404, {
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=stale-key',
        redirected: true,
      });
    },
  });
  return h.callApi('identify', {}).then(function() {
    assert.fail('a 404 response must reject');
  }, function(err) {
    assert.equal(err.redirected, true, 'AC1: an HTTP-level response (even non-ok) still carries redirect info');
    assert.ok(err.echoKeyHash, 'AC2: the echo key from a failing response must still be captured');
  });
}

function testServerReportedErrorCarriesRedirectInfoOntoTheThrownError() {
  var h = makeReconnectHarness_({
    fetchImpl: function() {
      return jsonResponse_({ ok: false, error: 'bad state' }, {
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=another-key',
        redirected: true,
      });
    },
  });
  return h.callApi('identify', {}).then(function() {
    assert.fail('a server-reported error must reject');
  }, function(err) {
    assert.equal(err.redirected, true);
    assert.ok(err.echoKeyHash);
  });
}

function testSuccessfulCallQueuesAnEchoKeySampleWithoutANewConnection() {
  var h = makeReconnectHarness_({
    fetchImpl: function() {
      return jsonResponse_({ matched: true }, {
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=fresh-key',
        redirected: true,
      });
    },
  });
  return h.callApi('identify', {}).then(function() {
    var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]');
    var sample = queue.filter(function(rec) { return rec.kind === 'echoKey'; })[0];
    assert.ok(sample, 'AC4: a successful round trip must contribute a key-identity sample');
    assert.equal(sample.redirected, true);
    assert.ok(sample.echoKeyHash);
    // F3Go30-f1cr: capturing the sample must NOT open a dedicated connection — it queues locally.
    // Unlike before this fix, it also does not immediately flush: exactly the one action call.
    assert.equal(h.fetchCalls.length, 1, 'no extra connection may be opened to capture or flush the sample');
  });
}

// F3Go30-f1cr AC: the echo key is sampled on CHANGE, not on every success — a repeated identical
// key must not queue a second record, which is what used to guarantee the queue was never empty
// (and thus that the old unconditional flush always fired a real POST).
function testRepeatedSameEchoKeyDoesNotQueueASecondSample() {
  var h = makeReconnectHarness_({
    fetchImpl: function(url, fetchOpts) {
      return ackingJsonResponse_(fetchOpts, {}, {
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=same-key',
        redirected: true,
      });
    },
  });
  return h.callApi('identify', {}).then(function() {
    return h.callApi('identify', {});
  }).then(function() {
    return h.callApi('identify', {});
  }).then(function() {
    var samples = echoKeySamplesEverCaptured_(h);
    assert.equal(samples.length, 1, 'three successes with the SAME key must produce exactly one baseline sample');
  });
}

// F3Go30-f1cr AC: a key CHANGE must still be captured — this is the reuse-vs-fresh signal AC4
// exists for, and sampling must not silently lose it.
function testChangedEchoKeyQueuesANewSample() {
  var keys = ['key-a', 'key-a', 'key-b'];
  var call = 0;
  var h = makeReconnectHarness_({
    fetchImpl: function(url, fetchOpts) {
      return ackingJsonResponse_(fetchOpts, {}, {
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=' + keys[call++],
        redirected: true,
      });
    },
  });
  return h.callApi('identify', {}).then(function() {
    return h.callApi('identify', {});
  }).then(function() {
    return h.callApi('identify', {});
  }).then(function() {
    var samples = echoKeySamplesEverCaptured_(h);
    assert.equal(samples.length, 2, 'the third call (a different key) must add a second sample, on top of the first baseline one');
    assert.notEqual(samples[0].echoKeyHash, samples[1].echoKeyHash);
  });
}

// F3Go30-f1cr: the defect this bead fixes, pinned directly — N successful round trips must
// produce strictly fewer telemetry uploads than N (today, before this fix, it is exactly N: one
// clientTelemetry POST per real request, permanently doubling load against Apps Script).
function testManySuccessfulCallsProduceFewerTelemetryUploadsThanCalls() {
  var N = 8;
  var h = makeReconnectHarness_({
    fetchImpl: function(url, fetchOpts) {
      // Every call resolves to the SAME echo key — the common healthy-traffic case — so with
      // change-detection sampling only the first call ever queues a sample, and with no
      // automatic post-success flush, no clientTelemetry POST is issued at all during these N
      // calls (before this fix: N clientTelemetry POSTs, one per call).
      return ackingJsonResponse_(fetchOpts, {}, {
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=steady-key',
        redirected: true,
      });
    },
  });
  var chain = Promise.resolve();
  for (var i = 0; i < N; i++) {
    chain = chain.then(function() { return h.callApi('identify', {}); });
  }
  return chain.then(function() {
    var telemetryUploads = h.fetchCalls.filter(function(c) { return c.body.action === 'clientTelemetry'; }).length;
    assert.ok(telemetryUploads < N, 'telemetry uploads (' + telemetryUploads + ') must be strictly fewer than the ' + N + ' successful round trips');
    assert.equal(telemetryUploads, 0, 'with a steady echo key and no page-hide event, no upload should fire at all yet');
    assert.equal(h.fetchCalls.length, N, 'exactly N real requests were made — the amplification is gone, not the requests themselves');
  });
}

// ── F3Go30-f1cr: flush moves off the per-call success path onto hide/pagehide/reconnect ────────

function testFlushOnHideUsesSendBeaconAndLeavesRecordQueuedUntilAcked() {
  var h = makeReconnectHarness_();
  h.captureClientError_('identify', new Error('boom'));
  h.fireVisibilityHidden();
  assert.equal(h.sendBeaconCalls.length, 1, 'backgrounding the page must flush via sendBeacon');
  assert.equal(h.sendBeaconCalls[0].url, 'https://example.test/exec?cmd=checkin');
  assert.equal(h.fetchCalls.length, 0, 'sendBeacon must be used instead of a fetch-based POST');
  // sendBeacon has no response to ack from, so the record stays queued (dedupe on the server
  // handles a re-send) rather than being optimistically dropped.
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]');
  assert.equal(queue.length, 1, 'a beacon-sent record is not removed until an ACKED flush confirms it');
}

function testFlushOnHideDoesNothingWhenQueueIsEmpty() {
  var h = makeReconnectHarness_();
  h.fireVisibilityHidden();
  assert.equal(h.sendBeaconCalls.length, 0, 'nothing to flush means no beacon call at all');
}

function testFlushOnPageHideAlsoUsesSendBeacon() {
  var h = makeReconnectHarness_();
  h.captureClientError_('checkin', new Error('boom'));
  h.firePageHide();
  assert.equal(h.sendBeaconCalls.length, 1, 'pagehide (real unload) must also flush via sendBeacon');
}

function testFlushOnHideFallsBackToCallApiWhenSendBeaconUnavailable() {
  var h = makeReconnectHarness_({
    sendBeacon: false,
    fetchImpl: function() { return jsonResponse_({}); },
  });
  h.captureClientError_('identify', new Error('boom'));
  h.fireVisibilityHidden();
  assert.equal(h.sendBeaconCalls.length, 0, 'no sendBeacon exists on this fake navigator');
  assert.equal(h.fetchCalls.length, 1, 'must fall back to the existing callApi-based flush');
  assert.equal(h.fetchCalls[0].body.action, 'clientTelemetry');
}

function testFlushOnHideFallsBackToCallApiWhenBeaconIsRefused() {
  var h = makeReconnectHarness_({
    sendBeaconReturns: false,
    fetchImpl: function() { return jsonResponse_({}); },
  });
  h.captureClientError_('identify', new Error('boom'));
  h.fireVisibilityHidden();
  assert.equal(h.sendBeaconCalls.length, 1, 'sendBeacon was still attempted first');
  assert.equal(h.fetchCalls.length, 1, 'a refused beacon (browser reports false) must fall back to callApi');
}

function testFlushOnHideNeverThrowsAndStaysFireAndForget() {
  var h = makeReconnectHarness_();
  h.captureClientError_('identify', new Error('boom'));
  var result;
  assert.doesNotThrow(function() { result = h.flushClientTelemetryOnHide_(); });
  assert.equal(result, undefined, 'flushClientTelemetryOnHide_ must not return a promise the caller is meant to await');
}

// F3Go30-f1cr: "keep flush-on-reconnect" — a reconnect poll's success used to get a flush "for
// free" as a side effect of the (now-removed) unconditional post-success flush; this pins that
// the recovered branch now flushes explicitly instead of silently losing the behaviour.
function testReconnectPollSuccessStillFlushesQueuedTelemetry() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return jsonResponse_({}); } });
  h.captureClientError_('identify', new Error('boom')); // queue one record before the poll succeeds
  h.startReconnectPoll_();
  h.fireTimers();
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    var telemetryUploads = h.fetchCalls.filter(function(c) { return c.body.action === 'clientTelemetry'; }).length;
    assert.equal(telemetryUploads, 1, 'a successful reconnect poll must still flush the queue, matching pre-fix behaviour');
  });
}

// ── F3Go30-5c2a.2: distinguish timeout-abort from immediate network rejection ──────────────────
// Evidence gap this closes: fetchAttempt_'s rejection handler collapsed "our own AbortController
// fired at timeoutMs" and "fetch rejected immediately" into one isTransport:true flag, so the
// parent incident (F3Go30-5c2a) could only be diagnosed by cross-referencing the GAS-side Axiom
// stream. abortedAtTimeout + elapsedMs make that a one-line read off the client telemetry record.
// 'checkin' (not in RETRYABLE_ACTIONS_) is used throughout so a single fetchAttempt_ call maps
// 1:1 to callApi's rejection, same determinism reasoning as the echo-key tests above.

function testFetchAttemptMarksAbortedAtTimeoutWhenItsOwnTimeoutFires() {
  var h = makeReconnectHarness_({
    fetchImpl: function(url, opts) {
      // A request lost in flight: the promise only ever settles because the timeout's own
      // AbortController fires — same shape as testUnsettledRequestIsAbortedAndRejects in
      // test_client_transport_resilience.js.
      return new Promise(function(_resolve, reject) {
        opts.signal.addEventListener('abort', function() { reject(new TypeError('The operation was aborted.')); });
      });
    },
  });
  var caught = null;
  var p = h.callApi('checkin', {}).catch(function(err) { caught = err; });
  h.fireTimers();
  return p.then(function() {
    assert.ok(caught, 'the request must reject once its own timeout aborts it');
    assert.equal(caught.isTransport, true, 'AC4: the PAX-facing isTransport flag stays unchanged');
    assert.equal(caught.abortedAtTimeout, true, 'AC1: a rejection caused by our own AbortController must be flagged');
    assert.equal(typeof caught.elapsedMs, 'number', 'AC3: elapsed time must be recorded');
    assert.ok(caught.elapsedMs >= 0);
  });
}

function testFetchAttemptDoesNotMarkAbortedAtTimeoutOnImmediateRejection() {
  var h = makeReconnectHarness_({
    fetchImpl: function() {
      // Rejects on its own, with no timeout ever scheduled to fire — a genuine below-HTTP
      // network drop, not our own abort.
      return Promise.reject(new TypeError('Failed to fetch'));
    },
  });
  return h.callApi('checkin', {}).then(function() {
    assert.fail('an immediately-rejecting fetch must reject callApi');
  }, function(err) {
    assert.equal(err.isTransport, true, 'AC4: the PAX-facing isTransport flag stays unchanged');
    assert.equal(err.abortedAtTimeout, false, 'AC1: an immediate rejection must not be flagged as our own timeout');
    assert.equal(typeof err.elapsedMs, 'number', 'AC3: elapsed time must be recorded on this branch too');
  });
}

function testCaptureClientErrorIncludesAbortTimingFieldsFromErr() {
  var h = makeReconnectHarness_();
  var err = Object.assign(new Error('Failed to fetch'), { isTransport: true, abortedAtTimeout: true, elapsedMs: 12000 });
  h.captureClientError_('checkin', err);
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue[0].abortedAtTimeout, true, 'AC2: captureClientTelemetry_ records must carry the abort-timing fields');
  assert.equal(queue[0].elapsedMs, 12000);
}

// AC3: an old client's error record (predating AC1's abortedAtTimeout field) must still degrade
// safely rather than crash capture — elapsedMs on its own remains a readable signal even then.
function testCaptureClientErrorDefaultsAbortTimingFieldsWhenAbsentFromErr() {
  var h = makeReconnectHarness_();
  var err = new Error('boom'); // no abortedAtTimeout / elapsedMs at all
  h.captureClientError_('identify', err);
  var queue = JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1'));
  assert.equal(queue[0].abortedAtTimeout, false);
  assert.equal(queue[0].elapsedMs, null);
}

// ── F3Go30-5c2a.4: per-day checkin coalescing ───────────────────────────────────────────────
// Evidence gap this closes: 5c2a.4's own live-burst evidence (bd notes) ruled out stale-key
// reuse — every echo key minted was distinct, even under the tightest concurrent clusters — so
// the fix targets the burst itself, not the redirect. A deferred (manually-resolved) fetchImpl
// lets these tests control exactly when each in-flight request settles, so the queuing behavior
// is observed directly rather than inferred from timing.

/** fetchImpl that never resolves on its own — returns a resolve/reject pair per call so the
 * test drives settlement order explicitly. settle() resolves with a real, ok:true
 * Response-shaped value; fail() rejects with a transport-style error, same shape fetch() itself
 * would throw on a below-HTTP drop. */
function makeDeferredFetch_() {
  var pending = [];
  return {
    fetchImpl: function() {
      return new Promise(function(resolve, reject) { pending.push({ resolve: resolve, reject: reject }); });
    },
    pending: pending,
    settle: function(index, key) {
      pending[index].resolve({
        ok: true,
        url: 'https://script.googleusercontent.com/macros/echo?user_content_key=' + key,
        redirected: true,
        json: function() { return Promise.resolve({ ok: true }); },
      });
    },
    fail: function(index) {
      pending[index].reject(new TypeError('Failed to fetch'));
    },
  };
}

// A successful settle also piggybacks the opportunistic clientTelemetry upload (F3Go30-xyri,
// already covered by testSuccessfulCallQueuesAnEchoKeySampleWithoutANewConnection) — an
// unrelated real fetch these tests must not mistake for a second checkin request. Filtering to
// the checkin action keeps the coalescing assertions independent of that incidental traffic.
function checkinFetchCalls_(h) {
  return h.fetchCalls.filter(function(c) { return c.body.action === 'checkin'; });
}

function testCheckinCoalescesRapidTapsOnSameDayIntoAtMostTwoRequests() {
  var deferred = makeDeferredFetch_();
  var h = makeReconnectHarness_({ fetchImpl: deferred.fetchImpl });

  var results = [];
  var p1 = h.callApi('checkin', { day: 'today', value: 1 }).then(function() { results.push(1); });
  var p2 = h.callApi('checkin', { day: 'today', value: 0 }).then(function() { results.push(2); });
  var p3 = h.callApi('checkin', { day: 'today', value: 1 }).then(function() { results.push(3); });
  // All three taps landed while the first request was still in flight: only ONE fetch has been
  // sent so far (the coalescing gate), carrying tap 1's payload.
  assert.equal(checkinFetchCalls_(h).length, 1, 'a second/third tap for the same day must not open a new connection while one is in flight');
  assert.equal(checkinFetchCalls_(h)[0].body.value, 1, "the in-flight request must carry the first tap's payload");

  deferred.settle(0, 'k1');
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    // Tap 1 has now resolved. Taps 2 and 3 both arrived during the flight, so the LATEST
    // (tap 3's) payload is what gets sent next — never tap 2's superseded one. (Tap 1's own
    // success also piggybacks an opportunistic clientTelemetry upload — a real, unrelated fetch
    // that may land at any index in between, hence locating the coalesced request by action
    // rather than assuming a fixed index.)
    assert.equal(checkinFetchCalls_(h).length, 2, 'exactly one more request must fire for the coalesced (latest) pending tap');
    assert.equal(checkinFetchCalls_(h)[1].body.value, 1, "the coalesced flush must carry the LATEST tap's payload, not an intermediate one");
    var idx = h.fetchCalls.findIndex(function(c, i) { return i > 0 && c.body.action === 'checkin'; });
    deferred.settle(idx, 'k2');
    return new Promise(function(resolve) { setImmediate(resolve); });
  }).then(function() {
    assert.equal(checkinFetchCalls_(h).length, 2, 'no further checkin requests should fire once the queue drains');
    assert.deepEqual(results, [1, 2, 3], 'every tap must eventually resolve, in tap order');
    return Promise.all([p1, p2, p3]);
  });
}

function testCheckinDoesNotCoalesceAcrossDifferentDays() {
  var deferred = makeDeferredFetch_();
  var h = makeReconnectHarness_({ fetchImpl: deferred.fetchImpl });

  h.callApi('checkin', { day: 'today', value: 1 });
  h.callApi('checkin', { day: 'yesterday', value: 1 });
  // Two independent day cells are two independent server writes — never merged into one request
  // — but the global concurrency cap (below) now holds the second back until the first settles,
  // instead of firing both at once.
  assert.equal(checkinFetchCalls_(h).length, 1, 'only one write may be in flight at a time; the other day\'s tap is queued, not sent');

  deferred.settle(0, 'k1');
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.equal(checkinFetchCalls_(h).length, 2, 'settling the first write must release the slot and send the queued second day\'s tap');
    var idx = h.fetchCalls.findIndex(function(c, i) { return i > 0 && c.body.action === 'checkin'; });
    deferred.settle(idx, 'k2');
    return new Promise(function(resolve) { setImmediate(resolve); });
  }).then(function() {
    assert.equal(checkinFetchCalls_(h).length, 2, 'settling both requests must not trigger any extra checkin requests');
  });
}

// F3Go30-5c2a.4: global concurrency cap. Live HAR evidence (2026-08-26, SIT v2.5.0.19) showed a
// PAX rage-tapping BOTH the Today and Yesterday buttons in the same burst — different coalescing
// keys, so per-day coalescing alone let their POSTs fire concurrently, reproducing the parent
// incident's concurrency shape (real transport failures on identify/clientTelemetry landed in
// that same window). The fix: cap simultaneous in-flight checkin writes globally, across every
// day key, not just within one.
function testCheckinGlobalConcurrencyCapQueuesAThirdDayBehindTwoAlreadyInFlight() {
  var deferred = makeDeferredFetch_();
  var h = makeReconnectHarness_({ fetchImpl: deferred.fetchImpl });

  h.callApi('checkin', { day: 'today', value: 1 });
  h.callApi('checkin', { day: 'yesterday', value: 1 });
  h.callApi('checkin', { day: '2026-08-01', value: 0 });
  assert.equal(checkinFetchCalls_(h).length, 1, 'a third distinct day must queue behind the cap, same as a second day does');

  deferred.settle(0, 'k1');
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.equal(checkinFetchCalls_(h).length, 2, 'freeing one slot must release exactly one queued day, in arrival order');
    var idx2 = h.fetchCalls.findIndex(function(c, i) { return i > 0 && c.body.action === 'checkin'; });
    assert.equal(h.fetchCalls[idx2].body.day, 'yesterday', 'the longest-waiting queued day must go next, not the most recent');
    deferred.settle(idx2, 'k2');
    return new Promise(function(resolve) { setImmediate(resolve); });
  }).then(function() {
    assert.equal(checkinFetchCalls_(h).length, 3, 'the last queued day must be released once its turn comes');
    var idx3 = h.fetchCalls.findIndex(function(c, i) { return i > 1 && c.body.action === 'checkin'; });
    deferred.settle(idx3, 'k3');
    return new Promise(function(resolve) { setImmediate(resolve); });
  }).then(function() {
    assert.equal(checkinFetchCalls_(h).length, 3, 'draining the queue must not trigger any extra checkin requests');
  });
}

function testCheckinGlobalCapFailureReleasesTheSlotForTheNextQueuedDay() {
  var deferred = makeDeferredFetch_();
  var h = makeReconnectHarness_({ fetchImpl: deferred.fetchImpl });

  var caught = null;
  h.callApi('checkin', { day: 'today', value: 1 }).catch(function(err) { caught = err; });
  h.callApi('checkin', { day: 'yesterday', value: 1 });
  assert.equal(checkinFetchCalls_(h).length, 1, 'yesterday\'s tap starts out queued behind today\'s in-flight write');

  deferred.fail(0);
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.ok(caught, 'the failed write must still reject its own caller');
    assert.equal(checkinFetchCalls_(h).length, 2, 'a failure must release the slot so the next queued day can send, not leave it stuck');
  });
}

// Live evidence (2026-08-26, SIT v2.5.0.18): a genuine transport failure (CORS block) on the
// in-flight request left a burst's later taps stuck showing "Saving…" for well over a minute.
// Root cause: an earlier version of this coalescing logic auto-fired the next queued tap on
// failure too, and if THAT also failed, the one after — each waiting its own full timeout in
// sequence, unlike the pre-coalescing behavior where a burst's requests all failed in parallel
// around the same ~timeout mark. The fix: a failure fails the WHOLE queued backlog for that day
// together, immediately, with no further auto-retry — bounding worst-case stuck time to one
// timeout cycle, same as before this change.
function testCheckinFailureFailsWholeQueuedBacklogTogetherWithNoAutoRetry() {
  var deferred = makeDeferredFetch_();
  var h = makeReconnectHarness_({ fetchImpl: deferred.fetchImpl });

  var caught1 = null, caught2 = null, caught3 = null;
  h.callApi('checkin', { day: 'today', value: 1 }).catch(function(err) { caught1 = err; });
  h.callApi('checkin', { day: 'today', value: 0 }).catch(function(err) { caught2 = err; });
  h.callApi('checkin', { day: 'today', value: 1 }).catch(function(err) { caught3 = err; });
  assert.equal(checkinFetchCalls_(h).length, 1, 'only the first tap opens a connection; the rest are queued');

  deferred.fail(0);
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.ok(caught1, "the in-flight tap's own promise must reject when its request fails");
    assert.ok(caught2, 'a queued tap must reject together with the in-flight failure, not wait for its own retry');
    assert.ok(caught3, 'every queued tap must reject together, not just the most recent one');
    assert.equal(checkinFetchCalls_(h).length, 1, 'a failure must NOT auto-fire another request for the queued backlog');

    // The queue for this key must be fully cleared, not left retrying — a fresh tap after a
    // failure starts a brand new, independent attempt.
    var p4 = h.callApi('checkin', { day: 'today', value: 1 });
    assert.equal(checkinFetchCalls_(h).length, 2, 'a tap after a cleared failure must fire immediately, like a fresh burst');
    deferred.settle(1, 'k2');
    return p4;
  });
}

// ── F3Go30-n40u: background reconnect poll ──────────────────────────────────────────────────

function testPollSchedulesOnStart() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.startReconnectPoll_();
  assert.ok(h.isPolling_());
  assert.equal(h.timers.length, 1, 'starting the poll must schedule exactly one timer tick');
}

function testStartIsIdempotentWhileAlreadyPolling() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.startReconnectPoll_();
  h.startReconnectPoll_();
  assert.equal(h.timers.length, 1, 'a second start while already polling must not schedule a duplicate timer');
}

// AC: a successful poll clears the banner (via hideApiError_, exercised indirectly here through
// stopReconnectPoll_ + the reload button being hidden) and stops polling — no manual refresh.
function testSuccessfulPollStopsPolling() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return jsonResponse_({}); } });
  h.startReconnectPoll_();
  h.fireTimers();
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.equal(h.isPolling_(), false, 'polling must stop once a poll attempt succeeds');
    assert.equal(h.loadCalls.resendPendingCheckins_, 1, 'recovery resends the stored check-ins');
  });
}

// AC: a full-page reload is never triggered automatically — repaintCurrentView_'s loaders are
// exercised separately (testRepaintCurrentView*); here, verify the poll itself never calls
// location.reload or any load* stand-in directly except through the documented success path.
function testFailedPollReschedulesWithoutStopping() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.startReconnectPoll_();
  h.fireTimers();
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.ok(h.isPolling_(), 'a failed poll attempt must reschedule, not give up, before the attempt cap');
    assert.equal(h.pollAttempts_(), 1);
  });
}

// AC: background polling is bounded (attempt cap) so it can't run forever draining battery/data.
function testPollStopsAtAttemptCap() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.startReconnectPoll_();
  var settle = Promise.resolve();
  for (var i = 0; i < 30; i++) {
    settle = settle.then(function() {
      h.fireTimers();
      return new Promise(function(resolve) { setImmediate(resolve); });
    });
  }
  return settle.then(function() {
    assert.equal(h.isPolling_(), false, 'polling must stop once RECONNECT_POLL_MAX_ATTEMPTS_ is reached');
  });
}

// AC: reload is offered (button shown) only past the outage-duration threshold, never forced.
function testReloadButtonHiddenBeforeThreshold() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.startReconnectPoll_();
  h.fireTimers();
  return new Promise(function(resolve) { setImmediate(resolve); }).then(function() {
    assert.equal(h.el('apiErrorReloadBtn').hidden, true, 'the reload button must stay hidden before the duration threshold');
  });
}

function testStopPollHidesReloadButton() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.startReconnectPoll_();
  h.el('apiErrorReloadBtn').hidden = false; // simulate it having been offered
  h.stopReconnectPoll_();
  assert.equal(h.el('apiErrorReloadBtn').hidden, true);
  assert.equal(h.isPolling_(), false);
}

// ── F3Go30-n40u: repaintCurrentView_ read-vs-write scoping (extracted standalone) ───────────

function makeRepaintHarness_(state) {
  var src = readStaticPage_();
  var body = extractFunction_(src, 'repaintCurrentView_');
  var loadCalls = { loadDashboard_: 0, loadCalMonth_: 0, loadBonusList_: 0 };
  var factory = new Function(
    'state', 'loadDashboard_', 'loadCalMonth_', 'loadBonusList_', 'isoDate_',
    body + '\nreturn repaintCurrentView_;'
  );
  var repaint = factory(
    state,
    function() { loadCalls.loadDashboard_++; },
    function() { loadCalls.loadCalMonth_++; },
    function() { loadCalls.loadBonusList_++; },
    function(d) { return String(d); }
  );
  return { repaint: repaint, loadCalls: loadCalls };
}

function testRepaintReloadsDashboardWhenOnDashboardStep() {
  var h = makeRepaintHarness_({ currentStep: 'dashboard', viewDate: null });
  h.repaint();
  assert.equal(h.loadCalls.loadDashboard_, 1);
  assert.equal(h.loadCalls.loadCalMonth_, 0);
  assert.equal(h.loadCalls.loadBonusList_, 0);
}

function testRepaintReloadsBonusListWhenOnBonusStep() {
  var h = makeRepaintHarness_({ currentStep: 'bonus' });
  h.repaint();
  assert.equal(h.loadCalls.loadBonusList_, 1);
  assert.equal(h.loadCalls.loadDashboard_, 0);
}

function testRepaintReloadsCalendarWhenAdvancedGridOpen() {
  var h = makeRepaintHarness_({ currentStep: 'checkin', advancedOpen: true, calMonthKey: '2026-08', board: { '2026-08': {} } });
  h.repaint();
  assert.equal(h.loadCalls.loadCalMonth_, 1);
}

// AC: a write-shaped step (plain checkin, calendar not open) is never auto-resubmitted —
// repaintCurrentView_ must do nothing.
function testRepaintDoesNothingOnPlainCheckinStep() {
  var h = makeRepaintHarness_({ currentStep: 'checkin', advancedOpen: false });
  h.repaint();
  assert.equal(h.loadCalls.loadDashboard_, 0);
  assert.equal(h.loadCalls.loadCalMonth_, 0);
  assert.equal(h.loadCalls.loadBonusList_, 0);
}

function testRepaintDoesNothingOnIdentifyStep() {
  var h = makeRepaintHarness_({ currentStep: 'identify' });
  h.repaint();
  assert.equal(h.loadCalls.loadDashboard_, 0);
  assert.equal(h.loadCalls.loadCalMonth_, 0);
  assert.equal(h.loadCalls.loadBonusList_, 0);
}

// ── F3Go30-ga01: piggyback + ack + clientRequestId ──────────────────────────────────────────

// Excludes the echoKey baseline sample a successful round trip captures on its own (F3Go30-f1cr).
function queue_(h) { return JSON.parse(h.fakeLocalStorage.getItem('go30ClientTelemetryQueue:v1') || '[]').filter(function(r) { return r.kind !== 'echoKey'; }); }
function settle_() { return new Promise(function(resolve) { setImmediate(resolve); }); }

// AC1: every request except the standalone upload carries clientRequestId; records ride only
// when the queue is non-empty.
function testEveryRequestCarriesClientRequestIdAndTelemetryOnlyWhenQueued() {
  var h = makeReconnectHarness_({ fetchImpl: function(url, fetchOpts) { return ackingJsonResponse_(fetchOpts, {}); } });
  return h.callApi('identify', {}).then(function() {
    var first = h.fetchCalls[0].body;
    assert.ok(first.clientRequestId, 'clientRequestId on every request');
    assert.equal(first.telemetry, undefined, 'empty queue -> no telemetry field');
    h.captureClientTelemetry_('scorecardView', 'open');
    return h.callApi('dashboard', {});
  }).then(function() {
    var second = h.fetchCalls[1].body;
    assert.ok(second.clientRequestId && second.clientRequestId !== h.fetchCalls[0].body.clientRequestId);
    assert.ok(second.telemetry.records.some(function(r) { return r.action === 'open'; }), 'the queued record rides the next request');
    h.captureClientTelemetry_('scorecardView', 'tab');
    h.flushClientTelemetryQueue_();
    return settle_();
  }).then(function() {
    var upload = h.fetchCalls[2].body;
    assert.equal(upload.action, 'clientTelemetry');
    assert.equal(upload.clientRequestId, undefined, 'the standalone upload carries neither field');
    assert.equal(upload.telemetry, undefined);
  });
}

// AC1/AC2: errors first, then the rest newest-first, at most 5.
function testPiggybackSelectsErrorsFirstThenNewestFirstCappedAtFive() {
  var h = makeReconnectHarness_({ fetchImpl: function(url, fetchOpts) { return ackingJsonResponse_(fetchOpts, {}); } });
  ['a1', 'a2', 'a3', 'a4', 'a5'].forEach(function(a) { h.captureClientTelemetry_('scorecardView', a); });
  h.captureClientTelemetry_('error', 'e1', { errorText: 'x' });
  h.captureClientTelemetry_('scorecardView', 'a6');
  return h.callApi('identify', {}).then(function() {
    var actions = h.fetchCalls[0].body.telemetry.records.map(function(r) { return r.action; });
    assert.deepEqual(actions, ['e1', 'a6', 'a5', 'a4', 'a3']);
  });
}

// AC1: the ~2KB budget — an oversized record is skipped, smaller ones still ride.
function testPiggybackRespectsByteBudget() {
  var h = makeReconnectHarness_({ fetchImpl: function(url, fetchOpts) { return ackingJsonResponse_(fetchOpts, {}); } });
  h.captureClientTelemetry_('scorecardView', 'small1');
  h.captureClientTelemetry_('scorecardView', 'huge', { blob: new Array(3000).join('x') });
  h.captureClientTelemetry_('scorecardView', 'small2');
  return h.callApi('identify', {}).then(function() {
    var body = h.fetchCalls[0].body;
    assert.deepEqual(body.telemetry.records.map(function(r) { return r.action; }), ['small2', 'small1']);
    assert.ok(JSON.stringify(body.telemetry.records).length <= 2048);
    assert.deepEqual(queue_(h).map(function(r) { return r.action; }), ['huge'], 'only the acked records leave the queue');
  });
}

// AC3: only acked ids are dequeued; an ok:false response still acks.
function testOnlyAckedIdsAreDequeuedIncludingOnOkFalse() {
  var h = makeReconnectHarness_({
    fetchImpl: function(url, fetchOpts) {
      var carried = JSON.parse(fetchOpts.body).telemetry.records;
      return jsonResponse_({ ok: false, error: 'not_found', telemetryAck: [carried[0].id] });
    },
  });
  h.captureClientTelemetry_('scorecardView', 'older');
  h.captureClientTelemetry_('scorecardView', 'newer');
  return h.callApi('identify', {}).then(function() { assert.fail('ok:false must reject'); }, function() {
    assert.deepEqual(queue_(h).map(function(r) { return r.action; }), ['older'], 'newer (acked) removed, older (not acked) kept');
  });
}

// AC3/AC6: a transport failure acks nothing, and the thrown error carries the request's id so the
// error record can be joined to the server's doPost row.
function testTransportFailureKeepsRecordsAndStampsClientRequestId() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return transportRejection_(); } });
  h.captureClientTelemetry_('scorecardView', 'queued');
  return h.callApi('checkin', { day: 1 }).then(function() { assert.fail('must reject'); }, function(err) {
    var notLost = queue_(h).filter(function(r) { return r.kind !== 'lostResponse'; });
    assert.deepEqual(notLost.map(function(r) { return r.action; }), ['queued'], 'nothing acked on a transport failure');
    // F3Go30-5c2a.9 AC5: the failed attempt itself is recorded, joined by the request's id.
    var lost = queue_(h).filter(function(r) { return r.kind === 'lostResponse'; });
    assert.equal(lost.length, 1, 'one lostResponse record for the one failed write attempt');
    assert.equal(lost[0].clientRequestId, h.fetchCalls[0].body.clientRequestId);
    assert.equal(err.clientRequestId, h.fetchCalls[0].body.clientRequestId);
    h.captureClientError_('checkin', err);
    var rec = queue_(h).filter(function(r) { return r.kind === 'error'; })[0];
    assert.equal(rec.clientRequestId, h.fetchCalls[0].body.clientRequestId, 'AC6: error record carries the failed request id');
  });
}

// AC8: an old server (no telemetryAck in the response) -> fall back to the standalone upload.
function testOldServerWithoutAckFallsBackToStandaloneFlush() {
  var h = makeReconnectHarness_({ fetchImpl: function() { return jsonResponse_({}); } });
  h.captureClientTelemetry_('scorecardView', 'queued');
  return h.callApi('identify', {}).then(settle_).then(function() {
    var uploads = h.fetchCalls.filter(function(c) { return c.body.action === 'clientTelemetry'; });
    assert.equal(uploads.length, 1, 'old server: the standalone upload drains the queue');
    assert.equal(queue_(h).length, 0);
  });
}

// Concurrent requests don't both carry the same record.
function testConcurrentRequestsDoNotCarryTheSameRecords() {
  var h = makeReconnectHarness_({ fetchImpl: function(url, fetchOpts) { return ackingJsonResponse_(fetchOpts, {}); } });
  h.captureClientTelemetry_('scorecardView', 'only');
  return Promise.all([h.callApi('identify', {}), h.callApi('dashboard', {})]).then(function() {
    var carriers = h.fetchCalls.filter(function(c) { return c.body.telemetry; });
    assert.equal(carriers.length, 1);
  });
}

// AC9: the hide-time beacon sends newest-first.
function testHideBeaconSendsNewestFirst() {
  var h = makeReconnectHarness_();
  h.captureClientTelemetry_('scorecardView', 'first');
  h.captureClientTelemetry_('scorecardView', 'second');
  h.fireVisibilityHidden();
  return h.sendBeaconCalls[0].blob.text().then(function(text) {
    assert.deepEqual(JSON.parse(text).records.map(function(r) { return r.action; }), ['second', 'first']);
  });
}

// A caller-minted clientRequestId (pax-detail's F3Go30-ni6z capture) is used as-is.
function testCallerSuppliedClientRequestIdIsKept() {
  var h = makeReconnectHarness_({ fetchImpl: function(url, fetchOpts) { return ackingJsonResponse_(fetchOpts, {}); } });
  return h.callApi('paxGoals', { f3Name: 'X', clientRequestId: 'caller-id-1' }).then(function() {
    assert.equal(h.fetchCalls[0].body.clientRequestId, 'caller-id-1');
  });
}

function run() {
  const tests = [
    testCaptureClientErrorQueuesARecord,
    testCaptureIncludesKnownIdentity,
    testCaptureNeverThrowsWhenStorageUnavailable,
    testQueueIsBoundedByCount,
    testQueueIsBoundedByAge,
    testFlushUploadsQueuedRecordsAndClearsOnAck,
    testFlushKeepsQueueOnUploadFailure,
    testFlushDoesNotReturnAPromise,
    testExtractEchoKeyInfoParsesRedirectedUrlAndHashesKey,
    testExtractEchoKeyInfoIsStableForSameKeyDifferentForDifferentKey,
    testExtractEchoKeyInfoHandlesMissingUrlOrParamWithoutThrowing,
    testCaptureClientErrorIncludesRedirectFieldsFromErr,
    testCaptureClientErrorOmitsRedirectFieldsWhenErrHasNone,
    testHttpErrorResponseCarriesRedirectInfoOntoTheThrownError,
    testServerReportedErrorCarriesRedirectInfoOntoTheThrownError,
    testSuccessfulCallQueuesAnEchoKeySampleWithoutANewConnection,
    testRepeatedSameEchoKeyDoesNotQueueASecondSample,
    testChangedEchoKeyQueuesANewSample,
    testManySuccessfulCallsProduceFewerTelemetryUploadsThanCalls,
    testFlushOnHideUsesSendBeaconAndLeavesRecordQueuedUntilAcked,
    testFlushOnHideDoesNothingWhenQueueIsEmpty,
    testFlushOnPageHideAlsoUsesSendBeacon,
    testFlushOnHideFallsBackToCallApiWhenSendBeaconUnavailable,
    testFlushOnHideFallsBackToCallApiWhenBeaconIsRefused,
    testFlushOnHideNeverThrowsAndStaysFireAndForget,
    testReconnectPollSuccessStillFlushesQueuedTelemetry,
    testFetchAttemptMarksAbortedAtTimeoutWhenItsOwnTimeoutFires,
    testFetchAttemptDoesNotMarkAbortedAtTimeoutOnImmediateRejection,
    testCaptureClientErrorIncludesAbortTimingFieldsFromErr,
    testCaptureClientErrorDefaultsAbortTimingFieldsWhenAbsentFromErr,
    testCheckinCoalescesRapidTapsOnSameDayIntoAtMostTwoRequests,
    testCheckinDoesNotCoalesceAcrossDifferentDays,
    testCheckinGlobalConcurrencyCapQueuesAThirdDayBehindTwoAlreadyInFlight,
    testCheckinGlobalCapFailureReleasesTheSlotForTheNextQueuedDay,
    testCheckinFailureFailsWholeQueuedBacklogTogetherWithNoAutoRetry,
    testPollSchedulesOnStart,
    testStartIsIdempotentWhileAlreadyPolling,
    testSuccessfulPollStopsPolling,
    testFailedPollReschedulesWithoutStopping,
    testPollStopsAtAttemptCap,
    testReloadButtonHiddenBeforeThreshold,
    testStopPollHidesReloadButton,
    testRepaintReloadsDashboardWhenOnDashboardStep,
    testRepaintReloadsBonusListWhenOnBonusStep,
    testRepaintReloadsCalendarWhenAdvancedGridOpen,
    testRepaintDoesNothingOnPlainCheckinStep,
    testRepaintDoesNothingOnIdentifyStep,
    testEveryRequestCarriesClientRequestIdAndTelemetryOnlyWhenQueued,
    testPiggybackSelectsErrorsFirstThenNewestFirstCappedAtFive,
    testPiggybackRespectsByteBudget,
    testOnlyAckedIdsAreDequeuedIncludingOnOkFalse,
    testTransportFailureKeepsRecordsAndStampsClientRequestId,
    testOldServerWithoutAckFallsBackToStandaloneFlush,
    testConcurrentRequestsDoNotCarryTheSameRecords,
    testHideBeaconSendsNewestFirst,
    testCallerSuppliedClientRequestIdIsKept,
  ];
  return tests.reduce(function(chain, test) {
    return chain.then(function() {
      return Promise.resolve(test()).then(function() {
        console.log(`  ok - ${test.name}`);
      });
    });
  }, Promise.resolve()).then(function() {
    console.log('test_client_reconnect_telemetry.js: all tests passed');
  });
}

run().catch(function(err) {
  console.error(err);
  process.exit(1);
});
