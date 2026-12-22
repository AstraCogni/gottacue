/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — slate

   A synthesised clapperboard: a short series of sharp transients you record at
   the head of a take so every device that heard them can be lined up afterwards.

   Why a transient and not a beep. Alignment is done by looking at a waveform,
   either by eye or by correlation. A sound with a slow attack smears across
   many milliseconds and gives a blob you cannot line up on. An instant attack
   gives one unmistakable vertical spike. So each burst here is broadband noise
   with a hard onset and a ~6ms decay, plus a short 1kHz click so it is
   identifiable by ear as well as by eye.

   Why a SERIES. One spike gives you offset. Several spikes at a KNOWN interval
   also give you drift: if a camera and a separate recorder disagree slightly
   about how long a second is — different clocks, 29.97 against 30 — then the
   gaps between the spikes will not match, and you find that out at the head of
   the take instead of at minute four when lip sync has visibly gone.

   Which is why the bursts are scheduled against the AUDIO clock, in one pass,
   rather than with setTimeout. Timer jitter of a few milliseconds would destroy
   exactly the property that makes drift measurable. The screen flash does use
   timers, because it only has to be near the burst, not sample-accurate — see
   the note on FLASH_MS.

   Failure is reported loudly and never swallowed. A slate that silently did not
   play is worse than no slate at all: you would finish the shoot believing you
   had a sync reference.
   ───────────────────────────────────────────────────────────────────────────── */

const BURST_MS = 6;        // decay of the noise transient — this is the spike
const TONE_MS = 150;       // tonal body — this is what makes it audible

/**
 * Two voices for the tonal body.
 *
 * Nothing here affects alignment. The waveform spike comes entirely from the
 * noise transient, which does not care about pitch, so the body can be as
 * gentle as you like without costing any sync accuracy.
 *
 * `warm` is the default and uses sines, which have no harmonics at all, around
 * a fifth apart so the two notes sit consonantly. `bright` is the older square
 * pair — harsh, because square waves are full of odd harmonics that land right
 * in the 2-5kHz band the ear is most sensitive to, but that is exactly what
 * makes it carry in a noisy room.
 */
const TONES = {
  warm: {
    type: 'sine',
    freqs: [[523, 0.62], [784, 0.34]],   // C5 and the fifth above
    noiseLowpass: 4200,
    attack: 0.006,
    holdFrac: 0.35,
  },
  bright: {
    type: 'square',
    freqs: [[1000, 0.42], [1600, 0.26]],
    noiseLowpass: 9000,
    attack: 0.0015,
    holdFrac: 0.7,
  },
};
const FLASH_MS = 60;       // ~2 frames at 30fps, so a camera cannot miss it
const LEAD_MS = 400;       // breath before the first burst
const GAP_MS = 1200;       // silence after the last, before the countdown

/**
 * When each burst falls, and how long the whole thing takes. Pure — the timing
 * is the part worth testing, and it needs no audio hardware to check.
 *
 * @param {object} opts  { count, intervalMs, leadMs, gapMs }
 */
function planSlate(opts) {
  opts = opts || {};
  // `== null` rather than `||`: a caller passing 0 means zero, not "unset".
  // Callers that treat 0 as "off" must check for it before getting here.
  const count = Math.max(1, Math.min(8, Math.round(opts.count == null ? 3 : opts.count)));
  const intervalMs = Math.max(200, Math.round(opts.intervalMs == null ? 1000 : opts.intervalMs));
  const leadMs = opts.leadMs == null ? LEAD_MS : Math.max(0, opts.leadMs);
  const gapMs = opts.gapMs == null ? GAP_MS : Math.max(0, opts.gapMs);

  const marks = [];
  for (let i = 0; i < count; i++) {
    marks.push({ index: i, at: leadMs + i * intervalMs, last: i === count - 1 });
  }
  return {
    marks, count, intervalMs, leadMs, gapMs,
    duration: leadMs + (count - 1) * intervalMs + gapMs,
  };
}

