/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — voice

   The microphone end of voice follow: a speech recognizer, feeding the aligner,
   feeding the transport. This file owns only the recognizer's lifecycle. What
   the words MEAN is aligner.js; what the scroll DOES about it is transport.js.

   Two engines, both the browser's own Web Speech API, and the difference is
   where the audio goes:

     local   processLocally: the language pack is downloaded once, and from
             then on no audio leaves this machine. Chrome 157 has it.
     cloud   the browser's default, which in Chrome sends the audio to Google
             (Edge: Microsoft). Better than nothing where local is missing;
             labelled honestly everywhere it is offered.

   Measured, not assumed (Chrome 157 on Linux, 2026-12-21, real recognizer fed
   a TTS reading through a virtual microphone):
     · a file:// page is a secure context and gets an ordinary mic prompt
     · ONLINE recognizes cleanly (881 interim results in 140 s, no drop) — but
       rejects `phrases` (error 'phrases-not-supported'), and a user saw it
       report 'network' mid-take, which one retry fixes
     · ON-DEVICE rejects quality 'dictation' with 'language-not-supported',
       even with the pack installed. available() says so in advance: ask it.
     · ON-DEVICE without 'dictation' starts, receives the audio, detects
       speech — and returns no words at all. Chrome's own log shows the engine
       running and recognising nothing. Nothing on this side can fix that, so
       the controller notices it (speech heard, no words) and says so.

   A continuous session still ends on its own — after silence, after a network
   hiccup, after some minutes regardless — so the controller restarts it for
   as long as it is wanted, and stops trying only on errors that a retry cannot
   fix (no permission, no microphone, no language).
   ───────────────────────────────────────────────────────────────────────────── */

const VOICE_MAX_FAILS = 5;         // sessions in a row that produced no words, before giving up
const VOICE_BACKOFF_MS = [150, 500, 1000, 2000, 4000];
const VOICE_DEAF_MS = 8000;        // speech detected, no words for this long = the engine is deaf
const VOICE_PHRASES = 60;          // distinctive script words given to the engine as hints

