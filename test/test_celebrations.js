/**
 * Check-in celebrations (F3Go30-koqf.2; docs/celebrations.md, ADR-025): the pure rules in
 * static-pages/src/celebrations.js, and its before()/after() pair run against fake page globals.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = path.join(__dirname, '..', 'static-pages', 'src', 'celebrations.js');
const rules = require(SRC);

/** Day map: `hits` days of 1 ending the day before `end`, after a known blank. */
function run(end, hits, extra) {
  const map = {};
  map[rules.addDays(end, -hits - 1)] = '';
  for (let i = 1; i <= hits; i++) map[rules.addDays(end, -i)] = 1;
  return Object.assign(map, extra);
}
/** Writes `value` on dateIso over `map` and judges it, as of `todayIso`. */
function write(map, dateIso, value, opts = {}) {
  const values = Object.assign({}, map, { [dateIso]: value });
  const prevValue = 'prevValue' in opts ? opts.prevValue : '';
  return rules.judge({ dateIso, todayIso: opts.todayIso || dateIso, value, prevValue, values });
}
const keys = (r) => r.milestones.map((m) => m.key + (m.key === 'streak' ? ':' + m.n : ''));
/** Every day of a month set to v. */
function month(key, v) {
  const map = {};
  for (let d = key + '-01'; d.slice(0, 7) === key; d = rules.addDays(d, 1)) map[d] = v;
  return map;
}

test('daily: hit, miss, older day, No Check-in and Failed', () => {
  assert.equal(write({}, '2026-09-15', 1).daily, 'hit');
  assert.equal(write({}, '2026-09-14', 0, { todayIso: '2026-09-15' }).daily, 'miss');
  assert.equal(write({}, '2026-09-13', 1, { todayIso: '2026-09-15' }).daily, 'plain');
  assert.equal(write({}, '2026-09-13', 0, { todayIso: '2026-09-15' }).daily, 'plain');
  assert.equal(write({}, '2026-09-15', null).daily, null);
  assert.equal(write({}, '2026-09-15', -1).daily, null);
});

test('daily: second miss is calm; a run of 5 or more ending is ember, 4 is not', () => {
  assert.equal(write({ '2026-09-14': 0 }, '2026-09-15', 0).daily, 'calm');
  assert.equal(write({ '2026-09-14': -1 }, '2026-09-15', 0).daily, 'calm');
  const five = write(run('2026-09-15', 5), '2026-09-15', 0);
  assert.deepEqual([five.daily, five.run, five.runOpen], ['ember', 5, false]);
  assert.equal(write(run('2026-09-15', 4), '2026-09-15', 0).daily, 'miss');
});

test('streak: each threshold fires on the crossing day only, across a month end', () => {
  for (const n of [5, 10, 20, 30]) {
    const r = write(run('2026-09-03', n - 1), '2026-09-03', 1);
    assert.ok(keys(r).includes('streak:' + n), 'streak ' + n);
  }
  assert.ok(!keys(write(run('2026-09-15', 5), '2026-09-15', 1)).some((k) => k.startsWith('streak')));
});

test('streak: a late entry that joins two runs fires, an unknown day on either side does not', () => {
  const joined = run('2026-09-10', 3, { '2026-09-11': 1, '2026-09-12': 1, '2026-09-13': '' });
  assert.deepEqual(keys(write(joined, '2026-09-10', 1, { todayIso: '2026-09-13' })), ['streak:5']);
  const openLeft = { '2026-09-11': 1, '2026-09-12': 1, '2026-09-13': 1, '2026-09-14': 1 };
  assert.deepEqual(keys(write(openLeft, '2026-09-15', 1)), []);
});

test('an unknown or unchanged previous value earns nothing', () => {
  const map = run('2026-09-10', 4);
  assert.deepEqual(keys(write(map, '2026-09-10', 1, { prevValue: undefined })), []);
  assert.deepEqual(keys(write(map, '2026-09-10', 1, { prevValue: 1 })), []);
  assert.deepEqual(keys(write(map, '2026-09-10', 1)), ['streak:5']);
});

