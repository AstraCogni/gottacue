/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — settings screen

   Owns the persisted defaults, the key bindings, and the storage controls.

   The distinction that matters, and the reason there are two storage keys:
   DEFAULTS are where every new script starts and they outlive everything;
   the editor's dials are per-script overrides for the thing you are working on
   now. A skit can run bigger type than a narration without you having to
   redefine what "normal" means.
   ───────────────────────────────────────────────────────────────────────────── */

const Settings = (function () {
  let prefs = null;
  let el = {};
  const subs = [];

  function $(id) { return document.getElementById(id); }

  function notify() { for (const fn of subs) fn(prefs); }

  function persist() {
    const ok = Persist.savePrefs(prefs);
    paintStorage();
    return ok;
  }

  /* ── Painting ───────────────────────────────────────────────────────────── */

  function paintDials() {
    el.wpm.value = prefs.wpm; el.wpmOut.textContent = prefs.wpm + ' wpm';
    el.font.value = prefs.font; el.fontOut.textContent = prefs.font + 'px';
    el.col.value = prefs.column; el.colOut.textContent = prefs.column + 'ch';
    el.line.value = prefs.line; el.lineOut.textContent = Number(prefs.line).toFixed(2);
    el.eye.value = prefs.eye; el.eyeOut.textContent = prefs.eye + '%';
    el.countdown.value = String(prefs.countdown);
    el.beep.checked = !!prefs.beep;
    el.slate.value = String(prefs.slate);
    el.slateStart.checked = !!prefs.slateOnStart;
    el.slateTone.value = prefs.slateTone || 'warm';
    el.slateFlash.checked = !!prefs.slateFlash;
    el.mirror.checked = !!prefs.mirror;
    el.park.checked = !!prefs.park;
    el.voice.value = prefs.voice || 'off';
  }

  /**
   * Say what voice follow will actually do on THIS machine, before a take
   * rather than during one.
   */
  async function paintVoice() {
    const d = await Voice.detect();
    let msg = '', warn = false, install = false;
    const want = prefs.voice;
    if (!d.api) {
      msg = 'This browser has no speech recognition. Use Chrome or Edge.'; warn = want !== 'off';
    } else if (want === 'local') {
      if (d.local === 'available') msg = 'Installed. Your audio stays on this computer, but Chrome\'s private recognizer does not return words on every computer yet. If the prompter says it hears you but gets no words, use "On, online".';
      else if (d.local === 'downloadable') { msg = 'The private speech pack is not on this computer yet: download it once, here.'; warn = true; install = true; }
      else if (d.local === 'downloading') msg = 'The speech pack is downloading…';
      else { msg = 'Private recognition is not available in this browser. "On, online" works, but sends your audio out.'; warn = true; }
    } else if (want === 'cloud') {
      msg = 'Your audio will be sent to the browser maker (Google for Chrome, Microsoft for Edge) while you prompt.';
      warn = true;
    } else {
      msg = 'The scroll runs at the set speed. "Private" keeps your audio on this computer; "online" sends it to the browser maker.';
    }
    el.voiceStatus.textContent = msg;
    el.voiceStatus.classList.toggle('warn', warn);
    el.voiceInstall.hidden = !install;
  }

  function keyLabel(k) {
    if (k === 'Space') return 'Space';
    if (k === ' ') return 'Space';
    if (k.indexOf('Numpad') === 0) return k.replace('Numpad', 'Num ');
    if (k.indexOf('Arrow') === 0) return k.replace('Arrow', '') + ' arrow';
    return k.length === 1 ? k.toUpperCase() : k;
  }

  function paintKeymap() {
    const map = Keys.keymap();
    el.keymap.innerHTML = Keys.ACTIONS.map(a => {
      const bound = Object.keys(map).filter(k => map[k] === a.id).map(keyLabel);
      const keys = bound.length
        ? bound.map(k => `<kbd>${k}</kbd>`).join(' ')
        : '<span class="unbound">not bound</span>';
      return `<div class="keyrow">
        <span class="keyact">${a.label}</span>
        <span class="keykeys" data-keys="${a.id}">${keys}</span>
        <button class="small bind" data-bind="${a.id}">Set</button>
      </div>`;
    }).join('');

    el.keymap.querySelectorAll('[data-bind]').forEach(btn => {
      btn.addEventListener('click', () => beginBind(btn.dataset.bind, btn));
    });
  }

  function beginBind(action, btn) {
    Keys.cancelBind();
    el.keymap.querySelectorAll('.bind').forEach(b => { b.disabled = true; });
    btn.disabled = false;
    btn.textContent = 'Press…';
    btn.classList.add('listening');

    Keys.beginBind(action, () => {
      btn.classList.remove('listening');
      el.keymap.querySelectorAll('.bind').forEach(b => { b.disabled = false; });
      prefs.keymap = Keys.keymap();
      persist();
      paintKeymap();
      notify();
    });
  }

  function paintStorage() {
    const ok = Persist.available();
    el.storageState.textContent = ok
      ? 'Settings and your current script are saved on this machine.'
      : 'This browser is refusing local storage, so nothing is being saved. Everything still works — use Export before you close the tab.';
    el.storageState.classList.toggle('warn', !ok);
    if (el.badge) el.badge.hidden = ok;
  }

  /* ── Wiring ─────────────────────────────────────────────────────────────── */

  function bindRange(input, key, out, fmt, coerce) {
    input.addEventListener('input', () => {
      prefs[key] = coerce(input.value);
      out.textContent = fmt(prefs[key]);
      persist();
      notify();
    });
  }

  return {
    init() {
      el = {
        screen: $('screen-settings'),
        wpm: $('d-wpm'), wpmOut: $('d-wpm-out'),
        font: $('d-font'), fontOut: $('d-font-out'),
        col: $('d-col'), colOut: $('d-col-out'),
        line: $('d-line'), lineOut: $('d-line-out'),
        eye: $('d-eye'), eyeOut: $('d-eye-out'),
        countdown: $('d-countdown'), beep: $('d-beep'), mirror: $('d-mirror'),
        slate: $('d-slate'), slateFlash: $('d-slate-flash'),
        slateStart: $('d-slate-start'), slateStatus: $('slate-status'),
        slateTone: $('d-slate-tone'), park: $('d-park'),
        voice: $('d-voice'), voiceStatus: $('voice-status'), voiceInstall: $('btn-voice-install'),
        keymap: $('keymap-list'),
        storageState: $('storage-state'),
        badge: $('storage-warn'),
      };

      Persist.probe();
      prefs = Persist.loadPrefs();
      Keys.setKeymap(prefs.keymap);

      paintDials();
      paintKeymap();
      paintStorage();

      Persist.onDegrade(paintStorage);

      bindRange(el.wpm, 'wpm', el.wpmOut, v => v + ' wpm', Number);
      bindRange(el.font, 'font', el.fontOut, v => v + 'px', Number);
      bindRange(el.col, 'column', el.colOut, v => v + 'ch', Number);
      bindRange(el.line, 'line', el.lineOut, v => Number(v).toFixed(2), Number);
      bindRange(el.eye, 'eye', el.eyeOut, v => v + '%', Number);

      el.countdown.addEventListener('change', () => {
        prefs.countdown = Number(el.countdown.value);
        persist(); notify();
      });
      el.beep.addEventListener('change', () => {
        prefs.beep = el.beep.checked;
        if (prefs.beep) Countdown.unlock();
        persist(); notify();
      });
      el.slate.addEventListener('change', () => {
        prefs.slate = Number(el.slate.value);
        persist(); notify();
      });
      el.slateTone.addEventListener('change', () => {
        prefs.slateTone = el.slateTone.value;
        persist(); notify();
        Slate.unlock();
        Slate.test(prefs.slateTone);        // audition it immediately
      });
      el.slateStart.addEventListener('change', () => {
        prefs.slateOnStart = el.slateStart.checked;
        // Scheduling tones needs a live audio context; take this gesture for it.
        if (prefs.slateOnStart) Slate.unlock();
        persist(); notify();
      });

      // Whether the tones are actually audible should be answerable at a desk,
      // not discovered halfway through a shoot.
      $('btn-slate-test').addEventListener('click', () => {
        const ok = Slate.test(prefs.slateTone);
        el.slateStatus.textContent = ok
          ? 'Played. If you heard nothing, turn the system volume up.'
          : (Slate.status() || 'Audio is unavailable in this browser.');
        el.slateStatus.classList.toggle('warn', !ok);
      });
      el.slateFlash.addEventListener('change', () => {
        prefs.slateFlash = el.slateFlash.checked;
        persist(); notify();
      });

      el.park.addEventListener('change', () => {
        prefs.park = el.park.checked;
        Transport.setPark(prefs.park);
        persist(); notify();
      });
      el.voice.addEventListener('change', () => {
        prefs.voice = el.voice.value;
        persist(); notify();
        paintVoice();
      });
      document.getElementById('btn-voice-log').addEventListener('click', () => {
        const log = Voice.log();
        if (!log.events.length) { el.voiceStatus.textContent = 'The voice log is empty: run a take with Follow my voice on first.'; return; }
        Persist.download('gottacue-voice-log.json', JSON.stringify(log), 'application/json');
      });
      el.voiceInstall.addEventListener('click', async () => {
        el.voiceInstall.disabled = true;
        el.voiceStatus.textContent = 'Downloading the speech pack…';
        const ok = await Voice.install();
        el.voiceInstall.disabled = false;
        if (!ok) el.voiceStatus.textContent = 'The download did not finish. "On, online" still works, if sending audio is acceptable.';
        else paintVoice();
      });
      paintVoice();

      el.mirror.addEventListener('change', () => {
        prefs.mirror = el.mirror.checked;
        persist(); notify();
      });

      $('btn-keys-reset').addEventListener('click', () => {
        Keys.resetKeymap();
        prefs.keymap = null;
        persist();
        paintKeymap();
        notify();
      });

      $('btn-export').addEventListener('click', () => {
        const text = Persist.exportAll(Editor.text(), prefs);
        const name = (Editor.model() && Editor.model().title || 'gottacue')
          .replace(/[^a-z0-9]+/gi, '-').toLowerCase().replace(/^-|-$/g, '');
        Persist.download(`${name || 'gottacue'}-export.json`, text, 'application/json');
      });

      $('btn-import').addEventListener('click', () => $('import-file').click());
      $('import-file').addEventListener('change', ev => {
        const file = ev.target.files && ev.target.files[0];
        if (!file) return;
        const fr = new FileReader();
        fr.onload = () => {
          const r = Persist.importAll(String(fr.result));
          if (r.error) { alert(r.error); return; }
          if (r.prefs) {
            prefs = Object.assign({}, Persist.DEFAULT_PREFS, r.prefs);
            Keys.setKeymap(prefs.keymap);
            persist(); paintDials(); paintKeymap(); notify();
          }
          if (r.script != null) Editor.setText(r.script);
        };
        fr.readAsText(file);
        ev.target.value = '';
      });

      $('btn-forget').addEventListener('click', () => {
        if (!confirm('Forget your saved settings and the current script on this machine?')) return;
        Persist.clearPrefs();
        Persist.clearSession();
        prefs = Persist.loadPrefs();
        Keys.resetKeymap();
        paintDials(); paintKeymap(); paintStorage(); notify();
      });
    },

    prefs() { return prefs; },
    onChange(fn) { subs.push(fn); },

    /** Adopt the editor's current per-script values as the new defaults. */
    adopt(values) {
      Object.assign(prefs, values);
      paintDials();
      persist();
      notify();
    },
  };
})();

if (typeof window !== 'undefined') window.Settings = Settings;
