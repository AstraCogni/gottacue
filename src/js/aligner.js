/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — aligner

   Speech in, a position in the script out.

   This is NOT speech-to-text. The recognizer does that, and any recognizer
   will do: Chrome's on-device one, Chrome's cloud one, Vosk. The aligner's job
   is narrower and much easier than open transcription, because the words are
   already known. The only question it answers is: given the last few words the
   recognizer heard, which word of THIS script is the reader on?

   Method: a local alignment (Smith-Waterman style) of the last K heard words
   against a window of the script around where we last saw the reader. Local,
   so old heard words that no longer line up cost nothing; anchored at the END
   of the heard sequence, because what we want is where the reader is NOW.

     · a heard word that is not in the script (an ad-lib, a mis-hear) is an
       insertion: it costs a little and moves nothing
     · a script word the reader skipped is a deletion: it costs a little less
     · a match is scored by similarity, so "too" still meets "two" and a
       recognizer's "colour" still meets the script's "color"

   What comes out is a position AND a confidence AND a state. The confidence is
   what Transport.suggest() already gates on, which is the whole point: the
   aligner is allowed to be unsure, and it says so instead of guessing.

     tracking   the last words heard are the script; position is trustworthy
     offscript  speech is being heard and it is not the script (an ad-lib).
                The position is HELD at the last word they did say, so the
                prompter waits where they left the script
     lost       off-script for long enough that the reader may have moved.
                The search widens to the whole script, with a stricter bar,
                so that coming back to ANY line picks them up again

   Pure, no DOM, no clock: time is passed in. Depends only on the parsed model.
   ───────────────────────────────────────────────────────────────────────────── */

const A_K = 8;              // heard words aligned each update
const A_BEHIND = 60;        // spoken words searched behind: a retake of the previous paragraph (a phone take went 31 back)
const A_AHEAD = 80;         // ...and ahead of it
const A_MATCH = 1;          // per fully matched word
const A_MISMATCH = -0.6;    // aligned but different
const A_INS = -0.5;         // heard, not in the script (ad-lib, mis-hear)
const A_DEL = -0.35;        // in the script, not said (skipped)
const A_SIM_MIN = 0.55;     // below this similarity two words are different
const A_PRIOR_FWD = 0.01;   // score per word of distance ahead of the fix
const A_PRIOR_BACK = 0.03;  // ...and behind it: going back is rarer
const A_STEP = 2;           // most an update may advance on ordinary evidence
const A_JUMP_RUN = 3;       // consecutive script words needed for anything bigger
const A_OFFSCRIPT = 2;      // heard words without progress before "offscript"
const A_LOST = 10;          // ...before the search goes global
const A_GLOBAL_MIN = 4;     // consecutive words a global (lost) fix must have
const A_GLOBAL_EARLY = 5;   // tolerant run that may jump anywhere at once, if nothing else explains it
const A_TOL_JUMP = 4;       // tolerant run (one stray word allowed between matches) that may jump like A_JUMP_RUN
const A_AMBIG = 0.75;       // runner-up within this score = ambiguous
const A_KEEP = 40;          // finalised words remembered

/* Spoken hesitations. Dropped before alignment: they are never in a script,
   and counting them as ad-libs would flip a hesitant reader to "offscript". */
const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'hmm', 'mm', 'mhm']);

/* ── Normalisation ────────────────────────────────────────────────────────── */

/**
 * One written word -> zero or more comparable words.
 *
 * Both sides go through this, so "don't", "Don’t" and "dont" agree, and a
 * hyphenated "well-known" in the script meets a recognizer's "well known".
 * Numbers stay as digits: recognizers emit digits, and a script that spells
 * one out costs a single mismatched word, which the alignment absorbs.
 */
function normWords(raw) {
  const s = String(raw).toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/%/g, ' percent ')
    .replace(/(\d),(?=\d{3})/g, '$1');            // 1,000 -> 1000
  const out = [];
  for (const part of s.split(/[\s\-–—/]+/)) {
    const w = part.replace(/'/g, '').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
      .replace(/[^a-z0-9.]/g, '');
    if (w) out.push(w);
  }
  return out;
}

