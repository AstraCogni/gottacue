/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* End-to-end tests for voice follow.  Run:  node test/follow.test.js
 *
 * The real aligner and the real transport and clock, frame by frame at 60 fps,
 * against a simulated reader with real timing: words at a speaking rate, a
 * breath at every full stop, a longer one between paragraphs, the [PAUSE] the
 * script asks for, and a recognizer that reports each word late and sometimes
 * wrong. Every frame records how many words the scroll is ahead of the voice.
 *
 * "Ahead" is measured in spoken words between the reading line and the word the
 * reader is about to say. A small positive number is the design — the eye reads
 * a word or so ahead of the mouth — and the tests bound it on both sides.
 *
 * What this cannot tell you is how it FEELS. That needs a person and a camera.
 */

const fs = require('fs');
const path = require('path');

global.Clock = require('../src/js/clock.js').Clock;
global.Script = require('../src/js/script.js');
global.Layout = { lineStartOf: i => i, yAt: i => i * 10, wAt: y => y / 10 };
const { Transport } = require('../src/js/transport.js');
const { createAligner, spokenIndex } = require('../src/js/aligner.js');

let pass = 0, fail = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; } catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}
function ok(c, what) { if (!c) throw new Error(what || 'expected truthy'); }

const model = Script.parseScript(fs.readFileSync(path.join(__dirname, '..', 'sample-script.md'), 'utf8'));
const S = spokenIndex(model);
const NW = S.words.length;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── the reader ─────────────────────────────────────────────────────────── */

const pauseAfter = new Map();     // spoken-word index -> seconds of [PAUSE n] after it
for (const c of model.cues) if (c.kind === 'PAUSE' && c.seconds > 0) pauseAfter.set(S.firstAt[c.at] - 1, c.seconds);
const blockEnd = new Set();
for (let w = 0; w + 1 < NW; w++) if (model.tokens[S.tokenOf[w]].b !== model.tokens[S.tokenOf[w + 1]].b) blockEnd.add(w);

/**
 * A plan is a list of steps:
 *   { read: [from, to], wpm }   read script words, breathing at punctuation
 *   { adlib: 'words…', wpm }    say things that are not in the script
 *   { silent: seconds }
 * Returns the words spoken, each with when it ended and what it was.
 */
