/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the slate.  Run: node test/slate.test.js
 *
 * The timing is the product here. A slate whose bursts are not evenly spaced is
 * not just imprecise, it is actively misleading: uneven gaps look exactly like
 * clock drift between devices, which is the thing the slate exists to reveal.
 * So the spacing is asserted to be exact, and asserted on the AUDIO clock,
 * because that is what the bursts are actually scheduled against.
 */

const { Slate, planSlate, TONES, LEAD_MS, GAP_MS, TONE_MS } = require('../src/js/slate.js');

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

/** Minimal Web Audio stand-in that records when each source was scheduled. */
function stubContext(state) {
  const started = [];
  const passthrough = { connect(n) { return n; } };
  return {
    state: state || 'running',
    sampleRate: 48000,
    currentTime: 100,
    resume() { if (this.state === 'suspended') this.state = 'running'; },
    destination: {},
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; },
    createBufferSource() {
      return { buffer: null, connect: passthrough.connect,
               start(t) { started.push({ kind: 'noise', t }); }, stop() {} };
    },
    createGain() {
      return {
        gain: {
          value: 0,
          setValueAtTime() {},
          linearRampToValueAtTime() {},
          exponentialRampToValueAtTime() {},
        },
        connect: passthrough.connect,
      };
    },
    createBiquadFilter() {
      return { type: '', frequency: { setValueAtTime() {} }, connect: passthrough.connect };
    },
    createDynamicsCompressor() {
      const param = () => ({ setValueAtTime() {} });
      return { threshold: param(), knee: param(), ratio: param(),
               attack: param(), release: param(), connect: passthrough.connect };
    },
    createOscillator() {
      const o = { type: '', frequency: { setValueAtTime() {} }, connect: passthrough.connect,
                  start(t) { started.push({ kind: 'osc', t, type: o.type, hz: o._hz }); },
                  stop() {}, _hz: 0 };
      o.frequency.setValueAtTime = (v) => { o._hz = v; };
      return o;
    },
    _started: started,
  };
}

function withAudio(state, fn) {
  const prev = global.window;
  const ctx = stubContext(state);
  global.window = { AudioContext: function () { return ctx; } };
  Slate._resetAudio();
  try { return fn(ctx); } finally { global.window = prev; Slate._resetAudio(); }
}

/* ── The plan ─────────────────────────────────────────────────────────────── */

check('three bursts, one second apart, is the default shape', () => {
  const p = planSlate({ count: 3 });
  eq(p.count, 3, 'count');
  eq(p.marks.map(m => m.at), [LEAD_MS, LEAD_MS + 1000, LEAD_MS + 2000], 'offsets');
  eq(p.duration, LEAD_MS + 2000 + GAP_MS, 'duration');
});

check('the gaps between bursts are exactly equal', () => {
  // Uneven gaps are indistinguishable from device clock drift, which is the
  // one thing the series is meant to make visible.
  for (const count of [2, 3, 4, 8]) {
    const at = planSlate({ count, intervalMs: 1000 }).marks.map(m => m.at);
    const gaps = at.slice(1).map((v, i) => v - at[i]);
    eq(new Set(gaps).size, 1, `count ${count}: gaps should all be identical, got ${gaps}`);
    eq(gaps[0], 1000, `count ${count}: gap length`);
  }
});

check('the last burst is flagged, and only the last', () => {
  const p = planSlate({ count: 4 });
  eq(p.marks.map(m => m.last), [false, false, false, true], 'last flags');
});

check('count is clamped to something sane', () => {
  eq(planSlate({ count: 0 }).count, 1, 'floor');
  eq(planSlate({ count: 99 }).count, 8, 'ceiling');
  eq(planSlate({}).count, 3, 'default');
});

check('interval, lead and gap are all overridable', () => {
  const p = planSlate({ count: 2, intervalMs: 500, leadMs: 0, gapMs: 0 });
  eq(p.marks.map(m => m.at), [0, 500], 'offsets');
  eq(p.duration, 500, 'duration');
});

