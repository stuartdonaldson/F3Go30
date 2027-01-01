/**
 * driveSurvey.js — READ-ONLY survey of Drive folders and tracker spreadsheets, for finding
 * leftover files and script activity (F3Go30-094i). Served by cmd=admin action surveyDriveFolder.
 *
 * Nothing here writes. The payload never carries PAX names, emails or free cell text: only file
 * metadata, tab names, registry ids, and counts/latest-timestamps of log entry kinds.
 */

var SURVEY_FORM_MIME_ = 'application/vnd.google-apps.form';
var SURVEY_SHEET_MIME_ = 'application/vnd.google-apps.spreadsheet';

/** ISO string for a Date or parseable value; null otherwise (never echoes the raw value). */
function surveyIso_(value) {
  if (value === null || value === undefined || value === '') return null;
  var d = value instanceof Date ? value : new Date(String(value).replace(' ', 'T'));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Activity messages can embed a PAX name, so only known kinds pass through. */
function surveyActivityKind_(message) {
  var s = String(message == null ? '' : message);
  if (s === 'onOpen' || s === 'Response') return s;
  var redirect = /^Redirect to static [A-Za-z-]+/.exec(s);
  return redirect ? redirect[0] : 'other';
}

/** [[when, kind], ...] -> {kind: {count, latest}}. */
function surveyTally_(pairs) {
  var out = {};
  pairs.forEach(function(pair) {
    var entry = out[pair[1]] || (out[pair[1]] = { count: 0, latest: null });
    var iso = surveyIso_(pair[0]);
    entry.count += 1;
    if (iso && (!entry.latest || iso > entry.latest)) entry.latest = iso;
  });
  return out;
}

/** Tallies the "=== <iso> <triggerName> ===" headers logFile.js writes. */
function surveyLogFileTally_(text) {
  var re = /^=== (\d{4}-\d\d-\d\dT[\d:.]+Z) (.+?) ===\s*$/gm;
  var pairs = [];
  var match;
  while ((match = re.exec(String(text || ''))) !== null) {
    pairs.push([match[1], /^[A-Za-z0-9_.]{1,60}$/.test(match[2]) ? match[2] : 'other']);
  }
  return surveyTally_(pairs);
}

/** Picks the named columns (first alias that matches) out of a header-rowed value grid. */
function surveyPickColumns_(values, columns) {
  if (!values || values.length < 2) return [];
  var headers = values[0].map(String);
  var index = {};
  Object.keys(columns).forEach(function(key) {
    index[key] = -1;
    columns[key].some(function(alias) {
      index[key] = headers.indexOf(alias);
      return index[key] !== -1;
    });
  });
  return values.slice(1).map(function(row) {
    var out = {};
    Object.keys(columns).forEach(function(key) {
      var v = index[key] === -1 ? '' : row[index[key]];
      out[key] = v instanceof Date ? v.toISOString() : String(v == null ? '' : v);
    });
    return out;
  }).filter(function(out) {
    return Object.keys(out).some(function(key) { return out[key] !== ''; });
  });
}

function surveyDeployerEmail_() {
  try { return Session.getEffectiveUser().getEmail(); } catch (e) { return ''; }
}

function surveyEntry_(item, deployer) {
  var owner = null;
  try { owner = item.getOwner(); } catch (e) { /* shared drive item */ }
  return {
    id: item.getId(),
    name: item.getName(),
    created: surveyIso_(item.getDateCreated()),
    updated: surveyIso_(item.getLastUpdated()),
    ownerIsDeployer: owner && deployer ? owner.getEmail() === deployer : null,
  };
}

function surveyParents_(ids) {
  return ids.map(function(id) {
    try {
      var node = DriveApp.getFileById(id);
      var out = { id: id, name: node.getName(), chain: [] };
      var parents = node.getParents();
      while (parents.hasNext() && out.chain.length < 10) {
        var folder = parents.next();
        out.chain.push({ id: folder.getId(), name: folder.getName() });
        parents = folder.getParents();
      }
      return out;
    } catch (e) {
      return { id: id, error: e.message };
    }
  });
}

/** Direct children of one folder; the caller walks the tree, keeping each request short. */
function surveyList_(folderId) {
  var folder = DriveApp.getFolderById(folderId);
  var deployer = surveyDeployerEmail_();
  var result = { folder: { id: folderId, name: folder.getName() }, files: [], folders: [] };
  var files = folder.getFiles();
  while (files.hasNext()) {
    var file = files.next();
    var entry = surveyEntry_(file, deployer);
    entry.mimeType = file.getMimeType();
    if (entry.mimeType === 'application/vnd.google-apps.shortcut') entry.targetId = file.getTargetId();
    result.files.push(entry);
  }
  var folders = folder.getFolders();
  while (folders.hasNext()) result.folders.push(surveyEntry_(folders.next(), deployer));
  return result;
}

function surveyForm_(form) {
  var out = { id: form.getId(), accepting: form.isAcceptingResponses() };
  var responses = form.getResponses();
  out.responseCount = responses.length;
  out.latestResponse = responses.length ? surveyIso_(responses[responses.length - 1].getTimestamp()) : null;
  return out;
}

function surveyColumn_(sheet, column) {
  var last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, column, last - 1, 1).getValues().map(function(row) { return row[0]; });
}

