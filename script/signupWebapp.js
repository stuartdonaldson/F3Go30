/*
 * signupWebapp.js
 *
 * Backend for the web-based signup (doPost ?cmd=signup), per docs/signup-webapp-requirements.md.
 * Since ADR-024 retired the HC Google Form this is the only sign-up path; it writes the
 * Responses/Tracker sheets directly.
 */

var gasRequire_ = (typeof require === 'function') ? require('./GasRequire.js').gasRequire_ : globalThis.gasRequire_;
var signupWebappResponseUtilsModule_ = gasRequire_('./response_utils.js', ['getResponseEmailValue_', 'resolveResponseColumns']);
var getResponseEmailValue_ = signupWebappResponseUtilsModule_.getResponseEmailValue_;

var signupWebappAddResponseModule_ = gasRequire_('./trackerSheet.js', ['formatRegistrationMonth_', 'sortTrackerSheet_']);
var formatRegistrationMonth_ = signupWebappAddResponseModule_.formatRegistrationMonth_;
var sortTrackerSheet_ = signupWebappAddResponseModule_.sortTrackerSheet_;

var resolveResponseColumns = signupWebappResponseUtilsModule_.resolveResponseColumns;

var signupWebappPaxCacheModule_ = gasRequire_('./PaxCache.js', ['deletePaxCacheRow_', 'upsertPaxGoalsForMonth_', 'patchPaxRosterIndex_']);
var deletePaxCacheRow_sw_ = signupWebappPaxCacheModule_.deletePaxCacheRow_;
var upsertPaxGoalsForMonth_sw_ = signupWebappPaxCacheModule_.upsertPaxGoalsForMonth_;
var patchPaxRosterIndex_sw_ = signupWebappPaxCacheModule_.patchPaxRosterIndex_;

var signupWebappCheckinSessionsModule_ = gasRequire_('./CheckinSessions.js', ['createOrTouchCheckinSession_', 'resolveOrCreateCheckinSessionGuid_']);
var createOrTouchCheckinSession_sw_ = signupWebappCheckinSessionsModule_.createOrTouchCheckinSession_;
var resolveOrCreateCheckinSessionGuid_sw_ = signupWebappCheckinSessionsModule_.resolveOrCreateCheckinSessionGuid_;

var signupWebappTeamRosterModule_ = gasRequire_('./teamRoster.js', ['canonicalTeamName_', 'readTeamRosterView_', 'recordTeamUse_']);
var canonicalTeamName_sw_ = signupWebappTeamRosterModule_.canonicalTeamName_;
var readTeamRosterView_sw_ = signupWebappTeamRosterModule_.readTeamRosterView_;
var recordTeamUse_sw_ = signupWebappTeamRosterModule_.recordTeamUse_;

var signupWebappEmailModule_ = gasRequire_('./signupEmail.js', ['resolveCheckinLinks_']);
var resolveCheckinLinks_sw_ = signupWebappEmailModule_.resolveCheckinLinks_;

function normalizeIdentityValue_(value) {
  return String(value || '').trim().toLowerCase();
}

/**
 * Finds a Responses row matching BOTH F3 Name and Email (case-insensitive/trimmed) — requirements
 * doc §6.1: this is a deliberate access-control check, not dedup convenience. F3 Name alone is
 * publicly visible on the Tracker; Email is not shown anywhere a PAX could see another
 * participant's address. A Name-only or Email-only match returns null — callers must not
 * distinguish "no record" from "partial match" in any user-facing response (anti-enumeration).
 *
 * rows: array of row arrays (same shape as Sheet getValues() rows).
 * responseColumns: column-index map as returned by resolveResponseColumns (response_utils.js).
 * responseHeaders: optional header row — when provided, email extraction uses
 *   getResponseEmailValue_ (handles "Email Address 2/3" aliases); otherwise falls back to a
 *   direct EMAIL column lookup, which is sufficient for tests/simple shapes.
 */
function findSignupMatch_(rows, f3Name, email, responseColumns, responseHeaders) {
  var normName = normalizeIdentityValue_(f3Name);
  var normEmail = normalizeIdentityValue_(email);
  if (!normName || !normEmail) return null;
  if (!responseColumns || typeof responseColumns.F3_NAME !== 'number' || typeof responseColumns.EMAIL !== 'number') {
    throw new Error('responseColumns required for findSignupMatch_');
  }

  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i];
    if (!row) continue;
    var rowName = normalizeIdentityValue_(row[responseColumns.F3_NAME]);
    var rowEmail = normalizeIdentityValue_(
      responseHeaders && typeof getResponseEmailValue_ === 'function'
        ? getResponseEmailValue_(row, responseColumns, responseHeaders)
        : row[responseColumns.EMAIL]
    );
    if (rowName === normName && rowEmail === normEmail) {
      return { rowIndex: i, row: row };
    }
  }

  return null;
}

/** True when a Responses row has been retired via the DELETED convention (ADR-008). */
function isDeletedSignupRow_(row, responseColumns) {
  return String(row && row[responseColumns.PARTICIPATION] || '').trim().toLowerCase() === 'deleted';
}

/**
 * Finds an active (non-DELETED) row matching F3 Name alone, ignoring email — used to detect
 * an email change: same PAX, different email, per ADR-008's "keyed on F3 Name so a PAX can
 * change their email" convention.
 */