check('a single burst still has a sane duration', () => {
  const p = planSlate({ count: 1, leadMs: 100, gapMs: 200 });
  eq(p.marks.map(m => m.at), [100], 'offsets');
  eq(p.duration, 300, 'duration');
});

check('an absurd interval is floored rather than accepted', () => {
  ok(planSlate({ intervalMs: 1 }).intervalMs >= 200, 'too short to distinguish by eye');
});

/* ── Scheduling ───────────────────────────────────────────────────────────── */

check('every burst is scheduled on the audio clock, not with timers', () => {
  withAudio('running', ctx => {
    Slate.cancel();
    const p = Slate.run({ count: 3, intervalMs: 1000, leadMs: 0, gapMs: 0 });
    ok(p, 'run returned a plan');

    const noise = ctx._started.filter(s => s.kind === 'noise').map(s => s.t);
    eq(noise.length, 3, 'one transient per burst');
    for (const t of noise) ok(t >= ctx.currentTime, 'scheduled in the future');

    // Sample-accurate spacing is the whole reason these go on the audio clock.
    const gaps = noise.slice(1).map((v, i) => +(v - noise[i]).toFixed(6));
    eq(gaps, [1, 1], 'one second between bursts, exactly');
    Slate.cancel();
  });
});

check('each burst is a transient plus an audible tonal body', () => {
  withAudio('running', ctx => {
    Slate.cancel();
    Slate.run({ count: 2, leadMs: 0, gapMs: 0 });
    eq(ctx._started.filter(s => s.kind === 'noise').length, 2, 'one transient per burst');
    // Two oscillators per burst: a single sine vanishes into room tone, and a
    // 6ms tick reads quiet however loud it is, so the body carries the volume.
    eq(ctx._started.filter(s => s.kind === 'osc').length, 4, 'two tones per burst');
    Slate.cancel();
  });
});

check('the default voice is sine, not square', () => {
  // Square waves are full of odd harmonics that land in the 2-5kHz band the
  // ear is most sensitive to. Sustaining that for 150ms is what made the first
  // version shrill, and none of it contributes anything to alignment.
  eq(TONES.warm.type, 'sine', 'warm waveform');
  ok(TONES.warm.freqs.every(f => f[0] < 900), 'warm stays below the harsh band');
});

check('warm is the voice actually scheduled by default', () => {
  withAudio('running', ctx => {
    Slate.cancel();
    Slate.run({ count: 1, leadMs: 0, gapMs: 0 });
    const oscs = ctx._started.filter(s => s.kind === 'osc');
    eq(oscs.length, 2, 'two voices');
    ok(oscs.every(o => o.type === 'sine'), `expected sines, got ${oscs.map(o => o.type)}`);
    Slate.cancel();
  });
});

check('bright can be asked for explicitly', () => {
  withAudio('running', ctx => {
    Slate.cancel();
    Slate.run({ count: 1, leadMs: 0, gapMs: 0, tone: 'bright' });
    const oscs = ctx._started.filter(s => s.kind === 'osc');
    ok(oscs.every(o => o.type === 'square'), 'square voices');
    Slate.cancel();
  });
});

check('an unknown tone name falls back to warm rather than failing', () => {
  withAudio('running', ctx => {
    Slate.cancel();
    Slate.run({ count: 1, leadMs: 0, gapMs: 0, tone: 'nonsense' });
    ok(ctx._started.filter(s => s.kind === 'osc').every(o => o.type === 'sine'), 'warm');
    Slate.cancel();
  });
});

