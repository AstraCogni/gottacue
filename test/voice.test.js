/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the recognizer controller.  Run:  node test/voice.test.js
 *
 * A scripted stand-in for the browser's SpeechRecognition. Every case here is
 * something a real Chrome 157 recognizer was MEASURED doing on 2026-12-21, fed
 * a TTS reading through a virtual microphone (see the header of voice.js):
 * the online engine dropping a session with 'network', rejecting `phrases`;
 * the on-device engine refusing quality 'dictation', and hearing speech while
 * returning no words at all.
 */

global.Script = require('../src/js/script.js');
global.Aligner = (() => { const a = require('../src/js/aligner.js'); return { create: a.createAligner }; })();

let available = {};               // 'local/default' etc -> answer
const made = [];                  // every recognizer instance, in order

class FakeSR {
  constructor() { this.phrases = []; this.quality = 'command'; this.processLocally = false; this.started = false; made.push(this); }
  start() { this.started = true; }
  abort() { this.aborted = true; this.end(); }
  stop() { this.end(); }
  // driving helpers
  fire(name, ev) { const h = this['on' + name]; if (h) h(ev || {}); }
  say(text, final) {
    const r = [{ transcript: text }]; r.isFinal = !!final;
    this.fire('result', { resultIndex: 0, results: [r] });
  }
  error(code) { this.fire('error', { error: code }); }
  end() { if (this.ended) return; this.ended = true; this.fire('end'); }
}
FakeSR.available = async (o) => available[(o.processLocally ? 'local' : 'cloud') + '/' + (o.quality || 'default')] || 'unavailable';

global.window = { SpeechRecognition: FakeSR, SpeechRecognitionPhrase: class { constructor(p, b) { this.phrase = p; this.boost = b; } } };
global.navigator = { language: 'en-US' };
const { Voice } = require('../src/js/voice.js');
Voice._config({ backoff: [0, 0, 0, 0, 0], deafMs: 40 });

const model = Script.parseScript('Welcome to the teleprompter rehearsal. The reading zone is the bar across the middle of the screen. Microphones everywhere.');

let pass = 0, fail = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); pass++; } catch (e) { fail++; failures.push(`${name}\n    ${e.message}`); }
}
function ok(c, what) { if (!c) throw new Error(what || 'expected truthy'); }
const tick = (ms) => new Promise(r => setTimeout(r, ms || 5));

/** Start a controller and wait for its first recognizer. */
async function start(engine, avail) {
  available = Object.assign({ 'local/default': 'available', 'local/dictation': 'unavailable',
    'cloud/default': 'available', 'cloud/dictation': 'available' }, avail || {});
  made.length = 0;
  const log = { status: [], results: [] };
  const c = Voice.start({ model, engine, at: 0,
    onResult: r => log.results.push(r), onStatus: (s, d) => log.status.push([s, d]) });
  await tick();
  return { c, log, rec: () => made[made.length - 1] };
}
const last = (log) => log.status[log.status.length - 1];

