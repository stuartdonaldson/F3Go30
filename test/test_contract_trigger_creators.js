/**
 * F3Go30-n2yi: the 20-triggers-per-script cap holds only while every trigger creator is accounted
 * for. A new ScriptApp.newTrigger( or a second caller of setupTrackerEditTrigger_ fails here.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { MAX_EDIT_TRIGGERS_ } = require('../script/TrackerTriggerLifecycle.js');

const SCRIPT_DIR = path.join(__dirname, '..', 'script');
const sources = fs.readdirSync(SCRIPT_DIR).filter((f) => f.endsWith('.js'))
  .map((file) => ({ file, code: fs.readFileSync(path.join(SCRIPT_DIR, file), 'utf8') }));
const count_ = (code, pattern) => (code.match(pattern) || []).length;
const filesWith_ = (pattern) => sources
  .flatMap((s) => Array(count_(s.code, pattern)).fill(s.file)).sort();

// TrackerEditTrigger.js is the per-tracker creator; the rest are one fixed trigger each.
const PER_TRACKER = ['TrackerEditTrigger.js'];
const FIXED = ['CheckinSessions.js', 'CreateNewTracker.js', 'PaxCache.js', 'markMinusOne.js', 'nag.js', 'teamDbEditTrigger.js'];

assert.deepEqual(filesWith_(/ScriptApp\.newTrigger\(/g), PER_TRACKER.concat(FIXED).sort());
assert.ok(MAX_EDIT_TRIGGERS_ + FIXED.length <= 20, 'edit-trigger limit plus fixed triggers fits the cap');

// Only the sync calls the per-tracker creator (by its own name or an alias).
assert.deepEqual(
  sources.filter((s) => s.file !== 'TrackerEditTrigger.js' && /setupTrackerEditTrigger_/.test(s.code)).map((s) => s.file),
  ['TrackerTriggerLifecycle.js']);

// The callers that must run the sync do.
['CopyTemplate.js', 'CreateNewTracker.js', 'markMinusOne.js'].forEach((file) => {
  assert.match(sources.find((s) => s.file === file).code, /syncTrackerTriggersBestEffort_(_)?\(/i, file);
});

console.log('test_contract_trigger_creators.js: all assertions passed');
