/*
 * ClientTelemetryLog.js
 *
 * Server-side receiver for the static page's client telemetry pipeline (F3Go30-xyri: captured
 * client errors/crashes; F3Go30-n40u: background reconnect-poll attempts/outcomes feed the same
 * stream — see static-pages/src/index.html's captureClientTelemetry_/flushClientTelemetryQueue_).
 *
 * Dedupes by the client-minted record id so a client that retries an upload before getting an
 * ack doesn't produce duplicate Axiom rows, then logs each not-yet-seen record via GasLogger — same
 * sink as every other server-side event, tagged 'clientTelemetry' so it's queryable/aggregable
 * separately from normal request logs (F3Go30-xyri AC).
 *
 * F3Go30-ga01: records normally ride piggyback on ordinary requests (payload.telemetry.records)
 * and every response carrying them returns telemetryAck: [ids], so the client dequeues on ack.
 * With acks, re-sends are rare and short-lived, so the dedupe store is CacheService per-id keys
 * (TTL 6h, the CacheService cap). The earlier whole-blob Script Property ({id: ts}, 2-day window)
 * was read-modify-written per request, so concurrent requests raced it and duplicates got through.
 * The generic loadDedupeSeenIds_/saveDedupeSeenIds_ store below stays for siteFeedback.js.
 *
 * F3Go30-5c2a.16: the 6h cache window is far shorter than the client queue's 7-day record life
 * (CLIENT_TELEMETRY_QUEUE_MAX_AGE_MS_), and ~95% of the duplicate PROD rows arrived 6h-7d after the
 * first. So the cache is only the fast path; a second store keeps ids for
 * CLIENT_TELEMETRY_LONG_DEDUPE_DAYS_. It is PropertiesService.getUserProperties(), sharded
 * by id into CLIENT_TELEMETRY_LONG_SHARDS_ property values of {idPrefix: isoMinute} (under the 9KB
 * value cap; ~350 ids/day => ~4KB each). It deliberately is NOT ScriptProperties: that store is read
 * whole by getScriptPropertiesSnapshot_ on every request, so ~100KB of dedupe ids there would tax
 * every dashboard load. Writes are read-modify-write and may race; a lost write only lets one
 * duplicate through, same best-effort contract as the cache.
 */

var CLIENT_TELEMETRY_DEDUPE_TTL_SECONDS_ = 6 * 60 * 60;
var CLIENT_TELEMETRY_DEDUPE_KEY_PREFIX_ = 'ctlSeen:';
var CLIENT_TELEMETRY_LONG_DEDUPE_DAYS_ = 8;   // client queue keeps records 7 days; +1 day margin
var CLIENT_TELEMETRY_LONG_SHARDS_ = 32;
var CLIENT_TELEMETRY_LONG_PREFIX_ = 'ctlSeenLong:';
var CLIENT_TELEMETRY_LONG_ID_CHARS_ = 16;      // 13 hex digits of a UUID: collisions negligible at ~3k ids
var CLIENT_TELEMETRY_LONG_MAX_CHARS_ = 8500;   // PropertiesService value cap is 9KB
var CLIENT_TELEMETRY_BATCH_MAX_ = 25; // defensive cap independent of the client's own queue cap

var gasRequire_ = (typeof require === 'function') ? require('./GasRequire.js').gasRequire_ : globalThis.gasRequire_;
var clientTelemetryGasLoggerModule_ = gasRequire_('./GasLogger.js', ['maskPiiForLog_']);
var maskPiiForLog_ctl_ = clientTelemetryGasLoggerModule_.maskPiiForLog_;

/**
 * Generic PropertiesService-backed "seen id" dedupe store — {id: isoTimestamp} JSON blob under a
 * caller-chosen property key, pruned to a caller-chosen window on every write so it can't grow
 * without bound. Extracted (F3Go30-5c2a.3) from what was originally this file's private
 * client-telemetry-only helpers, so a second call site (handleSiteFeedback_,
 * dashboardWebapp.js) doesn't hand-roll a second dedupe store — same file header reasoning for
 * PropertiesService over CacheService (6h TTL cap) applies to any caller.
 */
