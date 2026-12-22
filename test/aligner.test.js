/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the aligner.  Run:  node test/aligner.test.js
 *
 * A simulated reader, not a recording: it reads the real sample script word by
 * word, the way a browser recognizer reports it (an interim hypothesis that
 * grows and gets revised, then a final at each sentence), with mis-hears and
 * hesitations mixed in at a seeded rate. Every scenario that matters on camera
 * — the ad-lib, the skipped paragraph, the retake — is a test here, with the
 * number of words it takes to recover asserted rather than eyeballed.
 *
 * A real-voice check comes later (a recording replayed through a real
 * recognizer). This suite is what keeps the logic honest between those runs.
 */

const fs = require('fs');
const path = require('path');
global.Script = require('../src/js/script.js');
const { createAligner, normWords, similarity, A_OFFSCRIPT } = require('../src/js/aligner.js');

let pass = 0, fail = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; } catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}
function eq(a, b, what) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${what || 'value'}: expected ${y}, got ${x}`);
}
function ok(c, what) { if (!c) throw new Error(what || 'expected truthy'); }

const model = Script.parseScript(fs.readFileSync(path.join(__dirname, '..', 'sample-script.md'), 'utf8'));

/* ── a simulated recognizer ─────────────────────────────────────────────── */

// mulberry32. An LCG was tried first: its draws are correlated enough to
// produce five mis-hears in six words at a nominal 10% rate.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const JUNK = ['banana', 'quarterly', 'seven', 'window', 'nobody', 'tractor', 'gentle', 'river'];
const HOMOPHONE = { two: 'too', to: 'two', there: 'their', see: 'sea', right: 'write', for: 'four',
  your: 'you\'re', by: 'buy', know: 'no', hear: 'here', one: 'won', whole: 'hole' };

/**
 * Drive an aligner with a list of spoken words. Each item is a word or
 * { word, truth } — truth is the spoken-word index the reader has reached
 * after saying it (null while ad-libbing: the truth is "where they left").
 * Returns one record per word: what the aligner said right after it.
 */
function drive(al, items, opts) {
  const r = rng((opts && opts.seed) || 1);
  const misRate = opts && opts.mis != null ? opts.mis : 0;
  const fillRate = opts && opts.fill != null ? opts.fill : 0;
  const out = [];
  let utter = [];
  for (const it of items) {
    let w = it.word;
    if (it.script && r() < misRate) w = HOMOPHONE[w] || JUNK[(r() * JUNK.length) | 0];
    if (r() < fillRate) utter.push('um');
    utter.push(w);
    // interim, sometimes with the last word half-heard first
    if (r() < 0.3) al.hear(utter.slice(0, -1).concat(w.slice(0, 2)).join(' '), false);
    let res = al.hear(utter.join(' '), false);
    if (it.final || utter.length >= 12) { res = al.hear(utter.join(' '), true); utter = []; }
    out.push(Object.assign({ truth: it.truth, adlib: !it.script }, res));
  }
  return out;
}

/** Read script words [from, to) as a reader would. */
function read(from, to) {
  const items = [];
  for (let w = from; w < to; w++) {
    const word = al0.words[w];
    items.push({ word, script: true, truth: w + 1, final: (w - from) % 9 === 8 });
  }
  return items;
}
function adlib(text, heldAt) {
  return text.split(' ').map(word => ({ word, script: false, truth: heldAt }));
}

const al0 = createAligner(model);
const N = al0.length;

/* ── normalisation ──────────────────────────────────────────────────────── */

check('normWords: apostrophes, curly quotes and case all agree', () => {
  eq(normWords("Don't"), ['dont']); eq(normWords('Don’t'), ['dont']); eq(normWords('DONT'), ['dont']);
});
check('normWords: hyphens and dashes split, so a recognizer\'s two words match', () => {
  eq(normWords('well-known'), ['well', 'known']); eq(normWords('this—that'), ['this', 'that']);
});
check('normWords: punctuation is stripped, numbers keep their digits', () => {
  eq(normWords('“Hello,”'), ['hello']); eq(normWords('1,000.'), ['1000']); eq(normWords('2.5'), ['2.5']);
});
check('normWords: & and % become words', () => {
  eq(normWords('R&D'), ['r', 'and', 'd']); eq(normWords('50%'), ['50', 'percent']);
});
check('similarity: homophones and spellings are close, different words are not', () => {
  ok(similarity('colour', 'color') >= 0.55, 'colour/color');
  ok(similarity('there', 'their') >= 0.55, 'there/their');
  ok(similarity('see', 'sea') >= 0.55, 'see/sea');
  ok(similarity('reading', 'banana') < 0.55, 'reading/banana');
  ok(similarity('25', '26') === 0, 'digits are exact');
});
check('spoken words exclude stage directions, cues and headings', () => {
  ok(N > 200, `sample has ${N} spoken words`);
  const { spokenIndex } = require('../src/js/aligner.js');
  const S = spokenIndex(model);
  for (const i of S.tokenOf) {
    const tok = model.tokens[i];
    ok(tok.spoken && !tok.cue, `token ${i} "${tok.t}" is a cue or unspoken`);
  }
  ok(!al0.words.includes('sample'), 'the italic direction at the top is not spoken');
});

/* ── clean reading ──────────────────────────────────────────────────────── */

function errors(rows) { return rows.filter(r => r.truth != null).map(r => Math.abs(r.word - r.truth)); }

check('clean read of the whole script: within one word of the reader throughout', () => {
  const al = createAligner(model);
  const e = errors(drive(al, read(0, N)));
  const worst = Math.max(...e.slice(3));
  ok(worst <= 1, `worst error ${worst} words`);
});

/* What matters on camera is direction. Lagging a few words behind for a moment
   is invisible: the reading zone shows several lines, and the transport only
   trims its rate from this. Running AHEAD of the reader is the failure that
   makes a prompter unusable, so that bound is the tight one. */
for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
  check(`noisy read (10% mis-heard, 5% "um"), seed ${seed}: ≥95% within a word, ≤2 ahead, any lag gone within 4 words`, () => {
    const al = createAligner(model);
    const d = drive(al, read(0, N), { mis: 0.1, fill: 0.05, seed }).slice(3).map(r => r.word - r.truth);
    const within = d.filter(x => Math.abs(x) <= 1).length / d.length;
    ok(within >= 0.95, `${(within * 100).toFixed(1)}% within one word`);
    ok(Math.max(...d) <= 2, `ran ${Math.max(...d)} words ahead`);
    let run = 0, longest = 0;
    for (const x of d) { run = x < -2 ? run + 1 : 0; longest = Math.max(longest, run); }
    ok(longest <= 4, `lagged more than 2 words for ${longest} words running`);
  });
}

check('30% mis-heard still never runs AHEAD of the reader by more than 2', () => {
  const al = createAligner(model);
  const rows = drive(al, read(0, N), { mis: 0.3, seed: 9 });
  const ahead = Math.max(...rows.slice(3).map(r => r.word - r.truth));
  ok(ahead <= 2, `ran ${ahead} words ahead`);
});

check('a burst of noise mid-read (a cough, someone talking over): holds, never runs ahead, catches up within 2 clean words', () => {
  const al = createAligner(model);
  const noise = read(40, 46).map(it => Object.assign({}, it, { word: 'nobody', script: false }));
  const rows = drive(al, read(0, 40).concat(noise, read(46, 70)));
  const burst = rows.slice(40, 46), after = rows.slice(46);
  for (const r of burst) ok(r.word <= r.truth, `ran ahead to ${r.word} during noise`);
  const back = after.findIndex(r => Math.abs(r.word - r.truth) <= 1);
  ok(back >= 0 && back < 2, `caught up after ${back + 1} clean words`);
});

/* ── ad-libs ────────────────────────────────────────────────────────────── */

const ADLIB = 'okay so honestly between us I almost forgot what came next there';
const SNEAKY = 'and you know the thing is that it is the one you want';   // common words only

function adlibScenario(text, start, seed) {
  const al = createAligner(model);
  const rows = drive(al, read(0, start).concat(adlib(text, start), read(start, start + 30)), { seed });
  const lib = rows.filter(r => r.adlib);
  const after = rows.slice(rows.indexOf(lib[lib.length - 1]) + 1);
  return { lib, after, start };
}

check('ad-lib: the position HOLDS where they left the script', () => {
  const { lib, start } = adlibScenario(ADLIB, 60);
  for (const r of lib) ok(Math.abs(r.word - start) <= 1, `moved to ${r.word} (left at ${start}) during the ad-lib`);
});
check(`ad-lib: reported "offscript" within ${A_OFFSCRIPT} words`, () => {
  const { lib } = adlibScenario(ADLIB, 60);
  const firstOff = lib.findIndex(r => r.state === 'offscript' || r.state === 'lost');
  ok(firstOff >= 0 && firstOff < A_OFFSCRIPT, `first offscript at ad-lib word ${firstOff + 1}`);
});
check('ad-lib: back on the script within 3 words of returning', () => {
  const { after, start } = adlibScenario(ADLIB, 60);
  const back = after.findIndex(r => r.state === 'tracking' && Math.abs(r.word - r.truth) <= 1);
  ok(back >= 0 && back < 3, `recovered after ${back + 1} words`);
});
check('ad-lib made only of common words ("and you know the thing is…") does not drag it anywhere', () => {
  for (const start of [40, 120, 200]) {
    const { lib } = adlibScenario(SNEAKY, start);
    const worst = Math.max(...lib.map(r => Math.abs(r.word - start)));
    ok(worst <= 2, `at ${start}: moved ${worst} words during a common-word ad-lib`);
  }
});
check('ad-lib: confidence is zero while it is held, so Transport ignores it', () => {
  const { lib } = adlibScenario(ADLIB, 60);
  for (const r of lib.slice(A_OFFSCRIPT)) ok(r.confidence === 0, `confidence ${r.confidence} during ad-lib`);
});

/* ── jumping around ─────────────────────────────────────────────────────── */

check('skip ahead a paragraph (~50 words): found within 4 words', () => {
  const al = createAligner(model);
  const rows = drive(al, read(0, 40).concat(read(90, 120)));
  const after = rows.slice(40);
  const found = after.findIndex(r => Math.abs(r.word - r.truth) <= 1);
  ok(found >= 0 && found < 4, `found after ${found + 1} words`);
});
check('retake: back up one sentence (~15 words): found within 4 words', () => {
  const al = createAligner(model);
  const rows = drive(al, read(0, 70).concat(read(55, 90)));
  const after = rows.slice(70);
  const found = after.findIndex(r => Math.abs(r.word - r.truth) <= 1);
  ok(found >= 0 && found < 4, `found after ${found + 1} words`);
});
check('long ad-lib, then resume somewhere far away: the search widens and finds them', () => {
  const al = createAligner(model);
  const far = Math.min(N - 30, 220);
  const rows = drive(al, read(0, 30).concat(adlib(ADLIB + ' anyway where was I', 30), read(far, far + 20)));
  ok(rows.some(r => r.state === 'lost'), 'went lost during a long ad-lib');
  const after = rows.slice(rows.length - 20);
  const found = after.findIndex(r => Math.abs(r.word - r.truth) <= 1);
  ok(found >= 0 && found < 6, `found after ${found + 1} words`);
});
check('reset() re-centres: a manual nudge moves the search with it', () => {
  const al = createAligner(model);
  drive(al, read(0, 20));
  al.reset(model.tokens.length);    // user dragged to the very end
  al.reset(0);                      // and back
  const rows = drive(al, read(0, 10));
  ok(Math.abs(rows[rows.length - 1].word - 10) <= 1, 'tracks from the reset point');
});

/* ── recognizer behaviour ───────────────────────────────────────────────── */

check('a revised interim never pulls it backwards more than one word', () => {
  const al = createAligner(model);
  const items = read(0, 30);
  let prev = 0, worst = 0;
  for (const r of drive(al, items)) { worst = Math.max(worst, prev - r.word); prev = r.word; }
  ok(worst <= 1, `went back ${worst} words`);
});
check('empty and filler-only updates change nothing', () => {
  const al = createAligner(model);
  drive(al, read(0, 20));
  const before = al.last.word;
  al.hear('', false); al.hear('um uh', false); al.hear('hmm', true);
  eq(al.last.word, before, 'position');
});
check('the result carries u (weighted units) for Transport.suggest()', () => {
  const al = createAligner(model);
  const rows = drive(al, read(0, 20));
  const r = rows[rows.length - 1];
  ok(typeof r.u === 'number' && r.u > 0, `u = ${r.u}`);
  eq(r.u, Script.unitsAt(model, r.index), 'u matches the token index');
});
check('a whole script aligns fast enough for live use (< 2ms an update, typical)', () => {
  const al = createAligner(model);
  const items = read(0, N);
  const t0 = process.hrtime.bigint();
  drive(al, items);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / items.length;
  ok(ms < 2, `${ms.toFixed(3)} ms per word`);
});

/* ── a real phone take ─────────────────────────────────────────────────── */

// Android Chrome, online, a person reading the sample script with skips and
// retakes. Replayed exactly as voice.js feeds the aligner; a hand drag (scroll
// leaving 'held') re-centres it, as Transport.onSeek does in the app. The
// bounds come from the aligner before and after the fixes this take prompted.
function replayTake(file) {
  const take = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', file), 'utf8'));
  const al = createAligner(model);
  let lastMode = null, ep = null;
  const holds = [];
  for (const e of take.events) {
    const t = e.t / 1000;
    if (e.k === 'pos') { if (lastMode === 'held' && e.mode !== 'held') al.reset(Math.round(e.at)); lastMode = e.mode; continue; }
    if (!e.items.some(([, x]) => x && x.trim())) continue;
    let interim = '', r = null;
    for (const [f, x] of e.items) { if (f) r = al.hear(x, true); else interim += ' ' + x; }
    if (interim.trim()) r = al.hear(interim, false);
    if (r.state !== 'tracking' && !ep) ep = { t, from: r.index };
    if (r.state === 'tracking' && ep) { holds.push({ t: ep.t, s: t - ep.t, from: ep.from, to: r.index }); ep = null; }
  }
  return holds;
}
// The take is a recording of a person reading, so it stays in the private
// repository: .gitattributes keeps it out of every public export, and these
// checks skip cleanly where it is absent.
const TAKE = path.join(__dirname, 'fixtures', 'phone-take-1.json');
const haveTake = fs.existsSync(TAKE);
if (!haveTake) console.log('  (phone-take fixture not present — skipping the 4 real-take replay checks)');
const holds = haveTake ? replayTake('phone-take-1.json') : [];
const holdNear = t => holds.find(h => Math.abs(h.t - t) < 1.5);
const takeCheck = (name, fn) => { if (haveTake) check(name, fn); };

takeCheck('phone take: a jump back to the first line is found within 1.5 s (was 5.9 s)', () => {
  const h = holdNear(60);
  ok(h && h.s <= 1.5 && h.to < 60, JSON.stringify(h));
});

takeCheck('phone take: re-reading a sentence 31 words back is found within 1 s (was 4.5 s)', () => {
  const h = holdNear(130.8);
  ok(h && h.s <= 1 && h.to < h.from, JSON.stringify(h));
});

takeCheck('phone take: one stray word ("and" for "in") rejoins faster (was 1.7 s)', () => {
  const h = holdNear(34.1);
  ok(h && h.s <= 1.5, JSON.stringify(h));
});

takeCheck('phone take: total time held off-script stays under 26 s of 180 (was 31.8 s)', () => {
  const total = holds.reduce((a, h) => a + h.s, 0);
  ok(total <= 26, `${total.toFixed(1)} s held`);
});

/* ── report ─────────────────────────────────────────────────────────────── */

for (const f of failures) console.log('  ✗ ' + f);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