(async () => {
  /* ── what each engine is asked for ────────────────────────────────────── */

  await check('online: asks for dictation (it is available) and sends NO phrase hints (it rejects them)', async () => {
    const { c, rec } = await start('cloud');
    ok(rec().quality === 'dictation', `quality ${rec().quality}`);
    ok(rec().phrases.length === 0, `${rec().phrases.length} phrases sent`);
    ok(rec().processLocally === false, 'processLocally');
    c.stop();
  });

  await check('private: does NOT ask for dictation when available() says it cannot serve it', async () => {
    const { c, rec } = await start('local');
    ok(rec().quality === 'command', `quality ${rec().quality} — the on-device engine refuses dictation`);
    ok(rec().processLocally === true, 'processLocally');
    ok(rec().phrases.length > 0, 'phrase hints are offered on-device');
    c.stop();
  });

  await check('private: does ask for dictation if a future engine says it can', async () => {
    const { c, rec } = await start('local', { 'local/dictation': 'available' });
    ok(rec().quality === 'dictation');
    c.stop();
  });

  /* ── the online engine dropping out ───────────────────────────────────── */

  await check('online: a network drop mid-take reconnects instead of failing', async () => {
    const { c, log, rec } = await start('cloud');
    const first = rec();
    first.fire('start'); first.fire('speechstart'); first.say('welcome to the', false);
    first.error('network'); first.end();
    await tick();
    ok(made.length === 2, `${made.length} sessions`);
    ok(last(log)[0] !== 'failed', `status ${last(log)}`);
    ok(c.isActive(), 'still active');
    c.stop();
  });

  await check('online: gives up only after 5 sessions in a row with no words', async () => {
    const { log, rec } = await start('cloud');
    for (let k = 0; k < 4; k++) { rec().error('network'); rec().end(); await tick(); }
    ok(last(log)[0] !== 'failed', 'failed after 4');
    rec().error('network'); rec().end(); await tick();
    ok(last(log)[0] === 'failed', `status ${JSON.stringify(last(log))}`);
    ok(/cannot be reached/.test(last(log)[1]), last(log)[1]);
  });

  await check('online: words between drops reset the count — a flaky link never kills a take', async () => {
    const { c, log, rec } = await start('cloud');
    for (let round = 0; round < 3; round++) {
      for (let k = 0; k < 4; k++) { rec().error('network'); rec().end(); await tick(); }
      rec().fire('speechstart'); rec().say('the reading zone', true); rec().end(); await tick();
    }
    ok(c.isActive() && last(log)[0] !== 'failed', JSON.stringify(last(log)));
    c.stop();
  });

  await check('long silences (no-speech, session ends) never count as failures', async () => {
    const { c, log, rec } = await start('cloud');
    for (let k = 0; k < 12; k++) { rec().error('no-speech'); rec().end(); await tick(); }
    ok(c.isActive() && last(log)[0] !== 'failed', JSON.stringify(last(log)));
    c.stop();
  });

  /* ── a deaf engine ────────────────────────────────────────────────────── */

  await check('private: speech heard but no words for the deaf window → stops and says to use online', async () => {
    const { c, log, rec } = await start('local');
    rec().fire('start'); rec().fire('speechstart');
    await tick(80);
    ok(last(log)[0] === 'failed', JSON.stringify(last(log)));
    ok(/On, online/.test(last(log)[1]), last(log)[1]);
    ok(!c.isActive(), 'still active');
    const n = made.length; await tick(20);
    ok(made.length === n, 'restarted after failing');
  });

  await check('private: an empty result after speech-start does not cancel the deaf check', async () => {
    const { c, log, rec } = await start('local');
    rec().fire('start'); rec().fire('speechstart');
    await tick(10); rec().say('', false); rec().say('   ', true);
    await tick(80);
    ok(last(log)[0] === 'failed', JSON.stringify(last(log)));
    ok(!c.isActive(), 'still active');
  });

  await check('sync tones heard as speech do not get the engine restarted once the reading starts', async () => {
    // deafMs is 40 in these tests: tones at 0, countdown over at 30, first words at 60.
    const { c, rec } = await start('cloud');
    const first = rec();
    first.fire('start'); first.fire('speechstart');      // the tones
    await tick(30); c.rearm();                            // countdown over
    await tick(30); first.say('welcome if you are', false);
    await tick(60);
    ok(!first.aborted, 'the session was aborted: the reader\'s first words would be lost');
    ok(rec() === first, 'a new session was started');
    c.stop();
  });

  await check('rearm still catches a deaf engine, counting from the end of the countdown', async () => {
    const { c, log, rec } = await start('local');
    rec().fire('start'); rec().fire('speechstart');
    await tick(30); c.rearm();
    await tick(25);
    ok(last(log)[0] !== 'failed', 'judged deaf from the tones, not from the reading');
    await tick(40);
    ok(last(log)[0] === 'failed', JSON.stringify(last(log)));
  });

  await check('the voice log records sessions, results and errors in order, with times', async () => {
    Voice.clearLog();
    const { c, rec } = await start('cloud');
    rec().fire('start'); rec().fire('speechstart'); rec().say('welcome to', false); rec().say('welcome to the', true);
    rec().error('network'); rec().end(); await tick();
    c.stop();
    const L = Voice.log();
    ok(L.kind === 'gottacue-voice-log', 'kind');
    const kinds = L.events.map(e => e.k);
    const want = ['begin', 'start', 'speechstart', 'result', 'result', 'error', 'end'];
    ok(want.every((k, i) => kinds.indexOf(k, i ? kinds.indexOf(want[i - 1]) : 0) >= 0), kinds.join(','));
    const r = L.events.filter(e => e.k === 'result');
    ok(r[1].items[0][0] === 1 && r[1].items[0][1] === 'welcome to the', JSON.stringify(r[1]));
    ok(L.events.find(e => e.k === 'error').code === 'network', 'error code');
    ok(L.events.every(e => typeof e.t === 'number'), 'times');
    Voice.note({ k: 'pos', at: 3 });
    ok(Voice.log().events.pop().k === 'pos', 'outside notes land in the log');
  });

  await check('online: an empty-only session still counts towards giving up', async () => {
    const { c, log, rec } = await start('cloud');
    for (let k = 0; k < 6 && c.isActive(); k++) {
      rec().fire('start'); rec().fire('speechstart'); rec().say('', false); rec().end(); await tick();
    }
    ok(last(log)[0] === 'failed', JSON.stringify(last(log)));
  });

  await check('private: words arriving in time cancel the deaf check', async () => {
    const { c, log, rec } = await start('local');
    rec().fire('start'); rec().fire('speechstart');
    await tick(10); rec().say('welcome to', false);
    await tick(80);
    ok(c.isActive() && last(log)[0] !== 'failed', JSON.stringify(last(log)));
    c.stop();
  });

  await check('online: a deaf session is restarted, not fatal', async () => {
    const { c, log, rec } = await start('cloud');
    rec().fire('start'); rec().fire('speechstart');
    await tick(80);
    ok(made.length >= 2, `${made.length} sessions`);
    ok(c.isActive() && last(log)[0] !== 'failed', JSON.stringify(last(log)));
    c.stop();
  });

  /* ── errors that no retry fixes ───────────────────────────────────────── */

  for (const [code, re] of [['not-allowed', /refused/], ['audio-capture', /no microphone/], ['service-not-allowed', /blocked/]]) {
    await check(`'${code}' fails at once with a plain reason, and does not retry`, async () => {
      const { log, rec } = await start('cloud');
      rec().error(code); rec().end(); await tick();
      ok(made.length === 1, `${made.length} sessions`);
      const f = log.status.find(s => s[0] === 'failed');
      ok(f && re.test(f[1]), JSON.stringify(log.status));
    });
  }

  await check('private without the pack: says to download it', async () => {
    const { log, rec } = await start('local');
    rec().error('language-not-supported'); rec().end(); await tick();
    const f = log.status.find(s => s[0] === 'failed');
    ok(f && /download it in Settings/.test(f[1]), JSON.stringify(log.status));
  });

  await check('phrases-not-supported: retries without hints, and it does not count as a failure', async () => {
    const { c, rec } = await start('local');
    rec().error('phrases-not-supported'); rec().end(); await tick();
    ok(made.length === 2, `${made.length} sessions`);
    ok(rec().phrases.length === 0, 'still sending phrases');
    ok(c.isActive());
    c.stop();
  });

  /* ── plumbing ─────────────────────────────────────────────────────────── */

  await check('words go through the aligner and come out as a position', async () => {
    const { c, log, rec } = await start('cloud');
    rec().fire('start'); rec().say('welcome to the teleprompter rehearsal the reading', false);
    const r = log.results[log.results.length - 1];
    ok(r && r.state === 'tracking' && r.u > 0, JSON.stringify(r));
    c.stop();
  });

  await check('stop() means stopped: no restart when the session ends', async () => {
    const { c, rec } = await start('cloud');
    c.stop(); await tick(20);
    ok(made.length === 1, `${made.length} sessions`);
    void rec;
  });

  for (const f of failures) console.log('  ✗ ' + f);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
