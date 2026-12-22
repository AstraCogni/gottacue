/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Headless tests for the script parser.  Run:  node test/script.test.js */

const {
  parseScript, unitsAt, indexAt, durationSeconds, blockStart,
  speakerOf, isDirection, inlineRuns, W_SPOKEN, W_UNSPOKEN, W_CUE,
} = require('../src/js/script.js');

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

function near(a, b, tol, what) {
  if (!(Math.abs(a - b) <= tol)) throw new Error(`${what || 'value'}: expected ${b} ±${tol}, got ${a}`);
}

const words = m => m.tokens.map(t => t.t);

/* ── Basics ───────────────────────────────────────────────────────────────── */

check('splits plain prose into words', () => {
  const m = parseScript('Hello there general kenobi');
  eq(words(m), ['Hello', 'there', 'general', 'kenobi'], 'tokens');
  eq(m.spokenWords, 4, 'spoken words');
  eq(m.blocks.length, 1, 'blocks');
  eq(m.blocks[0].type, 'para', 'block type');
});

check('never throws on junk', () => {
  for (const junk of [null, undefined, '', '\n\n\n', '***', '[', ']]][[', '\\0']) {
    const m = parseScript(junk);
    ok(Array.isArray(m.tokens), `tokens for ${JSON.stringify(junk)}`);
    ok(Array.isArray(m.errors), 'errors array');
  }
});

check('reports an empty script as an error, not a crash', () => {
  const m = parseScript('   \n  \n');
  eq(m.errors.length, 1, 'error count');
  eq(m.tokens.length, 0, 'tokens');
});

check('blank lines separate blocks; single newlines do not', () => {
  const m = parseScript('one two\nthree four\n\nfive six');
  eq(m.blocks.length, 2, 'blocks');
  eq(m.blocks[0].count, 4, 'first block token count');
  eq(m.blocks[1].count, 2, 'second block token count');
});

check('normalises CRLF', () => {
  const m = parseScript('one\r\n\r\ntwo');
  eq(m.blocks.length, 2, 'blocks');
  eq(words(m), ['one', 'two'], 'tokens');
});

/* ── Speakers ─────────────────────────────────────────────────────────────── */

check('NAME: marks a speaker', () => {
  const m = parseScript('JORDAN: Do you know\n\nMEDIC: I do not');
  eq(m.speakers, ['JORDAN', 'MEDIC'], 'speakers');
  eq(m.blocks[0].type, 'speech', 'block type');
  eq(m.blocks[0].speaker, 'JORDAN', 'speaker');
  eq(words(m), ['Do', 'you', 'know', 'I', 'do', 'not'], 'the name is not a token');
});

check('**NAME:** and **NAME**: both work', () => {
  const a = parseScript('**JORDAN:** hello');
  const b = parseScript('**JORDAN**: hello');
  eq(a.speakers, ['JORDAN'], 'bold-inside form');
  eq(b.speakers, ['JORDAN'], 'bold-outside form');
  eq(words(a), ['hello'], 'a tokens');
  eq(words(b), ['hello'], 'b tokens');
});

check('a lowercase label is not a speaker', () => {
  const m = parseScript('Note: this is just a sentence');
  eq(m.speakers, [], 'speakers');
  eq(m.blocks[0].type, 'para', 'block type');
  ok(words(m).includes('Note:'), 'the label stays in the text');
});

check('a speaker continues across soft line breaks', () => {
  const m = parseScript('JORDAN: one two\nthree four');
  eq(m.blocks.length, 1, 'blocks');
  eq(words(m), ['one', 'two', 'three', 'four'], 'tokens');
});

check('a repeated speaker is listed once, in first-appearance order', () => {
  const m = parseScript('MEDIC: a\n\nJORDAN: b\n\nMEDIC: c');
  eq(m.speakers, ['MEDIC', 'JORDAN'], 'speakers');
});

/* ── Unspoken text ────────────────────────────────────────────────────────── */

check('a fully italic block is stage direction and is not spoken', () => {
  const m = parseScript('*(MEDIC turns, unimpressed)*');
  eq(m.blocks[0].type, 'direction', 'block type');
  eq(m.spokenWords, 0, 'spoken words');
  ok(m.tokens.every(t => t.spoken === 0), 'every token unspoken');
});

