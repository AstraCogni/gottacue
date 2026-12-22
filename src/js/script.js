/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — script parser

   Markdown in, a flat token stream out.

   Contract: this NEVER throws. Anything it cannot make sense of becomes a warning attached to the
   result, so the editor can show a pre-flight panel before you are on camera.

   Two coordinates come out of here, and keeping them distinct is the whole
   point of the file:

     index (i)  position in the flat token array. Geometry lives here —
                layout.js measures one <span data-w="i"> per token.

     units (u)  weighted reading progress. The clock advances THIS at a
                constant rate, because tokens are not equal: a spoken word
                takes a full beat, a stage direction you skim, a cue you
                glance at. Without the weighting, a script with stage
                directions scrolls wrong and every duration estimate is a lie.

   unitsAt(i) and indexAt(u) convert between them. Both are monotone and pure.
   ───────────────────────────────────────────────────────────────────────────── */

/* Reading-time weight per token, relative to one spoken word.
   Unspoken text still costs the eye something, so it is not zero — a
   zero-weight stage direction would flash past faster than you could read it. */
const W_SPOKEN = 1;
const W_UNSPOKEN = 0.45;   // headings, stage directions
const W_CUE = 1.5;         // [B-ROLL: ...] — a glance, then move on

const KNOWN_CUES = ['PAUSE', 'EMPHASIS', 'SLOW', 'SECTION', 'B-ROLL', 'SLIDE', 'CAMERA'];

// [NAME]  ·  [NAME arg]  ·  [NAME: arg]
const CUE_RE = /\[\s*([A-Za-z][A-Za-z0-9_-]*)\s*(?::\s*)?([^\]]*)\]/g;

/* ── Line classification ──────────────────────────────────────────────────── */

/**
 * JORDAN:  ·  **JORDAN**:  ·  **JORDAN:**
 *
 * The name must be all-caps, which is what keeps "Note: see below" from being
 * read as a character called NOTE. Returns null when the line is not a cue.
 */
