/**
 * Tracker trigger lifecycle (F3Go30-440b.5, F3Go30-n2yi) — syncTrackerTriggers_ is the ONLY creator
 * of per-tracker onEdit triggers (handleTrackerEdit_) and the only sweep. It does not react to
 * listed rows; it makes the project's triggers match a desired set:
 *
 *  - rows of the bound (Template) TrackerDB, then of registered namespaces whose Kind is not
 *    'smoke' (nothing edits a smoke copy by hand, and a script write never fires onEdit);
 *  - StartDate in the previous, current or next month, not "(Expired)"/"(Smoke)", not trashed;
 *  - at most MAX_EDIT_TRIGGERS_, bound trackers first, because Apps Script allows 20 triggers per
 *    user per script and the fixed (clock + TeamDB) triggers need the rest.
 *
 * Every other per-tracker trigger is deleted (aged out, trashed, gone, unregistered, smoke,
 * duplicate, retired form-submit), before anything missing is created. So no leak path survives
 * the next sync, whether or not the teardown that should have cleared it ran.
 *
 * Callers (all through syncTrackerTriggersBestEffort_, except the admin action): tracker creation,
 * namespace copy and teardown, the nightly −1 run, and every deploy (manage-deployments.js).
 * Always run against the bound spreadsheet: a namespace-scoped run would delete the real triggers.
 *
 * planDesiredEditTriggers_ is the pure decision function (unit-tested).
 */

var gasRequire_ = (typeof require === 'function') ? require('./GasRequire.js').gasRequire_ : globalThis.gasRequire_;
var trackerTriggerLifecycleEditModule_ = gasRequire_('./TrackerEditTrigger.js', ['setupTrackerEditTrigger_']);
var ttlSetupTrackerEditTrigger_ = trackerTriggerLifecycleEditModule_.setupTrackerEditTrigger_;

var trackerTriggerLifecycleTeamDbModule_ = gasRequire_('./teamDbEditTrigger.js', ['ensureTeamDbEditTrigger_']);
var ttlEnsureTeamDbEditTrigger_ = trackerTriggerLifecycleTeamDbModule_.ensureTeamDbEditTrigger_;

var trackerTriggerLifecycleGo30ToolsModule_ = gasRequire_('./go30tools.js', ['_readTrackerDbRowsBySheetId_', '_listNamespaceRegistryRows_', '_trackerNameExclusionReason_']);
var ttlReadTrackerDbRowsBySheetId_ = trackerTriggerLifecycleGo30ToolsModule_._readTrackerDbRowsBySheetId_;
var ttlListNamespaceRegistryRows_ = trackerTriggerLifecycleGo30ToolsModule_._listNamespaceRegistryRows_;
var ttlTrackerNameExclusionReason_ = trackerTriggerLifecycleGo30ToolsModule_._trackerNameExclusionReason_;
var trackerTriggerLifecycleSessionsModule_ = gasRequire_('./CheckinSessions.js', ['setupCheckinSessionCleanupTrigger_']);
var trackerTriggerLifecyclePaxCacheModule_ = gasRequire_('./PaxCache.js', ['setupPaxCachePurgeTrigger_']);
// Nightly cleanups the sync keeps installed (both are among the fixed triggers counted below).
var TTL_NIGHTLY_CLEANUPS_ = [
  { handler: 'cleanupStaleCheckinSessions', setup: trackerTriggerLifecycleSessionsModule_.setupCheckinSessionCleanupTrigger_ },
  { handler: 'purgeStalePaxCache', setup: trackerTriggerLifecyclePaxCacheModule_.setupPaxCachePurgeTrigger_ }
];
var TTL_TRACKER_EDIT_HANDLER_ = 'handleTrackerEdit_';
// Leaves room under Apps Script's 20-per-user-per-script cap for the 6 fixed triggers
// (test/test_contract_trigger_creators.js holds the sum to 20 or less).
var MAX_EDIT_TRIGGERS_ = 12;

// ADR-024 retired the HC Google Form. These form-submit handler names (current + legacy) no longer
// exist in code; they survive only so the sweep can delete triggers still registered under them.
var TTL_RETIRED_FORM_SUBMIT_HANDLERS_ = ['handleFormSubmit_', 'onFormSubmit'];