check('inline italic is emphasis and stays spoken', () => {
  const m = parseScript('this is *really* important');
  eq(m.blocks[0].type, 'para', 'block type');
  eq(m.spokenWords, 4, 'spoken words');
  eq(words(m), ['this', 'is', 'really', 'important'], 'markers are stripped');
  eq(m.tokens[2].italic, 1, 'the emphasised word is flagged');
});

check('two separate inline italics are not a stage direction', () => {
  ok(!isDirection('*a* and *b*'), 'mixed inline italics');
  ok(isDirection('*a beat*'), 'a real direction');
  ok(isDirection('*x*'), 'the shortest possible direction');
  ok(!isDirection('**bold**'), 'bold is not italic');
});

check('headings are structure, not speech', () => {
  const m = parseScript('## Treatment\n\nGive the drug');
  eq(m.blocks[0].type, 'heading', 'block type');
  eq(m.spokenWords, 3, 'only the prose counts');
  eq(m.title, 'Treatment', 'title comes from the first heading');
});

check('spoken word count excludes headings, directions and cues', () => {
  const m = parseScript(
    '# Title\n\nJORDAN: one two three\n\n*(a beat)*\n\n[B-ROLL: something]\n\nfour five'
  );
  eq(m.spokenWords, 5, 'spoken words');
});

/* ── Cues ─────────────────────────────────────────────────────────────────── */

check('a cue on its own line becomes one token', () => {
  const m = parseScript('[PAUSE 2]');
  eq(m.tokens.length, 1, 'tokens');
  eq(m.tokens[0].cue.kind, 'PAUSE', 'kind');
  eq(m.tokens[0].cue.seconds, 2, 'seconds');
  eq(m.tokens[0].spoken, 0, 'unspoken');
});

check('cue forms: [X], [X arg], [X: arg]', () => {
  const m = parseScript('[EMPHASIS] and [CAMERA 2] and [SECTION: Treatment]');
  const kinds = m.cues.map(c => c.kind);
  eq(kinds, ['EMPHASIS', 'CAMERA', 'SECTION'], 'kinds');
  eq(m.cues[1].arg, '2', 'positional arg');
  eq(m.cues[2].arg, 'Treatment', 'colon arg');
});

check('hyphenated cue names survive', () => {
  const m = parseScript('[B-ROLL: monitor waveform]');
  eq(m.cues[0].kind, 'B-ROLL', 'kind');
  eq(m.cues[0].arg, 'monitor waveform', 'arg');
  eq(m.warnings, [], 'B-ROLL is a known cue');
});

check('an inline cue splits the surrounding words correctly', () => {
  const m = parseScript('before [PAUSE 1] after');
  eq(words(m), ['before', '[PAUSE 1]', 'after'], 'tokens');
  eq(m.tokens[0].spoken, 1, 'before is spoken');
  eq(m.tokens[1].spoken, 0, 'the cue is not');
  eq(m.tokens[2].spoken, 1, 'after is spoken');
});

check('an unknown cue warns but never fails', () => {
  const m = parseScript('[WOBBLE]');
  eq(m.errors, [], 'no errors');
  eq(m.warnings.length, 1, 'one warning');
  ok(/WOBBLE/.test(m.warnings[0]), 'names the cue');
  eq(m.tokens.length, 1, 'still tokenised');
});

check('a non-numeric PAUSE warns and contributes no time', () => {
  const m = parseScript('[PAUSE soon]');
  eq(m.pauseSeconds, 0, 'pause seconds');
  ok(m.warnings.some(w => /PAUSE/.test(w)), 'warns');
});

check('pause seconds accumulate', () => {
  const m = parseScript('[PAUSE 2]\n\nwords here\n\n[PAUSE 1.5]');
  near(m.pauseSeconds, 3.5, 1e-9, 'pause seconds');
});

/* ── Weighting ────────────────────────────────────────────────────────────── */

check('spoken words weigh more than skimmed ones', () => {
  ok(W_SPOKEN > W_UNSPOKEN, 'spoken vs unspoken');
  ok(W_UNSPOKEN > 0, 'unspoken is not free — you still have to read it');
});

