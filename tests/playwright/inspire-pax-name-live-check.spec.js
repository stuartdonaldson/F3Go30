/**
 * An Inspire bonus that names a new PAX instead of giving a link — live SIT (F3Go30-5dt9).
 *
 * The rules themselves are node-tested (test_bonus_webapp.js, test_dashboard_webapp.js). What only
 * real Sheets can show is that a plain name in the Bonus Tracker's link column is Complete, moves
 * the Tracker score by one point and shows on the dashboard; this also checks each rejection over
 * the wire and the form in a browser.
 *
 * Test data: a throwaway namespace (copy of SIT's Template + its 3 newest trackers) with PAX signed
 * up by this spec, trashed in afterAll. It has to be a namespace: a name can be claimed only once
 * and the app has no delete, so a second run against SIT's own trackers would fail. If a run dies
 * before teardown, tools/smokeTestNamespace.js removes the leftover on its next run (Kind=smoke).
 *
 * Needs SIT's 3 newest trackers to end in two consecutive months that include the current one. With the December 2026 and January 2027 trackers in place that pair is the year boundary itself.
 * Needs spare Apps Script triggers: each copied tracker installs one.
 *
 * Usage: pnpm run deploy:sit
 *        pnpm exec playwright test tests/playwright/inspire-pax-name-live-check.spec.js
 */
const crypto = require('crypto');
const { test, expect } = require('@playwright/test');
const { loadSettings, buildPayload_, post, ENV_MAP } = require('../../tools/callWebapp.js');
const { dismissAnnouncementIfPresent_, startStaticServer_ } = require('./live-check-helpers.js');

test.use({ storageState: undefined, viewport: { width: 390, height: 844 }, headless: true });
test.describe.configure({ mode: 'serial', timeout: 300000 });

const LIVE_ROUND_TRIP_MS = 60000;
const settings = loadSettings();
const { deploymentIdKey, adminSecretKey } = ENV_MAP.sit;
// INSPIRE_SOURCE=prod copies PROD's Template and trackers instead, for when SIT's own trackers
// have PAX rows without score formulas.
const SOURCE_TEMPLATE_ID = process.env.INSPIRE_SOURCE === 'prod' ? settings.templateSpreadsheetId : settings.testSpreadsheetId;
const execUrl = `https://script.google.com/macros/s/${settings[deploymentIdKey]}/exec`;

const pax = (f3Name) => ({ f3Name, email: `${f3Name.toLowerCase()}@example.com` });
const CLAIMANT = pax('NsClaimant');
const CLAIMANT_TWO = pax('NsClaimantTwo');
const NEW_FIRST = pax('NsNewFirst'); // signed up for the earlier month only
const NEW_SECOND = pax('NsNewSecond'); // signed up for the later month only
const VETERAN = pax('NsVeteran'); // signed up for the oldest month and the later one

let ns = null;
let templateId;
/** [oldest, earlier, later], each {sheetId, key: 'YYYY-MM', first: 'YYYY-MM-01'}. */
let months;

const adminCall = (action, body) => post(`${execUrl}?cmd=admin`, buildPayload_(action, 'admin', body, settings[adminSecretKey]));
const checkinCall = (action, who, body) => post(`${execUrl}?cmd=checkin`, { action, ns, ...who, ...body });

async function readCells(sheetName, sheetId) {
  const result = await adminCall('getSheet', { sheetName, sheetId });
  expect(result.ok, `getSheet ${sheetName}: ${result.error}`).toBe(true);
  return result.csv.split('\n').map((line) => line.split('\t').map((cell) => cell.trim()));
}

async function signUp(who, month) {
  const saved = await post(`${execUrl}?cmd=signup`, {
    action: 'save', ns, ...who, targetMonth: 'explicit', targetSheetId: month.sheetId,
    teamType: 'other', team: 'Ns Team', who: 'WHO', what: 'WHAT', how: 'HOW', phone: '', nag: false,
  });
  expect(saved.ok, `sign up ${who.f3Name} for ${month.key}: ${saved.error}`).toBe(true);
}

