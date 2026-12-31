/**
 * Check-in celebrations (F3Go30-koqf.2; docs/celebrations.md, ADR-025). Two parts:
 *   1. Pure rules: what a write earns, from day values the phone already holds. Node-testable.
 *   2. The button-level animations, and the before()/tap()/after()/failed() calls index.html makes
 *      around a check-in write: the daily animation at the tap, milestones once the server has
 *      confirmed (F3Go30-4zjj). Nothing here is stored; a failure here must never touch the write.
 * The higher levels (slide-up, pop-up, full screen) plug in through setMilestoneRenderer.
 */
(function () {
  // ── Rules ─────────────────────────────────────────────────────────────────
  // A "day map" is {'YYYY-MM-DD': 1 | 0 | -1 | ''}. '' is a known blank; a missing key is a day
  // the phone does not know, which never counts towards a milestone.
  var STREAKS = [5, 10, 20, 30], EMBER_RUN = 5, BEAT_MIN = 10;

  function utc(iso) { var p = iso.split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function addDays(iso, n) { var d = utc(iso); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function monthDays(monthKey) {
    var out = [], d = monthKey + '-01';
    while (d.slice(0, 7) === monthKey) { out.push(d); d = addDays(d, 1); }
    return out;
  }
  function allKnown(map, days) { return days.every(function (d) { return map[d] !== undefined; }); }
  function hits(map, days) { return days.filter(function (d) { return map[d] === 1; }).length; }

  /** Consecutive hits next to iso going `step` (-1 back, 1 forward). `open` = the run stops at a
   * day the phone does not know, so `len` is only a lower bound. Forward stops at today. */
  function runFrom(map, iso, step, todayIso) {
    var len = 0, d = addDays(iso, step);
    while (step < 0 || d <= todayIso) {
      if (map[d] !== 1) return { len: len, open: map[d] === undefined };
      len++; d = addDays(d, step);
    }
    return { len: len, open: false };
  }

  function dailyMoment(o, run) {
    if (o.value !== 1 && o.value !== 0) return null;
    if (o.dateIso !== o.todayIso && o.dateIso !== addDays(o.todayIso, -1)) return 'plain';
    if (o.value === 1) return 'hit';
    var prior = o.values[addDays(o.dateIso, -1)];
    if (prior === 0 || prior === -1) return 'calm';
    return run.len >= EMBER_RUN ? 'ember' : 'miss';
  }

  /** Milestones newly earned by writing a hit on o.dateIso. o.prevValue === undefined means the
   * phone does not know what was there before, so nothing can be called new. */
  function milestones(o) {
    var out = [];
    if (o.value !== 1 || o.prevValue === 1 || o.prevValue === undefined) return out;
    var map = o.values, date = o.dateIso, month = date.slice(0, 7);

    var left = runFrom(map, date, -1, o.todayIso), right = runFrom(map, date, 1, o.todayIso);
    if (!left.open && !right.open) {
      var total = left.len + 1 + right.len;
      var n = STREAKS.filter(function (s) { return s <= total && s > Math.max(left.len, right.len); }).pop();
      if (n) out.push({ key: 'streak', n: n, id: 'streak:' + n + ':' + addDays(date, -left.len) });
    }

    var sunday = addDays(date, -utc(date).getUTCDay()), week = [];
    for (var i = 0; i < 7; i++) week.push(addDays(sunday, i));
    if (hits(map, week) === 7) out.push({ key: 'week', id: 'week:' + sunday });

    var days = monthDays(month), soFar = days.filter(function (d) { return d <= o.todayIso; });
    if (!allKnown(map, soFar)) return out;
    var count = hits(map, soFar);
    if (count === Math.ceil(days.length / 2)) out.push({ key: 'half', n: count, id: 'half:' + month });
    var lastDays = monthDays(addDays(month + '-01', -1).slice(0, 7));
    if (allKnown(map, lastDays)) {
      var last = hits(map, lastDays);
      if (last >= BEAT_MIN && count === last + 1) out.push({ key: 'beat', n: last, id: 'beat:' + month });
    }
    if (count === days.length) out.push({ key: 'go30', n: count, id: 'go30:' + month });
    return out;
  }

  /** o = { dateIso, todayIso, value, prevValue, values }. values already holds the new value. */
  function judge(o) {
    var run = o.value === 0 ? runFrom(o.values, o.dateIso, -1, o.todayIso) : { len: 0, open: false };
    return { daily: dailyMoment(o, run), run: run.len, runOpen: run.open, milestones: milestones(o) };
  }

  /** A newly saved bonus entry is celebrated only when it really adds a point. */
  function bonusEarns(entry) {
    return !!(entry && entry.complete && entry.counts !== false && entry.duplicateLink !== true);
  }

  /** Day map from the client's board records ({dayDates, dayValues, priorMonthDayValues}) and the
   * writes made this pageview ({iso: value}). Later sources win; days after today are dropped. */
  function buildDayMap(records, writes, todayIso) {
    var map = {};
    function put(iso, v) { if (iso <= todayIso) map[iso] = (v === null || v === undefined) ? '' : v; }
    records.forEach(function (r) {
      var prior = r.priorMonthDayValues;
      if (!Array.isArray(prior) || !r.monthKey) return;
      var start = r.monthKey + '-01';
      // Empty counts as blank days only when the server confirms the PAX was not in the month before.
      if (!prior.length && r.priorMonthAbsent === true) monthDays(addDays(start, -1).slice(0, 7)).forEach(function (d) { put(d, ''); });
      prior.forEach(function (v, i) { put(addDays(start, i - prior.length), v); });
    });
    records.forEach(function (r) {
      (r.dayDates || []).forEach(function (d, i) { put(d, (r.dayValues || [])[i]); });
    });
    Object.keys(writes || {}).forEach(function (d) { put(d, writes[d]); });
    return map;
  }

  /** Stable 32-bit hash of the date and PAX name: a re-tap repeats the pick, nothing is stored. */
  function hash(text) {
    var h = 2166136261;
    for (var i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  /** About one day in 40 draws from the rare variations. */
  function pickVariation(set, dateIso, name) {
    var h = hash(dateIso + '|' + String(name || '').trim().toLowerCase());
    var rare = h % 40 === 0;
    var keys = Object.keys(set).filter(function (k) { return !!set[k].rare === rare; });
    return keys[(h >>> 8) % keys.length];
  }

  var rules = { judge: judge, bonusEarns: bonusEarns, buildDayMap: buildDayMap, pickVariation: pickVariation, addDays: addDays };

  // ── Button level: ported from the F3Go30-koqf design mock-up ──────────────
  function install() {
    var OUT = 'cubic-bezier(.2,.8,.2,1)';
    function reduced() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; }

    // A scope owns the animations, timers and stray elements of one piece, so it can be ended in one call.
    function scope() {
      var a = [], t = [], x = [], over = false;
      return {
        anim: function (e, frames, ms, o) {
          if (!e || over || reduced()) return; o = o || {};
          a.push(e.animate(frames, { duration: ms, delay: o.delay || 0, easing: o.ease || OUT, fill: 'backwards', iterations: o.times || 1, direction: o.alternate ? 'alternate' : 'normal' }));
        },
        at: function (ms, fn) { t.push(setTimeout(function () { if (!over) fn(); }, ms)); },
        own: function (e) { x.push(e); return e; },
        end: function () { over = true; t.forEach(clearTimeout); a.forEach(function (n) { n.cancel(); }); x.forEach(function (e) { e.remove(); }); }
      };
    }

    // ---- confetti: little day tiles in greens and pale gold; the canvas exists only while in use ----
    var cv = null, cx = null, bits = [], lastT = 0;
    function confetti(x, y, n, power, spread, angle) {
      if (reduced()) return;
      var idle = !cv;
      if (idle) { cv = el('canvas', 'cel-confetti'); cv.setAttribute('aria-hidden', 'true'); document.body.appendChild(cv); cx = cv.getContext('2d'); }
      cv.width = innerWidth; cv.height = innerHeight;
      var colors = ['#3f8b75', '#7fc4ac', '#ffd873', '#d99a06', '#f8f4ea'];
      for (var i = 0; i < n; i++) {
        var a = (angle === undefined ? -Math.PI / 2 : angle) + (Math.random() - .5) * spread, v = power * (.45 + Math.random() * .75);
        bits.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, s: 5 + Math.random() * Math.min(6, power / 90), r: Math.random() * 6, vr: (Math.random() - .5) * 9, f: Math.random() * 6, c: colors[i % colors.length], life: .7 + power / 900 + Math.random() * .5, age: 0 });
      }
      if (idle) { lastT = performance.now(); requestAnimationFrame(tick); }
    }
    function tick(t) {
      var dt = Math.min((t - lastT) / 1000, .04); lastT = t; cx.clearRect(0, 0, cv.width, cv.height);
      bits = bits.filter(function (p) { p.age += dt; return p.age < p.life && p.y < cv.height + 20; });
      bits.forEach(function (p) {
        p.vy += 900 * dt; p.vx *= 1 - 1.4 * dt; p.vy *= 1 - .9 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; p.f += 9 * dt;
        cx.save(); cx.globalAlpha = Math.min(1, (p.life - p.age) * 4); cx.translate(p.x, p.y); cx.rotate(p.r); cx.scale(1, .35 + .65 * Math.abs(Math.cos(p.f)));
        cx.fillStyle = p.c; cx.beginPath(); if (cx.roundRect) cx.roundRect(-p.s / 2, -p.s / 2, p.s, p.s, p.s * .25); else cx.rect(-p.s / 2, -p.s / 2, p.s, p.s); cx.fill(); cx.restore();
      });
      if (bits.length) requestAnimationFrame(tick); else { cv.remove(); cv = null; }
    }

    var FLAME = '<path class="f1" d="M27 3C30 13 42 18 42 33a15 15 0 0 1-30 0C12 25 17 22 18 15c4 2 6 5 7 8C28 17 28 10 27 3Z" fill="#de521c"></path><path class="f2" d="M27 25c2 5 7 7 7 13a7 7 0 0 1-14 0c0-4 3-5 4-8 1 1 2 2 2 3 1-2 1-5 1-8Z" fill="#ffd873"></path>';

    // ---- at the button ----
    // ---- LEVEL 1, minor: at the button ----
    var minor = scope();
    function line(statusEl, text) { statusEl.textContent = text; statusEl.classList.remove('status-late', 'status-warn'); minor.anim(statusEl, [{ transform: 'translateY(6px)' }, { transform: 'none' }], 300); }
    function press(btn, soft) { minor.anim(btn, [{ transform: 'none' }, { transform: soft ? 'scale(.97)' : 'scale(.93)' }, { transform: soft ? 'none' : 'scale(1.05)' }, { transform: 'none' }], soft ? 500 : 380, { ease: 'ease-out' }); }

    // The yard: a see-through layer over the button row and the 70 px above it. y = 70 is the button's
    // top edge. "back" is clipped at that edge, so anything in it reads as standing behind the button.
    function yard(btn) {
      var row = btn.parentNode, y = minor.own(el('div', 'cel-yard', '<div class="back"></div>')); row.style.position = 'relative'; y.setAttribute('aria-hidden', 'true');
      y.style.top = (btn.offsetTop - 70) + 'px'; row.appendChild(y);
      return {
        btn: btn, x: btn.offsetLeft + btn.offsetWidth / 2, l: btn.offsetLeft, r: btn.offsetLeft + btn.offsetWidth, w: row.offsetWidth, h: btn.offsetHeight,
        put: function (html, x, py, size, front) { var o = el('div', 'at', '<div>' + html + '</div>'); o.style.cssText = 'left:' + x + 'px;top:' + py + 'px;font-size:' + size + 'px'; (front ? y : y.firstChild).appendChild(o); return o.firstChild; }
      };
    }
    // Keyframes as [ms, transform, opacity]; motion is linear between them unless a frame says otherwise.
    function mv(e, frames) { var T = frames[frames.length - 1][0]; minor.anim(e, frames.map(function (f) { var k = { offset: f[0] / T, transform: f[1], opacity: f[2] === undefined ? 1 : f[2] }; if (f[3]) k.easing = f[3]; return k; }), T, { ease: 'linear' }); }
    function draw(p, from, to) { p.style.strokeDasharray = '1 1'; p.setAttribute('pathLength', 1); minor.anim(p, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], to - from, { delay: from, ease: 'linear' }); }
    function jolt(btn, at, deg) { minor.anim(btn, [{ transform: 'none' }, { transform: 'translateY(4px) scale(.95) rotate(' + (deg || 0) + 'deg)' }, { transform: 'translateY(-2px) scale(1.02)' }, { transform: 'none' }], 260, { delay: at, ease: 'ease-out' }); }
    // Things that walk along the top edge, bobbing as they go.
    function walk(e, x0, x1, t0, t1, bob) { var n = 8, f = [[0, 'translateX(' + x0 + 'px)', 0], [t0 + 1, 'translateX(' + x0 + 'px)', 0]]; for (var i = 0; i <= n; i++) f.push([t0 + 2 + (t1 - t0 - 2) * i / n, 'translate(' + (x0 + (x1 - x0) * i / n) + 'px,' + (i % 2 ? -bob : 0) + 'px) rotate(' + (i % 2 ? 4 : -4) + 'deg)', i === 0 || i === n ? 0 : 1]); mv(e, f); }

    var STAMP = '<svg width="54" height="58" viewBox="0 0 54 58"><circle cx="27" cy="9" r="8" fill="#8a5a33"></circle><path d="M23 14h8l3 24H20Z" fill="#8a5a33"></path><rect x="5" y="38" width="44" height="13" rx="3" fill="#6e4526"></rect><rect x="8" y="51" width="38" height="5" fill="#2f5d50"></rect></svg>';
    var HOB = 'stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" fill="none"';
    var POSES = ['<circle cx="35" cy="13" r="6"></circle><path d="M35 20V40M35 40 29 57M35 40 41 57M35 26 27 36M35 26 43 36"></path>', '<circle cx="40" cy="30" r="6"></circle><path d="M37 36 30 47 42 50 36 57M37 39 46 56"></path>', '<circle cx="61" cy="36" r="6"></circle><path d="M54 39 28 47 7 57M51 40V57"></path>', '<circle cx="35" cy="14" r="6"></circle><path d="M35 21V40M35 40 30 55M35 40 40 55M35 26 25 9M35 26 45 9"></path>'];
    var YETI = '<svg width="58" height="78" viewBox="0 0 60 80" class="cel-yeti"><g stroke-linecap="round" fill="none"><path class="a1" d="M28 27 17 50" stroke-width="9"></path><path d="M27 50 21 78M34 50 41 78" stroke-width="11"></path></g><ellipse cx="30" cy="36" rx="13" ry="20" stroke="none"></ellipse><path d="M25 14c0-9 14-12 17-3 2 6 0 13-7 15-6 1-10-4-10-12Z" stroke="none"></path><path class="a2" d="M33 27 44 51" stroke-width="9" stroke-linecap="round" fill="none"></path></svg>';
    var BOOM = '<svg width="34" height="34" viewBox="0 0 34 34"><path d="M5 27C8 14 14 8 28 5" stroke="#8a5a33" stroke-width="8" stroke-linecap="round" fill="none"></path><path d="M6 23l5 2M23 5l2 5" stroke="#ffd873" stroke-width="2.500"></path></svg>';
    var SUN = '<svg width="62" height="44" viewBox="0 0 62 44"><circle cx="31" cy="42" r="17" fill="var(--cel-gold-2)"></circle><path d="M31 18V7M14 25 6 17M48 25 56 17M9 40H0M53 40H62" stroke="var(--cel-gold-2)" stroke-width="4" stroke-linecap="round"></path></svg>';
    var TRUCK = '<svg width="96" height="60" viewBox="0 0 96 60"><path d="M10 4C16 4 18 8 20 14L28 50H84" stroke="var(--text-muted)" stroke-width="4" stroke-linecap="round" fill="none"></path><circle cx="32" cy="52" r="7" fill="var(--text-muted)"></circle><circle cx="32" cy="52" r="2.500" fill="var(--card-bg)"></circle><rect x="28" y="16" width="62" height="30" rx="6" fill="var(--soft-bg)" stroke="var(--btn-yes-hover-border)" stroke-width="2"></rect><text x="59" y="36" text-anchor="middle" font-size="13" font-weight="bold" font-family="Arial, sans-serif" fill="var(--btn-yes-fg)">I Hit it!</text></svg>';
    var LEDGER = '<svg width="112" height="46" viewBox="0 0 112 46"><rect x="1" y="1" width="110" height="60" rx="4" fill="var(--input-bg)" stroke="var(--border)" stroke-width="2"></rect><path class="w" d="M12 25c4-14 7-14 8 0 2-14 7-14 8 0 3 2 5-2 6-8-1 9 1 10 4 8 4-10 9-9 6-3-3 5 3 6 6 2 3-9 9-7 6-2-2 6 3 6 6 1 3-9 11-6 7-2-4 8 4 7 8 2 4-3 5-15 6-17-3 12-2 21 3 18" stroke="var(--link)" stroke-width="2.500" fill="none" stroke-linecap="round"></path><path class="u" d="M12 36C40 33 70 38 98 34" stroke="var(--link)" stroke-width="3" fill="none" stroke-linecap="round"></path></svg>';

    // Each variation: line, the still icon used for reduced motion, motion length in ms, and play(yard).
    var HITS = {
      muscle: { line: 'Strong work. Banked.', icon: '&#128170;', ms: 1240, play: function (y) {
        press(y.btn); mv(y.put('<span class="arm">&#128170;</span>', y.x, 40, 50), [[0, 'translateY(66px) rotate(24deg)', 1, 'ease-out'], [300, 'translateY(-5px) rotate(-8deg)'], [390, 'none'], [540, 'scale(1.2,1.1) rotate(-11deg)'], [660, 'none'], [810, 'scale(1.22,1.12) rotate(-11deg)'], [930, 'none'], [1000, 'none', 1, 'ease-in'], [1240, 'translateY(68px)']]);
        minor.at(300, function () { var r = y.btn.getBoundingClientRect(); confetti(r.left + r.width / 2, r.top, 16, 330, Math.PI * 1.1); }); } },
      stamp: { line: 'HC honored. Paperwork filed.', icon: '<b class="cel-hc">HC</b>', ms: 1400, play: function (y) {
        var cy = 70 + y.h / 2, m = y.put('<b class="cel-hc big">HC</b>', y.x, cy, 30, true), s = y.put(STAMP, y.x, cy - 26, 20, true);
        mv(s, [[0, 'translateY(-60px) rotate(-14deg)', 0, 'ease-in'], [90, 'translateY(-56px) rotate(-14deg)', 1, 'ease-in'], [250, 'none'], [400, 'none', 1, 'ease-out'], [640, 'translate(30px,-66px) rotate(16deg)', 0], [1400, 'translate(30px,-66px)', 0]]);
        mv(m, [[0, 'rotate(-9deg)', 0], [250, 'rotate(-9deg)', 0], [251, 'rotate(-9deg)', 1], [1200, 'rotate(-9deg)', 1], [1400, 'rotate(-9deg)', 0]]); jolt(y.btn, 250);
        [-1, 1].forEach(function (d) { [0, 1, 2].forEach(function (i) { mv(y.put('<i class="cel-puff"></i>', y.x + d * (y.r - y.l) * .42, 70 + y.h - 4 - i * 9, 10, true), [[0, 'scale(.2)', 0], [250, 'scale(.3)', 0], [260, 'scale(.4)', .8], [700, 'translate(' + d * (12 + i * 9) + 'px,' + (-6 - i * 7) + 'px) scale(' + (1.7 - i * .3) + ')', 0]]); }); }); } },
      parade: { line: 'Small parade. Budget was tight.', icon: '&#127930;', ms: 1450, play: function (y) {
        ['&#128681;', '&#129345;', '&#127930;'].forEach(function (e, i) { walk(y.put(e, y.x, 54, 27), -74, 80, i * 230, 1000 + i * 230, 7); }); minor.anim(y.btn, [{ transform: 'none' }, { transform: 'translateY(2px)' }], 140, { times: 10, alternate: true }); } },
      mumble: { line: 'Mumblechatter: cautiously impressed.', icon: '&#128172;', ms: 1450, play: function (y) {
        press(y.btn); [['nice', y.l + 26, 48], ['who’s that?', y.l + 102, 26], ['show-off', y.l + 140, 58]].forEach(function (b, i) { var t = 80 + i * 260; mv(y.put('<span class="cel-say">' + b[0] + '</span>', Math.min(b[1], y.w - 34), b[2], 14, true), [[0, 'scale(.1)', 0], [t, 'scale(.1)', 0], [t + 130, 'scale(1.18) rotate(-3deg)'], [t + 220, 'none'], [1280, 'none'], [1450, 'translateY(-8px)', 0]]); }); } },
      judges: { line: 'One judge is a hard grader.', icon: '<b class="cel-score">9</b>', ms: 1450, play: function (y) {
        press(y.btn); [10, 10, 9].forEach(function (n, i) { var t = [80, 210, 540][i]; mv(y.put('<b class="cel-score big">' + n + '</b>', y.x + (i - 1) * 34, 50, 18), [[0, 'translateY(46px)', 1], [t, 'translateY(46px)', 1, 'ease-out'], [t + 170, 'translateY(-6px) rotate(' + (i - 1) * 5 + 'deg)'], [t + 240, 'rotate(' + (i - 1) * 5 + 'deg)'], [1250, 'rotate(' + (i - 1) * 5 + 'deg)', 1, 'ease-in'], [1450, 'translateY(46px)']]); }); } },
      goat: { rare: true, line: 'Relax. He didn’t eat your check-in.', icon: '&#128016;', ms: 1480, play: function (y) {
        var bite = y.put('<i class="cel-bite"></i>', y.r - 5, 73, 10, true), g = y.put('&#128016;', y.r + 12, 52, 36, true), w = y.put('&#128075;', y.r - 26, 46, 26, true);
        mv(bite, [[0, 'scale(0)'], [380, 'scale(0)'], [400, 'scale(.6)'], [600, 'scale(.6)'], [620, 'scale(1)'], [1300, 'scale(1)'], [1480, 'scale(0)']]);
        mv(g, [[0, 'translateX(50px)', 0], [260, 'none'], [380, 'translateY(8px) rotate(-16deg)'], [480, 'none'], [600, 'translateY(8px) rotate(-16deg)'], [720, 'none'], [960, 'none'], [1080, 'translate(14px,-16px) rotate(12deg)'], [1300, 'translate(70px,0)', 0], [1480, 'translate(70px,0)', 0]]);
        mv(w, [[0, 'none', 0], [780, 'translateX(-14px)', 0], [860, 'rotate(-20deg)'], [940, 'rotate(20deg)'], [1020, 'rotate(-20deg)'], [1100, 'rotate(20deg)'], [1250, 'none', 0], [1480, 'none', 0]]); jolt(y.btn, 380, 1); jolt(y.btn, 600, 1); } },
      abduct: { rare: true, line: 'They’re studying your consistency.', icon: '&#128760;', ms: 1480, play: function (y) {
        var beam = y.put('<i class="cel-beam" style="height:' + (y.h / 2 + 54) + 'px"></i>', y.x, 24 + (y.h / 2 + 54) / 2, 10, true), c = y.put('&#9989;', y.x, 70 + y.h / 2, 24, true), u = y.put('&#128760;', y.x, 16, 38, true), up = -(y.h / 2 + 44);
        mv(u, [[0, 'translate(110px,-24px) rotate(14deg)', 0, 'ease-out'], [280, 'none'], [560, 'translateY(-2px) rotate(-4deg)'], [840, 'rotate(4deg)'], [1200, 'none', 1, 'ease-in'], [1480, 'translate(-130px,-34px) rotate(-18deg)', 0]]);
        mv(beam, [[0, 'scaleX(.2)', 0], [280, 'scaleX(.2)', 0], [400, 'none', 1], [1080, 'none', 1], [1200, 'scaleX(.2)', 0], [1480, 'scaleX(.2)', 0]]);
        mv(c, [[0, 'scale(.3)', 0], [300, 'scale(1)', 1, 'ease-in-out'], [680, 'translateY(' + up + 'px) rotate(200deg) scale(.45)'], [780, 'translateY(' + up + 'px) rotate(200deg) scale(.45)', 1, 'ease-in-out'], [1120, 'rotate(360deg)'], [1300, 'rotate(360deg) scale(1.2)'], [1480, 'rotate(360deg)', 0]]); } },
      disco: { rare: true, line: 'Nobody tell the Q.', icon: '&#128378;', ms: 1480, play: function (y) {
        ['#7fc4ac', '#ffd873', '#6cbce0', '#e87ba4', '#ffd873'].forEach(function (c, i) { var a = i * 1.25, d = function (t) { return 'translate(' + 34 * Math.cos(a + t) + 'px,' + 26 * Math.sin(a + t) + 'px)'; }; mv(y.put('<i class="cel-spot" style="background:' + c + '"></i>', y.x, 66, 10, true), [[0, d(0), 0], [300, d(.5), .5], [740, d(1.3), .5], [1180, d(2.1), .5], [1480, d(2.6), 0]]); });
        mv(y.put('&#128378;', y.x, 46, 40, true), [[0, 'translateX(-70px)', 0, 'ease-out'], [380, 'translateX(-8px) rotate(-10deg)'], [560, 'translateX(4px) rotate(10deg)'], [740, 'translateX(-4px) rotate(-10deg)'], [920, 'translateX(4px) rotate(10deg)'], [1060, 'none', 1, 'ease-in'], [1480, 'translateX(80px) rotate(8deg)', 0]]); } },
      yeti: { rare: true, line: 'Even he heard about this.', icon: '<span class="cel-mini">' + YETI + '</span>', ms: 1500, play: function (y) {
        var e = y.put(YETI, y.x, 45, 10), f = [[0, 'translateX(-78px)', 0]]; for (var i = 1; i <= 8; i++) f.push([i * 180, 'translate(' + (-78 + i * 19) + 'px,' + (i % 2 ? 3 : 0) + 'px) rotate(' + (i % 2 ? 2 : -1) + 'deg)', i === 8 ? 0 : 1]); f.push([1500, 'translateX(78px)', 0]); mv(e, f);
        [['.a1', 1], ['.a2', -1]].forEach(function (a) { var p = e.querySelector(a[0]); p.style.transformOrigin = '30px 27px'; minor.anim(p, [{ transform: 'rotate(' + 16 * a[1] + 'deg)' }, { transform: 'rotate(' + -26 * a[1] + 'deg)' }], 360, { times: 4, alternate: true, ease: 'ease-in-out' }); }); } },
      ducks: { rare: true, line: 'The PAX are getting younger.', icon: '&#129414;', ms: 1500, play: function (y) {
        walk(y.put('&#129414;', y.x, 52, 34), 76, -84, 0, 1200, 4); [0, 1, 2].forEach(function (i) { walk(y.put('&#128036;', y.x, 58, 21), 84, -78, 130 + i * 90, 1310 + i * 90, 6); }); } }
    };
    var MISSES = {
      burpee: { line: 'The app did a burpee for you.', icon: '<span class="cel-mini"><svg viewBox="0 0 70 60" ' + HOB + '>' + POSES[0] + '</svg></span>', ms: 1450, play: function (y) {
        var e = y.put('<svg width="70" height="60" viewBox="0 0 70 60" ' + HOB + '>' + POSES.map(function (p) { return '<g>' + p + '</g>'; }).join('') + '</svg>', y.x, 40, 10), g = e.querySelectorAll('g'), T = 1450;
        mv(e, [[0, 'translateY(-74px)', 1, 'ease-in'], [190, 'none'], [380, 'none'], [520, 'translateY(4px)'], [660, 'none'], [840, 'none', 1, 'ease-out'], [980, 'translateY(-10px)', 1, 'ease-in'], [1120, 'none'], [1300, 'none'], [T, 'none', 0]]);
        [[[0, 200], [1120, T]], [[200, 340], [700, 840]], [[340, 700]], [[840, 1120]]].forEach(function (spans, i) { var f = [{ opacity: spans[0][0] === 0 ? 1 : 0, offset: 0, easing: 'step-end' }]; spans.forEach(function (s) { if (s[0]) f.push({ opacity: 1, offset: s[0] / T, easing: 'step-end' }); if (s[1] < T) f.push({ opacity: 0, offset: s[1] / T, easing: 'step-end' }); }); f.push({ opacity: spans[spans.length - 1][1] === T ? 1 : 0, offset: 1 }); minor.anim(g[i], f, T, { ease: 'linear' }); });
        jolt(y.btn, 190); jolt(y.btn, 1120); } },
      six: { line: 'The Six saved you a spot.', icon: '&#128034;', ms: 1500, play: function (y) { press(y.btn, true); walk(y.put('<span class="cel-flag">&#128681;</span>&#128034;', y.x, 52, 34), 58, -58, 0, 1500, 2); } },
      sunrise: { line: 'Fresh gloom coming right up.', icon: '&#127749;', ms: 1450, play: function (y) { press(y.btn, true); mv(y.put(SUN, y.x, 48, 10), [[0, 'translateY(46px)', 1, 'ease-out'], [850, 'none'], [1250, 'none'], [1450, 'none', 0]]); } },
      boomerang: { line: 'Comes back around. So do you.', icon: '<span class="cel-mini">' + BOOM + '</span>', ms: 1400, play: function (y) {
        var e = y.put(BOOM, y.x, 70 + y.h / 2, 10, true), f = [], rx = Math.max(40, y.w - y.x - 24); for (var i = 0; i <= 12; i++) { var a = i / 12 * 2 * Math.PI; f.push([1150 * i / 12, 'translate(' + (rx / 2 * (1 - Math.cos(a))) + 'px,' + (-(y.h / 2 + 34) * (i <= 6 ? Math.sin(a / 2) : 1) * (i > 6 ? Math.cos((a - Math.PI) / 2) : 1)) + 'px) rotate(' + i * 100 + 'deg)', i === 0 ? 0 : 1]); } f.push([1400, 'rotate(1200deg) scale(.4)', 0]); mv(e, f); jolt(y.btn, 1130); } },
      ledger: { line: 'Honest entry. Respect.', icon: '&#9999;&#65039;', ms: 1450, play: function (y) {
        var e = y.put(LEDGER, y.x, 47, 10), p = y.put('&#9999;&#65039;', y.x, 32, 24, true); mv(e, [[0, 'translateY(46px)', 1, 'ease-out'], [170, 'none'], [1270, 'none', 1, 'ease-in'], [1450, 'translateY(46px)']]); draw(e.querySelector('.w'), 190, 730); draw(e.querySelector('.u'), 820, 1060);
        mv(p, [[0, 'translate(-36px,0)', 0], [180, 'translate(-36px,2px)'], [280, 'translate(-24px,-6px)'], [380, 'translate(-12px,4px)'], [480, 'translate(6px,-5px)'], [580, 'translate(20px,4px)'], [730, 'translate(46px,-4px)'], [820, 'translate(-36px,14px)', 1, 'ease-out'], [1060, 'translate(52px,12px)'], [1180, 'translate(58px,-4px) rotate(20deg)'], [1300, 'translate(58px,-14px)', 0], [1450, 'translate(58px,-14px)', 0]]); } },
      dog: { rare: true, line: 'He brought you tomorrow.', icon: '&#127873;', ms: 1500, play: function (y) {
        press(y.btn, true); var g = y.put('&#127873;', y.x, 54, 26, true), d = y.put('&#128021;', y.x, 48, 38, true);
        mv(d, [[0, 'translateX(120px)', 0], [120, 'translate(92px,-8px) rotate(-5deg)'], [240, 'translate(66px,0) rotate(4deg)'], [380, 'translate(34px,-6px) rotate(-5deg)'], [500, 'translate(30px,4px) rotate(-10deg)'], [640, 'translate(32px,0)'], [760, 'translate(32px,-9px)'], [860, 'translate(32px,0)'], [960, 'translate(32px,-9px)'], [1060, 'translate(32px,0)'], [1320, 'translateX(110px)', 0], [1500, 'translateX(110px)', 0]]);
        mv(g, [[0, 'translate(98px,-4px)', 0], [120, 'translate(70px,-10px)'], [240, 'translate(44px,-2px)'], [380, 'translate(12px,-8px)'], [500, 'none'], [600, 'scale(1.15,.85)'], [700, 'none'], [1300, 'none'], [1500, 'none', 0]]); } },
      spare: { rare: true, line: 'Ordered you a fresh one for tomorrow.', icon: '&#128230;', ms: 1500, play: function (y) {
        y.btn.style.transformOrigin = '8% 0'; minor.anim(y.btn, [{ transform: 'none' }, { transform: 'rotate(7deg)' }, { transform: 'rotate(3deg)' }, { transform: 'rotate(5deg)', offset: .75 }, { transform: 'none' }], 1300, { ease: 'ease-in-out' });
        mv(y.put(TRUCK, y.x, 36, 10, true), [[0, 'translateX(150px)', 0], [120, 'translateX(125px)', 1, 'ease-out'], [720, 'translateX(-6px)'], [820, 'none'], [1300, 'none'], [1500, 'none', 0]]); } }
    };

    // ---- the daily animation: picked by date and name ----
    function playDaily(dateIso, name, kind, btn, statusEl) {
      var set = kind === 'hit' ? HITS : MISSES, v = set[pickVariation(set, dateIso, name)];
      if (reduced()) statusEl.innerHTML = '<span class="cel-still" aria-hidden="true">' + v.icon + '</span>' + v.line;
      else { line(statusEl, v.line); v.play(yard(btn)); }
      return v.ms;
    }
    // The small checkmark pop at the button's corner, shared by plain and calm.
    function check(btn) { if (!reduced()) mv(yard(btn).put('<b class="cel-check">&#10003;</b>', btn.offsetLeft + btn.offsetWidth - 6, 74, 17, true), [[0, 'scale(.2)', 0, 'ease-out'], [180, 'scale(1.15)'], [260, 'none'], [900, 'none'], [1100, 'none', 0]]); }
    // Days older than yesterday: a plain checkmark, no joke.
    function plain(btn, statusEl) { line(statusEl, 'Logged.'); check(btn); }
    // Second miss in a row or later: no joke, no figure.
    var CALM = ['Logged. Tomorrow is open.', 'Thanks for logging it. Tomorrow is open.'];
    function calm(btn, statusEl, dateIso) { press(btn, true); line(statusEl, CALM[hash(dateIso) % CALM.length]); check(btn); }
    // A run of 5 or more ends: the flame burns down to an ember. It does not go out.
    // run is null when the phone does not know where the run began, so no number is claimed.
    function ember(btn, statusEl, run) {
      line(statusEl, (run ? 'A run of ' + run + '.' : 'That run ends here.') + ' Next one: tomorrow.'); press(btn, true); if (reduced()) return;
      var f = yard(btn).put('<svg width="50" height="54" viewBox="4 0 46 50">' + FLAME + '<circle class="em" cx="27" cy="45" r="5" fill="#de521c"></circle></svg>', btn.offsetLeft + btn.offsetWidth / 2, 44, 10), em = f.querySelector('.em');
      mv(f, [[0, 'translateY(56px)', 1, 'ease-out'], [260, 'none'], [1300, 'none'], [1480, 'none', 0]]);
      em.style.transformOrigin = '27px 45px'; minor.anim(em, [{ transform: 'scale(.9)' }, { transform: 'scale(1.3)' }], 230, { delay: 700, times: 3, alternate: true });
      ['.f1', '.f2'].forEach(function (c) { var p = f.querySelector(c); p.style.transformOrigin = '27px 48px'; p.style.transform = 'scale(0)'; minor.anim(p, [{ transform: 'none' }, { transform: 'scale(1.04,.96) skewX(-5deg)', offset: .3 }, { transform: 'scale(.7,.55) skewX(4deg)', offset: .65 }, { transform: 'scale(0)' }], 650, { delay: 330, ease: 'ease-in' }); });
    }

    // ---- the calls index.html makes around a check-in write ----
    // index.html's own globals (state, $, loadDashboard_, ...) are read here and never written.
    var pending = {}, shown = {}, renderer = null, HISTORY_WAIT_MS = 4000;
    var lastPlayed = Promise.resolve(); // settles when the latest daily animation is over

    function records(dateIso) {
      var keys = [addDays(dateIso.slice(0, 7) + '-01', -1).slice(0, 7), dateIso.slice(0, 7), state.todayIso.slice(0, 7)];
      return keys.filter(function (k, i) { return keys.indexOf(k) === i && state.board[k]; })
        .map(function (k) { return state.board[k]; });
    }
    /** confirmed = true: a day still waiting for the server counts as what it last confirmed. */
    function dayMap(dateIso, confirmed) {
      var writes = {};
      Object.keys(state.locallyWrittenIso).forEach(function (d) { writes[d] = statusToValue_(state.locallyWrittenIso[d]); });
      var unsaved = (confirmed && state.unsavedByIso_) || {};
      Object.keys(unsaved).forEach(function (d) { writes[d] = statusToValue_(unsaved[d].confirmed); });
      return buildDayMap(records(dateIso), writes, state.todayIso);
    }
    function on() { return !!state.celebrationsOn; }

    function before(dateIso, value, btn) {
      minor.end(); minor = scope();
      if (!on()) { delete pending[dateIso]; return; }
      var p = pending[dateIso];
      if (!p) { // a second tap before the first is acked keeps the last saved value as "before"
        var prev = dayMap(dateIso)[dateIso];
        var status = dateIso === state.todayIso ? state.todayStatus : dateIso === state.yesterdayIso ? state.yesterdayStatus : null;
        if (prev === undefined && status) { prev = statusToValue_(status); if (prev === null) prev = ''; }
        p = pending[dateIso] = { prev: prev };
      }
      p.value = value; p.btn = btn;
    }

    /** Where the daily moment may play: only while the day written is still the one on screen. */
    function target(dateIso, btn) {
      if (state.currentStep !== 'checkin' || !btn || !btn.offsetParent) return null;
      if (document.querySelector('.announce-overlay:not(.hidden)')) return null;
      var id = state.advancedOpen ? (state.selectedDateIso === dateIso ? 'checkinStatusNote' : null)
        : dateIso === state.todayIso ? 'todayStatusNote' : dateIso === state.yesterdayIso ? 'yesterdayStatusNote' : null;
      return id && $(id);
    }

    /** The daily animation, from what the phone holds at the tap. Returns how long it runs (ms). */
    function playAtTap(dateIso, p) {
      if (!on()) return 0;
      var values = dayMap(dateIso);
      if (values[dateIso] !== p.value) return 0;
      var result = judge({ dateIso: dateIso, todayIso: state.todayIso, value: p.value, prevValue: p.prev, values: values });
      var statusEl = result.daily && target(dateIso, p.btn);
      if (!statusEl) return 0;
      var ms;
      if (result.daily === 'plain') { plain(p.btn, statusEl); ms = 1100; }
      else if (result.daily === 'calm') { calm(p.btn, statusEl, dateIso); ms = 1100; }
      else if (result.daily === 'ember') { ember(p.btn, statusEl, result.runOpen ? null : result.run); ms = 1500; }
      else ms = playDaily(dateIso, state.f3Name, result.daily, p.btn, statusEl);
      return reduced() ? 0 : ms;
    }

    /** Hands newly earned milestones to the renderer. Only called once the server has confirmed. */
    function celebrateMilestones(dateIso, p) {
      if (!on() || pending[dateIso]) return undefined; // a newer tap on this day answers for it
      var values = dayMap(dateIso, true);
      if (values[dateIso] !== p.value) return undefined;
      var result = judge({ dateIso: dateIso, todayIso: state.todayIso, value: p.value, prevValue: p.prev, values: values });
      var fresh = result.milestones.filter(function (m) { return !shown[m.id]; });
      if (!fresh.length) return undefined;
      fresh.forEach(function (m) { shown[m.id] = true; });
      return renderer({ daily: result.daily, milestones: fresh }, { dateIso: dateIso });
    }

    /** A milestone needs the month before. That arrives with the dashboard payload, so wait for it
     * (briefly) when the phone does not have it yet. */
    function history(dateIso) {
      function loaded() { var r = state.board[dateIso.slice(0, 7)]; return !!r && Array.isArray(r.priorMonthDayValues); }
      if (loaded()) return Promise.resolve();
      var fetch = Promise.resolve(state.dashboardPrefetchPromise).then(function () {
        return loaded() ? null : loadDashboard_(dateIso, { silent: true });
      }).catch(function () { /* judged with what the phone has */ });
      return Promise.race([fetch, new Promise(function (done) { setTimeout(done, HISTORY_WAIT_MS); })]);
    }

    /** At the tap, after the board shows the new value. */
    function tap(dateIso, status) {
      var p = pending[dateIso];
      if (!p || statusToValue_(status) !== p.value) return;
      var ms = 0;
      try { ms = playAtTap(dateIso, p); } catch (e) { console.warn('celebrations', e); }
      lastPlayed = new Promise(function (done) { setTimeout(done, ms); });
    }

    /** Once the write is confirmed. Returns a promise that resolves when the celebration is over
     * (at once when there is none), so the page can hold its own pop-ups. */
    function after(dateIso, status) {
      var p = pending[dateIso], played = lastPlayed;
      if (!p || statusToValue_(status) !== p.value) return played;
      delete pending[dateIso];
      if (!renderer) return played;
      return played.then(function () { return history(dateIso); })
        .then(function () { return celebrateMilestones(dateIso, p); })
        .catch(function (e) { console.warn('celebrations', e); });
    }

    /** The write did not save: end the animation and forget the tap. */
    function failed(dateIso) {
      delete pending[dateIso];
      minor.end(); minor = scope();
    }

    window.Celebrations = {
      before: before, tap: tap, after: after, failed: failed, rules: rules,
      setMilestoneRenderer: function (fn) { renderer = fn; },
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = rules;
    module.exports.install = install;
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') install();
})();