test('week: Sunday to Saturday, counted across a month end, late entries count', () => {
  // 2026-08-30 is a Sunday; the week ends Saturday 2026-09-05.
  const map = run('2026-09-05', 6);
  assert.ok(keys(write(map, '2026-09-05', 1)).includes('week'));
  const late = Object.assign(run('2026-09-05', 6), { '2026-09-05': 1, '2026-09-01': 0 });
  assert.ok(keys(write(late, '2026-09-01', 1, { todayIso: '2026-09-05', prevValue: 0 })).includes('week'));
  const unknown = Object.assign({}, map);
  delete unknown['2026-08-30'];
  assert.ok(!keys(write(unknown, '2026-09-05', 1)).includes('week'));
});

test('halfway: hits reach half the month rounded up, only with every day so far known', () => {
  const map = month('2026-09', 0);
  for (let d = 1; d <= 14; d++) map['2026-09-' + String(d).padStart(2, '0')] = 1;
  assert.ok(keys(write(map, '2026-09-20', 1)).includes('half'), '15 of 30');
  const feb = month('2027-02', 0);
  for (let d = 1; d <= 13; d++) feb['2027-02-' + String(d).padStart(2, '0')] = 1;
  assert.ok(keys(write(feb, '2027-02-20', 1)).includes('half'), '14 of 28');
  delete map['2026-09-17'];
  assert.ok(!keys(write(map, '2026-09-20', 1)).includes('half'));
});

test('beat last month: first hit above a total of 10 or more, all of last month known', () => {
  const last = (n) => {
    const m = month('2026-08', 0);
    for (let d = 1; d <= n; d++) m['2026-08-' + String(d).padStart(2, '0')] = 1;
    return m;
  };
  const now = (n) => {
    const m = {};
    for (let d = 1; d <= n; d++) m['2026-09-' + String(d).padStart(2, '0')] = 1;
    return m;
  };
  const beats = (lastMap, hits) => keys(write(Object.assign({}, lastMap, now(hits)), '2026-09-' + String(hits + 1).padStart(2, '0'), 1)).includes('beat');
  assert.ok(beats(last(10), 10));
  assert.ok(!beats(last(10), 11), 'only the first hit above');
  assert.ok(!beats(last(9), 9), 'under 10');
  const holed = last(10);
  delete holed['2026-08-31'];
  assert.ok(!beats(holed, 10));
});

test('Go30: every day of the month, judged for the month written even from the 1st', () => {
  const map = month('2026-09', 1);
  assert.ok(keys(write(map, '2026-09-30', 1, { todayIso: '2026-10-01' })).includes('go30'));
  assert.ok(!keys(write(Object.assign({}, map, { '2026-09-02': 0 }), '2026-09-30', 1)).includes('go30'));
  assert.ok(!keys(write(map, '2026-09-29', 1, { todayIso: '2026-09-29' })).includes('go30'), 'last day not here yet');
});

test('bonus: only a complete, counting, non-duplicate entry', () => {
  assert.ok(rules.bonusEarns({ complete: true }));
  assert.ok(!rules.bonusEarns({ complete: false }));
  assert.ok(!rules.bonusEarns({ complete: true, counts: false }));
  assert.ok(!rules.bonusEarns({ complete: true, duplicateLink: true }));
  assert.ok(!rules.bonusEarns(undefined));
});

test('buildDayMap: prior tail, blanks for a new PAX, writes win, future cut', () => {
  const rec = { monthKey: '2026-09', priorMonthDayValues: [1, 0], dayDates: ['2026-09-01', '2026-09-02', '2026-09-03'], dayValues: [1, null, 1] };
  assert.deepEqual(rules.buildDayMap([rec], { '2026-08-31': 1 }, '2026-09-02'),
    { '2026-08-30': 1, '2026-08-31': 1, '2026-09-01': 1, '2026-09-02': '' });
  const fresh = rules.buildDayMap([{ monthKey: '2026-09', priorMonthDayValues: [], priorMonthAbsent: true }], {}, '2026-09-02');
  assert.equal(Object.keys(fresh).length, 31);
  assert.equal(fresh['2026-08-01'], '');
  assert.deepEqual(rules.buildDayMap([{ monthKey: '2026-09', dayDates: [], dayValues: [] }], {}, '2026-09-02'), {});
  // Empty without the server's confirmation: a failed read or no prior tracker, so unknown.
  assert.deepEqual(rules.buildDayMap([{ monthKey: '2026-09', priorMonthDayValues: [] }], {}, '2026-09-02'), {});
});

