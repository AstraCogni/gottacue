/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the reading clock.  Run:  node test/clock.test.js
 *
 * The whole contract of this file is "no jump, ever", so nearly every check is
 * a continuity assertion across a mutation: sample the position immediately
 * before and immediately after, and require them to be identical.
 */

const { Clock } = require('../src/js/clock.js');

let pass = 0, fail = 0;
const failures = [];

function check(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}

function ok(cond, what) { if (!cond) throw new Error(what || 'expected truthy'); }

function near(a, b, tol, what) {
  if (!(Math.abs(a - b) <= tol)) {
    throw new Error(`${what || 'value'}: expected ${b} ±${tol}, got ${a}`);
  }
}

/** Position must not change across the mutation. */
function continuous(t, mutate, what) {
  const before = Clock.positionAt(t);
  mutate();
  const after = Clock.positionAt(t);
  near(after, before, 1e-9, what);
}

/* ── Cruise ───────────────────────────────────────────────────────────────── */

check('a minute at 120 wpm advances 120 units', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  near(Clock.positionAt(60000), 120, 1e-9, 'position');
});

check('position is zero before play', () => {
  Clock.reset(0, 120);
  near(Clock.positionAt(999999), 0, 1e-9, 'position');
});

check('position is recomputed from anchors, not accumulated', () => {
  Clock.reset(0, 135);
  Clock.play(0);
  // Sampling at wildly different granularity must give the same answer.
  const coarse = Clock.positionAt(30000);
  for (let t = 0; t <= 30000; t += 17) Clock.positionAt(t);
  near(Clock.positionAt(30000), coarse, 1e-9, 'position after dense sampling');
});

/* ── Continuity across every mutation ─────────────────────────────────────── */

check('setWpm does not move the position', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  continuous(20000, () => Clock.setWpm(200, 20000), 'setWpm');
});

check('setWpm changes the rate from that moment on', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  const at = Clock.positionAt(60000);          // 120
  Clock.setWpm(240, 60000);
  near(Clock.positionAt(90000) - at, 120, 1e-9, 'units in the next 30s at 240 wpm');
});

check('pause does not move the position', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  continuous(15000, () => Clock.pause(15000), 'pause');
});

check('a paused clock does not advance', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.pause(15000);
  near(Clock.positionAt(999999), Clock.positionAt(15000), 1e-9, 'position while paused');
});

check('resume continues from where it paused', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.pause(30000);
  const held = Clock.positionAt(30000);
  Clock.play(90000);                            // an hour later, conceptually
  near(Clock.positionAt(90000), held, 1e-9, 'position at resume');
  near(Clock.positionAt(150000) - held, 120, 1e-9, 'a minute after resuming');
});

check('seek lands exactly on the target', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.seek(500, 10000);
  near(Clock.positionAt(10000), 500, 1e-9, 'position after seek');
});

check('setWpm while paused still does not move anything', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.pause(10000);
  continuous(10000, () => Clock.setWpm(90, 10000), 'setWpm while paused');
});

/* ── Eased seek ───────────────────────────────────────────────────────────── */

check('easeTo starts at the current position', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  continuous(10000, () => Clock.easeTo(400, 10000, 500), 'easeTo start');
});

check('easeTo arrives at the target', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.easeTo(400, 10000, 500);
  // At the end of the blend the b-line has advanced by dur at the cruise rate.
  near(Clock.positionAt(10500), 400 + 120 * 500 / 60000, 1e-6, 'position at ease end');
});

check('easeTo has no velocity kick at either end', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  const rate = 120 / 60000;                     // units per ms
  Clock.easeTo(400, 10000, 500);

  const dStart = Clock.positionAt(10001) - Clock.positionAt(10000);
  const dEnd = Clock.positionAt(10500) - Clock.positionAt(10499);
  near(dStart, rate, rate * 0.05, 'slope entering the ease');
  near(dEnd, rate, rate * 0.05, 'slope leaving the ease');
});

check('easeTo is monotone when moving forward', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.easeTo(400, 10000, 500);
  let prev = -Infinity;
  for (let t = 10000; t <= 10600; t += 5) {
    const p = Clock.positionAt(t);
    ok(p >= prev - 1e-9, `position went backwards at t=${t}`);
    prev = p;
  }
});

check('setWpm during an ease stays continuous', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.easeTo(400, 10000, 500);
  continuous(10200, () => Clock.setWpm(180, 10200), 'setWpm mid-ease');
  ok(!Clock.isEasing(), 'the ease should be cancelled, not left half-applied');
});

check('easeTo with no duration is a plain seek', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.easeTo(77, 5000, 0);
  near(Clock.positionAt(5000), 77, 1e-9, 'position');
});

/* ── Stalls ───────────────────────────────────────────────────────────────── */

check('a long frame gap is absorbed, not teleported through', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.tick(0);
  Clock.tick(16);
  const before = Clock.positionAt(16);

  // The tab was hidden for ten seconds. rAF stopped; the clock must not have.
  Clock.tick(10016);
  near(Clock.positionAt(10016), before, 1e-9, 'position after the stall');
});

check('normal frame gaps are not treated as stalls', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  for (let t = 0; t <= 1000; t += 16) Clock.tick(t);
  near(Clock.positionAt(1000), 120 * 1000 / 60000, 1e-9, 'position after a second of frames');
});

check('a stall while paused changes nothing', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.pause(5000);
  const held = Clock.positionAt(5000);
  Clock.tick(5000);
  Clock.tick(60000);
  near(Clock.positionAt(60000), held, 1e-9, 'position');
});

/* ── Guards ───────────────────────────────────────────────────────────────── */

check('a non-positive wpm is refused', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.setWpm(0, 1000);
  Clock.setWpm(-50, 1000);
  near(Clock.positionAt(61000), 120 * 61000 / 60000, 1e-9, 'rate is unchanged');
});

check('play is idempotent', () => {
  Clock.reset(0, 120);
  Clock.play(0);
  Clock.play(30000);                            // must not re-anchor
  near(Clock.positionAt(60000), 120, 1e-9, 'position');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  clock`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