// Every per-tracker installable trigger handler — THE list (go30tools.js's
// cleanupTrackerArtifact_ uses it too, via clearAllPerTrackerTriggersBySheetId_).
var TTL_PER_TRACKER_HANDLERS_ = [TTL_TRACKER_EDIT_HANDLER_].concat(TTL_RETIRED_FORM_SUBMIT_HANDLERS_);

/** Same YYYY-MM/YYYY-MM-DD-tolerant parse as go30tools.js's _parseDateish_ (duplicated to avoid
 * a circular require — see PaxCache.js's own comment on this convention). */
function ttlParseDateish_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return value;
  var text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}$/.test(text)) text += '-01';
  var parsed = new Date(text);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/** First-of-month Date, `monthsOffset` calendar months before/after `date`'s month. */
function ttlMonthStart_(date, monthsOffset) {
  return new Date(date.getFullYear(), date.getMonth() + (monthsOffset || 0), 1);
}

/**
 * Pure decision function: which sheetIds should hold an edit trigger. No GAS calls.
 * @param {Array<{sheetId:string, startDate:*, spreadsheetName:string=}>} boundRows Bound TrackerDB rows.
 * @param {Array<Object>} namespaceRows Tracker rows of non-smoke namespaces, same shape.
 * @param {Date} today
 * @param {function(string):boolean} isTrashedFn True if the spreadsheet is trashed/gone. Only
 *   called for rows that are otherwise eligible.
 * @returns {{desired:Array<string>, overLimit:Array<string>}} desired never exceeds
 *   MAX_EDIT_TRIGGERS_; bound rows come first, then current, next, previous month, undated.
 */
function planDesiredEditTriggers_(boundRows, namespaceRows, today, isTrashedFn) {
  // The window is exactly previous/current/next month (F3Go30 2026-08-20 SIT quota incident).
  var lowerBound = ttlMonthStart_(today, -1).getTime();
  var upperBound = ttlMonthStart_(today, 2).getTime();
  var monthStarts = [ttlMonthStart_(today, 0), ttlMonthStart_(today, 1), ttlMonthStart_(today, -1)];
  var seen = {};

  function eligible(rows) {
    var out = [];
    (rows || []).forEach(function(row, index) {
      var sheetId = row && row.sheetId;
      if (!sheetId || seen[sheetId]) return;
      if (ttlTrackerNameExclusionReason_(row.spreadsheetName)) return;
      var startDate = ttlParseDateish_(row.startDate);
      // No parseable StartDate is not evidence of age: keep it, but cut it first.
      var rank = monthStarts.length;
      if (startDate) {
        var time = startDate.getTime();
        if (time < lowerBound || time >= upperBound) return;
        rank = monthStarts.map(function(m) { return m.getMonth(); }).indexOf(startDate.getMonth());
      }
      if (isTrashedFn(sheetId)) return;
      seen[sheetId] = true;
      out.push({ sheetId: sheetId, rank: rank, index: index });
    });
    out.sort(function(a, b) { return (a.rank - b.rank) || (a.index - b.index); });
    return out.map(function(item) { return item.sheetId; });
  }

  var all = eligible(boundRows).concat(eligible(namespaceRows));
  return { desired: all.slice(0, MAX_EDIT_TRIGGERS_), overLimit: all.slice(MAX_EDIT_TRIGGERS_) };
}

