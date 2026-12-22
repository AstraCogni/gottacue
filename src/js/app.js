/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — wiring

   Screen switching, fullscreen, the wake lock, cursor hiding, and the bridge
   between the key dispatch table and the transport.
   ───────────────────────────────────────────────────────────────────────────── */

const CURSOR_IDLE_MS = 2000;

(function () {
  let wakeLock = null;
  let el = {};
  let cursorTimer = null;
  let voice = null;              // the listening controller, while following
  let voiceState = '';           // the recognizer's last status
  let voiceDetail = '';

  function $(id) { return document.getElementById(id); }

  /* ── Fullscreen. Takes a doc, so a second window could use the same code. ─ */

  function fsElement(doc) {
    return doc.fullscreenElement || doc.webkitFullscreenElement || null;
  }

  function toggleFullscreen(doc) {
    if (fsElement(doc)) {
      const exit = doc.exitFullscreen || doc.webkitExitFullscreen;
      if (exit) exit.call(doc);
      return;
    }
    const target = doc.documentElement;
    const req = target.requestFullscreen || target.webkitRequestFullscreen;
    if (!req) return;
    const p = req.call(target);
    if (p && p.catch) p.catch(() => { /* refused — F11 still works */ });
  }

  /* ── Wake lock. A work laptop will dim mid-take otherwise. ──────────────── */

  async function acquireWake() {
    if (!navigator.wakeLock) { warn('screen may sleep — no wake lock in this browser'); return; }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) {
      warn('screen may sleep — wake lock refused');
    }
  }

  function releaseWake() {
    if (wakeLock) { try { wakeLock.release(); } catch (e) { /* already gone */ } }
    wakeLock = null;
  }

  function warn(msg) {
    el.warn.textContent = msg || '';
    el.warn.hidden = !msg;
  }

  /* ── Cursor ─────────────────────────────────────────────────────────────── */

  function nudgeCursor() {
    el.stage.classList.remove('hide-cursor');
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      if (isPrompting()) el.stage.classList.add('hide-cursor');
    }, CURSOR_IDLE_MS);
  }

  /* ── Screens ────────────────────────────────────────────────────────────── */

  function show(which) {
    for (const s of [el.edit, el.settings, el.help, el.prompt]) s.classList.remove('active');
    which.classList.add('active');
  }

  function isPrompting() { return el.prompt.classList.contains('active'); }

  function startPrompting() {
    const model = Editor.reparse();
    if (!model.tokens.length) return;

    const prefs = Settings.prefs();
    show(el.prompt);

    Transport.attach(model);
    Transport.setPark(prefs.park);
    Transport.setCruiseWpm(Editor.settings().wpm);
    Transport.setFollow(false);
    if (prefs.voice !== 'off') startVoice(model, prefs.voice);
    Editor.applyToRenderer();
    Renderer.load(model);
    Renderer.setSpeakers(model.speakers);
    Renderer.setMirror(prefs.mirror);
    Renderer.start();

    toggleFullscreen(document);
    acquireWake();
    nudgeCursor();

    Editor.showHeight(Layout.contentHeight(), Layout.isTall());
    warn('');
    paintHud();

    runLeader(prefs);
  }

  /**
   * Slate, then countdown, then roll.
   *
   * The order is the whole point: the sync tones have to land inside the
   * recording, and the countdown is your run-up after they have. If audio is
   * blocked we say so and carry on rather than stalling the take — but we do
   * say so, because a slate you believed happened and did not is worse than
   * never having tried.
   */
  function runLeader(prefs) {
    const thenCountdown = () => {
      paintHud();
      Countdown.start(prefs.countdown, prefs.beep, () => {
        if (voice) voice.rearm();   // the tones are over; judge the engine from here
        Transport.play();
        paintHud();
      });
    };

    if (!prefs.slateOnStart) { thenCountdown(); return; }

    Slate.run({ count: prefs.slate, flash: prefs.slateFlash, tone: prefs.slateTone }, (plan) => {
      if (!plan) warn('no sync tones — ' + (Slate.status() || 'audio unavailable'));
      thenCountdown();
    });
    paintHud();
  }

  /* ── Voice follow ───────────────────────────────────────────────────────── */

  function startVoice(model, engine) {
    stopVoice();
    voiceState = 'starting'; voiceDetail = '';
    voice = Voice.start({
      model,
      engine: engine === 'cloud' ? 'cloud' : 'local',
      at: Transport.index(),
      onResult: r => {
        const v = Transport.hear(r);
        Voice.note({ k: 'align', i: r.index, state: r.state, v, at: +Transport.index().toFixed(1) });
      },
      onStatus: (s, d) => {
        voiceState = s; voiceDetail = d;
        // Losing the voice mid-take must never turn into the script running
        // off at the dial speed on its own: stop, and say why.
        if (s === 'failed') {
          voice = null;
          Transport.pause();
          Transport.setFollow(false);
          warn('voice stopped — ' + (d || 'recognizer failed') + '. Space scrolls at the set speed');
        }
        paintHud();
      },
    });
    if (voice) Transport.setFollow(true);
  }

  function stopVoice() {
    if (voice) voice.stop();
    voice = null;
    voiceState = '';
    Transport.setFollow(false);
  }

  function stopPrompting() {
    stopVoice();
    Slate.cancel();
    Countdown.cancel();
    Transport.pause();
    Renderer.stop();
    releaseWake();
    clearTimeout(cursorTimer);
    el.stage.classList.remove('hide-cursor');
    if (fsElement(document)) toggleFullscreen(document);
    show(el.edit);
  }

  /* ── HUD ────────────────────────────────────────────────────────────────── */

  let lastPosNote = 0;
  function paintHud() {
    const s = Transport.state();
    // For the voice log: where the scroll is, four times a second.
    if (voice) {
      const t = performance.now();
      if (t - lastPosNote >= 250) { lastPosNote = t; Voice.note({ k: 'pos', at: +Transport.index().toFixed(1), mode: s.mode, follow: s.follow }); }
    }
    el.state.textContent = Slate.isRunning() ? 'slating'
                         : Countdown.isRunning() ? 'ready'
                         : s.mode === 'beat' ? 'holding'
                         : s.mode;

    // A stop the script chose is not the same as one a person chose, and from
    // across a room you need to know which — one clears itself, the other is
    // waiting for you.
    const parked = s.mode === 'parked';
    // A pause by hand gets the same prompt. On a phone, a scroll waiting for
    // the reader looks stuck; tapping it to "make it go" pauses it instead,
    // and without this nothing on screen says so (a phone take: 7 s).
    const paused = s.mode === 'paused' && !Slate.isRunning() && !Countdown.isRunning() && s.remaining > 0;
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const go = touch ? 'tap to go' : 'press to go';
    const label = parked ? '\u25b8  ' + go : '\u25b8  paused \u2014 ' + go;
    if ((parked || paused) && (el.waiting.hidden || el.waiting.textContent !== label)) {
      el.waiting.textContent = label;
      el.waiting.style.top = Renderer.eyePx() + 'px';   // CSS lifts it clear
    }
    el.waiting.hidden = !(parked || paused);
    el.stage.classList.toggle('parked', parked);
    // Following, the scroll's own speed drops to nothing at every breath;
    // what is worth showing is the reader's pace.
    el.wpm.textContent = s.follow && s.follow !== 'off'
      ? `you: ${Math.round(Transport.readerPace())} wpm`
      : `${Math.round(s.effectiveWpm)} wpm`;
    paintVoiceHud(s);
    el.left.textContent = Editor.mmss(s.remaining) + ' left';
    el.mirror.hidden = !Renderer.isMirrored();
  }

  const FOLLOW_LABEL = {
    following: '\u25cf following you',
    waiting: '\u25cb listening',
    offscript: '\u25cb off script \u2014 holding your place',
    lost: '\u25cb off script \u2014 read any line',
  };

  function paintVoiceHud(s) {
    if (!voice && !voiceState) { el.voice.hidden = true; return; }
    el.voice.hidden = false;
    let text;
    if (voiceState === 'starting') text = '\u25cb starting the microphone\u2026';
    // A quiet session restart after a silence is routine and should not
    // flicker on screen; one that follows an error is worth showing.
    else if (voiceState === 'restarting' && voiceDetail) text = '\u25cb reconnecting\u2026';
    else if (voiceState === 'failed') text = 'voice off';
    else text = FOLLOW_LABEL[s.follow] || '\u25cb listening';
    el.voice.textContent = text;
    el.voice.dataset.state = s.follow || voiceState;
  }

  /* ── Actions the keys drive ─────────────────────────────────────────────── */

  function bumpWpm(d) {
    const S = Editor.settings();
    S.wpm = Math.max(60, Math.min(300, S.wpm + d));
    $('in-wpm').value = S.wpm;
    $('out-wpm').textContent = S.wpm + ' wpm';
    Transport.setCruiseWpm(S.wpm);
    paintHud();
  }

  function bumpFont(d) {
    const S = Editor.settings();
    S.font = Math.max(20, Math.min(160, S.font + d));
    $('in-font').value = S.font;
    $('out-font').textContent = S.font + 'px';
    Renderer.setFontSize(S.font);
  }

  const handlers = {
    toggle() {
      // While the leader is running, the obvious button should abort it.
      if (Slate.cancel() || Countdown.cancel()) { paintHud(); return; }
      Transport.toggle();
      paintHud();
    },
    // At a speaker change, "next" means "I am ready" — not "skip ahead".
    forward() { if (Transport.isWaiting()) { Transport.play(); paintHud(); return; } Transport.seekTokens(+15); },
    back() { Transport.seekTokens(-15); },
    nextBlock() { if (Transport.isWaiting()) { Transport.play(); paintHud(); return; } Transport.seekBlock(+1); },
    prevBlock() { Transport.seekBlock(-1); },
    faster() { bumpWpm(+5); },
    slower() { bumpWpm(-5); },
    bigger() { bumpFont(+4); },
    smaller() { bumpFont(-4); },
    restart() { Transport.restart(); paintHud(); },
    /**
     * The re-take. Slate, count in, and roll again — the same leader PROMPT
     * plays, available at any moment without leaving the prompter.
     *
     * It resumes from where you are rather than the top, because a re-take
     * normally picks up where you fluffed. R still goes back to the beginning.
     */
    slate() {
      if (Slate.cancel() || Countdown.cancel()) { paintHud(); return; }
      Transport.pause();
      const prefs = Settings.prefs();
      runLeader(Object.assign({}, prefs, { slateOnStart: true }));
    },
    mirror() { Renderer.setMirror(!Renderer.isMirrored()); paintHud(); },
    /** Voice follow on or off, mid-take. Off falls back to the dial speed. */
    voice() {
      if (voice) { stopVoice(); warn(''); }
      else {
        const pref = Settings.prefs().voice;
        startVoice(Editor.model() || Editor.reparse(), pref === 'off' ? 'local' : pref);
      }
      paintHud();
    },
    fullscreen() { toggleFullscreen(document); },
    pause() { Countdown.cancel(); Transport.pause(); paintHud(); },
    exit() { stopPrompting(); },
  };

  /* ── Touch (and mouse) on the script ────────────────────────────────────── */

  let noteTimer = null;
  /** A message that clears itself: feedback for a gesture, not a warning. */
  function note(msg) {
    warn(msg);
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { if (el.warn.textContent === msg) warn(''); }, 1800);
  }

  function attachGestures(vp) {
    const g = Gestures.create({
      onTap: () => handlers.toggle(),
      onDragStart: () => Transport.grab('touch'),
      onDrag: dy => Transport.dragBy(dy),
      onDragEnd: () => { Transport.release('touch'); paintHud(); },
      onSpeed: step => {
        // While voice leads, the reader sets the pace; a speed swipe would
        // change nothing on screen, so say why instead of doing nothing.
        const s = Transport.state();
        if (s.follow && s.follow !== 'off') { note('following your voice — you set the speed'); return; }
        bumpWpm(step * 5);
        note(`${Editor.settings().wpm} wpm`);
      },
      onPinch: step => { bumpFont(step * 2); note(`${Editor.settings().font}px`); },
    });
    vp.addEventListener('pointerdown', ev => {
      nudgeCursor();
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      try { vp.setPointerCapture(ev.pointerId); } catch (e) { /* not capturable */ }
      g.down(ev.pointerId, ev.clientX, ev.clientY, ev.timeStamp);
    });
    vp.addEventListener('pointermove', ev => { nudgeCursor(); g.move(ev.pointerId, ev.clientX, ev.clientY); });
    vp.addEventListener('pointerup', ev => g.up(ev.pointerId, ev.clientX, ev.clientY, ev.timeStamp));
    vp.addEventListener('pointercancel', ev => g.cancel(ev.pointerId));
  }

  /* ── Boot ───────────────────────────────────────────────────────────────── */

  function init() {
    el = {
      edit: $('screen-edit'), settings: $('screen-settings'),
      help: $('screen-help'), prompt: $('screen-prompt'),
      stage: $('stage'),
      state: $('hud-state'), wpm: $('hud-wpm'), left: $('hud-left'),
      warn: $('hud-warn'), mirror: $('hud-mirror'), waiting: $('waiting'),
      voice: $('hud-voice'),
    };

    Renderer.init({
      stage: $('stage'), viewport: $('viewport'), track: $('track'), cue: $('cue'),
    });
    Countdown.init($('countdown'));
    Slate.init($('flash'));

    Help.init();
    Settings.init();     // loads prefs and the keymap; must precede Editor
    Editor.init();

    Renderer.onHudTick(paintHud);
    Transport.onChange(paintHud);
    // Every move by hand re-centres the listening, so the voice never tugs the
    // script back to where the reader was before the person moved it.
    Transport.onSeek(u => {
      const m = Editor.model();
      if (voice && m) voice.reset(Script.indexAt(m, u));
    });

    Keys.init({ handlers, enabled: isPrompting });
    Keys.attachTo(window);

    $('btn-prompt').addEventListener('click', () => {
      // This click is the gesture that unlocks audio; both the slate and the
      // countdown depend on it having happened.
      Countdown.unlock(); Slate.unlock();
      startPrompting();
    });
    $('btn-slate').addEventListener('click', ev => { ev.stopPropagation(); handlers.slate(); });
    $('btn-settings').addEventListener('click', () => show(el.settings));
    $('btn-help').addEventListener('click', () => { Help.show(); show(el.help); });
    $('btn-help-back').addEventListener('click', () => show(el.edit));
    $('btn-settings-back').addEventListener('click', () => show(el.edit));

    $('btn-exit').addEventListener('click', ev => { ev.stopPropagation(); handlers.exit(); });
    attachGestures($('viewport'));

    // Geometry is invalidated by a resize; the position is not, because it
    // lives in the script rather than in pixels.
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (!isPrompting()) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => Renderer.remeasure(), 150);
    });

    // A prompter must not scroll while nobody is looking at it.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && isPrompting()) { Transport.pause(); paintHud(); }
      else if (!document.hidden && isPrompting() && !wakeLock) acquireWake();
    });

    // Binding a key while the window loses focus would strand the UI.
    window.addEventListener('blur', () => { if (Keys.isBinding()) Keys.cancelBind(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
