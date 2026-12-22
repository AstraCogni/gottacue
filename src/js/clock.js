/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — rate-mutable reading clock

   Position is weighted reading progress in "units" (see script.js). The clock
   integrates units at `wpm`, and the rate can change at any moment without the
   text jumping.

   THE RULE, and the reason this file is small: position is always recomputed
   from an anchor pair (u0, t0), and EVERY mutation rebases that anchor to the
   current position first.

       u(t) = u0 + wpm * (t - t0) / 60000

   Never `u += wpm * dt` per frame. Accumulating drifts, and worse, it couples
   position to frame delivery — a GC pause would silently eat words.

   This is the dual of a countdown clock, which fixes a *deadline* because it
   has to be true in wall time and must expire even in a hidden tab. Here the
   rate is mutable and there is no deadline, so the *origin* is what stays
   fixed. The hidden-tab policy is opposite too: a prompter must not scroll
   while nobody is looking at it.

   Fully pure. `now` is passed in, so the tests need no fake timers.
   ───────────────────────────────────────────────────────────────────────────── */

// A gap this long means rAF stopped — a hidden tab, a long GC, a laptop lid.
// Rebasing absorbs it, so we lose the stalled time instead of teleporting.
const STALL_MS = 250;

const Clock = (function () {
  let u0 = 0;          // anchor position, in units
  let t0 = 0;          // anchor time, ms
  let wpm = 130;
  let running = false;
  let lastFrame = 0;

  // An in-flight eased seek: blends two cruise lines so the script keeps
  // moving through the correction instead of teleporting.
  let seg = null;      // { t, dur, aU0, aT0, bU0, bT0 }

  function cruise(t, au, at) { return au + wpm * (t - at) / 60000; }

  // Smootherstep: zero derivative at both ends, so an eased seek starts and
  // ends at exactly the cruise rate with no velocity kick.
  function smoother(x) { return x * x * x * (x * (x * 6 - 15) + 10); }

  function positionAt(t) {
    if (!running) return u0;
    if (seg) {
      const x = (t - seg.t) / seg.dur;
      if (x < 1) {
        const s = smoother(x < 0 ? 0 : x);
        return cruise(t, seg.aU0, seg.aT0) * (1 - s) + cruise(t, seg.bU0, seg.bT0) * s;
      }
      seg = null;
    }
    return cruise(t, u0, t0);
  }

  function rebase(t) {
    u0 = positionAt(t);
    t0 = t;
    seg = null;
  }

  return {
    positionAt,
    position(t) { return positionAt(t); },

    isRunning() { return running; },
    isEasing() { return seg !== null; },
    wpm() { return wpm; },

    /* Every mutation rebases first — that is the whole no-jump guarantee. */

    setWpm(v, t) {
      if (!(v > 0)) return;
      rebase(t);
      wpm = v;
    },

    play(t) {
      if (running) return;
      t0 = t;              // u0 is already the current position
      lastFrame = t;
      running = true;
    },

    pause(t) {
      if (!running) return;
      rebase(t);
      running = false;
    },

    /** Hard jump. Used by drags and by explicit user seeks. */
    seek(u, t) {
      rebase(t);
      u0 = u;
    },

    /**
     * Slide to `u` over `dur` ms instead of jumping. Continuous in both value
     * and slope at each end, so a rewind-15 reads as a fast scroll rather than
     * a cut.
     */
    easeTo(u, t, dur) {
      if (!(dur > 0)) return this.seek(u, t);
      const aU0 = positionAt(t);
      seg = { t, dur, aU0, aT0: t, bU0: u, bT0: t };
      u0 = u;
      t0 = t;
    },

    /**
     * Called first thing each frame. Absorbs stalls.
     *
     * The anchor has to be taken at `lastFrame`, not at `t` — anchoring at `t`
     * would keep whatever the clock accrued while rAF was stopped, which is the
     * teleport this is meant to prevent. Taking the position as of the last
     * frame we actually rendered, then restarting the clock at now, discards
     * the stalled time instead.
     */
    tick(t) {
      if (running && lastFrame && t - lastFrame > STALL_MS) {
        u0 = positionAt(lastFrame);
        t0 = t;
        seg = null;
      }
      lastFrame = t;
    },

    /** Test seam — drops all state. */
    reset(t, startWpm) {
      u0 = 0; t0 = t || 0; running = false; seg = null; lastFrame = 0;
      if (startWpm > 0) wpm = startWpm;
    },
  };
})();

if (typeof module !== 'undefined') module.exports = { Clock, STALL_MS };
if (typeof window !== 'undefined') window.Clock = Clock;
