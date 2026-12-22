/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — keyboard and presenter remotes

   Presenter remotes are HID keyboards. There is no device integration here and
   there should never be one: a remote sends keystrokes, so it is handled by the
   same dispatch table as the keyboard, and bind-capture covers anything whose
   keystrokes we did not guess.

   That also means TWO remotes work with no code at all — both enumerate as
   keyboards, and the browser serialises the events. Either person in a
   two-hander can hold one.

   Four details here are load-bearing:

   · Repeat is allowed for continuous actions and blocked for discrete ones.
     Signal 10 suppresses e.repeat globally, which is right for a buzzer and
     wrong here: holding an arrow to wind the speed up is exactly what you want,
     while a leaned-on button must not toggle play forty times a second.

   · preventDefault fires only on BOUND keys, so Ctrl+R still reloads and F12
     still opens devtools.

   · Bare Escape does not exit. Presenter remotes send Escape for "end show",
     and losing the prompter mid-take because a thumb brushed a button is
     unacceptable. Single Escape pauses; a second within DOUBLE_MS exits.

   · Bind-capture outranks everything, including a focused text field, because
     the entire point is to catch whatever the device emits. An air mouse also
     moves the pointer, which is harmless — pointer motion is not a keydown.
   ───────────────────────────────────────────────────────────────────────────── */

const DOUBLE_MS = 600;

/** Actions a key can be bound to. The label is what the settings screen shows. */
const ACTIONS = [
  { id: 'toggle', label: 'Play / pause', repeat: false },
  { id: 'forward', label: 'Skip forward', repeat: true },
  { id: 'back', label: 'Skip back', repeat: true },
  { id: 'nextBlock', label: 'Next paragraph', repeat: false },
  { id: 'prevBlock', label: 'Previous paragraph', repeat: false },
  { id: 'faster', label: 'Faster', repeat: true },
  { id: 'slower', label: 'Slower', repeat: true },
  { id: 'bigger', label: 'Bigger text', repeat: true },
  { id: 'smaller', label: 'Smaller text', repeat: true },
  { id: 'restart', label: 'Restart', repeat: false },
  { id: 'slate', label: 'Sync tones (slate)', repeat: false },
  { id: 'mirror', label: 'Mirror', repeat: false },
  { id: 'voice', label: 'Follow my voice on / off', repeat: false },
  { id: 'fullscreen', label: 'Fullscreen', repeat: false },
  { id: 'exit', label: 'Pause (twice to exit)', repeat: false },
];

/**
 * Built-in map. Covers the keyboard plus what cheap presenters actually emit:
 * PageDown/PageUp for next/prev, F5 for "start", and b or . for "blank screen"
 * — which is the button most naturally used as play/pause.
 */
const DEFAULT_KEYMAP = {
  'Space': 'toggle',
  'b': 'toggle',            // presenter blank-screen button
  '.': 'toggle',            // ditto, on other models
  'F5': 'toggle',           // presenter "start presentation"
  'ArrowRight': 'forward',
  'ArrowLeft': 'back',
  'PageDown': 'nextBlock',
  'PageUp': 'prevBlock',
  'ArrowUp': 'faster',
  'ArrowDown': 'slower',
  '+': 'bigger',
  '=': 'bigger',
  '-': 'smaller',
  'r': 'restart',
  's': 'slate',
  'm': 'mirror',
  'v': 'voice',
  'f': 'fullscreen',
  'Escape': 'exit',
};

const Keys = (function () {
  let keymap = Object.assign({}, DEFAULT_KEYMAP);
  let handlers = {};
  let enabled = () => false;
  let binding = null;          // { action, done }
  let lastExit = 0;
  const detachers = [];

  const repeatable = {};
  for (const a of ACTIONS) repeatable[a.id] = a.repeat;

  /**
   * Numpad keys are distinguished by e.code, because a presenter wired to the
   * numpad must not collide with the number row.
   */
  function normalize(e) {
    if (e.code && e.code.indexOf('Numpad') === 0) return e.code;
    const k = e.key;
    if (k === ' ' || k === 'Spacebar') return 'Space';
    if (k === 'Esc') return 'Escape';
    return k.length === 1 ? k.toLowerCase() : k;
  }

  function isTypingTarget(t) {
    if (!t) return false;
    const tag = t.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable;
  }

  function onKeyDown(e) {
    // Bind-capture wins over everything, including a focused field.
    if (binding) {
      e.preventDefault();
      e.stopPropagation();
      const key = normalize(e);
      const b = binding;
      binding = null;
      if (key === 'Escape') { b.done(null); return; }
      // A key may only drive one action; take it from whoever had it.
      for (const k of Object.keys(keymap)) if (k === key) delete keymap[k];
      keymap[key] = b.action;
      b.done(key);
      return;
    }

    if (e.ctrlKey || e.altKey || e.metaKey) return;   // leave browser combos alone
    if (isTypingTarget(e.target)) return;
    if (!enabled()) return;

    const key = normalize(e);
    const action = keymap[key];
    if (!action) return;                              // never swallow unbound keys

    if (e.repeat && !repeatable[action]) { e.preventDefault(); return; }

    e.preventDefault();

    if (action === 'exit') {
      const now = Date.now();
      // The lower bound matters: Date.now() can jump backwards (an NTP
      // correction, someone changing the clock), and a negative delta would
      // otherwise read as a double-press and drop you out of the prompter
      // on a single Escape.
      const since = now - lastExit;
      const isDouble = since >= 0 && since < DOUBLE_MS;
      lastExit = now;
      fire(isDouble ? 'exit' : 'pause');
      return;
    }
    fire(action);
  }

  function fire(action) {
    const fn = handlers[action];
    if (fn) fn();
  }

  return {
    ACTIONS,
    DEFAULT_KEYMAP,
    DOUBLE_MS,
    normalize,

    /**
     * @param {object} opts
     *   handlers  { actionId: fn }; also `pause`, fired by a single Escape
     *   enabled   () => boolean — dispatch only while prompting
     */
    init(opts) {
      handlers = opts.handlers || {};
      enabled = opts.enabled || (() => true);
      lastExit = 0;
    },

    attachTo(win) {
      win.addEventListener('keydown', onKeyDown);
      const off = () => win.removeEventListener('keydown', onKeyDown);
      detachers.push(off);
      return off;
    },

    detachAll() { while (detachers.length) detachers.pop()(); },

    /* ── Bindings ───────────────────────────────────────────────────────── */

    keymap() { return Object.assign({}, keymap); },

    setKeymap(m) {
      keymap = (m && typeof m === 'object' && Object.keys(m).length)
        ? Object.assign({}, m)
        : Object.assign({}, DEFAULT_KEYMAP);
    },

    resetKeymap() { keymap = Object.assign({}, DEFAULT_KEYMAP); },

    /** Keys currently bound to an action, for the settings screen. */
    keysFor(action) {
      return Object.keys(keymap).filter(k => keymap[k] === action);
    },

    /** Begin capture. `done(key|null)` fires on the next keystroke. */
    beginBind(action, done) {
      binding = { action, done: done || function () {} };
    },

    cancelBind() {
      if (!binding) return false;
      const b = binding;
      binding = null;
      b.done(null);
      return true;
    },

    isBinding() { return binding !== null; },

    /** Test seam. */
    _handle(e) { onKeyDown(e); },
  };
})();

if (typeof module !== 'undefined') {
  module.exports = { Keys, ACTIONS, DEFAULT_KEYMAP, DOUBLE_MS };
}
if (typeof window !== 'undefined') window.Keys = Keys;
