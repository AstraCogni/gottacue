/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — transport

   One authoritative position, three fixed priority tiers:

       tier 1   the user      touch, keyboard, presenter remote
       tier 2   voice         advisory only
       tier 3   cruise        the clock, running underneath everything

   The draft design had every input calling setPosition(), which is
   last-writer-wins at 60 Hz. That IS the "voice fights the scroll" problem,
   and it is created by the interface rather than by voice following. So:

     · Only tier 1 may set a position, and only tier 1 may move backwards.
     · Tier 2 never sets a position. suggest() modulates the RATE, and because
       Clock.setWpm rebases, a rate change is exactly zero visual jump. There is
       nothing left to fight over — voice and cruise are not both writing the
       position; only the clock writes the position.
     · The user's cruise WPM — the dial, the thing that gets persisted — is
       never written by voice. Voice owns a separate multiplier.

   There is no mode switch, because the real behaviour is that voice *assists*
   cruise rather than replacing it. Grab/release covers the user override, and
   because every dragBy rebases the clock, release never jumps.

   Pure. Depends on the Clock, Script and Layout singletons as globals, which
   lets the tests stub them before require().
   ───────────────────────────────────────────────────────────────────────────── */

/* Voice-follow tuning. Every one of these exists to stop a specific failure. */
const V_MIN_CONF = 0.45;    // below this, ignore entirely
const V_SNAP_CONF = 0.75;   // below this, never jump — only trim the rate
const V_DEADBAND = 3;       // words of error worth doing nothing about
const V_TRIM_SPAN = 25;     // beyond this the error is a jump, not a drift
const V_TRIM_SCALE = 12;    // words of error per unit of rate trim
const V_TRIM_UP = 0.35;     // gain when speeding up to catch a reader who is ahead
const V_TRIM_DOWN = 0.8;    // gain when braking because we ran out ahead of them
const V_SNAP_STREAK = 3;    // consecutive agreeing suggestions before moving
const V_TRIM_MIN = 0.6;
const V_TRIM_MAX = 1.6;

/* Follow mode. The reader leads; the clock is driven to where they are.

   Units are weighted reading progress (script.js), about one per spoken word.
   Every one of these is a first guess, to be tuned against a real recording —
   the simulation proves the behaviour, not the feel. */
const F_KP = 1.5;            // per second: how hard a gap to the reader is closed
const F_LEAD = 0.5;          // units the reading line sits ahead of the voice
const F_LATENCY_MS = 150;    // part of the recognizer's delay to make up (all of it overshoots every stop)
const F_SILENCE_MS = 1200;   // no fresh fix for this long = they stopped talking
const F_EXTRAP_MS = 500;     // never project the reader further than this past a fix
const F_PACE_WINDOW_MS = 3000;
const F_PACE_MIN = 60;       // wpm bounds on the measured pace
const F_PACE_MAX = 280;
const F_CATCHUP = 2.5;       // the most the scroll may run, as a multiple of their pace...
const F_CATCHUP_FLOOR = 150; // ...but never capped below this, in wpm
const F_STOP_WPM = 1;        // slower than this, the clock is simply stopped
const F_JUMP_MS = 450;       // shortest ease to a skip or a retake...
const F_JUMP_MS_PER_UNIT = 14; // ...lengthened with distance, so a long skip still reads as a slide
const F_JUMP_MS_MAX = 1100;
const F_FADE = 2;            // units before a full stop over which the reader's pace is faded out

