const assert = require('node:assert/strict');
const { readStaticPage_, extractFunction_ } = require('./helpers/staticPageExtract');

// F3Go30-iy5p AC4: the dashboard PAX BOARD rows carry the signed-up-for-next-month icon beside
// the name (it was only on team tiles and the scorecard ladder). Extracts the REAL helpers.

function load_() {
  var src = readStaticPage_();
  var body = extractFunction_(src, 'personIconHtml_') + '\n' + extractFunction_(src, 'signedUpIconHtml_') + '\n' +
    "function escapeHtml_(s) { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }\n" +
    extractFunction_(src, 'boardNameHtml_') + '\nreturn { boardNameHtml_: boardNameHtml_ };';
  return new Function(body)();
}

function testSignedUpMemberGetsIcon() {
  var html = load_().boardNameHtml_({ name: 'Pogo', nextMonthSignedUp: true });
  assert.ok(html.indexOf('su-icon') !== -1, 'signed-up board row shows the icon');
  assert.ok(html.indexOf('Pogo') !== -1);
}

function testUnflaggedMemberHasNoIcon() {
  var html = load_().boardNameHtml_({ name: 'Pogo' });
  assert.ok(html.indexOf('su-icon') === -1);
  assert.ok(html.indexOf('Pogo') !== -1);
}

function testNameIsEscaped() {
  var html = load_().boardNameHtml_({ name: '<b>x</b>', nextMonthSignedUp: true });
  assert.ok(html.indexOf('<b>x</b>') === -1);
}

// The icon sits outside the ellipsis-truncated text span so a long name never hides it.
function testIconOutsideTruncatedTextSpan() {
  var html = load_().boardNameHtml_({ name: 'Pogo', nextMonthSignedUp: true });
  var textEnd = html.indexOf('</span>');
  assert.ok(html.indexOf('class="bname-text"') !== -1);
  assert.ok(html.indexOf('su-icon') > textEnd, 'icon follows the closed text span');
}

[testSignedUpMemberGetsIcon, testUnflaggedMemberHasNoIcon, testNameIsEscaped, testIconOutsideTruncatedTextSpan]
  .forEach(function(t) { t(); });
console.log('test_pax_board_signed_up_icon.js: all assertions passed');
