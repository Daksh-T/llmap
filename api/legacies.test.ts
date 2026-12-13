import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import handler, {
  __resetCacheForTests,
  __waitForRefreshForTests,
  fetchLiveLegaciesData,
  getSharedLegaciesPayload,
  toDescriptionsPayload,
  toMapPayload,
  type FetchOptions,
  type LegaciesMapRecord,
  type LegaciesPayload,
} from "./legacies";
import mapHandler from "./legacies-map";
import descriptionsHandler from "./legacies-descriptions";

const originalFetch = globalThis.fetch;
const FAST: FetchOptions = { requestTimeoutMs: 200, deadlineMs: 2_000, attempts: 2, retryDelayMs: 1 };

function buildUpstreamItem(id: unknown) {
  return {
    "o:id": id,
    "o:title": "Memorial",
    "o-module-mapping:marker": [
      {
        "o-module-mapping:lat": "35.1",
        "o-module-mapping:lng": "-89.9",
        "o-module-mapping:label": "Test label",
      },
    ],
    "dcterms:description": [{ "@value": "Description" }],
    "dcterms:type": [{ "@value": "Marker" }],
    "dcterms:spatial": [{ "@value": "Test University; Test City, Tennessee" }],
    thumbnail_display_urls: {
      square: "https://example.com/thumb.jpg",
    },
  };
}

function jsonResponse(body: unknown, totalResults: number | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (totalResults != null) headers["omeka-s-total-results"] = String(totalResults);
  return new Response(JSON.stringify(body), { status: 200, headers });
}

function snapshotPayload(ids: number[], fetchedAt: string): LegaciesPayload {
  return {
    meta: { fetchedAt, totalItems: ids.length, mappedItems: ids.length, institutions: 1, topTypes: [] },
    records: ids.map((id) => ({
      id,
      title: `Snapshot ${id}`,
      description: "From snapshot",
      lat: 35,
      lng: -89,
      classification: null,
      types: ["Marker"],
      type: "Marker",
      contexts: [],
      scope: null,
      periods: [],
      temporal: null,
      spatial: "Test University",
      place: null,
      label: null,
      people: [],
      image: null,
      itemUrl: `https://locatinglegacies.org/s/hub/item/${id}`,
    })),
  };
}

const request = () => handler.fetch(new Request("https://example.com/api/legacies"));