/**
 * Unions TrackerDB rows from the bound (Template) spreadsheet with every registered namespace's
 * own copied TrackerDB (ADR-014; tools/smokeTestNamespace.js's copyTemplate/teardownEnvironment
 * pattern), deduped by sheetId (first sighting — the bound spreadsheet — wins on a collision that
 * should never legitimately happen). F3Go30-jykq: the sweep must see trackers
 * that live inside a namespace copy. No GAS API calls itself — namespace enumeration and
 * per-namespace TrackerDB reads are injected, so this merge/dedup/unreachable-skip behaviour is
 * unit-testable without SpreadsheetApp/DriveApp. Mirrors PaxCache.js's
 * collectKnownTrackerSheetIds_ pattern (F3Go30-440b.2 follow-up): a namespace whose spreadsheet
 * can no longer be opened (trashed, or torn down but a stray NamespaceDB row survives)
 * contributes nothing and is reported via `onNamespaceUnreachable`, not thrown — one unreachable
 * namespace must never abort the whole sweep.
 * @param {{bySheetId: Object}} boundTrackerState _readTrackerDbRowsBySheetId_'s return value for the bound spreadsheet.
 * @param {Array<{namespace:string, templateId:string}>} namespaceRows _listNamespaceRegistryRows_'s output.
 * @param {function(string):{bySheetId:Object}} readNamespaceTrackerStateFn Given a namespace's templateId, returns (or throws resolving) that namespace's own TrackerDB state.
 * @param {function({namespace:string,templateId:string}, Error)=} onNamespaceUnreachable Called once per namespace whose read threw.
 * @returns {Array<{sheetId:string, startDate:*}>}
 */
function ttlMergeTrackerRowsAcrossNamespaces_(boundTrackerState, namespaceRows, readNamespaceTrackerStateFn, onNamespaceUnreachable) {
  var seen = {};
  var rows = [];

  function addFrom(bySheetId) {
    Object.keys(bySheetId || {}).forEach(function(sheetId) {
      if (seen[sheetId]) return;
      seen[sheetId] = true;
      rows.push(bySheetId[sheetId]);
    });
  }

  addFrom((boundTrackerState || {}).bySheetId);

  (namespaceRows || []).forEach(function(nsRow) {
    if (!nsRow || !nsRow.templateId) return;
    try {
      var nsState = readNamespaceTrackerStateFn(nsRow.templateId);
      addFrom((nsState || {}).bySheetId);
    } catch (err) {
      if (onNamespaceUnreachable) onNamespaceUnreachable(nsRow, err);
    }
  });

  return rows;
}

/**
 * Removes every per-tracker installable trigger (form-submit + edit, current and legacy
 * handler names) whose source matches sheetId — direct ScriptApp filtering, deliberately not routed through
 * clearTrackerEditTrigger_ (which requires opening the spreadsheet by id first — unnecessary here, and can't be relied on for a spreadsheet that's trashed or
 * gone).
 * @param {string} sheetId
 * @returns {number} count of triggers removed.
 */
function clearAllPerTrackerTriggersBySheetId_(sheetId) {
  var removed = 0;
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (TTL_PER_TRACKER_HANDLERS_.indexOf(trigger.getHandlerFunction()) === -1) return;
    if (trigger.getTriggerSourceId() !== sheetId) return;
    ScriptApp.deleteTrigger(trigger);
    removed++;
  });
  return removed;
}

/**
 * ADR-024: deletes every trigger registered under a retired form-submit handler name, whatever
 * its source — a Form-era tracker still inside the active window keeps its edit trigger but must
 * lose this one, which the trash/aged-out cleanup alone would never reach.
 * @returns {Array<{handlerFunction: string, sourceId: ?string}>} what was removed.
 */
function removeRetiredFormSubmitTriggers_() {
  var removed = [];
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (TTL_RETIRED_FORM_SUBMIT_HANDLERS_.indexOf(trigger.getHandlerFunction()) === -1) return;
    removed.push({ handlerFunction: trigger.getHandlerFunction(), sourceId: trigger.getTriggerSourceId() || null });
    ScriptApp.deleteTrigger(trigger);
  });
  return removed;
}

function ttlEditTriggers_() {
  return ScriptApp.getProjectTriggers().filter(function(trigger) {
    return trigger.getHandlerFunction() === TTL_TRACKER_EDIT_HANDLER_;
  });
}

function ttlIsTrashed_(sheetId) {
  try {
    return DriveApp.getFileById(sheetId).isTrashed();
  } catch (e) {
    return true; // file gone entirely — treat the same as trashed
  }
}