function speakerOf(line) {
  // NAME:  and  **NAME**:   (the backreference forces the markers to match)
  let m = line.match(/^\s*(\*{0,2})([A-Z][A-Z0-9 ._'’-]{0,29}?)\1\s*:\s*([\s\S]*)$/);
  if (m && /[A-Z]/.test(m[2])) return { name: m[2].trim(), rest: m[3] };

  // **NAME:**  — the bold wraps the colon too
  m = line.match(/^\s*\*\*([A-Z][A-Z0-9 ._'’-]{0,29}?)\s*:\s*\*\*\s*([\s\S]*)$/);
  if (m && /[A-Z]/.test(m[1])) return { name: m[1].trim(), rest: m[2] };

  return null;
}

/**
 * True when the whole block is italic — *(MEDIC turns, unimpressed)* — which is
 * this format's marker for text that is read but never spoken.
 *
 * Inline italic inside otherwise-plain text is emphasis and stays spoken, so
 * the interior must not contain the marker again: "*a* and *b*" is emphasis,
 * not a stage direction.
 */
function isDirection(text) {
  const t = text.trim();
  for (const c of ['*', '_']) {
    if (t.length >= 3 && t[0] === c && t[t.length - 1] === c &&
        t[1] !== c && t[t.length - 2] !== c && !t.slice(1, -1).includes(c)) {
      return true;
    }
  }
  return false;
}

function isHeading(line) { return /^\s*#{1,6}\s+\S/.test(line); }
function isBreak(line) { return /^\s*([-*_])\s*\1\s*\1[\s*_-]*$/.test(line); }

/* ── Inline markup ────────────────────────────────────────────────────────── */

/**
 * Split text into runs carrying bold/italic state. Deliberately a scanner and
 * not a regex: markers nest and the state has to survive across them.
 */
function inlineRuns(text) {
  const runs = [];
  let bold = false, italic = false, buf = '';

  const push = () => { if (buf) { runs.push({ text: buf, bold, italic }); buf = ''; } };

  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === '*' && text[i + 1] === '*') { push(); bold = !bold; i += 2; continue; }
    if (c === '*') { push(); italic = !italic; i += 1; continue; }
    // Underscores only toggle at a word boundary, so snake_case survives.
    if (c === '_' && (italic || i === 0 || /\s/.test(text[i - 1]))) {
      push(); italic = !italic; i += 1; continue;
    }
    buf += c; i += 1;
  }
  push();
  return runs;
}

/* ── Cues ─────────────────────────────────────────────────────────────────── */

function makeCue(name, arg, warnings) {
  const kind = name.toUpperCase();
  const cue = { kind, arg: (arg || '').trim(), seconds: 0 };

  if (kind === 'PAUSE') {
    const n = parseFloat(cue.arg);
    if (isFinite(n) && n >= 0) cue.seconds = n;
    else warnings.push(`[PAUSE ${cue.arg}] — expected a number of seconds, ignoring the duration`);
  }
  if (!KNOWN_CUES.includes(kind)) {
    warnings.push(`[${kind}] is not a cue this version understands — it will show dimmed and do nothing`);
  }
  return cue;
}

/* ── Tokenizing ───────────────────────────────────────────────────────────── */

function emitWords(text, spoken, out, blockIndex) {
  for (const run of inlineRuns(text)) {
    for (const w of run.text.split(/\s+/)) {
      if (!w) continue;
      out.push({
        t: w,
        b: blockIndex,
        spoken: spoken ? 1 : 0,
        bold: run.bold ? 1 : 0,
        italic: run.italic ? 1 : 0,
        cue: null,
        weight: spoken ? W_SPOKEN : W_UNSPOKEN,
      });
    }
  }
}

/**
 * Cues are pulled out before inline markup runs, so a [B-ROLL: *thing*] does
 * not get its brackets chewed up by the emphasis scanner. Works inline as well
 * as on its own line.
 */
function emitTokens(text, spoken, out, blockIndex, warnings) {
  let last = 0, m;
  CUE_RE.lastIndex = 0;
  while ((m = CUE_RE.exec(text)) !== null) {
    if (m.index > last) emitWords(text.slice(last, m.index), spoken, out, blockIndex);
    out.push({
      t: m[0], b: blockIndex, spoken: 0, bold: 0, italic: 0,
      cue: makeCue(m[1], m[2], warnings), weight: W_CUE,
    });
    last = m.index + m[0].length;
  }
  if (last < text.length) emitWords(text.slice(last), spoken, out, blockIndex);
}

/* ── The parser ───────────────────────────────────────────────────────────── */

/**
 * @param {string} src  markdown
 * @returns {{tokens, blocks, speakers, cues, spokenWords, totalWeight,
 *            pauseSeconds, title, errors, warnings}}
 */
function parseScript(src) {
  const warnings = [];
  const errors = [];
  const tokens = [];
  const blocks = [];
  const speakers = [];
  const cues = [];

  const text = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
  let title = '';

  // Blank lines separate blocks. A speech runs until one.
  for (const raw of text.split(/\n\s*\n/)) {
    const chunk = raw.replace(/\s+$/, '');
    if (!chunk.trim()) continue;

    const lines = chunk.split('\n');
    const b = blocks.length;
    const first = tokens.length;

    let type = 'para';
    let speaker = null;
    let body = chunk;

    const heading = isHeading(lines[0]);
    const sp = speakerOf(lines[0]);

    if (heading) {
      type = 'heading';
      body = lines.map(l => l.replace(/^\s*#{1,6}\s+/, '')).join(' ');
      if (!title) title = body.trim();
    } else if (isBreak(lines[0]) && lines.length === 1) {
      type = 'break';
      body = '';
    } else if (sp) {
      type = 'speech';
      speaker = sp.name;
      if (!speakers.includes(speaker)) speakers.push(speaker);
      body = [sp.rest, ...lines.slice(1)].join(' ');
    } else if (isDirection(chunk)) {
      type = 'direction';
      body = chunk.trim().slice(1, -1);
    } else if (/^\s*\[[^\]]+\]\s*$/.test(chunk)) {
      type = 'cue';
    }

    const spoken = (type === 'speech' || type === 'para');
    emitTokens(body, spoken, tokens, b, warnings);

    blocks.push({ type, speaker, first, count: tokens.length - first });
  }

  // Drop blocks that produced nothing (a lone "---", an empty heading).
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].count === 0 && blocks[i].type !== 'break') blocks.splice(i, 1);
  }

  /* Cumulative weight, one entry longer than tokens so cum[n] is the total.
     This is what makes units <-> index a binary search rather than a scan. */
  const n = tokens.length;
  const cum = new Float64Array(n + 1);
  let spokenWords = 0, pauseSeconds = 0;

  for (let i = 0; i < n; i++) {
    const tok = tokens[i];
    cum[i + 1] = cum[i] + tok.weight;
    if (tok.spoken) spokenWords++;
    if (tok.cue) {
      pauseSeconds += tok.cue.seconds;
      cues.push({ ...tok.cue, at: i });
    }
  }

  if (!n) errors.push('The script is empty.');

  return {
    tokens, blocks, speakers, cues, cum,
    spokenWords, totalWeight: cum[n], pauseSeconds,
    title, errors, warnings,
  };
}

/* ── units <-> index ──────────────────────────────────────────────────────── */

/** Weighted reading progress at fractional token index i. Monotone. */
function unitsAt(model, i) {
  const cum = model.cum, n = model.tokens.length;
  if (!n) return 0;
  if (i <= 0) return 0;
  if (i >= n) return cum[n];
  const k = i | 0;
  return cum[k] + (cum[k + 1] - cum[k]) * (i - k);
}

/** Inverse of unitsAt. Fractional token index at weighted progress u. */
function indexAt(model, u) {
  const cum = model.cum, n = model.tokens.length;
  if (!n) return 0;
  if (u <= 0) return 0;
  if (u >= cum[n]) return n;

  let lo = 0, hi = n;              // find k with cum[k] <= u < cum[k+1]
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= u) lo = mid; else hi = mid;
  }
  const span = cum[lo + 1] - cum[lo];
  return span > 0 ? lo + (u - cum[lo]) / span : lo;
}

/**
 * Seconds to read the whole script at `wpm`.
 *
 * Uses total weight rather than the spoken word count, so the estimate matches
 * what the scroll actually does. Explicit [PAUSE n] beats are added on top,
 * since they are wall-clock time nobody is reading through.
 */
function durationSeconds(model, wpm) {
  if (!wpm || wpm <= 0) return 0;
  return (model.totalWeight / wpm) * 60 + model.pauseSeconds;
}

/** Token index of the start of the block containing i. */
function blockStart(model, i) {
  const tok = model.tokens[Math.max(0, Math.min(model.tokens.length - 1, i | 0))];
  return tok ? model.blocks[tok.b].first : 0;
}

if (typeof module !== 'undefined') {
  module.exports = {
    parseScript, unitsAt, indexAt, durationSeconds, blockStart,
    speakerOf, isDirection, inlineRuns,
    W_SPOKEN, W_UNSPOKEN, W_CUE, KNOWN_CUES,
  };
}

if (typeof window !== 'undefined') {
  window.Script = {
    parse: parseScript, unitsAt, indexAt, durationSeconds, blockStart,
    W_SPOKEN, W_UNSPOKEN, W_CUE, KNOWN_CUES,
  };
}
