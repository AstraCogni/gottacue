/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for storage.  Run: node test/persist.test.js
 *
 * The case that matters most is the hostile one. This app is meant to be
 * opened straight off disk, and a file:// origin is opaque — some browser
 * configurations throw on localStorage access rather than returning null. The
 * app has to keep working with a visible warning, so every accessor is checked
 * against a store that throws.
 */

function makeStore() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: k => { map.delete(k); },
    _map: map,
  };
}

function hostileStore() {
  const boom = () => { throw new Error('Access denied for this document origin.'); };
  return { getItem: boom, setItem: boom, removeItem: boom };
}

function fullStore() {
  return {
    getItem: () => null,
    setItem: () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; },
    removeItem: () => {},
  };
}

global.localStorage = makeStore();
const { Persist, DEFAULT_PREFS, PREFS_KEY, SESSION_KEY } = require('../src/js/persist.js');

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

function withStore(store, fn) {
  global.localStorage = store;
  Persist.probe();
  try { return fn(); } finally { global.localStorage = makeStore(); Persist.probe(); }
}

/* ── Preferences ──────────────────────────────────────────────────────────── */

check('a fresh install gets the defaults', () => {
  withStore(makeStore(), () => {
    eq(Persist.loadPrefs(), DEFAULT_PREFS, 'prefs');
  });
});

check('prefs round-trip', () => {
  withStore(makeStore(), () => {
    const p = Object.assign({}, DEFAULT_PREFS, { wpm: 175, font: 72, mirror: true });
    ok(Persist.savePrefs(p), 'saved');
    eq(Persist.loadPrefs(), p, 'loaded');
  });
});

check('prefs from an older version gain new keys instead of undefined', () => {
  withStore(makeStore(), () => {
    // A blob written before `beep` and `mirror` existed.
    localStorage.setItem(PREFS_KEY, JSON.stringify({ wpm: 150, font: 60 }));
    const p = Persist.loadPrefs();
    eq(p.wpm, 150, 'kept the stored value');
    eq(p.beep, DEFAULT_PREFS.beep, 'filled the missing key');
    eq(p.countdown, DEFAULT_PREFS.countdown, 'filled another');
  });
});

check('the flash is off by default — a full-screen strobe should be opt-in', () => {
  eq(DEFAULT_PREFS.slateFlash, false, 'slateFlash');
  eq(DEFAULT_PREFS.slateOnStart, true, 'the tones themselves are on');
  ok(DEFAULT_PREFS.slate >= 2, 'and there are enough bursts to show drift');
});

check('an old prefs blob with slate:0 keeps meaning "off"', () => {
  withStore(makeStore(), () => {
    // `slate` used to encode both count and on/off, with 0 for off. Someone who
    // had deliberately turned the tones off must not get them back on upgrade.
    localStorage.setItem(PREFS_KEY, JSON.stringify({ wpm: 140, slate: 0 }));
    const p = Persist.loadPrefs();
    eq(p.slateOnStart, false, 'still off');
    eq(p.slate, DEFAULT_PREFS.slate, 'count restored to something usable');
    eq(p.wpm, 140, 'unrelated prefs untouched');
  });
});

check('a nonsense burst count is repaired', () => {
  withStore(makeStore(), () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ slate: -4 }));
    ok(Persist.loadPrefs().slate >= 1, 'count');
  });
});

check('corrupt prefs fall back to defaults rather than throwing', () => {
  withStore(makeStore(), () => {
    localStorage.setItem(PREFS_KEY, '{not json at all');
    eq(Persist.loadPrefs(), DEFAULT_PREFS, 'prefs');
  });
});

check('clearPrefs returns to defaults', () => {
  withStore(makeStore(), () => {
    Persist.savePrefs(Object.assign({}, DEFAULT_PREFS, { wpm: 200 }));
    Persist.clearPrefs();
    eq(Persist.loadPrefs().wpm, DEFAULT_PREFS.wpm, 'wpm');
  });
});

/* ── Session ──────────────────────────────────────────────────────────────── */

check('session stores the source text, not a parsed model', () => {
  withStore(makeStore(), () => {
    Persist.saveSession('JORDAN: hello', { wpm: 150 });
    const raw = JSON.parse(localStorage.getItem(SESSION_KEY));
    eq(raw.text, 'JORDAN: hello', 'stored text');
    ok(!('tokens' in raw), 'the model must not be serialised — re-parsing keeps one definition of the format');
  });
});

