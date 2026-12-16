const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { installGasEnv_ } = require('./helpers/gasEnv.js');

// PROD hotfix 2.6.12 (F3Go30-5c2a.11): a signup save the client retries after a lost response must
// not run twice. withSignupSaveReplayCache_ keys on the client-minted clientRequestId; a replay
// returns the original result and never re-runs handleSignupSave_ (which sends the confirmation
// email). Request/response shape is unchanged; a request without a clientRequestId (an installed
// pre-hotfix client) bypasses the cache entirely.

const env = installGasEnv_({ cache: true, logger: true });
const { withSignupSaveReplayCache_ } = (function() {
  const m = require('../script/signupWebapp.js');
  return { withSignupSaveReplayCache_: m.withSignupSaveReplayCache_ };
})();

describe('withSignupSaveReplayCache_', function() {
  it('runs once and returns the cached original result for a replayed clientRequestId', function() {
    let runs = 0;
    const run = function() { runs++; return { ok: true, savedMonth: 'December 2026', n: runs }; };
    const a = withSignupSaveReplayCache_({ clientRequestId: 'req-1' }, run);
    const b = withSignupSaveReplayCache_({ clientRequestId: 'req-1' }, run);
    assert.equal(runs, 1);
    assert.deepEqual(b, a);
  });

  it('different ids each run', function() {
    let runs = 0;
    const run = function() { runs++; return { ok: true }; };
    withSignupSaveReplayCache_({ clientRequestId: 'req-a' }, run);
    withSignupSaveReplayCache_({ clientRequestId: 'req-b' }, run);
    assert.equal(runs, 2);
  });

  it('no clientRequestId (old client) always runs and caches nothing', function() {
    let runs = 0;
    const run = function() { runs++; return { ok: true }; };
    const before = Object.keys(env.cache._store).length;
    withSignupSaveReplayCache_({}, run);
    withSignupSaveReplayCache_({}, run);
    assert.equal(runs, 2);
    assert.equal(Object.keys(env.cache._store).length, before);
  });

  it('a failed result (ok:false) is not cached, so a retry runs again', function() {
    let runs = 0;
    const run = function() { runs++; return { ok: false, error: 'invalid_target_month' }; };
    withSignupSaveReplayCache_({ clientRequestId: 'req-f' }, run);
    withSignupSaveReplayCache_({ clientRequestId: 'req-f' }, run);
    assert.equal(runs, 2);
  });

  it('a throw clears the in-progress marker and rethrows', function() {
    let runs = 0;
    assert.throws(function() {
      withSignupSaveReplayCache_({ clientRequestId: 'req-t' }, function() { runs++; throw new Error('boom'); });
    }, /boom/);
    withSignupSaveReplayCache_({ clientRequestId: 'req-t' }, function() { runs++; return { ok: true }; });
    assert.equal(runs, 2);
  });

  it('a replay that arrives while the original is still running does not run a second save', function() {
    let runs = 0;
    let inner;
    const outer = withSignupSaveReplayCache_({ clientRequestId: 'req-p' }, function() {
      runs++;
      inner = withSignupSaveReplayCache_({ clientRequestId: 'req-p' }, function() { runs++; return { ok: true }; });
      return { ok: true };
    });
    assert.equal(runs, 1);
    assert.deepEqual(inner, { ok: false, error: 'save_in_progress' });
    assert.equal(outer.ok, true);
  });

  it('a cache outage degrades to running the save', function() {
    const saved = global.CacheService;
    global.CacheService = { getScriptCache: function() { throw new Error('cache down'); } };
    let runs = 0;
    const r = withSignupSaveReplayCache_({ clientRequestId: 'req-x' }, function() { runs++; return { ok: true }; });
    global.CacheService = saved;
    assert.equal(runs, 1);
    assert.equal(r.ok, true);
  });
});
