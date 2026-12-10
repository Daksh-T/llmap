import { describe, expect, it } from "bun:test";
import { createTooltipController } from "../public/js/map-maplibre.js";

function createHarness(delayMs = 200) {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let open = false;
  let shown: Array<{ gi: number; changed: boolean }> = [];
  let hideCount = 0;

  const controller = createTooltipController({
    delayMs,
    scheduleTimer(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    cancelTimer(id) {
      timers.delete(id);
    },
    isOpen: () => open,
    onShow(feature, { changed }) {
      open = true;
      shown.push({ gi: feature.gi, changed });
    },
    onHide() {
      open = false;
      hideCount += 1;
    },
  });

  function advance(ms: number) {
    now += ms;
    while (true) {
      let dueId: number | null = null;
      let dueAt = Infinity;
      for (const [id, entry] of timers) {
        if (entry.at <= now && entry.at < dueAt) {
          dueId = id;
          dueAt = entry.at;
        }
      }
      if (dueId == null) break;
      const entry = timers.get(dueId)!;
      timers.delete(dueId);
      entry.fn();
    }
  }

  return {
    controller,
    advance,
    isOpen: () => open,
    pendingTimers: () => timers.size,
    shown,
    hideCount: () => hideCount,
  };
}

describe("tooltip hover and Escape lifecycle", () => {
  it("keeps the tooltip open during pointer transit from marker to tooltip and while hovered", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 1 });
    expect(h.isOpen()).toBe(true);
    expect(h.shown).toEqual([{ gi: 1, changed: true }]);

    // Pointer leaves marker across the gap (canvas mousemove null + mouseleave)
    h.controller.onMarkerMove(null);
    h.controller.onCanvasLeave();
    expect(h.isOpen()).toBe(true);
    expect(h.pendingTimers()).toBe(1);

    // Pointer enters the tooltip before the grace delay elapses
    h.advance(100);
    h.controller.onPopupEnter();
    expect(h.pendingTimers()).toBe(0);

    // Tooltip persists indefinitely while hovered
    h.advance(5_000);
    expect(h.isOpen()).toBe(true);
    expect(h.hideCount()).toBe(0);

    // Leaving the tooltip schedules dismissal after the grace period
    h.controller.onPopupLeave();
    expect(h.isOpen()).toBe(true);
    h.advance(199);
    expect(h.isOpen()).toBe(true);
    h.advance(1);
    expect(h.isOpen()).toBe(false);
    expect(h.hideCount()).toBe(1);
  });

  it("cancels pending close when returning to a marker or moving to another marker within the grace delay", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 2 });
    h.controller.onMarkerMove(null);
    h.advance(120);
    expect(h.isOpen()).toBe(true);

    // Moving onto another marker cancels close and switches tooltip content
    h.controller.onMarkerMove({ gi: 3 });
    expect(h.pendingTimers()).toBe(0);
    expect(h.isOpen()).toBe(true);
    expect(h.shown[h.shown.length - 1]).toEqual({ gi: 3, changed: true });

    h.advance(500);
    expect(h.isOpen()).toBe(true);
    expect(h.hideCount()).toBe(0);
  });

  it("dismisses on Escape, suppresses reopen on same-marker jitter, and re-arms after leaving the marker", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 7 });
    expect(h.isOpen()).toBe(true);

    // Escape closes the open tooltip and signals caller to stop propagation
    expect(h.controller.onEscape({ modalOpen: false })).toBe(true);
    expect(h.isOpen()).toBe(false);
    expect(h.hideCount()).toBe(1);

    // Second Escape when already closed does not intercept
    expect(h.controller.onEscape({ modalOpen: false })).toBe(false);

    // Minor pointer jitter on the same marker does not reopen the tooltip
    h.controller.onMarkerMove({ gi: 7 });
    expect(h.isOpen()).toBe(false);
    expect(h.shown).toHaveLength(1);

    // Leaving the marker re-arms it
    h.controller.onMarkerMove(null);
    h.controller.onMarkerMove({ gi: 7 });
    expect(h.isOpen()).toBe(true);
    expect(h.shown).toHaveLength(2);
  });

  it("re-arms immediately when moving to a different marker after Escape", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 4 });
    expect(h.controller.onEscape({ modalOpen: false })).toBe(true);
    expect(h.isOpen()).toBe(false);

    h.controller.onMarkerMove({ gi: 5 });
    expect(h.isOpen()).toBe(true);
    expect(h.shown[h.shown.length - 1]).toEqual({ gi: 5, changed: true });
  });

  it("cancels pending close timers on Escape while hovered over the tooltip or during grace delay", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 9 });
    h.controller.onMarkerMove(null);
    expect(h.pendingTimers()).toBe(1);

    expect(h.controller.onEscape({ modalOpen: false })).toBe(true);
    expect(h.isOpen()).toBe(false);
    expect(h.pendingTimers()).toBe(0);
    expect(h.hideCount()).toBe(1);

    // Advancing past grace delay should not fire a stale hide
    h.advance(300);
    expect(h.hideCount()).toBe(1);
  });

  it("does not intercept Escape when a modal dialog is open", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 11 });
    expect(h.isOpen()).toBe(true);

    expect(h.controller.onEscape({ modalOpen: true })).toBe(false);
    expect(h.isOpen()).toBe(true);
    expect(h.hideCount()).toBe(0);
  });

  it("cancels pending close timers and closes immediately on movestart", () => {
    const h = createHarness(200);

    h.controller.onMarkerMove({ gi: 12 });
    h.controller.onMarkerMove(null);
    expect(h.pendingTimers()).toBe(1);

    h.controller.onMoveStart();
    expect(h.isOpen()).toBe(false);
    expect(h.pendingTimers()).toBe(0);
    expect(h.hideCount()).toBe(1);

    h.advance(300);
    expect(h.hideCount()).toBe(1);
  });
});
