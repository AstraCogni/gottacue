/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the position table.  Run:  node test/layout.test.js
 *
 * The DOM measure pass is injected, so all the interesting logic — the
 * index <-> pixel map — is testable here with fixture geometry and no jsdom.
 * That injection is the whole reason the file is split the way it is.
 */

const { buildTable, yAt, wAt, Layout, MAX_LAYER_PX } = require('../src/js/layout.js');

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

/* Three lines. The last has a bigger pitch, standing in for a block margin. */
function fixture() {
  return buildTable({
    lines: [
      { top: 100, pitch: 60 },
      { top: 160, pitch: 60 },
      { top: 220, pitch: 75 },
    ],
    //           line 0        line 1     line 2
    wordLine: [0, 0, 0, 1, 1, 2, 2, 2, 2],
    wordFrac: [0, 0.33, 0.66, 0, 0.5, 0, 0.25, 0.5, 0.75],
    contentHeight: 400,
  });
}

/* A ragged last line: one short word occupying a whole line pitch. This is the
   known artifact of interpolating in word space, so it gets its own coverage. */
function ragged() {
  return buildTable({
    lines: [{ top: 0, pitch: 50 }, { top: 50, pitch: 50 }],
    wordLine: [0, 0, 0, 0, 0, 0, 1],
    wordFrac: [0, 0.17, 0.34, 0.5, 0.67, 0.84, 0],
    contentHeight: 100,
  });
}

/* ── buildTable ───────────────────────────────────────────────────────────── */

check('builds line and token counts', () => {
  const T = fixture();
  eq(T.lineCount, 3, 'lines');
  eq(T.tokenCount, 9, 'tokens');
  eq(T.contentHeight, 400, 'content height');
});

check('lineFirst indexes the first token of each line, plus a sentinel', () => {
  const T = fixture();
  eq(Array.from(T.lineFirst), [0, 3, 5, 9], 'lineFirst');
});

check('flags a track past the compositor texture limit', () => {
  const short = buildTable({ lines: [{ top: 0, pitch: 10 }], wordLine: [0], wordFrac: [0], contentHeight: 5000 });
  const tall = buildTable({ lines: [{ top: 0, pitch: 10 }], wordLine: [0], wordFrac: [0], contentHeight: MAX_LAYER_PX + 1 });
  ok(!short.tall, 'short track');
  ok(tall.tall, 'tall track');
});

check('an empty table does not blow up', () => {
  const T = buildTable({ lines: [], wordLine: [], wordFrac: [], contentHeight: 0 });
  eq(yAt(T, 0), 0, 'yAt');
  eq(wAt(T, 500), 0, 'wAt');
});

/* ── yAt ──────────────────────────────────────────────────────────────────── */

check('yAt lands on the line top for the first word of a line', () => {
  const T = fixture();
  near(yAt(T, 0), 100, 1e-9, 'line 0');
  near(yAt(T, 3), 160, 1e-9, 'line 1');
  near(yAt(T, 5), 220, 1e-9, 'line 2');
});

check('yAt interpolates across a line by inline advance', () => {
  const T = fixture();
  // wordFrac is a Float32Array — deliberately, since it holds a 0..1 fraction
  // and float32 carries far more precision than pixels need. So the tolerance
  // here is float32's, not float64's.
  near(yAt(T, 1), 100 + 0.33 * 60, 1e-4, 'second word of line 0');
  near(yAt(T, 2), 100 + 0.66 * 60, 1e-4, 'third word of line 0');
});

check('yAt reaches the next line top as it crosses the wrap', () => {
  const T = fixture();
  // Token 2 is the last on line 0, so its span runs from 0.66 to 1.0 of the line.
  near(yAt(T, 2.999999), 160, 1e-4, 'end of line 0 meets the top of line 1');
});

check('yAt ends at the bottom of the last line', () => {
  const T = fixture();
  near(yAt(T, 9), 220 + 75, 1e-9, 'end');
});

check('yAt clamps outside the token range', () => {
  const T = fixture();
  near(yAt(T, -10), 100, 1e-9, 'before the start');
  near(yAt(T, 99), 295, 1e-9, 'past the end');
});

check('yAt is monotone across the whole script', () => {
  for (const T of [fixture(), ragged()]) {
    let prev = -Infinity;
    for (let i = 0; i <= T.tokenCount; i += 0.05) {
      const y = yAt(T, i);
      ok(y >= prev - 1e-9, `y went backwards at i=${i} (${y} < ${prev})`);
      prev = y;
    }
  }
});

check('yAt is continuous — no step at a line boundary', () => {
  const T = fixture();
  for (const boundary of [3, 5]) {
    const before = yAt(T, boundary - 1e-6);
    const after = yAt(T, boundary);
    near(after, before, 1e-3, `boundary at ${boundary}`);
  }
});

check('a one-word line still consumes a full line pitch', () => {
  const T = ragged();
  near(yAt(T, 6), 50, 1e-9, 'start of the short line');
  near(yAt(T, 7), 100, 1e-9, 'end of the short line');
});

/* ── wAt ──────────────────────────────────────────────────────────────────── */

check('wAt inverts yAt', () => {
  for (const T of [fixture(), ragged()]) {
    for (let i = 0; i <= T.tokenCount; i += 0.25) {
      near(wAt(T, yAt(T, i)), i, 1e-6, `round trip at i=${i}`);
    }
  }
});

check('wAt clamps outside the track', () => {
  const T = fixture();
  eq(wAt(T, -500), 0, 'above the first line');
  eq(wAt(T, 99999), 9, 'below the last line');
});

check('wAt picks the right line for a mid-line pixel', () => {
  const T = fixture();
  ok(wAt(T, 190) >= 3 && wAt(T, 190) < 5, 'halfway down line 1 is a line-1 token');
  ok(wAt(T, 250) >= 5, 'inside line 2');
});

/* ── The singleton ────────────────────────────────────────────────────────── */

check('the singleton uses the injected measure function', () => {
  Layout.setMeasure(() => ({
    lines: [{ top: 10, pitch: 20 }],
    wordLine: [0, 0], wordFrac: [0, 0.5], contentHeight: 40,
  }));
  Layout.remeasure({}, {});
  eq(Layout.table().tokenCount, 2, 'tokens');
  near(Layout.yAt(1), 20, 1e-9, 'yAt through the singleton');
  eq(Layout.contentHeight(), 40, 'content height');
});

check('lineStartOf snaps to the head of the line', () => {
  Layout.setTable(fixture());
  eq(Layout.lineStartOf(0), 0, 'first token');
  eq(Layout.lineStartOf(2), 0, 'last token of line 0');
  eq(Layout.lineStartOf(4), 3, 'inside line 1');
  eq(Layout.lineStartOf(8), 5, 'inside line 2');
  eq(Layout.lineStartOf(999), 5, 'past the end clamps');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  layout`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
