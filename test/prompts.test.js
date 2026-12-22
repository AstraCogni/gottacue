/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* Every factual claim PROMPTS.md makes about the format.  Run: node test/prompts.test.js
 *
 * PROMPTS.md tells an LLM how to format a script. If the parser and that
 * document ever disagree, people get scripts that read punctuation aloud on
 * camera — and nothing else in the suite would notice, because the parser
 * would still be behaving "correctly".
 *
 * So each claim is asserted here, including the failure modes the document
 * warns about. If you change the parser, this is what tells you which lines of
 * PROMPTS.md to rewrite.
 */

const { parseScript } = require('../src/js/script.js');
const fs = require('fs');
const path = require('path');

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

const spokenWords = md => parseScript(md).tokens.filter(t => t.spoken).map(t => t.t);
const allWords = md => parseScript(md).tokens.map(t => t.t);
const firstType = md => (parseScript(md).blocks[0] || {}).type;

/* ── "Plain paragraphs are the words I say out loud" ──────────────────────── */

check('a plain paragraph is spoken', () => {
  eq(firstType('Hello there'), 'para', 'block type');
  eq(spokenWords('Hello there'), ['Hello', 'there'], 'spoken');
});

check('a blank line starts a new block; a line break inside one does not', () => {
  eq(parseScript('one\ntwo').blocks.length, 1, 'soft break stays in one block');
  eq(parseScript('one\n\ntwo').blocks.length, 2, 'blank line splits');
});

/* ── Structure that is never spoken ───────────────────────────────────────── */

check('## Heading is a section and is not spoken', () => {
  eq(firstType('## Treatment'), 'heading', 'block type');
  eq(spokenWords('## Treatment'), [], 'nothing spoken');
});

check('a whole line in italics is stage direction and is not spoken', () => {
  eq(firstType('*(ALEX checks the monitor)*'), 'direction', 'block type');
  eq(spokenWords('*(ALEX checks the monitor)*'), [], 'nothing spoken');
});

check('--- alone is a scene break', () => {
  eq(firstType('---'), 'break', 'block type');
});

check('[PAUSE 2] is a two-second beat and is not spoken', () => {
  const m = parseScript('[PAUSE 2]');
  eq(m.cues[0].kind, 'PAUSE', 'kind');
  eq(m.cues[0].seconds, 2, 'seconds');
  eq(m.spokenWords, 0, 'not spoken');
  // PROMPTS.md tells people this holds the scroll. transport.test.js proves it
  // does; this is the link between the promise and the parser data it needs.
  ok(m.pauseSeconds === 2, 'the duration the transport will hold for');
});

check('the documented production cues are all recognised', () => {
  // PROMPTS.md lists exactly these. An unlisted one would warn.
  for (const cue of ['[B-ROLL: monitor]', '[SLIDE: title]', '[CAMERA 2]',
                     '[SECTION: name]', '[EMPHASIS]', '[SLOW]', '[PAUSE 1]']) {
    const m = parseScript(cue);
    eq(m.warnings, [], `${cue} should be a known cue`);
    eq(m.spokenWords, 0, `${cue} should not be spoken`);
  }
});

check('an unrecognised tag warns and does nothing, but never fails', () => {
  const m = parseScript('[WOBBLE]');
  eq(m.errors, [], 'no errors');
  eq(m.warnings.length, 1, 'one warning');
  eq(m.spokenWords, 0, 'not spoken');
});

check('headings and stage direction are left out of the word count', () => {
  const m = parseScript('## Title\n\n*(a beat)*\n\nthese four words only');
  eq(m.spokenWords, 4, 'spoken word count');
});

/* ── Speakers ─────────────────────────────────────────────────────────────── */

check('NAME: in capitals is a speaker, and the name is not spoken', () => {
  const m = parseScript('ALEX: hello there');
  eq(m.blocks[0].type, 'speech', 'block type');
  eq(m.speakers, ['ALEX'], 'speakers');
  eq(allWords('ALEX: hello there'), ['hello', 'there'], 'the name is not a token');
});

check('emphasis mid-sentence is still spoken', () => {
  eq(spokenWords('this is *really* important'), ['this', 'is', 'really', 'important'], 'italic');
  eq(spokenWords('this is **really** important'), ['this', 'is', 'really', 'important'], 'bold');
});

/* ── The documented failure modes ─────────────────────────────────────────── *
 * Each of these is something PROMPTS.md explicitly warns an LLM not to do.
 * If any stops being true, that warning has become a lie.                     */

check('WARNED: bullet list — the dash is spoken', () => {
  ok(spokenWords('- first point').includes('-'), 'the "-" should be spoken aloud');
});

check('WARNED: numbered list — the number is spoken', () => {
  ok(spokenWords('1. first point').includes('1.'), 'the "1." should be spoken aloud');
});

check('WARNED: a markdown link is read as a cue and the URL is spoken', () => {
  const m = parseScript('see [the docs](https://example.com)');
  ok(m.warnings.length > 0, 'should warn about an unrecognised cue');
  ok(m.tokens.some(t => t.cue), 'the bracketed text is parsed as a cue');
  ok(m.tokens.some(t => t.spoken && t.t.includes('example.com')), 'the URL is spoken');
});

check('WARNED: a blockquote marker is spoken', () => {
  ok(spokenWords('> quoted line').includes('>'), 'the ">" should be spoken');
});

check('WARNED: table pipes are spoken', () => {
  ok(spokenWords('| a | b |').includes('|'), 'the pipes should be spoken');
});

