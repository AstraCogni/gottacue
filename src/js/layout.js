/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — position table

   Turns measured geometry into a continuous, monotone map between token index
   and vertical pixels: yAt(i) and its inverse wAt(y).

   Two decisions worth knowing about.

   1. A LINE table, not a per-word wordY[]. Every word on a line shares a Y, so
      a per-word table is a step function and scrolling it lurches a whole line
      at a time. Instead each line gets an anchor, and yAt interpolates across
      the words of the line — one line-height of travel per line of text, which
      is what the eye actually does.

   2. Interpolation is by INLINE ADVANCE, not word count. A twelve-character
      word should consume more of the line's travel than a two-character one.
      The x-offsets come from the same batched read pass, so this is free.

   The file is split on purpose: buildTable/yAt/wAt are pure and carry all the
   interesting logic, and measure() is a thin DOM adapter that can be swapped
   for a fixture in tests. That injection is what keeps the math testable in
   plain node with no jsdom.
   ───────────────────────────────────────────────────────────────────────────── */

// Compositor texture limit on a lot of integrated GPUs. Past this, layer
// promotion can silently fail and drop the whole thing to repaint-per-frame —
// the catastrophic case, and invisible until it is on the target laptop.
const MAX_LAYER_PX = 16000;

/* ── Pure: build ──────────────────────────────────────────────────────────── */

/**
 * @param {object} raw
 *   lines        [{top, pitch}]  track-relative, subpixel
 *   wordLine     [i] -> line index
 *   wordFrac     [i] -> 0..1, start of word i along its line's inline advance
 *   contentHeight
 * @returns table
 */
function buildTable(raw) {
  const n = raw.wordLine.length;
  const L = raw.lines.length;

  const lineTop = new Float64Array(L);
  const linePitch = new Float64Array(L);
  const lineFirst = new Int32Array(L + 1);
  const wordLine = new Int32Array(n);
  const wordFrac = new Float32Array(n);

  for (let k = 0; k < L; k++) {
    lineTop[k] = raw.lines[k].top;
    linePitch[k] = raw.lines[k].pitch;
  }

  lineFirst.fill(n);
  for (let i = 0; i < n; i++) {
    const k = raw.wordLine[i];
    wordLine[i] = k;
    wordFrac[i] = raw.wordFrac[i];
    if (lineFirst[k] === n) lineFirst[k] = i;
  }
  lineFirst[L] = n;
  // A line with no words (shouldn't happen, but don't let it corrupt a search).
  for (let k = L - 1; k >= 0; k--) if (lineFirst[k] === n) lineFirst[k] = lineFirst[k + 1];

  return {
    lineTop, linePitch, lineFirst, wordLine, wordFrac,
    lineCount: L, tokenCount: n,
    contentHeight: raw.contentHeight,
    tall: raw.contentHeight > MAX_LAYER_PX,
  };
}

/* ── Pure: index -> pixels ────────────────────────────────────────────────── */

/**
 * Vertical offset of fractional token index `i`, in track pixels.
 * Monotone non-decreasing over [0, tokenCount], and continuous.
 */
function yAt(T, i) {
  const n = T.tokenCount;
  if (!n || !T.lineCount) return 0;
  if (i <= 0) return T.lineTop[0];

  if (i >= n) {
    const last = T.lineCount - 1;
    return T.lineTop[last] + T.linePitch[last];
  }

  const k = i | 0;
  const line = T.wordLine[k];
  const f0 = T.wordFrac[k];
  // Where the NEXT word starts along this line — or the end of the line, if
  // the next word wrapped.
  const f1 = (k + 1 < n && T.wordLine[k + 1] === line) ? T.wordFrac[k + 1] : 1;
  const f = f0 + (f1 - f0) * (i - k);

  return T.lineTop[line] + f * T.linePitch[line];
}

/** Inverse of yAt. Fractional token index at track pixel `y`. For drag/scrub. */
function wAt(T, y) {
  const n = T.tokenCount, L = T.lineCount;
  if (!n || !L) return 0;
  if (y <= T.lineTop[0]) return 0;
  if (y >= T.lineTop[L - 1] + T.linePitch[L - 1]) return n;

  let lo = 0, hi = L - 1;                  // last line with lineTop <= y
  while (lo + 1 <= hi) {
    const mid = (lo + hi + 1) >> 1;
    if (T.lineTop[mid] <= y) lo = mid; else hi = mid - 1;
  }
  const line = lo;
  const pitch = T.linePitch[line] || 1;
  const f = (y - T.lineTop[line]) / pitch;

  const first = T.lineFirst[line];
  const end = T.lineFirst[line + 1];       // exclusive
  if (end <= first) return first;

  // Lines hold a handful of words; a scan beats a search and has no edge cases.
  for (let i = first; i < end; i++) {
    const f0 = T.wordFrac[i];
    const f1 = (i + 1 < end) ? T.wordFrac[i + 1] : 1;
    if (f < f1 || i === end - 1) {
      const span = f1 - f0;
      return span > 0 ? i + Math.max(0, Math.min(1, (f - f0) / span)) : i;
    }
  }
  return end - 1;
}

/* ── DOM adapter ──────────────────────────────────────────────────────────── */

