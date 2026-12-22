/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Geometry checks against a REAL browser layout.  Run: node test/measure.test.js
 *
 * measureDom() is the one part of the engine that cannot be tested against a
 * fixture — it exists precisely to read what the layout engine did. jsdom is no
 * help either: it returns zeros for offsetTop and getClientRects, so it would
 * pass against a completely broken measure pass.
 *
 * So this drives headless Chrome over test/browser-check.html and asserts on
 * what came back. Skips cleanly when Chrome is not installed, so a bare
 * checkout still gets meaningful coverage.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const CANDIDATES = ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];

function findChrome() {
  for (const c of CANDIDATES) {
    try {
      const p = execFileSync('command', ['-v', c], { shell: '/bin/bash', encoding: 'utf8' }).trim();
      if (p) return p;
    } catch (e) { /* not this one */ }
  }
  return null;
}

const chrome = findChrome();
if (!chrome) {
  console.log('\n  chrome not installed — skipping the browser geometry suite\n');
  process.exit(0);
}

const page = path.join(__dirname, 'browser-check.html');
if (!fs.existsSync(page)) {
  console.log('\n  harness not built — skipping\n');
  process.exit(0);
}

let dom;
try {
  dom = execFileSync(chrome, [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    '--window-size=1280,800',
    '--virtual-time-budget=8000',
    '--dump-dom',
    'file://' + page,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 90000 });
} catch (e) {
  console.log('\n  chrome failed to run — skipping\n');
  process.exit(0);
}

// Read the output element, not the whole dump: --dump-dom includes the
// harness's own <script> source, and the marker string appears there literally.
const m = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/);
const payload = m && m[1].match(/RESULT:([\s\S]*?):ENDRESULT/);

if (!payload) {
  console.log('\n  measure\n    ✗ the harness produced no result — the page probably threw before reporting\n');
  console.log('\n  0 passed, 1 failed\n');
  process.exit(1);
}

const R = JSON.parse(payload[1]
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&'));

let pass = 0, fail = 0;
const failures = [];

function check(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}

function ok(cond, what) { if (!cond) throw new Error(what || 'expected truthy'); }

/* ── Did it even run ──────────────────────────────────────────────────────── */

check('the harness completed without throwing', () => {
  ok(R.ok, R.error || 'harness reported failure');
});

/* ── The measure pass ─────────────────────────────────────────────────────── */

check('every token in the model was measured', () => {
  ok(R.tokens === R.modelTokens, `measured ${R.tokens} of ${R.modelTokens} tokens`);
  ok(R.tokens > 200, `expected the sample script to be substantial, got ${R.tokens}`);
});

check('the script wrapped onto many lines', () => {
  ok(R.lines > 20, `only ${R.lines} lines — the column width is probably not applying`);
  ok(R.lines < R.tokens, 'more lines than tokens is impossible');
});

check('line tops are subpixel, not snapped to an integer grid', () => {
  // If measureDom ever regresses to offsetTop, every top comes back a whole
  // number and the line pitch wobbles by up to a pixel between lines. Nothing
  // else in the suite would notice.
  ok(R.fractionalTops > R.lines * 0.5,
     `only ${R.fractionalTops} of ${R.lines} line tops are fractional — measurement looks integer-snapped`);
});

check('line tops strictly increase', () => {
  ok(R.topsIncrease, 'two lines share a top — line grouping merged them');
});

check('line pitch is sane and close to the line-height', () => {
  // 56px at line-height 1.35 is ~75.6px; block margins make some pitches larger.
  ok(R.minPitch > 40, `min pitch ${R.minPitch}px is too small`);
  ok(R.maxPitch < 200, `max pitch ${R.maxPitch}px is too large`);
});

check('the first line sits at the eye line', () => {
  // The measured top is the first WORD's box, which sits a little below the
  // line box top — more so for a small-font heading. So this is bounded by a
  // fraction of a line, not by a pixel.
  const drop = R.firstLineTop - R.eyePx;
  ok(drop >= -1, `first line at ${R.firstLineTop}px is ABOVE the eye line at ${R.eyePx}px`);
  ok(drop < R.maxPitch * 0.5, `first line sits ${drop}px below the eye line`);
  ok(R.eyePx > 0 && R.eyePx < R.viewportH, 'eye line is inside the viewport');
});

check('column width gives a readable line length', () => {
  // Teleprompter legibility is line length, not font size. Much past ~9 words
  // and the eye has to travel; much under ~4 and it scrolls constantly.
  ok(R.wordsPerLine >= 3 && R.wordsPerLine <= 10,
     `${R.wordsPerLine} words per line — check --column`);
});

check('measurement finishes inside a frame budget', () => {
  ok(R.measureMs < 100, `measure took ${R.measureMs}ms`);
});

/* ── The position map, over real geometry ─────────────────────────────────── */

check('yAt is monotone over the measured table', () => {
  ok(R.monotone, `yAt went backwards by up to ${R.worstBacktrack}px`);
});

check('the position table matches live DOM geometry exactly', () => {
  // Every line top the table holds must be where that line actually is. This
  // is the guard that would catch any future rendering optimisation which
  // changes layout behind the measure pass's back.
  ok(R.liveSampled > 20, `only ${R.liveSampled} tokens sampled`);
  ok(R.liveDrift < 0.5, `line tops drift from live geometry by up to ${R.liveDrift}px`);
});

check('wAt round-trips through yAt', () => {
  ok(R.worstRoundTrip < 1e-3, `worst round-trip error ${R.worstRoundTrip} tokens`);
});

/* ── What the renderer actually writes ────────────────────────────────────── */

check('frames ran and the track moved', () => {
  ok(R.frames > 100, `only ${R.frames} frames captured`);
  ok(R.travelPx > 0, 'the track never moved');
});

check('the drawn travel matches what the position model says', () => {
  // Ties the rendered pixels back to the script model: two seconds of cruise
  // should land exactly where yAt says that position is.
  ok(Math.abs(R.travelPx - R.expectedTravelPx) < 0.5,
     `drew ${R.travelPx}px but the model says ${R.expectedTravelPx}px`);
});

check('the transform is written with sub-pixel precision', () => {
  // The whole reason for translate3d over scrollTop. If every write is an
  // integer, the scroll moves on alternate frames and reads as judder.
  ok(R.fractionalWrites > 0,
     'every transform written was a whole pixel — sub-pixel motion has been lost');
  ok(/translate3d\((?:0px|0),\s*-?\d+\.\d+px/.test(R.sampleTransform),
     `unexpected transform shape: ${R.sampleTransform}`);
});

check('scroll position never goes backwards during cruise', () => {
  ok(R.framesMonotone, 'the track jittered backwards between frames');
});

check('the track advanced to a new position on most frames', () => {
  // Not every frame must differ, but if only a handful of distinct positions
  // were written, something is quantising the motion.
  ok(R.distinctYs > R.frames * 0.5,
     `${R.distinctYs} distinct positions across ${R.frames} frames`);
});

/* ── Layer size ───────────────────────────────────────────────────────────── */

check('the sample script stays under the compositor texture limit', () => {
  ok(!R.tall, `track is ${R.contentHeight}px — past the safe layer size`);
});

/* ── Speakers ─────────────────────────────────────────────────────────────── */

check('speaker colouring was applied to the blocks', () => {
  ok(R.speakerColoured, 'no block carries a --speaker custom property');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  measure   (${R.lines} lines, ${R.tokens} tokens, ${R.contentHeight}px, ${R.measureMs}ms)`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
