#!/usr/bin/env node
/**
 * Syncs the "How it Works" content (F3Go30-e3co) from its single canonical source,
 * docs/Go30-Intro.md, out to every place it's duplicated:
 *   - static-pages/src/index.html's #howBody panel (in place)
 *   - static-pages/src/how-it-works.html (a standalone page, which also carries the
 *     HOME-SCREEN-GUIDE block from the same file, F3Go30-h3xy; no SIT/PROD split — see its own
 *     header comment)
 *
 * DR-04 (2026-08-04, design-review-2026-08-04.md; F3Go30-wjpu) removed the GAS-rendered
 * script/SignupApp.html and script/CheckinApp.html this used to also sync into — static-pages/
 * src/index.html is now the only live check-in/signup client.
 *
 * The canonical content lives in docs/Go30-Intro.md between HOW-IT-WORKS:START/END marker
 * comments. It is intentionally normalized — identical wording regardless of which page shows
 * it — rather than a curated per-context excerpt (see the marker comment in Go30-Intro.md for
 * why: the small contextual differences that used to exist here were not worth a templating
 * layer).
 *
 * Run directly to sync locally, or via `npm run sync:how-it-works`. Also invoked automatically
 * by tools/manage-deployments.js's deploy() before every clasp push, so any edit to
 * Go30-Intro.md's fragment lands in the static front end on the next deploy without a manual
 * step.
 *
 * Usage:
 *   node tools/sync-how-it-works.js [--src-dir <dir>]
 *
 * --src-dir names the directory holding index.html and how-it-works.html (default
 * static-pages/src); the test points it at a temporary copy (F3Go30-g7un).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const INTRO_MD_PATH = path.join(ROOT, 'docs', 'Go30-Intro.md');
const DEFAULT_SRC_DIR = path.join(ROOT, 'static-pages', 'src');

const START_MARKER = '<!-- HOW-IT-WORKS:START -->';
const END_MARKER = '<!-- HOW-IT-WORKS:END -->';

const GUIDE_START_MARKER = '<!-- HOME-SCREEN-GUIDE:START -->';
const GUIDE_END_MARKER = '<!-- HOME-SCREEN-GUIDE:END -->';

function extractBetween_(content, startMarker, endMarker, label) {
  const startIdx = content.indexOf(startMarker);
  const endIdx = content.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `docs/Go30-Intro.md: ${label} markers not found or out of order — ` +
      `expected both "${startMarker}" and "${endMarker}"`
    );
  }
  return content.slice(startIdx + startMarker.length, endIdx).trim();
}

function extractFragment_(introMdContent) {
  return extractBetween_(introMdContent, START_MARKER, END_MARKER, 'HOW-IT-WORKS:START/END');
}

// The standalone-page-only "Save Go30 to your home screen" guide (F3Go30-h3xy).
function extractGuide_(introMdContent) {
  return extractBetween_(introMdContent, GUIDE_START_MARKER, GUIDE_END_MARKER, 'HOME-SCREEN-GUIDE:START/END');
}

function replaceMarkers_(targetContent, fragment) {
  const startIdx = targetContent.indexOf(START_MARKER);
  const endIdx = targetContent.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(
      `HOW-IT-WORKS:START/END markers not found or out of order in target content`
    );
  }
  const before = targetContent.slice(0, startIdx + START_MARKER.length);
  const after = targetContent.slice(endIdx);
  return `${before}\n${fragment}\n${after}`;
}

function buildStandalonePage_(fragment, guide) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Go30 — How it Works</title>
<style>
  :root { --brand: #7a3b12; --brand-bg: #7a3b12; --brand-contrast: #fff; --text: #333; --bg: #fdfbf7; }
  @media (prefers-color-scheme: dark) {
    :root { --brand: #e0a55f; --brand-bg: #7a3b12; --brand-contrast: #fff; --text: #ece7dc; --bg: #171b19; }
  }
  body { margin: 0; padding: 24px 18px 48px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.6; color: var(--text); background: var(--bg); }
  main { max-width: 560px; margin: 0 auto; }
  h1 { font-size: 20px; color: var(--brand); }
  .how-section-head { margin: 14px 0 6px; font-size: 13px; font-weight: bold; color: var(--brand); letter-spacing: .04em; }
  .how-badge { min-width: 28px; height: 28px; border-radius: 50%; background: var(--brand-bg); color: var(--brand-contrast); font-size: 12px; font-weight: bold; display: flex; align-items: center; justify-content: center; }
  a { color: var(--brand); }
</style>
</head>
<body>
<main>
<h1>Go30 — How it Works</h1>
${fragment}${guide ? `\n\n${guide}` : ''}
</main>
</body>
</html>
`;
}

function main(srcDir) {
  const indexPath = path.join(srcDir, 'index.html');
  const pagePath = path.join(srcDir, 'how-it-works.html');
  const introMd = fs.readFileSync(INTRO_MD_PATH, 'utf8');
  const fragment = extractFragment_(introMd);
  const guide = extractGuide_(introMd);

  const before = fs.readFileSync(indexPath, 'utf8');
  const after = replaceMarkers_(before, fragment);
  if (after !== before) {
    fs.writeFileSync(indexPath, after, 'utf8');
    console.log(`synced: ${path.relative(ROOT, indexPath)}`);
  } else {
    console.log(`up to date: ${path.relative(ROOT, indexPath)}`);
  }

  fs.mkdirSync(path.dirname(pagePath), { recursive: true });
  fs.writeFileSync(pagePath, buildStandalonePage_(fragment, guide), 'utf8');
  console.log(`wrote: ${path.relative(ROOT, pagePath)}`);
}

if (require.main === module) {
  const flag = process.argv.indexOf('--src-dir');
  if (flag !== -1 && !process.argv[flag + 1]) throw new Error('--src-dir needs a directory');
  main(flag === -1 ? DEFAULT_SRC_DIR : path.resolve(process.argv[flag + 1]));
}

module.exports = { extractFragment_, extractGuide_, replaceMarkers_, buildStandalonePage_ };