/** A rough sound-alike key: enough to forgive spellings and homophones. */
function soundKey(w) {
  if (/^\d/.test(w)) return w;
  let s = w.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/[cq]/g, 'k')
    .replace(/x/g, 'ks').replace(/z/g, 's').replace(/dg/g, 'j')
    .replace(/gh/g, '').replace(/([a-z])\1+/g, '$1');
  return s[0] + s.slice(1).replace(/[aeiouyhw]/g, '');
}

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m + n;
  let prev = new Array(n + 1), cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

/** 0..1. Exact is 1; sound-alike is close; spelling distance after that. */
function similarity(a, b) {
  if (a === b) return 1;
  if (/^\d/.test(a) || /^\d/.test(b)) return 0;
  if (a.length > 2 && b.length > 2 && soundKey(a) === soundKey(b)) return 0.85;
  const r = 1 - lev(a, b) / Math.max(a.length, b.length);
  return r >= 0.7 ? r * 0.9 : 0;
}

/* ── The script side ──────────────────────────────────────────────────────── */

/**
 * The spoken words of a parsed script, one entry per comparable word, each
 * remembering its token. A token can produce several ("well-known") and
 * unspoken tokens (directions, cues, headings) produce none.
 */
function spokenIndex(model) {
  const words = [], tokenOf = [], firstAt = new Int32Array(model.tokens.length + 1);
  for (let i = 0; i < model.tokens.length; i++) {
    firstAt[i] = words.length;
    const tok = model.tokens[i];
    if (!tok.spoken || tok.cue) continue;
    for (const w of normWords(tok.t)) { words.push(w); tokenOf.push(i); }
  }
  firstAt[model.tokens.length] = words.length;
  return { words, tokenOf, firstAt };
}

/* ── The aligner ──────────────────────────────────────────────────────────── */