const Slate = (function () {
  let ctx = null;
  let out = null;
  let failed = '';
  let timers = [];
  let sources = [];
  let running = false;
  let flashEl = null;

  function ensureCtx() {
    if (ctx) return ctx;
    try {
      const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
      if (!AC) { failed = 'this browser has no Web Audio'; return null; }
      ctx = new AC();
    } catch (e) {
      failed = 'the audio context was refused';
      return null;
    }
    return ctx;
  }

  /**
   * Output chain, built once per context.
   *
   * The compressor is what lets the burst be genuinely loud without clipping:
   * the noise transient and the tone body overlap at the onset, and their peaks
   * would otherwise sum past full scale. It is optional — if the browser will
   * not give us one, we connect straight through and simply run quieter.
   */
  function outputNode(c) {
    if (out) return out;
    const master = c.createGain();
    master.gain.value = 1;
    try {
      const comp = c.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-6, c.currentTime);
      comp.knee.setValueAtTime(12, c.currentTime);
      comp.ratio.setValueAtTime(6, c.currentTime);
      comp.attack.setValueAtTime(0.002, c.currentTime);
      comp.release.setValueAtTime(0.12, c.currentTime);
      master.connect(comp);
      comp.connect(c.destination);
    } catch (e) {
      master.connect(c.destination);
    }
    out = master;
    return out;
  }

  /**
   * One burst, scheduled at an absolute time on the audio clock.
   *
   * Two parts doing two different jobs:
   *
   *   the transient  broadband noise, instant on, ~6ms. This is the vertical
   *                  spike you line the waveforms up on. Alignment cares about
   *                  nothing else.
   *
   *   the body       a loud dual tone, ~150ms. This exists purely so a human
   *                  can hear it clearly across a room. A 6ms tick reads as
   *                  quiet however high you push its amplitude, because
   *                  perceived loudness depends heavily on duration — that was
   *                  the flaw in the first version of this.
   *
   * Two frequencies rather than one because a single sine disappears into room
   * tone; 1kHz against 1600Hz beats against itself and sounds deliberate, like
   * an alert rather than a blip.
   */
  function scheduleBurst(c, when, toneName) {
    const dest = outputNode(c);
    const tone = TONES[toneName] || TONES.warm;

    /* The transient. Broadband noise, instant on, ~6ms — this and only this is
       what you line the waveforms up on. Gently lowpassed to take the hiss off
       the very top without softening the attack, which would defeat it. */
    const n = Math.max(1, Math.round(c.sampleRate * (BURST_MS / 1000)));
    const buf = c.createBuffer(1, n, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / n;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3);
    }
    const noise = c.createBufferSource();
    noise.buffer = buf;
    const ng = c.createGain();
    ng.gain.value = 0.7;
    noise.connect(ng);
    try {
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(tone.noiseLowpass, when);
      ng.connect(lp);
      lp.connect(dest);
    } catch (e) {
      ng.connect(dest);            // no filter available: brighter, still works
    }
    noise.start(when);
    sources.push(noise);

    /* The body. Purely so a person can hear it. A gentle attack and a decay
       tail read as a chime rather than an alarm; the plateau is what carries
       the loudness. */
    const secs = TONE_MS / 1000;
    const hold = secs * tone.holdFrac;
    for (const [freq, level] of tone.freqs) {
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = tone.type;
      osc.frequency.setValueAtTime(freq, when);
      g.gain.setValueAtTime(0.0001, when);
      g.gain.linearRampToValueAtTime(level, when + tone.attack);
      g.gain.setValueAtTime(level, when + tone.attack + hold);
      g.gain.exponentialRampToValueAtTime(0.0001, when + secs);
      g.gain.setValueAtTime(0, when + secs);
      osc.connect(g);
      g.connect(dest);
      osc.start(when);
      osc.stop(when + secs + 0.01);
      sources.push(osc);
    }
  }

  function flash() {
    if (!flashEl) return;
    flashEl.hidden = false;
    timers.push(setTimeout(() => { if (flashEl) flashEl.hidden = true; }, FLASH_MS));
  }

  function cleanup() {
    for (const t of timers) clearTimeout(t);
    timers = [];
    for (const s of sources) { try { s.stop(); } catch (e) { /* already done */ } }
    sources = [];
    if (flashEl) flashEl.hidden = true;
    running = false;
  }

  return {
    BURST_MS, TONE_MS, FLASH_MS, LEAD_MS, GAP_MS, TONES,
    plan: planSlate,

    init(flashElement) { flashEl = flashElement; },

    /** Why audio is not sounding, or '' if it is fine. */
    status() { return failed; },
    isRunning() { return running; },

    /** Let a real gesture unlock audio before we depend on it. */
    unlock() {
      const c = ensureCtx();
      if (c && c.state === 'suspended' && c.resume) c.resume();
      if (c && c.state === 'running') failed = '';
      return !failed;
    },

    /**
     * @param {object} opts   passed to plan(), plus { flash: boolean }
     * @param {function} done called after the final burst plus the gap
     * @returns {object|null} the plan, or null if audio would have been silent
     */
    run(opts, done) {
      cleanup();
      const p = planSlate(opts);
      const c = ensureCtx();

      if (!c) { if (done) done(null); return null; }
      if (c.state === 'suspended' && c.resume) c.resume();
      if (c.state !== 'running') {
        // Refusing loudly beats playing nothing and letting the shoot proceed.
        failed = 'audio is blocked — click the page once, then slate again';
        if (done) done(null);
        return null;
      }

      failed = '';
      running = true;

      const t0 = c.currentTime + 0.05;          // a beat to get everything queued
      for (const m of p.marks) {
        scheduleBurst(c, t0 + m.at / 1000, opts && opts.tone);
        if (opts && opts.flash) timers.push(setTimeout(flash, m.at));
      }

      timers.push(setTimeout(() => { running = false; if (done) done(p); }, p.duration));
      return p;
    },

    cancel() {
      const was = running;
      cleanup();
      return was;
    },

    /**
     * Test seam. One AudioContext per page is right in production, so it is
     * cached — which means tests have to be able to drop it to swap in a
     * different stub or to exercise the no-audio path.
     */
    /** One burst, right now. Backs the Test button in Settings. */
    test(toneName) {
      const c = ensureCtx();
      if (!c) return false;
      if (c.state === 'suspended' && c.resume) c.resume();
      if (c.state !== 'running') {
        failed = 'audio is blocked — click the page once, then try again';
        return false;
      }
      failed = '';
      scheduleBurst(c, c.currentTime + 0.02, toneName);
      return true;
    },

    _resetAudio() { cleanup(); ctx = null; out = null; failed = ''; },
  };
})();

if (typeof module !== 'undefined') {
  module.exports = { Slate, planSlate, TONES, BURST_MS, TONE_MS, FLASH_MS, LEAD_MS, GAP_MS };
}
if (typeof window !== 'undefined') window.Slate = Slate;