test('variation pick repeats for the same date and name, and is rare about 1 day in 40', () => {
  const set = { a: {}, b: {}, r: { rare: true } };
  let rare = 0;
  for (let i = 0; i < 4000; i++) {
    const iso = rules.addDays('2026-01-01', i);
    const pick = rules.pickVariation(set, iso, 'Little John');
    assert.equal(rules.pickVariation(set, iso, ' little john '), pick);
    if (set[pick].rare) rare++;
  }
  assert.ok(rare > 50 && rare < 160, 'rare draws: ' + rare);
});

// ── before()/after() against fake page globals, with reduced motion on ──────
async function page(state, extra) {
  const els = {};
  const $ = (id) => els[id] || (els[id] = { textContent: '', innerHTML: '', classList: { remove() {} } });
  const window = (extra && extra.window) || { matchMedia: () => ({ matches: true }) };
  vm.runInNewContext(fs.readFileSync(SRC, 'utf8'), Object.assign({
    window, document: { querySelector: () => null }, state, $, setTimeout, clearTimeout, console,
    statusToValue_: (s) => ({ done: 1, missed: 0, absent: -1 }[s] ?? null),
    loadDashboard_: () => Promise.resolve(),
  }, extra));
  const save = async (value, status) => {
    window.Celebrations.before('2026-09-15', value, { offsetParent: {} });
    state.locallyWrittenIso['2026-09-15'] = status;
    window.Celebrations.tap('2026-09-15', status);
    await window.Celebrations.after('2026-09-15', status);
  };
  return { api: window.Celebrations, save, $ };
}
const stateFor = (over) => Object.assign({
  f3Name: 'Little John', todayIso: '2026-09-15', yesterdayIso: '2026-09-14', todayStatus: 'pending',
  currentStep: 'checkin', advancedOpen: false, celebrationsOn: true, board: {}, locallyWrittenIso: {},
}, over);

test('reduced motion shows a still icon and the line', async () => {
  const p = await page(stateFor());
  await p.save(1, 'done');
  assert.match(p.$('todayStatusNote').innerHTML, /^<span class="cel-still" aria-hidden="true">.+<\/span>.+/);
});

test('nothing celebrates unless the switch is on', async () => {
  const p = await page(stateFor({ celebrationsOn: undefined }));
  let called = 0;
  p.api.setMilestoneRenderer(() => { called++; });
  await p.save(1, 'done');
  assert.equal(p.$('todayStatusNote').innerHTML, '');
  assert.equal(called, 0);
});

test('a day changed in the calendar during the save gets no line', async () => {
  const p = await page(stateFor({ advancedOpen: true, selectedDateIso: '2026-09-10' }));
  await p.save(1, 'done');
  assert.equal(p.$('checkinStatusNote').innerHTML, '');
});

test('a milestone reaches the renderer once per session, after the daily animation', async () => {
  const dayDates = [10, 11, 12, 13, 14, 15].map((d) => '2026-09-' + d);
  const board = { '2026-09': { monthKey: '2026-09', priorMonthDayValues: [], dayDates, dayValues: ['', 1, 1, 1, 1, ''] } };
  const state = stateFor({ board });
  const p = await page(state);
  const seen = [];
  p.api.setMilestoneRenderer((result) => { seen.push(result.milestones.map((m) => m.id).join()); return true; });
  await p.save(1, 'done');
  assert.deepEqual(seen, ['streak:5:2026-09-11']);
  assert.match(p.$('todayStatusNote').innerHTML, /cel-still/, 'the daily moment already played at the tap');
  state.todayStatus = 'pending';
  state.locallyWrittenIso = {};
  await p.save(1, 'done');
  assert.equal(seen.length, 1);
});

test('the daily animation plays at the tap; the milestone waits for the server', async () => {
  const dayDates = [10, 11, 12, 13, 14, 15].map((d) => '2026-09-' + d);
  const board = { '2026-09': { monthKey: '2026-09', priorMonthDayValues: [], dayDates, dayValues: ['', 1, 1, 1, 1, 1] } };
  const state = stateFor({ board });
  const p = await page(state);
  const seen = [];
  p.api.setMilestoneRenderer(() => { seen.push(1); return true; });
  board['2026-09'].dayValues[5] = '';
  p.api.before('2026-09-15', 1, { offsetParent: {} });
  board['2026-09'].dayValues[5] = 1;
  state.locallyWrittenIso['2026-09-15'] = 'done';
  p.api.tap('2026-09-15', 'done');
  assert.match(p.$('todayStatusNote').innerHTML, /cel-still/);
  assert.equal(seen.length, 0, 'nothing confirmed yet');
  await p.api.after('2026-09-15', 'done');
  assert.equal(seen.length, 1);
});