function loadDedupeSeenIds_(propertyKey, props) {
  try {
    var raw = (props || PropertiesService.getScriptProperties()).getProperty(propertyKey);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

// F3Go30-h4xt: script-properties writes go through ScriptProperties.js's invalidating facade, so
// the per-execution whole-store memo (getScriptPropertiesSnapshot_) can never serve a value this
// same execution has already overwritten. Resolved lazily inside the accessor because in GAS
// these are plain globals whose defining file may evaluate after this one.
var scriptPropertiesModule_ctl_ = (typeof require === 'function') ? require('./ScriptProperties.js') : null;
function scriptProps_ctl_() {
  return scriptPropertiesModule_ctl_ ? scriptPropertiesModule_ctl_.scriptPropertiesStore_() : scriptPropertiesStore_();
}

function saveDedupeSeenIds_(propertyKey, map, props) {
  try {
    (props || scriptProps_ctl_()).setProperty(propertyKey, JSON.stringify(map));
  } catch (e) { /* best-effort — a lost write only costs one dedupe window's worth of re-processing */ }
}

/** Drops entries older than windowDays. Pure (no PropertiesService access) so it's unit-testable
 * without a GAS stub. */
function pruneDedupeSeenIds_(map, windowDays, nowMs) {
  var cutoff = (nowMs || Date.now()) - windowDays * 24 * 60 * 60 * 1000;
  var pruned = {};
  Object.keys(map || {}).forEach(function(id) {
    var ts = Date.parse(map[id]);
    if (!isNaN(ts) && ts >= cutoff) pruned[id] = map[id];
  });
  return pruned;
}

function clientTelemetryDedupeKey_(id) {
  return CLIENT_TELEMETRY_DEDUPE_KEY_PREFIX_ + String(id).slice(0, 200); // CacheService keys cap at 250 chars
}

function clientTelemetryLongId_(id) { return String(id).slice(0, CLIENT_TELEMETRY_LONG_ID_CHARS_); }

function clientTelemetryLongShardKey_(longId) {
  var h = 0;
  for (var i = 0; i < longId.length; i++) h = (h * 31 + longId.charCodeAt(i)) % 1000003;
  return CLIENT_TELEMETRY_LONG_PREFIX_ + (h % CLIENT_TELEMETRY_LONG_SHARDS_);
}

/** Loads each touched shard (pruned to the window) for these ids: {shardKey: {longId: iso}}. */
function loadClientTelemetryLongShards_(props, ids, nowMs) {
  var shards = {};
  ids.forEach(function(id) {
    var key = clientTelemetryLongShardKey_(clientTelemetryLongId_(id));
    if (!shards[key]) shards[key] = pruneDedupeSeenIds_(loadDedupeSeenIds_(key, props), CLIENT_TELEMETRY_LONG_DEDUPE_DAYS_, nowMs);
  });
  return shards;
}

/** Drops the oldest entries until the serialized shard fits one property value. */
function capClientTelemetryShard_(map) {
  var ids = Object.keys(map);
  if (JSON.stringify(map).length <= CLIENT_TELEMETRY_LONG_MAX_CHARS_) return map;
  ids.sort(function(a, b) { return Date.parse(map[a]) - Date.parse(map[b]); });
  var out = Object.assign({}, map);
  while (ids.length && JSON.stringify(out).length > CLIENT_TELEMETRY_LONG_MAX_CHARS_) delete out[ids.shift()];
  return out;
}

/**
 * Logs each not-yet-seen record via GasLogger, skipping (not erroring on) records already seen
 * within the dedupe TTL or missing an id — a client-supplied batch is untrusted input, not a
 * contract the server can enforce shape on. A CacheService failure degrades to "no dedupe", never
 * to dropping records.
 * @param {Array<Object>} records - Client-captured telemetry records (F3Go30-xyri shape: id, ts,
 *   kind, action, ...).
 * @param {Object=} context - Extra fields stamped on every logged row (e.g. { ns: payload.ns }).
 * @returns {{logged: number, skipped: number, ackIds: Array<string>}} ackIds: every id logged now
 *   or already seen — what the client may dequeue.
 */
function handleClientTelemetryBatch_(records, context) {
  var list = Array.isArray(records) ? records.slice(0, CLIENT_TELEMETRY_BATCH_MAX_) : [];
  var cache = null;
  var seen = {};
  try {
    cache = CacheService.getScriptCache();
    var keys = list.filter(function(rec) { return rec && rec.id; }).map(function(rec) { return clientTelemetryDedupeKey_(rec.id); });
    seen = (keys.length && cache.getAll(keys)) || {};
  } catch (e) { cache = null; seen = {}; }
  // Long-window store: consulted only for ids the cache did not already vouch for.
  var nowMs = Date.now();
  var longProps = null, shards = {};
  try {
    longProps = PropertiesService.getUserProperties();
    var uncached = list.filter(function(rec) { return rec && rec.id && !seen[clientTelemetryDedupeKey_(rec.id)]; });
    if (uncached.length) shards = loadClientTelemetryLongShards_(longProps, uncached.map(function(r) { return r.id; }), nowMs);
  } catch (e) { longProps = null; shards = {}; }
  var touchedShards = {};
  var nowIso = new Date(nowMs).toISOString().slice(0, 16) + 'Z';   // minute precision keeps entries short
  var logged = 0, skipped = 0;
  var ackIds = [];
  var toPut = {};
  list.forEach(function(rec) {
    if (!rec || !rec.id) { skipped++; return; }
    var key = clientTelemetryDedupeKey_(rec.id);
    var longId = clientTelemetryLongId_(rec.id);
    var shardKey = clientTelemetryLongShardKey_(longId);
    var shard = shards[shardKey];
    if (seen[key] || toPut[key] || (shard && shard[longId])) { skipped++; ackIds.push(String(rec.id)); return; }
    var data = Object.assign({}, rec, context || {});
    // PAX identity: mask like every other GasLogger entry (file header PII rule) — f3Name is the
    // one PII-shaped field a captured record can carry (F3Go30-xyri addendum #2).
    if (data.f3Name && maskPiiForLog_ctl_) data.f3Name = maskPiiForLog_ctl_(data.f3Name);
    GasLogger.log('clientTelemetry', data);
    toPut[key] = '1';
    if (longProps && shard) { shard[longId] = nowIso; touchedShards[shardKey] = true; }
    ackIds.push(String(rec.id));
    logged++;
  });
  if (cache && Object.keys(toPut).length) {
    try { cache.putAll(toPut, CLIENT_TELEMETRY_DEDUPE_TTL_SECONDS_); } catch (e) { /* best-effort: costs one re-log at most */ }
  }
  if (longProps) {
    Object.keys(touchedShards).forEach(function(k) { saveDedupeSeenIds_(k, capClientTelemetryShard_(shards[k]), longProps); });
  }
  return { logged: logged, skipped: skipped, ackIds: ackIds };
}

/** Handler for the `clientTelemetry` action (handleCheckinPost_'s dispatcher). */
function handleClientTelemetryPost_(payload) {
  var result = handleClientTelemetryBatch_(payload && payload.records, { ns: (payload && payload.ns) || '' });
  return { ok: true, logged: result.logged, skipped: result.skipped, telemetryAck: result.ackIds };
}

/**
 * F3Go30-ga01: logs the telemetry records a normal request carried piggyback
 * (payload.telemetry.records) and returns the ids to ack, or null when the request carried none
 * (and for the clientTelemetry action itself, which carries its records at top level). Never
 * throws: a telemetry failure must not affect the action — it acks nothing ([]) so the records
 * ride the next request.
 */
function logPiggybackedClientTelemetry_(payload) {
  var records = payload && payload.action !== 'clientTelemetry' && payload.telemetry && payload.telemetry.records;
  if (!Array.isArray(records) || !records.length) return null;
  try {
    return handleClientTelemetryBatch_(records, {
      ns: payload.ns || '', carrierAction: payload.action || '', carrierRequestId: payload.clientRequestId || '',
    }).ackIds;
  } catch (e) {
    return [];
  }
}

/** Merges telemetryAck into a JSON response object (ok:true or ok:false alike) when non-null. */
function attachTelemetryAck_(response, ackIds) {
  if (!ackIds || !response || typeof response !== 'object') return response;
  return Object.assign({}, response, { telemetryAck: ackIds });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    loadDedupeSeenIds_: loadDedupeSeenIds_,
    saveDedupeSeenIds_: saveDedupeSeenIds_,
    pruneDedupeSeenIds_: pruneDedupeSeenIds_,
    handleClientTelemetryBatch_: handleClientTelemetryBatch_,
    handleClientTelemetryPost_: handleClientTelemetryPost_,
    logPiggybackedClientTelemetry_: logPiggybackedClientTelemetry_,
    attachTelemetryAck_: attachTelemetryAck_
  };
}
