const { test, expect } = require('@playwright/test');
const { startStaticServer_ } = require('./live-check-helpers.js');

let server;
test.beforeAll(async () => { server = await startStaticServer_(); });
test.afterAll(async () => { await new Promise(resolve => server.close(resolve)); });

async function openTeam(page, { hour = 8, today = '2026-01-01', notSignedUp, signedUpNext = [], formerBoard,
  formerContacts, contactsAvailable = true, boardAvailable = true, teamName = 'Crucible', soloTeam,
  teammateNames = ['Alpha', 'Beta', 'Gamma', 'Newcomer'], members = [
  { name: 'Alpha', phone: '+12025550101' }, { name: 'Beta', phone: '+12025550102' },
] } = {}) {
  const member = (name, dayValues = ['']) => ({ name, team: teamName, dayValues, nextMonthSignedUp: signedUpNext.includes(name) });
  const board = {
    ok: true, registered: true, soloTeam, f3Name: 'Viewer', team: teamName, monthKey: '2026-01',
    dayDates: [today], myTeam: [member('Viewer'), ...teammateNames.map(name => member(name, name === 'Beta' ? [1] : ['']))],
    teamPriorDays: {
      alpha: [['2025-12-29', 1], ['2025-12-30', 0], ['2025-12-31', '']],
      beta: [['2025-12-31', -1]],
    },
    teamYesterdayEligibility: { date: '2025-12-31', names: ['alpha'] },
    teamNotSignedUp: notSignedUp,
  };
  await page.clock.setFixedTime(new Date(`${today}T${String(hour).padStart(2, '0')}:00:00`));
  const origin = `http://127.0.0.1:${server.address().port}`;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.host !== 'example.test') return route.abort();
    const { action, dateISO } = JSON.parse(route.request().postData() || '{}');
    if (action === 'dashboard' && dateISO === '2025-12-31') {
      return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: formerBoard || { ok: false, error: 'unavailable' } });
    }
    const replies = {
      identify: {
        ok: true, matched: true, f3Name: 'Viewer', email: 'viewer@example.test', team: teamName,
        monthLabel: 'January 2026', goals: { who: 'Fixture goal' }, identityToken: 'fixture-session', yesterdayAvailable: true,
      },
      dashboard: boardAvailable ? board : { ok: false, error: 'unavailable' },
      teamContacts: contactsAvailable ? {
        ok: true, team: 'Crucible', monthKey: '2026-01', members, notSignedUp: formerContacts,
      } : { ok: false, error: 'unavailable' },
    };
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, json: replies[action] || { ok: true } });
  });
  await page.goto(`${origin}/?cmd=checkin&contextDate=${today}&webapp=https://example.test/exec`);
  await page.locator('#idF3Name').fill('Viewer');
  await page.locator('#idEmail').fill('viewer@example.test');
  await page.locator('#idEmail').press('Enter');
}

for (const [description, roster] of [
  ['unassigned', { teamName: '' }],
  ['alone on their team', { teammateNames: [] }],
  ['on SOLO (no team)', { teamName: 'SOLO (no team)', soloTeam: true }],
]) {
  test(`Your Team is hidden when the viewer is ${description}`, async ({ page }) => {
    const dashboard = page.waitForResponse(response => response.request().postDataJSON()?.action === 'dashboard');
    await openTeam(page, roster);
    await dashboard;
    await expect(page.locator('#todayYesBtn')).toBeEnabled();
    await expect(page.locator('#yourTeam')).toBeHidden();
  });
}

