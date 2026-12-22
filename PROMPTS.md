# Prompts for formatting a script with an LLM

Copy one of these into ChatGPT, Claude, Gemini or whatever you use, paste your
script under it, and you will get something this teleprompter displays properly.

You do not need any of this to use the app — plain text works fine. These just
save you from formatting by hand, and from the handful of things that quietly
read aloud as gibberish.

---

## 1. Format a script I already wrote

The one you will use most. It formats without rewriting.

````
You are formatting a script for a teleprompter. Convert the text below into the
teleprompter's format. This is a formatting job: do not change my wording,
shorten anything, or add content.

THE FORMAT

Plain paragraphs are the words I say out loud. Everything else is structure or
a note to me, and is never spoken.

  Blank line          Starts a new block. Line breaks inside a block are
                      ignored, so wrap lines wherever is convenient.

  ## Section name     A heading. The space after ## is required. Not spoken.

  NAME: dialogue      A speaker. The name MUST be in capitals, and the colon
                      must follow it immediately. Everything after the colon is
                      spoken. Use this only for scripts with more than one
                      person talking.

  *A whole line in    Stage direction: I read it, I never say it. The line must
  italics*            be italic from end to end, and must not contain any other
                      asterisk.

  **bold**            Emphasis inside a sentence. Still spoken.
  *italic*

  ---                 Scene break, alone on its own line.

  [PAUSE 2]           A two-second beat. Any number works.

  [B-ROLL: monitor]   Production cues. Shown dimmed, never spoken. Also
  [SLIDE: title]      [CAMERA 2], [SECTION: name], [EMPHASIS], [SLOW].
  [CAMERA 2]

