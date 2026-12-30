/**
 * Optimistic check-in in a real browser (F3Go30-4zjj): a tap that then fails, and a tap lost to the
 * app closing that is resent at the next launch. Every request is intercepted; no live backend.
 *
 * Usage:
 *   npx playwright test tests/playwright/optimistic-checkin.spec.js --project=no_live_session
 */
const { test, expect } = require('@playwright/test');
const { startStaticServer_ } = require('./live-check-helpers.js');

const FAKE_WEBAPP_URL = 'https://script.google.com/macros/s/AKfycb-optimistic-checkin-test/exec';

test.use({ storageState: undefined, viewport: { width: 390, height: 844 }, headless: true });

function iso(d) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

function json(route, payload) {
  return route.fulfill({
    status: 200, contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(payload),
  });
}

/** A backend holding one PAX's today/yesterday, both blank. `checkin(route, body)` decides the
 * fate of each write. */
async function backend(page, checkin) {
  const now = new Date();
  const today = iso(now);
  const yesterday = iso(new Date(now.getTime() - 86400000));
  const monthKey = today.slice(0, 7);
  const days = {};
  const sent = [];
  const grid = () => [yesterday, today].filter((d) => d.slice(0, 7) === monthKey)
    .map((d) => ({ dateIso: d, status: days[d] || 'pending' }));
  await page.route('**/exec*', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    if (body.action === 'identify') {
      return json(route, {
        ok: true, matched: true, identityToken: 'tok-test', f3Name: 'Little John', email: 'lj@example.test',
        team: 'Crucible', monthLabel: 'This month', goals: null, resolvedContext: null,
        nextMonthRegistered: true, monthGrid: grid(), todayStatus: days[today] || 'pending',
        yesterdayStatus: days[yesterday] || 'pending', yesterdayAvailable: true,
        availableMonths: [{ monthKey, label: 'This month' }], registeredMonthKeys: [monthKey],
        config: { celebrations: true },
      });
    }
    if (body.action === 'monthGrid') return json(route, { ok: true, registered: true, monthKey, monthGrid: grid() });
    if (body.action === 'checkin') { sent.push(body); return checkin(route, body, days, today); }
    return json(route, { ok: false, error: 'not_needed' });
  });
  return { sent, today };
}

test.describe('Optimistic check-in (F3Go30-4zjj)', () => {
  let origin;
  let server;

  test.beforeAll(async () => {
    server = await startStaticServer_();
    origin = `http://127.0.0.1:${server.address().port}`;
  });

  test.afterAll(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  const url = () => `${origin}/index.html?webapp=${encodeURIComponent(FAKE_WEBAPP_URL)}&cmd=checkin&id=tok-test`;
  const stored = (page) => page.evaluate(() => Object.keys(localStorage)
    .filter((k) => k.startsWith('go30PendingCheckins:'))
    .flatMap((k) => Object.values(JSON.parse(localStorage.getItem(k)).value)));

  test('a tap shows at once, and a failed save puts the old value back with the banner', async ({ page }) => {
    let release;
    await backend(page, (route) => new Promise((resolve) => {
      release = () => resolve(json(route, { ok: false, error: 'day_column_not_found' }));
    }));
    await page.goto(url());
    await page.locator('#todayYesBtn').click();

    await expect(page.locator('#todayYesBtn')).toHaveClass(/current/);
    await expect(page.locator('#todayYesBtn')).toBeEnabled();
    await expect(page.locator('#todayYesBtn')).not.toContainText('Saving');
    await expect(page.locator('#todayStatusNote')).toHaveClass(/save-pending/);
    expect(await stored(page)).toHaveLength(1);
    await expect.poll(() => typeof release).toBe('function');
    release();

    await expect(page.locator('#apiErrorBanner')).toBeVisible();
    await expect(page.locator('#todayNoneBtn')).toHaveClass(/current/);
    await expect(page.locator('#todayYesBtn')).not.toHaveClass(/current/);
    await expect(page.locator('#todayStatusNote')).not.toHaveClass(/save-pending/);
    expect(await stored(page)).toHaveLength(0);
  });

  test('a tap lost to the app closing is resent by date at the next launch, and the PAX is told', async ({ page }) => {
    let lost = true;
    const api = await backend(page, (route, body, days, today) => {
      if (lost) return new Promise(() => {}); // never answered
      days[today] = body.value === 1 ? 'done' : 'missed';
      return json(route, { ok: true });
    });
    await page.goto(url());
    await page.locator('#todayYesBtn').click();
    await expect.poll(() => api.sent.length).toBe(1);

    lost = false;
    await page.reload();

    await expect(page.locator('#resendNotice')).toContainText('It is saved now.');
    expect(api.sent).toHaveLength(2);
    expect(api.sent.map((b) => b.day)).toEqual([api.today, api.today]);
    await expect(page.locator('#todayYesBtn')).toHaveClass(/current/);
    await expect(page.locator('#todayStatusNote')).not.toHaveClass(/save-pending/);
    expect(await stored(page)).toHaveLength(0);
  });
});
