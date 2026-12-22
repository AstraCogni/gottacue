/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — countdown

   A silent visual countdown before the scroll starts, so you can get your eyes
   up and the camera rolling.

   Silent BY DEFAULT, and that is a real decision rather than laziness: the
   camera microphone is usually recording during the countdown, so an audible
   one ends up in the take and has to be edited out. The beep is available for
   people who need it to sync against something.

   The tone is synthesised with Web Audio rather than shipped as a file — same
   reason as everything else here, the app has to run from a single file with no
   assets beside it. Audio is also entirely optional: if the context will not
   start (no gesture yet, or a browser that refuses), the countdown still runs.
   ───────────────────────────────────────────────────────────────────────────── */

const Countdown = (function () {
  let el = null;
  let timer = null;
  let ctx = null;
  let audioFailed = '';

  function ensureCtx() {
    if (ctx) return ctx;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { audioFailed = 'this browser has no Web Audio'; return null; }
      ctx = new AC();
    } catch (e) {
      audioFailed = 'the audio context was refused';
      return null;
    }
    return ctx;
  }

  /** Short sine pip. `accent` marks the final "go". */
  function pip(accent) {
    const c = ensureCtx();
    if (!c) return false;
    if (c.state === 'suspended' && c.resume) c.resume();
    if (c.state !== 'running') { audioFailed = 'audio is suspended — needs a click first'; return false; }
    try {
      const t = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(accent ? 880 : 587, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + (accent ? 0.28 : 0.12));
      osc.connect(gain).connect(c.destination);
      osc.start(t);
      osc.stop(t + (accent ? 0.3 : 0.15));
      return true;
    } catch (e) {
      audioFailed = 'the tone could not be played';
      return false;
    }
  }

  function clear() {
    if (timer) { clearTimeout(timer); timer = null; }
    if (el) { el.hidden = true; el.textContent = ''; }
  }

  return {
    init(element) { el = element; },

    /** Why audio is not sounding, or '' if it is fine. */
    audioStatus() { return audioFailed; },

    isRunning() { return timer !== null; },

    /**
     * @param {number} seconds  0 or falsy runs `done` immediately
     * @param {boolean} beep
     * @param {function} done
     */
    start(seconds, beep, done) {
      clear();
      const n = Math.max(0, Math.floor(seconds || 0));
      if (!n) { done(); return; }

      let left = n;
      const step = () => {
        if (left <= 0) {
          clear();
          if (beep) pip(true);
          done();
          return;
        }
        if (el) { el.hidden = false; el.textContent = String(left); }
        if (beep) pip(false);
        left -= 1;
        timer = setTimeout(step, 1000);
      };
      step();
    },

    /** Abort. Returns true if something was actually cancelled. */
    cancel() {
      const was = timer !== null;
      clear();
      return was;
    },

    /** Let a real gesture unlock audio, so the first countdown is not silent. */
    unlock() {
      const c = ensureCtx();
      if (c && c.state === 'suspended' && c.resume) c.resume();
      if (c && c.state === 'running') audioFailed = '';
    },
  };
})();

if (typeof module !== 'undefined') module.exports = { Countdown };
if (typeof window !== 'undefined') window.Countdown = Countdown;
