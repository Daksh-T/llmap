import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import {
  buildLayout,
  campusFootprint,
  groupByDistance,
  magnification,
  proximityOrder,
  SAME_CAMPUS,
  SAME_SPOT,
  stackDisplayPosition,
  stackDistance,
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

// Reference O(N^2) single-linkage clustering for equivalence testing
function referenceGroupByDistance<T>(
  items: T[],
  threshold: number,
  position: (x: T) => { lat: number; lng: number } = (x) => x as unknown as { lat: number; lng: number },
): T[][] {
  const groups: T[][] = [];
  const assigned = new Set<T>();
  for (const item of items) {
    if (assigned.has(item)) continue;
    const group: T[] = [item];
    assigned.add(item);
    for (let gi = 0; gi < group.length; gi++) {
      const member = position(group[gi]);
      for (const other of items) {
        if (assigned.has(other)) continue;
        if (stackDistance(member, position(other)) < threshold) {
          group.push(other);
          assigned.add(other);
        }
      }
    }
    groups.push(group);
  }
  const index = new Map(items.map((x, i) => [x, i]));
  for (const group of groups) group.sort((x, y) => index.get(x)! - index.get(y)!);
  return groups;
}

describe("groupByDistance spatial index equivalence", () => {
  it("matches reference single-linkage scan on duplicate coordinates and boundary distances", () => {
    const threshold = SAME_SPOT;
    const baseLat = 38.0;
    const baseLng = -78.0;
    const cos = Math.cos((baseLat * Math.PI) / 180);
    const eps = 1e-9;

    const edgeCases: Rec[] = [
      // Duplicate coordinates on the exact same spot
      { id: 1, lat: baseLat, lng: baseLng },
      { id: 2, lat: baseLat, lng: baseLng },
      { id: 3, lat: baseLat, lng: baseLng },
      // Strictly inside threshold in longitude (crossing a cell boundary)
      { id: 4, lat: baseLat, lng: baseLng + threshold - eps },
      // Chained single-linkage bridge from id 4
      { id: 5, lat: baseLat, lng: baseLng + 2 * (threshold - eps) },
      // At/outside threshold in longitude from id 5
      { id: 6, lat: baseLat, lng: baseLng + 3 * threshold + eps },
      // Strictly inside threshold in scaled latitude (|dLat| / cos < threshold)
      { id: 7, lat: baseLat + (threshold - eps) * cos, lng: baseLng + 5 * threshold },
      { id: 8, lat: baseLat, lng: baseLng + 5 * threshold },
      // Just outside threshold in scaled latitude (|dLat| < threshold, but |dLat| / cos > threshold)
      { id: 9, lat: baseLat + (threshold + eps) * cos, lng: baseLng + 8 * threshold },
      { id: 10, lat: baseLat, lng: baseLng + 8 * threshold },
      // Negative/southern hemisphere coordinates
      { id: 11, lat: -33.8688, lng: 151.2093 },
      { id: 12, lat: -33.8688, lng: 151.2093 + threshold * 0.5 },
      // Non-finite coordinates remain isolated singletons
      { id: 13, lat: Number.NaN, lng: baseLng },
      { id: 14, lat: baseLat, lng: Number.POSITIVE_INFINITY },
      { id: 15, lat: Number.NEGATIVE_INFINITY, lng: Number.NaN },
    ];

    expect(groupByDistance(edgeCases, threshold)).toEqual(referenceGroupByDistance(edgeCases, threshold));

    // Also verify custom position accessor
    const wrapped = edgeCases.map((r) => ({ id: r.id, pos: { lat: r.lat, lng: r.lng } }));
    expect(groupByDistance(wrapped, threshold, (x) => x.pos)).toEqual(
      referenceGroupByDistance(wrapped, threshold, (x) => x.pos),
    );
  });

  it("matches reference stacks and campuses on sample and live datasets", () => {
    const datasets = [sampleRecords(), liveRecords()].filter((d): d is Rec[] => d !== null);
    for (const records of datasets) {
      const ordered = proximityOrder(records);
      const fastStacks = groupByDistance(ordered, SAME_SPOT);
      const refStacks = referenceGroupByDistance(ordered, SAME_SPOT);
      expect(fastStacks).toEqual(refStacks);

      const stackObjs = fastStacks.map((members) => {
        let lat = 0;
        let lng = 0;
        for (const m of members) {
          lat += m.lat;
          lng += m.lng;
        }
        return { members, lat: lat / members.length, lng: lng / members.length };
      });
      expect(groupByDistance(stackObjs, SAME_CAMPUS)).toEqual(referenceGroupByDistance(stackObjs, SAME_CAMPUS));
    }
  });
});

describe("proximityOrder edge cases and exactness", () => {
  it("handles all-duplicate and non-finite coordinates without throwing or dropping records", () => {
    const allDupes: Rec[] = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      lat: 37.5407,
      lng: -77.436,
    }));
    const orderedDupes = proximityOrder(allDupes);
    expect(orderedDupes).toHaveLength(allDupes.length);
    expect(new Set(orderedDupes.map((r) => r.id)).size).toBe(allDupes.length);

    const mixed: Rec[] = [
      ...sampleRecords().slice(0, 10),
      { id: 9001, lat: Number.NaN, lng: -78.0 },
      { id: 9002, lat: 38.0, lng: Number.POSITIVE_INFINITY },
      { id: 9003, lat: Number.NEGATIVE_INFINITY, lng: -78.0 },
    ];
    const orderedMixed = proximityOrder(mixed);
    expect(orderedMixed).toHaveLength(mixed.length);
    expect(new Set(orderedMixed.map((r) => r.id)).size).toBe(mixed.length);
  });

  it("keeps single-linkage clusters contiguous across multiple distance thresholds", () => {
    const records = liveRecords() ?? sampleRecords();
    const ordered = proximityOrder(records);
    const index = new Map(ordered.map((r, i) => [r, i]));

    for (const threshold of [SAME_SPOT, 0.001, SAME_CAMPUS, 0.1, 1.0]) {
      for (const group of groupByDistance(ordered, threshold)) {
        const positions = group.map((r) => index.get(r)!);
        expect(positions).toEqual(positions.map((_, i) => positions[0] + i));
      }
    }
  });
});