describe("/api/legacies", () => {
  beforeEach(() => {
    __resetCacheForTests({ fetch: FAST });
  });

  afterEach(async () => {
    await __waitForRefreshForTests();
    globalThis.fetch = originalFetch;
    __resetCacheForTests();
  });

  it("rejects unsupported query parameters before hitting the upstream API", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return jsonResponse([], 0);
    }) as typeof fetch;

    const response = await handler.fetch(new Request("https://example.com/api/legacies?cachebust=1"));

    expect(response.status).toBe(400);
    expect(fetchCalls).toBe(0);
    await expect(response.json()).resolves.toEqual({
      error: "Query parameters are not supported on this endpoint.",
    });
  });

  it("drops records with invalid upstream IDs while preserving valid records", async () => {
    globalThis.fetch = (async () =>
      jsonResponse([buildUpstreamItem(42), buildUpstreamItem('"><img src=x onerror=alert(1)>')], 1)) as typeof fetch;

    const response = await request();
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.records).toHaveLength(1);
    expect(payload.records[0].id).toBe(42);
    expect(payload.records[0].itemUrl).toBe("https://locatinglegacies.org/s/hub/item/42");
  });

  it("dedupes concurrent fetches and serves warm responses from memory cache", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return jsonResponse([buildUpstreamItem(7)], 1);
    }) as typeof fetch;

    const [first, second] = await Promise.all([request(), request()]);
    const third = await request();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(third.headers.get("cache-control")).toContain("s-maxage=3600");
  });

  it("fetches pages one at a time, never concurrently", async () => {
    let active = 0;
    let maxActive = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      const page = Number(new URL(String(input)).searchParams.get("page"));
      const ids = Array.from({ length: page < 3 ? 500 : 10 }, (_, i) => (page - 1) * 500 + i + 1);
      return jsonResponse(ids.map(buildUpstreamItem), 1010);
    }) as typeof fetch;

    const payload = await fetchLiveLegaciesData(FAST);

    expect(maxActive).toBe(1);
    expect(payload.records).toHaveLength(1010);
  });

  it("uses /index.php/api/items when the clean URL returns 404", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/index.php/api/items")) return jsonResponse([buildUpstreamItem(99)], 1);
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const response = await request();
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.records).toHaveLength(1);
    expect(payload.records[0].itemUrl).toBe("https://locatinglegacies.org/index.php/s/hub/item/99");
  });

  it("retries a page that times out", async () => {
    let calls = 0;
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("The operation timed out.")));
        });
      }
      return jsonResponse([buildUpstreamItem(5)], 1);
    }) as typeof fetch;

    const payload = await fetchLiveLegaciesData(FAST);

    expect(calls).toBe(2);
    expect(payload.records[0].id).toBe(5);
  });

  it("rejects a response without the total-results header", async () => {
    globalThis.fetch = (async () => jsonResponse([buildUpstreamItem(1)], null)) as typeof fetch;
    await expect(fetchLiveLegaciesData(FAST)).rejects.toThrow("omeka-s-total-results");
  });

  it("rejects a crawl that comes back short", async () => {
    globalThis.fetch = (async () => jsonResponse([buildUpstreamItem(1)], 50)) as typeof fetch;
    await expect(fetchLiveLegaciesData(FAST)).rejects.toThrow("1 of 50");
  });

  it("returns a 502 with detail when the upstream is down and no copy exists", async () => {
    globalThis.fetch = (async () => new Response("Bad Gateway", { status: 502 })) as typeof fetch;

    const response = await request();
    const body = await response.json();

    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.detail).toContain("HTTP 502");
  });

  it("answers from the snapshot immediately and refreshes it in the background", async () => {
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([1, 2], old) });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    globalThis.fetch = (async () => {
      await gate;
      return jsonResponse([buildUpstreamItem(1), buildUpstreamItem(2), buildUpstreamItem(3)], 3);
    }) as typeof fetch;

    const first = await request();
    const stale = await first.json();
    expect(first.status).toBe(200);
    expect(stale.records[0].title).toBe("Snapshot 1");
    expect(first.headers.get("cache-control")).toContain("s-maxage=300,");

    release();
    await __waitForRefreshForTests();

    const second = await request();
    const live = await second.json();
    expect(live.records).toHaveLength(3);
    expect(second.headers.get("cache-control")).toContain("s-maxage=3600");
  });

  it("keeps serving the snapshot when the upstream is down", async () => {
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([1, 2], old) });
    globalThis.fetch = (async () => new Response("Bad Gateway", { status: 502 })) as typeof fetch;

    const first = await request();
    await __waitForRefreshForTests();
    const second = await request();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect((await second.json()).records).toHaveLength(2);
  });

  it("serves a recent snapshot as fresh without contacting the upstream", async () => {
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([1], new Date().toISOString()) });
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return jsonResponse([], 0);
    }) as typeof fetch;

    const response = await request();

    expect(response.status).toBe(200);
    expect(fetchCalls).toBe(0);
    expect(response.headers.get("cache-control")).toContain("s-maxage=3600");
  });

  it("does not replace a good copy with a much smaller crawl", async () => {
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([1, 2, 3, 4, 5, 6], old) });
    globalThis.fetch = (async () => jsonResponse([buildUpstreamItem(1)], 1)) as typeof fetch;

    await request();
    await __waitForRefreshForTests();
    const response = await request();

    expect((await response.json()).records).toHaveLength(6);
  });

  it("reads /api/legacies for shared consumers without crawling the upstream", async () => {
    const copy = snapshotPayload([1, 2, 3], new Date().toISOString());
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      return Response.json(copy);
    }) as typeof fetch;

    const first = await getSharedLegaciesPayload("https://example.com");
    const second = await getSharedLegaciesPayload("https://example.com");

    expect(first.records).toHaveLength(3);
    expect(second).toBe(first);
    expect(seen).toEqual(["https://example.com/api/legacies"]);
  });

  it("uses the local copy when /api/legacies can't be read", async () => {
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([7], new Date().toISOString()) });
    globalThis.fetch = (async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;

    const payload = await getSharedLegaciesPayload("https://example.com");

    expect(payload.records[0].id).toBe(7);
  });

  it("seeds shared payload from local snapshot on cold start without blocking on /api/legacies", async () => {
    const older = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const newer = new Date().toISOString();
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([1, 2], older) });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      await gate;
      return Response.json(snapshotPayload([1, 2, 3], newer));
    }) as typeof fetch;

    // Must resolve before the gated /api/legacies fetch is released.
    const [first, second] = await Promise.all([
      getSharedLegaciesPayload("https://example.com"),
      getSharedLegaciesPayload("https://example.com"),
    ]);

    expect(first.records).toHaveLength(2);
    expect(second).toBe(first);
    expect(seen).toEqual(["https://example.com/api/legacies"]);

    release();
    await __waitForRefreshForTests();

    const refreshed = await getSharedLegaciesPayload("https://example.com");
    expect(refreshed.records).toHaveLength(3);
    expect(seen).toEqual(["https://example.com/api/legacies"]);
  });

  it("serves stale shared copy immediately after SHARED_REUSE_MS and refreshes once in the background", async () => {
    const initialTime = Date.now();
    const firstCopy = snapshotPayload([1, 2], new Date(initialTime - 60_000).toISOString());
    const updatedCopy = snapshotPayload([1, 2, 3, 4], new Date(initialTime + 11 * 60_000).toISOString());
    __resetCacheForTests({ fetch: FAST, snapshot: null });

    let fetchCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) return Response.json(firstCopy);
      await gate;
      return Response.json(updatedCopy);
    }) as typeof fetch;

    const realNow = Date.now;
    try {
      Date.now = () => initialTime;
      const warm = await getSharedLegaciesPayload("https://example.com");
      expect(warm.records).toHaveLength(2);
      expect(fetchCalls).toBe(1);

      // Expire the 10-minute SHARED_REUSE_MS window.
      Date.now = () => initialTime + 10 * 60 * 1000 + 1;
      const [staleA, staleB, staleC] = await Promise.all([
        getSharedLegaciesPayload("https://example.com"),
        getSharedLegaciesPayload("https://example.com"),
        getSharedLegaciesPayload("https://example.com"),
      ]);

      expect(staleA).toBe(warm);
      expect(staleB).toBe(warm);
      expect(staleC).toBe(warm);
      expect(fetchCalls).toBe(2);

      release();
      await __waitForRefreshForTests();

      const fresh = await getSharedLegaciesPayload("https://example.com");
      expect(fresh.records).toHaveLength(4);
      expect(fetchCalls).toBe(2);
    } finally {
      Date.now = realNow;
    }
  });

  it("preserves monotonic freshness when background shared refresh returns an older payload", async () => {
    const now = Date.now();
    const newerSnapshot = snapshotPayload([10, 20], new Date(now).toISOString());
    const olderApi = snapshotPayload([10], new Date(now - 60 * 60 * 1000).toISOString());
    __resetCacheForTests({ fetch: FAST, snapshot: newerSnapshot });

    globalThis.fetch = (async () => Response.json(olderApi)) as typeof fetch;

    const initial = await getSharedLegaciesPayload("https://example.com");
    await __waitForRefreshForTests();
    const after = await getSharedLegaciesPayload("https://example.com");

    expect(initial.records).toHaveLength(2);
    expect(after).toBe(initial);
    expect(after.records).toHaveLength(2);
  });

  it("does not block on HTTP 401 from /api/legacies, applies backoff, and does not crawl upstream", async () => {
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    __resetCacheForTests({ fetch: FAST, snapshot: snapshotPayload([7, 8], old) });

    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      await gate;
      return new Response("Unauthorized", { status: 401 });
    }) as typeof fetch;

    // Must return immediately before the 401 response resolves.
    const first = await getSharedLegaciesPayload("https://example.com");
    expect(first.records).toHaveLength(2);
    expect(seen).toEqual(["https://example.com/api/legacies"]);

    release();
    await __waitForRefreshForTests();

    // Subsequent calls during backoff must not re-fetch /api/legacies or crawl upstream.
    const second = await getSharedLegaciesPayload("https://example.com");
    expect(second).toBe(first);
    expect(seen).toEqual(["https://example.com/api/legacies"]);
  });

  it("still blocks on readThroughApi when snapshot is null and propagates upstream failure", async () => {
    __resetCacheForTests({ fetch: FAST, snapshot: null });
    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response("Bad Gateway", { status: 502 });
    }) as typeof fetch;

    await expect(getSharedLegaciesPayload("https://example.com")).rejects.toThrow("HTTP 502");
    expect(seen[0]).toBe("https://example.com/api/legacies");
  });
});

