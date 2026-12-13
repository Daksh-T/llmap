import { readFile } from "node:fs/promises";
import { join } from "node:path";

const PRIMARY_SOURCE = {
  apiRoot: "https://locatinglegacies.org/api/items",
  siteItemUrl: "https://locatinglegacies.org/s/hub/item",
} as const;
// Same Omeka install without URL rewriting; used only when the clean URL 404s.
const REWRITELESS_SOURCE = {
  apiRoot: "https://locatinglegacies.org/index.php/api/items",
  siteItemUrl: "https://locatinglegacies.org/index.php/s/hub/item",
} as const;
type Source = typeof PRIMARY_SOURCE | typeof REWRITELESS_SOURCE;

const PER_PAGE = 500;
const MAX_PAGES = 20;
const FRESH_TTL_SECONDS = 60 * 60;
const FRESH_TTL_MS = FRESH_TTL_SECONDS * 1000;
const STALE_WHILE_REVALIDATE_SECONDS = 60 * 60 * 24 * 7;
// After a failed refresh, keep serving the last good copy for a while before
// asking again (jittered, so separate instances don't crawl at the same moment).
const REFRESH_BACKOFF_MS = FRESH_TTL_MS;
// A crawl that returns far fewer records than the copy we hold is treated as a bad crawl.
const MIN_RETAINED_RATIO = 0.5;
// CDN lifetime of a copy that is still waiting on a live refresh.
const STALE_TTL_SECONDS = 60 * 5;
// How long a function that reads through /api/legacies reuses what it got.
const SHARED_REUSE_MS = 10 * 60 * 1000;
const SHARED_BACKOFF_MS = SHARED_REUSE_MS;
const SHARED_TIMEOUT_MS = 15_000;
const SNAPSHOT_PATH = join("public", "data", "legacies.json");

export type FetchOptions = {
  /** Abort a single upstream request after this long. */
  requestTimeoutMs?: number;
  /** Give up on the whole crawl after this long. */
  deadlineMs?: number;
  /** Attempts per page. */
  attempts?: number;
  /** Base delay between attempts (multiplied by the attempt number). */
  retryDelayMs?: number;
};

// Pages are fetched one at a time, each with a generous timeout.
const RUNTIME_FETCH: Required<FetchOptions> = {
  requestTimeoutMs: 60_000,
  deadlineMs: 240_000,
  attempts: 3,
  retryDelayMs: 2_000,
};

type UpstreamItem = Record<string, any>;

export type LegaciesRecord = {
  id: number;
  title: string;
  description: string | null;
  lat: number;
  lng: number;
  classification: string | null;
  types: string[];
  type: string | null;
  contexts: string[];
  scope: string | null;
  periods: string[];
  temporal: string | null;
  spatial: string | null;
  place: string | null;
  label: string | null;
  people: string[];
  image: string | null;
  /** Medium (or square) thumbnail derivative URL; omitted when identical to image. */
  thumb?: string | null;
  /** Square thumbnail derivative URL; omitted when identical to image or thumb. */
  square?: string | null;
  itemUrl: string;
  /** Last edit in the source collection (ISO 8601); absent in older snapshots. */
  modified?: string | null;
};

export type LegaciesPayload = {
  meta: {
    fetchedAt: string;
    totalItems: number;
    mappedItems: number;
    institutions: number;
    topTypes: Array<{ label: string; count: number }>;
  };
  records: LegaciesRecord[];
};

export type LegaciesMapRecord = {
  id: number;
  title: string;
  lat: number;
  lng: number;
  classification: string | null;
  types: string[];
  contexts: string[];
  periods: string[];
  spatial: string | null;
  place: string | null;
  label?: string | null;
  people: string[];
  image: string | null;
  thumb?: string | null;
  square?: string | null;
  itemUrl?: string;
};

export type LegaciesMapPayload = {
  meta: LegaciesPayload["meta"] & {
    itemBaseUrl: string;
  };
  records: LegaciesMapRecord[];
};