check('total weight is the sum of token weights', () => {
  const m = parseScript('one two\n\n*(a beat here)*');
  near(m.totalWeight, 2 * W_SPOKEN + 3 * W_UNSPOKEN, 1e-9, 'total weight');
});

check('duration uses weight, so stage direction does not read as speech', () => {
  const spoken = parseScript('a b c d e f g h i j');
  const direction = parseScript('*(a b c d e f g h i j)*');
  ok(durationSeconds(direction, 120) < durationSeconds(spoken, 120),
     'ten words of direction must estimate shorter than ten spoken words');
});

check('duration adds explicit pauses on top', () => {
  const a = parseScript('one two three four');
  const b = parseScript('one two three four\n\n[PAUSE 10]');
  const diff = durationSeconds(b, 120) - durationSeconds(a, 120);
  ok(diff > 10, `pause plus the cue token itself, got ${diff}`);
});

check('duration is zero for a nonsense wpm rather than infinite', () => {
  const m = parseScript('one two');
  eq(durationSeconds(m, 0), 0, 'zero wpm');
  eq(durationSeconds(m, -5), 0, 'negative wpm');
});

/* ── units <-> index ──────────────────────────────────────────────────────── */

check('unitsAt is monotone and spans the whole weight', () => {
  const m = parseScript('one two\n\n*(beat)*\n\n[PAUSE 1]\n\nthree four five');
  let prev = -Infinity;
  for (let i = 0; i <= m.tokens.length; i += 0.25) {
    const u = unitsAt(m, i);
    ok(u >= prev - 1e-12, `units went backwards at i=${i}`);
    prev = u;
  }
  near(unitsAt(m, 0), 0, 1e-12, 'start');
  near(unitsAt(m, m.tokens.length), m.totalWeight, 1e-12, 'end');
});

check('indexAt inverts unitsAt', () => {
  const m = parseScript('one two\n\n*(beat here now)*\n\n[PAUSE 1]\n\nthree four five six');
  for (let i = 0; i <= m.tokens.length; i += 0.5) {
    near(indexAt(m, unitsAt(m, i)), i, 1e-9, `round trip at i=${i}`);
  }
});

check('index and units clamp outside the script', () => {
  const m = parseScript('one two three');
  eq(unitsAt(m, -5), 0, 'units below zero');
  eq(unitsAt(m, 99), m.totalWeight, 'units past the end');
  eq(indexAt(m, -5), 0, 'index below zero');
  eq(indexAt(m, 99999), m.tokens.length, 'index past the end');
});

check('units and index are safe on an empty script', () => {
  const m = parseScript('');
  eq(unitsAt(m, 3), 0, 'units');
  eq(indexAt(m, 3), 0, 'index');
});

check('blockStart finds the head of the containing block', () => {
  const m = parseScript('JORDAN: one two three\n\nMEDIC: four five');
  eq(blockStart(m, 0), 0, 'first block');
  eq(blockStart(m, 2), 0, 'still the first block');
  eq(blockStart(m, 3), 3, 'second block');
  eq(blockStart(m, 4), 3, 'still the second block');
});

/* ── Inline scanner ───────────────────────────────────────────────────────── */

check('inlineRuns tracks bold and italic state', () => {
  const runs = inlineRuns('plain **bold** and *italic*');
  eq(runs.map(r => r.text), ['plain ', 'bold', ' and ', 'italic'], 'run text');
  eq(runs.map(r => [r.bold, r.italic]), [[false, false], [true, false], [false, false], [false, true]], 'flags');
});

check('snake_case is not italicised', () => {
  const m = parseScript('call parse_script now');
  eq(words(m), ['call', 'parse_script', 'now'], 'tokens');
  eq(m.tokens[1].italic, 0, 'not italic');
});

check('speakerOf rejects a name that is too long to be one', () => {
  ok(speakerOf('JORDAN: hi'), 'a real speaker');
  ok(!speakerOf('THIS IS FAR TOO LONG TO BE A CHARACTER NAME AT ALL: hi'), 'runaway caps');
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  script`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