test('a teammate can see four check-in days and open text links without toggling the panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTeam(page);
  const team = page.getByRole('region', { name: 'Your Team' });
  const toggle = team.getByRole('button', { name: 'Your Team' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.nav-row + #yourTeam:last-child')).toHaveCount(1);
  await expect(team.locator('li')).toHaveCount(4);
  const [first, second] = await team.locator('li').evaluateAll(tiles => tiles.map(tile => {
    const { x, y } = tile.getBoundingClientRect();
    return { x, y };
  }));
  expect(second.x).toBe(first.x);
  expect(second.y).toBeGreaterThan(first.y);
  await expect(team.getByText('Viewer')).toHaveCount(0);
  const alpha = team.locator('li').filter({ hasText: 'Alpha' });
  await expect(alpha.locator('.day-mini-cell')).toHaveCount(4);
  await expect(alpha.getByLabel('2025-12-30: Missed it')).toHaveCount(1);
  await expect(alpha.getByLabel('No check-in yesterday')).toBeVisible();
  await expect(alpha.getByLabel('No check-in yesterday')).toContainText('⚠️');
  await expect(team.getByLabel('No check-in yesterday')).toHaveCount(1);
  await expect(team.getByRole('link', { name: 'Text Alpha' })).toHaveAttribute('href', 'sms:+12025550101');
  await expect(team.getByRole('link', { name: 'Text Gamma' })).toHaveAttribute('href', '#');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('12025550101');
  const group = team.getByRole('link', { name: 'Text your team' });
  await group.click();
  const dialog = page.getByRole('dialog', { name: 'Texting' });
  await expect(dialog.getByRole('link', { name: 'Text the others' })).toHaveAttribute('href', 'sms:+12025550101,+12025550102');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(alpha).toBeHidden();
});

test('from 10am a missed yesterday shows as urgent', async ({ page }) => {
  await openTeam(page, { hour: 13 });
  const alpha = page.locator('#yourTeam li').filter({ hasText: 'Alpha' });
  await expect(alpha.getByLabel('No check-in yesterday')).toContainText('Ⓧ');
});

test('tapping a teammate opens their view and back returns to check-in', async ({ page }) => {
  await openTeam(page);
  await page.locator('#yourTeam li').filter({ hasText: 'Alpha' }).getByRole('button', { name: 'Alpha' }).click();
  await expect(page.locator('#paxDetailName')).toHaveText('Alpha');
  await expect(page.locator('#pdCheckinBadge')).toContainText('⚠️');
  await page.locator('#paxDetailNextBtn').click();
  await expect(page.locator('#paxDetailName')).toHaveText('Beta');
  await page.locator('#headerBackBtn').click();
  await expect(page.locator('#yourTeam')).toBeVisible();
  await expect(page.locator('#step-dashboard')).toBeHidden();
});

const GONE = { through: '2026-01-04', names: ['Gone'] };

test('a teammate from last month who has not signed up is listed last, textable but outside the group', async ({ page }) => {
  await openTeam(page, { notSignedUp: GONE, formerContacts: [{ name: 'Gone', phone: '+12025550199' }] });
  const team = page.getByRole('region', { name: 'Your Team' });
  const gone = team.locator('li').last();
  await expect(gone).toContainText('Gone');
  await expect(gone).toContainText('Not signed up for January');
  await expect(gone.locator('.day-mini-cell')).toHaveCount(0);
  await expect(gone.locator('.checkin-status-badge')).toHaveCount(0);
  await expect(gone.getByRole('link', { name: 'Text Gone' })).toHaveAttribute('href', 'sms:+12025550199');
  await team.getByRole('link', { name: 'Text your team' }).click();
  await expect(page.getByRole('link', { name: 'Text the others' })).toHaveAttribute('href', 'sms:+12025550101,+12025550102');
});

test('the panel shows when only last month teammates remain', async ({ page }) => {
  await openTeam(page, { teammateNames: [], notSignedUp: GONE });
  await expect(page.locator('#yourTeam li')).toHaveCount(1);
});

test('last month teammates are hidden once the window has passed', async ({ page }) => {
  await openTeam(page, { teammateNames: [], notSignedUp: { through: '2025-12-31', names: ['Gone'] } });
  await expect(page.locator('#todayYesBtn')).toBeEnabled();
  await expect(page.locator('#yourTeam')).toBeHidden();
});

test('tapping an unsigned teammate opens last month and back returns to check-in', async ({ page }) => {
  const formerBoard = {
    ok: true, registered: true, f3Name: 'Viewer', team: 'Crucible', monthKey: '2025-12', totalDays: 31,
    dayDates: ['2025-12-31'], viewDayIndex: 0,
    paxBoard: [{ name: 'Crucible', members: [{ name: 'Gone', team: 'Crucible', dayValues: [1], daySegments: ['done'],
      rollingAverage: [1], priorMonthDayValues: [], bonusByType: {}, score: 1, scorePct: 100, streak: 1, maxStreak30: 1 }] }],
  };
  await openTeam(page, { notSignedUp: GONE, formerBoard });
  await page.getByRole('button', { name: 'Gone' }).click();
  await expect(page.locator('#paxDetailName')).toHaveText('Gone');
  await expect(page.locator('#paxDetailTeam')).toContainText('December 2025 · Not signed up for January');
  await page.locator('#headerBackBtn').click();
  await expect(page.locator('#yourTeam')).toBeVisible();
});

test('a failed load of last month offers a retry', async ({ page }) => {
  await openTeam(page, { notSignedUp: GONE });
  await page.getByRole('button', { name: 'Gone' }).click();
  await expect(page.locator('#yourTeam li').last()).toContainText('Tap to retry');
});

for (const [today, count] of [['2026-01-27', 1], ['2026-01-26', 0]]) {
  test(`next month sign-ups are marked on ${today}: ${count}`, async ({ page }) => {
    await openTeam(page, { today, signedUpNext: ['Alpha'] });
    await expect(page.locator('#yourTeam li')).toHaveCount(4);
    await expect(page.locator('#yourTeam').getByRole('img', { name: 'Signed up for next month' })).toHaveCount(count);
  });
}

test('Your Goals reopens the way it was left', async ({ page }) => {
  await openTeam(page);
  const label = page.locator('#goalsToggleLabel');
  await expect(label).toHaveAttribute('aria-expanded', 'false');
  await label.click();
  await page.reload();
  await expect(label).toHaveAttribute('aria-expanded', 'true');
});

for (const members of [[], [{ name: 'Alpha', phone: '+12025550101' }]]) {
  test(`team texting when ${members.length} teammate(s) share a number`, async ({ page }) => {
    await openTeam(page, { members });
    const team = page.getByRole('region', { name: 'Your Team' });
    const dialog = page.getByRole('dialog', { name: 'Texting' });
    await expect(team.locator('li')).toHaveCount(4);
    await expect(team.getByRole('link', { name: 'Text Beta' })).toHaveClass(/no-consent/);
    const groupIcon = team.getByRole('link', { name: 'Text your team' });
    if (members.length) {
      await expect(team.getByRole('link', { name: 'Text Alpha' })).not.toHaveClass(/no-consent/);
      await expect(groupIcon).not.toHaveClass(/no-consent/);
    } else await expect(groupIcon).toHaveClass(/no-consent/);
    await team.getByRole('link', { name: 'Text Beta' }).click();
    await expect(dialog).toContainText('Beta has not given consent for me to share their phone number.');
    await expect(dialog).toContainText('Ask them to update their signup info with consent.');
    await expect(dialog.getByRole('link')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await team.getByRole('link', { name: 'Text your team' }).click();
    await expect(dialog).toContainText(members.length ? 'Beta, Gamma, Newcomer have not' : 'Alpha, Beta, Gamma, Newcomer have not');
    const others = dialog.getByRole('link', { name: 'Text the others' });
    if (members.length) await expect(others).toHaveAttribute('href', 'sms:+12025550101');
    else await expect(others).toBeHidden();
    await expect(page.locator('#yourTeam li')).toHaveCount(4);
    const logged = await page.evaluate(() => Object.values(localStorage).flatMap(value => {
      try { return [].concat(JSON.parse(value)).filter(record => record && record.kind === 'teamText'); } catch (e) { return []; }
    }).map(record => [record.action, record.ctx.numbers, record.ctx.withoutConsent]));
    expect(logged).toEqual([['member', 0, 1], ['team', members.length, 4 - members.length]]);
  });
}

for (const failure of ['contacts', 'board']) {
  test(`${failure} failure does not prevent check-in`, async ({ page }) => {
    await openTeam(page, { contactsAvailable: failure !== 'contacts', boardAvailable: failure !== 'board' });
    const team = page.getByRole('region', { name: 'Your Team' });
    if (failure === 'contacts') {
      const text = team.getByRole('link', { name: 'Text Alpha' });
      await expect(text).toBeVisible();
      await expect(text).toBeDisabled();
      const group = team.getByRole('link', { name: 'Text your team' });
      await expect(group).toBeVisible();
      await expect(group).toBeDisabled();
    } else {
      await expect(page.locator('#yourTeam')).toBeHidden();
    }
    await expect(page.locator('#todayYesBtn')).toBeEnabled();
  });
}