const Voice = (function () {
  const SR = (typeof window !== 'undefined') && (window.SpeechRecognition || window.webkitSpeechRecognition);

  function lang() {
    return (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
  }

  /* Errors no restart can fix, and what to tell the person about each.
     'network' is NOT here: the online service drops a long session now and
     then, and one reconnect brings it back. It fails only by repetition. */
  const FATAL = {
    'not-allowed': 'the microphone was refused — allow it in the address bar',
    'service-not-allowed': 'speech recognition is blocked on this machine',
    'audio-capture': 'no microphone found',
    'language-not-supported': 'this language is not available for recognition',
  };
  const DEAF_LOCAL = 'private recognition hears you but returns no words on this computer — switch to "On, online" in Settings';
  const cfg = { deafMs: VOICE_DEAF_MS, backoff: VOICE_BACKOFF_MS, maxFails: VOICE_MAX_FAILS };

  /* The voice log: every recognizer event with its time, what the aligner made
     of it, and where the scroll was. For finding out why following lags on a
     device we cannot test on. Memory only, capped, never sent anywhere: the
     person saves it from Settings if they want to share it. It holds the
     words that were heard, which is why it is never written automatically. */
  const LOG_MAX = 8000;
  const vlog = [];
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  function note(e) {
    if (vlog.length >= LOG_MAX) vlog.splice(0, 1000);
    e.t = Math.round(clock());
    vlog.push(e);
  }

  /**
   * Words worth hinting: long ones and names, which are what a general-purpose
   * recognizer gets wrong. Common short words it already knows.
   */
  function pickPhrases(model) {
    const seen = new Set(), out = [];
    for (const tok of model.tokens) {
      if (!tok.spoken || tok.cue) continue;
      const raw = tok.t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      const name = /^[A-Z][a-z]/.test(raw) && raw.length > 3;
      if (!(raw.length >= 7 || name)) continue;
      const k = raw.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k); out.push(raw);
      if (out.length >= VOICE_PHRASES) break;
    }
    return out;
  }

  return {
    supported() { return !!SR; },

    /**
     * What this browser can do, without asking for the microphone.
     * local: 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unknown'
     */
    async detect() {
      if (!SR) return { api: false, local: 'unavailable', cloud: false };
      let local = 'unknown';
      if (typeof SR.available === 'function') {
        try { local = await SR.available({ langs: [lang()], processLocally: true }); }
        catch (e) { local = 'unknown'; }
      } else {
        local = 'unavailable';
      }
      return { api: true, local, cloud: true };
    },

    /** Fetch the on-device language pack. Must be called from a click. */
    async install() {
      if (!SR || typeof SR.install !== 'function') return false;
      try { return !!(await SR.install({ langs: [lang()], processLocally: true })); }
      catch (e) { return false; }
    },

    /**
     * Start listening.
     * @param {object} o  { model, engine: 'local'|'cloud', at (token index),
     *                      onResult(alignerResult), onStatus(status, detail) }
     * status: 'starting' | 'listening' | 'restarting' | 'stopped' | 'failed'
     */
    start(o) {
      const al = Aligner.create(o.model);
      al.reset(o.at || 0);

      const status = (st, d) => { if (o.onStatus) o.onStatus(st, d || ''); };
      if (!SR) { status('failed', 'this browser has no speech recognition'); return null; }

      const local = o.engine === 'local';
      let active = true;
      let rec = null;
      // Hints only where the engine takes them: online rejects them outright.
      let usePhrases = local && typeof window.SpeechRecognitionPhrase === 'function';
      let dictation = false;           // decided by asking available(), below
      let fails = 0;                   // sessions in a row with no words
      let heardWords = false;          // this session produced a result
      let speechAt = 0;                // this session detected speech, and when
      let errored = false;             // this session hit a real error
      let deafTimer = null;
      const phrases = pickPhrases(o.model);

      function stopDeafWatch() { clearTimeout(deafTimer); deafTimer = null; }
      /** Speech heard: if no words follow within deafMs, the engine is deaf. */
      function armDeafWatch(r) {
        speechAt = Date.now();
        stopDeafWatch();
        deafTimer = setTimeout(() => {
          if (!active || heardWords) return;
          if (local) { active = false; try { r.abort(); } catch (e) { /* gone */ } status('failed', DEAF_LOCAL); }
          else { try { r.abort(); } catch (e) { /* gone */ } }
        }, cfg.deafMs);
      }

      function make() {
        const r = new SR();
        r.lang = lang();
        r.continuous = true;
        r.interimResults = true;
        r.maxAlternatives = 1;
        if ('processLocally' in r) r.processLocally = local;
        if (dictation && 'quality' in r) { try { r.quality = 'dictation'; } catch (e) { /* older engine */ } }
        if (usePhrases && 'phrases' in r) {
          try { r.phrases = phrases.map(p => new window.SpeechRecognitionPhrase(p, 3)); }
          catch (e) { usePhrases = false; }
        }
        heardWords = false; speechAt = 0; errored = false;

        r.onstart = () => { note({ k: 'start' }); status('listening'); };
        r.onaudiostart = () => note({ k: 'audiostart' });
        r.onspeechend = () => note({ k: 'speechend' });

        // Speech detected but no words at all, for long enough: the engine is
        // not working, whatever it says. On-device that is permanent (see the
        // header), so say so and stop. Online, start a fresh session.
        r.onspeechstart = () => {
          note({ k: 'speechstart' });
          if (speechAt || heardWords) return;
          armDeafWatch(r);
        };

        r.onresult = (ev) => {
          const items = [];
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            items.push([res.isFinal ? 1 : 0, res[0] ? res[0].transcript : '']);
          }
          note({ k: 'result', from: ev.resultIndex, n: ev.results.length, items });
          // Only words count as hearing. An empty result after speech-start
          // must not disarm the deaf check.
          let any = false;
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            if (res[0] && res[0].transcript && res[0].transcript.trim()) { any = true; break; }
          }
          if (!any) return;
          heardWords = true; fails = 0; stopDeafWatch();
          // Finals are handed over once each; the interims after them are
          // re-sent whole, because the recognizer revises them as it goes.
          let interim = '';
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            const text = res[0] ? res[0].transcript : '';
            if (res.isFinal) o.onResult(al.hear(text, true));
            else interim += ' ' + text;
          }
          if (interim.trim()) o.onResult(al.hear(interim, false));
        };

        r.onerror = (ev) => {
          const code = ev.error || 'unknown';
          note({ k: 'error', code });
          if (code === 'phrases-not-supported') { usePhrases = false; fails = Math.max(0, fails - 1); return; }
          if (code === 'no-speech' || code === 'aborted') return;
          errored = true;
          if (FATAL[code]) {
            active = false; stopDeafWatch();
            status('failed', code === 'language-not-supported' && local
              ? 'the private speech pack is not installed — download it in Settings'
              : FATAL[code]);
            return;
          }
          status('restarting', code);
        };

        r.onend = () => {
          note({ k: 'end', heardWords, fails });
          stopDeafWatch();
          if (!active) { status('stopped'); return; }
          // A session that produced words resets the count; one that did not
          // adds to it. Only a run of empty sessions is a failure — a single
          // network drop, or a long silence, is not.
          if (!heardWords && (speechAt || errored)) fails++;
          if (fails >= cfg.maxFails) {
            active = false;
            status('failed', local ? DEAF_LOCAL : 'the online recognizer cannot be reached');
            return;
          }
          status('restarting');
          const wait = cfg.backoff[Math.min(fails, cfg.backoff.length - 1)];
          setTimeout(() => { if (active) begin(); }, wait);
        };
        return r;
      }

      function begin() {
        note({ k: 'begin', engine: o.engine, dictation, phrases: usePhrases });
        rec = make();
        try { rec.start(); status('starting'); }
        catch (e) { active = false; status('failed', e.message || 'could not start'); }
      }

      // Ask before asking: an engine handed a quality it cannot serve refuses
      // to start, and on-device reports that as "language not supported".
      (async () => {
        if (typeof SR.available === 'function') {
          try { dictation = (await SR.available({ langs: [lang()], processLocally: local, quality: 'dictation' })) === 'available'; }
          catch (e) { dictation = false; }
        }
        if (active) begin();
      })();

      return {
        /** A move by hand: listen around the new place. */
        reset(i) { al.reset(i); },
        /**
         * The leader (sync tones, countdown) is over and the reading starts
         * now. The tones themselves register as speech, and once judged the
         * engine deaf 8 s later, restarting it just as the reader began and
         * losing the first sentence (a phone take). Start the clock again.
         */
        rearm() {
          if (!active || heardWords || !speechAt) return;
          note({ k: 'rearm' });
          armDeafWatch(rec);
        },
        stop() {
          active = false; stopDeafWatch();
          if (rec) { try { rec.abort(); } catch (e) { /* already ended */ } }
          status('stopped');
        },
        isActive() { return active; },
        aligner: al,
      };
    },

    /** Record something from outside, such as where the scroll was. */
    note(e) { note(Object.assign({}, e)); },
    /** The log and enough context to read it. */
    log() {
      return {
        kind: 'gottacue-voice-log', version: 1,
        userAgent: (typeof navigator !== 'undefined' && navigator.userAgent) || '',
        lang: lang(),
        events: vlog.slice(),
      };
    },
    clearLog() { vlog.length = 0; },

    /** Test seam: shorten the timers. */
    _config(c) { Object.assign(cfg, c || {}); },
    _pickPhrases: pickPhrases,
  };
})();

if (typeof module !== 'undefined') module.exports = { Voice };
if (typeof window !== 'undefined') window.Voice = Voice;
