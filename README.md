# GottaCue

**Your words. Your pace. Your cue.**

*A teleprompter by AstraCogni*

A teleprompter that runs from a single HTML file. No install, no server, no
account, no network. Double-click it and it works — including on a locked-down
work laptop where you cannot install anything. (The exceptions are both in the
optional voice follow: its online mode sends microphone audio to the browser
maker while you prompt, and its private mode needs a one-time speech-pack
download by the browser. The app says so wherever they are offered.)

Built for narration and for **two-person pieces read off one screen**, which is
how a two-hander is normally shot: one prompter under the camera, both people
reading it.

It can also **follow your voice**: the scroll moves at your pace, waits when
you pause or ad-lib, and finds you again when you read any line.

**Status**: beta. The engine and controls are verified against a real browser
layout, and voice follow against Chrome's real speech recognizer. It has been
used hands-on by one person, not yet by a wider group. See
[Not done](#not-done).

![The prompter, mid-script](docs/media/screenshot-prompter.png)

Each speaker gets a colour, both at full brightness, because two people read
the same screen. The line across the middle is the reading zone — put it level
with your lens.

![The editor](docs/media/screenshot-editor.png)

---

## Run it

Download `docs/index.html` and open it. That is the whole application — one
self-contained file with nothing pointing outside itself.

To build it from source, or to develop:

```bash
python3 build.py                 # -> docs/index.html
python3 package.py               # -> dist/GottaCue.html, for releases
python3 package.py --zip         # also a zip, for systems that block .html
./run-tests.sh                   # 359 checks, no dependencies

python3 -m http.server 8101 --directory src
# http://localhost:8101/
```

`docs/index.html` and `dist/GottaCue.html` are the same file. The first
keeps that name so GitHub Pages can serve a live demo from `docs/`; the second
exists because "index.html" is a poor thing to find in your Downloads folder.

**Nothing ships alongside it.** The format reference and the LLM prompts are
*inside* the app, under **Help** — a single file that has to be kept next to a
README is not a single file. `--zip` exists only for mail systems and intranets
that block bare `.html`, and carries the same one file plus a plain-text note.

Both paths run the same code. `src/` is kept servable as well, but a `file://`
page **can** use the microphone in current Chrome (157, measured 2026-12-21): it
counts as a secure context and gets an ordinary permission prompt. What `file://`
cannot do is read files beside it or load an audio worklet from a `blob:` URL,
so anything voice-following needs must be inlined or use `data:` URLs.

---

## Script format

Markdown. Paste from a document and it will mostly just work — pasting is
forced to plain text, because Word and Google Docs put HTML on the clipboard.

```markdown
## Section heading

Plain paragraphs are what you say.

*(Italics on their own line are stage direction: read, never spoken.)*

ALEX: A line starting with an ALL-CAPS name and a colon is dialogue.

SAM: Each speaker gets their own colour.

[PAUSE 2]
[B-ROLL: what you are describing]
```

| Syntax | Meaning |
|---|---|
| `NAME:` at line start | speaker. Must be ALL CAPS, which is what stops "Note: see below" becoming a character. `**NAME:**` also works |
| `## Heading` | section |
| `*italics alone on a line*` | **stage direction — read, never spoken.** Left out of the word count and weighted lighter in the timing |
| `*italic* mid-sentence` | emphasis, still spoken |
| `**bold**` | emphasis |
| `---` | scene break |
| `[PAUSE 2]` | a beat — the scroll holds here for two seconds |
| `[B-ROLL: x]` `[SLIDE: x]` `[CAMERA n]` `[SECTION: x]` `[EMPHASIS]` `[SLOW]` | production cues, shown dimmed |

Unknown `[TAGS]` warn and render dimmed rather than failing. The parser **never
throws** — anything it cannot make sense of becomes a pre-flight note under the
editor, so you find it before you are on camera.

**Don't want to format it yourself?** The **Help** button in the app has the
whole format reference and ready-made prompts with a Copy button — paste one
into any LLM along with your draft. [PROMPTS.md](PROMPTS.md) is the same text — one to format an existing
script, one to rewrite it so it sounds right spoken aloud, one to turn it into a
two-hander, and one to work out why a script is displaying wrong.

The things worth knowing either way: bullet lists, numbered lists, markdown
links, tables, blockquotes and code fences all get **read aloud as literal
punctuation**. A markdown link is the nastiest — `[text](url)` parses as a cue
and the URL gets spoken.

---

## Controls

| | |
|---|---|
| `Space` | play / pause |
| `←` `→` | back / forward ~15 words — the usual fix after a fluff |
| `PageUp` `PageDown` | previous / next paragraph |
| `↑` `↓` | faster / slower |
| `+` `−` | text size |
| `R` `M` `F` | restart, mirror, fullscreen |
| `S` | re-take: slate, count in, and roll from where you are |
| `Esc` | pause. **Twice** to leave the prompter |

On a touch screen (a mouse does the same, apart from pinching):

| | |
|---|---|
| tap | play / pause, and "go" at a speaker change |
| drag up / down | move the script under your finger; voice follow picks you up from wherever you let go |
| swipe right / left | faster / slower, 5 wpm a step (while voice follow leads, the reader sets the pace) |
| pinch | text size |
| **Done** | leave the prompter: there is no `Esc` on a phone |

### Two people, one screen

Give a script two speakers and each gets their own colour, both at full
brightness, because you are both looking at the same screen.

By default the scroll then **waits at every handover**. When the line passes to
the other person it stops, the reading marker brightens, and `▸ press to go`
appears — either of you presses anything and it carries on. This is not
decoration: cruise speed is a guess about *your* reading pace, and it has no way
to know that your partner took a beat, fluffed a word, or is simply slower than
you. Three exchanges is all it takes for a fixed WPM to drift out of usable
range.

![Waiting at a speaker change](docs/media/screenshot-parked.png)

The prompt sits *above* the reading marker, over the line you have just spoken,
so it never covers a word you still have to read.

Turn it off in Settings if you would rather it ran straight through. Scripts
with one voice never park.

### Syncing your cameras — the slate

If you record picture and sound on more than one device, you have to line them
up afterwards. That is what a clapperboard is for, and this does the same job
without the board.

Press **PROMPT** and, before the countdown, it plays **three loud bursts exactly
one second apart**. Then the 3‑2‑1, then the script rolls.

**`S`, or the on-screen button, is the re-take**: it slates again, counts you in
again, and resumes from where you are. (`R` still goes back to the top.) So a
fluffed take is one keypress from a clean, freshly-slated restart without
leaving the prompter.

**Start recording before you press PROMPT.** The tones only line anything up if
every device was already rolling when they played.

Why it is built the way it is:

- **A transient, not a beep.** Alignment happens by looking at a waveform. A
  sound with a slow attack smears into a blob you cannot line up on; an instant
  attack gives one unmistakable vertical spike.
- **A series, not one.** A single spike gives you *offset*. Several at a known
  interval also give you *drift* — if a camera and a separate recorder disagree
  slightly about how long a second is, the gaps between spikes will not match,
  and you find that out at the head of the take rather than at minute four when
  lip sync has visibly gone. The bursts are scheduled on the audio clock rather
  than with timers for exactly this reason: timer jitter would fake the very
  problem the slate exists to reveal.
- **Loud without being shrill.** Each burst is a sharp transient *plus* a 150ms
  tonal body. The body exists purely so you can hear it across a room: a 6ms
  tick reads as quiet no matter how high you push its amplitude, because
  perceived loudness depends heavily on duration.

  The body is a soft two-note chime by default. **Nothing about the tone affects
  alignment** — the waveform spike comes entirely from the transient, which does
  not care about pitch — so there is no reason for it to be piercing. A
  **Bright** option is there for a noisy room; it uses square waves, which carry
  further precisely because their harmonics land in the band your ear is most
  sensitive to. **Settings → Test tone** plays one on demand.
- **The flash is the clapper board, the burst is the clap.** Optionally the
  screen goes white with each burst, giving a *visual* sync point for a camera
  whose audio is unusable. **Off by default** — it is a full-frame strobe, and
  it only earns its keep with more than one camera.
- **It fails loudly.** If the browser has blocked audio, it says so instead of
  playing nothing. A slate you believed happened and did not is worse than never
  having tried, because you would finish the shoot with no reference and no idea.

In Settings you can turn the automatic slate off entirely and keep it on demand,
change the number of bursts, and enable the flash.

**Presenter remotes are just keyboards**, so there is no device support to
install and nothing to configure for common ones — the built-in map already
covers `PageUp`/`PageDown`, `F5`, `b` and `.`, which is what cheap clickers
send. If a button does nothing, Settings → **Set** → press it.

That also means **two remotes work with no code at all.** Both enumerate as
keyboards and the browser serialises the events, so either person in a
two-hander can drive the scroll.

Escape deliberately does not exit on one press: remotes send it for "end show",
and losing the prompter mid-take would be worse than useless.

---

### Follow my voice

Settings → **Follow my voice**, or <kbd>V</kbd> mid-take. The scroll stops being
a clock and follows you: it moves at your pace, eases to a stop on your line
when you pause or go off script, and picks you up when you read any line again.
There is nothing to press to get back on — say the line.

| You… | It… |
|---|---|
| read | keeps the word you are saying at the reading line, at your pace |
| pause, or hit a `[PAUSE n]` | eases to a stop on your line and waits |
| ad-lib | holds your place and says *off script — holding your place* |
| come back to the script | is with you within a couple of seconds |
| skip a paragraph, or go back to re-take a line | slides there once you have said three words of it in a row |
| finish your line in a two-hander | waits; the other person starting to speak is the cue |
| press a key or drag | does what you said, and listens from the new place |

Two ways to listen, both the browser's own speech recognition:

- **On, online** — the browser's default service, which sends your audio to
  Google (Chrome) or Microsoft (Edge). **This is the one that works.** Measured
  with a real TTS read through a virtual microphone: every sentence recognised,
  and the scroll stops within a word of where the reader stopped.
- **On, private (experimental)** — recognition runs on the computer after a
  one-time speech-pack download. On Linux Chrome 157 it **hears speech and
  returns no words** (Chrome's own log shows its engine running and recognising
  nothing). The prompter notices within 8 seconds, stops, and says to switch to
  online. It may work on other systems; it is kept for when it does.

If the recognizer fails mid-take, the scroll **pauses and says why** rather than
running off at the dial speed on its own. Firefox and Safari have no speech
recognition the page can use.

How it works: the recognizer is never asked to transcribe. `aligner.js` only
answers *which word of this script are they on*, by aligning the last eight
words heard against the script around the last known place — so a mis-heard
word costs nothing, and an ad-lib is recognised as *not the script* rather than
matched to whatever it most resembles. Ordinary progress moves a word or two;
anything bigger needs script words in a row, in order — three exactly, or four
with one stray word among them (an inserted "if", a dropped word, "and" heard
for "in"). It looks 60 words back for a retake, and a run of five that fits
nowhere else is believed anywhere in the script at once. `transport.js` then
drives the clock toward that position at the reader's measured pace, never
backwards, and crosses unspoken text (directions, headings, cues) in one slide.

## Settings

- **Defaults** — where every new script starts. The dials in the editor are
  per-script overrides for what you are working on now, so a skit can run
  bigger type than a narration without redefining what "normal" means.
  *Save as defaults* pushes up; *Reset to defaults* pulls down.
- **Countdown** — off / 3 / 5 / 10 seconds. **Silent by default**, because the
  camera microphone is usually already rolling and beeps end up in the take.
  (The slate tones are the opposite: they are *meant* to be in the recording.)
- **Sync tones** — whether to slate on PROMPT, how many bursts, warm or bright
  tone, whether to flash the screen, and a Test button.
- **Wait at each speaker change** — parking, for two-person scripts.
- **Mirror** — for teleprompter glass. Flips the text; the controls stay
  readable.
- **Storage** — your script and settings stay on your machine and the app never
  uploads them. Voice follow is separate: online mode sends microphone audio
  while prompting, and private mode's speech pack is downloaded once by the
  browser. Export writes one JSON file
  with your script and settings; import reads it back.

If the browser refuses local storage (which can happen from `file://`), the app
says so and keeps working. Export is the real backup in that case, so it works
whether storage does or not.

---

## Design

### One authoritative coordinate

State is a position **in the script**, never a pixel offset. Everything follows
from that: resizing or changing the font re-measures without losing your place,
WPM is directly expressible, rewind-by-words is native, and voice-following
later has a natural coordinate to speak in.

Two script coordinates, kept apart on purpose:

- **index** — position in the flat token array. Geometry lives here.
- **units** — weighted reading progress. The clock advances *this* at a constant
  rate, because tokens are not equal: a spoken word is a full beat, a stage
  direction you skim, a cue you glance at. Without the weighting, a script with
  stage directions scrolls wrong and every duration estimate is a lie.

### Files

| | | |
|---|---|---|
| `script.js` | pure | markdown → tokens, blocks, speakers, cues, weights |
| `clock.js` | pure | rate-mutable reading clock |
| `layout.js` | split | position table (pure) + DOM measure adapter |
| `transport.js` | pure | authoritative position, three-tier arbitration, voice follow |
| `aligner.js` | pure | heard words → place in the script, with off-script detection |
| `voice.js` | DOM | speech-recognizer lifecycle: engine choice, hints, restarts |
| `keys.js` | pure | dispatch table, bind-capture, remote defaults |
| `touch.js` | pure | pointer events → tap, drag, speed swipe, pinch |
| `persist.js` | | fail-soft storage, import/export |
| `renderer.js` | DOM | builds the track once, one transform per frame |
| `slate.js` | split | sync-tone plan (pure) + Web Audio scheduling |
| `countdown.js` `settings.js` `editor.js` `app.js` | DOM | UI and wiring |

Load order is declared in `build.py`'s `JS_FILES` and is load-bearing.

---

## Gotchas

Everything here cost real debugging time.

**The clock rebases on every mutation.** `u(t) = u0 + wpm·(t−t0)/60000`, and
speed change / pause / resume / seek all re-anchor `(u0, t0)` to the current
position first. That single rule is the entire no-jump guarantee. Never
`u += wpm·dt` per frame — it accumulates error and couples position to frame
delivery, so a GC pause silently eats words.

This is the **dual** of a countdown clock, which fixes a *deadline* because it
must be true in wall time. Here the rate is mutable and there is no deadline, so
the *origin* stays fixed — and the hidden-tab policy is opposite: a prompter
must not scroll while nobody is looking at it.

**Stall recovery anchors at the last frame, not at now.** Anchoring at `now`
keeps whatever accrued while rAF was stopped, which is the teleport it exists to
prevent.

**The measure pass may not use `offsetTop` / `offsetLeft`.** `.block` declares
`contain`, which makes it a containing block, so `offsetParent` is the *block*
and those values come back block-relative. Mixing them across blocks produced a
position map that ran backwards by 5,756px. `css.test.js` greps for this.

**`Range.getClientRects()` per block does not give line boxes.** It returns one
rect per *inline box*, so a 0.5em speaker label yields extra rects at different
tops, out of document order. Grouping by equal top invents lines that do not
exist. Tried, abandoned.

What works: one `getBoundingClientRect()` per word span in a single batched read
pass. That sounds like the classic mistake and is not — the catastrophic version
is a rect read *interleaved with style writes*, forcing a layout per word. Here
there is one write, one flush, then cache hits: **294 tokens in 0.6 ms**, and
5,000 tokens in 3.6 ms.

**Never round the transform.** At 56px and 135 wpm the scroll is roughly half a
pixel per frame. Rounding to integers moves the content on alternate frames —
irregular judder, the most fatiguing thing a prompter can do. Also why
`translate3d` and not `scrollTop`, which Chrome and Edge snap to integer device
pixels when painting.

**Nothing inside `#track` may mutate during playback.** Only its transform
changes, so the compositor moves rasterised tiles and there is nothing to
repaint. Hence speaker colouring is applied once, and any marker must be an
overlay *sibling* of the track.

**Speakers differ by colour only, never `font-weight`** — a weight change would
reflow the whole script every time the highlight moves.

**Mirror goes on `#viewport`, the track's parent.** The hot path never knows
about it, the HUD stays unflipped, and layout coordinates are untouched so the
position table stays valid.

**A scheduled stop must land ON the stop, not where the frame fell.** Both
`[PAUSE n]` and parking seek the clock exactly onto the stop position before
pausing. Stopping wherever the frame happened to land would creep the script
forward by up to a frame of words at every beat, and those add up over a script.

**Stop cursors have to be resynced on every jump.** Otherwise seeking backwards
past a beat leaves it disarmed, and seeking forwards over one fires it
retroactively on the next frame.

**Voice never writes the position.** `Transport.suggest()` modulates the *rate*;
because `Clock.setWpm` rebases, that correction is zero visible jump. A large
*negative* error must still trim rather than falling through to the snap branch,
which refuses to move backwards — otherwise a runaway prompter accelerates away
from the reader with voice doing nothing.

**Escape's double-press guard needs a lower bound too.** `Date.now()` can jump
backwards (NTP), and a negative delta read as a double-press would exit the
prompter on a single Escape.

**Repeat is allowed per action, not globally.** Holding an arrow to wind the
speed up is wanted; a leaned-on remote button toggling play forty times a second
is not.

**Measure the instrument before trusting the measurement.** `content-visibility`
chunking was evaluated with a check that compared live word rects against
`yAt()` — but `yAt` interpolates a scroll position across a line rather than
returning a word's box top, so it reported ~71px of drift with no chunking at
all. Against the corrected check (compare to the *line* top) the baseline is 0.
The near-miss was rejecting a fix on bad data.

**The `[hidden]` override.** `[hidden] { display: none !important }` is required
because the UA rule loses to any author `display`. jsdom cannot catch its
absence — `getComputedStyle` reports `display: none` for `[hidden]` regardless
of the cascade — so `css.test.js` checks it as text.

---

## Tests

`./run-tests.sh` — **359 checks**, fifteen suites, **zero dependencies**. No jsdom,
no `package.json`, no `npm install`.

| Suite | | |
|---|---|---|
| `script` | 35 | parser, weighting, units↔index |
| `follow` | 27 | the real aligner + transport + clock frame by frame at 60 fps against a timed reader: pace changes, pauses, ad-libs, skips, retakes, a late or clumpy recognizer, presses by hand |
| `voice` | 22 | the recognizer controller against a scripted stand-in for every behaviour a real Chrome recognizer was measured doing: network drops, rejected `phrases` and `dictation`, an engine that hears speech and returns no words |
| `aligner` | 34 | voice-following: a simulated reader with mis-hears, fillers, ad-libs, skips, retakes and noise bursts, against the real sample script; and a **real phone take** replayed word for word (a recording of a person reading, so it is kept out of public releases; those 4 checks skip without it) |
| `clock` | 21 | continuity across every mutation, eased seeks, stalls |
| `layout` | 17 | `yAt`/`wAt` monotonicity and round-trip |
| `transport` | 49 | arbitration, voice hysteresis, `[PAUSE n]` holds and speaker parking |
| `keys` | 21 | dispatch, repeat policy, bind-capture, double-Escape |
| `touch` | 12 | tap vs drag vs swipe vs pinch, steps that reverse, a second finger mid-drag, cancelled touches |
| `persist` | 21 | round-trips, and a `localStorage` that throws |
| `slate` | 22 | sync-tone spacing on the audio clock, and failing loudly when audio is blocked |
| `prompts` | 29 | every claim PROMPTS.md **and the in-app Help screen** make about the format, including the failure modes they warn about |
| `css` | 16 | markup/CSS invariants a DOM test cannot see |
| `measure` | 19 | real Chrome layout via `test/browser-check.html` |
| `phone` | 14 | the built app in real Chrome at 320 and 412 px: nothing off-screen or scrolling sideways (Done button and voice labels included), a usable script box, no status item wrapping |

Every load-bearing module sits behind an injection seam — `Layout.setMeasure`,
the clock's `now` parameter, `Keys._handle`, stubbed globals — which is why none
of it needs a DOM.

`measure` and `phone` drive headless Chrome and **skip cleanly** if Chrome is absent. `measure`
drives frames through `Renderer.renderAt(ts)` with synthetic timestamps, because
headless Chrome does not run `requestAnimationFrame` under `--dump-dom` — and
deterministic frames are better testing anyway.

---

## Not done

**Voice follow** has been used by hand with Chrome on Windows, in both online
and private mode, and judged to work well. That is a first hands-on report, not
a measurement.

It has also been **measured with a synthetic voice**: a TTS read of the sample
script, with a pause, an ad-lib and a skipped paragraph, played through a virtual
microphone into the real app and Chrome's real online recognizer. While reading,
the reading line stayed between 4 words behind and 3 ahead of the voice. On
stopping, it held 1 word past where the reader stopped. It held through the
ad-lib, and was back with the reader 1.6 s after the skip. That run found three
bugs the simulation could not: the scroll ran 6 words into the next paragraph on
stopping, on-device recognition refused quality `dictation`, and online
recognition refused `phrases`.

Known limits and gaps:

- **Private recognition on Linux.** On Chrome 157 for Linux the on-device engine
  hears speech and returns no words (Chrome's own log shows it running and
  recognising nothing). The prompter notices within 8 seconds, stops, and says
  to switch to online. It worked on Windows.
- **Not yet measured:** a human voice, a real network drop (the reconnect is
  tested only against a stand-in), and how the following *feels* to more than
  one person.
- **Phones** are checked by emulation only (an upright phone starts at 36px text, not 56px, because 56px fits about three words to a line). One real phone so far: Android, Chrome.
- **Touch gestures** are tested in Node and driven with real touch events in an emulated phone, not yet on a real one.
- **Voice follow on a phone lagged** in the first hands-on report (Android, online). Its voice log showed the recognizer was quick (a word every 100–300 ms); the lag was the app's. The sync tones counted as speech, so the engine was judged deaf and restarted just as reading began, losing the first sentence. A stray or mis-heard word broke the run a rejoin needed. A retake 31 words back was outside the 30-word search. A whole-script jump was judged by distance rather than by run length. And a tap on a scroll that was waiting for the reader paused it, with nothing on screen to say so. All five are fixed and the take is now a test, but the fixes have not yet been tried on the phone. *Save a voice log* in Settings records the next one.
- **Also unproven:** real presenter-remote
  keycodes, teleprompter glass, whether speaker parking feels natural or
  stilted on camera, and behaviour on old integrated GPU drivers. Long scripts
  pass 16,384px around 900 words. Chrome tiles them and the measured cost stays
  flat, but the console warns, and that warning is the first thing to check if a
  long script ever stutters.

To repeat the real-recognizer run on Linux: a `module-null-sink` plus a
`module-remap-source` over its monitor (Chrome hides monitor sources from its
inputs), Chrome launched with `PULSE_SOURCE` set to the remap, and the take
played into the sink with `paplay`. Playwright passes
`--disable-component-update`, which silently blocks the speech-pack download;
drop it with `ignoreDefaultArgs`.

---

## License

GottaCue is free software. © 2026 AstraCogni. It comes in
three parts:

| Part | License |
| --- | --- |
| Software: source code, build scripts, tests, the built app, and the text inside the app | [GNU AGPL v3](LICENSE) or later, with the additional terms in [NOTICE](NOTICE) |
| Documentation: this README, `PROMPTS.md`, and the screenshots in `docs/media/` | [CC BY-SA 4.0](LICENSE-DOCS) |
| The names "GottaCue" and "AstraCogni", and their logos | Neither. See the [trademark policy](TRADEMARKS.md) |

In plain terms, and the licenses govern:

- **Anyone may use it**, including companies, schools, studios and paid
  productions, and may change it and share it.
- **Credit stays.** Keep the "by AstraCogni" credit with its Source link, and the
  NOTICE file. Reused documentation credits "GottaCue by AstraCogni".
- **Changes stay open.** If you share a modified version, or host it for other
  people to use, you must publish its full source under the AGPL. Adapted
  documentation stays under CC BY-SA.
- **A modified version gets its own name**, and says it is based on GottaCue by
  AstraCogni. An unmodified copy may keep the name. The
  [trademark policy](TRADEMARKS.md) has the details.
