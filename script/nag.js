/**
 * Daily NAG processing.
 * - setupDailyNagTrigger(): installs a daily trigger at 10:00 local time
 * - sendNagEmail(): invoked by trigger; for each team, if anyone on the team
 *   has not checked in for the previous day, email all team members who opted
 *   into the "NAG Email?" column with a list of missing people.
 */

var gasRequire_ = (typeof require === 'function') ? require('./GasRequire.js').gasRequire_ : globalThis.gasRequire_;
var nagUtilitiesModule_ = gasRequire_('./Utilities.js', ['sendConfiguredEmail_', 'openAppConfigSheet_', 'readEmailDeliveryPolicyFromSheet_', 'buildEmailRecipientList_', 'sanitizeEmailDisplayName_', 'resolveWebAppBaseUrl_', 'buildStaticCheckinUrl_', 'buildHomeScreenNudge_']);

var sendConfiguredEmail_ = nagUtilitiesModule_.sendConfiguredEmail_;
var openAppConfigSheet_ = nagUtilitiesModule_.openAppConfigSheet_;
var readEmailDeliveryPolicyFromSheet_ = nagUtilitiesModule_.readEmailDeliveryPolicyFromSheet_;
var buildEmailRecipientList_ = nagUtilitiesModule_.buildEmailRecipientList_;
var sanitizeEmailDisplayName_ = nagUtilitiesModule_.sanitizeEmailDisplayName_;
var resolveWebAppBaseUrl_ = nagUtilitiesModule_.resolveWebAppBaseUrl_;
var buildStaticCheckinUrl_ = nagUtilitiesModule_.buildStaticCheckinUrl_;
var buildHomeScreenNudge_ = nagUtilitiesModule_.buildHomeScreenNudge_;
var nagResponseUtilsModule_ = gasRequire_('./response_utils.js', ['getResponseEmailValue_', 'getResponseValue_', 'getOptionalResponseValue_', 'resolveResponseColumns']);
var getResponseEmailValue_ = nagResponseUtilsModule_.getResponseEmailValue_;
var getResponseValue_nag_ = nagResponseUtilsModule_.getResponseValue_;
var getOptionalResponseValue_nag_ = nagResponseUtilsModule_.getOptionalResponseValue_;
var resolveResponseColumns_nag_ = nagResponseUtilsModule_.resolveResponseColumns;
var nagTeamRosterModule_ = gasRequire_('./teamRoster.js', ['isSoloTeam_', 'SOLO_TEAM_LABEL_']);
var isSoloTeam_nag_ = nagTeamRosterModule_.isSoloTeam_;
var SOLO_TEAM_LABEL_nag_ = nagTeamRosterModule_.SOLO_TEAM_LABEL_;

function setupDailyNagTrigger() {
  clearDailyNagTrigger();
  ScriptApp.newTrigger('sendNagEmail')
    .timeBased()
    .everyDays(1)
    .inTimezone(Session.getScriptTimeZone())
    .atHour(10)
    .nearMinute(0)
    .create();
}

function clearDailyNagTrigger() {
  var existingTriggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existingTriggers.length; i++) {
    if (existingTriggers[i].getHandlerFunction() === 'sendNagEmail') {
      ScriptApp.deleteTrigger(existingTriggers[i]);
    }
  }
}

function isYesLike_(val) {
  if (val === undefined || val === null) return false;
  var s = String(val).trim().toLowerCase();
  return s === 'yes' || s === 'y' || s === 'true' || s.indexOf('yes') === 0;
}

