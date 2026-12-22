/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for key and presenter-remote dispatch.  Run: node test/keys.test.js
 *
 * Driven through the Keys._handle seam with synthetic events, so no DOM is
 * needed. A presenter remote IS a keyboard, so this covers remotes too.
 */

const { Keys, ACTIONS, DEFAULT_KEYMAP, DOUBLE_MS } = require('../src/js/keys.js');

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

/** A synthetic keydown that records whether it was defaultPrevented. */
function ev(key, opts) {
  opts = opts || {};
  return Object.assign({
    key, code: opts.code || '', repeat: false,
    ctrlKey: false, altKey: false, metaKey: false,
    target: { tagName: 'BODY', isContentEditable: false },
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  }, opts);
}

let fired;
function setup(enabled) {
  fired = [];
  Keys.resetKeymap();
  Keys.cancelBind();
  const handlers = {};
  for (const a of ACTIONS) handlers[a.id] = () => fired.push(a.id);
  handlers.pause = () => fired.push('pause');
  Keys.init({ handlers, enabled: () => (enabled === undefined ? true : enabled) });
}

/* ── Normalisation ────────────────────────────────────────────────────────── */

check('normalises space, case and Esc', () => {
  eq(Keys.normalize({ key: ' ' }), 'Space', 'space');
  eq(Keys.normalize({ key: 'Spacebar' }), 'Space', 'legacy space');
  eq(Keys.normalize({ key: 'A' }), 'a', 'uppercase letter');
  eq(Keys.normalize({ key: 'Esc' }), 'Escape', 'legacy escape');
  eq(Keys.normalize({ key: 'PageDown' }), 'PageDown', 'named key');
});

check('numpad keys are distinguished by code', () => {
  // A remote wired to the numpad must not collide with the number row.
  eq(Keys.normalize({ key: '1', code: 'Numpad1' }), 'Numpad1', 'numpad');
  eq(Keys.normalize({ key: '1', code: 'Digit1' }), '1', 'number row');
});

/* ── Dispatch ─────────────────────────────────────────────────────────────── */

check('a bound key fires its action and is swallowed', () => {
  setup();
  const e = ev(' ');
  Keys._handle(e);
  eq(fired, ['toggle'], 'fired');
  ok(e.prevented, 'a bound key must be preventDefaulted');
});

check('an unbound key is left entirely alone', () => {
  setup();
  const e = ev('q');
  Keys._handle(e);
  eq(fired, [], 'fired');
  ok(!e.prevented, 'preventDefault on an unbound key would break Ctrl+R and F12');
});

check('modifier combos are never intercepted', () => {
  setup();
  for (const mod of ['ctrlKey', 'altKey', 'metaKey']) {
    const e = ev('r', { [mod]: true });
    Keys._handle(e);
    ok(!e.prevented, `${mod} combo was swallowed`);
  }
  eq(fired, [], 'nothing fired');
});

check('typing in a field does not drive the prompter', () => {
  setup();
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
    Keys._handle(ev(' ', { target: { tagName: tag } }));
  }
  Keys._handle(ev(' ', { target: { tagName: 'DIV', isContentEditable: true } }));
  eq(fired, [], 'nothing fired while typing');
});

check('nothing dispatches while the prompter is closed', () => {
  setup(false);
  Keys._handle(ev(' '));
  eq(fired, [], 'fired');
});

/* ── Repeat ───────────────────────────────────────────────────────────────── */

check('held keys repeat for continuous actions', () => {
  setup();
  // Holding an arrow to wind the speed up is exactly what you want.
  Keys._handle(ev('ArrowUp'));
  Keys._handle(ev('ArrowUp', { repeat: true }));
  Keys._handle(ev('ArrowUp', { repeat: true }));
  eq(fired, ['faster', 'faster', 'faster'], 'fired');
});

check('held keys do NOT repeat for discrete actions', () => {
  setup();
  // A leaned-on remote button must not toggle play forty times a second.
  Keys._handle(ev(' '));
  Keys._handle(ev(' ', { repeat: true }));
  Keys._handle(ev(' ', { repeat: true }));
  eq(fired, ['toggle'], 'fired');
});