function findSignupMatchByF3NameOnly_(rows, f3Name, responseColumns) {
  var normName = normalizeIdentityValue_(f3Name);
  if (!normName) return null;
  if (!responseColumns || typeof responseColumns.F3_NAME !== 'number') {
    throw new Error('responseColumns required for findSignupMatchByF3NameOnly_');
  }

  for (var i = 0; i < (rows || []).length; i++) {
    var row = rows[i];
    if (!row) continue;
    if (isDeletedSignupRow_(row, responseColumns)) continue;
    var rowName = normalizeIdentityValue_(row[responseColumns.F3_NAME]);
    if (rowName === normName) return { rowIndex: i, row: row };
  }

  return null;
}

/**
 * Identify's team fields (ADR-023): the stored team snapped to its TeamDB spelling, plus the
 * suggestion list. aoList/goalList are kept for installed pre-ADR-023 clients — both carry the
 * roster so an old build's AO dropdown and custom-team datalist each show it; teamType 'other'
 * routes an old build to its free-text field (a non-blank team) and is ignored on save.
 */
function buildSignupIdentifyTeamFields_(roster, storedTeam) {
  var team = canonicalTeamName_sw_(roster.entries, storedTeam);
  return {
    teamList: roster.suggestions,
    knownTeams: roster.knownTeams,
    aoList: roster.suggestions,
    goalList: roster.suggestions,
    teamType: team ? 'other' : '',
    team: team
  };
}

/**
 * Tracker uniqueness check — case-insensitive, trim/case-fold normalized (requirements doc
 * §8, §11).
 */
function trackerHasF3Name_(trackerNameColumnRows, f3Name) {
  var norm = String(f3Name || '').trim().toLowerCase();
  return (trackerNameColumnRows || []).some(function(row) {
    return row && String(row[0] || '').trim().toLowerCase() === norm;
  });
}

/**
 * Finds the 0-based offset (relative to row 4) of the first blank F3 Name slot in the
 * Tracker's name column — initSheets
 * leaves row 4 as a blank template row (formulas intact, F3 Name cleared) for the first real
 * entry to fill in; skipping straight to trackerLastRow + 1 without checking for this slot
 * leaves it permanently blank.
 * @param {Array<Array>} trackerNameColumnRows Column A values from Tracker rows 4+.
 * @returns {number} 0-based offset of the first empty slot, or -1 if none.
 */
function findEmptyTrackerSlotIndex_(trackerNameColumnRows) {
  return (trackerNameColumnRows || []).findIndex(function(row) {
    return row && row[0] === '';
  });
}

function maxColumnIndex_(responseColumns) {
  var max = -1;
  Object.keys(responseColumns || {}).forEach(function(key) {
    var idx = responseColumns[key];
    if (typeof idx === 'number' && idx > max) max = idx;
  });
  return max;
}

/**
 * Maps webapp signup form fields into a Responses row array, targeting RESPONSE_COLUMN_MAP
 * columns so downstream sheets (Goals by HIM, Tracker VLOOKUP) read it.
 *
 * existingRow: the matched row to update in place (array), or null/undefined to build a new row.
 * responseColumns: column-index map from resolveResponseColumns — FEEDBACK_RATING/FEEDBACK_COMMENT
 *   may be absent (undefined index) on sheets that don't have those columns yet; both are skipped
 *   gracefully rather than erroring or resizing the row.
 * formData: { f3Name, email, team, who, what, how, phone, nag,
 *   participation ('Yes'|'No'), feedbackRating, feedbackComment }
 *
 * Returns { row, skippedFields }: skippedFields lists RESPONSE_COLUMN_MAP keys that formData
 * supplied a value for but the sheet has no column for (e.g. FEEDBACK_RATING on a tracker
 * predating that column) — silently dropping that data was an implementation miss; callers
 * (handleSignupSave_/handleSignupFeedback_) must log a warning when this is non-empty rather
 * than treat the skip as success.
 */
function buildResponseRowFromForm_(existingRow, responseColumns, formData) {
  var row = existingRow ? existingRow.slice() : new Array(maxColumnIndex_(responseColumns) + 1).fill('');
  var skippedFields = [];

  // Fields absent from formData (undefined) are left untouched — required for partial updates
  // like handleSignupFeedback_, which only ever sends {feedbackRating, feedbackComment}.
  function setIfMapped(key, value) {
    if (value === undefined) return;
    var idx = responseColumns[key];
    if (typeof idx === 'number') {
      row[idx] = value;
    } else {
      skippedFields.push(key);
    }
  }

  setIfMapped('PARTICIPATION', formData.participation);
  setIfMapped('F3_NAME', formData.f3Name);
  setIfMapped('EMAIL', formData.email);
  // ADR-023: one team field. Team type and Other team are cleared (stale values from an older
  // row must not survive an update); any legacy formData.teamType is ignored.
  if (formData.team !== undefined) {
    setIfMapped('TEAM_TYPE', '');
    setIfMapped('TEAM', formData.team || '');
    setIfMapped('OTHER_TEAM', '');
  }
  setIfMapped('WHO', formData.who);
  setIfMapped('WHAT', formData.what);
  setIfMapped('HOW', formData.how);
  setIfMapped('PHONE', formData.phone);
  if (formData.nag !== undefined) setIfMapped('NAG_EMAIL', formData.nag ? 'Yes' : 'No');

  if (formData.feedbackRating !== undefined) setIfMapped('FEEDBACK_RATING', formData.feedbackRating);
  if (formData.feedbackComment !== undefined) setIfMapped('FEEDBACK_COMMENT', formData.feedbackComment);

  return { row: row, skippedFields: skippedFields };
}