function sanitizeNagRecipientEmail_(email) {
  var flattened = String(email || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (/[<>\",;]/.test(flattened)) return '';
  var cleaned = flattened.replace(/\s+/g, '');
  if (!cleaned) return '';
  if (!/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(cleaned)) return '';
  return cleaned.toLowerCase();
}

function sanitizeNagDisplayName_(name) {
  return sanitizeEmailDisplayName_(name);
}

function buildNagRecipientList_(recipients) {
  return buildEmailRecipientList_(recipients);
}

function getNagDisplayNameFromResponse_(respRow, responseColumns, fallbackName) {
  var responseNameIndex = responseColumns && typeof responseColumns.F3_NAME === 'number'
    ? responseColumns.F3_NAME
    : -1;
  var responseName = responseNameIndex >= 0
    ? String((respRow && respRow[responseNameIndex]) || '').trim()
    : '';
  return responseName || String(fallbackName || '').trim();
}

function buildTrackerUrl_(ss, tracker) {
  return ss.getUrl() + '#gid=' + tracker.getSheetId();
}

function pickFunFactFromValues_(values, randomIndexFn) {
  if (!values || values.length < 2) return '';

  var dataRows = values.slice(1).filter(function(row) {
    return row && row.some(function(cell) {
      return String(cell || '').trim() !== '';
    });
  });

  if (dataRows.length === 0) return '';

  var index = randomIndexFn
    ? randomIndexFn(dataRows.length)
    : Math.floor(Math.random() * dataRows.length);
  var selected = dataRows[index] || [];
  var left = String(selected[0] || '').trim();
  var right = String(selected[1] || '').trim();
  var detail = right ? (left + ' - ' + right) : left;

  return detail ? ('Fun fact: ' + detail) : '';
}

function readRandomFunFact_(ss) {
  var funFacts = ss.getSheetByName('FunFacts');
  if (!funFacts) return '';
  return pickFunFactFromValues_(funFacts.getDataRange().getValues());
}

function escapeHtmlForEmail_(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The one derivation of the check-in page URL for every reminder rendering ('' when no web app URL). */
function buildNagCheckinUrl_() {
  var webAppBaseUrl = resolveWebAppBaseUrl_ ? resolveWebAppBaseUrl_() : '';
  return webAppBaseUrl
    ? ((buildStaticCheckinUrl_ && buildStaticCheckinUrl_(webAppBaseUrl)) || (webAppBaseUrl + '?cmd=checkin'))
    : '';
}

function renderReminderEmailHtmlFallback_(options) {
  var missingItems = (options.missing || []).map(function(member) {
    var goal = member.who ? (' - goal: ' + escapeHtmlForEmail_(member.who)) : '';
    return '<li><strong>' + escapeHtmlForEmail_(member.name) + '</strong>' + goal + '</li>';
  }).join('');
  var checkinUrl = buildNagCheckinUrl_();
  var homeScreen = buildHomeScreenNudge_();
  var trackerUrl = escapeHtmlForEmail_(options.trackerUrl);

  var ctaBlock = checkinUrl
    ? ('<p>The quickest way to log your Daily Challenge is the Go30 check-in page. Enter your F3 name once, then ' + homeScreen.phrase + ' &mdash; it will remember you, so you never have to type your name again.'
        + (homeScreen.guideHtml ? (' ' + homeScreen.guideHtml + '.') : '') + '</p>'
        + '<p><a href="' + escapeHtmlForEmail_(checkinUrl) + '">Open check-in &amp; dashboard</a></p>'
        + '<p style="font-size:13px;color:#555;">Prefer the older sheet interface? You can still <a href="' + trackerUrl + '">open the Tracker sheet</a> directly.</p>')
    : ('<p><a href="' + trackerUrl + '">Open the tracker</a></p>');

  return [
    '<!DOCTYPE html>',
    '<html><body style="font-family:Arial,sans-serif;color:#222;line-height:1.5;">',
    options.funFact ? ('<p style="font-weight:bold;">' + escapeHtmlForEmail_(options.funFact) + '</p>') : '',
    options.solo
      ? ('<p>Hi ' + escapeHtmlForEmail_(options.missing[0].name) + ',</p>')
      : ('<p>Men of ' + escapeHtmlForEmail_(options.teamName) + ',</p>'),
    options.solo
      ? ('<p>This is a quick reminder that you have not yet checked in for ' + escapeHtmlForEmail_(options.targetDateString) + ':</p>')
      : ('<p>This is a quick reminder that the following teammates have not yet checked in for ' + escapeHtmlForEmail_(options.targetDateString) + ':</p>'),
    '<ul>' + missingItems + '</ul>',
    ctaBlock,
    '<p>If you already checked in and your entry is not showing yet, just update it on the check-in page or in the tracker.</p>',
    '<p>' + (options.solo ? 'This reminder was sent to you because you opted in to nag emails.' : 'This reminder was sent only to teammates who explicitly opted in to nag emails.') + '</p>',
    '<p>Stay after it,<br>F3 Go30</p>',
    '</body></html>'
  ].join('');
}

function renderReminderEmailHtml_(options) {
  if (typeof HtmlService === 'undefined' || !HtmlService.createTemplateFromFile) {
    return renderReminderEmailHtmlFallback_(options);
  }

  var template = HtmlService.createTemplateFromFile('ReminderEmailTemplate');
  template.solo = !!options.solo;
  template.teamName = options.teamName;
  template.targetDateString = options.targetDateString;
  template.trackerUrl = options.trackerUrl;
  template.checkinUrl = buildNagCheckinUrl_();
  var homeScreen = buildHomeScreenNudge_();
  template.homeScreenPhrase = homeScreen.phrase;
  template.homeScreenGuideUrl = homeScreen.guideUrl;
  template.funFact = options.funFact;
  template.missing = options.missing || [];
  template.appVersion = typeof APP_VERSION !== 'undefined' ? APP_VERSION : '';
  return template.evaluate().getContent();
}

function buildReminderEmailTemplate_(options) {
  var subject = 'Go30 Reminder; Missing check-in for ' + options.targetDateString;
  var bodyLines = [];

  if (options.funFact) bodyLines.push(options.funFact, '');
  if (options.solo) {
    bodyLines.push('Hi ' + options.missing[0].name + ',');
    bodyLines.push('');
    bodyLines.push('This is a quick reminder that you have not yet checked in for ' + options.targetDateString + ':');
  } else {
    bodyLines.push('Men of ' + options.teamName + ',');
    bodyLines.push('');
    bodyLines.push('This is a quick reminder that the following teammates have not yet checked in for ' + options.targetDateString + ':');
  }
  bodyLines.push('');

  options.missing.forEach(function(member) {
    var line = '- ' + member.name;
    if (member.who) line += ' (goal: ' + member.who + ')';
    bodyLines.push(line);
  });

  bodyLines.push('');

  var plainCheckinUrl = buildNagCheckinUrl_();
  if (plainCheckinUrl) {
    bodyLines.push('The quickest way to log your Daily Challenge is the Go30 check-in page. Enter your');
    bodyLines.push('F3 name once, then ' + buildHomeScreenNudge_().phrase + ' - it will remember you, so');
    bodyLines.push('you never have to type your name again:');
    bodyLines.push(plainCheckinUrl);
    if (buildHomeScreenNudge_().guideText) {
      bodyLines.push('');
      bodyLines.push(buildHomeScreenNudge_().guideText);
    }
    bodyLines.push('');
    bodyLines.push('Prefer the older sheet interface? You can still open the Tracker sheet directly:');
    bodyLines.push(options.trackerUrl);
  } else {
    bodyLines.push('Open the tracker here:');
    bodyLines.push(options.trackerUrl);
  }

  bodyLines.push('');
  bodyLines.push('If you already checked in and your entry is not showing yet, just update it on the check-in page or in the tracker.');
  bodyLines.push('');
  bodyLines.push(options.solo
    ? 'This reminder was sent to you because you opted in to nag emails.'
    : 'This reminder was sent only to teammates who explicitly opted in to nag emails.');
  bodyLines.push('');
  bodyLines.push('Stay after it,');
  bodyLines.push('F3 Go30');

  return {
    subject: subject,
    body: bodyLines.join('\n'),
    htmlBody: renderReminderEmailHtml_(options)
  };
}

/**
 * Daily nag-email entry point. Resolves the TrackerDB row active for contextDate
 * (default: today) and sends against that tracker's own spreadsheet — never the
 * active/bound spreadsheet (ADR-010). Lookup failures (zero or ambiguous TrackerDB
 * matches) propagate as a thrown/logged error rather than silently no-op'ing.
 * @param {Date|string=} contextDate Defaults to now.
 */
function sendNagEmail(contextDate) {
  return GasLogger.run('sendNagEmail', function() {
    return sendNagEmail_(contextDate);
  });
}

function sendNagEmail_(contextDate) {
  // Nag checks YESTERDAY's column, not today's — must dispatch on yesterday's date, or a
  // run on the 1st/2nd of a month resolves to the brand-new (wrong) tracker instead of the
  // one that actually has yesterday's data (month-boundary dispatch bug).
  // Guard against GAS trigger event objects: time-based triggers pass a TriggerEvent as the
  // first arg (truthy non-Date), so `new Date(contextDate)` would produce an Invalid Date.
  var today = contextDate instanceof Date ? contextDate
    : new Date(typeof contextDate === 'string' || typeof contextDate === 'number' ? contextDate : Date.now());
  var yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);

  var trackerRow = resolveTrackerForContextDate(yesterday);
  GasLogger.log('sendNagEmail.dispatch', { contextDate: today.toISOString(), targetDate: yesterday.toISOString(), sheetId: trackerRow.sheetId });
  var ss = SpreadsheetApp.openById(trackerRow.sheetId);
  return sendNagEmailForSpreadsheet_(ss, today);
}

/**
 * Runs the nag-email logic against an already-resolved tracker spreadsheet.
 * @param {Spreadsheet} ss Target tracker spreadsheet, resolved via TrackerDB.
 * @param {Date|string=} contextDate Defaults to now.
 */
function sendNagEmailForSpreadsheet_(ss, contextDate) {
  var tracker = ss.getSheetByName('Tracker');
  var responses = ss.getSheetByName('Responses');
  var configSheet = ss.getSheetByName('Config');
  if (!tracker || !responses) {
    GasLogger.log('sendNagEmail.missingSheet', { trackerFound: !!tracker, responsesFound: !!responses });
    return 0;
  }

  var configData = configSheet ? configSheet.getDataRange().getValues() : null;

  // Email delivery policy comes from the HOST (template) config, not the tracker.
  var hostConfigSheet = openAppConfigSheet_(ss);
  var deliveryPolicy = readEmailDeliveryPolicyFromSheet_(hostConfigSheet);

  var tz = ss.getSpreadsheetTimeZone();
  var today = contextDate instanceof Date ? contextDate
    : new Date(typeof contextDate === 'string' || typeof contextDate === 'number' ? contextDate : Date.now());
  var yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  var targetDateString = Utilities.formatDate(yesterday, tz, 'MM/dd/yyyy');
  var trackerUrl = buildTrackerUrl_(ss, tracker);

  // Find the column in row 3 that matches yesterday's date
  var lastCol = tracker.getLastColumn();
  var row3 = tracker.getRange(3, 1, 1, lastCol).getValues()[0];
  var dateCol = -1;
  for (var c = 0; c < row3.length; c++) {
    var v = row3[c];
    if (v instanceof Date) {
      var s = Utilities.formatDate(v, tz, 'MM/dd/yyyy');
      if (s === targetDateString) { dateCol = c + 1; break; }
    } else if (String(v || '').trim() === targetDateString) {
      dateCol = c + 1; break;
    }
  }

  if (dateCol === -1) {
    GasLogger.log('sendNagEmail.dateColumnNotFound', { spreadsheetId: ss.getId(), targetDateString: targetDateString });
    return 0;
  }

  var startRow = 4;
  var lastRow = tracker.getLastRow();
  if (lastRow < startRow) return 0;

  // Read tracker basics (Name, Team) and yesterday's column values
  var nameTeamRange = tracker.getRange(startRow, 1, lastRow - startRow + 1, Math.max(2, Math.min(2, tracker.getLastColumn())));
  var nameTeam = nameTeamRange.getValues();
  var dayVals = tracker.getRange(startRow, dateCol, lastRow - startRow + 1, 1).getValues();

  // Load responses to map latest info (email, NAG opt-in, WHO)
  var respData = responses.getDataRange().getValues();
  if (respData.length < 2) {
    GasLogger.log('sendNagEmail.responsesEmpty', {});
    return 0;
  }
  var responseColumns = resolveResponseColumns_nag_(respData[0]);
  var responseHeaders = respData[0];

  // Build latest response map by F3 Name (scan from bottom)
  var latestByName = {};
  for (var r = respData.length - 1; r >= 1; r--) {
    var row = respData[r];
    var name = String(getResponseValue_nag_(row, responseColumns, 'F3_NAME') || '').trim();
    if (!name) continue;
    if (!(name in latestByName)) latestByName[name] = row;
  }

  // Group by team
  var teams = {}; // teamName -> { members: [{name, email, who, nagOpt, checked}] }
  for (var i = 0; i < nameTeam.length; i++) {
    var name = String(nameTeam[i][0] || '').trim();
    if (!name) continue;
    var rawTeam = String(nameTeam[i][1] || '').trim();
    // Solo (blank or SOLO label) PAX share no team: bucketed together only to be mailed one by one.
    var team = isSoloTeam_nag_(rawTeam) ? SOLO_TEAM_LABEL_nag_ : rawTeam;
    var val = dayVals[i][0];
    var checked = (val === 1 || val === '1' || val === 0 || val === '0');

    var respRow = latestByName[name] || [];
    var email = getResponseEmailValue_(respRow, responseColumns, responseHeaders);
    var displayName = getNagDisplayNameFromResponse_(respRow, responseColumns, name);
    var nagOpt = isYesLike_(getOptionalResponseValue_nag_(respRow, responseColumns, 'NAG_EMAIL'));
    var who = String(getResponseValue_nag_(respRow, responseColumns, 'WHO') || '').trim();

    if (!teams[team]) teams[team] = { members: [], solo: isSoloTeam_nag_(rawTeam) };
    teams[team].members.push({ name: displayName, email: email, who: who, nagOpt: nagOpt, checked: checked });
  }

  var funFact = readRandomFunFact_(ss);

  var sentSummary = [];
  var totalEmailsSent = 0;
  for (var teamName in teams) {
    var group = teams[teamName];
    var missing = group.members.filter(function(m){ return !m.checked; });
    if (missing.length === 0) continue; // nobody missing, skip

    if (group.solo) {
      // F3Go30-0r48: each Solo PAX is reminded individually, naming only themselves.
      var soloSent = 0;
      missing.forEach(function(member) {
        if (!member.nagOpt || !member.email) return;
        if (!buildNagRecipientList_([member])) return;
        var soloMessage = buildReminderEmailTemplate_({
          solo: true,
          teamName: teamName,
          targetDateString: targetDateString,
          trackerUrl: trackerUrl,
          funFact: funFact,
          missing: [member]
        });
        try {
          sendConfiguredEmail_({
            policy: deliveryPolicy,
            recipients: [member],
            subject: soloMessage.subject,
            body: soloMessage.body,
            htmlBody: soloMessage.htmlBody,
            logLabel: 'sendNagEmail'
          });
          soloSent++;
        } catch (e) {
          GasLogger.log('sendNagEmail.sendFailed', { team: teamName, error: e.message });
        }
      });
      if (soloSent > 0) {
        sentSummary.push({ team: teamName, recipients: soloSent, missing: missing.length });
        totalEmailsSent += soloSent;
      }
      continue;
    }

    // Recipients are members who opted in and have an email
    var recipients = group.members.filter(function(m){ return m.nagOpt && m.email; });
    if (recipients.length === 0) continue; // no recipients

    var recipientList = buildNagRecipientList_(recipients);
    if (!recipientList) continue;

    var message = buildReminderEmailTemplate_({
      teamName: teamName,
      targetDateString: targetDateString,
      trackerUrl: trackerUrl,
      funFact: funFact,
      missing: missing
    });

    try {
      sendConfiguredEmail_({
        policy: deliveryPolicy,
        recipients: recipients,
        subject: message.subject,
        body: message.body,
        htmlBody: message.htmlBody,
        logLabel: 'sendNagEmail'
      });
      sentSummary.push({ team: teamName, recipients: recipients.length, missing: missing.length });
      totalEmailsSent += recipients.length;
    } catch (e) {
      GasLogger.log('sendNagEmail.sendFailed', { team: teamName, error: e.message });
    }
  }

  GasLogger.log('sendNagEmail.complete', { spreadsheetId: ss.getId(), date: targetDateString, emailsSent: totalEmailsSent, teamsNotified: sentSummary });
  return totalEmailsSent;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    buildTrackerUrl_: buildTrackerUrl_,
    pickFunFactFromValues_: pickFunFactFromValues_,
    buildReminderEmailTemplate_: buildReminderEmailTemplate_,
    buildNagCheckinUrl_: buildNagCheckinUrl_,
    sanitizeNagRecipientEmail_: sanitizeNagRecipientEmail_,
    sanitizeNagDisplayName_: sanitizeNagDisplayName_,
    buildNagRecipientList_: buildNagRecipientList_,
    getNagDisplayNameFromResponse_: getNagDisplayNameFromResponse_,
    sendNagEmail_: sendNagEmail_,
    sendNagEmailForSpreadsheet_: sendNagEmailForSpreadsheet_
  };
}