export type LegaciesDescriptionsPayload = {
  meta: {
    fetchedAt: string;
  };
  descriptions: Record<string, string>;
};

function inferItemBaseUrl(records: LegaciesRecord[]): string {
  for (const r of records) {
    if (typeof r.itemUrl === "string") {
      const suffix = `/${r.id}`;
      if (r.itemUrl.endsWith(suffix)) {
        return r.itemUrl.slice(0, -suffix.length);
      }
    }
  }
  return PRIMARY_SOURCE.siteItemUrl;
}

export function toMapPayload(payload: LegaciesPayload): LegaciesMapPayload {
  const itemBaseUrl = inferItemBaseUrl(payload.records);
  return {
    meta: {
      ...payload.meta,
      itemBaseUrl,
    },
    records: payload.records.map((r) => {
      const compact: LegaciesMapRecord = {
        id: r.id,
        title: r.title,
        lat: r.lat,
        lng: r.lng,
        classification: r.classification,
        types: r.types,
        contexts: r.contexts,
        periods: r.periods,
        spatial: r.spatial,
        place: r.place,
        people: r.people,
        image: r.image,
      };
      if (r.thumb) {
        compact.thumb = r.thumb;
      }
      if (r.square) {
        compact.square = r.square;
      }
      const fallbackLabel = r.place ?? r.spatial ?? null;
      if (r.label != null && r.label !== fallbackLabel) {
        compact.label = r.label;
      }
      if (r.itemUrl && r.itemUrl !== `${itemBaseUrl}/${r.id}`) {
        compact.itemUrl = r.itemUrl;
      }
      return compact;
    }),
  };
}

export function toDescriptionsPayload(payload: LegaciesPayload): LegaciesDescriptionsPayload {
  const descriptions: Record<string, string> = {};
  for (const r of payload.records) {
    if (r.description) {
      descriptions[String(r.id)] = r.description;
    }
  }
  return {
    meta: {
      fetchedAt: payload.meta.fetchedAt,
    },
    descriptions,
  };
}

export function cacheControlForPayload(payload: LegaciesPayload): string {
  const fresh = Date.parse(payload.meta.fetchedAt) + FRESH_TTL_MS > Date.now();
  return `public, max-age=60, s-maxage=${fresh ? FRESH_TTL_SECONDS : STALE_TTL_SECONDS}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}`;
}

function getDisplayValue(values?: any[]): string | null {
  if (!values?.length) return null;

  for (const value of values) {
    if (typeof value?.display_title === "string" && value.display_title.trim()) {
      return value.display_title.trim();
    }

    if (typeof value?.["@value"] === "string" && value["@value"].trim()) {
      return value["@value"].trim();
    }

    if (typeof value?.["o:label"] === "string" && value["o:label"].trim()) {
      return value["o:label"].trim();
    }
  }

  return null;
}

function getDisplayValues(values?: any[]): string[] {
  if (!values?.length) return [];
  return values
    .map((entry) => getDisplayValue([entry]))
    .filter((value): value is string => Boolean(value));
}

function normalizeText(text: string | null): string | null {
  if (!text) return null;
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized || null;
}

