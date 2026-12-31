/**
 * F3Go30-n2yi: the trigger sync and its callers against a fake Apps Script project that enforces
 * the real 20-trigger cap.
 */
const assert = require('node:assert/strict');

const {
  syncTrackerTriggers_,
  syncTrackerTriggersBestEffort_,
  MAX_EDIT_TRIGGERS_
} = require('../script/TrackerTriggerLifecycle.js');
const { copyTemplateToNewEnvironment_, teardownNamespaceEnvironment_ } = require('../script/CopyTemplate.js');

const TODAY = new Date('2026-07-17T00:00:00');
const TRACKER_HEADERS = ['SheetId', 'StartDate', 'SpreadsheetName'];
const NS_HEADERS = ['NameSpace', 'TemplateId', 'Kind'];

var triggers, spreadsheets, trashed, logs, created, createError, onLock;

function trigger_(handler, sourceId) {
  return { getHandlerFunction: () => handler, getTriggerSourceId: () => sourceId };
}

function sheet_(values) {
  return {
    getDataRange: () => ({ getValues: () => values.map((r) => r.slice()) }),
    deleteRow: (n) => { values.splice(n - 1, 1); }
  };
}

/** A spreadsheet with a TrackerDB of [sheetId, 'YYYY-MM'] pairs and an optional NamespaceDB. */
function spreadsheet_(id, trackers, namespaces) {
  const sheets = {
    TrackerDB: sheet_([TRACKER_HEADERS].concat((trackers || []).map(
      ([sheetId, month]) => [sheetId, new Date(month + '-01T00:00:00'), 'Go30 ' + sheetId]))),
    NamespaceDB: sheet_([NS_HEADERS].concat(namespaces || []))
  };
  const ss = { getId: () => id, getSheetByName: (name) => sheets[name] || null };
  spreadsheets[id] = ss;
  return ss;
}

/** Resets the fake project; returns the bound spreadsheet. */
function world_(trackers, namespaces) {
  triggers = []; spreadsheets = {}; trashed = {}; logs = []; created = 0; createError = null; onLock = null;
  const bound = spreadsheet_('template', trackers, namespaces);
  global.GasLogger = { log: (tag, data) => logs.push({ tag, data }), logError: () => {} };
  global.SpreadsheetApp = {
    getActiveSpreadsheet: () => bound,
    openById: (id) => spreadsheets[id] || { getId: () => id, getSheetByName: () => null }
  };
  global.DriveApp = { getFileById: (id) => ({ isTrashed: () => !!trashed[id] }) };
  global.LockService = {
    getScriptLock: () => ({
      waitLock: () => { const run = onLock; onLock = null; if (run) run(); },
      releaseLock: () => {}
    })
  };
  global.Session = { getScriptTimeZone: () => 'America/Los_Angeles' };
  global.ScriptApp = {
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger: (t) => { triggers.splice(triggers.indexOf(t), 1); },
    newTrigger: (handler) => ({
      timeBased: () => {
        const builder = {};
        ['everyDays', 'inTimezone', 'atHour', 'nearMinute'].forEach((name) => { builder[name] = () => builder; });
        builder.create = () => {
          if (triggers.length >= 20) throw new Error('This script has too many triggers.');
          triggers.push(trigger_(handler, null));
        };
        return builder;
      },
      forSpreadsheet: (ss) => ({
        onEdit: () => ({
          create: () => {
            if (createError) throw new Error(createError);
            if (triggers.length >= 20) throw new Error('This script has too many triggers.');
            if (handler === 'handleTrackerEdit_') created++;
            triggers.push(trigger_(handler, ss.getId()));
          }
        })
      })
    })
  };
  return bound;
}

const editSources_ = () => triggers.filter((t) => t.getHandlerFunction() === 'handleTrackerEdit_')
  .map((t) => t.getTriggerSourceId()).sort();

// Smoke namespaces get none; demo namespaces do; strays and duplicates go.
(function() {
  const bound = world_([['cur', '2026-07'], ['old', '2026-01']],
    [['smoke-1', 'tmpl-smoke', 'smoke'], ['demo-1', 'tmpl-demo', 'demo']]);
  spreadsheet_('tmpl-smoke', [['smoke-copy', '2026-07']]);
  spreadsheet_('tmpl-demo', [['demo-copy', '2026-07']]);
  triggers = ['smoke-copy', 'unregistered', 'old', 'cur', 'cur'].map((id) => trigger_('handleTrackerEdit_', id));
  triggers.push(trigger_('handleFormSubmit_', 'cur'), trigger_('sendNagEmail', null));

  const result = syncTrackerTriggers_(bound, TODAY);

  assert.deepEqual(editSources_(), ['cur', 'demo-copy']);
  assert.equal(triggers.filter((t) => t.getHandlerFunction() === 'sendNagEmail').length, 1, 'fixed triggers untouched');
  assert.equal(result.removed, 5);
  assert.equal(result.backfilledCount, 1);
  assert.equal(result.formSubmitTriggersRemoved, 1);
  assert.equal(result.triggerCount, triggers.length);
  assert.deepEqual(result.overLimit, []);
})();

