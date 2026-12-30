const assert = require('assert');

const {
  extractFragment_,
  replaceMarkers_,
  buildStandalonePage_,
} = require('../tools/sync-how-it-works');

const START = '<!-- HOW-IT-WORKS:START -->';
const END = '<!-- HOW-IT-WORKS:END -->';

function testExtractFragmentPullsContentBetweenMarkers() {
  const introMd = [
    '# Go30 Intro',
    '',
    'Some prose above.',
    '',
    START,
    '<p class="how-section-head">THE CORE MISSION</p>',
    '<p>Execute a Daily Challenge.</p>',
    END,
    '',
  ].join('\n');

  const fragment = extractFragment_(introMd);
  assert.ok(fragment.includes('THE CORE MISSION'));
  assert.ok(!fragment.includes(START));
  assert.ok(!fragment.includes(END));
  assert.ok(!fragment.includes('Some prose above'));
}

function testExtractFragmentThrowsWhenMarkersMissing() {
  assert.throws(() => extractFragment_('# no markers here'), /HOW-IT-WORKS/);
}

function testExtractFragmentThrowsWhenEndMarkerMissing() {
  assert.throws(() => extractFragment_(`${START}\ncontent\n`), /HOW-IT-WORKS/);
}

function testReplaceMarkersSwapsContentInPlace() {
  const target = [
    '<div id="howBody">',
    START,
    'stale content',
    END,
    '</div>',
  ].join('\n');

  const out = replaceMarkers_(target, 'fresh content');
  assert.ok(out.includes('fresh content'));
  assert.ok(!out.includes('stale content'));
  assert.ok(out.includes(START) && out.includes(END));
  // surrounding structure preserved
  assert.ok(out.startsWith('<div id="howBody">'));
  assert.ok(out.endsWith('</div>'));
}

function testReplaceMarkersIsIdempotent() {
  const target = [
    '<div id="howBody">',
    START,
    'stale content',
    END,
    '</div>',
  ].join('\n');

  const once = replaceMarkers_(target, 'fresh content');
  const twice = replaceMarkers_(once, 'fresh content');
  assert.strictEqual(once, twice);
}

function testReplaceMarkersThrowsWhenTargetHasNoMarkers() {
  assert.throws(() => replaceMarkers_('<div id="howBody"></div>', 'fresh content'), /HOW-IT-WORKS/);
}

function testBuildStandalonePageWrapsFragment() {
  const page = buildStandalonePage_('<p>hello</p>');
  assert.ok(page.includes('<p>hello</p>'));
  assert.ok(/<!doctype html>/i.test(page));
  assert.ok(/<title>/i.test(page));
}

// F3Go30-h3xy: the sync must not drop the standalone-page-only home-screen guide.
// F3Go30-g7un: runs against a temp copy — other test files read static-pages/src concurrently.
function testSyncKeepsHomeScreenGuideAndIsIdempotent() {
  const { execFileSync } = require('child_process');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const root = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-how-it-works-'));
  const page = path.join(dir, 'how-it-works.html');
  const index = path.join(dir, 'index.html');
  try {
    for (const file of [page, index]) {
      fs.copyFileSync(path.join(root, 'static-pages', 'src', path.basename(file)), file);
    }
    const sync = () => execFileSync('node', [path.join(root, 'tools', 'sync-how-it-works.js'), '--src-dir', dir], { cwd: root, stdio: 'pipe' });
    sync();
    const once = fs.readFileSync(page, 'utf8');
    assert.ok(once.includes('id="save-to-home-screen"'), 'guide section id survives sync');
    assert.ok(once.includes('iPhone (Safari)') && once.includes('Android (Chrome)'), 'iPhone and Android steps survive');
    assert.ok(once.includes('THE CORE MISSION'), 'shared fragment still present');
    assert.ok(!fs.readFileSync(index, 'utf8').includes('id="save-to-home-screen"'), 'guide is standalone-page only, not in index.html');
    sync();
    assert.strictEqual(fs.readFileSync(page, 'utf8'), once, 'second sync is idempotent');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function run() {
  const tests = [
    testExtractFragmentPullsContentBetweenMarkers,
    testExtractFragmentThrowsWhenMarkersMissing,
    testExtractFragmentThrowsWhenEndMarkerMissing,
    testReplaceMarkersSwapsContentInPlace,
    testReplaceMarkersIsIdempotent,
    testReplaceMarkersThrowsWhenTargetHasNoMarkers,
    testBuildStandalonePageWrapsFragment,
    testSyncKeepsHomeScreenGuideAndIsIdempotent,
  ];
  for (const test of tests) {
    test();
    console.log(`  ok - ${test.name}`);
  }
  console.log('test_sync_how_it_works.js: all tests passed');
}

run();