/**
 * Read geometry out of a rendered track.
 *
 * One getBoundingClientRect() per word span, in a single batched read pass.
 *
 * That sounds like the classic mistake, and it is not: the catastrophic version
 * is a rect read INTERLEAVED with style writes, which forces a synchronous
 * layout per word. Here there is exactly one write (clearing the transform),
 * then one layout flush, then every remaining read is a cache hit — a few
 * milliseconds for a full script. The discipline that matters is "all reads
 * together, and never from inside a rAF callback", not the call count.
 *
 * Two approaches were tried first and both are wrong, so they are worth
 * recording:
 *
 *   offsetTop/offsetLeft — cheaper, but offsetParent is the nearest element
 *   that establishes a containing block, and `contain: layout` on .block does
 *   exactly that. So the values come back block-relative, not track-relative,
 *   and mixing them across blocks produces a position map that runs backwards.
 *   They are also integer-rounded, which is not good enough for a coordinate.
 *
 *   Range.getClientRects() per block — returns one rect per INLINE BOX, not per
 *   line box. A speaker label at 0.5em or a bold run has a different box top on
 *   the same line, and the rects do not arrive in top order, so grouping them
 *   by equal top invents lines that do not exist.
 *
 * Word rects avoid both: they are viewport-relative (so containment is
 * irrelevant), subpixel, and in document order.
 */
function measureDom(trackEl) {
  // Measure at rest. One write, then nothing but reads.
  const prevTransform = trackEl.style.transform;
  trackEl.style.transform = 'none';

  const trackTop = trackEl.getBoundingClientRect().top;
  const spans = trackEl.querySelectorAll('[data-w]');
  const n = spans.length;

  const top = new Float64Array(n), bottom = new Float64Array(n);
  const left = new Float64Array(n), right = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const r = spans[i].getBoundingClientRect();
    top[i] = r.top - trackTop; bottom[i] = r.bottom - trackTop;
    left[i] = r.left; right[i] = r.right;
  }

  const contentHeight = trackEl.scrollHeight;
  trackEl.style.transform = prevTransform;

  /* Group into lines. A word starts a new line when its box begins below most
     of the current line — which tolerates mixed font sizes sharing a line (an
     inline cue at 0.55em) without splitting them, and still catches a real
     wrap. Equality of tops would not survive mixed sizes. */
  const lines = [];
  const wordLine = new Int32Array(n);
  const wordFrac = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const h = bottom[i] - top[i];
    const cur = lines[lines.length - 1];

    if (!cur || top[i] > cur.bottom - 0.5 * h) {
      lines.push({
        top: top[i], bottom: bottom[i], pitch: 0,
        minX: left[i], maxX: right[i], first: i,
      });
    } else {
      if (top[i] < cur.top) cur.top = top[i];
      if (bottom[i] > cur.bottom) cur.bottom = bottom[i];
      if (left[i] < cur.minX) cur.minX = left[i];
      if (right[i] > cur.maxX) cur.maxX = right[i];
    }
    wordLine[i] = lines.length - 1;
  }

  // Normalise each word to 0..1 of its line's inline advance.
  for (let k = 0; k < lines.length; k++) {
    const L = lines[k];
    const end = (k + 1 < lines.length) ? lines[k + 1].first : n;
    const advance = L.maxX - L.minX;
    for (let i = L.first; i < end; i++) {
      wordFrac[i] = advance > 0
        ? (left[i] - L.minX) / advance
        : (i - L.first) / Math.max(1, end - L.first);
    }
  }

  // Pitch is the gap to the next line, so block margins land where they belong.
  for (let k = 0; k < lines.length; k++) {
    const next = lines[k + 1];
    lines[k].pitch = next ? (next.top - lines[k].top) : (lines[k].bottom - lines[k].top);
    if (!(lines[k].pitch > 0)) lines[k].pitch = 1;
  }

  return { lines, wordLine, wordFrac, contentHeight };
}

/* ── Singleton ────────────────────────────────────────────────────────────── */

const Layout = (function () {
  let T = buildTable({ lines: [], wordLine: [], wordFrac: [], contentHeight: 0 });
  let measureFn = measureDom;
  let lastMs = 0;

  return {
    /** Swap the geometry source. Tests inject a fixture here. */
    setMeasure(fn) { measureFn = fn; },

    remeasure(trackEl) {
      const t0 = (typeof performance !== 'undefined') ? performance.now() : 0;
      T = buildTable(measureFn(trackEl));
      lastMs = ((typeof performance !== 'undefined') ? performance.now() : 0) - t0;
      if (T.tall && typeof console !== 'undefined') {
        console.warn(
          `teleprompter: track is ${Math.round(T.contentHeight)}px tall, past the ~${MAX_LAYER_PX}px ` +
          'texture limit some drivers have. If scrolling stutters, this is the first thing to check.'
        );
      }
      return T;
    },

    table() { return T; },
    measureMs() { return lastMs; },
    yAt(i) { return yAt(T, i); },
    wAt(y) { return wAt(T, y); },

    /** First token index on the same line as `i`. Used to snap a rewind. */
    lineStartOf(i) {
      if (!T.tokenCount) return 0;
      const k = Math.max(0, Math.min(T.tokenCount - 1, i | 0));
      return T.lineFirst[T.wordLine[k]];
    },
    contentHeight() { return T.contentHeight; },
    isTall() { return T.tall; },

    /** Test seam. */
    setTable(t) { T = t; },
  };
})();

if (typeof module !== 'undefined') {
  module.exports = { buildTable, yAt, wAt, measureDom, Layout, MAX_LAYER_PX };
}
if (typeof window !== 'undefined') {
  window.Layout = Layout;
  window.LayoutMath = { buildTable, yAt, wAt };
}
