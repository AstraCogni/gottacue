/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — editor screen

   Script preparation. The dials here are PER-SCRIPT overrides for the thing you
   are working on now; the persisted defaults they start from live in
   settings.js. "Save as defaults" pushes these values up, "Reset to defaults"
   pulls them back down.

   The pre-flight panel shows whatever the parser could not make sense of.
   Finding out that a cue is misspelled belongs here, not thirty seconds into a
   take.
   ───────────────────────────────────────────────────────────────────────────── */

const AUTOSAVE_MS = 800;

const Editor = (function () {
  const S = {};                  // live per-script values
  let model = null;
  let el = {};
  let saveTimer = null;
  const changeSubs = [];

  function $(id) { return document.getElementById(id); }

  function mmss(sec) {
    sec = Math.max(0, Math.round(sec));
    const m = Math.floor(sec / 60);
    return `${m}:${String(sec - m * 60).padStart(2, '0')}`;
  }

  const KEYS = ['wpm', 'font', 'column', 'line', 'eye'];

  function adoptDefaults() {
    const p = Settings.prefs();
    for (const k of KEYS) S[k] = p[k];
  }

  function reparse() {
    model = Script.parse(el.src.value);
    paintStats();
    paintPreflight();
    return model;
  }

  function paintStats() {
    el.words.textContent = model.spokenWords;
    el.time.textContent = mmss(Script.durationSeconds(model, S.wpm));
    el.speakers.textContent = model.speakers.length
      ? `speakers: ${model.speakers.join(', ')}`
      : '';
  }

  function paintPreflight() {
    const rows = [
      ...model.errors.map(m => ({ m, kind: 'error' })),
      ...model.warnings.map(m => ({ m, kind: 'warn' })),
    ];
    el.preflight.hidden = rows.length === 0;
    el.preflight.innerHTML = rows
      .map(r => `<div>${r.kind === 'error' ? '✗' : '!'} ${String(r.m).replace(/[<&]/g, c => c === '<' ? '&lt;' : '&amp;')}</div>`)
      .join('');
  }

  function paintDials() {
    el.font.value = S.font; el.outFont.textContent = S.font + 'px';
    el.wpm.value = S.wpm; el.outWpm.textContent = S.wpm + ' wpm';
    el.col.value = S.column; el.outCol.textContent = S.column + 'ch';
    el.line.value = S.line; el.outLine.textContent = Number(S.line).toFixed(2);
    el.eye.value = S.eye; el.outEye.textContent = S.eye + '%';
  }

  const KEY_GLYPHS = {
    ArrowUp: '\u2191', ArrowDown: '\u2193', ArrowLeft: '\u2190', ArrowRight: '\u2192',
    PageUp: 'PgUp', PageDown: 'PgDn', Escape: 'Esc',
  };

  function paintKeyHint() {
    const map = Keys.keymap();
    const label = k => KEY_GLYPHS[k] || (k.length === 1 ? k.toUpperCase() : k);
    const first = id => {
      const k = Object.keys(map).find(x => map[x] === id);
      return k ? label(k) : '\u2014';
    };
    // A phone has no keys to list: say what the fingers do instead.
    const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    if (touch) {
      el.hint.textContent = 'Tap play/pause \u00b7 drag to move \u00b7 swipe \u2190\u2192 speed \u00b7 pinch text size \u00b7 Done to exit';
      return;
    }
    el.hint.textContent =
      `${first('toggle')} play/pause \u00b7 ${first('faster')}${first('slower')} speed \u00b7 ` +
      `${first('back')}${first('forward')} skip \u00b7 ${first('exit')} twice to exit`;
  }

  function autosave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      Persist.saveSession(el.src.value, Object.assign({}, S));
    }, AUTOSAVE_MS);
  }

  /** Push the dials into the renderer. Each one invalidates geometry. */
  function applyToRenderer() {
    Renderer.setFontSize(S.font);
    Renderer.setColumnCh(S.column);
    Renderer.setLineHeight(S.line);
    Renderer.setEyeFraction(S.eye / 100);
  }

  function bindRange(input, key, out, fmt, live) {
    input.addEventListener('input', () => {
      S[key] = Number(input.value);
      out.textContent = fmt(S[key]);
      if (key === 'wpm') { Transport.setCruiseWpm(S.wpm); paintStats(); }
      if (live) live();
      autosave();
      for (const fn of changeSubs) fn(key);
    });
  }

  return {
    init() {
      el = {
        src: $('src'),
        words: $('stat-words'), time: $('stat-time'),
        speakers: $('stat-speakers'), height: $('stat-height'),
        preflight: $('preflight'), hint: $('hint-keys'),
        font: $('in-font'), outFont: $('out-font'),
        wpm: $('in-wpm'), outWpm: $('out-wpm'),
        col: $('in-col'), outCol: $('out-col'),
        line: $('in-line'), outLine: $('out-line'),
        eye: $('in-eye'), outEye: $('out-eye'),
      };

      adoptDefaults();

      // Restore the session if there is one; otherwise start on the sample.
      const saved = Persist.loadSession();
      if (saved && saved.text.trim()) {
        el.src.value = saved.text;
        for (const k of KEYS) if (saved.overrides[k] != null) S[k] = saved.overrides[k];
      } else if (typeof SAMPLE_SCRIPT === 'string') {
        el.src.value = SAMPLE_SCRIPT;
      }

      bindRange(el.font, 'font', el.outFont, v => v + 'px', () => Renderer.setFontSize(S.font));
      bindRange(el.wpm, 'wpm', el.outWpm, v => v + ' wpm', null);
      bindRange(el.col, 'column', el.outCol, v => v + 'ch', () => Renderer.setColumnCh(S.column));
      bindRange(el.line, 'line', el.outLine, v => Number(v).toFixed(2), () => Renderer.setLineHeight(S.line));
      bindRange(el.eye, 'eye', el.outEye, v => v + '%', () => Renderer.setEyeFraction(S.eye / 100));

      el.src.addEventListener('input', () => { reparse(); autosave(); });

      // Google Docs and Word paste HTML; the prompter wants the words.
      el.src.addEventListener('paste', ev => {
        const cb = ev.clipboardData;
        if (!cb) return;
        const text = cb.getData('text/plain');
        if (!text) return;
        ev.preventDefault();
        const t = el.src;
        const s = t.selectionStart, e = t.selectionEnd;
        t.value = t.value.slice(0, s) + text + t.value.slice(e);
        t.selectionStart = t.selectionEnd = s + text.length;
        reparse();
        autosave();
      });

      $('btn-save-default').addEventListener('click', () => {
        const vals = {};
        for (const k of KEYS) vals[k] = S[k];
        Settings.adopt(vals);
      });

      $('btn-use-default').addEventListener('click', () => {
        adoptDefaults();
        paintDials();
        paintStats();
        applyToRenderer();
        autosave();
      });

      Settings.onChange(paintKeyHint);

      paintDials();
      paintKeyHint();
      reparse();
    },

    settings() { return S; },
    model() { return model; },
    text() { return el.src ? el.src.value : ''; },

    setText(t) {
      el.src.value = String(t == null ? '' : t);
      reparse();
      autosave();
    },

    reparse,
    applyToRenderer,
    onChange(fn) { changeSubs.push(fn); },
    mmss,

    /** Report the measured track height back to the editor. */
    showHeight(px, tall) {
      if (!el.height) return;
      el.height.textContent = px ? `${Math.round(px).toLocaleString()}px tall` : '';
      el.height.classList.toggle('warn', !!tall);
    },
  };
})();

if (typeof window !== 'undefined') window.Editor = Editor;
