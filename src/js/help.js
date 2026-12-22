/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — help screen

   The format reference and the LLM prompts, inside the app.

   They live here rather than in a file beside the app on purpose. A single HTML
   file that has to be kept next to a markdown file is not a single HTML file,
   and the prompts are the one thing a user cannot work out by using the thing.
   Copy-to-clipboard is the actual workflow — you want the prompt on your
   clipboard on the way to an LLM, not open in another window.

   The prompt text is generated from PROMPTS.md by build.py, so there is one
   source of truth and test/prompts.test.js guards its claims against the parser.
   ───────────────────────────────────────────────────────────────────────────── */

/* The cheat sheet. Cue names here are checked against the parser's KNOWN_CUES
   by test/prompts.test.js, so this table cannot quietly promise a cue that does
   not exist. */
const FORMAT_ROWS = [
  ['a plain paragraph', 'the words you say out loud'],
  ['<b>NAME:</b> a line', 'dialogue, colour-coded. The name must be in CAPITALS'],
  ['<b>##</b> Heading', 'a section marker. Never spoken. The space after ## is required'],
  ['<b>*a whole line in italics*</b>', 'stage direction — displayed, never spoken, left out of the word count'],
  ['<b>*italic*</b> mid-sentence', 'emphasis. Still spoken'],
  ['<b>**bold**</b>', 'emphasis'],
  ['<b>---</b> alone on a line', 'scene break'],
  ['<b>[PAUSE 2]</b>', 'the scroll stops here for two seconds'],
  ['<b>[B-ROLL: x]</b>', 'a production cue. Shown dimmed, never spoken'],
];

const PITFALLS = [
  ['bullet and numbered lists', 'the “-” and “1.” get read aloud'],
  ['[text](https://example.com)', 'read as a cue, and the URL is spoken'],
  ['&gt; blockquotes, | tables |, ```code```', 'the punctuation is spoken'],
  ['##Heading with no space', 'spoken as “##Heading”'],
  ['Alex: instead of ALEX:', 'not a speaker — read out as “Alex colon hello”'],
  ['He paused (thinking) and spoke', 'the parentheses are spoken'],
];

const Help = (function () {
  let el = {};
  let built = false;

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function build() {
    if (built) return;
    built = true;

    el.format.innerHTML = FORMAT_ROWS
      .map(([a, b]) => `<div class="fmt-row"><code>${a}</code><span>${b}</span></div>`)
      .join('');

    el.pitfalls.innerHTML = PITFALLS
      .map(([a, b]) => `<div class="fmt-row"><code class="bad">${a}</code><span>${b}</span></div>`)
      .join('');

    const blocks = (typeof PROMPT_BLOCKS !== 'undefined') ? PROMPT_BLOCKS : [];
    el.prompts.innerHTML = blocks.map((b, i) => `
      <details class="prompt"${i === 0 ? ' open' : ''}>
        <summary>${esc(b.title)}</summary>
        <p class="note">${esc(b.intro)}</p>
        <div class="row">
          <button class="small" data-copy="${i}">Copy prompt</button>
          <span class="note" data-copied="${i}"></span>
        </div>
        <pre>${esc(b.body)}</pre>
      </details>`).join('');

    el.prompts.querySelectorAll('[data-copy]').forEach(btn => {
      btn.addEventListener('click', () => copy(Number(btn.dataset.copy)));
    });
  }

  /**
   * Clipboard, with a fallback. navigator.clipboard needs a secure context, and
   * a file:// page is not guaranteed one — so if it is missing or refuses, fall
   * back to selecting the text so the user can copy it themselves. Silently
   * doing nothing would be the worst outcome.
   */
  function copy(i) {
    const blocks = (typeof PROMPT_BLOCKS !== 'undefined') ? PROMPT_BLOCKS : [];
    const text = blocks[i] && blocks[i].body;
    const note = el.prompts.querySelector(`[data-copied="${i}"]`);
    if (!text) return;

    const done = ok => {
      if (!note) return;
      note.textContent = ok ? 'Copied — paste it with your script.'
                            : 'Select the text below and copy it.';
      note.classList.toggle('warn', !ok);
      setTimeout(() => { note.textContent = ''; note.classList.remove('warn'); }, 4000);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true), () => selectFallback(i, done));
      return;
    }
    selectFallback(i, done);
  }

  function selectFallback(i, done) {
    const pre = el.prompts.querySelectorAll('pre')[i];
    if (!pre) { done(false); return; }
    try {
      const range = document.createRange();
      range.selectNodeContents(pre);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      done(document.execCommand && document.execCommand('copy'));
    } catch (e) {
      done(false);
    }
  }

  return {
    FORMAT_ROWS,
    PITFALLS,
    init() {
      el = { format: $('help-format'), pitfalls: $('help-pitfalls'), prompts: $('help-prompts') };
    },
    show() { build(); },
  };
})();

if (typeof module !== 'undefined') module.exports = { Help, FORMAT_ROWS, PITFALLS };
if (typeof window !== 'undefined') window.Help = Help;
