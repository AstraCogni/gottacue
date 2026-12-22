/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the transport.  Run:  node test/transport.test.js
 *
 * The highest-value suite in the project. Arbitration and hysteresis is where
 * the subtle bugs live, and it is almost invisible to manual testing — a voice
 * follower that occasionally fights the cruise clock looks like "the scroll
 * felt weird once" and is never reproduced.
 *
 * Collaborators are stubbed onto the global before require, so none of this
 * needs a DOM.
 */

global.Clock = require('../src/js/clock.js').Clock;
global.Script = require('../src/js/script.js');
global.Layout = require('../src/js/layout.js').Layout;

const { buildTable } = require('../src/js/layout.js');
const {
  Transport,
  V_MIN_CONF, V_SNAP_CONF, V_DEADBAND, V_TRIM_SPAN,
  V_SNAP_STREAK, V_TRIM_MIN, V_TRIM_MAX,
} = require('../src/js/transport.js');

let pass = 0, fail = 0;
const failures = [];

function check(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}

function eq(actual, expected, what) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what || 'value'}: expected ${b}, got ${a}`);
}

function ok(cond, what) { if (!cond) throw new Error(what || 'expected truthy'); }

function near(a, b, tol, what) {
  if (!(Math.abs(a - b) <= tol)) throw new Error(`${what || 'value'}: expected ${b} ±${tol}, got ${a}`);
}

/* 20 plain spoken words in 4 blocks of 5. Every weight is 1, so units and token
   index are the same number and the assertions stay readable. */
const SRC = [0, 1, 2, 3].map(b =>
  [0, 1, 2, 3, 4].map(i => `w${b * 5 + i}`).join(' ')).join('\n\n');

/* Four lines of five tokens, matching the blocks. */
function layoutFixture() {
  const wordLine = [], wordFrac = [];
  for (let L = 0; L < 4; L++) {
    for (let k = 0; k < 5; k++) { wordLine.push(L); wordFrac.push(k / 5); }
  }
  return buildTable({
    lines: [0, 1, 2, 3].map(L => ({ top: L * 50, pitch: 50 })),
    wordLine, wordFrac, contentHeight: 200,
  });
}

/** Fresh transport, attached, at t=0, playing unless told otherwise. */
function setup(opts) {
  opts = opts || {};
  Transport.reset(120);                     // 120 wpm -> 2 units per second
  Layout.setTable(layoutFixture());
  const model = Script.parseScript(SRC);
  Transport.attach(model);
  Transport.setCruiseWpm(120, 0);
  if (opts.play !== false) Transport.play(0);
  return model;
}

/* ── Attach and cruise ────────────────────────────────────────────────────── */

check('attaches paused at the top', () => {
  setup({ play: false });
  eq(Transport.mode(), 'paused', 'mode');
  near(Transport.positionAt(0), 0, 1e-9, 'position');
});

check('the fixture really is 20 unit-weight tokens', () => {
  const m = setup({ play: false });
  eq(m.tokens.length, 20, 'tokens');
  near(m.totalWeight, 20, 1e-9, 'total weight');
  eq(m.blocks.length, 4, 'blocks');
});

check('cruise advances at the dial rate', () => {
  setup();
  near(Transport.positionAt(5000), 10, 1e-9, '10s at 120 wpm');
});

check('pause and toggle', () => {
  setup();
  Transport.pause(1000);
  eq(Transport.mode(), 'paused', 'mode');
  near(Transport.positionAt(9000), Transport.positionAt(1000), 1e-9, 'frozen');
  Transport.toggle(9000);
  eq(Transport.mode(), 'playing', 'resumed');
});

check('changing the dial mid-scroll does not jump', () => {
  setup();
  const before = Transport.positionAt(3000);
  Transport.setCruiseWpm(200, 3000);
  near(Transport.positionAt(3000), before, 1e-9, 'position across the change');
  eq(Transport.cruiseWpm(), 200, 'dial');
});

check('position clamps to the script and tick ends the run', () => {
  setup();
  Transport.tick(999999);
  eq(Transport.mode(), 'ended', 'mode');
  near(Transport.positionAt(999999), 20, 1e-9, 'clamped to the end');
});

check('play after the end restarts from the top', () => {
  setup();
  Transport.tick(999999);
  Transport.play(1000000);
  near(Transport.positionAt(1000000), 0, 1e-9, 'back to the top');
  eq(Transport.mode(), 'playing', 'mode');
});

check('remaining time falls as the script advances', () => {
  setup();
  const a = Transport.remainingSeconds();
  Transport.seek(10, { ease: 0 }, 0);
  ok(Transport.remainingSeconds() < a, 'remaining should shrink');
});

/* ── Seeking ──────────────────────────────────────────────────────────────── */

check('seek clamps to the script', () => {
  setup();
  Transport.seek(-50, { ease: 0 }, 1000);
  near(Transport.positionAt(1000), 0, 1e-9, 'below zero');
  Transport.seek(5000, { ease: 0 }, 1000);
  near(Transport.positionAt(1000), 20, 1e-9, 'past the end');
});

check('seekTokens snaps back to the start of a line', () => {
  setup();
  Transport.seek(12, { ease: 0 }, 1000);       // token 12, line 2
  Transport.seekTokens(-5, { ease: 0 }, 1000); // -> token 7, line 1, snaps to 5
  near(Transport.positionAt(1000), 5, 1e-9, 'snapped to the line head');
});

check('seekTokens can be told not to snap', () => {
  setup();
  Transport.seek(12, { ease: 0 }, 1000);
  Transport.seekTokens(-5, { ease: 0, snap: false }, 1000);
  near(Transport.positionAt(1000), 7, 1e-9, 'exact token');
});

/* seekBlock eases rather than cutting, and an eased seek is continuous by
   design — at the instant it starts, the position is still the OLD one. So
   these run paused, where the ease resolves to its target immediately. That
   the eased path cannot be asserted at t is the point of the clock's
   continuity guarantee, not a gap in it. */

check('seekBlock forward goes to the next block head', () => {
  setup({ play: false });
  Transport.seek(2, { ease: 0 }, 1000);        // block 0
  Transport.seekBlock(1, 1000);
  near(Transport.positionAt(1000), 5, 1e-9, 'block 1 head');
});

check('seekBlock back restarts the current block when well into it', () => {
  setup({ play: false });
  Transport.seek(8, { ease: 0 }, 1000);        // 3 tokens into block 1
  Transport.seekBlock(-1, 1000);
  near(Transport.positionAt(1000), 5, 1e-9, 'restarts block 1');
});

check('seekBlock back goes to the previous block when only just into one', () => {
  setup({ play: false });
  Transport.seek(5.5, { ease: 0 }, 1000);      // barely into block 1
  Transport.seekBlock(-1, 1000);
  near(Transport.positionAt(1000), 0, 1e-9, 'block 0 head');
});

check('seekBlock does not run off either end', () => {
  setup({ play: false });
  Transport.seek(0, { ease: 0 }, 1000);
  Transport.seekBlock(-1, 1000);
  near(Transport.positionAt(1000), 0, 1e-9, 'stays at the top');
  Transport.seek(19, { ease: 0 }, 1000);
  Transport.seekBlock(1, 1000);
  near(Transport.positionAt(1000), 15, 1e-9, 'stays in the last block');
});

check('an eased seek arrives at its target while playing', () => {
  setup();
  Transport.seek(2, { ease: 0 }, 1000);
  Transport.seekBlock(1, 1000);
  near(Transport.positionAt(1000), 2, 1e-9, 'still at the old spot as the ease begins');
  // 260ms of ease, plus the cruise the b-line accrued over that span.
  near(Transport.positionAt(1260), 5 + 120 * 260 / 60000, 1e-6, 'arrived after the ease');
});

/* ── Grab / drag / release ────────────────────────────────────────────────── */

check('grab suspends cruise and release resumes it with no jump', () => {
  setup();
  Transport.grab('touch', 2000);
  eq(Transport.mode(), 'held', 'mode while held');
  const held = Transport.positionAt(2000);
  near(Transport.positionAt(9000), held, 1e-9, 'does not drift while held');

  Transport.release('touch', 9000);
  eq(Transport.mode(), 'playing', 'resumes');
  near(Transport.positionAt(9000), held, 1e-9, 'no jump on release');
});

check('a drag that was paused stays paused on release', () => {
  setup({ play: false });
  Transport.grab('touch', 1000);
  Transport.release('touch', 2000);
  eq(Transport.mode(), 'paused', 'mode');
});

check('dragging down moves backwards through the script', () => {
  setup();
  Transport.seek(10, { ease: 0 }, 1000);
  Transport.grab('touch', 1000);
  Transport.dragBy(50, 1000);                  // one line-pitch of downward drag
  ok(Transport.positionAt(1000) < 10, 'position moved back');
  near(Transport.positionAt(1000), 5, 1e-4, 'exactly one line back');
});

check('a second source cannot steal an active grab', () => {
  setup();
  Transport.grab('touch', 1000);
  Transport.grab('wheel', 1000);
  Transport.release('wheel', 2000);
  eq(Transport.mode(), 'held', 'the wrong source cannot release it');
  Transport.release('touch', 2000);
  eq(Transport.mode(), 'playing', 'the owner can');
});

/* ── Voice: tier 2 is advisory only ───────────────────────────────────────── */

check('a low-confidence suggestion changes nothing', () => {
  setup();
  const before = Transport.positionAt(2000);
  eq(Transport.suggest({ u: 40, confidence: V_MIN_CONF - 0.01, at: 2000 }), 'ignored', 'verdict');
  near(Transport.positionAt(2000), before, 1e-9, 'position');
  eq(Transport.rateTrim(), 1, 'rate untouched');
});

check('a small error sits inside the deadband', () => {
  setup();
  const u = Transport.positionAt(2000);
  eq(Transport.suggest({ u: u + V_DEADBAND - 0.5, confidence: 0.9, at: 2000 }), 'deadband', 'verdict');
  eq(Transport.rateTrim(), 1, 'rate untouched');
});

check('a moderate error trims the rate and never the position', () => {
  setup();
  const before = Transport.positionAt(2000);
  eq(Transport.suggest({ u: before + 10, confidence: 0.9, at: 2000 }), 'trim', 'verdict');
  near(Transport.positionAt(2000), before, 1e-9, 'position did not move');
  ok(Transport.rateTrim() > 1, 'sped up to catch a reader who is ahead');
});

check('trimming is asymmetric — brake harder than we accelerate', () => {
  setup();
  const u = Transport.positionAt(2000);

  Transport.suggest({ u: u + 10, confidence: 0.9, at: 2000 });
  const up = Transport.rateTrim();

  setup();
  const u2 = Transport.positionAt(2000);
  Transport.suggest({ u: u2 - 10, confidence: 0.9, at: 2000 });
  const down = Transport.rateTrim();

  ok(up > 1 && down < 1, `expected a speed-up and a slow-down, got ${up} and ${down}`);
  ok((1 - down) > (up - 1), `braking (${1 - down}) should exceed acceleration (${up - 1})`);
});

check('rate trim is clamped both ways', () => {
  setup();
  const u = Transport.positionAt(2000);
  Transport.suggest({ u: u + V_TRIM_SPAN - 1, confidence: 0.9, at: 2000 });
  ok(Transport.rateTrim() <= V_TRIM_MAX, 'upper clamp');

  setup();
  Transport.suggest({ u: 0, confidence: 0.9, at: 8000 });
  ok(Transport.rateTrim() >= V_TRIM_MIN, 'lower clamp');
});

check('a LARGE backward error still brakes instead of being ignored', () => {
  // The runaway case: the prompter is far ahead of the reader. Falling through
  // to the snap branch would refuse to move backwards and leave the rate at 1,
  // i.e. accelerating away from them with voice doing nothing.
  setup();
  Transport.seek(19, { ease: 0 }, 2000);
  const before = Transport.positionAt(2000);
  const verdict = Transport.suggest({ u: before - (V_TRIM_SPAN + 20), confidence: 0.9, at: 2000 });
  eq(verdict, 'trim', 'verdict');
  ok(Transport.rateTrim() < 1, 'rate was cut');
  near(Transport.positionAt(2000), before, 1e-9, 'but the position did not move backwards');
});

check('voice never writes the cruise dial', () => {
  setup();
  const dial = Transport.cruiseWpm();
  for (let k = 0; k < 10; k++) {
    Transport.suggest({ u: Transport.positionAt(2000) + 10, confidence: 0.95, at: 2000 });
  }
  eq(Transport.cruiseWpm(), dial, 'the dial is the user\'s, not voice\'s');
  ok(Transport.effectiveWpm() !== dial, 'but the effective rate did change');
});

check('one outlier never moves the script', () => {
  setup();
  const before = Transport.positionAt(2000);
  eq(Transport.suggest({ u: before + 40, confidence: 0.99, at: 2000 }), 'pending', 'verdict');
  near(Transport.positionAt(2000), before, 1e-9, 'position');
});

check('a sustained, confident, large error eases — once', () => {
  setup();
  const before = Transport.positionAt(2000);
  const target = before + 40;
  let verdict;
  for (let k = 0; k < V_SNAP_STREAK; k++) {
    verdict = Transport.suggest({ u: target, confidence: 0.9, at: 2000 });
  }
  eq(verdict, 'snap', 'verdict on the last one');
  ok(Transport.positionAt(2100) > before, 'the position started moving toward the target');
  eq(Transport.rateTrim(), 1, 'trim was reset by the snap');
});

check('a large error below the snap confidence never moves anything', () => {
  setup();
  const before = Transport.positionAt(2000);
  for (let k = 0; k < 10; k++) {
    eq(Transport.suggest({ u: before + 40, confidence: V_SNAP_CONF - 0.01, at: 2000 }), 'ignored', 'verdict');
  }
  near(Transport.positionAt(2000), before, 1e-9, 'position');
});

check('the streak resets when the suggestions stop agreeing', () => {
  setup();
  const before = Transport.positionAt(2000);
  Transport.suggest({ u: before + 40, confidence: 0.9, at: 2000 });   // pending
  Transport.suggest({ u: before + 1, confidence: 0.9, at: 2000 });    // deadband, resets
  eq(Transport.suggest({ u: before + 40, confidence: 0.9, at: 2000 }), 'pending', 'back to pending');
});

check('a user grab makes voice inert', () => {
  setup();
  Transport.grab('touch', 2000);
  for (let k = 0; k < 10; k++) {
    eq(Transport.suggest({ u: 40, confidence: 0.99, at: 2000 }), 'ignored', 'verdict');
  }
  eq(Transport.rateTrim(), 1, 'rate untouched');
});

check('voice is inert while paused', () => {
  setup({ play: false });
  eq(Transport.suggest({ u: 40, confidence: 0.99, at: 2000 }), 'ignored', 'verdict');
});

check('play resets any trim voice had applied', () => {
  setup();
  Transport.suggest({ u: Transport.positionAt(2000) + 10, confidence: 0.9, at: 2000 });
  ok(Transport.rateTrim() !== 1, 'trimmed');
  Transport.pause(3000);
  Transport.play(4000);
  eq(Transport.rateTrim(), 1, 'reset on play');
});

check('an explicit seek cancels the trim', () => {
  setup();
  Transport.suggest({ u: Transport.positionAt(2000) + 10, confidence: 0.9, at: 2000 });
  Transport.seek(3, { ease: 0 }, 2000);
  eq(Transport.rateTrim(), 1, 'reset on seek');
});

check('suggest is safe with no model and with junk', () => {
  Transport.reset(120);
  eq(Transport.suggest({ u: 5, confidence: 1, at: 0 }), 'ignored', 'no model attached');
  setup();
  eq(Transport.suggest(null), 'ignored', 'null');
  eq(Transport.suggest({}), 'ignored', 'empty');
});

/* ── Scheduled stops: [PAUSE n] and speaker parking ───────────────────────── */

/** Run real frames to `until`, returning the mode at each step. */
function frames(until, from) {
  const seen = [];
  for (let t = (from || 0); t <= until; t += 16.667) {
    Transport.tick(t);
    seen.push({ t, mode: Transport.mode(), u: Transport.positionAt(t) });
  }
  return seen;
}

/** 120 wpm, unit weights, so one token is half a second. */
function play(src, opts) {
  Transport.reset(120);
  Layout.setTable(layoutFixture());
  const model = Script.parseScript(src);
  Transport.attach(model);
  if (opts && opts.park === false) Transport.setPark(false);
  Transport.setCruiseWpm(120, 0);
  Transport.play(0);
  return model;
}

check('[PAUSE n] actually stops the scroll for n seconds', () => {
  // It used to only affect the duration estimate, so a cue named PAUSE scrolled
  // straight past — the estimate and the scroll disagreed by every pause.
  const m = play('one two three\n\n[PAUSE 5]\n\nfour five six');
  const seen = frames(12000);

  const beat = seen.filter(f => f.mode === 'beat');
  ok(beat.length > 0, 'it should hold at the cue');

  const held = (beat[beat.length - 1].t - beat[0].t) / 1000;
  near(held, 5, 0.1, 'seconds held');

  const uu = new Set(beat.map(f => f.u.toFixed(6)));
  eq(uu.size, 1, 'the position must not creep while holding');
});

check('the scroll stops ON the cue, not wherever the frame landed', () => {
  const m = play('one two three\n\n[PAUSE 2]\n\nfour');
  const beat = frames(6000).find(f => f.mode === 'beat');
  ok(beat, 'held');
  const cue = m.cues.find(c => c.kind === 'PAUSE');
  near(beat.u, Script.unitsAt(m, cue.at), 1e-9, 'held exactly at the cue');
});

check('the duration estimate now matches how long the scroll actually takes', () => {
  // This is the invariant that was broken: the estimate counted the pause and
  // the scroll did not.
  const m = play('one two three\n\n[PAUSE 5]\n\nfour five six');
  const ended = frames(20000).find(f => f.mode === 'ended');
  ok(ended, 'it finished');
  near(ended.t / 1000, Script.durationSeconds(m, 120), 0.1, 'estimate vs reality');
});

check('a zero-second pause does not stop anything', () => {
  play('one two\n\n[PAUSE 0]\n\nthree four');
  eq(Transport.beatCount(), 0, 'no beats scheduled');
  ok(!frames(6000).some(f => f.mode === 'beat'), 'never held');
});

check('parking waits at each speaker change, and not before the first line', () => {
  const m = play('ALEX: one two three\n\nSAM: four five six\n\nALEX: seven eight');
  eq(Transport.parkCount(), 2, 'two handovers, not three');

  const first = frames(3000).find(f => f.mode === 'parked');
  ok(first, 'parked at the handover');
  near(first.u, Script.unitsAt(m, m.blocks[1].first), 1e-9, 'parked exactly on SAM\'s first word');
});

check('parking waits indefinitely — it never releases itself', () => {
  play('ALEX: one two\n\nSAM: three four');
  const seen = frames(60000);
  ok(seen[seen.length - 1].mode === 'parked', 'still waiting a minute later');
});

check('any go-signal releases a park', () => {
  for (const go of ['toggle', 'play']) {
    play('ALEX: one two\n\nSAM: three four');
    frames(3000);
    eq(Transport.mode(), 'parked', `${go}: precondition`);
    Transport[go](3000);
    eq(Transport.mode(), 'playing', `${go} should mean "I am ready"`);
  }
});

check('parking can be turned off', () => {
  play('ALEX: one two three\n\nSAM: four five six', { park: false });
  ok(!frames(8000).some(f => f.mode === 'parked'), 'never parked');
});

check('a one-voice script never parks', () => {
  play('just some narration here with several words');
  eq(Transport.parkCount(), 0, 'no handovers to park at');
});

check('consecutive lines from the same speaker do not park', () => {
  play('ALEX: one two\n\nALEX: three four\n\nSAM: five six');
  eq(Transport.parkCount(), 1, 'only the actual handover');
});

check('seeking past a stop does not fire it retroactively', () => {
  const m = play('one two three\n\n[PAUSE 5]\n\nfour five six');
  Transport.seek(Script.unitsAt(m, 5), { ease: 0 }, 100);   // jump beyond the cue
  ok(!frames(4000, 100).some(f => f.mode === 'beat'), 'the passed cue must not fire');
});

check('seeking back before a stop re-arms it', () => {
  const m = play('one two three\n\n[PAUSE 3]\n\nfour five six');
  frames(3000);
  eq(Transport.mode(), 'beat', 'precondition');
  Transport.seek(0, { ease: 0 }, 3000);
  eq(Transport.mode(), 'paused', 'a seek cancels the wait');
  Transport.play(3000);
  ok(frames(6000, 3000).some(f => f.mode === 'beat'), 'the cue fires again');
});

check('isWaiting distinguishes a scheduled stop from a person pausing', () => {
  play('ALEX: one two\n\nSAM: three four');
  frames(3000);
  ok(Transport.isWaiting(), 'parked counts as waiting');
  Transport.pause(3000);
  ok(!Transport.isWaiting(), 'a deliberate pause does not');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  transport`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