function claim(who, link, month, extra) {
  return checkinCall('bonusAdd', who, { type: 'Inspire', whenIso: month.first, message: `Brought ${link} into Go30`, link, ...extra });
}

/** The PAX's Tracker score as the sheet's own formula computes it (column H). */
async function sheetScore(who, month) {
  const row = (await readCells('Tracker', month.sheetId)).find((cells) => cells[0] === who.f3Name);
  expect(row, `${who.f3Name} has a Tracker row in ${month.key}`).toBeTruthy();
  return Number(row[7] || 0);
}

async function dashboardInspire(who, month) {
  const dashboard = await checkinCall('dashboard', who, { dateISO: month.first });
  expect(dashboard.ok, `dashboard: ${dashboard.error}`).toBe(true);
  return dashboard.bonusByType.ins;
}

test.beforeAll(async () => {
  test.setTimeout(600000);
  const provisioned = await adminCall('copyTemplate', {
    folderName: `inspire-name-${Date.now()}`, sourceTemplateId: SOURCE_TEMPLATE_ID, trackerCount: 3, kind: 'smoke',
  });
  expect(provisioned.ok, `copyTemplate: ${provisioned.error} ${provisioned.detail || ''}`).toBe(true);
  ns = provisioned.result.nameSpace;
  templateId = provisioned.result.newTemplateId;

  const [headers, ...rows] = await readCells('TrackerDB', templateId);
  months = rows.filter((r) => r[headers.indexOf('SheetId')]).map((r) => {
    const start = new Date(r[headers.indexOf('StartDate')]);
    const key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`;
    return { sheetId: r[headers.indexOf('SheetId')], key, first: `${key}-01`, number: start.getFullYear() * 12 + start.getMonth(), start };
  }).sort((a, b) => a.number - b.number);
  const now = new Date();
  const usable = months.length === 3 && months[2].number === months[1].number + 1 &&
    months[1].start <= now && months[2].number >= now.getFullYear() * 12 + now.getMonth();
  if (!usable) {
    throw new Error(`Precondition: SIT's 3 newest trackers must end in two consecutive months that include the current one (found ${months.map((m) => m.key).join(', ')}).`);
  }

  const [oldest, earlier, later] = months;
  for (const [who, month] of [
    [CLAIMANT, earlier], [CLAIMANT, later], [CLAIMANT_TWO, earlier], [CLAIMANT_TWO, later],
    [NEW_FIRST, earlier], [NEW_SECOND, later], [VETERAN, oldest], [VETERAN, later],
  ]) {
    await signUp(who, month);
  }
});

test.afterAll(async () => {
  test.setTimeout(300000);
  if (!ns) return;
  const torn = await adminCall('teardownEnvironment', { nameSpace: ns, trashFolder: true });
  expect(torn.ok, `teardownEnvironment ${ns}: ${torn.error}`).toBe(true);
});

test('an accepted name counts one point in the sheet and on the dashboard, within the weekly cap', async () => {
  const [, earlier] = months;
  const before = await sheetScore(CLAIMANT, earlier);
  expect(await dashboardInspire(CLAIMANT, earlier)).toBe(0);

  const added = await claim(CLAIMANT, NEW_FIRST.f3Name.toLowerCase(), earlier); // case-insensitive
  expect(added.ok, JSON.stringify(added)).toBe(true);

  // Found by content: a line break in an unrelated copied entry would shift line numbers.
  const bonusRow = (await readCells('Bonus Tracker', earlier.sheetId))
    .find((cells) => cells[0] === CLAIMANT.f3Name && cells[8] === NEW_FIRST.f3Name.toLowerCase());
  expect(bonusRow, 'link column holds the name as typed').toBeTruthy();
  expect(bonusRow[4].toLowerCase(), 'Complete, by the sheet formula').toBe('true');
  await expect.poll(() => sheetScore(CLAIMANT, earlier), { timeout: LIVE_ROUND_TRIP_MS }).toBe(before + 1);
  expect(await dashboardInspire(CLAIMANT, earlier)).toBe(1);

  // Signed up for the next month only, and in the same week: accepted, but capped.
  const capped = await claim(CLAIMANT, NEW_SECOND.f3Name, earlier);
  expect(capped.ok, JSON.stringify(capped)).toBe(true);
  expect(await sheetScore(CLAIMANT, earlier)).toBe(before + 1);
  expect(await dashboardInspire(CLAIMANT, earlier)).toBe(1);

  // Another claimant may name the same PAX.
  expect((await claim(CLAIMANT_TWO, NEW_FIRST.f3Name, earlier)).ok).toBe(true);
});

test('each rule rejects with its own reason, including across the month boundary', async () => {
  const [, earlier, later] = months;
  const rejected = (reason) => ({ ok: false, error: 'invalid_link', reason });
  expect(await claim(CLAIMANT, CLAIMANT.f3Name, earlier)).toMatchObject(rejected('pax_is_self'));
  expect(await claim(CLAIMANT, 'NsNobodyByThisName', earlier)).toMatchObject(rejected('pax_not_signed_up'));
  expect(await claim(CLAIMANT, NEW_FIRST.f3Name, later)).toMatchObject(rejected('pax_not_signed_up'));
  expect(await claim(CLAIMANT, VETERAN.f3Name, later)).toMatchObject(rejected('pax_not_new'));
  expect(await claim(CLAIMANT, NEW_FIRST.f3Name, earlier, { message: 'second claim' })).toMatchObject(rejected('pax_already_claimed'));
  // Claimed in the earlier month by the previous test; refused in the later month's tracker too.
  expect(await claim(CLAIMANT, NEW_SECOND.f3Name, later)).toMatchObject(rejected('pax_already_claimed'));

  const qPoint = await claim(CLAIMANT, NEW_FIRST.f3Name, earlier, { type: 'Q Point' });
  expect(qPoint).toMatchObject({ ok: false, error: 'invalid_link' });
  expect(qPoint.reason).toBeUndefined();
});

test('the form offers the name option, explains a rejection and saves an accepted name', async ({ page }) => {
  const guid = crypto.randomUUID();
  const identified = await checkinCall('identify', CLAIMANT_TWO, { guid });
  expect(identified.matched, JSON.stringify(identified.error || '')).toBe(true);

  const server = await startStaticServer_();
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html?webapp=${encodeURIComponent(execUrl)}` +
      `&ns=${encodeURIComponent(ns)}&id=${guid}`);
    await expect(page.locator('#step-checkin')).toBeVisible({ timeout: LIVE_ROUND_TRIP_MS });
    await expect(page.locator('#checkinSyncingNote')).toBeHidden({ timeout: LIVE_ROUND_TRIP_MS });
    await dismissAnnouncementIfPresent_(page);
    await page.locator('#bonusBtn').click();
    await page.locator('#bonusAddBtn').click();

    await page.locator('#bonusType').selectOption('Q Point');
    await expect(page.locator('#bonusLinkHelp')).toBeHidden();
    await page.locator('#bonusType').selectOption('Inspire');
    await expect(page.locator('#bonusLinkLabel')).toContainText('F3 name');
    await expect(page.locator('#bonusLinkHelp')).toBeVisible();

    await page.locator('#bonusMessage').fill('Brought a new PAX into Go30');
    await page.locator('#bonusLink').fill('NsNobodyByThisName');
    await page.locator('#bonusSaveBtn').click();
    await expect(page.locator('#bonusFormError')).toContainText('signed up', { timeout: LIVE_ROUND_TRIP_MS });

    await page.locator('#bonusLink').fill(NEW_SECOND.f3Name);
    await page.locator('#bonusSaveBtn').click();
    await expect(page.locator('#bonusFormCard')).toBeHidden({ timeout: LIVE_ROUND_TRIP_MS });
    await expect(page.locator('.bonus-entry', { hasText: 'Brought a new PAX into Go30' })).toBeVisible({ timeout: LIVE_ROUND_TRIP_MS });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
