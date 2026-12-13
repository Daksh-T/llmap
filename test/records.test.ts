import { describe, expect, it } from "bun:test";
import {
  buildHaystack,
  hasCachedHaystack,
  invalidateHaystack,
  recordsEqual,
} from "../public/js/records.js";

function makeRecord(overrides: Record<string, any> = {}) {
  return {
    id: 101,
    title: "Memorial Plaque",
    description: "Honoring enslaved laborers who built the hall.",
    lat: 38.0336,
    lng: -78.508,
    classification: "Memorial",
    types: ["Plaque", "Marker"],
    type: "Plaque",
    contexts: ["Campus", "Historic Building"],
    scope: "University",
    periods: ["21st Century"],
    temporal: "2020",
    spatial: "University of Virginia; Charlottesville, Virginia",
    place: "Rotunda",
    label: "Memorial to Enslaved Laborers",
    people: ["Jane Doe", "John Smith"],
    image: "https://example.org/img.jpg",
    itemUrl: "https://locatinglegacies.org/s/hub/item/101",
    modified: "2026-01-15T10:00:00Z",
    ...overrides,
  };
}

describe("buildHaystack", () => {
  it("concatenates searchable text and array fields in lowercase", () => {
    const rec = makeRecord();
    const hay = buildHaystack(rec);
    expect(hay).toBe(
      [
        "Memorial Plaque",
        "Honoring enslaved laborers who built the hall.",
        "Rotunda",
        "Memorial to Enslaved Laborers",
        "University of Virginia; Charlottesville, Virginia",
        "Plaque",
        "Marker",
        "Campus",
        "Historic Building",
        "21st Century",
        "Jane Doe",
        "John Smith",
      ]
        .join(" ")
        .toLowerCase(),
    );
  });

  it("does not mutate frozen record objects or attach _hay", () => {
    const rec = Object.freeze(makeRecord());
    const keysBefore = Object.keys(rec);

    expect(hasCachedHaystack(rec)).toBe(false);
    const hay1 = buildHaystack(rec);
    expect(hasCachedHaystack(rec)).toBe(true);
    const hay2 = buildHaystack(rec);

    expect(hay1).toBe(hay2);
    expect("_hay" in rec).toBe(false);
    expect(Object.keys(rec)).toEqual(keysBefore);
  });

  it("handles missing or empty fields and caches empty haystacks", () => {
    const emptyRec = Object.freeze({
      id: 202,
      title: "",
      description: null,
      place: null,
      label: null,
      spatial: null,
      types: [],
      contexts: [],
      periods: [],
      people: [],
    });

    expect(hasCachedHaystack(emptyRec)).toBe(false);
    expect(buildHaystack(emptyRec)).toBe("");
    expect(hasCachedHaystack(emptyRec)).toBe(true);
    expect("_hay" in emptyRec).toBe(false);
  });

  it("recomputes automatically when r.description is lazily populated or updated", () => {
    const rec = makeRecord({ description: null });

    const before = buildHaystack(rec);
    expect(hasCachedHaystack(rec)).toBe(true);
    expect(before).not.toContain("abolitionist");
    expect("_hay" in rec).toBe(false);

    // Simulate PR #4 lazily populating description on the existing record object
    rec.description = "Dedicated to local abolitionist organizers.";
    const afterPopulate = buildHaystack(rec);
    expect(afterPopulate).toContain("abolitionist");
    expect(afterPopulate).not.toBe(before);
    expect("_hay" in rec).toBe(false);

    // Subsequent update to description also invalidates and recomputes
    rec.description = "Revised historical context for the monument.";
    const afterUpdate = buildHaystack(rec);
    expect(afterUpdate).toContain("revised historical context");
    expect(afterUpdate).not.toContain("abolitionist");
    expect("_hay" in rec).toBe(false);
  });

  it("clears cached entry via invalidateHaystack(r) and recomputes on next call", () => {
    const rec = makeRecord({ title: "Original Title" });

    expect(buildHaystack(rec)).toContain("original title");
    expect(hasCachedHaystack(rec)).toBe(true);

    // Mutate a non-description field; cached value remains until invalidated
    rec.title = "Renamed Landmark";
    expect(buildHaystack(rec)).toContain("original title");
    expect(buildHaystack(rec)).not.toContain("renamed landmark");

    expect(invalidateHaystack(rec)).toBe(true);
    expect(hasCachedHaystack(rec)).toBe(false);
    expect(invalidateHaystack(rec)).toBe(false);

    const recomputed = buildHaystack(rec);
    expect(hasCachedHaystack(rec)).toBe(true);
    expect(recomputed).toContain("renamed landmark");
    expect(recomputed).not.toContain("original title");
    expect("_hay" in rec).toBe(false);
  });
});

describe("recordsEqual", () => {
  it("returns true for identical arrays both before and after search indexing", () => {
    const snapshot = [makeRecord({ id: 1 }), makeRecord({ id: 2, title: "Second Memorial" })];
    const live = [makeRecord({ id: 1 }), makeRecord({ id: 2, title: "Second Memorial" })];

    expect(recordsEqual(live, snapshot)).toBe(true);

    // Simulate searching on snapshot records before background refresh runs
    for (const r of snapshot) buildHaystack(r);
    expect(recordsEqual(live, snapshot)).toBe(true);
  });

  it("returns true for empty arrays and same reference", () => {
    const list = [makeRecord()];
    expect(recordsEqual([], [])).toBe(true);
    expect(recordsEqual(list, list)).toBe(true);
  });

  it("handles records without a modified timestamp", () => {
    const a = makeRecord();
    const b = makeRecord();
    delete a.modified;
    delete b.modified;

    expect(recordsEqual([a], [b])).toBe(true);

    // Adding modified to one side must be detected
    const c = makeRecord({ modified: "2026-02-01T00:00:00Z" });
    expect(recordsEqual([c], [a])).toBe(false);
    expect(recordsEqual([a], [c])).toBe(false);
  });

  it("returns false when a record is added or removed", () => {
    const a = [makeRecord({ id: 1 })];
    const b = [makeRecord({ id: 1 }), makeRecord({ id: 2 })];
    expect(recordsEqual(a, b)).toBe(false);
    expect(recordsEqual(b, a)).toBe(false);
    expect(recordsEqual([], a)).toBe(false);
  });

  it("returns false when records are reordered", () => {
    const r1 = makeRecord({ id: 1, title: "Alpha" });
    const r2 = makeRecord({ id: 2, title: "Beta" });
    expect(recordsEqual([r1, r2], [r2, r1])).toBe(false);
  });

  it("returns false when any primitive field changes", () => {
    const base = makeRecord();
    expect(recordsEqual([base], [makeRecord({ title: "Updated Title" })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ description: null })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ lat: 38.0337 })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ modified: "2026-03-01T00:00:00Z" })])).toBe(false);
  });

  it("returns false when any array field is mutated, reordered, or resized", () => {
    const base = makeRecord();
    expect(recordsEqual([base], [makeRecord({ types: ["Plaque"] })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ types: ["Marker", "Plaque"] })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ contexts: ["Campus", "Chapel"] })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ periods: ["20th Century"] })])).toBe(false);
    expect(recordsEqual([base], [makeRecord({ people: ["Jane Doe", "Alex Roe"] })])).toBe(false);
  });

  it("returns true regardless of object key insertion order", () => {
    const a = { id: 1, title: "A", types: ["Plaque"] };
    const b = { types: ["Plaque"], title: "A", id: 1 };
    expect(recordsEqual([a], [b])).toBe(true);
  });
});