/** Deletes every edit trigger whose source is not desired, and any second one for a source. */
function ttlDeleteUndesiredEditTriggers_(desired, detail) {
  var wanted = {};
  desired.forEach(function(id) { wanted[id] = true; });
  var kept = {};
  var removed = [];
  ttlEditTriggers_().forEach(function(trigger) {
    var sourceId = trigger.getTriggerSourceId() || null;
    var reason = !wanted[sourceId] ? 'not_desired' : (kept[sourceId] ? 'duplicate' : null);
    if (!reason) {
      kept[sourceId] = true;
      return;
    }
    try {
      ScriptApp.deleteTrigger(trigger);
      removed.push(sourceId);
      detail.push({ sheetId: sourceId, action: 'cleaned', reason: reason });
    } catch (err) {
      detail.push({ sheetId: sourceId, action: 'cleanup_failed', reason: reason, error: err.message });
    }
  });
  return removed;
}

/**
 * Creates the desired edit triggers that are missing. Under the script lock, re-listing inside it,
 * so overlapping syncs cannot duplicate or exceed the limit. The lock is taken only when something
 * is missing, because check-in writes share it; on timeout the next sync retries.
 * @returns {number} count created.
 */
function ttlCreateMissingEditTriggers_(desired, detail) {
  function missingFrom(triggers) {
    var have = {};
    triggers.forEach(function(t) { have[t.getTriggerSourceId()] = true; });
    return desired.filter(function(id) { return !have[id]; });
  }
  if (!missingFrom(ttlEditTriggers_()).length) return 0;

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    GasLogger.log('syncTrackerTriggers_.lockFailed', { error: e.message });
    return 0;
  }
  var created = 0;
  try {
    var current = ttlEditTriggers_();
    var room = MAX_EDIT_TRIGGERS_ - current.length;
    missingFrom(current).slice(0, Math.max(room, 0)).forEach(function(sheetId) {
      try {
        ttlSetupTrackerEditTrigger_(SpreadsheetApp.openById(sheetId));
        created++;
        detail.push({ sheetId: sheetId, action: 'backfilled' });
      } catch (err) {
        detail.push({ sheetId: sheetId, action: 'backfill_failed', error: err.message });
      }
    });
  } finally {
    lock.releaseLock();
  }
  return created;
}

/**
 * Installs whichever nightly cleanup trigger is absent (F3Go30-30gp). A present one is left alone.
 * Under the script lock, re-listing inside it, so overlapping syncs cannot install two.
 */