function hydrateMapRecord(r: LegaciesMapRecord, itemBaseUrl: string, descriptions: Record<string, string>) {
  return {
    ...r,
    description: descriptions[String(r.id)] ?? null,
    type: r.types[0] ?? null,
    scope: r.contexts[0] ?? null,
    temporal: r.periods[0] ?? null,
    label: r.label ?? r.place ?? r.spatial ?? null,
    itemUrl: r.itemUrl || `${itemBaseUrl}/${r.id}`,
  };
}

describe("compact map and descriptions projections", () => {
  beforeEach(() => {
    __resetCacheForTests({ fetch: FAST });
  });

  afterEach(async () => {
    await __waitForRefreshForTests();
    globalThis.fetch = originalFetch;
    __resetCacheForTests();
  });

  it("omits duplicate scalar fields, descriptions, modified, itemUrl, and redundant labels in toMapPayload()", () => {
    const full: LegaciesPayload = {
      meta: {
        fetchedAt: "2026-01-01T00:00:00.000Z",
        totalItems: 3,
        mappedItems: 3,
        institutions: 2,
        topTypes: [{ label: "Marker", count: 3 }],
      },
      records: [
        {
          id: 10,
          title: "Chapel Marker",
          description: "Long archival description here.",
          lat: 35.1,
          lng: -89.9,
          classification: "Class A",
          types: ["Marker", "Plaque"],
          type: "Marker",
          contexts: ["Campus"],
          scope: "Campus",
          periods: ["19th Century"],
          temporal: "19th Century",
          spatial: "Test University; Test City, TN",
          place: "Old Chapel",
          label: "Old Chapel", // equals place -> redundant
          people: ["Person One"],
          image: "https://example.com/10.jpg",
          itemUrl: "https://locatinglegacies.org/s/hub/item/10",
          modified: "2025-05-01T00:00:00.000Z",
        },
        {
          id: 11,
          title: "Quad Plaque",
          description: null,
          lat: 35.2,
          lng: -89.8,
          classification: null,
          types: ["Plaque"],
          type: "Plaque",
          contexts: [],
          scope: null,
          periods: [],
          temporal: null,
          spatial: "Other College; Town, VA",
          place: null,
          label: "Other College; Town, VA", // equals spatial when place is null -> redundant
          people: [],
          image: null,
          itemUrl: "https://locatinglegacies.org/s/hub/item/11",
          modified: "2025-06-01T00:00:00.000Z",
        },
        {
          id: 12,
          title: "Distinct Label Memorial",
          description: "Second archival description.",
          lat: 35.3,
          lng: -89.7,
          classification: null,
          types: ["Building"],
          type: "Building",
          contexts: ["Grounds"],
          scope: "Grounds",
          periods: ["20th Century"],
          temporal: "20th Century",
          spatial: "Other College; Town, VA",
          place: "North Lawn",
          label: "Custom Marker Label", // distinct from place and spatial -> preserved
          people: [],
          image: null,
          itemUrl: "https://locatinglegacies.org/s/hub/item/12",
          modified: null,
        },
      ],
    };

    const mapPayload = toMapPayload(full);
    const descPayload = toDescriptionsPayload(full);

    expect(mapPayload.meta.itemBaseUrl).toBe("https://locatinglegacies.org/s/hub/item");
    expect(mapPayload.records).toHaveLength(3);

    for (const rec of mapPayload.records) {
      expect("description" in rec).toBe(false);
      expect("type" in rec).toBe(false);
      expect("scope" in rec).toBe(false);
      expect("temporal" in rec).toBe(false);
      expect("itemUrl" in rec).toBe(false);
      expect("modified" in rec).toBe(false);
    }

    expect("label" in mapPayload.records[0]).toBe(false);
    expect("label" in mapPayload.records[1]).toBe(false);
    expect(mapPayload.records[2].label).toBe("Custom Marker Label");

    expect(descPayload).toEqual({
      meta: { fetchedAt: "2026-01-01T00:00:00.000Z" },
      descriptions: {
        "10": "Long archival description here.",
        "12": "Second archival description.",
      },
    });

    // Hydrating compact records + descriptions reconstructs identical client record fields
    const hydrated = mapPayload.records.map((r) =>
      hydrateMapRecord(r, mapPayload.meta.itemBaseUrl, descPayload.descriptions),
    );
    for (let i = 0; i < full.records.length; i++) {
      const { modified: _ignored, ...expected } = full.records[i];
      expect(hydrated[i]).toEqual(expected);
    }
  });

  it("preserves REWRITELESS_SOURCE base URLs in meta.itemBaseUrl", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/index.php/api/items")) return jsonResponse([buildUpstreamItem(99)], 1);
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const full = await fetchLiveLegaciesData(FAST);
    const mapPayload = toMapPayload(full);

    expect(mapPayload.meta.itemBaseUrl).toBe("https://locatinglegacies.org/index.php/s/hub/item");
    expect("itemUrl" in mapPayload.records[0]).toBe(false);

    const hydrated = hydrateMapRecord(
      mapPayload.records[0],
      mapPayload.meta.itemBaseUrl,
      toDescriptionsPayload(full).descriptions,
    );
    expect(hydrated.itemUrl).toBe("https://locatinglegacies.org/index.php/s/hub/item/99");
  });

  it("preserves thumb and square when present and omits them when absent in toMapPayload()", () => {
    const base = snapshotPayload([1, 2, 3], "2026-01-01T00:00:00.000Z");
    base.records[0].thumb = "https://example.com/1-medium.jpg";
    base.records[0].square = "https://example.com/1-square.jpg";
    base.records[1].thumb = null;
    base.records[1].square = null;

    const mapPayload = toMapPayload(base);

    expect(mapPayload.records[0].thumb).toBe("https://example.com/1-medium.jpg");
    expect(mapPayload.records[0].square).toBe("https://example.com/1-square.jpg");

    expect("thumb" in mapPayload.records[1]).toBe(false);
    expect("square" in mapPayload.records[1]).toBe(false);
    expect("thumb" in mapPayload.records[2]).toBe(false);
    expect("square" in mapPayload.records[2]).toBe(false);
  });

  it("serves /api/legacies-map and /api/legacies-descriptions from cached payload without extra crawls", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return jsonResponse([buildUpstreamItem(42)], 1);
    }) as typeof fetch;

    const mapRes = await mapHandler.fetch(new Request("https://example.com/api/legacies-map"));
    const descRes = await descriptionsHandler.fetch(new Request("https://example.com/api/legacies-descriptions"));

    expect(mapRes.status).toBe(200);
    expect(descRes.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(mapRes.headers.get("cache-control")).toContain("s-maxage=3600");
    expect(descRes.headers.get("cache-control")).toContain("s-maxage=3600");

    const mapBody = await mapRes.json();
    const descBody = await descRes.json();
    expect(mapBody.meta.itemBaseUrl).toBe("https://locatinglegacies.org/s/hub/item");
    expect(mapBody.records[0].id).toBe(42);
    expect("description" in mapBody.records[0]).toBe(false);
    expect(descBody.descriptions["42"]).toBe("Description");
  });

  it("rejects query parameters on /api/legacies-map and /api/legacies-descriptions with 400", async () => {
    const mapRes = await mapHandler.fetch(new Request("https://example.com/api/legacies-map?foo=1"));
    const descRes = await descriptionsHandler.fetch(
      new Request("https://example.com/api/legacies-descriptions?bar=2"),
    );

    expect(mapRes.status).toBe(400);
    expect(descRes.status).toBe(400);
    expect(mapRes.headers.get("cache-control")).toBe("no-store");
    expect(descRes.headers.get("cache-control")).toBe("no-store");
  });
});