check('session round-trips with its overrides', () => {
  withStore(makeStore(), () => {
    Persist.saveSession('one two three', { wpm: 150, font: 80 });
    const s = Persist.loadSession();
    eq(s.text, 'one two three', 'text');
    eq(s.overrides, { wpm: 150, font: 80 }, 'overrides');
    ok(s.at > 0, 'timestamped');
  });
});

check('no session yet reads as null, not a crash', () => {
  withStore(makeStore(), () => {
    eq(Persist.loadSession(), null, 'session');
  });
});

check('a malformed session is ignored', () => {
  withStore(makeStore(), () => {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ nope: 1 }));
    eq(Persist.loadSession(), null, 'session');
  });
});

check('prefs and session are independent keys with different lifecycles', () => {
  withStore(makeStore(), () => {
    Persist.savePrefs(Object.assign({}, DEFAULT_PREFS, { wpm: 190 }));
    Persist.saveSession('a script', {});
    Persist.clearSession();
    eq(Persist.loadSession(), null, 'session gone');
    eq(Persist.loadPrefs().wpm, 190, 'prefs survive — you should never re-bind a remote');
  });
});

/* ── Hostile storage ──────────────────────────────────────────────────────── */

check('a throwing localStorage is reported, not fatal', () => {
  withStore(hostileStore(), () => {
    ok(!Persist.available(), 'reported unavailable');
    eq(Persist.savePrefs(DEFAULT_PREFS), false, 'save fails soft');
    eq(Persist.loadPrefs(), DEFAULT_PREFS, 'load returns usable defaults');
    eq(Persist.loadSession(), null, 'session load fails soft');
    eq(Persist.saveSession('x', {}), false, 'session save fails soft');
    eq(Persist.clearPrefs(), false, 'clear fails soft');
  });
});

check('a full quota degrades the same way', () => {
  withStore(fullStore(), () => {
    eq(Persist.savePrefs(DEFAULT_PREFS), false, 'save fails soft');
  });
});

check('storage failing MID-SESSION notifies listeners so the UI can show a badge', () => {
  // The transition is what gets reported — a store that was already broken at
  // probe time is handled by the initial paint instead. The real scenario for
  // this path is a quota filling up while the app is open.
  let told = 'unset';
  Persist.onDegrade(v => { told = v; });

  global.localStorage = makeStore();
  Persist.probe();
  ok(Persist.available(), 'starts healthy');

  global.localStorage = fullStore();          // quota fills
  eq(Persist.savePrefs(DEFAULT_PREFS), false, 'save fails soft');
  eq(told, false, 'listener heard about it');
  ok(!Persist.available(), 'now reports unavailable');

  global.localStorage = makeStore();
  Persist.probe();
});

check('a missing localStorage entirely is survivable', () => {
  const real = global.localStorage;
  delete global.localStorage;
  try {
    Persist.probe();
    ok(!Persist.available(), 'unavailable');
    eq(Persist.loadPrefs(), DEFAULT_PREFS, 'still usable');
  } finally { global.localStorage = real; Persist.probe(); }
});

/* ── Import / export ──────────────────────────────────────────────────────── */

check('export produces a labelled, re-importable file', () => {
  const p = Object.assign({}, DEFAULT_PREFS, { wpm: 160 });
  const text = Persist.exportAll('MY SCRIPT', p);
  const back = Persist.importAll(text);
  eq(back.error, undefined, 'no error');
  eq(back.script, 'MY SCRIPT', 'script');
  eq(back.prefs.wpm, 160, 'prefs');
});

check('import rejects a file that is not ours, with a reason', () => {
  const r = Persist.importAll(JSON.stringify({ hello: 'world' }));
  ok(r.error, 'reported an error');
  ok(/gottacue/i.test(r.error), 'the message says what was wrong');
});

check('import never throws on garbage', () => {
  for (const junk of ['', 'null', '<html>', '{', 'undefined']) {
    const r = Persist.importAll(junk);
    ok(r.error, `should report an error for ${JSON.stringify(junk)}`);
  }
});

check('export works even when storage is dead — it IS the backup then', () => {
  withStore(hostileStore(), () => {
    const text = Persist.exportAll('script text', DEFAULT_PREFS);
    eq(Persist.importAll(text).script, 'script text', 'round trip');
  });
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  persist`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
