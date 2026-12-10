import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  buildLayout,
  campusFootprint,
  magnification,
  proximityOrder,
  stackDisplayPosition,
} from "../public/js/layout.js";

type Rec = { id: number; lat: number; lng: number };

// A cemetery of 24 graves over ~60m, a building with 6 plaques on one spot,
// a campus spread over ~800m, and an isolated memorial in another state.
function sampleRecords(): Rec[] {
  const recs: Rec[] = [];
  let id = 1;
  for (let i = 0; i < 24; i++) {
    recs.push({ id: id++, lat: 35.2045 + (i % 6) * 0.0001, lng: -85.9165 + Math.floor(i / 6) * 0.00012 });
  }
  for (let i = 0; i < 6; i++) recs.push({ id: id++, lat: 35.2088, lng: -85.9213 });
  for (let i = 0; i < 20; i++) {
    recs.push({ id: id++, lat: 35.2 + Math.sin(i) * 0.004, lng: -85.92 + Math.cos(i * 1.7) * 0.005 });
  }
  recs.push({ id: id++, lat: 28.592, lng: -81.348 });
  return recs;
}

function liveRecords(): Rec[] | null {
  const file = new URL("../public/data/legacies.json", import.meta.url);
  if (!existsSync(file)) return null;
  const data = JSON.parse(readFileSync(file, "utf8"));
  return (data.records ?? data)
    .filter((r: Rec) => Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lng)) && r.lat && r.lng)
    .map((r: Rec) => ({ id: r.id, lat: Number(r.lat), lng: Number(r.lng) }));
}

// Web Mercator screen position in pixels (512px tiles)
function project({ lat, lng }: { lat: number; lng: number }, zoom: number) {
  const world = 512 * 2 ** zoom;
  const s = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * world,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world,
  };
}

for (const [name, records] of [["sample", sampleRecords()], ["live data", liveRecords()]] as const) {
  describe.skipIf(!records)(`marker layout (${name})`, () => {
    const ordered = proximityOrder(records!);
    const stacks = buildLayout(ordered);

    it("moves every marker smoothly with zoom (no jumps)", () => {
      const STEP = 0.02;
      let worst = 0;
      for (const stack of stacks) {
        const centre = stack.campus ?? stack;
        let prev: number | null = null;
        for (let z = 3; z <= 18; z += STEP) {
          const a = project(stackDisplayPosition(stack, z), z);
          const c = project(centre, z);
          const d = Math.hypot(a.x - c.x, a.y - c.y);
          if (prev != null) {
            // A pure zoom scales offsets by 2^STEP; allow that plus a hair
            const allowed = prev * (2 ** STEP - 1) + 0.05;
            worst = Math.max(worst, Math.abs(d - prev) - allowed);
          }
          prev = d;
        }
      }
      expect(worst).toBeLessThanOrEqual(0);
    });

    it("draws markers at their true positions once zoomed in", () => {
      for (const stack of stacks) {
        expect(magnification(stack, 18)).toBe(1);
        const p = stackDisplayPosition(stack, 18);
        expect(p.lat).toBeCloseTo(stack.lat, 9);
        expect(p.lng).toBeCloseTo(stack.lng, 9);
      }
    });

    it("never lets a spread-out campus shrink below its footprint", () => {
      for (const stack of stacks) {
        const { campus } = stack;
        if (!campus?.minScale) continue;
        const count = stacks.filter((s) => s.campus === campus).reduce((n, s) => n + s.members.length, 0);
        const radius = Math.max(
          ...stacks.filter((s) => s.campus === campus).map((s) => {
            const a = project(stackDisplayPosition(s, 3), 3);
            const c = project(campus, 3);
            return Math.hypot(a.x - c.x, a.y - c.y);
          }),
        );
        expect(radius).toBeGreaterThan(campusFootprint(count) * 0.98);
      }
    });

    it("keeps each stack in one unbroken run of the index, in cycling order", () => {
      const index = new Map(ordered.map((r, i) => [r, i]));
      for (const { members } of stacks) {
        const positions = members.map((r) => index.get(r)!);
        expect(positions).toEqual(positions.map((_, i) => positions[0] + i));
      }
    });

    it("writes stackDisplayPosition into an optional out object in place", () => {
      const out = { lat: 0, lng: 0 };
      for (const zoom of [3.4, 10, 18]) {
        for (const stack of stacks) {
          const fresh = stackDisplayPosition(stack, zoom);
          const reused = stackDisplayPosition(stack, zoom, out);
          expect(reused).toBe(out);
          expect(out.lat).toBe(fresh.lat);
          expect(out.lng).toBe(fresh.lng);
        }
      }
    });
  });
}