check('a suppressed repeat is still swallowed', () => {
  setup();
  const e = ev(' ', { repeat: true });
  Keys._handle(e);
  ok(e.prevented, 'the key is bound, so it must not reach the page');
});

/* ── Escape ───────────────────────────────────────────────────────────────── */

check('a single Escape pauses rather than exiting', () => {
  setup();
  const realNow = Date.now;
  let t = 10000;
  Date.now = () => t;
  try {
    Keys._handle(ev('Escape'));
    eq(fired, ['pause'], 'first press');

    t += DOUBLE_MS + 50;              // too slow to count as a double
    Keys._handle(ev('Escape'));
    eq(fired, ['pause', 'pause'], 'a slow second press pauses again');
  } finally { Date.now = realNow; }
});

check('two quick Escapes exit', () => {
  setup();
  const realNow = Date.now;
  let t = 10000;
  Date.now = () => t;
  try {
    Keys._handle(ev('Escape'));
    t += 100;
    Keys._handle(ev('Escape'));
    eq(fired, ['pause', 'exit'], 'fired');
  } finally { Date.now = realNow; }
});

/* ── Bind capture ─────────────────────────────────────────────────────────── */

check('bind capture claims the next key', () => {
  setup();
  let got = 'unset';
  Keys.beginBind('restart', k => { got = k; });
  ok(Keys.isBinding(), 'binding');

  const e = ev('F7');
  Keys._handle(e);
  eq(got, 'F7', 'captured key');
  ok(!Keys.isBinding(), 'binding finished');
  ok(e.prevented && e.stopped, 'the captured key must not leak');

  fired = [];
  Keys._handle(ev('F7'));
  eq(fired, ['restart'], 'the new binding works');
});

check('bind capture outranks a focused text field', () => {
  // The whole point is to catch whatever the device emits, wherever focus is.
  setup();
  let got = 'unset';
  Keys.beginBind('restart', k => { got = k; });
  Keys._handle(ev('F8', { target: { tagName: 'INPUT' } }));
  eq(got, 'F8', 'captured');
});

check('Escape cancels a bind without binding Escape', () => {
  setup();
  let got = 'unset';
  Keys.beginBind('restart', k => { got = k; });
  Keys._handle(ev('Escape'));
  eq(got, null, 'reported as cancelled');
  eq(Keys.keymap()['Escape'], 'exit', 'Escape kept its original action');
});

check('binding a key takes it away from whatever had it', () => {
  setup();
  eq(Keys.keymap()['r'], 'restart', 'precondition');
  Keys.beginBind('mirror', () => {});
  Keys._handle(ev('r'));
  eq(Keys.keymap()['r'], 'mirror', 'reassigned');

  fired = [];
  Keys._handle(ev('r'));
  eq(fired, ['mirror'], 'only the new action fires');
});

check('cancelBind reports whether anything was cancelled', () => {
  setup();
  ok(!Keys.cancelBind(), 'nothing to cancel');
  Keys.beginBind('restart', () => {});
  ok(Keys.cancelBind(), 'cancelled');
});

/* ── Keymap management ────────────────────────────────────────────────────── */

check('an empty or missing keymap falls back to the built-in one', () => {
  setup();
  Keys.setKeymap(null);
  eq(Keys.keymap(), DEFAULT_KEYMAP, 'null');
  Keys.setKeymap({});
  eq(Keys.keymap(), DEFAULT_KEYMAP, 'empty object');
});

check('the built-in map covers what cheap presenters actually send', () => {
  // PageUp/PageDown for prev/next, F5 for "start", b or . for blank screen.
  for (const k of ['PageUp', 'PageDown', 'F5', 'b', '.', 'Escape']) {
    ok(DEFAULT_KEYMAP[k], `${k} should be bound out of the box`);
  }
});

check('every action in ACTIONS is reachable from the built-in map', () => {
  const bound = new Set(Object.values(DEFAULT_KEYMAP));
  for (const a of ACTIONS) ok(bound.has(a.id), `${a.id} has no default key`);
});

check('keysFor lists the keys bound to an action', () => {
  setup();
  eq(Keys.keysFor('toggle').sort(), ['.', 'F5', 'Space', 'b'], 'toggle keys');
  eq(Keys.keysFor('restart'), ['r'], 'restart keys');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  keys`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
