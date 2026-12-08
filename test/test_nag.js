const assert = require('node:assert/strict');

const {
  prepareOutboundEmailDelivery_,
  readEmailDeliveryPolicy_,
  readEmailDeliveryPolicyFromSheet_,
} = require('../script/Utilities.js');

global.PropertiesService = {
  getScriptProperties: function() {
    return { getProperty: function() { return null; } };
  }
};

global.HtmlService = {
  createTemplateFromFile: function(fileName) {
    assert.equal(fileName, 'ReminderEmailTemplate');
    return {
      evaluate: function() {
        var template = this;
        return {
          getContent: function() {
            return [
              '<html><body>',
              '<h1>Go30 Reminder</h1>',
              '<p>' + template.funFact + '</p>',
              '<p>Team: ' + template.teamName + '</p>',
              '<p>Date: ' + template.targetDateString + '</p>',
              '<ul>',
              template.missing.map(function(member) {
                return '<li>' + member.name + (member.who ? ' - goal: ' + member.who : '') + '</li>';
              }).join(''),
              '</ul>',
              '<a href="' + template.trackerUrl + '">Tracker</a>',
              '</body></html>'
            ].join('');
          }
        };
      }
    };
  }
};

const {
  buildTrackerUrl_,
  pickFunFactFromValues_,
  sanitizeNagDisplayName_,
  buildNagRecipientList_,
  buildReminderEmailTemplate_,
  getNagDisplayNameFromResponse_,
} = require('../script/nag.js');

assert.equal(
  buildTrackerUrl_(
    { getUrl: function() { return 'https://docs.google.com/spreadsheets/d/mock/edit'; } },
    { getSheetId: function() { return 456; } }
  ),
  'https://docs.google.com/spreadsheets/d/mock/edit#gid=456'
);

assert.equal(
  pickFunFactFromValues_(
    [
      ['Prompt', 'Answer'],
      ['Favorite CSAUP', 'Murph'],
      ['Best excuse for missing a workout', 'Travel'],
    ],
    function(max) {
      assert.equal(max, 2);
      return 0;
    }
  ),
  'Fun fact: Favorite CSAUP - Murph'
);

assert.equal(
  pickFunFactFromValues_([
    ['Prompt', 'Answer'],
  ]),
  ''
);

assert.equal(sanitizeNagDisplayName_('Güéŕó 🌮'), 'Guero');

assert.equal(
  getNagDisplayNameFromResponse_(['05/31/2026', 'littlejohn@example.com', 'Little John'], { F3_NAME: 2 }, 'Tracker Name'),
  'Little John'
);

assert.equal(
  getNagDisplayNameFromResponse_(['05/31/2026', 'littlejohn@example.com', ''], { F3_NAME: 2 }, 'Tracker Name'),
  'Tracker Name'
);

assert.equal(
  buildNagRecipientList_([
    { name: 'Little John', email: 'stuart.donaldson+Go30@gmail.com' },
    { name: 'Güéŕó 🌮', email: 'stuart.donaldson+Go30@gmail.com\n' },
    { name: 'Bad', email: 'Bad <stuart.donaldson+Go30@gmail.com>' },
    { name: 'Pogo', email: 'second@example.com' }
  ]),
  'Little John <stuart.donaldson+go30@gmail.com>,Guero <stuart.donaldson+go30@gmail.com>,Pogo <second@example.com>'
);

const message = buildReminderEmailTemplate_({
  teamName: 'Team Test',
  targetDateString: '05/08/2026',
  trackerUrl: 'https://docs.google.com/spreadsheets/d/mock/edit#gid=456',
  funFact: 'Fun fact: Favorite CSAUP - Murph',
  missing: [
    { name: 'Anchor', who: 'Leader' },
    { name: 'Torch', who: '' },
  ],
});