NEVER USE THESE — each one gets read aloud as literal words:

  - bullet lists and 1. numbered lists   the "-" and "1." are spoken
  [text](https://example.com)            parsed as a cue; the URL is spoken
  > blockquotes                          the ">" is spoken
  | tables |                             the pipes are spoken
  ```code fences```                      the backticks are spoken
  ##Heading with no space                spoken as "##Heading"
  He paused (thinking) and spoke         the parentheses are spoken

  For that last one: put stage direction on its own line in italics instead.

RULES

- Keep every word I wrote. Fix only formatting.
- Break long paragraphs at natural breathing points. A block of four or five
  lines is comfortable; a wall of text is not.
- Write numbers, symbols and abbreviations the way they should be said out
  loud: "twenty twenty six", "about fifteen percent", "for example".
- If something in my text is clearly a note to myself rather than something I
  would say, make it a stage direction on its own line in italics.
- If you are unsure whether a line is spoken, leave it as a spoken paragraph.

Return only the formatted script, in a code block. No commentary.

Here is my script:

[PASTE YOUR SCRIPT HERE]
````

---

## 2. Rewrite it so it sounds right spoken aloud

Writing that reads well on a page often sounds stiff out loud. This one changes
the words, so read the result before you record it.

````
You are a script editor preparing text to be read aloud on camera from a
teleprompter. Rewrite the script below so it sounds natural spoken, then format
it using the rules at the end.

REWRITING

- Use contractions. "You will" becomes "you'll" unless the emphasis matters.
- Short sentences. Break any sentence that needs a comma to stay upright.
- Put the point first, then the explanation. A listener cannot re-read.
- Cut nested clauses and parentheses. Make them their own sentence or drop them.
- Replace written-only constructions: "the aforementioned", "as noted above",
  "see below", "i.e.", "e.g.", "etc."
- Say numbers as words when they will be spoken: "about a third", not "~33%".
- Keep my meaning and my voice. Do not add jokes, filler or new claims.
- Do not invent facts. If something needs a number I did not give you, leave a
  stage direction saying so rather than making one up.

FORMATTING

Plain paragraphs are spoken. Blank line between blocks. `## Heading` for
sections (space required, not spoken). `*A whole line in italics*` is stage
direction and is never spoken. `**bold**` for emphasis. `[PAUSE 2]` for a beat.
`NAME:` in capitals for dialogue.

Never use bullet lists, numbered lists, markdown links, tables, blockquotes or
code fences — every one of them gets read aloud as literal characters.

Return two things:
1. The rewritten script, formatted, in a code block.
2. A short list of anything you changed that alters meaning, so I can check it.

Here is my script:

[PASTE YOUR SCRIPT HERE]
````

---

## 3. Turn it into a two-person script

Both people read from the same screen, so each speaker gets their own colour.

````
Turn the material below into a two-person script for camera. Both people read
from the same teleprompter, so it must work as a real back-and-forth rather
than two monologues.

- Two speakers. Use the names I give you, or ALEX and SAM if I gave none.
- Speaker names go in CAPITALS followed by a colon: `ALEX: ...`
- Alternate often. Long uninterrupted speeches are hard to read off a shared
  prompter and dull to watch.
- Give each person a reason to speak: one asks, doubts, or reframes; the other
  answers. Do not just split the paragraphs in half.
- Keep it spoken, not written. Contractions, short sentences, no nested clauses.
- Keep all the substance from my material. Do not add new claims.
- Stage direction goes on its own line in italics: *(SAM checks the monitor)*
- Use `[PAUSE 2]` where a beat helps the timing.
- `## Headings` mark sections and are not spoken.

Never use bullet lists, numbered lists, markdown links, tables, blockquotes or
code fences — they get read aloud as literal characters.

Return only the script, in a code block.

Here is the material:

[PASTE YOUR MATERIAL HERE]
````

---

## 4. My script is displaying wrong — what did I do?

For when something is showing up dimmed, or being spoken when it should not be.

````
Below is a script for a teleprompter that uses the format described here. Find
everything that will display or read incorrectly, explain why in one line each,
then give me the corrected script.

THE FORMAT
- Plain paragraphs are spoken aloud.
- Blank line separates blocks; line breaks inside a block are ignored.
- `## Heading` is a section and is not spoken. The space after ## is required.
- `NAME:` at the start of a line is a speaker. The name must be in CAPITALS.
- `*A whole line in italics*` is stage direction: displayed, never spoken. It
  must be italic end to end and contain no other asterisk.
- `**bold**` and `*italic*` mid-sentence are emphasis and are still spoken.
- `---` alone is a scene break.
- `[PAUSE 2]` is a beat. `[B-ROLL: x]`, `[SLIDE: x]`, `[CAMERA 2]`,
  `[SECTION: x]`, `[EMPHASIS]`, `[SLOW]` are production cues, never spoken.
- Any other `[TAG]` is unrecognised: it shows dimmed and does nothing.

THINGS THAT SILENTLY GO WRONG
- Bullet or numbered lists: "-" and "1." are spoken as words.
- `[text](https://example.com)`: read as a cue, and the URL is spoken.
- Blockquotes, tables and code fences: the punctuation is spoken.
- `##Heading` with no space: spoken as "##Heading".
- A speaker name not in capitals: treated as an ordinary spoken sentence, so
  "Alex: hello" is read out as "Alex colon hello".
- A capitalised label that is not a speaker, like "NOTE: check this", is
  treated as a character called NOTE.
- Parenthetical asides inside a spoken paragraph are spoken.
- Italics that are only part of a block are emphasis, not stage direction, so
  they will be read aloud.

Return: a list of problems, then the corrected script in a code block.

Here is my script:

[PASTE YOUR SCRIPT HERE]
````

---

## The format, for humans

If you would rather do it yourself:

| You write | You get |
|---|---|
| plain paragraph | the words you say |
| `## Heading` | a section marker, not spoken |
| `NAME: line` | dialogue, colour-coded per speaker. Name must be CAPITALS |
| `*whole line italic*` | stage direction — displayed, never spoken |
| `*italic*` mid-sentence | emphasis, still spoken |
| `**bold**` | emphasis |
| `---` | scene break |
| `[PAUSE 2]` | a two-second beat |
| `[B-ROLL: x]` | a production cue, dimmed, not spoken |

Blank lines separate blocks. Line breaks inside a block do not matter.

Stage direction and headings are left out of the word count and the duration
estimate, because you do not say them.

Anything the app cannot parse shows up as a note under the editor before you
start, not as a surprise on camera.