function surveyConfig_(sheet, out) {
  var rows = sheet.getDataRange().getValues();
  rows.forEach(function(row) {
    if (row[0] === 'NameSpace') out.nameSpace = String(row[1] || '');
    if (row[0] === 'LogFile') {
      var match = String(row[1] || '').match(/\/d\/([a-zA-Z0-9_-]+)/);
      if (match) out.logFileId = match[1];
    }
  });
}

function surveySpreadsheet_(id) {
  var ss = SpreadsheetApp.openById(id);
  var out = { id: id, tabs: [], forms: [] };
  var formUrls = {};
  var ssFormUrl = ss.getFormUrl();
  if (ssFormUrl) formUrls[ssFormUrl] = true;
  ss.getSheets().forEach(function(sheet) {
    var url = sheet.getFormUrl();
    if (url) formUrls[url] = true;
    out.tabs.push({ name: sheet.getName(), hidden: sheet.isSheetHidden(), hasForm: !!url });
  });
  Object.keys(formUrls).forEach(function(url) {
    try {
      out.forms.push(surveyForm_(FormApp.openByUrl(url)));
    } catch (e) {
      out.forms.push({ error: e.message });
    }
  });

  var trackerDb = ss.getSheetByName('TrackerDB') || ss.getSheetByName('Links');
  if (trackerDb) {
    out.trackerDb = surveyPickColumns_(trackerDb.getDataRange().getValues(), {
      name: ['SpreadsheetName', 'Spreadsheet Name'],
      sheetId: ['SheetId', 'Spreadsheet ID'],
      startDate: ['StartDate', 'Month'],
      formId: ['FormId', 'Form ID'],
    });
  }
  var namespaceDb = ss.getSheetByName('NamespaceDB');
  if (namespaceDb) {
    out.namespaceDb = surveyPickColumns_(namespaceDb.getDataRange().getValues(), {
      nameSpace: ['NameSpace'], templateId: ['TemplateId'], kind: ['Kind'],
    });
  }
  var config = ss.getSheetByName('Config');
  if (config) surveyConfig_(config, out);

  var activity = ss.getSheetByName('Activity');
  if (activity) {
    var when = surveyColumn_(activity, 1);
    var messages = surveyColumn_(activity, 3);
    out.activity = surveyTally_(when.map(function(w, i) { return [w, surveyActivityKind_(messages[i])]; }));
  }
  var responses = ss.getSheetByName('Responses');
  if (responses) {
    var stamps = surveyColumn_(responses, 1).filter(function(v) { return v instanceof Date; });
    out.responses = surveyTally_(stamps.map(function(v) { return [v, 'rows']; })).rows || { count: 0, latest: null };
  }
  if (out.logFileId) {
    try {
      var logFile = DriveApp.getFileById(out.logFileId);
      out.logFile = {
        updated: surveyIso_(logFile.getLastUpdated()),
        entries: surveyLogFileTally_(logFile.getBlob().getDataAsString()),
      };
    } catch (e) {
      out.logFile = { error: e.message };
    }
  }
  return out;
}

function surveyInspect_(ids) {
  return ids.map(function(id) {
    try {
      var mimeType = DriveApp.getFileById(id).getMimeType();
      if (mimeType === SURVEY_SHEET_MIME_) return surveySpreadsheet_(id);
      if (mimeType === SURVEY_FORM_MIME_) return { id: id, forms: [surveyForm_(FormApp.openById(id))] };
      return { id: id, skipped: mimeType };
    } catch (e) {
      return { id: id, error: e.message };
    }
  });
}

/** @param {{mode:string, ids:string[]=, folderId:string=}} payload */
function surveyDriveFolder_(payload) {
  if (payload.mode === 'list' && payload.folderId) {
    return Object.assign({ ok: true }, surveyList_(payload.folderId));
  }
  if ((payload.mode === 'parents' || payload.mode === 'inspect') && Array.isArray(payload.ids)) {
    var run = payload.mode === 'parents' ? surveyParents_ : surveyInspect_;
    return { ok: true, results: run(payload.ids) };
  }
  return { ok: false, error: 'mode must be parents|inspect (with ids) or list (with folderId)' };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    surveyActivityKind_: surveyActivityKind_,
    surveyTally_: surveyTally_,
    surveyLogFileTally_: surveyLogFileTally_,
    surveySpreadsheet_: surveySpreadsheet_,
    surveyDriveFolder_: surveyDriveFolder_,
  };
}