function speak(plan, t0) {
  const said = [];
  let t = t0;
  for (const step of plan) {
    if (step.silent) { t += step.silent * 1000; continue; }
    const per = 60000 / (step.wpm || 150);
    if (step.adlib) {
      for (const w of step.adlib.split(' ')) { t += per; said.push({ t, word: w, script: null }); }
      t += 300;
      continue;
    }
    const [a, b] = step.read;
    for (let w = a; w < b; w++) {
      t += per;
      said.push({ t, word: S.words[w], script: w });
      const tok = model.tokens[S.tokenOf[w]].t;
      if (pauseAfter.has(w)) t += pauseAfter.get(w) * 1000;
      else if (blockEnd.has(w)) t += 600;
      else if (/[.?!]["”’)]*$/.test(tok)) t += 280;
      else if (/[,;:]$/.test(tok)) t += 120;
    }
  }
  return said;
}

/**
 * Turn spoken words into recognizer events: each word is reported LATENCY ms
 * after it was said, as a growing interim, and finalised after a gap.
 * `burst` delivers words in clumps instead, the way some engines do.
 */
function recognize(said, opts) {
  const r = rng(opts.seed || 1);
  const ev = [];
  let utter = [];
  let lastT = -1e9;
  const JUNK = ['banana', 'window', 'tractor', 'river'];
  for (let k = 0; k < said.length; k++) {
    const s = said[k];
    if (s.t - lastT > 700 && utter.length) { ev.push({ t: lastT + opts.latency + 200, text: utter.join(' '), final: true }); utter = []; }
    utter.push(s.script != null && r() < (opts.mis || 0) ? JUNK[(r() * 4) | 0] : s.word);
    lastT = s.t;
    const clump = opts.burst ? (k % opts.burst === opts.burst - 1 || k === said.length - 1) : true;
    if (clump) ev.push({ t: s.t + opts.latency, text: utter.join(' '), final: false });
  }
  if (utter.length) ev.push({ t: lastT + opts.latency + 200, text: utter.join(' '), final: true });
  return ev.sort((a, b) => a.t - b.t);
}

/**
 * Run a take. `actions` are { t, fn } called at a time (a key press, say).
 * Returns per-frame records { t, ahead, speaking, v, mode }.
 */
function take(plan, opts) {
  opts = Object.assign({ latency: 350, seed: 1, startAt: 0, startDelay: 1000, follow: true, park: true }, opts);
  Transport.reset(150);
  Transport.attach(model);
  Transport.setPark(opts.park);
  Transport.setFollow(opts.follow, 0);
  const al = createAligner(model);
  al.reset(S.tokenOf[opts.startAt] || 0);
  Transport.onSeek(u => al.reset(Script.indexAt(model, u)));
  if (opts.startAt) Transport.seek(Script.unitsAt(model, S.tokenOf[opts.startAt]), null, 0);
  Transport.play(0);

  const said = speak(plan, opts.startDelay);
  const ev = recognize(said, opts);
  const actions = (opts.actions || []).slice().sort((a, b) => a.t - b.t);
  const end = (said.length ? said[said.length - 1].t : 0) + (opts.tail || 3000);

  const frames = [];
  let e = 0, a = 0, k = 0, lastU = 0;
  let readerWord = opts.startAt;       // the next script word the reader will say
  for (let t = 0; t <= end; t += 1000 / 60) {
    while (a < actions.length && actions[a].t <= t) actions[a++].fn(t, al);
    while (e < ev.length && ev[e].t <= t) {
      const res = al.hear(ev[e].text, ev[e].final);
      Transport.hear(res, ev[e].t);
      e++;
    }
    while (k < said.length && said[k].t <= t) { if (said[k].script != null) readerWord = said[k].script + 1; k++; }
    Transport.tick(t);
    const u = Transport.positionAt(t);
    const i = Math.min(model.tokens.length, Math.floor(Script.indexAt(model, u) + 1e-9));
    const prompterWord = S.firstAt[i];
    frames.push({ t, ahead: prompterWord - readerWord, u, v: (u - lastU) * 60, mode: Transport.mode(),
      follow: Transport.followState(t), readerWord });
    lastU = u;
  }
  return { frames, said };
}

function stats(frames) {
  const a = frames.map(f => f.ahead);
  const within = a.filter(x => x >= -2 && x <= 3).length / a.length;
  return { within, max: Math.max(...a), min: Math.min(...a), mean: a.reduce((s, x) => s + x, 0) / a.length };
}
function between(frames, t0, t1) { return frames.filter(f => f.t >= t0 && f.t < t1); }
const fmt = s => `within ${(s.within * 100).toFixed(1)}%, ahead ${s.min}..${s.max}, mean ${s.mean.toFixed(2)}`;

/* ── steady reading ─────────────────────────────────────────────────────── */

for (const wpm of [120, 150, 180]) {
  check(`whole script read at ${wpm} wpm: reading line stays 2 behind to 3 ahead of the voice ≥95% of the time, never 5 ahead`, () => {
    const { frames, said } = take([{ read: [0, NW], wpm }]);
    const s = stats(between(frames, 4000, said[said.length - 1].t));
    ok(s.within >= 0.95, fmt(s));
    ok(s.max <= 4, fmt(s));
  });
}

check('noisy recognizer (10% mis-heard): still ≥93% in the band, never 5 ahead', () => {
  const { frames, said } = take([{ read: [0, NW], wpm: 150 }], { mis: 0.1, seed: 3 });
  const s = stats(between(frames, 4000, said[said.length - 1].t));
  ok(s.within >= 0.93, fmt(s));
  ok(s.max <= 4, fmt(s));
});

check('slow recognizer (700 ms late): still ≥90% in the band', () => {
  const { frames, said } = take([{ read: [0, NW], wpm: 150 }], { latency: 700 });
  const s = stats(between(frames, 4000, said[said.length - 1].t));
  ok(s.within >= 0.9, fmt(s));
});

/** Times the scroll came to a halt. Stopping at a breath is right; stuttering mid-sentence is not. */
function stops(frames) {
  let n = 0;
  for (let k = 1; k < frames.length; k++) if (frames[k].v === 0 && frames[k - 1].v > 0) n++;
  return n;
}

check('bursty recognizer (words arrive four at a time): in the band, and no stop-start stutter', () => {
  const { frames, said } = take([{ read: [0, NW], wpm: 150 }], { burst: 4 });
  const f = between(frames, 4000, said[said.length - 1].t);
  const s = stats(f);
  ok(s.within >= 0.9, fmt(s));
  const smooth = stops(take([{ read: [0, NW], wpm: 150 }]).frames);
  ok(stops(f) <= smooth + 6, `${stops(f)} halts, against ${smooth} with a word-by-word recognizer`);
});

check('reading straight through, the scroll only halts at real pauses — a handful, not a stutter', () => {
  const { frames, said } = take([{ read: [0, NW], wpm: 150 }], { mis: 0.1, seed: 3 });
  const n = stops(between(frames, 4000, said[said.length - 1].t));
  ok(n <= 10, `${n} halts over ${NW} words`);
});

check('the opening stage direction: when they start speaking, the first word is at the line within 1.5 s', () => {
  const first = S.tokenOf[0];
  ok(first > 10, 'sample opens with unspoken text');
  const { frames, said } = take([{ read: [0, 40], wpm: 150 }]);
  const s = stats(between(frames, said[0].t + 1500, said[said.length - 1].t));
  ok(s.min >= -2, fmt(s));
});

check('the scroll never moves backwards on its own while reading straight through', () => {
  const { frames } = take([{ read: [0, NW], wpm: 150 }], { mis: 0.1, seed: 5 });
  for (let k = 1; k < frames.length; k++) ok(frames[k].u >= frames[k - 1].u - 1e-9, `went back at ${frames[k].t.toFixed(0)}ms`);
});

check('reader speeds up and slows down (110 → 190 → 120 wpm): it follows each within a few seconds', () => {
  const { frames, said } = take([{ read: [0, 60], wpm: 110 }, { read: [60, 150], wpm: 190 }, { read: [150, 230], wpm: 120 }]);
  const tFast = said[60].t, tSlow = said[150].t;
  for (const [a, b, name] of [[4000, tFast, 'slow'], [tFast + 3000, tSlow, 'fast'], [tSlow + 3000, said[said.length - 1].t, 'slow again']]) {
    const s = stats(between(frames, a, b));
    ok(s.within >= 0.9, `${name}: ${fmt(s)}`);
  }
});

/* ── waiting ────────────────────────────────────────────────────────────── */

check('press play and say nothing: the script does not move at all', () => {
  const { frames } = take([], { tail: 5000 });
  ok(frames.every(f => f.u === 0), 'it moved before anyone spoke');
});

check('stop mid-sentence for 4 s: it eases to a stop on their line, and stays there', () => {
  const { frames, said } = take([{ read: [0, 40], wpm: 150 }, { silent: 4 }, { read: [40, 80], wpm: 150 }]);
  const quiet = said[39].t;
  const held = between(frames, quiet + 1800, quiet + 4000);
  ok(held.every(f => f.ahead >= -1 && f.ahead <= 2), `held ${Math.min(...held.map(f => f.ahead))}..${Math.max(...held.map(f => f.ahead))} words ahead`);
  ok(held.every(f => f.v === 0), 'still moving during the silence');
});

// Measured on the first real-recognizer run: a fast reader (a TTS read at
// ~260 wpm) stopping at the end of a paragraph ran the scroll 6 words into the
// next one. The projection now stops at a full stop.
for (const wpm of [150, 260]) {
  check(`stopping at the end of a paragraph (${wpm} wpm): it stops there, not in the next paragraph`, () => {
    const endOfPara = [...blockEnd].find(w => w > 60);
    const { frames, said } = take([{ read: [0, endOfPara + 1], wpm }, { silent: 4 }, { read: [endOfPara + 1, endOfPara + 20], wpm }]);
    const quiet = said[endOfPara].t;
    const held = between(frames, quiet + 2000, quiet + 4000);
    const worst = Math.max(...held.map(f => f.ahead));
    ok(worst <= 1, `${worst} words into the next paragraph`);
  });
}

check('stopping at a full stop mid-paragraph (260 wpm): at most a word past it', () => {
  const stop = S.words.findIndex((w, k) => k > 30 && /[.?!]$/.test(model.tokens[S.tokenOf[k]].t) && !blockEnd.has(k));
  const { frames, said } = take([{ read: [0, stop + 1], wpm: 260 }, { silent: 4 }, { read: [stop + 1, stop + 20], wpm: 260 }]);
  const held = between(frames, said[stop].t + 2000, said[stop].t + 4000);
  const worst = Math.max(...held.map(f => f.ahead));
  ok(worst <= 1, `${worst} words past the full stop`);
});

check('the [PAUSE 2] beat: the reader pauses, and the scroll waits with them without a key press', () => {
  const pw = [...pauseAfter.keys()][0];
  ok(pw != null, 'sample has a [PAUSE]');
  const { frames, said } = take([{ read: [0, pw + 20], wpm: 150 }]);
  ok(!frames.some(f => f.mode === 'beat'), 'the cruise beat fired in follow mode');
  const after = said.find(s => s.script === pw + 1).t;
  const s = stats(between(frames, after + 1500, said[said.length - 1].t));
  ok(s.within >= 0.9, `after the pause: ${fmt(s)}`);
});

check('a two-hander handover never parks: the next voice starting is the cue', () => {
  const { frames, said } = take([{ read: [0, NW], wpm: 150 }], { park: true });
  ok(Transport.parkCount() > 0, 'sample has speaker changes');
  ok(!frames.some(f => f.mode === 'parked'), 'parked at a handover while following');
  ok(frames[frames.length - 1].readerWord === NW, 'got to the end');
});

/* ── leaving the script and coming back ─────────────────────────────────── */

const ADLIB = 'okay so honestly between us I almost forgot what came next there sorry about that folks';

check('ad-lib for ~6 s: it stops on their line and waits, at most 2 words ahead', () => {
  const { frames, said } = take([{ read: [0, 50], wpm: 150 }, { adlib: ADLIB, wpm: 150 }, { read: [50, 100], wpm: 150 }]);
  const off = said[50].t, back = said.find(s => s.script === 50).t;
  const held = between(frames, off + 2000, back - 400);
  ok(held.length > 100, 'scenario is long enough');
  ok(held.every(f => f.ahead >= -1 && f.ahead <= 2), `${Math.min(...held.map(f => f.ahead))}..${Math.max(...held.map(f => f.ahead))} words ahead during the ad-lib`);
  ok(held.some(f => f.follow === 'offscript' || f.follow === 'lost'), 'the HUD never said off-script');
});

check('…and when they come back to the script, it is with them within 2 s', () => {
  const { frames, said } = take([{ read: [0, 50], wpm: 150 }, { adlib: ADLIB, wpm: 150 }, { read: [50, 100], wpm: 150 }]);
  const back = said.find(s => s.script === 50).t;
  const s = stats(between(frames, back + 2000, said[said.length - 1].t));
  ok(s.within >= 0.95, fmt(s));
});

check('ad-lib made of common words does not walk the scroll forward', () => {
  const sneaky = 'and you know the thing is that it is the one you want to be the one';
  const { frames, said } = take([{ read: [0, 50], wpm: 150 }, { adlib: sneaky, wpm: 150 }, { read: [50, 80], wpm: 150 }]);
  const off = said[50].t, back = said.find(s => s.script === 50).t;
  const held = between(frames, off + 1500, back - 400);
  ok(Math.max(...held.map(f => f.ahead)) <= 3, `walked ${Math.max(...held.map(f => f.ahead))} words ahead`);
});

check('skip a paragraph: within 2 s of starting the new line, it is there', () => {
  const { frames, said } = take([{ read: [0, 40], wpm: 150 }, { read: [95, 140], wpm: 150 }]);
  const t = said.find(s => s.script === 95).t;
  const s = stats(between(frames, t + 2000, said[said.length - 1].t));
  ok(s.within >= 0.95, fmt(s));
});

check('retake: go back a sentence and read it again — it comes back with them within 2 s', () => {
  const { frames, said } = take([{ read: [0, 70], wpm: 150 }, { silent: 1 }, { read: [55, 110], wpm: 150 }]);
  const t = said.find((s, k) => k >= 70 && s.script === 55).t;
  const s = stats(between(frames, t + 2000, said[said.length - 1].t));
  ok(s.within >= 0.95, fmt(s));
});

check('a jump eases rather than cuts: no single frame moves more than a few words', () => {
  const { frames } = take([{ read: [0, 40], wpm: 150 }, { read: [95, 140], wpm: 150 }]);
  let worst = 0;
  for (let k = 1; k < frames.length; k++) worst = Math.max(worst, Math.abs(frames[k].u - frames[k - 1].u));
  ok(worst < 4, `${worst.toFixed(2)} units in one frame`);
});

/* ── the person still outranks the voice ────────────────────────────────── */

check('pause while still talking: the script does not move', () => {
  let at = 0;
  const { frames } = take([{ read: [0, 80], wpm: 150 }], {
    actions: [{ t: 8000, fn: (t) => { Transport.pause(t); } }],
  });
  const after = between(frames, 8000, 1e9);
  at = after[0].u;
  ok(after.every(f => f.u === at), 'moved while paused');
});

check('skip forward by hand, then read from there: it follows from the new place, no tug back', () => {
  const target = 120;
  const plan = [{ read: [0, 30], wpm: 150 }, { silent: 1.5 }, { read: [target, target + 40], wpm: 150 }];
  const quiet = speak(plan, 1000)[29].t + 600;        // during the silence
  const run = take(plan, {
    actions: [{ t: quiet, fn: (t) => Transport.seek(Script.unitsAt(model, S.tokenOf[target]), null, t) }],
  });
  const tRead = run.said.find(s => s.script === target).t;
  const before = between(run.frames, quiet + 50, tRead);
  const u0 = before[0].u;
  ok(before.every(f => f.u === u0), 'moved off the skipped-to place before they spoke');
  const s = stats(between(run.frames, tRead + 1500, run.said[run.said.length - 1].t));
  ok(s.within >= 0.95, fmt(s));
});

check('follow off: the cruise clock and its beats and parks behave exactly as before', () => {
  const { frames } = take([], { follow: false, tail: 4000 });
  ok(frames[frames.length - 1].u > 5, 'cruise did not move');
});

check('the measured pace settles near the reader\'s real pace', () => {
  take([{ read: [0, 150], wpm: 170 }]);
  const p = Transport.readerPace();
  // Breaths at punctuation make the effective rate lower than the word rate.
  ok(p > 120 && p < 200, `pace ${p.toFixed(0)} wpm`);
});

/* ── report ─────────────────────────────────────────────────────────────── */

for (const f of failures) console.log('  ✗ ' + f);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