function createAligner(model) {
  const S = spokenIndex(model);
  const N = S.words.length;

  let fix = 0;            // spoken-word index of the NEXT word the reader will say
  let finals = [];        // finalised heard words
  let interim = [];       // the recognizer's current, still-changing hypothesis
  let finalTotal = 0;     // every finalised word ever heard (finals is capped)
  let heardAtFix = 0;     // heard-word count when the last real progress was made
  let lastState = 'tracking';
  let lastResult = null;

  /** Spoken-word index -> fractional token index (where the reader IS). */
  function tokenPos(w) {
    if (w <= 0) return N ? S.tokenOf[0] : 0;
    if (w >= N) return model.tokens.length;
    // The reader has finished word w-1 and is about to say w: they are at the
    // START of w's token, which is exactly the boundary the prompter scrolls to.
    return S.tokenOf[w];
  }

  /**
   * Align `heard` against script words [a, b). Returns the best endpoint and
   * the runner-up, both already adjusted by the distance prior.
   */
  function align(heard, a, b, prior) {
    const K = heard.length, W = b - a;
    // Row by row over heard words; column j = script position a+j.
    //   D  best score of a path ending here
    //   M  matched words on it
    //   L  trailing heard words since its last match (an ad-lib in progress)
    //   R  consecutive matches ending here — the evidence a JUMP has to show
    //   T  matches on a "tolerant" run: one stray word between matches (an
    //      inserted "if", a dropped "each", "and" heard for "in") does not
    //      end it, two in a row do. G counts the misses at the end of it.
    let D = new Float64Array(W + 1), M = new Int16Array(W + 1),
        L = new Int16Array(W + 1), R = new Int16Array(W + 1),
        T = new Int16Array(W + 1), G = new Int16Array(W + 1);
    for (let i = 1; i <= K; i++) {
      const nD = new Float64Array(W + 1), nM = new Int16Array(W + 1),
            nL = new Int16Array(W + 1), nR = new Int16Array(W + 1),
            nT = new Int16Array(W + 1), nG = new Int16Array(W + 1);
      nD[0] = Math.max(0, D[0] + A_INS); nM[0] = nD[0] > 0 ? M[0] : 0; nL[0] = L[0] + 1;
      nG[0] = G[0] + 1; nT[0] = nG[0] > 1 ? 0 : T[0];
      for (let j = 1; j <= W; j++) {
        const sim = similarity(heard[i - 1], S.words[a + j - 1]);
        const hit = sim >= A_SIM_MIN;
        let best = 0, bm = 0, bl = i, br = 0, bt = 0, bg = 0;   // local: restarting is free
        const diag = D[j - 1] + (hit ? A_MATCH * sim : A_MISMATCH);
        if (diag > best) {
          best = diag; bm = M[j - 1] + (hit ? 1 : 0);
          bl = hit ? 0 : L[j - 1] + 1; br = hit ? R[j - 1] + 1 : 0;
          if (hit) { bt = (G[j - 1] <= 1 ? T[j - 1] : 0) + 1; bg = 0; }
          else { bg = G[j - 1] + 1; bt = bg > 1 ? 0 : T[j - 1]; }
        }
        const ins = D[j] + A_INS;
        if (ins > best) { best = ins; bm = M[j]; bl = L[j] + 1; br = 0; bg = G[j] + 1; bt = bg > 1 ? 0 : T[j]; }
        // A skipped script word may only follow a match: a path is not allowed
        // to end on a run of deletions, which would place the reader past
        // words they never said.
        const del = nD[j - 1] + A_DEL;
        if (del > best && nL[j - 1] === 0) {
          best = del; bm = nM[j - 1]; bl = 0; br = 0; bg = nG[j - 1] + 1; bt = bg > 1 ? 0 : nT[j - 1];
        }
        nD[j] = best; nM[j] = bm; nL[j] = bl; nR[j] = br; nT[j] = bt; nG[j] = bg;
      }
      D = nD; M = nM; L = nL; R = nR; T = nT; G = nG;
    }

    let top = null, second = null, longest = null, longest2 = null;
    for (let j = 0; j <= W; j++) {
      if (!M[j] || L[j]) continue;      // must end ON the newest heard word
      const end = a + j;
      const d = end - prior;
      const score = D[j] - (d >= 0 ? A_PRIOR_FWD * d : A_PRIOR_BACK * -d);
      const c = { end, score, raw: D[j], matched: M[j], run: R[j], tol: T[j] };
      // The longest run anywhere, ignoring distance: what a jump is judged on.
      // The distance prior is right for small moves and wrong for a jump,
      // where one stray nearby word would outscore five in a row far away.
      const longer = x => c.tol > x.tol || (c.tol === x.tol && c.raw > x.raw);
      if (!longest || longer(longest)) {
        if (longest && Math.abs(longest.end - c.end) > 3) longest2 = longest;
        longest = c;
      } else if (Math.abs(c.end - longest.end) > 3 && (!longest2 || longer(longest2))) {
        longest2 = c;
      }
      if (!top || c.score > top.score) {
        if (top && Math.abs(top.end - c.end) > 3) second = top;
        top = c;
      } else if (Math.abs(c.end - top.end) > 3 && (!second || c.score > second.score)) {
        second = c;
      }
    }
    return { top, second, longest, longest2 };
  }

  function result(state, confidence, extra) {
    const index = tokenPos(fix);
    lastState = state;
    lastResult = Object.assign({
      state, confidence, word: fix, index,
      u: typeof Script !== 'undefined' && Script.unitsAt ? Script.unitsAt(model, index) : null,
      offscript: finalTotal + interim.length - heardAtFix,
    }, extra || {});
    return lastResult;
  }

  return {
    /** Spoken-word count, for tests and the debug overlay. */
    get length() { return N; },
    get state() { return lastState; },
    get last() { return lastResult; },
    words: S.words,

    /**
     * The reader (or the user, by hand) is at token index `i`. Called on every
     * tier-1 move, so that a manual nudge also re-centres the search.
     */
    reset(i) {
      const t = Math.max(0, Math.min(model.tokens.length, Math.round(i || 0)));
      fix = S.firstAt[t];
      finals = []; interim = []; finalTotal = 0; heardAtFix = 0;
      lastState = 'tracking'; lastResult = null;
    },

    /**
     * Feed one recognizer update.
     *
     * @param {string} text   the utterance so far (interim) or as finalised
     * @param {boolean} final true when the recognizer will not revise it again
     *
     * Interim hypotheses are re-sent whole as they grow and get revised, which
     * is how every browser recognizer behaves; the aligner keeps them apart
     * from finalised words so a revision replaces rather than appends.
     */
    hear(text, final) {
      const words = normWords(text || '').filter(w => !FILLERS.has(w));

      // Nothing new. An empty interim (a new utterance starting, or only "um")
      // must not wipe the hypothesis it would replace: realigning on the older
      // words left behind is exactly what walks a prompter backwards.
      if (!words.length) {
        if (final) { finals = finals.concat(interim).slice(-A_KEEP); finalTotal += interim.length; interim = []; }
        return lastResult || result(lastState, 0);
      }

      if (final) { finals = finals.concat(words).slice(-A_KEEP); finalTotal += words.length; interim = []; }
      else interim = words;

      const heardCount = finalTotal + interim.length;
      const pending = heardCount - heardAtFix;
      const heard = finals.concat(interim).slice(-A_K);
      const K = heard.length;

      let pick = align(heard, Math.max(0, fix - A_BEHIND), Math.min(N, fix + A_AHEAD), fix);
      let global = false;
      if (pending >= A_LOST) {
        const g = align(heard, 0, N, fix);
        if (g.top && g.top.run >= A_GLOBAL_MIN &&
            (!pick.top || pick.top.run < A_JUMP_RUN || g.top.raw > pick.top.raw + 0.5)) {
          pick = g; global = true;
        }
      }

      let top = pick.top;
      let move = top ? top.end - fix : 0;
      // Ordinary progress is small. Anything bigger — a skipped paragraph, a
      // retake — has to show several script words in a row, in order: that is
      // what an ad-lib made of "and", "you" and "the" never manages, however
      // many of those words the script happens to contain nearby.
      //
      // In between: if p words were heard since the last fix, the reader can
      // have moved about p words, and a pair of script words in a row is
      // enough to show it. That is what catches up after two mis-hears in a
      // row without opening the door to a single stray "the".
      let accepted = top && (global ||
        (move >= -1 && move <= A_STEP ? top.matched >= Math.min(3, K)
          : move > 0 && move <= pending + 1 ? top.run >= 2
          : top.run >= A_JUMP_RUN || top.tol >= A_TOL_JUMP));

      // Nothing nearby explains it, but a long run does, somewhere else: the
      // reader jumped (back to the top, to another section). Waiting for
      // A_LOST words first would hold the scroll for ten of them.
      if (!accepted && !global && pending >= A_OFFSCRIPT) {
        const g = align(heard, 0, N, fix);
        const L1 = g.longest, L2 = g.longest2;
        if (L1 && L1.tol >= A_GLOBAL_EARLY && L1.run >= A_JUMP_RUN &&
            (!L2 || L2.tol < L1.tol - 1)) {      // and nowhere else nearly as long
          pick = { top: L1, second: L2 }; global = true; top = L1; move = top.end - fix; accepted = true;
        }
      }

      // Coming back from off the script takes two script words in a row. One
      // is not enough: an ad-lib says "the" often, and an older match still in
      // the tail would otherwise vouch for it.
      if (accepted && !global && move > 0 && pending > A_OFFSCRIPT && top.run < 2) accepted = false;

      // Progress, or real evidence, clears the off-script count. A lone common
      // word that lines up with where they already are does not.
      if (accepted && (move >= 1 || top.run >= 2)) heardAtFix = heardCount;

      if (!accepted || heardCount - heardAtFix >= A_OFFSCRIPT) {
        const off = heardCount - heardAtFix;
        const state = off >= A_LOST ? 'lost' : off >= A_OFFSCRIPT ? 'offscript' : lastState;
        return result(state, 0, { held: true });
      }

      // Confidence: how much of the heard tail the script explains, tempered
      // by how short it is and by whether another place explains it nearly as
      // well (a refrain, a repeated phrase).
      let conf = Math.max(0, Math.min(1, top.raw / Math.min(K, A_K)));
      conf *= Math.min(1, top.matched / 4);
      if (pick.second && pick.second.score > top.score - A_AMBIG) conf *= 0.5;
      if (global) conf = Math.min(conf, 0.9);

      // A one-word step back is a revised interim, not a retake: ignore it, so
      // the position never wobbles. A real retake arrives as a run, above.
      if (move !== -1) fix = top.end;
      return result('tracking', conf, { jumped: global || Math.abs(move) > A_STEP, matched: top.matched });
    },
  };
}

if (typeof module !== 'undefined') {
  module.exports = { createAligner, normWords, soundKey, similarity, spokenIndex, FILLERS,
    A_K, A_STEP, A_JUMP_RUN, A_OFFSCRIPT, A_LOST };
}
if (typeof window !== 'undefined') window.Aligner = { create: createAligner, normWords, similarity };
