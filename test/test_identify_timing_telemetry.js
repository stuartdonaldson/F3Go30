const assert = require('node:assert/strict');
const { readStaticPage_, extractFunction_ } = require('./helpers/staticPageExtract');

// F3Go30-0vzq: identifyTiming / calAwaitingLists client telemetry. Real functions extracted from
// index.html with a stub captureClientTelemetry_; prune is the real queue pruner.

const src = readStaticPage_();
function block_(a, b) {
  const s = src.indexOf(a), e = src.indexOf(b);
  assert.ok(s !== -1 && e > s, 'markers not found: ' + a);
  return src.slice(s, e);
}

function harness_(now) {
  const records = [];
  const clock = { t: now || 1000 };
  const body =
    block_('  // F3Go30-0vzq: identify timing', '  /** F3Go30-ga01: picks the records') +
    '\nreturn { captureIdentifyTiming_, noteCalAwaitingLists_, noteMonthListsKnown_ };';
  const fns = new Function('captureClientTelemetry_', 'Date', body)(
    function(kind, action, extra) { records.push({ kind, action, extra }); },
    { now: function() { return clock.t; } });
  return { fns, records, clock };
}

// AC1: identifyTiming record, fields under ctx
{
  const h = harness_(5000);
  h.fns.captureIdentifyTiming_(4000, { matched: true }, true);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].kind, 'identifyTiming');
  assert.equal(h.records[0].action, 'identify');
  assert.deepEqual(h.records[0].extra.ctx, { issuedTs: 4000, receivedTs: 5000, paintedFromSnapshot: true, matched: true });
}
// failure path: no response -> receivedTs null, matched false
{
  const h = harness_(5000);
  h.fns.captureIdentifyTiming_(4000, null, false);
  assert.deepEqual(h.records[0].extra.ctx, { issuedTs: 4000, receivedTs: null, paintedFromSnapshot: false, matched: false });
}
// telemetry failure never throws
{
  const fns = new Function('captureClientTelemetry_', 'Date',
    block_('  // F3Go30-0vzq: identify timing', '  /** F3Go30-ga01: picks the records') + '\nreturn { captureIdentifyTiming_ };')(
    function() { throw new Error('boom'); }, { now: function() { return 1; } });
  fns.captureIdentifyTiming_(0, {}, false);
}
// AC2: calAwaitingLists once per launch with sinceLaunchMs; waitedMs on arrival
{
  const h = harness_(1000); // launch at 1000
  h.clock.t = 1700;
  h.fns.noteCalAwaitingLists_();
  h.clock.t = 1800;
  h.fns.noteCalAwaitingLists_(); // second render: no second record
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].kind, 'calAwaitingLists');
  assert.deepEqual(h.records[0].extra.ctx, { sinceLaunchMs: 700 });
  h.clock.t = 2500;
  h.fns.noteMonthListsKnown_();
  assert.equal(h.records.length, 2);
  assert.deepEqual(h.records[1].extra.ctx, { waitedMs: 800 });
  h.fns.noteMonthListsKnown_(); // only once
  assert.equal(h.records.length, 2);
}
// lists known without ever awaiting: nothing recorded
{
  const h = harness_(1000);
  h.fns.noteMonthListsKnown_();
  assert.equal(h.records.length, 0);
}

// AC4: new kinds never displace errors
{
  const body = block_('  var CLIENT_TELEMETRY_QUEUE_KEY_', '  /** Captures one client-observed telemetry record');
  const prune = new Function('Date', body.replace(/function (loadClientTelemetryQueue_|saveClientTelemetryQueue_)[\s\S]*?\n  \}\n/g, '') +
    '\nreturn pruneClientTelemetryQueue_;')(Date);
  const nowIso = new Date().toISOString();
  const list = [];
  for (let i = 0; i < 5; i++) list.push({ id: 'e' + i, ts: nowIso, kind: 'error' });
  for (let i = 0; i < 20; i++) list.push({ id: 't' + i, ts: nowIso, kind: i % 2 ? 'identifyTiming' : 'calAwaitingLists' });
  for (let i = 0; i < 10; i++) list.push({ id: 'x' + i, ts: nowIso, kind: 'echoKey' });
  const out = prune(list);
  assert.ok(out.length <= 25);
  assert.equal(out.filter(r => r.kind === 'error').length, 5, 'errors survive');
}

// wiring: both identify paths stamp issuedTs and call the helper
assert.ok((src.match(/captureIdentifyTiming_\(/g) || []).length >= 5, 'helper wired at token + manual paths');
assert.ok(/noteCalAwaitingLists_\(\);/.test(extractFunction_(src, 'renderCalAwaitingLists_')));
assert.ok(/noteMonthListsKnown_\(\);/.test(src.slice(src.indexOf('applyMonthListsFromIdentify_(res);'), src.indexOf('applyMonthListsFromIdentify_(res);') + 160)));
console.log('test_identify_timing_telemetry: ok');