function parseRecordId(value: unknown): number | null {
  const id =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;

  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function buildUrl(apiRoot: string, page: number, perPage: number) {
  const url = new URL(apiRoot);
  url.searchParams.set("site_id", "7");
  url.searchParams.set("resource_template_id[]", "2");
  url.searchParams.set("sort_by", "id");
  url.searchParams.set("sort_order", "asc");
  url.searchParams.set("per_page", String(perPage));
  url.searchParams.set("page", String(page));
  return url;
}

class UpstreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

async function fetchPage(apiRoot: string, page: number, perPage: number, timeoutMs: number) {
  let response: Response;
  try {
    response = await fetch(buildUrl(apiRoot, page, perPage), {
      headers: { Accept: "application/ld+json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new UpstreamError(error instanceof Error ? error.message : String(error));
  }

  if (!response.ok) {
    throw new UpstreamError(`HTTP ${response.status}`, response.status);
  }

  const totalHeader = response.headers.get("omeka-s-total-results");
  const totalResults = totalHeader == null ? Number.NaN : Number(totalHeader);
  if (!Number.isSafeInteger(totalResults) || totalResults < 0) {
    throw new UpstreamError("missing or invalid omeka-s-total-results header");
  }

  let items: unknown;
  try {
    items = await response.json();
  } catch {
    throw new UpstreamError("response body is not JSON");
  }
  if (!Array.isArray(items)) {
    throw new UpstreamError("response body is not an item list");
  }

  return { items: items as UpstreamItem[], totalResults };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchPageWithRetry(
  source: Source,
  page: number,
  opts: Required<FetchOptions>,
  deadline: number,
): Promise<{ source: Source; items: UpstreamItem[]; totalResults: number }> {
  const failures: string[] = [];
  let current = source;

  for (let attempt = 1; attempt <= opts.attempts; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < 1_000) {
      failures.push("crawl deadline reached");
      break;
    }

    try {
      const result = await fetchPage(current.apiRoot, page, PER_PAGE, Math.min(opts.requestTimeoutMs, remaining));
      return { source: current, ...result };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${current.apiRoot} page ${page} (attempt ${attempt}): ${message}`);

      if (error instanceof UpstreamError && error.status === 404 && current === PRIMARY_SOURCE) {
        current = REWRITELESS_SOURCE;
        attempt--; // switching URL form is not a retry
        continue;
      }
    }

    if (attempt < opts.attempts) {
      await sleep(Math.min(opts.retryDelayMs * attempt, Math.max(0, deadline - Date.now())));
    }
  }

  throw new Error(failures.join("; "));
}

function parseIsoDate(value: unknown) {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

export function normalizeRecord(item: UpstreamItem, siteItemUrl: string): LegaciesRecord | null {
  const id = parseRecordId(item["o:id"]);
  if (id == null) return null;

  const marker = item["o-module-mapping:marker"]?.[0];
  const lat = Number(marker?.["o-module-mapping:lat"]);
  const lng = Number(marker?.["o-module-mapping:lng"]);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }

  const title = item["o:title"] ?? "Untitled memorial";
  const description = normalizeText(getDisplayValue(item["dcterms:description"]));
  const classification = getDisplayValue(item["dcterms:identifier"]);
  const types = getDisplayValues(item["dcterms:type"]);
  const contexts = getDisplayValues(item["dcterms:extent"]);
  const periods = getDisplayValues(item["dcterms:temporal"]);
  const type = types[0] ?? null;
  const scope = contexts[0] ?? null;
  const temporal = periods[0] ?? null;
  const spatial = getDisplayValue(item["dcterms:spatial"]);
  const place = getDisplayValue(item["bio:place"]);
  const people = getDisplayValues(item["bio:agent"]);
  const label = marker?.["o-module-mapping:label"] ?? place ?? spatial ?? null;

  const thumbs = item["thumbnail_display_urls"];
  const large = typeof thumbs?.large === "string" && thumbs.large ? thumbs.large : null;
  const medium = typeof thumbs?.medium === "string" && thumbs.medium ? thumbs.medium : null;
  const squareUrl = typeof thumbs?.square === "string" && thumbs.square ? thumbs.square : null;
  const image = large ?? medium ?? squareUrl ?? null;
  const thumbCandidate = medium ?? squareUrl ?? null;
  const thumb = thumbCandidate && thumbCandidate !== image ? thumbCandidate : undefined;
  const square = squareUrl && squareUrl !== image && squareUrl !== thumb ? squareUrl : undefined;

  return {
    id,
    title,
    description,
    lat,
    lng,
    classification,
    types,
    type,
    contexts,
    scope,
    periods,
    temporal,
    spatial,
    place,
    label,
    people,
    image,
    ...(thumb ? { thumb } : {}),
    ...(square ? { square } : {}),
    itemUrl: `${siteItemUrl}/${id}`,
    modified: parseIsoDate(item["o:modified"]?.["@value"] ?? item["o:created"]?.["@value"]),
  };
}

function buildPayload(normalized: LegaciesRecord[], totalItems: number): LegaciesPayload {
  const institutions = new Set(
    normalized.map((item) => item.spatial).filter((value): value is string => Boolean(value)),
  );

  const types = new Map<string, number>();
  for (const item of normalized) {
    const labels = item.types?.length ? item.types : [item.type ?? "Unclassified"];
    for (const label of labels) {
      types.set(label, (types.get(label) ?? 0) + 1);
    }
  }

  return {
    meta: {
      fetchedAt: new Date().toISOString(),
      totalItems,
      mappedItems: normalized.length,
      institutions: institutions.size,
      topTypes: [...types.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([label, count]) => ({ label, count })),
    },
    records: normalized,
  };
}

/**
 * Crawls every page from the Omeka API, one request at a time. Throws (naming
 * each failed request) if any page cannot be read or the crawl comes back
 * short, so a partial crawl is never mistaken for the full collection.
 */
export async function fetchLiveLegaciesData(options: FetchOptions = {}): Promise<LegaciesPayload> {
  const opts = { ...RUNTIME_FETCH, ...options };
  const deadline = Date.now() + opts.deadlineMs;
  const items = new Map<number, UpstreamItem>();

  const first = await fetchPageWithRetry(PRIMARY_SOURCE, 1, opts, deadline);
  const { source, totalResults } = first;
  const totalPages = Math.max(1, Math.ceil(totalResults / PER_PAGE));
  if (totalPages > MAX_PAGES) {
    throw new Error(`Upstream page count ${totalPages} exceeds safety limit ${MAX_PAGES}`);
  }

  const add = (list: UpstreamItem[]) => {
    for (const item of list) {
      const id = parseRecordId(item?.["o:id"]);
      if (id != null && !items.has(id)) items.set(id, item);
    }
  };
  add(first.items);

  for (let page = 2; page <= totalPages; page++) {
    const result = await fetchPageWithRetry(source, page, opts, deadline);
    add(result.items);
  }

  if (totalResults > 0 && items.size < totalResults * 0.95) {
    throw new Error(`Upstream returned ${items.size} of ${totalResults} items`);
  }

  const normalized = [...items.values()]
    .map((item) => normalizeRecord(item, source.siteItemUrl))
    .filter((entry): entry is LegaciesRecord => Boolean(entry));

  if (totalResults > 0 && normalized.length === 0) {
    throw new Error("Upstream returned no mappable records");
  }

  return buildPayload(normalized, totalResults);
}

export function isValidPayload(value: unknown): value is LegaciesPayload {
  const payload = value as LegaciesPayload | null;
  return (
    Boolean(payload) &&
    typeof payload!.meta?.fetchedAt === "string" &&
    Array.isArray(payload!.records) &&
    payload!.records.length > 0 &&
    payload!.records.every((r) => Number.isSafeInteger(r?.id) && Number.isFinite(r?.lat) && Number.isFinite(r?.lng))
  );
}

/* ── Last-known-good copy ─────────────────────────────
   1. In memory: the newest good crawl this instance has made.
   2. The build-time snapshot (public/data/legacies.json), read from the
      function bundle, or from the site's own CDN if it isn't bundled.
   Visitors are answered from these immediately; a live crawl runs in the
   background (kept alive with the platform's waitUntil) and replaces them.
   Only when no copy exists at all does a request wait on the live crawl.
   ───────────────────────────────────────────────────── */

let lastGood: LegaciesPayload | null = null;
let freshUntil = 0;
let nextRefreshAt = 0;
let refreshing: Promise<LegaciesPayload> | null = null;
let snapshotLoad: Promise<LegaciesPayload | null> | null = null;
let localSnapshotLoad: Promise<LegaciesPayload | null> | null = null;
let snapshotOverride: { value: LegaciesPayload | null } | null = null;
let fetchOptions: FetchOptions = {};
let cacheEpoch = 0;

async function readLocalSnapshot(): Promise<LegaciesPayload | null> {
  if (snapshotOverride) return snapshotOverride.value;

  for (const path of [join(process.cwd(), SNAPSHOT_PATH), join(import.meta.dir ?? ".", "..", SNAPSHOT_PATH)]) {
    try {
      const parsed = JSON.parse(await readFile(path, "utf8"));
      if (isValidPayload(parsed)) return parsed;
    } catch {}
  }

  return null;
}

function loadLocalSnapshot(): Promise<LegaciesPayload | null> {
  const epoch = cacheEpoch;
  localSnapshotLoad ??= readLocalSnapshot().then((snapshot) => {
    if (epoch === cacheEpoch && !snapshot) localSnapshotLoad = null;
    return snapshot;
  });
  return localSnapshotLoad;
}

async function readSnapshot(origin?: string): Promise<LegaciesPayload | null> {
  if (snapshotOverride) return snapshotOverride.value;

  const local = await readLocalSnapshot();
  if (local) return local;

  if (origin) {
    try {
      const response = await fetch(new URL("/data/legacies.json", origin), {
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) {
        const parsed = await response.json();
        if (isValidPayload(parsed)) return parsed;
      }
    } catch {}
  }

  return null;
}

function loadSnapshot(origin?: string) {
  snapshotLoad ??= readSnapshot(origin).then((snapshot) => {
    if (!snapshot) snapshotLoad = null; // try again on a later request
    return snapshot;
  });
  return snapshotLoad;
}

function adopt(payload: LegaciesPayload) {
  if (lastGood && Date.parse(payload.meta.fetchedAt) <= Date.parse(lastGood.meta.fetchedAt)) return;
  lastGood = payload;
  freshUntil = Date.parse(payload.meta.fetchedAt) + FRESH_TTL_MS;
}

function keepAlive(promise: Promise<unknown>) {
  const settled = promise.catch(() => {});
  const context = (globalThis as any)[Symbol.for("@vercel/request-context")]?.get?.();
  context?.waitUntil?.(settled);
}

function refresh(): Promise<LegaciesPayload> {
  refreshing ??= fetchLiveLegaciesData(fetchOptions)
    .then((payload) => {
      if (lastGood && payload.records.length < lastGood.records.length * MIN_RETAINED_RATIO) {
        throw new Error(
          `Live crawl returned ${payload.records.length} records; holding ${lastGood.records.length}`,
        );
      }
      lastGood = payload;
      freshUntil = Date.now() + FRESH_TTL_MS;
      nextRefreshAt = 0;
      return payload;
    })
    .catch((error) => {
      nextRefreshAt = Date.now() + REFRESH_BACKOFF_MS * (0.5 + Math.random());
      console.warn(`[legacies] live refresh failed: ${error instanceof Error ? error.message : error}`);
      throw error;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function resolvePayload(origin?: string): Promise<{ payload: LegaciesPayload; fresh: boolean }> {
  if (lastGood && Date.now() < freshUntil) return { payload: lastGood, fresh: true };

  if (!lastGood) {
    const snapshot = await loadSnapshot(origin);
    if (snapshot) adopt(snapshot);
    if (lastGood && Date.now() < freshUntil) return { payload: lastGood, fresh: true };
  }

  if (lastGood) {
    if (!refreshing && Date.now() >= nextRefreshAt) keepAlive(refresh().catch(() => {}));
    return { payload: lastGood, fresh: false };
  }

  return { payload: await refresh(), fresh: true };
}

/** The API route's own copy: crawls the upstream when it is due. */
export async function getLegaciesPayload(origin?: string): Promise<LegaciesPayload> {
  return (await resolvePayload(origin)).payload;
}

let sharedCopy: LegaciesPayload | null = null;
let sharedCheckedAt = 0;
let sharedNextRefreshAt = 0;
let sharedLoad: Promise<LegaciesPayload> | null = null;

async function fetchSharedFromApi(origin: string): Promise<LegaciesPayload> {
  const response = await fetch(new URL("/api/legacies", origin), {
    signal: AbortSignal.timeout(SHARED_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (!isValidPayload(payload)) {
    throw new Error("invalid payload");
  }
  return payload;
}

async function readThroughApi(origin: string): Promise<LegaciesPayload> {
  try {
    return await fetchSharedFromApi(origin);
  } catch {}
  return getLegaciesPayload(origin);
}

function refreshShared(origin: string, fallbackToLive: boolean): Promise<LegaciesPayload> {
  const epoch = cacheEpoch;
  sharedLoad ??= (fallbackToLive ? readThroughApi(origin) : fetchSharedFromApi(origin))
    .then((payload) => {
      if (epoch !== cacheEpoch) return payload;
      if (!sharedCopy || Date.parse(payload.meta.fetchedAt) >= Date.parse(sharedCopy.meta.fetchedAt)) {
        sharedCopy = payload;
      }
      sharedCheckedAt = Date.now();
      sharedNextRefreshAt = 0;
      return sharedCopy!;
    })
    .catch((error) => {
      if (epoch === cacheEpoch) {
        if (sharedCopy) {
          sharedNextRefreshAt = Date.now() + SHARED_BACKOFF_MS * (0.5 + Math.random());
          if (!fallbackToLive) {
            console.warn(`[legacies] shared refresh failed: ${error instanceof Error ? error.message : error}`);
          }
          return sharedCopy;
        }
      }
      throw error;
    })
    .finally(() => {
      if (epoch === cacheEpoch) {
        sharedLoad = null;
      }
    });
  return sharedLoad;
}

/**
 * For other functions (the SEO pages): seeds from the bundled local snapshot
 * on cold start and reuses each in-memory copy for a few minutes, refreshing
 * asynchronously through /api/legacies so only the API route ever crawls the
 * upstream. Only blocks on readThroughApi when neither an in-memory copy nor a
 * local snapshot exists.
 */
export async function getSharedLegaciesPayload(origin: string): Promise<LegaciesPayload> {
  if (sharedCopy && Date.now() - sharedCheckedAt < SHARED_REUSE_MS) return sharedCopy;

  if (!sharedCopy) {
    const snapshot = await loadLocalSnapshot();
    if (snapshot && !sharedCopy) {
      sharedCopy = snapshot;
    }
  }

  if (sharedCopy) {
    if (!sharedLoad && Date.now() >= sharedNextRefreshAt) {
      keepAlive(refreshShared(origin, false));
    }
    return sharedCopy;
  }

  return refreshShared(origin, true);
}

export function __resetCacheForTests(
  config: { snapshot?: LegaciesPayload | null; fetch?: FetchOptions } = {},
) {
  cacheEpoch += 1;
  lastGood = null;
  freshUntil = 0;
  nextRefreshAt = 0;
  refreshing = null;
  snapshotLoad = null;
  localSnapshotLoad = null;
  snapshotOverride = { value: config.snapshot ?? null };
  sharedCopy = null;
  sharedCheckedAt = 0;
  sharedNextRefreshAt = 0;
  sharedLoad = null;
  fetchOptions = config.fetch ?? {};
}

export async function __waitForRefreshForTests() {
  await Promise.all([refreshing?.catch(() => {}), sharedLoad?.catch(() => {})]);
}

export default {
  async fetch(req = new Request("http://localhost/api/legacies")) {
    const url = new URL(req.url);
    if ([...url.searchParams.keys()].length > 0) {
      return Response.json(
        { error: "Query parameters are not supported on this endpoint." },
        {
          status: 400,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    try {
      const { payload, fresh } = await resolvePayload(url.origin);

      return Response.json(payload, {
        headers: {
          // Fresh: the CDN serves it for an hour. Either way the CDN keeps
          // serving its copy instantly for a week while one background request
          // revalidates; a copy awaiting a live refresh is rechecked after 5 minutes.
          "Cache-Control": `public, max-age=60, s-maxage=${fresh ? FRESH_TTL_SECONDS : STALE_TTL_SECONDS}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}`,
        },
      });
    } catch (error) {
      return Response.json(
        {
          error: "Failed to fetch Locating Legacies data.",
          detail: error instanceof Error ? error.message : "Unknown error",
        },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  },
};
