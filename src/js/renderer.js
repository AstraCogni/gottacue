/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — renderer

   Builds the track DOM once, then does exactly one thing per frame: write a
   transform on a single element.

   THE GOVERNING RULE: nothing inside #track mutates during playback. Only its
   transform changes, so the compositor moves already-rasterised tiles and there
   is nothing to repaint. Two consequences, both improvements:

     · Speaker colouring is applied ONCE, on load or when the selection changes.
     · Any highlight or marker is an overlay SIBLING of the track, never a class
       on a word span. Touching a span every frame would dirty the track's tiles
       and undo the entire design.

   transform, not scrollTop: Chrome and Edge snap scrollTop to integer device
   pixels when painting, and at 135 wpm the scroll is roughly half a pixel per
   frame — rounding that makes the text move on every other frame, which is the
   most fatiguing artifact a prompter can have. So the transform carries three
   decimals and is never rounded, and y is recomputed from the clock each frame
   rather than accumulated.
   ───────────────────────────────────────────────────────────────────────────── */

const EYE_DEFAULT = 0.38;      // fraction of viewport height
const HUD_INTERVAL_MS = 250;   // HUD text is outside the track, but still cheap to throttle

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const Renderer = (function () {
  let stage = null, viewport = null, track = null, cueEl = null;
  let model = null;
  let raf = null;
  let lastY = NaN;
  let eyeFraction = EYE_DEFAULT;
  let eyePx = 0;
  let mirrored = false;
  let hudAt = 0;
  const hudSubs = [];

  /* ── DOM construction ───────────────────────────────────────────────────── */

  function tokenHtml(tok, i) {
    const cls = [];
    if (tok.cue) cls.push('cue');
    if (tok.bold) cls.push('b');
    if (tok.italic && !tok.cue) cls.push('i');
    if (!tok.spoken && !tok.cue) cls.push('unspoken');
    const c = cls.length ? ` class="${cls.join(' ')}"` : '';
    return `<span data-w="${i}"${c}>${escapeHtml(tok.t)}</span>`;
  }

  function blockHtml(m, b) {
    const blk = m.blocks[b];
    const attrs = [`data-b="${b}"`, `class="block b-${blk.type}"`];
    if (blk.speaker) attrs.push(`data-speaker="${escapeHtml(blk.speaker)}"`);
    const parts = [];
    for (let i = blk.first; i < blk.first + blk.count; i++) parts.push(tokenHtml(m.tokens[i], i));
    return `<div ${attrs.join(' ')}>` +
           (blk.speaker ? `<span class="who">${escapeHtml(blk.speaker)}</span>` : '') +
           parts.join(' ') + '</div>';
  }

  function buildHtml(m) {
    const out = [];
    for (let b = 0; b < m.blocks.length; b++) out.push(blockHtml(m, b));
    return out.join('');
  }

  /* ── Layout-affecting settings ──────────────────────────────────────────── */

  function applyPadding() {
    const h = viewport ? viewport.clientHeight : 0;
    eyePx = Math.round(h * eyeFraction);
    track.style.paddingTop = eyePx + 'px';
    // Enough tail that the last line can still reach the eye line.
    track.style.paddingBottom = Math.max(0, h - eyePx) + 'px';
    if (cueEl) cueEl.style.top = eyePx + 'px';
  }

  /**
   * Re-read geometry. Position survives, because the authoritative state is a
   * position in the script, not a pixel offset.
   */
  function remeasure() {
    if (!track || !model) return;
    applyPadding();
    Layout.remeasure(track);
    lastY = NaN;                 // force a write on the next frame
  }

  /* ── The hot path ───────────────────────────────────────────────────────── */

  /**
   * Everything a frame does, minus the scheduling. Split out so the transform
   * path can be driven with synthetic timestamps — headless Chrome does not run
   * requestAnimationFrame under --dump-dom, and a frame loop that can only be
   * exercised by a real compositor is a frame loop nobody tests.
   *
   * Note it takes the timestamp rather than reading the clock itself: the rAF
   * argument is aligned to the start of the frame, whereas performance.now()
   * read inside the callback includes however long the preceding JS took. At
   * roughly half a pixel per frame, that jitter is a large fraction of the
   * actual motion.
   */
  function renderAt(ts) {
    Transport.tick(ts);

    const i = Script.indexAt(model, Transport.positionAt(ts));
    const y = Layout.yAt(i) - eyePx;

    if (Math.abs(y - lastY) < 0.01) return false;

    lastY = y;
    track.style.transform = `translate3d(0,${(-y).toFixed(3)}px,0)`;
    return true;
  }

  function frame(ts) {
    raf = requestAnimationFrame(frame);
    renderAt(ts);

    if (ts - hudAt >= HUD_INTERVAL_MS) {
      hudAt = ts;
      for (let k = 0; k < hudSubs.length; k++) hudSubs[k](ts);
    }
  }

  return {
    /**
     * @param {object} els  { stage, viewport, track, cue }
     */
    init(els) {
      stage = els.stage; viewport = els.viewport; track = els.track; cueEl = els.cue;
    },

    /** Build the track for a parsed script and measure it. */
    load(m) {
      model = m;
      track.innerHTML = buildHtml(m);
      remeasure();
      lastY = NaN;
    },

    remeasure,

    /** Called by the HUD; runs at HUD_INTERVAL_MS, not per frame. */
    onHudTick(fn) { hudSubs.push(fn); },

    start() { if (raf == null) raf = requestAnimationFrame(frame); },
    stop() { if (raf != null) { cancelAnimationFrame(raf); raf = null; } },

    /** Render one frame at an explicit timestamp. Returns true if it moved. */
    renderAt,

    /* ── Appearance. Each of these invalidates geometry, hence remeasure. ── */

    setFontSize(px) { stage.style.setProperty('--font-size', px + 'px'); remeasure(); },
    setLineHeight(x) { stage.style.setProperty('--line-height', String(x)); remeasure(); },
    setColumnCh(ch) { stage.style.setProperty('--column', ch + 'ch'); remeasure(); },

    setEyeFraction(f) {
      eyeFraction = Math.max(0.05, Math.min(0.9, f));
      remeasure();
    },
    eyeFraction() { return eyeFraction; },
    eyePx() { return eyePx; },

    /**
     * Mirror lives on the VIEWPORT, the track's parent, so the hot path never
     * knows about it and the HUD — which is outside #stage — is never mirrored.
     * Layout coordinates are unaffected by transforms, so this does not
     * invalidate the position table.
     */
    setMirror(on) {
      mirrored = !!on;
      stage.classList.toggle('mirror-x', mirrored);
    },
    isMirrored() { return mirrored; },

    /**
     * Highlight one speaker without touching a single word span: a class on the
     * stage drives [data-speaker] rules in CSS. Colour and opacity only —
     * never font-weight, which would reflow the whole script.
     */
    setSpeakers(names) {
      if (!stage) return;
      for (const cls of Array.from(stage.classList)) {
        if (cls.indexOf('sp-') === 0) stage.classList.remove(cls);
      }
      (names || []).forEach((n, k) => {
        const safe = String(n).replace(/[^A-Za-z0-9_-]/g, '_');
        stage.classList.add(`sp-${k}-${safe}`);
      });
      // Per-speaker colour is assigned by index via a CSS custom property so
      // the stylesheet does not need to know the names.
      (names || []).forEach((n, k) => {
        track.querySelectorAll(`[data-speaker="${CSS.escape ? CSS.escape(n) : n}"]`)
          .forEach(el => el.style.setProperty('--speaker', `var(--sp${(k % 6) + 1})`));
      });
    },

    /** Test/debug seams. */
    html() { return track ? track.innerHTML : ''; },
    lastTransform() { return track ? track.style.transform : ''; },
  };
})();

if (typeof module !== 'undefined') module.exports = { Renderer, escapeHtml, EYE_DEFAULT };
if (typeof window !== 'undefined') window.Renderer = Renderer;