describe("layout performance regression", () => {
  function scaledDataset(targetCount: number): Rec[] {
    const seed = liveRecords() ?? sampleRecords();
    const out: Rec[] = [];
    let copy = 0;
    while (out.length < targetCount) {
      const dLat = copy === 0 ? 0 : ((copy % 5) - 2) * 0.15 + copy * 0.037;
      const dLng = copy === 0 ? 0 : (Math.floor(copy / 5) - 1) * 0.21 + copy * 0.041;
      for (const r of seed) {
        if (out.length >= targetCount) break;
        out.push({ id: out.length + 1, lat: r.lat + dLat, lng: r.lng + dLng });
      }
      copy++;
    }
    return out;
  }

  function medianRuntimeMs(records: Rec[], runs: number): number {
    // Warm up JIT
    buildLayout(proximityOrder(records));
    const samples: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const ordered = proximityOrder(records);
      buildLayout(ordered);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    return samples[Math.floor(samples.length / 2)];
  }

  it("stays well below the quadratic baseline at 1,730 records with sub-quadratic scaling", () => {
    const small = scaledDataset(346);
    const large = scaledDataset(1730);

    const tSmall = medianRuntimeMs(small, 7);
    const tLarge = medianRuntimeMs(large, 5);

    // Quadratic baseline at 1,730 records is ~640-750ms; fail if O(N^2) returns
    expect(tLarge).toBeLessThan(150);
    // 5x input should scale sub-quadratically (well below 5^2 = 25x)
    expect(tLarge / Math.max(tSmall, 0.5)).toBeLessThan(12);
  });
});