/**
 * Appends a header column to a Responses sheet if it doesn't already exist, under a script
 * lock so two concurrent anonymous webapp calls can't double-append. Always appends at the
 * end — never inserts in the middle — so existing columns (read by other sheets, e.g. Goals
 * by HIM, the Tracker VLOOKUP) never shift position.
 * @param {Sheet} sheet
 * @param {string} headerName
 * @returns {boolean} true if the column was just added, false if it already existed or the
 *   lock couldn't be acquired (caller falls back to the un-healed row rather than blocking).
 */
function ensureResponseColumn_(sheet, headerName) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (e) {
    GasLogger.log('ensureResponseColumn_.lockFailed', { header: headerName, error: e.message });
    return false;
  }
  try {
    var lastColumn = sheet.getLastColumn();
    var headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
    if (headers.indexOf(headerName) !== -1) return false; // already there — a concurrent call won the race
    sheet.getRange(1, lastColumn + 1).setValue(headerName);
    return true;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Wraps buildResponseRowFromForm_ with self-healing: a missing column (e.g. FEEDBACK_RATING
 * on a tracker predating that column) is both logged as a warning AND fixed by appending the
 * column and rebuilding the row — silently dropping the data was the original implementation
 * miss (F3Go30 signup webapp feedback gap); warn-only without the fix would leave every other
 * tracker still broken until someone notices and fixes it by hand.
 * @returns {Array} The final row, ready to write.
 */
function buildResponseRowWithSelfHeal_(sheet, columns, existingRow, formData) {
  var built = buildResponseRowFromForm_(existingRow, columns, formData);
  if (built.skippedFields.length === 0) return built.row;

  GasLogger.log('signupWebapp.missingResponseColumns', { fields: built.skippedFields });

  var addedAny = false;
  built.skippedFields.forEach(function(key) {
    if (ensureResponseColumn_(sheet, getResponseColumnHeader_(key))) addedAny = true;
  });
  if (!addedAny) return built.row;

  var healedColumns = resolveResponseColumns(sheet);
  var healed = buildResponseRowFromForm_(existingRow, healedColumns, formData);
  GasLogger.log('signupWebapp.missingResponseColumns.healed', { fields: built.skippedFields });
  return healed.row;
}

function monthKey_(date) {
  var d = date instanceof Date ? date : new Date(date);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function addOneMonthKey_(key) {
  var parts = key.split('-');
  var year = parseInt(parts[0], 10);
  var month = parseInt(parts[1], 10); // 1-based
  month += 1;
  if (month > 12) { month = 1; year += 1; }
  return year + '-' + String(month).padStart(2, '0');
}

/**
 * Parses the Template's TrackerDB sheet (header row + data rows) into row objects — case-insensitive
 * header lookup, the TrackerDB header-lookup convention. Rows
 * without a StartDate are skipped (incomplete/in-progress rows).
 */
function parseLinksRows_(values) {
  if (!values || values.length < 2) return [];

  var headers = values[0].map(function(h) { return String(h || '').trim().toLowerCase(); });
  var dateIdx = headers.indexOf('date modified');
  if (dateIdx === -1) dateIdx = headers.indexOf('date');
  var startDateIdx = headers.indexOf('startdate');
  var nameIdx = headers.indexOf('spreadsheetname');
  var sheetIdIdx = headers.indexOf('sheetid');
  var trackerUrlIdx = headers.indexOf('trackerurl');

  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    if (!row || startDateIdx === -1 || !row[startDateIdx]) continue;
    rows.push({
      date: dateIdx >= 0 ? row[dateIdx] : null,
      startDate: row[startDateIdx],
      spreadsheetName: nameIdx >= 0 ? row[nameIdx] : '',
      sheetId: sheetIdIdx >= 0 ? row[sheetIdIdx] : '',
      trackerUrl: trackerUrlIdx >= 0 ? row[trackerUrlIdx] : '',
    });
  }
  return rows;
}

/** Shapes a parsed Links row into the {sheetId, trackerUrl, label, startDate} target objects
 *  resolveSignupMonths_ returns for current/next/explicit. */
function formatMonthTarget_(row) {
  return row ? { sheetId: row.sheetId, trackerUrl: row.trackerUrl, label: formatRegistrationMonth_(row.startDate), startDate: row.startDate } : null;
}

/**
 * Resolves "current month" and "next month" tracker targets from parsed Links rows
 * (requirements doc §6.3). Current = the most recent StartDate not in the future, relative to
 * `today`. Next = the Links entry one calendar month after current's StartDate, if any. When
 * multiple rows share the same StartDate (a tracker was re-created), the row with the latest
 * `date` wins.
 *
 * `explicitSheetId` (optional, F3Go30-i5md.6/4j4o.2) is excluded from the current/next
 * candidate pool before that tie-break runs, and returned separately as `explicit`, addressable
 * only via `targetMonth: 'explicit'` — never as an implicit fallback. This is the seam a
 * namespace-scoped test environment uses to address an arbitrary month it copied (not just
 * current/next), e.g. to put the same test PAX in two genuinely separate months at once for
 * cross-month bonus-relocation coverage, resolved from a sheetId the caller already knows
 * (e.g. from that namespace's own TrackerDB read via the admin getSheet action).
 * @param {Array<Object>} parsedLinksRows
 * @param {Date|string} today
 * @param {string=} explicitSheetId
 */
function resolveSignupMonths_(parsedLinksRows, today, explicitSheetId) {
  var now = today instanceof Date ? today : new Date(today);
  var nowKey = monthKey_(now);

  var explicitRow = explicitSheetId
    ? (parsedLinksRows || []).find(function(row) { return row.sheetId === explicitSheetId; })
    : null;
  var candidateRows = (parsedLinksRows || []).filter(function(row) {
    if (explicitSheetId && row.sheetId === explicitSheetId) return false;
    return true;
  });

  var byMonth = {};
  candidateRows.forEach(function(row) {
    var key = monthKey_(row.startDate);
    var existing = byMonth[key];
    if (!existing || new Date(row.date || 0) >= new Date(existing.date || 0)) {
      byMonth[key] = row;
    }
  });

  var currentKey = Object.keys(byMonth)
    .filter(function(key) { return key <= nowKey; })
    .sort()
    .pop();

  if (!currentKey) {
    return { current: null, next: null, explicit: formatMonthTarget_(explicitRow) };
  }

  var current = byMonth[currentKey];
  var nextKey = addOneMonthKey_(currentKey);
  var nextRow = byMonth[nextKey] || null;

  return {
    current: formatMonthTarget_(current),
    next: formatMonthTarget_(nextRow),
    explicit: formatMonthTarget_(explicitRow),
  };
}

/**
 * Single seam for turning a request's `targetMonth` field into one of resolveSignupMonths_'s
 * (or getCurrentAndNextMonths_'s) resolved targets. Shared by signup and checkin action
 * handlers so 'current'/'next'/'explicit' mean the same thing everywhere a caller can select a
 * target month — add any future targetMonth value here rather than re-deriving the enum per
 * call site.
 * @param {{current:Object,next:Object,explicit:Object}} months
 * @param {string=} targetMonth 'current' (default) | 'next' | 'explicit'
 */
function selectTargetMonth_(months, targetMonth) {
  if (targetMonth === 'next') return months.next;
  if (targetMonth === 'explicit') return months.explicit;
  return months.current;
}

// ─────────────────────────────────────────────────────────────────────────
// GAS orchestration (not unit-tested — composes the pure functions above;
// verified against the live TEST_APP deployment, the same boundary the retired Form-path reuse code had
// sheet-mutating functions).
// ─────────────────────────────────────────────────────────────────────────

/**
 * Reads the Template's TrackerDB sheet and resolves current/next/explicit month targets
 * (§6.3). `explicitSheetId` (F3Go30-i5md.6/4j4o.2) is optional — see resolveSignupMonths_.
 * @param {Object} templateSpreadsheet
 * @param {string=} explicitSheetId
 * @param {string=} contextDateOverride Per-request contextDate override (F3Go30-31w5.1),
 *   resolved via resolveContextDate_ before "current"/"next" are computed against it.
 */
function getCurrentAndNextMonths_(templateSpreadsheet, explicitSheetId, contextDateOverride) {
  var linksSheet = templateSpreadsheet.getSheetByName('TrackerDB');
  var values = linksSheet ? linksSheet.getDataRange().getValues() : [];
  var today = resolveContextDate_(templateSpreadsheet, contextDateOverride);
  return resolveSignupMonths_(parseLinksRows_(values), today, explicitSheetId);
}

function readResponsesSheetState_(spreadsheet) {
  var sheet = spreadsheet.getSheetByName('Responses');
  if (!sheet) throw new Error('Responses sheet not found in spreadsheet ' + spreadsheet.getId());
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var columns = resolveResponseColumns(headers);
  var dataRows = sheet.getLastRow() > 1 ? sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues() : [];
  return { sheet: sheet, headers: headers, columns: columns, dataRows: dataRows };
}

/**
 * Searches PaxDB for a matching PAX by F3 Name + Email (case-insensitive, trimmed).
 * Returns the most recent PaxDB row for that PAX if found, or null.
 * @param {Spreadsheet} templateSpreadsheet The Template spreadsheet (contains PaxDB)
 * @param {string} f3Name F3 Name to search for
 * @param {string} email Email to search for
 * @returns {Object|null} Matching PaxDB row or null
 */
function findPaxDbMatch_(templateSpreadsheet, f3Name, email) {
  var paxDbSheet = templateSpreadsheet.getSheetByName('PaxDB');
  if (!paxDbSheet) return null;

  var data = paxDbSheet.getDataRange().getValues();
  if (data.length < 2) return null; // header + at least one row

  var headers = data[0];
  var f3NameIdx = headers.indexOf('F3 Name');
  var emailIdx = headers.indexOf('Email');
  if (f3NameIdx === -1 || emailIdx === -1) return null;

  var normName = normalizeIdentityValue_(f3Name);
  var normEmail = normalizeIdentityValue_(email);
  if (!normName || !normEmail) return null;

  // Search for matching row (scan backwards to get most recent entry for this PAX)
  for (var i = data.length - 1; i >= 1; i--) {
    var row = data[i];
    var rowName = normalizeIdentityValue_(row[f3NameIdx]);
    var rowEmail = normalizeIdentityValue_(row[emailIdx]);
    if (rowName === normName && rowEmail === normEmail) {
      // Build a simplified match object from PaxDB row
      return {
        f3Name: row[f3NameIdx],
        email: row[emailIdx],
        sheetId: row[headers.indexOf('SheetId')] || '',
        team: row[headers.indexOf('Team')] || '',
        who: row[headers.indexOf('WHO')] || '',
        what: row[headers.indexOf('WHAT')] || '',
        how: row[headers.indexOf('HOW')] || '',
        teamType: row[headers.indexOf('Team Type')] || '',
        otherTeam: row[headers.indexOf('Other Team')] || '',
        phone: row[headers.indexOf('Phone')] || '',
        nagEmail: row[headers.indexOf('NAG Email')] || ''
      };
    }
  }

  return null;
}

/**
 * cmd=signup identify action: looks up an existing signup in PaxDB (canonical source of truth)
 * by F3 Name + Email (§6.1). Returns prefill data (with Team reclassified per §6.4) when matched,
 * or a blank-state response when not — callers must render both identically except for the
 * prefilled values (anti-enumeration, §6.1/§5 Step 2). Uses PaxDB rather than current month's
 * Responses sheet for faster lookup and canonical data (PaxDB is updated by scanTrackers).
 */
function handleSignupIdentify_(templateSpreadsheet, payload) {
  var months = getCurrentAndNextMonths_(templateSpreadsheet, undefined, payload.contextDate);
  if (!months.current) return { ok: false, error: 'no_current_month' };

  GasLogger.log('signupWebapp.identify', { f3Name: payload.f3Name, email: payload.email });
  
  var roster = readTeamRosterView_sw_(templateSpreadsheet, new Date());
  var match = findPaxDbMatch_(templateSpreadsheet, payload.f3Name, payload.email);

  if (!match) {
    GasLogger.log('signupWebapp.identify', { matched: false });
    var blankTeam = buildSignupIdentifyTeamFields_(roster, '');
    return { ok: true, matched: false, months: months, teamList: blankTeam.teamList, knownTeams: blankTeam.knownTeams, aoList: blankTeam.aoList, goalList: blankTeam.goalList };
  }

  var teamFields = buildSignupIdentifyTeamFields_(roster, match.team || match.otherTeam || '');

  GasLogger.log('signupWebapp.identify', { matched: true, f3Name: match.f3Name, sheetId: match.sheetId, team: teamFields.team });
  return {
    ok: true,
    matched: true,
    months: months,
    teamList: teamFields.teamList,
    knownTeams: teamFields.knownTeams,
    aoList: teamFields.aoList,
    goalList: teamFields.goalList,
    data: {
      f3Name: match.f3Name || '',
      email: match.email || '',
      teamType: teamFields.teamType,
      team: teamFields.team,
      who: match.who || '',
      what: match.what || '',
      how: match.how || '',
      phone: match.phone || '',
      nag: String(match.nagEmail || '').trim().toLowerCase() === 'yes',
    },
  };
}

// PROD hotfix 2.6.12 (F3Go30-5c2a.11): the save runs to completion (sheet writes + confirmation
// email, 5-65s) before the response hop the client can lose. A client that lost the response
// retries with the SAME clientRequestId; this short-lived cache returns the original result
// instead of re-running the save, so a replay never sends a second confirmation email. Additive:
// a request with no clientRequestId bypasses it. (Installed clients since F3Go30-ga01 mint a FRESH
// id on every callApi, so for them each save is simply a cache miss.)
// The entry is bound to a fingerprint of the save request: the cached result carries the PAX's
// identityToken, so a request reusing an id with a different save never receives it (nor a
// save_in_progress) — it runs as an ordinary save and leaves the original entry alone.
var SIGNUP_SAVE_REPLAY_TTL_SECONDS_ = 600;
var SIGNUP_SAVE_PENDING_TTL_SECONDS_ = 120;
var SIGNUP_SAVE_REPLAY_KEY_PREFIX_ = 'signupSaveReplay:v2:';

function signupSaveFingerprint_(payload) {
  function s_(v) { return v == null ? '' : String(v).trim(); }
  return JSON.stringify([
    s_(payload.ns), s_(payload.f3Name), s_(payload.email).toLowerCase(), s_(payload.targetMonth),
    s_(payload.targetSheetId), s_(payload.contextDate), s_(payload.team), s_(payload.who),
    s_(payload.what), s_(payload.how), s_(payload.phone), !!payload.nag
  ]);
}

function withSignupSaveReplayCache_(payload, run) {
  var id = payload && typeof payload.clientRequestId === 'string' ? payload.clientRequestId.slice(0, 64) : '';
  if (!id) return run();
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  if (!cache) return run();
  var key = SIGNUP_SAVE_REPLAY_KEY_PREFIX_ + id;
  var fp = signupSaveFingerprint_(payload);
  var hit = null;
  try { hit = cache.get(key); } catch (e) { hit = null; }
  if (hit) {
    var entry = null;
    try { entry = JSON.parse(hit); } catch (e) { entry = null; /* unparseable: treat as a miss */ }
    if (entry && entry.fp !== fp) {
      GasLogger.log('signupWebapp.save.replayMismatch', { clientRequestId: id });
      return run(); // someone else's entry: never answer from it, never overwrite it
    }
    if (entry && entry.pending) return { ok: false, error: 'save_in_progress' };
    if (entry && entry.result) {
      GasLogger.log('signupWebapp.save.replayed', { clientRequestId: id });
      return entry.result;
    }
  }
  try { cache.put(key, JSON.stringify({ fp: fp, pending: true }), SIGNUP_SAVE_PENDING_TTL_SECONDS_); } catch (e) { /* best-effort */ }
  var result;
  try {
    result = run();
  } catch (err) {
    try { cache.remove(key); } catch (e) { /* best-effort */ }
    throw err;
  }
  try {
    if (result && result.ok) cache.put(key, JSON.stringify({ fp: fp, result: result }), SIGNUP_SAVE_REPLAY_TTL_SECONDS_);
    else cache.remove(key);
  } catch (e) { /* best-effort: costs one re-run at most */ }
  return result;
}

/**
 * cmd=signup save action: writes the signup to the chosen target month's Responses sheet
 * (update in place if a match exists there, else a new row), then ensures a Tracker row exists
 * for that F3 Name (requirements doc §8, §11): exact-match Tracker uniqueness check
 * (trackerHasF3Name_), then a formula-row copy.
 */
function handleSignupSave_(templateSpreadsheet, payload) {
  var months = getCurrentAndNextMonths_(templateSpreadsheet, payload.targetSheetId, payload.contextDate);
  var targetMonth = selectTargetMonth_(months, payload.targetMonth);
  if (!targetMonth) return { ok: false, error: 'invalid_target_month' };

  // ADR-023 Decision 4: snap the typed team to its TeamDB spelling and record the use, once,
  // before anything is written — every downstream write (Responses, PaxDB, email) uses this
  // canonical value. Any legacy teamType from an installed pre-ADR-023 client is dropped.
  payload = Object.assign({}, payload, {
    team: recordTeamUse_sw_(templateSpreadsheet, payload.team, new Date()).team,
    teamType: undefined
  });

  var targetSs = SpreadsheetApp.openById(targetMonth.sheetId);
  var state = readResponsesSheetState_(targetSs);
  var match = findSignupMatch_(state.dataRows, payload.f3Name, payload.email, state.columns, state.headers);

  // "Are you currently participating in Go30?" (PARTICIPATION, §6): Yes if PaxDB has any
  // prior record for this PAX (excluding the target month itself), No otherwise — including
  // when there's no prior record at all. PaxDB lives in the Template (this spreadsheet), so
  // this is a single local sheet read, not a cross-spreadsheet walk-back.
  var priorPaxRecord = findMostRecentPaxRecordForName_(templateSpreadsheet, payload.f3Name, targetMonth.sheetId);

  var formData = {
    participation: priorPaxRecord ? 'Yes' : 'No',
    f3Name: payload.f3Name,
    email: payload.email,
    team: payload.team,
    who: payload.who,
    what: payload.what,
    how: payload.how,
    phone: payload.phone,
    nag: !!payload.nag,
  };
  if (payload.feedbackRating !== undefined && payload.feedbackRating !== null) formData.feedbackRating = payload.feedbackRating;
  if (payload.feedbackComment) formData.feedbackComment = payload.feedbackComment;

  // Column A (Timestamp) is normally auto-populated by Google Forms on submission — the
  // webapp save path writes directly to the sheet, bypassing Forms entirely, so nothing
  // else ever sets it. buildResponseRowFromForm_ deliberately leaves column 0 untouched
  // (RESPONSE_COLUMN_MAP has no TIMESTAMP entry), so it's set explicitly here instead.
  if (match) {
    var updatedRow = buildResponseRowWithSelfHeal_(state.sheet, state.columns, match.row, formData);
    updatedRow[0] = new Date();
    state.sheet.getRange(match.rowIndex + 2, 1, 1, updatedRow.length).setValues([updatedRow]);
    // Write-through: row position is unchanged, only its contents — drop the cached copy so the
    // dashboard/check-in's next lean read (dashboardWebapp.js) picks up the update.
    deletePaxCacheRow_sw_('responses', targetMonth.sheetId, payload.f3Name);
    // f3Name is stamped here (and on the insert/emailChanged branches) because the save runs in
    // its own execution — reporting (tools/activity_log.py) cannot join it back to the identify
    // execution that named the PAX.
    GasLogger.log('signupWebapp.save', { mode: 'update', row: match.rowIndex + 2, f3Name: payload.f3Name });
  } else {
    // No exact (name+email) match — check whether this is the same PAX under a different
    // email (ADR-008). If so, retire the old row (DELETED) rather than leaving it sitting
    // there as an active duplicate; the new row stands on its own — old and new are never
    // merged on an email change.
    var nameOnlyMatch = findSignupMatchByF3NameOnly_(state.dataRows, payload.f3Name, state.columns);
    if (nameOnlyMatch) {
      state.sheet.getRange(nameOnlyMatch.rowIndex + 2, state.columns.PARTICIPATION + 1).setValue('DELETED');
      // The old row's cached copy (if any) would now serve stale/DELETED content under this
      // same name key — drop it so a lean lookup falls through to a live re-scan.
      deletePaxCacheRow_sw_('responses', targetMonth.sheetId, payload.f3Name);
      GasLogger.log('signupWebapp.save.emailChanged', { oldRow: nameOnlyMatch.rowIndex + 2, f3Name: payload.f3Name });
    }

    var newRow = buildResponseRowWithSelfHeal_(state.sheet, state.columns, null, formData);
    newRow[0] = new Date();
    state.sheet.appendRow(newRow);
    // Write-through: this PAX's row is new — patch it straight into an already-cached roster
    // index (no-op if nothing's cached yet, since the next miss will rebuild from the sheet).
    patchPaxRosterIndex_sw_('responses', targetMonth.sheetId, payload.f3Name, state.dataRows.length);
    GasLogger.log('signupWebapp.save', { mode: 'insert', f3Name: payload.f3Name });
  }

  // Keep PaxDB (Template-resident) current incrementally, rather than depending on a manual
  // scanTrackers()/scanAllGo30() rescan — this is what makes the PARTICIPATION check above,
  // and the goal-reuse lookup elsewhere, a single local sheet read instead of a cross-spreadsheet
  // walk-back.
  upsertPaxDbRow_(templateSpreadsheet, {
    sheetId: targetMonth.sheetId,
    date: targetMonth.startDate,
    f3Name: payload.f3Name,
    email: payload.email,
    team: payload.team,
    teamType: '',
    who: payload.who,
    what: payload.what,
    how: payload.how,
    phone: payload.phone,
    nagEmail: payload.nag ? 'Yes' : 'No',
  });

  // F3Go30-uz9e.4 (PAX data model migration Slice 2): dual-write the new f3Name-keyed versioned
  // goals record alongside the Responses cell above — Responses stays authoritative (§5 Slice 2)
  // until the new record has proven itself in live use, so this write is additive and never blocks
  // the rest of the save. monthKey_ pins to the 1st of targetMonth, matching the record's upsert-
  // by-monthKey contract (docs/pax-data-model-and-contract.md §3.1/§4). Unlike advancePaxHistoryDay_'s
  // log-and-continue on lock failure (a dropped history write must never fail a check-in), a
  // dropped goal save is surfaced to the caller via response.goalRecordSaveFailed (invariant 3,
  // §4) rather than swallowed — but it still doesn't abort the save itself, since Responses (just
  // written above) already holds the real data and the rest of this function's writes are
  // independent of it.
  var goalRecordSaveFailed = false;
  if (upsertPaxGoalsForMonth_sw_) {
    var goalsWriteResult = upsertPaxGoalsForMonth_sw_(
      templateSpreadsheet.getId(), payload.f3Name, monthKey_(targetMonth.startDate),
      payload.who, payload.what, payload.how
    );
    if (!goalsWriteResult || !goalsWriteResult.ok) {
      goalRecordSaveFailed = true;
      GasLogger.log('signupWebapp.save.goalRecordFailed', { f3Name: payload.f3Name, error: goalsWriteResult && goalsWriteResult.error });
    }
  }

  var trackerSheet = targetSs.getSheetByName('Tracker');
  var trackerLastRow = trackerSheet ? trackerSheet.getLastRow() : 0;
  if (trackerSheet && trackerLastRow >= 4) {
    var lastColumn = trackerSheet.getLastColumn();
    var nameColumnRows = trackerSheet.getRange(4, 1, trackerLastRow - 3, 1).getValues();
    if (!trackerHasF3Name_(nameColumnRows, payload.f3Name)) {
      // Fill the first blank slot (e.g. initSheets' row-4 template row) before falling back
      // to appending past the last row — otherwise that slot is skipped and stays permanently
      // blank (F3Go30 implementation miss).
      var emptyIdx = findEmptyTrackerSlotIndex_(nameColumnRows);
      var nextRow = emptyIdx === -1 ? trackerLastRow + 1 : 4 + emptyIdx;
      trackerSheet.getRange(nextRow, 1).setValue(payload.f3Name);
      if (nextRow > 4) {
        trackerSheet.getRange(nextRow - 1, 2, 1, lastColumn - 1)
          .copyTo(trackerSheet.getRange(nextRow, 2, 1, lastColumn - 1));
      }

      // Clear manually-entered numbers so a copied formula row starts clean.
      var rowRange = trackerSheet.getRange(nextRow, 1, 1, lastColumn);
      var rowValues = rowRange.getValues()[0];
      var rowFormulas = rowRange.getFormulas()[0];
      var clearRanges = [];
      for (var i = 0; i < lastColumn; i++) {
        if (!rowFormulas[i] && typeof rowValues[i] === 'number') {
          clearRanges.push(trackerSheet.getRange(nextRow, i + 1).getA1Notation());
        }
      }
      if (clearRanges.length > 0) {
        trackerSheet.getRangeList(clearRanges).clearContent();
      }

      // Write-through: same reasoning as the Responses insert above — patch the new PAX
      // straight into the Tracker roster index (dashboardWebapp.js) if one's already cached.
      // Note this patch is immediately undone by sortTrackerSheet_ below, which drops the whole
      // Tracker roster index because the sort reassigns every offset (F3Go30-a2hq). Kept anyway:
      // the insert is only conditionally followed by a sort in other call orders, and an index
      // entry that is correct-then-dropped is safe, whereas one that survives a sort is not.
      patchPaxRosterIndex_sw_('tracker', targetMonth.sheetId, payload.f3Name, nextRow - 4);
      GasLogger.log('signupWebapp.save', { trackerRowAdded: nextRow });
    }

    // Re-sort Tracker by column B then column A on every save, not just on insert, so an in-place score/goal
    // edit that changes standings is reflected immediately too.
    sortTrackerSheet_(trackerSheet);
  }

  // Resolve (or mint) this PAX's bookmarkable check-in session up front so the SAME guid is used
  // for both the confirmation email's links and the client redirect below — never two sessions
  // for one save. resolveOrCreateCheckinSessionGuid_ reuses an existing session when this PAX
  // already has one (e.g. an edit/reconfirm), so re-signing up doesn't proliferate rows.
  var checkinSessionGuid = resolveOrCreateCheckinSessionGuid_sw_
    ? resolveOrCreateCheckinSessionGuid_sw_(templateSpreadsheet, payload.f3Name, payload.email)
    : null;

  sendSignupWebappConfirmationEmail_(templateSpreadsheet, payload, targetMonth, !match, checkinSessionGuid);
  return buildSignupSaveResponse_(targetMonth, months, checkinSessionGuid, goalRecordSaveFailed);
}

/**
 * The save response. Extracted from handleSignupSave_ (F3Go30-1f75) so it is testable without
 * standing up a spreadsheet, and so the two check-in fields — which mean different things — stay
 * visibly distinct:
 *
 *   checkinUrl     the PAX's personal, bookmarkable check-in link. Present on EVERY save with a
 *                  session guid, current month or next. Resolved through the same
 *                  buildCheckinEmailLinks_ the confirmation email uses, so the link on the done
 *                  card and the link in their inbox are one and the same. A next-month signup
 *                  still gets this: the page is theirs, it simply has nothing to record until
 *                  the month starts.
 *   identityToken  "spend this now" — an installed client resolves it straight into the check-in
 *                  view in place. Deliberately still current-month only: handing it out for a
 *                  next-month save would send an old client into a month that does not exist yet
 *                  (docs/OPERATIONS.md §API compatibility with installed clients).
 *   goalRecordSaveFailed  F3Go30-uz9e.4: true only when the new PaxCache goals record's write
 *                  (dual-write alongside the Responses cell, which already succeeded by the time
 *                  this response is built) hit a lock/write failure. Additive field — an installed
 *                  client that doesn't know about it simply ignores it, same compatibility rule as
 *                  every other field here. Absent (not `false`) on the ordinary success path, so
 *                  existing response-shape assertions that don't expect the field are unaffected.
 */
function buildSignupSaveResponse_(targetMonth, months, checkinSessionGuid, goalRecordSaveFailed) {
  var response = { ok: true, savedMonth: targetMonth.label, trackerUrl: targetMonth.trackerUrl };
  if (checkinSessionGuid) {
    var links = resolveCheckinLinks_sw_ ? resolveCheckinLinks_sw_(checkinSessionGuid) : null;
    if (links && links.checkinUrl) response.checkinUrl = links.checkinUrl;
  }
  if (checkinSessionGuid && months.current && targetMonth.sheetId === months.current.sheetId) {
    response.identityToken = checkinSessionGuid;
  }
  if (goalRecordSaveFailed) response.goalRecordSaveFailed = true;
  return response;
}

function sendSignupWebappConfirmationEmail_(templateSpreadsheet, payload, targetMonth, isNew, checkinSessionGuid) {
  var recipient = sanitizeEmailAddressForSend_(payload.email);
  if (!recipient) { GasLogger.log('signupWebapp.confirmEmail.skipped', { reason: 'invalid_email' }); return; }
  var safeF3Name = sanitizeTextForEmailLine_(payload.f3Name) || '(unknown)';
  var summaryLines = buildGoalSummaryLines_({
    EMAIL: payload.email,
    NAG_EMAIL: payload.nag ? 'Yes' : 'No',
    TEAM: payload.team,
    WHO: payload.who,
    WHAT: payload.what,
    HOW: payload.how,
    PHONE: payload.phone
  });
  var message = buildSignupReuseEmailTemplate_({
    mode: isNew ? 'new_signup' : 'confirmation',
    f3Name: safeF3Name,
    trackerUrl: targetMonth.trackerUrl,
    checkinSessionGuid: checkinSessionGuid,
    summaryLines: summaryLines,
    registrationMonth: targetMonth.label
  });
  try {
    sendConfiguredEmail_({
      spreadsheet: templateSpreadsheet,
      recipients: [{ name: safeF3Name, email: recipient }],
      subject: message.subject,
      body: message.body,
      htmlBody: message.htmlBody,
      allowPlainTextFallback: true,
      logLabel: 'sendSignupWebappConfirmationEmail_'
    });
  } catch (e) {
    GasLogger.log('signupWebapp.confirmEmail.failed', { error: e && e.message });
  }
}

/**
 * cmd=signup feedback action: writes only the rating/comment onto the row just saved, leaving
 * every other field untouched (relies on buildResponseRowFromForm_'s undefined-skip behavior).
 * Skipping feedback client-side is valid (§5 Step 5) — this handler is simply never called then.
 */
function handleSignupFeedback_(templateSpreadsheet, payload) {
  // No rating and no comment means nothing to record — write nothing rather than overwrite
  // feedback already on file with a blank rating/comment (defense-in-depth alongside the
  // client-side check, in case this is ever called directly without going through the UI).
  if (!payload.feedbackRating && !String(payload.feedbackComment || '').trim()) {
    return { ok: true, skipped: true };
  }

  var months = getCurrentAndNextMonths_(templateSpreadsheet, undefined, payload.contextDate);
  var targetMonth = selectTargetMonth_(months, payload.targetMonth);
  if (!targetMonth) return { ok: false, error: 'invalid_target_month' };

  var targetSs = SpreadsheetApp.openById(targetMonth.sheetId);
  var state = readResponsesSheetState_(targetSs);
  var match = findSignupMatch_(state.dataRows, payload.f3Name, payload.email, state.columns, state.headers);
  if (!match) return { ok: false, error: 'signup_not_found' };

  var updatedRow = buildResponseRowWithSelfHeal_(state.sheet, state.columns, match.row, {
    feedbackRating: payload.feedbackRating,
    feedbackComment: payload.feedbackComment,
  });
  state.sheet.getRange(match.rowIndex + 2, 1, 1, updatedRow.length).setValues([updatedRow]);
  GasLogger.log('signupWebapp.feedback', { row: match.rowIndex + 2 });

  return { ok: true };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    withSignupSaveReplayCache_,
    buildSignupIdentifyTeamFields_,
    findSignupMatch_,
    findSignupMatchByF3NameOnly_,
    findPaxDbMatch_,
    isDeletedSignupRow_,
    trackerHasF3Name_,
    findEmptyTrackerSlotIndex_,
    buildResponseRowFromForm_,
    parseLinksRows_,
    resolveSignupMonths_,
    selectTargetMonth_,
    getCurrentAndNextMonths_,
    handleSignupIdentify_,
    handleSignupSave_,
    buildSignupSaveResponse_,
    handleSignupFeedback_,
  };
}