const Transport = (function () {
  let model = null;
  let mode = 'paused';        // paused | playing | held | ended
  let holder = null;          // source id owning the position during a grab
  let cruiseWpm = 135;
  let rateTrim = 1;
  let streak = 0;
  let resumeAfterHold = false;

  /* Scheduled stops.
     `beats` are [PAUSE n] cues: the scroll holds for n seconds and releases
     itself. `parks` are speaker changes: it holds indefinitely until someone
     presses something, because only the people in the room know when the other
     one has finished talking. Both are precomputed in units on attach, and
     both keep a cursor so a stop fires once and only once — re-triggering the
     same beat every frame would freeze the script permanently. */
  let beats = [];
  let parks = [];
  let cursorBeat = 0;
  let cursorPark = 0;
  let releaseAt = 0;
  let parkEnabled = true;

  const listeners = [];
  const seekListeners = [];

  /* Follow state. `fix` is the last place the aligner put the reader. */
  let follow = false;
  let fix = { u: 0, at: 0, state: 'waiting' };
  let pace = 135 / 60;          // units per second, measured
  let paceFixes = [];           // recent {t, u} for the pace window
  let followWpm = 0;
  let gapEma = 0;               // ms between the recognizer's reports while talking
  let sentenceEnds = [];        // units at the end of every sentence, ascending

  function now() {
    return (typeof performance !== 'undefined') ? performance.now() : Date.now();
  }

  function total() { return model ? model.totalWeight : 0; }

  function notify() { for (const fn of listeners) fn(); }

  function applyRate(t) {
    Clock.setWpm(cruiseWpm * rateTrim, t);
  }

  /**
   * Move the stop cursors to the first entry ahead of `u`.
   *
   * Every jump has to do this. Without it, seeking backwards past a beat would
   * not re-arm it, and seeking forwards over one would fire it retroactively
   * the moment the next frame ran.
   */
  function resyncStops(u) {
    cursorBeat = 0;
    while (cursorBeat < beats.length && beats[cursorBeat].u <= u) cursorBeat++;
    cursorPark = 0;
    while (cursorPark < parks.length && parks[cursorPark] <= u) cursorPark++;
  }

  /** Clamp to the script and stop cleanly at the end. */
  function clamp(u) {
    const max = total();
    return u < 0 ? 0 : (u > max ? max : u);
  }

  /* ── follow mode internals ────────────────────────────────────────────── */

  /**
   * Run the clock at `wpm`, where anything under F_STOP_WPM means stopped.
   * Clock.setWpm refuses zero, and a crawl is not a stop: at 0.5 wpm the text
   * would creep a word every two minutes while the reader waits for it.
   */
  function setVelocity(wpm, t) {
    if (wpm < F_STOP_WPM) { if (Clock.isRunning()) Clock.pause(t); followWpm = 0; return; }
    if (!Clock.isRunning()) Clock.play(t);
    Clock.setWpm(wpm, t);
    followWpm = wpm;
  }

  /** The reader is now at u, by hand rather than by voice: wait there. */
  function anchorFollow(u) {
    fix = { u, at: 0, state: 'waiting' };
    paceFixes = [];
  }
  // (gapEma is kept across anchors: it describes the recognizer, not the reader.)

  function emitSeek(u) { for (const fn of seekListeners) fn(u); }

  /**
   * Where the reader is right now, and whether they are talking.
   *
   * Between fixes the reader is projected forward at their pace, for a short
   * while only: a recognizer reports in bursts, and without the projection the
   * scroll would surge at every burst and sag between them. The recognizer's
   * own delay is folded in, since a word is reported some time after it is said.
   */
  /* Recognizers differ in how often they report: one sends every word,
     another sends four at a time. "They have gone quiet" has to mean longer
     than this one's normal gap, or a clumpy engine stops the scroll between
     every clump. */
  function silenceMs() { return Math.max(F_SILENCE_MS, 2.2 * gapEma); }
  function extrapMs() { return Math.max(F_EXTRAP_MS, 1.2 * gapEma); }

  /** Spoken tokens strictly between two positions. Directions, cues and headings don't count. */
  function spokenBetween(u0, u1) {
    const a = Math.ceil(Script.indexAt(model, Math.min(u0, u1)));
    const b = Math.floor(Script.indexAt(model, Math.max(u0, u1)));
    let n = 0;
    for (let i = a; i < b && n < 3; i++) if (model.tokens[i] && model.tokens[i].spoken && !model.tokens[i].cue) n++;
    return n;
  }

  /**
   * How far the reader may be projected from u: to the end of the sentence
   * they are in. If the word they last said ENDED a sentence — u then sits at
   * the start of the next one, possibly past a heading — the answer is u
   * itself: they are at a full stop, and nothing past it is assumed.
   */
  function projectionLimit(u) {
    let lo = 0, hi = sentenceEnds.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sentenceEnds[m] < u - 1e-9) lo = m + 1; else hi = m; }
    const prev = lo > 0 ? sentenceEnds[lo - 1] : -Infinity;
    if (prev > -Infinity && spokenBetween(prev, u) === 0) return u;
    return lo < sentenceEnds.length ? sentenceEnds[lo] : Infinity;
  }

  /*
   * The projection never crosses a full stop. Readers nearly always pause at
   * one, and a projection that sails through it is exactly what ran the
   * scroll six words into the next paragraph on the first real-recognizer
   * test (a fast TTS read, 2026-12-21). The next sentence starts moving when
   * the recognizer reports a word of it, which it does within a few hundred
   * milliseconds of the reader starting.
   */
  function readerAt(t) {
    const age = t - fix.at;
    const speaking = fix.at > 0 && fix.state === 'tracking' && age < silenceMs();
    if (!speaking) return { u: fix.u, speaking: false, limit: fix.u };
    const ahead = pace * Math.min(age + F_LATENCY_MS, extrapMs() + F_LATENCY_MS) / 1000;
    const limit = projectionLimit(fix.u);
    // `moving` is whether the target itself is still advancing. At the limit
    // it is not, and feeding the reader's pace forward any longer would carry
    // the scroll pace/F_KP past it before the pull cancelled it — three words
    // at a fast read.
    return { u: Math.min(fix.u + ahead, limit), speaking: true, limit };
  }

  function followTick(t) {
    // An eased jump owns the clock until it lands; a rate change now would
    // rebase it and cut the ease short.
    if (Clock.isEasing()) return;
    const r = readerAt(t);
    const target = r.speaking ? r.u + F_LEAD : r.u;
    const err = target - Clock.positionAt(t);
    // Talking: their pace, plus a proportional pull toward them. Silent or
    // off-script: the pull alone, so it eases to a stop ON their line rather
    // than braking where it happens to be. Never negative — it never scrolls
    // backwards to meet them; it waits.
    // The reader's pace is fed forward while talking, faded out over the
    // last F_FADE units before the full stop the projection may not cross.
    // Cut off abruptly, it halts the scroll at every full stop; left on, it
    // carries the scroll pace/F_KP past one — three words at a fast read.
    // Faded, the scroll eases toward the stop and is picked up again by the
    // next word the recognizer reports, usually before it gets there.
    const room = r.limit - Clock.positionAt(t);
    const ff = r.speaking ? pace * Math.max(0, Math.min(1, room / F_FADE)) : 0;
    let v = ff + F_KP * err;
    const vmax = Math.max(pace * F_CATCHUP, F_CATCHUP_FLOOR / 60);
    v = Math.max(0, Math.min(vmax, v));
    setVelocity(v * 60, t);
  }

  function measurePace(t, u) {
    // A silence breaks the window: the pace is how fast they READ, and a gap
    // between sentences would otherwise drag it down for the next three seconds.
    if (paceFixes.length && t - paceFixes[paceFixes.length - 1].t > F_SILENCE_MS) paceFixes = [];
    paceFixes.push({ t, u });
    while (paceFixes.length > 2 && t - paceFixes[0].t > F_PACE_WINDOW_MS) paceFixes.shift();
    const a = paceFixes[0], span = t - a.t;
    if (span < 800) return;
    const inst = (u - a.u) / (span / 1000) * 60;
    if (!(inst > 0)) return;
    const w = Math.max(F_PACE_MIN, Math.min(F_PACE_MAX, inst)) / 60;
    pace += 0.4 * (w - pace);
  }

  return {
    /* ── wiring ─────────────────────────────────────────────────────────── */

    attach(scriptModel) {
      model = scriptModel;
      mode = 'paused';
      holder = null;
      rateTrim = 1;
      streak = 0;

      beats = [];
      parks = [];
      if (model) {
        for (const cue of model.cues) {
          if (cue.kind === 'PAUSE' && cue.seconds > 0) {
            beats.push({ u: Script.unitsAt(model, cue.at), ms: cue.seconds * 1000 });
          }
        }
        // Park where the speaker changes hands. Not before the first speech:
        // you start reading, you do not wait to be told to.
        let prev = null;
        for (const b of model.blocks) {
          if (b.type !== 'speech') continue;
          if (prev !== null && b.speaker !== prev) parks.push(Script.unitsAt(model, b.first));
          prev = b.speaker;
        }
        beats.sort((a, b) => a.u - b.u);
        parks.sort((a, b) => a - b);
      }
      sentenceEnds = [];
      if (model) {
        model.tokens.forEach((tok, i) => {
          const next = model.tokens[i + 1];
          const endsBlock = !next || next.b !== tok.b;
          if (tok.spoken && !tok.cue && (/[.?!…]["”’)\]]*$/.test(tok.t) || endsBlock)) {
            sentenceEnds.push(Script.unitsAt(model, i + 1));
          }
        });
      }
      cursorBeat = 0;
      cursorPark = 0;
      releaseAt = 0;

      Clock.reset(now(), cruiseWpm);
      anchorFollow(0);
      pace = cruiseWpm / 60;
      notify();
    },

    /* ── follow mode ────────────────────────────────────────────────────── */

    /**
     * Voice leads. While on, the cruise clock is not used to move the script;
     * the reader is. [PAUSE n] beats and speaker parking are switched off,
     * because both exist only because a clock cannot hear: a pause is the
     * reader pausing, and a handover is the next voice starting.
     */
    setFollow(on, t) {
      t = t == null ? now() : t;
      const was = follow;
      follow = !!on;
      if (follow === was) return;
      anchorFollow(this.positionAt(t));
      pace = cruiseWpm / 60;
      if (!follow) {
        rateTrim = 1;
        applyRate(t);
        if (mode === 'playing' && !Clock.isRunning()) Clock.play(t);
        resyncStops(this.positionAt(t));
      }
      notify();
    },
    isFollowing() { return follow; },

    /**
     * Where the reader is, as the aligner sees it:
     *   { state: 'tracking'|'offscript'|'lost', u, jumped, held }
     *
     * The aligner is the gatekeeper — it has already refused stray matches
     * and demanded a run of words before reporting a jump — so a tracking
     * result is taken as the reader's position. An off-script or lost result
     * moves nothing; it only tells the scroll to stop pulling.
     */
    hear(r, t) {
      t = t == null ? now() : t;
      if (!follow || !model || !r) return 'ignored';
      if (holder || mode !== 'playing') return 'ignored';

      if (r.state !== 'tracking' || r.held || r.u == null) {
        if (fix.state === 'tracking') { fix = { u: fix.u, at: fix.at, state: r.state || 'offscript' }; notify(); }
        return 'held';
      }

      const u = clamp(r.u);
      const pos = this.positionAt(t);
      // A stage direction, heading or cue between the scroll and the reader is
      // read silently and skipped by the voice. Crawling across it would leave
      // the scroll behind for seconds, so it is crossed the way a skip is.
      const acrossSilentText = u - pos > F_LEAD + 3 && spokenBetween(pos, u) <= 1;
      if ((r.jumped && Math.abs(u - pos) > F_LEAD + 3) || acrossSilentText) {
        // A skip or a retake. Slide there; the script keeps moving through the
        // correction instead of cutting. Backwards is allowed here, unlike the
        // advisory path, because the aligner demanded a run of words to say so.
        if (!Clock.isRunning()) Clock.play(t);
        Clock.setWpm(Math.max(pace * 60, F_STOP_WPM + 1), t);
        const ms = Math.min(F_JUMP_MS_MAX, Math.max(F_JUMP_MS, Math.abs(u - pos) * F_JUMP_MS_PER_UNIT));
        Clock.easeTo(u, t, ms);
        paceFixes = [];
        fix = { u, at: t, state: 'tracking' };
        notify();
        return 'jump';
      }

      if (fix.state === 'tracking' && fix.at > 0) {
        const gap = t - fix.at;
        if (gap > 0 && gap < 3000) gapEma = gapEma ? gapEma + 0.3 * (gap - gapEma) : gap;
      }
      measurePace(t, u);
      const wasTracking = fix.state === 'tracking';
      fix = { u, at: t, state: 'tracking' };
      if (!wasTracking) notify();
      return 'follow';
    },

    /** What the reader looks like to the scroll, for the HUD. */
    followState(t) {
      if (!follow) return 'off';
      t = t == null ? now() : t;
      if (fix.state === 'offscript' || fix.state === 'lost') return fix.state;
      return readerAt(t).speaking ? 'following' : 'waiting';
    },
    readerPace() { return pace * 60; },

    /** Called after every tier-1 move, so the listener can re-centre. */
    onSeek(fn) { seekListeners.push(fn); },

    /** Speaker parking on or off. Only ever fires on scripts with speakers. */
    setPark(on) { parkEnabled = !!on; },
    parkEnabled() { return parkEnabled; },
    parkCount() { return parks.length; },
    beatCount() { return beats.length; },

    /** Waiting at a scheduled stop, rather than paused by a person. */
    isWaiting() { return mode === 'beat' || mode === 'parked'; },

    onChange(fn) { listeners.push(fn); },

    /* ── reads (the renderer pulls these; no callbacks in the hot path) ─── */

    positionAt(t) { return clamp(Clock.positionAt(t)); },
    position() { return this.positionAt(now()); },
    indexAt(t) { return model ? Script.indexAt(model, this.positionAt(t)) : 0; },
    index() { return this.indexAt(now()); },

    progress() {
      const max = total();
      return max > 0 ? this.position() / max : 0;
    },

    remainingSeconds() {
      const max = total();
      if (!max || !cruiseWpm) return 0;
      return Math.max(0, (max - this.position()) / cruiseWpm) * 60;
    },

    mode() { return mode; },
    isPlaying() { return mode === 'playing'; },
    cruiseWpm() { return cruiseWpm; },
    rateTrim() { return rateTrim; },
    effectiveWpm() { return follow ? (mode === 'playing' ? followWpm : 0) : cruiseWpm * rateTrim; },

    state() {
      return {
        mode, holder, cruiseWpm, rateTrim,
        effectiveWpm: this.effectiveWpm(),
        follow: this.followState(),
        u: this.position(),
        progress: this.progress(),
        remaining: this.remainingSeconds(),
      };
    },

    /* ── tier 1: the user ───────────────────────────────────────────────── */

    play(t) {
      t = t == null ? now() : t;
      if (mode === 'playing' || !model) return;
      if (mode === 'ended' && this.positionAt(t) >= total()) {
        Clock.seek(0, t);
        resyncStops(0);
      }
      rateTrim = 1;
      applyRate(t);
      Clock.play(t);
      mode = 'playing';
      if (follow) { anchorFollow(this.positionAt(t)); setVelocity(0, t); }
      notify();
    },

    pause(t) {
      t = t == null ? now() : t;
      if (mode !== 'playing' && !this.isWaiting()) return;
      Clock.pause(t);
      mode = 'paused';
      notify();
    },

    toggle(t) {
      // At a scheduled stop the obvious button means "go", not "pause".
      if (this.isWaiting()) { this.play(t); return; }
      if (mode === 'playing') this.pause(t); else this.play(t);
    },

    /** The dial. Persisted. Voice must never write this. */
    setCruiseWpm(v, t) {
      t = t == null ? now() : t;
      if (!(v > 0)) return;
      cruiseWpm = v;
      applyRate(t);       // rebases -> no jump
      notify();
    },

    /**
     * @param {number} u  target, in weighted units
     * @param {object} opts  { ease: ms }
     */
    seek(u, opts, t) {
      t = t == null ? now() : t;
      const target = clamp(u);
      const ease = opts && opts.ease;
      rateTrim = 1;
      streak = 0;
      applyRate(t);
      if (ease > 0) Clock.easeTo(target, t, ease); else Clock.seek(target, t);
      resyncStops(target);
      if (mode === 'ended' && target < total()) mode = 'paused';
      if (this.isWaiting()) mode = 'paused';
      if (follow) anchorFollow(target);
      emitSeek(target);
      notify();
    },

    /**
     * Move by `delta` tokens. Snapping to the start of the line means a rewind
     * lands you at a line start, which is where you can actually resume reading
     * from — dropping you mid-line is disorienting on camera.
     */
    seekTokens(delta, opts, t) {
      t = t == null ? now() : t;
      if (!model) return;
      const i = Script.indexAt(model, this.positionAt(t));
      let j = Math.max(0, Math.min(model.tokens.length, Math.round(i) + delta));
      if (!opts || opts.snap !== false) j = Layout.lineStartOf(j);
      this.seek(Script.unitsAt(model, j), { ease: (opts && opts.ease != null) ? opts.ease : 220 }, t);
    },

    /**
     * Music-player rule: a "previous" more than a beat into the current block
     * restarts that block, otherwise it goes to the one before.
     */
    seekBlock(dir, t) {
      t = t == null ? now() : t;
      if (!model || !model.blocks.length) return;

      const u = this.positionAt(t);
      const i = Math.max(0, Math.min(model.tokens.length - 1, Math.round(Script.indexAt(model, u))));
      const tok = model.tokens[i];
      if (!tok) return;

      let b = tok.b;
      if (dir < 0) {
        const oneSecond = cruiseWpm / 60;
        const intoBlock = u - Script.unitsAt(model, model.blocks[b].first);
        if (intoBlock <= oneSecond && b > 0) b -= 1;
      } else {
        b = Math.min(model.blocks.length - 1, b + 1);
      }
      this.seek(Script.unitsAt(model, model.blocks[b].first), { ease: 260 }, t);
    },

    restart(t) { this.seek(0, { ease: 0 }, t); },

    /* ── tier 1: continuous grab (drag, wheel) ──────────────────────────── */

    grab(sourceId, t) {
      t = t == null ? now() : t;
      if (holder) return;
      holder = sourceId || 'user';
      resumeAfterHold = (mode === 'playing');
      if (mode === 'playing') { Clock.pause(t); mode = 'held'; }
      streak = 0;
      notify();
    },

    /** Positive dy scrolls the text down, i.e. moves backward in the script. */
    dragBy(dyPixels, t) {
      t = t == null ? now() : t;
      if (!holder || !model) return;
      const i = Script.indexAt(model, this.positionAt(t));
      const y = Layout.yAt(i) - dyPixels;
      const target = clamp(Script.unitsAt(model, Layout.wAt(y)));
      Clock.seek(target, t);
      resyncStops(target);
    },

    release(sourceId, t) {
      t = t == null ? now() : t;
      if (holder && sourceId && holder !== sourceId) return;
      holder = null;
      if (follow) { anchorFollow(this.positionAt(t)); emitSeek(this.positionAt(t)); }
      if (resumeAfterHold) { Clock.play(t); mode = 'playing'; if (follow) setVelocity(0, t); }
      else if (mode === 'held') mode = 'paused';
      resumeAfterHold = false;
      notify();
    },

    /* ── tier 2: voice, advisory only ───────────────────────────────────── */

    /**
     * @param {object} s  { u, confidence, at }  u in weighted units
     *
     * Never sets a position for small errors — it trims the rate, and because
     * that rebases, the correction is invisible. Only a large, confident and
     * *sustained* disagreement is allowed to move anything, and even then it
     * eases rather than cutting.
     */
    suggest(s) {
      if (!model || !s || follow) return 'ignored';
      const t = s.at == null ? now() : s.at;

      // Tier 1 outranks this unconditionally.
      if (holder || mode !== 'playing') { streak = 0; return 'ignored'; }
      if (!(s.confidence >= V_MIN_CONF)) { streak = 0; return 'ignored'; }

      // Positive error: the reader is further along than the prompter, i.e. the
      // prompter is LAGGING. Negative: the prompter has run out AHEAD of the
      // reader, which is the unusable case.
      const err = s.u - this.positionAt(t);

      if (Math.abs(err) < V_DEADBAND) { streak = 0; return 'deadband'; }

      // A negative error ALWAYS trims, however large. It must never fall
      // through to the snap branch below, because that branch refuses to move
      // backwards — which would leave a runaway prompter accelerating away from
      // the reader with voice doing nothing at all.
      if (err < 0 || Math.abs(err) < V_TRIM_SPAN) {
        streak = 0;
        // Asymmetric on purpose: brake hard, accelerate gently. Lagging
        // slightly behind the reader is comfortable; running ahead is not.
        const k = err > 0 ? V_TRIM_UP : V_TRIM_DOWN;
        const want = 1 + k * err / V_TRIM_SCALE;
        rateTrim = Math.max(V_TRIM_MIN, Math.min(V_TRIM_MAX, want));
        applyRate(t);
        notify();
        return 'trim';
      }

      // Large and positive — the presenter probably jumped. Move only on
      // sustained high-confidence agreement, and even then, ease.
      if (s.confidence < V_SNAP_CONF) { streak = 0; return 'ignored'; }
      if (++streak < V_SNAP_STREAK) return 'pending';

      streak = 0;
      rateTrim = 1;
      applyRate(t);
      Clock.easeTo(clamp(s.u), t, 400);
      notify();
      return 'snap';
    },

    /* ── frame hook ─────────────────────────────────────────────────────── */

    /**
     * Called once per frame before anything reads the position.
     *
     * This is where [PAUSE n] and speaker parking are enforced. Both work by
     * stopping the clock exactly on the stop's position rather than wherever
     * the frame happened to land — otherwise the script would creep forward by
     * up to a frame's worth of words at every beat.
     */
    tick(t) {
      Clock.tick(t);

      if (mode === 'beat') {
        if (t >= releaseAt) { Clock.play(t); mode = 'playing'; notify(); }
        return;
      }
      if (mode !== 'playing') return;

      if (follow) {
        followTick(t);
        if (total() > 0 && Clock.positionAt(t) >= total()) {
          Clock.pause(t); Clock.seek(total(), t); mode = 'ended'; notify();
        }
        return;
      }

      const u = Clock.positionAt(t);

      if (cursorBeat < beats.length && beats[cursorBeat].u <= u) {
        const b = beats[cursorBeat++];
        Clock.seek(b.u, t);
        Clock.pause(t);
        releaseAt = t + b.ms;
        mode = 'beat';
        notify();
        return;
      }

      if (parkEnabled && cursorPark < parks.length && parks[cursorPark] <= u) {
        const at = parks[cursorPark++];
        Clock.seek(at, t);
        Clock.pause(t);
        mode = 'parked';
        notify();
        return;
      }

      if (total() > 0 && u >= total()) {
        Clock.pause(t);
        Clock.seek(total(), t);
        mode = 'ended';
        notify();
      }
    },

    /** Test seam. */
    reset(wpm) {
      model = null; mode = 'paused'; holder = null;
      cruiseWpm = wpm > 0 ? wpm : 135; rateTrim = 1; streak = 0;
      resumeAfterHold = false;
      beats = []; parks = []; cursorBeat = 0; cursorPark = 0;
      releaseAt = 0; parkEnabled = true;
      listeners.length = 0; seekListeners.length = 0;
      follow = false; fix = { u: 0, at: 0, state: 'waiting' };
      pace = cruiseWpm / 60; paceFixes = []; followWpm = 0; gapEma = 0;
    },
  };
})();

if (typeof module !== 'undefined') {
  module.exports = {
    Transport,
    V_MIN_CONF, V_SNAP_CONF, V_DEADBAND, V_TRIM_SPAN, V_TRIM_SCALE,
    V_TRIM_UP, V_TRIM_DOWN, V_SNAP_STREAK, V_TRIM_MIN, V_TRIM_MAX,
    F_LEAD, F_SILENCE_MS, F_JUMP_MS,
  };
}
if (typeof window !== 'undefined') window.Transport = Transport;
