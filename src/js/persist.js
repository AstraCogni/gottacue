/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — storage

   Two keys with deliberately different lifecycles:

     prefs    your defaults and key bindings. Survives everything. You should
              never have to re-bind a presenter remote or re-pick a font size.
     session  the script you are working on right now, plus any per-script
              overrides. Cleared when you start a new one.

   Everything here FAILS SOFT and never throws. The app is meant to be opened
   straight off disk, and a file:// origin has an opaque origin whose
   localStorage can throw on access in some configurations. When that happens
   the app must keep working with a visible warning, not die — so every
   accessor returns a value instead of raising, and `available()` drives a badge
   in the UI.

   Manual export is therefore not a nice-to-have. It is the actual backup when
   storage is unavailable, so download()/import work regardless of storage.
   ───────────────────────────────────────────────────────────────────────────── */

const PREFS_KEY = 'gottacue.prefs.v1';
const SESSION_KEY = 'gottacue.session.v1';

const DEFAULT_PREFS = {
  wpm: 135,
  font: 56,
  column: 34,
  line: 1.35,
  eye: 38,          // percent of viewport height
  countdown: 3,     // seconds; 0 = off
  beep: false,      // an audible countdown lands in the camera's audio
  slateOnStart: true, // play the sync tones when PROMPT is pressed
  slate: 3,           // how many bursts
  slateTone: 'warm',  // 'warm' (sines) or 'bright' (squares, cuts through noise)
  slateFlash: false,  // screen flash per burst. Off by default: an unexpected
                      // full-frame white strobe is startling, and it only earns
                      // its keep when syncing more than one camera.
  park: true,       // in a two-hander, wait at each speaker change
  voice: 'off',     // follow the reader's voice: 'off' | 'local' | 'cloud'
  mirror: false,
  keymap: null,     // null = use the built-in map
};

// A first run on a phone starts with smaller text: 56px fits about three
// words to a line on a phone held upright. Only a default: a saved font wins.
function screenDefaults() {
  const w = (typeof window !== 'undefined' && window.innerWidth) || 0;
  return (w && w < 600) ? { font: 36 } : {};
}

const Persist = (function () {
  let storageOk = null;
  const listeners = [];

  function ls() {
    return (typeof localStorage !== 'undefined') ? localStorage : null;
  }

  function probe() {
    try {
      const s = ls();
      if (!s) { storageOk = false; return false; }
      s.setItem(PREFS_KEY + '.probe', '1');
      s.removeItem(PREFS_KEY + '.probe');
      storageOk = true;
    } catch (e) {
      storageOk = false;
    }
    return storageOk;
  }

  function degrade() {
    if (storageOk !== false) {
      storageOk = false;
      for (const fn of listeners) fn(false);
    }
  }

  function readJson(key) {
    try {
      const raw = ls() && ls().getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      degrade();
      return null;
    }
  }

  function writeJson(key, value) {
    try {
      ls().setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      degrade();
      return false;
    }
  }

  return {
    DEFAULT_PREFS,
    PREFS_KEY,
    SESSION_KEY,

    probe,
    available() { return storageOk === null ? probe() : storageOk; },
    onDegrade(fn) { listeners.push(fn); },

    /* ── Preferences ────────────────────────────────────────────────────── */

    loadPrefs() {
      const stored = readJson(PREFS_KEY);
      // Merge over the defaults so a prefs blob written by an older version
      // gains new keys instead of leaving them undefined.
      const p = Object.assign({}, DEFAULT_PREFS, screenDefaults(), stored || {});

      // `slate` used to mean both "how many" and "whether", with 0 for off.
      // Anyone carrying that around should keep meaning off.
      if (stored && stored.slate === 0) {
        p.slateOnStart = false;
        p.slate = DEFAULT_PREFS.slate;
      }
      if (!(p.slate >= 1)) p.slate = DEFAULT_PREFS.slate;
      if (!['off', 'local', 'cloud'].includes(p.voice)) p.voice = DEFAULT_PREFS.voice;
      return p;
    },

    savePrefs(prefs) { return writeJson(PREFS_KEY, prefs); },

    clearPrefs() {
      try { ls().removeItem(PREFS_KEY); return true; }
      catch (e) { degrade(); return false; }
    },

    /* ── Session ────────────────────────────────────────────────────────── */

    /**
     * Store the SOURCE TEXT, never the parsed model. Re-parsing on restore
     * keeps exactly one definition of the format, and the model holds typed
     * arrays that would not survive JSON anyway.
     */
    saveSession(text, overrides) {
      return writeJson(SESSION_KEY, {
        text: String(text || ''),
        overrides: overrides || {},
        at: Date.now(),
      });
    },

    loadSession() {
      const s = readJson(SESSION_KEY);
      if (!s || typeof s.text !== 'string') return null;
      return { text: s.text, overrides: s.overrides || {}, at: s.at || 0 };
    },

    clearSession() {
      try { ls().removeItem(SESSION_KEY); return true; }
      catch (e) { degrade(); return false; }
    },

    /* ── Manual import / export — works with storage broken ─────────────── */

    download(filename, text, mime) {
      try {
        const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        return true;
      } catch (e) {
        return false;
      }
    },

    /** Everything, as one portable file. */
    exportAll(text, prefs) {
      return JSON.stringify({
        kind: 'gottacue-export', version: 1,
        exportedAt: new Date().toISOString(),
        prefs, script: text,
      }, null, 2);
    },

    /** @returns {{prefs, script, error}} — never throws. */
    importAll(raw) {
      try {
        const d = JSON.parse(raw);
        if (!d || d.kind !== 'gottacue-export') {
          return { error: 'That is not a GottaCue export file.' };
        }
        return {
          prefs: d.prefs && typeof d.prefs === 'object' ? d.prefs : null,
          script: typeof d.script === 'string' ? d.script : null,
        };
      } catch (e) {
        return { error: 'That file is not valid JSON.' };
      }
    },
  };
})();

if (typeof module !== 'undefined') {
  module.exports = { Persist, DEFAULT_PREFS, PREFS_KEY, SESSION_KEY };
}
if (typeof window !== 'undefined') window.Persist = Persist;