assert.equal(message.subject, 'Go30 Reminder; Missing check-in for 05/08/2026');
assert.match(message.body, /Fun fact: Favorite CSAUP - Murph/);
assert.match(message.body, /This is a quick reminder that the following teammates have not yet checked in for 05\/08\/2026:/);
assert.match(message.body, /- Anchor \(goal: Leader\)/);
assert.match(message.body, /- Torch/);
assert.match(message.body, /Open the tracker here:/);
assert.match(message.body, /https:\/\/docs.google.com\/spreadsheets\/d\/mock\/edit#gid=456/);
assert.match(message.body, /This reminder was sent only to teammates who explicitly opted in to nag emails\./);
assert.ok(message.htmlBody);
assert.match(message.htmlBody, /<h1>Go30 Reminder<\/h1>/);
assert.match(message.htmlBody, /<li>Anchor - goal: Leader<\/li>/);
assert.match(message.htmlBody, /<li>Torch<\/li>/);
assert.match(message.htmlBody, /Tracker/);

// When a web app URL is configured, the check-in page becomes the primary CTA and the
// Tracker sheet is demoted to the "older sheet interface" fallback.
const savedPropertiesService = global.PropertiesService;
global.PropertiesService = {
  getScriptProperties: function() {
    return { getProperty: function(key) { return key === 'WEBAPP_URL' ? 'https://webapp.example/exec' : null; } };
  }
};

const checkinMessage = buildReminderEmailTemplate_({
  teamName: 'Team Test',
  targetDateString: '05/08/2026',
  trackerUrl: 'https://docs.google.com/spreadsheets/d/mock/edit#gid=456',
  funFact: '',
  missing: [{ name: 'Anchor', who: 'Leader' }],
});

// Primary CTA: the check-in page, described as bookmarkable.
assert.match(checkinMessage.body, /the Go30 check-in page/);
assert.match(checkinMessage.body, /bookmark it/);
assert.match(checkinMessage.body, /https:\/\/webapp\.example\/exec\?cmd=checkin/);
// Tracker demoted below the check-in CTA.
assert.match(checkinMessage.body, /Prefer the older sheet interface\?/);
const checkinIdx = checkinMessage.body.indexOf('cmd=checkin');
const trackerIdx = checkinMessage.body.indexOf('spreadsheets/d/mock');
assert.ok(checkinIdx > -1 && trackerIdx > checkinIdx, 'check-in link should precede the tracker link');
// No longer leads with the tracker.
assert.doesNotMatch(checkinMessage.body, /Open the tracker here:/);

global.PropertiesService = savedPropertiesService;

const liveDelivery = prepareOutboundEmailDelivery_({
  policy: {},
  recipientList: 'alpha@example.com,beta@example.com',
  subject: 'Reminder Subject',
  body: 'Body line',
  htmlBody: '<html><body><p>Body line</p></body></html>'
});

assert.equal(liveDelivery.ok, true);
assert.equal(liveDelivery.message.to, 'alpha@example.com,beta@example.com');
assert.equal(liveDelivery.message.subject, 'Reminder Subject');
assert.equal(liveDelivery.message.body, 'Body line');
assert.equal(liveDelivery.message.htmlBody, '<html><body><p>Body line</p></body></html>');

const testDelivery = prepareOutboundEmailDelivery_({
  policy: {
    emailTestMode: true,
    siteQEmail: 'siteq@example.com'
  },
  recipientList: 'alpha@example.com,beta@example.com',
  subject: 'Reminder Subject',
  body: 'Body line',
  htmlBody: '<html><body><p>Body line</p></body></html>'
});

assert.equal(testDelivery.ok, true);
assert.equal(testDelivery.message.to, 'siteq@example.com');
assert.equal(testDelivery.message.subject, '[TEST MODE] Reminder Subject');
assert.match(testDelivery.message.body, /TEST MODE - Intended Recipients: alpha@example.com,beta@example.com/);
assert.match(testDelivery.message.body, /Body line/);
assert.match(testDelivery.message.htmlBody, /TEST MODE - Intended Recipients: alpha@example.com,beta@example.com/);
assert.match(testDelivery.message.htmlBody, /<p>Body line<\/p>/);

// F3Go30-ckq7: a caller that supplies body only (no htmlBody at all — handleSiteFeedback_,
// dashboardWebapp.js, is the one live example) must not get an htmlBody key on the outgoing
// message, in EITHER mode. A present-but-empty htmlBody is what an HTML-capable client renders
// instead of the plain-text body, which in test mode showed ONLY the red TEST MODE banner (built
// from noticeHtml, prepended to nothing) and outside test mode showed nothing at all.
const liveBodyOnlyDelivery = prepareOutboundEmailDelivery_({
  policy: {},
  recipientList: 'alpha@example.com',
  subject: 'Body-only Subject',
  body: 'Body-only line'
});
assert.equal(liveBodyOnlyDelivery.message.body, 'Body-only line');
assert.ok(!Object.prototype.hasOwnProperty.call(liveBodyOnlyDelivery.message, 'htmlBody'), 'live: no htmlBody key when none supplied');

const testBodyOnlyDelivery = prepareOutboundEmailDelivery_({
  policy: {
    emailTestMode: true,
    siteQEmail: 'siteq@example.com'
  },
  recipientList: 'alpha@example.com',
  subject: 'Body-only Subject',
  body: 'Body-only line'
});
assert.match(testBodyOnlyDelivery.message.body, /Body-only line/, 'test mode: plain body still carries the real content alongside the notice');
assert.ok(!Object.prototype.hasOwnProperty.call(testBodyOnlyDelivery.message, 'htmlBody'), 'test mode: no htmlBody key when none supplied — the banner alone must not become the whole email');

const blockedDelivery = prepareOutboundEmailDelivery_({
  policy: {
    emailTestMode: true,
    siteQEmail: ''
  },
  recipientList: 'alpha@example.com',
  subject: 'Reminder Subject',
  body: 'Body line',
  htmlBody: '<html><body><p>Body line</p></body></html>'
});

assert.equal(blockedDelivery.ok, false);
assert.match(blockedDelivery.error, /site q/i);

const aliasPolicy = readEmailDeliveryPolicy_(null, [
  ['Site Q', 'Little John', 'siteq@example.com'],
  ['Email Test', 'Yes', '']
]);

assert.equal(aliasPolicy.emailTestMode, true);
assert.equal(aliasPolicy.siteQEmail, 'siteq@example.com');

// readEmailDeliveryPolicyFromSheet_ — uses ManagedConfigSheet.getValue()/getPair()
const { ManagedConfigSheet } = require('../script/libSheets.js');

function makeMockConfigSheet(rows) {
  const sheet = {
    getDataRange: () => ({ getValues: () => rows })
  };
  return new ManagedConfigSheet(sheet);
}

const testModeSheet = makeMockConfigSheet([
  ['Email Test Mode', 'Yes', ''],
  ['Site Q', 'Little John', 'siteq@example.com'],
]);
const policyFromSheet = readEmailDeliveryPolicyFromSheet_(testModeSheet);
assert.equal(policyFromSheet.emailTestMode, true);
assert.equal(policyFromSheet.siteQEmail, 'siteq@example.com');
assert.equal(policyFromSheet.siteQName, 'Little John');

const noTestModeSheet = makeMockConfigSheet([
  ['Email Test Mode', 'No', ''],
  ['Site Q', 'Little John', 'siteq@example.com'],
]);
const livePolicy = readEmailDeliveryPolicyFromSheet_(noTestModeSheet);
assert.equal(livePolicy.emailTestMode, false);

// Legacy 'Email Test' key fallback
const legacySheet = makeMockConfigSheet([
  ['Email Test', 'Yes', ''],
  ['Site Q', 'Little John', 'siteq@example.com'],
]);
const legacyPolicy = readEmailDeliveryPolicyFromSheet_(legacySheet);
assert.equal(legacyPolicy.emailTestMode, true);

// null configSheet (no Config sheet found) → safe defaults
const nullPolicy = readEmailDeliveryPolicyFromSheet_(null);
assert.equal(nullPolicy.emailTestMode, false);
assert.equal(nullPolicy.siteQEmail, '');

// ManagedConfigSheet.getValue() returns scalar; getPair() returns {primary, secondary}
const directSheet = makeMockConfigSheet([
  ['NameSpace', 'F3 Go30', ''],
  ['Site Q', 'Iron Pax', 'ironpax@example.com'],
]);
assert.equal(directSheet.getValue('NameSpace'), 'F3 Go30');
assert.equal(directSheet.getValue('Site Q'), 'Iron Pax');
assert.deepEqual(directSheet.getPair('Site Q'), { primary: 'Iron Pax', secondary: 'ironpax@example.com' });
assert.equal(directSheet.getValue('Missing Key'), null);
assert.equal(directSheet.getPair('Missing Key'), null);

// ---------------------------------------------------------------------------
// F3Go30-0r48: SOLO (no team) and blank-team PAX are reminded individually, never as a group.
// ---------------------------------------------------------------------------
const { isSoloTeam_, SOLO_TEAM_LABEL_ } = require('../script/teamRoster.js');
const { sendNagEmailForSpreadsheet_ } = require('../script/nag.js');

// AC1: isSoloTeam_
assert.equal(isSoloTeam_(''), true);
assert.equal(isSoloTeam_('   '), true);
assert.equal(isSoloTeam_(null), true);
assert.equal(isSoloTeam_(SOLO_TEAM_LABEL_), true);
assert.equal(isSoloTeam_('solo (No Team)'), true);
assert.equal(isSoloTeam_('  SOLO(no   team) '), true);
assert.equal(isSoloTeam_('Shield Lock'), false);
assert.equal(isSoloTeam_('Solo Strength'), false);

// AC2/3/5: individual message variant, all three renderings.
(function() {
  const m = buildReminderEmailTemplate_({
    solo: true,
    teamName: SOLO_TEAM_LABEL_,
    targetDateString: '05/08/2026',
    trackerUrl: 'https://docs.google.com/spreadsheets/d/mock/edit#gid=456',
    funFact: '',
    missing: [{ name: 'Anchor', who: 'Leader' }],
  });
  assert.doesNotMatch(m.body, /Men of/);
  assert.match(m.body, /^Hi Anchor,/m);
  assert.doesNotMatch(m.body, /teammates/);
  assert.match(m.body, /you have not yet checked in for 05\/08\/2026/);
  assert.doesNotMatch(m.body, /SOLO/);
  assert.match(m.body, /sent to you because you opted in/);
})();

// Fallback HTML (no HtmlService) for the individual variant.
(function() {
  const saved = global.HtmlService;
  global.HtmlService = undefined;
  const m = buildReminderEmailTemplate_({
    solo: true, teamName: SOLO_TEAM_LABEL_, targetDateString: '05/08/2026',
    trackerUrl: 'https://t.example/x', funFact: '', missing: [{ name: 'Anchor', who: 'Leader' }],
  });
  global.HtmlService = saved;
  assert.doesNotMatch(m.htmlBody, /Men of/);
  assert.doesNotMatch(m.htmlBody, /teammates/);
  assert.match(m.htmlBody, /Hi Anchor,/);
})();

// Real template file: the solo branch renders without team wording.
(function() {
  const fs = require('node:fs');
  const tpl = fs.readFileSync(require('node:path').join(__dirname, '../script/ReminderEmailTemplate.html'), 'utf8');
  assert.match(tpl, /<\? if \(solo\)/);
})();

// End-to-end through sendNagEmailForSpreadsheet_ with a mock tracker.
function runNag(trackerRows) {
  // trackerRows: [name, team, checkedVal, email, optIn, who]
  const sent = [];
  const savedMail = global.MailApp;
  const savedUtil = global.Utilities;
  const savedSA = global.SpreadsheetApp;
  global.MailApp = { sendEmail: function(msg) { sent.push(msg); } };
  global.maskRecipientListForLog_ = function(x) { return String(x).replace(/[^,]*@/g, '***@'); };
  global.openConfigSheet = function() { return makeMockConfigSheet([['Email Test Mode', 'No', '']]); };
  global.GasLogger = { log: function(l, d) { if (/sendFailed/.test(l)) console.log(l, d); }, run: function(n, fn) { return fn(); } };
  global.Utilities = { formatDate: function(d) {
    const p = function(n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getMonth() + 1) + '/' + p(d.getDate()) + '/' + d.getFullYear();
  } };
  const today = new Date(2026, 4, 9);
  const header = ['Name', 'Team', '05/08/2026'];
  const sheetFor = function(values) {
    return {
      getDataRange: function() { return { getValues: function() { return values; } }; },
      getLastColumn: function() { return values[0] ? values[0].length : 0; },
      getLastRow: function() { return values.length; },
      getSheetId: function() { return 1; },
      getRange: function(r, c, nr, nc) {
        return { getValues: function() {
          return values.slice(r - 1, r - 1 + nr).map(function(row) { return row.slice(c - 1, c - 1 + nc); });
        } };
      },
    };
  };
  const trackerVals = [['x'], ['x'], header].concat(trackerRows.map(function(r) { return [r[0], r[1], r[2]]; }));
  trackerVals[0] = ['', '', ''];
  trackerVals[1] = ['', '', ''];
  const respVals = [['Email Address', 'F3 Name', 'Are you currently participating in Go30?', 'Team', 'Other team name',
      'WHO do you ultimately want to become?', 'WHAT is your Go30 Challenge?', 'HOW are you going to be successful this month?',
      'Cell Phone Number', 'NAG Email?']]
    .concat(trackerRows.map(function(r) { return [r[3], r[0], 'Yes', r[1], '', r[5] || '', '', '', '', r[4]]; }));
  const ss = {
    getId: function() { return 'ss1'; },
    getUrl: function() { return 'https://docs.google.com/spreadsheets/d/mock/edit'; },
    getSpreadsheetTimeZone: function() { return 'America/Los_Angeles'; },
    getSheetByName: function(n) {
      if (n === 'Tracker') return sheetFor(trackerVals);
      if (n === 'Responses') return sheetFor(respVals);
      return null;
    },
  };
  try {
    const n = sendNagEmailForSpreadsheet_(ss, today);
    return { n: n, sent: sent };
  } finally {
    global.MailApp = savedMail; global.Utilities = savedUtil; global.SpreadsheetApp = savedSA;
  }
}

(function() {
  const rows = [
    ['Alpha', 'SOLO (no team)', '', 'alpha@example.com', 'Yes', 'goal-alpha'],
    ['Bravo', 'solo (No Team)', '', 'bravo@example.com', 'Yes', 'goal-bravo'],
    ['Charlie', 'SOLO (no team)', 1, 'charlie@example.com', 'Yes', 'goal-charlie'],
    ['Delta', '', '', 'delta@example.com', 'Yes', 'goal-delta'],
    ['Echo', 'SOLO (no team)', '', 'echo@example.com', 'No', 'goal-echo'],
    ['Foxtrot', 'Shield Lock', '', 'fox@example.com', 'Yes', 'goal-fox'],
    ['Golf', 'Shield Lock', '', 'golf@example.com', 'Yes', 'goal-golf'],
  ];
  let res;
  try { res = runNag(rows); } catch (e) { throw e; }
  const byTo = {};
  res.sent.forEach(function(m) { byTo[(m.to.match(/[\w.+]+@[\w.]+/g) || [m.to])[0]] = m; });
  // Solo: Alpha, Bravo, Delta each get exactly one single-recipient email; Charlie (checked in)
  // and Echo (not opted in) get none.
  ['alpha@example.com', 'bravo@example.com', 'delta@example.com'].forEach(function(to) {
    assert.ok(byTo[to], 'solo email to ' + to);
  });
  assert.ok(!byTo['charlie@example.com'] && !byTo['echo@example.com']);
  const solos = ['Alpha', 'Bravo', 'Delta'];
  solos.forEach(function(name) {
    const m = byTo[name.toLowerCase() + '@example.com'];
    assert.doesNotMatch(m.to, /,/);
    assert.match(m.body, new RegExp('Hi ' + name + ','));
    solos.concat(['Charlie', 'Echo']).filter(function(o) { return o !== name; }).forEach(function(o) {
      assert.ok(m.body.indexOf(o) === -1, name + ' email must not name ' + o);
      assert.ok(m.body.indexOf('goal-' + o.toLowerCase()) === -1);
      assert.ok(m.htmlBody.indexOf(o) === -1);
    });
  });
  // Non-solo team keeps its group email: one message to both members naming both.
  const team = res.sent.find(function(m) { return /fox@example.com/.test(m.to); });
  assert.ok(team);
  assert.match(team.to, /golf@example.com/);
  assert.match(team.body, /Men of Shield Lock,/);
  assert.match(team.body, /Foxtrot/);
  assert.match(team.body, /Golf/);
  assert.equal(res.sent.length, 4);
  assert.equal(res.n, 3 + 2);
})();

// ---------------------------------------------------------------------------
// F3Go30-b8zp: one shared Add-to-Home-Screen nudge + guide link in every rendering.
// ---------------------------------------------------------------------------
(function() {
  const buildHomeScreenNudge_ = require('../script/Utilities.js').buildHomeScreenNudge_;
  assert.equal(typeof buildHomeScreenNudge_, 'function', 'Utilities.js exports buildHomeScreenNudge_');

  // No static host configured: phrase only, no link.
  const bare = buildHomeScreenNudge_();
  assert.match(bare.phrase, /bookmark it or Add to Home Screen/);
  assert.equal(bare.guideUrl, '');

  const savedBase = global.STATIC_PAGES_BASE_URL_;
  global.STATIC_PAGES_BASE_URL_ = 'https://static.example/';
  const savedProps = global.PropertiesService;
  global.PropertiesService = { getScriptProperties: function() { return { getProperty: function(k) { return k === 'WEBAPP_URL' ? 'https://webapp.example/exec' : null; } }; } };
  try {
    const nudge = buildHomeScreenNudge_();
    assert.match(nudge.guideUrl, /^https:\/\/static\.example\/(sit|prod)\/how-it-works\.html#save-to-home-screen$/);
    const opts = { teamName: 'Team Test', targetDateString: '05/08/2026', trackerUrl: 'https://t.example/x', funFact: '',
      missing: [{ name: 'Anchor', who: '' }] };
    [false, true].forEach(function(solo) {
      const m = buildReminderEmailTemplate_(Object.assign({ solo: solo }, opts));
      assert.ok(m.body.indexOf(nudge.guideUrl) !== -1, 'plain text carries guide link (solo=' + solo + ')');
      assert.ok(m.body.indexOf(nudge.phrase) !== -1, 'plain text uses the shared phrase');
    });
    // Fallback HTML + template both carry the guide link.
    const savedHtml = global.HtmlService;
    global.HtmlService = undefined;
    const fb = buildReminderEmailTemplate_(opts);
    global.HtmlService = savedHtml;
    assert.ok(fb.htmlBody.indexOf(nudge.guideUrl) !== -1, 'fallback HTML carries guide link');
    let tplVars = null;
    global.HtmlService = { createTemplateFromFile: function() { return { evaluate: function() { tplVars = this; return { getContent: function() { return ''; } }; } }; } };
    buildReminderEmailTemplate_(opts);
    global.HtmlService = savedHtml;
    assert.equal(tplVars.homeScreenGuideUrl, nudge.guideUrl);
    assert.equal(tplVars.homeScreenPhrase, nudge.phrase);
    // Reminder template file uses the template variables, not its own hand-written steps.
    const tpl = require('node:fs').readFileSync(require('node:path').join(__dirname, '../script/ReminderEmailTemplate.html'), 'utf8');
    assert.ok(tpl.indexOf('homeScreenGuideUrl') !== -1 && tpl.indexOf('homeScreenPhrase') !== -1);
    assert.doesNotMatch(tpl, /Add to Home Screen/);
  } finally {
    global.STATIC_PAGES_BASE_URL_ = savedBase;
    if (savedBase === undefined) delete global.STATIC_PAGES_BASE_URL_;
    global.PropertiesService = savedProps;
  }
})();

console.log('test_nag.js: PASS');