test('a failed save earns no milestone', async () => {
  const p = await page(stateFor());
  let called = 0;
  p.api.setMilestoneRenderer(() => { called++; });
  p.api.before('2026-09-15', 1, { offsetParent: {} });
  p.api.failed('2026-09-15');
  await p.api.after('2026-09-15', 'done');
  assert.equal(called, 0);
});

// ── what index.html does with after(): the sign-up reminder waits, but is never lost ──
function reminder(limitMs) {
  const html = fs.readFileSync(path.join(path.dirname(SRC), 'index.html'), 'utf8');
  const fn = html.match(/function armSignupReminderAfter_[\s\S]*?\n  }\n/);
  assert.ok(fn, 'armSignupReminderAfter_ is in index.html');
  const ctx = { armed: 0, setTimeout, Promise, SIGNUP_REMINDER_CELEBRATION_MAX_MS_: limitMs };
  ctx.armSignupReminder_ = () => { ctx.armed++; };
  vm.runInNewContext(fn[0], ctx);
  return ctx;
}
const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('the sign-up reminder waits for the celebration, and arms when it fails or never ends', async () => {
  let finish;
  const waiting = reminder(10000);
  waiting.setTimeout = () => {}; // the time limit is not under test here
  waiting.armSignupReminderAfter_(new Promise((r) => { finish = r; }));
  await tick(5);
  assert.equal(waiting.armed, 0);
  finish();
  await tick(5);
  assert.equal(waiting.armed, 1);
  for (const celebration of [() => undefined, () => Promise.reject(new Error('boom'))]) {
    const r = reminder(10000);
    r.setTimeout = () => {};
    r.armSignupReminderAfter_(celebration());
    await tick(5);
    assert.equal(r.armed, 1);
  }
  const hung = reminder(10);
  hung.armSignupReminderAfter_(new Promise(() => {}));
  await tick(40);
  assert.equal(hung.armed, 1);
});

// ── with motion on: just enough DOM for the button-level pieces ──
const anim = () => ({ cancel() {} });
async function motionPage(state) {
  const marks = []; // one entry per checkmark put on the screen
  const node = () => ({
    style: {}, animate: anim, classList: { remove() {} }, firstChild: null,
    set innerHTML(h) { this.html = h; this.firstChild = node(); this.firstChild.html = h; },
    appendChild(c) { if (/cel-check/.test(c.html)) marks.push(c); }, setAttribute() {}, remove() {},
  });
  const statusEl = node();
  const p = await page(state, {
    $: () => statusEl, window: { matchMedia: () => ({ matches: false }) },
    document: { querySelector: () => null, createElement: node },
  });
  const btn = { offsetParent: {}, offsetLeft: 0, offsetWidth: 100, offsetTop: 0, offsetHeight: 40, parentNode: node(), animate: anim };
  return Object.assign(p, { statusEl, btn, marks });
}

test('after() resolves only once the animation has run; a second miss pops the checkmark on re-press too', async () => {
  const board = { '2026-09': { monthKey: '2026-09', priorMonthDayValues: [], dayDates: ['2026-09-14', '2026-09-15'], dayValues: [0, ''] } };
  const state = stateFor({ board });
  const p = await motionPage(state);
  for (const press of [1, 2]) {
    p.api.before('2026-09-15', 0, p.btn);
    board['2026-09'].dayValues[1] = 0;
    state.locallyWrittenIso['2026-09-15'] = 'missed';
    let over = false;
    p.api.tap('2026-09-15', 'missed');
    const done = p.api.after('2026-09-15', 'missed').then(() => { over = true; });
    assert.equal(p.marks.length, press);
    await tick(800);
    assert.match(p.statusEl.textContent, /Tomorrow is open/);
    assert.equal(over, false, 'callers wait for the checkmark, not only the soft press');
    await done;
  }
});
