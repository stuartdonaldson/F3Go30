// F3Go30-h4xt: script-properties writes go through ScriptProperties.js's invalidating facade, so
// the per-execution whole-store memo (getScriptPropertiesSnapshot_) can never serve a value this
// same execution has already overwritten. Resolved lazily inside the accessor because in GAS
// these are plain globals whose defining file may evaluate after this one.
var scriptPropertiesModule_util_ = (typeof require === 'function') ? require('./ScriptProperties.js') : null;
function scriptProps_util_() {
  return scriptPropertiesModule_util_ ? scriptPropertiesModule_util_.scriptPropertiesStore_() : scriptPropertiesStore_();
}

/**
 * Escapes HTML special characters in a string to prevent XSS when embedding
 * user-controlled values in innerHTML or HTML attribute values.
 */
function escapeHtml_(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Reads a variable from the Config sheet of the given spreadsheet.
 * Config sheet schema: column A = variable name, column B = primary value, column C = secondary value.
 * @param {Spreadsheet} spreadsheet - Required when data is not provided.
 * @param {string} variableName - Value to match in column A.
 * @param {Array[][]=} data - Optional pre-fetched Config sheet values (avoids a sheet read when
 *   doing multiple lookups; pass the result of configSheet.getDataRange().getValues()).
 * @returns {{primary: *, secondary: *}|null} Matched row values, or null if not found.
 */
function getConfigValue_(spreadsheet, variableName, data) {
  if (data) {
    if (typeof ManagedConfigSheet !== 'undefined' && ManagedConfigSheet && typeof ManagedConfigSheet.findValue === 'function') {
      return ManagedConfigSheet.findValue(variableName, data);
    }

    var rowIndex = findConfigRowIndex_(data, variableName);
    if (rowIndex === -1) return null;
    return {
      primary: data[rowIndex][1],
      secondary: data[rowIndex][2]
    };
  }
  if (!spreadsheet) {
    return null;
  }

  const config = openConfigSheet(spreadsheet);
  if (!config) {
    return null;
  }

  return config.getPair(variableName);
}

function findConfigRowIndex_(rows, variableName) {
  var target = String(variableName || '').trim();
  for (var i = 0; i < (rows || []).length; i++) {
    if (String(rows[i][0] || '').trim() === target) return i;
  }
  return -1;
}

function upsertConfigSheetRow_(configSheet, rows, key, primary, secondary) {
  var rowIndex = findConfigRowIndex_(rows, key);
  var nextPrimary = primary === undefined || primary === null ? '' : primary;
  var nextSecondary = secondary === undefined || secondary === null ? '' : secondary;

  if (rowIndex !== -1) {
    configSheet.getRange(rowIndex + 1, 2).setValue(nextPrimary);
    configSheet.getRange(rowIndex + 1, 3).setValue(nextSecondary);
    rows[rowIndex][1] = nextPrimary;
    rows[rowIndex][2] = nextSecondary;
    return rowIndex;
  }

  configSheet.appendRow([key, nextPrimary, nextSecondary]);
  rows.push([key, nextPrimary, nextSecondary]);
  return rows.length - 1;
}

function initializeConfigSheet_(configSheet) {
  if (!configSheet) return null;

  var values = configSheet.getDataRange().getValues();
  var rows = (values || []).map(function(row) {
    return [row[0] || '', row[1] || '', row[2] || ''];
  });
  var parentSpreadsheet = typeof configSheet.getParent === 'function' ? configSheet.getParent() : null;
  var activeSpreadsheetUrl = parentSpreadsheet && typeof parentSpreadsheet.getUrl === 'function'
    ? String(parentSpreadsheet.getUrl() || '').trim()
    : '';

  var siteQ = getConfigValue_(null, 'Site Q', rows) || { primary: '', secondary: '' };
  var nameSpace = getConfigValue_(null, 'NameSpace', rows) || { primary: '', secondary: '' };
  var logFile = getConfigValue_(null, 'LogFile', rows) || { primary: '', secondary: '' };
  var signupHcForm = getConfigValue_(null, 'Signup HC Form', rows) || { primary: '', secondary: '' };
  var sheetTemplate = getConfigValue_(null, 'Sheet Template', rows) || { primary: '', secondary: '' };
  var emailTestMode = getConfigValue_(null, 'Email Test Mode', rows);
  var legacyEmailTest = getConfigValue_(null, 'Email Test', rows);

  var emailPrimary = emailTestMode && emailTestMode.primary;
  if (!emailPrimary && legacyEmailTest && legacyEmailTest.primary) {
    emailPrimary = legacyEmailTest.primary;
  }
  if (!emailPrimary) emailPrimary = 'No';

  var emailSecondary = emailTestMode && emailTestMode.secondary;
  if (!emailSecondary && legacyEmailTest && legacyEmailTest.secondary) {
    emailSecondary = legacyEmailTest.secondary;
  }

  var sheetTemplatePrimary = sheetTemplate.primary;
  if (!sheetTemplatePrimary && activeSpreadsheetUrl) {
    sheetTemplatePrimary = activeSpreadsheetUrl;
  }

  upsertConfigSheetRow_(configSheet, rows, 'NameSpace', nameSpace.primary, nameSpace.secondary);
  upsertConfigSheetRow_(configSheet, rows, 'Site Q', siteQ.primary, siteQ.secondary);
  upsertConfigSheetRow_(configSheet, rows, 'LogFile', logFile.primary, logFile.secondary);
  upsertConfigSheetRow_(configSheet, rows, 'Signup HC Form', signupHcForm.primary, signupHcForm.secondary);
  upsertConfigSheetRow_(configSheet, rows, 'Sheet Template', sheetTemplatePrimary, sheetTemplate.secondary);
  upsertConfigSheetRow_(configSheet, rows, 'Email Test Mode', emailPrimary, emailSecondary);

  return rows;
}

function isConfigYesLike_(val) {
  if (val === undefined || val === null) return false;
  var s = String(val).trim().toLowerCase();
  return s === 'yes' || s === 'y' || s === 'true' || s === '1' || s.indexOf('yes') === 0;
}

function sanitizePolicyEmailAddress_(email) {
  var flattened = String(email || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (/[<>\",;]/.test(flattened)) return '';
  var cleaned = flattened.replace(/\s+/g, '');
  if (!cleaned) return '';
  if (!/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(cleaned)) return '';
  return cleaned.toLowerCase();
}

function sanitizeEmailDisplayName_(name) {
  var flattened = String(name || '').replace(/[\r\n\t]+/g, ' ').trim();
  if (!flattened) return '';

  var normalized = typeof flattened.normalize === 'function'
    ? flattened.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    : flattened;

  return normalized
    .replace(/[^A-Za-z0-9 ._'()-]+/g, ' ')
    .replace(/[<>",;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildEmailRecipientList_(recipients) {
  if (typeof recipients === 'string') return String(recipients || '').trim();

  return (recipients || []).map(function(recipient) {
    var email = sanitizePolicyEmailAddress_(recipient && recipient.email);
    if (!email) return '';

    var displayName = sanitizeEmailDisplayName_(recipient && recipient.name);
    return displayName ? (displayName + ' <' + email + '>') : email;
  }).filter(function(entry) {
    return !!entry;
  }).join(',');
}

function getFirstConfigValue_(spreadsheet, variableNames, configData, configReader) {
  var names = variableNames || [];
  for (var i = 0; i < names.length; i++) {
    var value = configReader(spreadsheet || null, names[i], configData);
    if (value) return value;
  }
  return null;
}

function readEmailDeliveryPolicy_(spreadsheet, configData) {
  var configReader = getConfigValue_;
  if (!configData && typeof globalThis !== 'undefined' && typeof globalThis.getConfigValue_ === 'function' && globalThis.getConfigValue_ !== getConfigValue_) {
    configReader = globalThis.getConfigValue_;
  }

  var testModeConfig = getFirstConfigValue_(spreadsheet, ['Email Test Mode', 'Email Test'], configData, configReader);
  var siteQConfig = configReader(spreadsheet || null, 'Site Q', configData);

  return {
    emailTestMode: isConfigYesLike_(testModeConfig && (testModeConfig.primary || testModeConfig.secondary)),
    siteQEmail: sanitizePolicyEmailAddress_(siteQConfig && siteQConfig.secondary),
    siteQName: String(siteQConfig && siteQConfig.primary || '').trim()
  };
}

/**
 * Returns the ManagedConfigSheet for the authoritative config spreadsheet.
 * When IS_TEMPLATE_HOST is set, config always comes from the template (active spreadsheet).
 * Otherwise falls back to the provided tracker spreadsheet.
 * @param {Spreadsheet=} trackerSpreadsheet - Tracker spreadsheet (used only when not template host).
 * @returns {ManagedConfigSheet|null}
 */
function openAppConfigSheet_(trackerSpreadsheet) {
  var isTemplateHost = PropertiesService.getScriptProperties().getProperty('IS_TEMPLATE_HOST') === 'true';
  return openConfigSheet(isTemplateHost ? undefined : trackerSpreadsheet);
}

/**
 * Reads the email delivery policy from a ManagedConfigSheet using typed accessors.
 * Use in place of readEmailDeliveryPolicy_() when the config sheet is already resolved
 * via openAppConfigSheet_().
 * @param {ManagedConfigSheet|null} configSheet
 * @returns {{emailTestMode: boolean, siteQEmail: string, siteQName: string}}
 */
function readEmailDeliveryPolicyFromSheet_(configSheet) {
  var testModeVal = configSheet && (
    configSheet.getValue('Email Test Mode') || configSheet.getValue('Email Test')
  );
  var siteQPair = configSheet && configSheet.getPair('Site Q');
  return {
    emailTestMode: isConfigYesLike_(testModeVal),
    siteQEmail: sanitizePolicyEmailAddress_(siteQPair && siteQPair.secondary),
    siteQName: String(siteQPair && siteQPair.primary || '').trim()
  };
}

function buildTestModeNoticeText_(recipientList) {
  return 'TEST MODE - Intended Recipients: ' + String(recipientList || '').trim();
}

function buildTestModeNoticeHtml_(recipientList) {
  return [
    '<div style="margin:0 0 16px;padding:12px 14px;border:2px solid #b42318;background:#fef3f2;color:#7a271a;font-weight:bold;">',
    escapeHtml_(buildTestModeNoticeText_(recipientList)),
    '</div>'
  ].join('');
}

function prependEmailHtmlNotice_(htmlBody, noticeHtml) {
  var html = String(htmlBody || '');
  if (!noticeHtml) return html;

  if (/<body[^>]*>/i.test(html)) {
    return html.replace(/<body[^>]*>/i, function(match) {
      return match + noticeHtml;
    });
  }

  return noticeHtml + html;
}

function prepareOutboundEmailDelivery_(options) {
  var policy = options && options.policy || readEmailDeliveryPolicy_(options && options.spreadsheet, options && options.configData);
  var intendedRecipients = buildEmailRecipientList_(options && (options.recipients || options.recipientList));
  var subject = String(options && options.subject || '');
  var body = String(options && options.body || '');
  var htmlBody = String(options && options.htmlBody || '');

  if (!intendedRecipients) {
    return { ok: false, error: 'No intended recipients configured for outbound email.' };
  }

  if (!policy.emailTestMode) {
    var message = { to: intendedRecipients, subject: subject, body: body };
    if (htmlBody) message.htmlBody = htmlBody;
    return {
      ok: true,
      message: message,
      intendedRecipients: intendedRecipients,
      effectiveRecipients: intendedRecipients,
      testMode: false
    };
  }

  if (!policy.siteQEmail) {
    return { ok: false, error: 'Email test mode is enabled but Site Q email is missing or invalid.' };
  }

  var noticeText = buildTestModeNoticeText_(intendedRecipients);
  var noticeHtml = buildTestModeNoticeHtml_(intendedRecipients);

  // F3Go30-ckq7: only build a TEST MODE htmlBody when the caller actually supplied one.
  // Unconditionally calling prependEmailHtmlNotice_ on an empty htmlBody used to produce a
  // non-empty (but content-less) HTML part for every body-only caller (handleSiteFeedback_ is
  // the only one) — an HTML-capable client renders that empty part instead of the plain-text
  // `body`, so in test mode the email showed ONLY the red TEST MODE banner and nothing else,
  // and outside test mode it showed nothing at all. See prepareOutboundEmailDelivery_'s other
  // branch above for the same fix on the non-test-mode path.
  var testModeMessage = { to: policy.siteQEmail, subject: '[TEST MODE] ' + subject, body: noticeText + '\n\n' + body };
  if (htmlBody) testModeMessage.htmlBody = prependEmailHtmlNotice_(htmlBody, noticeHtml);

  return {
    ok: true,
    message: testModeMessage,
    intendedRecipients: intendedRecipients,
    effectiveRecipients: policy.siteQEmail,
    testMode: policy.emailTestMode
  };
}

function sendConfiguredEmail_(options) {
  var delivery = prepareOutboundEmailDelivery_(options);
  if (!delivery.ok) {
    throw new Error(delivery.error);
  }

  try {
    MailApp.sendEmail(delivery.message);
  } catch (err) {
    if (!options || !options.allowPlainTextFallback || !delivery.message.htmlBody) {
      throw err;
    }

    Logger.log((options.logLabel || 'sendConfiguredEmail_') + ': html send failed — ' + err.message);
    MailApp.sendEmail(delivery.message.to, delivery.message.subject, delivery.message.body);
    delivery.fellBackToPlainText = true;
  }

  // Metadata only — never subject/body, which may contain PAX names. Recipients are
  // masked (see GasLogger.js maskRecipientListForLog_) since GasLogger.log() data must
  // never contain a raw email address.
  GasLogger.log((options && options.logLabel || 'sendConfiguredEmail_') + '.sent', {
    testMode: delivery.testMode,
    effectiveRecipients: maskRecipientListForLog_(delivery.effectiveRecipients),
    fellBackToPlainText: !!delivery.fellBackToPlainText
  });

  return delivery;
}

/**
 * Builds the Slack copy-paste message for autoGenerateNextMonthTracker_. The signup web app
 * URL is the primary, stable entry point PAX should use to sign up themselves; the tracker
 * link lets them see where their commit will land. No HC form link (ADR-024 retired the Form).
 * @param {number} year - Full year (e.g. 2026).
 * @param {string} month - Long month name (e.g. 'April').
 * @param {string} signupUrl - Stable, NameSpace-derived signup short URL.
 * @param {string} trackerUrl - Tracker sheet URL (TinyURL preferred).
 * @returns {string} Slack message text.
 */
function buildSignupSlackMessage_(year, month, signupUrl, trackerUrl) {
  const prefix = year + ' ' + month;
  var lines = [
    prefix + ' Hard Commit Signup is open!',
    '',
    'Sign up here: ' + signupUrl,
    '',
    prefix + ' Tracker: ' + trackerUrl
  ];
  return lines.join('\n');
}

/**
 * Manual developer tool: exercises GasLogger's flush/newLog/execId behavior by hand from
 * the GAS editor (Run > testGasLogger). Not wired to any automated test — that behavior is
 * covered by the Node unit test on buildAxiomRows_ (test/test_gas_logger.js), and the live
 * pipe itself (Axiom or Drive, whichever is configured) is checked passively by
 * test/test_gas_logger_axiom.py (see docs/OPERATIONS.md §GasLogger live test, F3Go30-kq0t) —
 * neither drives this function. Kept for ad-hoc sanity checks; inspect the Drive folder or
 * Axiom directly (`python tools/query_axiom.py --name normal --since 5m`) to see the output.
 *
 * Tags entries with F3GO30_TEST_RUN_ID='gaslogger-test' so they are identifiable if you go
 * looking, then clears it in a finally — the tag must not outlive this run (F3Go30-5xmk).
 */
function testGasLogger() {
  scriptProps_util_().setProperty('F3GO30_TEST_RUN_ID', 'gaslogger-test');
  try {
    GasLogger.init('testGasLogger');

    // AC2: Normal run — two entries flushed together into one Drive file.
    GasLogger.log('normal.first', { scenario: 'normal' });
    GasLogger.log('normal.second', { scenario: 'normal' });
    GasLogger.flush();

    // AC3: Inline flush — entry written to Drive immediately.
    GasLogger.log('inline.flush', { scenario: 'inline' }, true);

    // AC4: newLog reset — newlog.before and newlog.after land in separate Drive files.
    GasLogger.log('newlog.before', { scenario: 'newlog' }, true, true);
    GasLogger.log('newlog.after', { scenario: 'newlog' }, true);

    Logger.log('[testGasLogger_] complete — check Drive folder for runId=gaslogger-test');
  } finally {
    // F3Go30-5xmk: clear the tag in a finally, so an exception mid-run cannot leave it set.
    // Every entry above captured its runId at GasLogger.init()/log() time and the last log call
    // flushes inline, so deleting here cannot strip the tag off this run's own output — it only
    // stops the NEXT execution inheriting it. Leaving it set is what tagged ~2 weeks of real PROD
    // traffic as runId=gaslogger-test, making production indistinguishable from test traffic in
    // Axiom until it was cleared by hand on 2026-09-13.
    scriptProps_util_().deleteProperty('F3GO30_TEST_RUN_ID');
    Logger.log('[testGasLogger_] F3GO30_TEST_RUN_ID cleared');
  }
}

/**
 * Resolves the evergreen check-in/signup webapp base URL — same source WebApp.js's own landing
 * page uses for its signupUrl/checkinUrl links (script/WebApp.js:42-43). Falls back to '' rather
 * than throwing when PropertiesService/ScriptApp aren't available (e.g. under Node tests without
 * GAS globals), so callers can simply omit a link when this returns falsy.
 */
function resolveWebAppBaseUrl_() {
  if (typeof PropertiesService === 'undefined') return '';
  var configured = PropertiesService.getScriptProperties().getProperty('WEBAPP_URL');
  if (configured) return configured;
  if (typeof ScriptApp === 'undefined') return '';
  return ScriptApp.getService().getUrl() || '';
}

/**
 * Resolves the static check-in front end's base URL (STATIC_PAGES_BASE_URL_, version.js) for
 * the current deployment target — 'prod/' for the Template, 'sit/' otherwise, always
 * trailing-slash. Returns '' if STATIC_PAGES_BASE_URL_ isn't loaded (e.g. Node tests without
 * version.js's globals), mirroring resolveWebAppBaseUrl_'s "omit the link" fallback contract.
 */
function resolveStaticCheckinBaseUrl_() {
  if (typeof STATIC_PAGES_BASE_URL_ === 'undefined') return '';
  var envPath = (typeof APP_DEPLOY_TARGET !== 'undefined' && APP_DEPLOY_TARGET === 'TEMPLATE') ? 'prod' : 'sit';
  return STATIC_PAGES_BASE_URL_ + envPath + '/';
}

/**
 * Joins [key, value] pairs into a query string, in order, skipping any pair whose value is
 * falsy — the one place buildStaticCheckinUrl_ and buildStaticSignupUrl_ turn their opts into a
 * URL, so the two builders can't drift into different escaping or separator logic (F3Go30-9jsa).
 * Returns '' (not '?') when every pair is skipped, so callers control whether/how a prefix like
 * `?cmd=signup` is glued on.
 * @param {Array<[string, string]>} pairs
 */
function joinQueryParams_(pairs) {
  var parts = [];
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i][1]) parts.push(pairs[i][0] + '=' + encodeURIComponent(pairs[i][1]));
  }
  return parts.join('&');
}

/**
 * Builds a check-in link that opens the static check-in front end (GitHub Pages) wrapping the
 * given GAS webapp base URL as its API backend, instead of the GAS-hosted ?cmd=checkin page
 * directly — every PAX-facing generated check-in link (nag/signup emails, the home landing
 * page, the signup app's own links) should go through this rather than building `?cmd=checkin`
 * by hand, so they all move to the static front end together. Query params mirror what
 * static-pages/src/index.html reads (STATIC_PARAMS_): id, ns, contextDate. No `webapp=` param
 * is emitted (F3Go30-9jsa) — the static build already bakes each env's own /exec URL in as its
 * default backend (F3Go30-6bl6), and resolveStaticCheckinBaseUrl_ already sends this same
 * webAppBaseUrl's env to the matching sit/ or prod/ static path, so a GAS-generated link
 * carrying its own env's backend URL again is redundant. webAppBaseUrl is still required as the
 * availability gate (an unconfigured GAS deployment has nothing to hand off to). The static
 * page's own STATIC_PARAMS_.get('webapp') override is untouched, so old bookmarked links that
 * still carry the param keep working. Returns '' if either the static base or webAppBaseUrl is
 * unavailable, so callers can omit the link.
 * @param {string} webAppBaseUrl
 * @param {{id: string=, ns: string=, contextDate: string=}=} opts
 */
function buildStaticCheckinUrl_(webAppBaseUrl, opts) {
  var staticBase = resolveStaticCheckinBaseUrl_();
  if (!staticBase || !webAppBaseUrl) return '';
  opts = opts || {};
  var query = joinQueryParams_([
    ['id', opts.id],
    ['ns', opts.ns],
    ['contextDate', opts.contextDate],
  ]);
  return staticBase + (query ? '?' + query : '');
}

/**
 * The one source for "save Go30 to your phone" copy shared by the reminder email, the signup
 * confirmation email and (by link) the static pages (F3Go30-b8zp). The tap-by-tap steps live in
 * exactly one place: static-pages/src/how-it-works.html #save-to-home-screen. Everything else says
 * `phrase` and links to `guideUrl`, so a menu-wording fix is made once. guideUrl is '' when the
 * static host is unavailable (Node tests, unconfigured deployments) so callers omit the link.
 * @returns {{phrase: string, guideUrl: string, guideText: string, guideHtml: string}}
 */
function buildHomeScreenNudge_() {
  var staticBase = resolveStaticCheckinBaseUrl_();
  var guideUrl = staticBase ? (staticBase + 'how-it-works.html#save-to-home-screen') : '';
  return {
    phrase: 'bookmark it or Add to Home Screen',
    guideUrl: guideUrl,
    guideText: guideUrl ? ('Step-by-step instructions for iPhone and Android: ' + guideUrl) : '',
    guideHtml: guideUrl ? ('<a href="' + guideUrl + '">Step-by-step instructions for iPhone and Android</a>') : ''
  };
}

/**
 * Signup counterpart to buildStaticCheckinUrl_ (ADR-018 §7) — same static front end
 * (static-pages/src/index.html), same GitHub Pages host resolved by
 * resolveStaticCheckinBaseUrl_ (signup is a step within that one page, not a second static
 * page), just opened with `cmd=signup` instead of defaulting to check-in. No `webapp=` param
 * (F3Go30-9jsa) — see buildStaticCheckinUrl_ for why. Returns '' under the same conditions
 * buildStaticCheckinUrl_ does (static host or webAppBaseUrl unavailable) — practically Node-test
 * only, since every real deployment has both configured (DR-04, 2026-08-04, removed the
 * GAS-rendered SignupApp.html fallback that used to absorb this case).
 * @param {string} webAppBaseUrl
 * @param {{id: string=, ns: string=, contextDate: string=, targetMonth: string=, autoStart: boolean=}=} opts
 */
function buildStaticSignupUrl_(webAppBaseUrl, opts) {
  var staticBase = resolveStaticCheckinBaseUrl_();
  if (!staticBase || !webAppBaseUrl) return '';
  opts = opts || {};
  var query = joinQueryParams_([
    ['cmd', 'signup'],
    ['id', opts.id],
    ['ns', opts.ns],
    ['contextDate', opts.contextDate],
    ['targetMonth', opts.targetMonth],
    ['autoStart', opts.autoStart ? '1' : ''],
  ]);
  return staticBase + '?' + query;
}

/**
 * Shared doGet-params-to-static-url forwarding path (F3Go30-ubwl.2, generalized from the
 * signup-only buildStaticSignupRedirectUrl_ so signup, check-in, and home all carry an arrival's
 * query string across to the static front end through one implementation, not three). Maps a
 * doGet request's own query parameters onto whichever static-url builder the caller passes
 * (buildStaticSignupUrl_ or buildStaticCheckinUrl_) — targetMonth/autoStart/id/ns/contextDate all
 * change what the static page does, so a redirect that dropped them would be a different request,
 * not the same one. buildStaticCheckinUrl_ simply ignores the signup-only targetMonth/autoStart
 * fields it doesn't read.
 *
 * Returns '' — meaning "no static URL could be built" (static host unconfigured, or no webapp
 * URL) — only under Node tests in practice; every real deployment has both. DR-04 (2026-08-04)
 * removed the GAS-rendered SignupApp.html/CheckinApp.html/IdentityCore.html fallback templates
 * these routes used to render on '', along with the `?static=0` opt-out that used to keep that
 * fallback reachable — there is no GAS page left to opt into, so the caller's only remaining
 * option on '' is renderStaticUnavailable_ (WebApp.js).
 *
 * Every non-empty result carries `from=gas` (F3Go30-ubwl §Marker param) so the static page can
 * render the bookmark advisory (F3Go30-ubwl.3).
 * @param {function(string, Object=): string} staticUrlBuilder buildStaticSignupUrl_ or buildStaticCheckinUrl_
 * @param {string} webAppBaseUrl
 * @param {Object=} parameter A doGet event's `e.parameter` bag.
 * @returns {string} The static URL to send the arrival to, or '' if it can't be built.
 */
function buildStaticRedirectUrl_(staticUrlBuilder, webAppBaseUrl, parameter) {
  parameter = parameter || {};
  if (typeof staticUrlBuilder !== 'function') return '';
  var url = staticUrlBuilder(webAppBaseUrl, {
    id: parameter.id || undefined,
    ns: parameter.ns || undefined,
    contextDate: parameter.contextDate || undefined,
    targetMonth: parameter.targetMonth || undefined,
    autoStart: parameter.autoStart === '1',
  });
  if (!url) return '';
  return url + (url.indexOf('?') === -1 ? '?' : '&') + 'from=gas';
}

/**
 * Signup arrival counterpart — see buildStaticRedirectUrl_ for the shared mechanics.
 * @param {string} webAppBaseUrl
 * @param {Object=} parameter A doGet event's `e.parameter` bag.
 */
function buildStaticSignupRedirectUrl_(webAppBaseUrl, parameter) {
  if (typeof buildStaticSignupUrl_ !== 'function') return '';
  return buildStaticRedirectUrl_(buildStaticSignupUrl_, webAppBaseUrl, parameter);
}

/**
 * Check-in/home arrival counterpart — see buildStaticRedirectUrl_ for the shared mechanics.
 * Used by both cmd=checkin (explicit) and the home page (the static page's default view with no
 * `cmd` is check-in, so home shares this exact builder rather than a third implementation).
 * @param {string} webAppBaseUrl
 * @param {Object=} parameter A doGet event's `e.parameter` bag.
 */
function buildStaticCheckinRedirectUrl_(webAppBaseUrl, parameter) {
  if (typeof buildStaticCheckinUrl_ !== 'function') return '';
  return buildStaticRedirectUrl_(buildStaticCheckinUrl_, webAppBaseUrl, parameter);
}

function getLockedRowA1Notation(sheet, row, column) {
  var cellNotation = sheet.getRange(row, column).getA1Notation();
  
  // Extract the column letter(s) and row number from the A1 notation
  var match = cellNotation.match(/([A-Z]+)(\d+)/);
  var columnLetters = match[1];
  var rowNumber = match[2];
  
  // Create a new A1 notation with the row number locked
  var lockedRowNotation = columnLetters + "$" + rowNumber;
  
  return lockedRowNotation;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    escapeHtml_: escapeHtml_,
    getConfigValue_: getConfigValue_,
    upsertConfigSheetRow_: upsertConfigSheetRow_,
    initializeConfigSheet_: initializeConfigSheet_,
    sanitizeEmailDisplayName_: sanitizeEmailDisplayName_,
    buildEmailRecipientList_: buildEmailRecipientList_,
    openAppConfigSheet_: openAppConfigSheet_,
    readEmailDeliveryPolicy_: readEmailDeliveryPolicy_,
    readEmailDeliveryPolicyFromSheet_: readEmailDeliveryPolicyFromSheet_,
    prepareOutboundEmailDelivery_: prepareOutboundEmailDelivery_,
    sendConfiguredEmail_: sendConfiguredEmail_,
    resolveWebAppBaseUrl_: resolveWebAppBaseUrl_,
    resolveStaticCheckinBaseUrl_: resolveStaticCheckinBaseUrl_,
    buildHomeScreenNudge_: buildHomeScreenNudge_,
    buildStaticCheckinUrl_: buildStaticCheckinUrl_,
    buildStaticSignupUrl_: buildStaticSignupUrl_,
    buildStaticRedirectUrl_: buildStaticRedirectUrl_,
    buildStaticSignupRedirectUrl_: buildStaticSignupRedirectUrl_,
    buildStaticCheckinRedirectUrl_: buildStaticCheckinRedirectUrl_,
    buildSignupSlackMessage_: buildSignupSlackMessage_
  };
}