function ttlEnsureNightlyCleanupTriggers_(detail) {
  function missing() {
    var have = {};
    ScriptApp.getProjectTriggers().forEach(function(t) { have[t.getHandlerFunction()] = true; });
    return TTL_NIGHTLY_CLEANUPS_.filter(function(c) { return !have[c.handler]; });
  }
  if (!missing().length) return;

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    GasLogger.log('syncTrackerTriggers_.lockFailed', { error: e.message });
    return;
  }
  try {
    missing().forEach(function(cleanup) {
      try {
        cleanup.setup();
        detail.push({ handler: cleanup.handler, action: 'cleanup_trigger_installed' });
      } catch (err) {
        GasLogger.log('syncTrackerTriggers_.cleanupTriggerFailed', { name: cleanup.handler, error: err.message });
      }
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * GAS orchestration: reads the bound and non-smoke namespace TrackerDBs, computes the desired set
 * (planDesiredEditTriggers_), deletes what is not in it, then creates what is missing.
 * An empty bound TrackerDB (a rebuild in progress, or a run from a monthly copy's own script
 * project) says nothing about what is stale, so per-tracker triggers are left alone.
 * @param {Spreadsheet} spreadsheet The bound Template spreadsheet (holds TrackerDB and NamespaceDB).
 * @param {Date=} today Defaults to `new Date()` — override for deterministic tests/backfills.
 * @returns {{ok:true, backfilledCount:number, cleanedCount:number, removed:number,
 *   triggerCount:number, overLimit:Array<string>, skipped:(string|undefined), detail:Array<Object>}}
 */
function syncTrackerTriggers_(spreadsheet, today) {
  // F3Go30-qeuu.7: the Template's TeamDB edit-to-reconcile trigger (not per-tracker).
  var teamDbTrigger = { installed: false };
  var ensureTeamDb = function() {
    try {
      teamDbTrigger = ttlEnsureTeamDbEditTrigger_(spreadsheet);
    } catch (err) {
      GasLogger.log('syncTrackerTriggers_.teamDbTriggerFailed', { error: err.message });
    }
  };

  var detail = [];
  var summary = function(fields) {
    var result = Object.assign({
      ok: true, backfilledCount: 0, cleanedCount: 0, removed: 0, formSubmitTriggersRemoved: 0,
      overLimit: []
    }, fields, {
      teamDbTriggerInstalled: teamDbTrigger.installed,
      triggerCount: ScriptApp.getProjectTriggers().length
    });
    GasLogger.log('syncTrackerTriggers_', Object.assign({}, result));
    result.detail = detail;
    return result;
  };

  var boundBySheetId = (ttlReadTrackerDbRowsBySheetId_(spreadsheet) || {}).bySheetId || {};
  var boundRows = Object.keys(boundBySheetId).map(function(id) { return boundBySheetId[id]; });
  if (!boundRows.length) {
    ensureTeamDb();
    return summary({ skipped: 'empty_trackerdb' });
  }

  var namespaces = (ttlListNamespaceRegistryRows_(spreadsheet) || []).filter(function(nsRow) {
    return String((nsRow && nsRow.kind) || '').toLowerCase() !== 'smoke';
  });
  var namespaceTrackerRows = ttlMergeTrackerRowsAcrossNamespaces_(
    { bySheetId: {} },
    namespaces,
    function(templateId) { return ttlReadTrackerDbRowsBySheetId_(SpreadsheetApp.openById(templateId)); },
    function(nsRow, err) {
      GasLogger.log('syncTrackerTriggers_.namespaceUnreachable', { namespace: nsRow.namespace, templateId: nsRow.templateId, error: err.message });
    }
  );
  var plan = planDesiredEditTriggers_(boundRows, namespaceTrackerRows, today || new Date(), ttlIsTrashed_);

  // Deletions first, so room is free before anything is created.
  var retiredFormTriggers = removeRetiredFormSubmitTriggers_();
  retiredFormTriggers.forEach(function(t) {
    detail.push({ sheetId: t.sourceId, action: 'formSubmitTriggerRemoved', reason: 'hc_form_retired' });
  });
  var removed = ttlDeleteUndesiredEditTriggers_(plan.desired, detail);
  ensureTeamDb();
  var backfilledCount = ttlCreateMissingEditTriggers_(plan.desired, detail);
  ttlEnsureNightlyCleanupTriggers_(detail);

  return summary({
    backfilledCount: backfilledCount,
    cleanedCount: removed.filter(function(id, i) { return removed.indexOf(id) === i; }).length,
    removed: removed.length + retiredFormTriggers.length,
    formSubmitTriggersRemoved: retiredFormTriggers.length,
    overLimit: plan.overLimit
  });
}

/**
 * The one wrapper every in-code caller uses: a trigger problem must never fail tracker creation,
 * a namespace copy or teardown, or the nightly run. Edit triggers only keep caches fresh.
 * @param {Date=} today
 */
function syncTrackerTriggersBestEffort_(today) {
  try {
    syncTrackerTriggers_(SpreadsheetApp.getActiveSpreadsheet(), today);
  } catch (e) {
    GasLogger.log('syncTrackerTriggersBestEffort_.failed', { error: e.message });
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    MAX_EDIT_TRIGGERS_: MAX_EDIT_TRIGGERS_,
    planDesiredEditTriggers_: planDesiredEditTriggers_,
    ttlMergeTrackerRowsAcrossNamespaces_: ttlMergeTrackerRowsAcrossNamespaces_,
    clearAllPerTrackerTriggersBySheetId_: clearAllPerTrackerTriggersBySheetId_,
    removeRetiredFormSubmitTriggers_: removeRetiredFormSubmitTriggers_,
    TTL_PER_TRACKER_HANDLERS_: TTL_PER_TRACKER_HANDLERS_,
    syncTrackerTriggers_: syncTrackerTriggers_,
    syncTrackerTriggersBestEffort_: syncTrackerTriggersBestEffort_,
    ttlParseDateish_: ttlParseDateish_,
    ttlMonthStart_: ttlMonthStart_
  };
}
