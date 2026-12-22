/* Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE. */
/* ─────────────────────────────────────────────────────────────────────────────
   GottaCue — touch gestures

   Turns raw pointer events on the prompter into five intentions:

     tap               play / pause (and "go" at a speaker change)
     drag up / down    move the script under your finger, 1:1
     swipe sideways    speed: right is faster, a step per TOUCH_SPEED_PX
     pinch             text size, a step per TOUCH_PINCH_RATIO of spread
     (exit is a button, not a gesture: a gesture you can trigger by accident
      has no business ending a take)

   A gesture is decided once, by the first direction to pass its threshold,
   and then kept until every finger lifts. A drag that wanders sideways stays
   a drag; that is what makes it feel steady.

   Pure: no DOM. The caller feeds it pointer coordinates and times, so the
   whole classifier is tested in Node.
   ───────────────────────────────────────────────────────────────────────────── */

const TOUCH_SLOP_PX = 10;        // movement under this is still a tap
const TOUCH_TAP_MS = 400;        // held longer than this is not a tap
const TOUCH_SPEED_SLOP_PX = 24;  // sideways must be clearly sideways
const TOUCH_SPEED_PX = 40;       // one speed step per this much sideways travel
const TOUCH_PINCH_RATIO = 0.12;  // one size step per 12% change in finger spread

function createGestures(cb) {
  const pts = new Map();     // id -> { x0, y0, x, y }
  let kind = null;           // null | 'drag' | 'speed' | 'pinch' | 'void'
  let t0 = 0;
  let lastY = 0;
  let speedSteps = 0;
  let pinch0 = 0, pinchSteps = 0;

  function call(name, ...a) { if (cb[name]) cb[name](...a); }

  function spread() {
    const [a, b] = [...pts.values()];
    return Math.hypot(a.x - b.x, a.y - b.y) || 1;
  }

  function end() {
    if (kind === 'drag') call('onDragEnd');
    kind = null; speedSteps = 0; pinchSteps = 0;
  }

  return {
    down(id, x, y, t) {
      if (pts.size === 0) { kind = null; t0 = t; }
      pts.set(id, { x0: x, y0: y, x, y });
      if (pts.size === 2) {
        // A second finger turns whatever was happening into a pinch.
        if (kind === 'drag') call('onDragEnd');
        kind = 'pinch'; pinch0 = spread(); pinchSteps = 0;
      } else if (pts.size > 2) {
        kind = 'void';
      }
    },

    move(id, x, y) {
      const p = pts.get(id);
      if (!p) return;
      p.x = x; p.y = y;

      if (kind === 'pinch') {
        if (pts.size < 2) return;
        const steps = Math.trunc(Math.log(spread() / pinch0) / Math.log(1 + TOUCH_PINCH_RATIO));
        while (pinchSteps < steps) { pinchSteps++; call('onPinch', +1); }
        while (pinchSteps > steps) { pinchSteps--; call('onPinch', -1); }
        return;
      }
      if (kind === 'void') return;

      const dx = x - p.x0, dy = y - p.y0;
      if (kind === null) {
        if (Math.abs(dy) >= TOUCH_SLOP_PX && Math.abs(dy) >= Math.abs(dx)) {
          kind = 'drag'; lastY = p.y0; call('onDragStart');
        } else if (Math.abs(dx) >= TOUCH_SPEED_SLOP_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
          kind = 'speed';
        } else {
          return;
        }
      }
      if (kind === 'drag') {
        call('onDrag', y - lastY);
        lastY = y;
      } else if (kind === 'speed') {
        const steps = Math.trunc(dx / TOUCH_SPEED_PX);
        while (speedSteps < steps) { speedSteps++; call('onSpeed', +1); }
        while (speedSteps > steps) { speedSteps--; call('onSpeed', -1); }
      }
    },

    up(id, x, y, t) {
      const p = pts.get(id);
      if (!p) return;
      if (x != null) this.move(id, x, y);
      const moved = Math.hypot(p.x - p.x0, p.y - p.y0);
      pts.delete(id);
      if (pts.size > 0) {
        // Lifting one finger of a pinch ends the pinch but not the touch;
        // the remaining finger does nothing until it lifts too.
        if (kind === 'pinch') kind = 'void';
        return;
      }
      if (kind === null && moved < TOUCH_SLOP_PX && t - t0 <= TOUCH_TAP_MS) call('onTap');
      end();
    },

    cancel(id) {
      pts.delete(id);
      if (pts.size === 0) end();
      else if (kind === 'pinch') kind = 'void';
    },

    active() { return pts.size > 0; },
  };
}

if (typeof module !== 'undefined') {
  module.exports = { createGestures, TOUCH_SLOP_PX, TOUCH_TAP_MS, TOUCH_SPEED_PX, TOUCH_PINCH_RATIO };
}
if (typeof window !== 'undefined') window.Gestures = { create: createGestures };