check('changing the tone does not change the alignment transient', () => {
  // The spike is the whole sync mechanism; the voice must be cosmetic.
  for (const tone of ['warm', 'bright']) {
    withAudio('running', ctx => {
      Slate.cancel();
      Slate.run({ count: 3, intervalMs: 1000, leadMs: 0, gapMs: 0, tone });
      const noise = ctx._started.filter(s => s.kind === 'noise').map(s => s.t);
      eq(noise.length, 3, `${tone}: one transient per burst`);
      const gaps = noise.slice(1).map((v, i) => +(v - noise[i]).toFixed(6));
      eq(gaps, [1, 1], `${tone}: spacing unchanged`);
      Slate.cancel();
    });
  }
});

check('the tonal body is long enough to be heard, the transient short enough to align on', () => {
  ok(TONE_MS >= 100, `tone body ${TONE_MS}ms is too short to read as loud`);
  ok(require('../src/js/slate.js').BURST_MS <= 10, 'the alignment transient must stay sharp');
});

check('the test tone plays a single burst on demand', () => {
  withAudio('running', ctx => {
    Slate._resetAudio();
    ok(Slate.test(), 'reported success');
    eq(ctx._started.filter(s => s.kind === 'noise').length, 1, 'exactly one burst');
  });
});

check('the test tone reports failure when audio is blocked', () => {
  const prev = global.window;
  global.window = {};
  Slate._resetAudio();
  try {
    ok(!Slate.test(), 'reported failure');
    ok(Slate.status().length > 0, 'gave a reason');
  } finally { global.window = prev; Slate._resetAudio(); }
});

/* ── Failing loudly ───────────────────────────────────────────────────────── */

check('blocked audio refuses rather than pretending', () => {
  // A slate you believe happened and did not is worse than never trying: you
  // would finish the shoot with no sync reference and no idea.
  const prev = global.window;
  global.window = {};                       // no Web Audio at all
  Slate._resetAudio();
  try {
    let told = 'unset';
    const p = Slate.run({ count: 3 }, plan => { told = plan; });
    eq(p, null, 'run reports failure');
    eq(told, null, 'the callback is told it did not play');
    ok(Slate.status().length > 0, 'a reason is available');
    ok(!Slate.isRunning(), 'not left in a running state');
  } finally { global.window = prev; }
});

check('the failure reason is human-readable', () => {
  const prev = global.window;
  global.window = {};
  Slate._resetAudio();
  try {
    Slate.run({ count: 1 });
    ok(/audio/i.test(Slate.status()), `expected the reason to mention audio, got "${Slate.status()}"`);
  } finally { global.window = prev; }
});

check('cancel reports whether anything was actually stopped', () => {
  withAudio('running', () => {
    Slate.cancel();
    ok(!Slate.cancel(), 'nothing running');
    Slate.run({ count: 3, intervalMs: 1000, leadMs: 500, gapMs: 500 });
    ok(Slate.isRunning(), 'running');
    ok(Slate.cancel(), 'reported that it stopped something');
    ok(!Slate.isRunning(), 'stopped');
  });
});

/* ── Async tail ───────────────────────────────────────────────────────────── */

function report() {
  console.log(`\n  slate`);
  for (const f of failures) console.log(`    ✗ ${f}`);
  console.log(`\n  ${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
}

/* Set up by hand rather than through withAudio(): that helper tears the audio
   context down in a finally block, which would cancel this run before its
   callback could ever fire. */
const asyncCtx = stubContext('running');
global.window = { AudioContext: function () { return asyncCtx; } };
Slate._resetAudio();

Slate.run({ count: 2, intervalMs: 200, leadMs: 0, gapMs: 0 }, plan => {
  check('the callback fires after the last burst, with the plan', () => {
    ok(plan, 'a plan was handed back');
    eq(plan.count, 2, 'count');
    eq(plan.duration, 200, 'duration');
  });
  check('it is no longer running once done', () => ok(!Slate.isRunning(), 'stopped'));
  report();
});

// If the callback never fires, fail loudly instead of exiting silently.
setTimeout(() => {
  check('the callback fired at all', () => ok(false, 'the done callback never ran'));
  report();
}, 3000).unref && setTimeout(() => {}, 0);