// At the 20 cap: stale triggers are deleted before anything is created.
(function() {
  const bound = world_([['cur', '2026-07'], ['next', '2026-08']]);
  for (let i = 0; i < 20; i++) triggers.push(trigger_('handleTrackerEdit_', 'stray' + i));

  const result = syncTrackerTriggers_(bound, TODAY);

  assert.deepEqual(editSources_(), ['cur', 'next']);
  assert.equal(result.backfilledCount, 2);
  assert.ok(result.triggerCount < 20);
})();

// Trigger creation failing never throws to the caller.
(function() {
  world_([['cur', '2026-07']]);
  createError = 'This script has too many triggers.';
  const result = syncTrackerTriggers_(global.SpreadsheetApp.getActiveSpreadsheet(), TODAY);
  assert.equal(result.backfilledCount, 0);
  assert.equal(result.detail[0].action, 'backfill_failed');

  global.ScriptApp.getProjectTriggers = () => { throw new Error('service down'); };
  syncTrackerTriggersBestEffort_(TODAY);
  assert.equal(logs[logs.length - 1].tag, 'syncTrackerTriggersBestEffort_.failed');
})();

// A second sync running while the first waits for the lock: no duplicates, never over the limit.
(function() {
  const trackers = [];
  for (let i = 0; i < 15; i++) trackers.push(['t' + i, '2026-07']);
  const bound = world_(trackers);
  onLock = () => syncTrackerTriggers_(bound, TODAY);

  const result = syncTrackerTriggers_(bound, TODAY);

  assert.equal(editSources_().length, MAX_EDIT_TRIGGERS_);
  assert.equal(new Set(editSources_()).size, MAX_EDIT_TRIGGERS_);
  assert.equal(created, MAX_EDIT_TRIGGERS_);
  assert.equal(result.overLimit.length, 3);
})();

// An empty bound TrackerDB deletes and creates no per-tracker trigger.
(function() {
  const bound = world_([], [['demo-1', 'tmpl-demo', 'demo']]);
  spreadsheet_('tmpl-demo', [['demo-copy', '2026-07']]);
  triggers = [trigger_('handleTrackerEdit_', 'cur'), trigger_('handleFormSubmit_', 'cur')];

  const result = syncTrackerTriggers_(bound, TODAY);

  assert.equal(result.skipped, 'empty_trackerdb');
  assert.deepEqual(editSources_(), ['cur']);
  assert.equal(triggers.filter((t) => t.getHandlerFunction() === 'handleFormSubmit_').length, 1);
  assert.equal(created, 0);
})();

// Teardown removes the triggers on the namespace's trackers.
(function() {
  const current = new Date();
  const month = current.getFullYear() + '-' + String(current.getMonth() + 1).padStart(2, '0');
  world_([['cur', month]], [['demo-1', 'tmpl-demo', 'demo']]);
  spreadsheet_('tmpl-demo', [['demo-copy', month]]);
  triggers = [trigger_('handleTrackerEdit_', 'cur'), trigger_('handleTrackerEdit_', 'demo-copy')];

  teardownNamespaceEnvironment_('demo-1', false);

  assert.deepEqual(editSources_(), ['cur']);
})();

// A copy that fails partway, before registration, leaves no trigger.
(function() {
  world_([]);
  spreadsheet_('source', [['a', '2026-07'], ['b', '2026-06']]);
  const configSheet = {
    getDataRange: () => ({ getValues: () => [['Key', 'Value']] }),
    getRange: () => ({ setValue: () => {}, setValues: () => {} }),
    appendRow: () => {},
    getLastRow: () => 1
  };
  spreadsheet_('new-template').getSheetByName = () => configSheet;
  let trackerCopies = 0;
  const folder = { getId: () => 'folder', getUrl: () => 'url' };
  global.DriveApp.getFileById = (id) => ({
    getParents: () => ({ hasNext: () => true, next: () => ({ createFolder: () => folder }) }),
    makeCopy: () => {
      if (id !== 'source' && ++trackerCopies === 2) throw new Error('Server error');
      return { getId: () => (id === 'source' ? 'new-template' : 'copy-' + id), getName: () => id, getUrl: () => 'url' };
    }
  });

  assert.throws(() => copyTemplateToNewEnvironment_('smoke-x', 'source', 3, 'smoke'), /Server error/);
  assert.equal(trackerCopies, 2, 'the failure happens after one tracker was copied');
  assert.equal(triggers.length, 0);
})();

// F3Go30-30gp: the sync installs the two nightly cleanups once each, never for an empty TrackerDB.
(function() {
  const count = (handler) => triggers.filter((t) => t.getHandlerFunction() === handler).length;
  const bound = world_([['cur', '2026-07']]);
  syncTrackerTriggers_(bound, TODAY);
  const second = syncTrackerTriggers_(bound, TODAY);
  assert.equal(count('cleanupStaleCheckinSessions'), 1);
  assert.equal(count('purgeStalePaxCache'), 1);
  assert.equal(second.triggerCount, 4); // edit, TeamDB, two cleanups

  syncTrackerTriggers_(world_([]), TODAY);
  assert.equal(count('cleanupStaleCheckinSessions') + count('purgeStalePaxCache'), 0);
})();

console.log('test_tracker_trigger_sync.js: all assertions passed');