check('WARNED: code fence backticks are spoken', () => {
  ok(spokenWords('```\nx = 1\n```').some(w => w.includes('`')), 'the backticks should be spoken');
});

check('WARNED: ## with no space is spoken literally', () => {
  eq(firstType('##Treatment'), 'para', 'not treated as a heading');
  ok(spokenWords('##Treatment').includes('##Treatment'), 'spoken with the hashes');
});

check('WARNED: a lowercase speaker name is not a speaker', () => {
  const m = parseScript('Alex: hello there');
  eq(m.speakers, [], 'no speakers');
  ok(allWords('Alex: hello there').includes('Alex:'), 'the label is spoken');
});

check('WARNED: a capitalised label becomes a character', () => {
  eq(parseScript('NOTE: check this').speakers, ['NOTE'], 'NOTE is read as a speaker');
});

check('WARNED: a parenthetical inside a paragraph is spoken', () => {
  ok(spokenWords('He paused (thinking) and spoke').includes('(thinking)'), 'spoken');
});

check('WARNED: partial italics are emphasis, not stage direction', () => {
  const m = parseScript('He said *quietly* and left');
  eq(m.blocks[0].type, 'para', 'not a direction block');
  ok(m.spokenWords > 0, 'still spoken');
});

/* ── The document itself ──────────────────────────────────────────────────── */

check('PROMPTS.md exists and covers each prompt and the cheat sheet', () => {
  const md = fs.readFileSync(path.join(__dirname, '..', 'PROMPTS.md'), 'utf8');
  for (const heading of ['Format a script I already wrote',
                         'Rewrite it so it sounds right spoken aloud',
                         'Turn it into a two-person script',
                         'My script is displaying wrong',
                         'The format, for humans']) {
    ok(md.includes(heading), `PROMPTS.md is missing the "${heading}" section`);
  }
  ok(md.split('[PASTE YOUR').length - 1 >= 4, 'every prompt needs a paste marker');
});

check('PROMPTS.md names only cues the parser actually knows', () => {
  const md = fs.readFileSync(path.join(__dirname, '..', 'PROMPTS.md'), 'utf8');
  const known = require('../src/js/script.js').KNOWN_CUES;
  const cited = new Set();
  for (const m of md.matchAll(/\[([A-Z][A-Z0-9-]*)(?::| \d|\])/g)) cited.add(m[1]);
  // Deliberate placeholders in the prose, not cues being claimed to exist.
  for (const placeholder of ['PASTE', 'TAG']) cited.delete(placeholder);
  for (const c of cited) ok(known.includes(c), `PROMPTS.md cites [${c}], which the parser does not know`);
  ok(cited.size >= 5, `expected the document to cite several cues, saw ${cited.size}`);
});

/* ── The in-app help ──────────────────────────────────────────────────────── *
 * The help screen ships inside the single file, so it is the version most
 * people will actually read. It must not promise anything the parser does not
 * do.                                                                        */

const { FORMAT_ROWS, PITFALLS } = require('../src/js/help.js');

check('the in-app cheat sheet only names cues the parser knows', () => {
  const known = require('../src/js/script.js').KNOWN_CUES;
  const text = FORMAT_ROWS.map(r => r.join(' ')).join(' ');
  for (const m of text.matchAll(/\[([A-Z][A-Z0-9-]*)(?::| \d|\])/g)) {
    ok(known.includes(m[1]), `the help screen cites [${m[1]}], which the parser does not know`);
  }
});

check('the in-app cheat sheet covers the whole format', () => {
  const text = FORMAT_ROWS.map(r => r.join(' ')).join(' ');
  for (const bit of ['NAME:', '##', 'italics', 'bold', '---', 'PAUSE', 'B-ROLL']) {
    ok(text.includes(bit), `the help screen never mentions ${bit}`);
  }
});

check('the in-app pitfalls match the ones the parser actually has', () => {
  const text = PITFALLS.map(r => r.join(' ')).join(' ').toLowerCase();
  // Each of these is asserted against the real parser earlier in this file.
  for (const bit of ['list', 'http', 'table', '##heading', 'alex:', '(thinking)']) {
    ok(text.includes(bit), `the help screen omits the "${bit}" pitfall`);
  }
});

check('[PAUSE 2] is described as stopping the scroll, not just estimating', () => {
  const row = FORMAT_ROWS.find(r => r[0].includes('PAUSE'));
  ok(row, 'PAUSE is listed');
  ok(/stops|holds|pause/i.test(row[1]), `expected the row to say it stops, got "${row[1]}"`);
});

check('build.py extracts every prompt from PROMPTS.md into the app', () => {
  const generated = require('path').join(__dirname, '..', 'src', 'js', 'prompts.js');
  ok(fs.existsSync(generated), 'src/js/prompts.js has not been generated — run build.py');
  const src = fs.readFileSync(generated, 'utf8');
  const md = fs.readFileSync(path.join(__dirname, '..', 'PROMPTS.md'), 'utf8');
  const sections = (md.match(/^## \d+\. /gm) || []).length;
  const blocks = JSON.parse(src.slice(src.indexOf('['), src.lastIndexOf(']') + 1));
  eq(blocks.length, sections, 'every numbered prompt should reach the app');
  for (const b of blocks) {
    ok(b.title && b.body, 'each block needs a title and a body');
    ok(b.body.includes('[PASTE YOUR'), `"${b.title}" lost its paste marker`);
  }
});

/* ── Report ───────────────────────────────────────────────────────────────── */

console.log(`\n  prompts`);
for (const f of failures) console.log(`    ✗ ${f}`);
console.log(`\n  ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
