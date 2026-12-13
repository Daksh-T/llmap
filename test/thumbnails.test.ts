import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  __resetCacheForTests,
  isValidPayload,
  normalizeRecord,
  type LegaciesPayload,
} from "../api/legacies";
import seo from "../api/seo";

const SITE_ITEM_URL = "https://locatinglegacies.org/s/hub/item";
const originalFetch = globalThis.fetch;

function makeUpstreamItem(
  id: number,
  thumbs?: { large?: string | null; medium?: string | null; square?: string | null } | null,
) {
  return {
    "o:id": id,
    "o:title": `Memorial ${id}`,
    "o-module-mapping:marker": [
      { "o-module-mapping:lat": "35.1", "o-module-mapping:lng": "-89.9", "o-module-mapping:label": `Site ${id}` },
    ],
    "dcterms:description": [{ "@value": `Description for memorial ${id}.` }],
    "dcterms:type": [{ "@value": "Marker" }],
    "dcterms:spatial": [{ "@value": "Rhodes College; Memphis, Tennessee" }],
    "o:modified": { "@value": "2024-06-01T00:00:00+00:00" },
    ...(thumbs !== undefined ? { thumbnail_display_urls: thumbs } : {}),
  };
}

describe("normalizeRecord thumbnail derivatives", () => {
  it("populates thumb and square when Omeka S provides distinct derivatives", () => {
    const rec = normalizeRecord(
      makeUpstreamItem(101, {
        large: "https://locatinglegacies.org/files/large/abc.jpg",
        medium: "https://locatinglegacies.org/files/medium/abc.jpg",
        square: "https://locatinglegacies.org/files/square/abc.jpg",
      }),
      SITE_ITEM_URL,
    );

    expect(rec).not.toBeNull();
    expect(rec!.image).toBe("https://locatinglegacies.org/files/large/abc.jpg");
    expect(rec!.thumb).toBe("https://locatinglegacies.org/files/medium/abc.jpg");
    expect(rec!.square).toBe("https://locatinglegacies.org/files/square/abc.jpg");
  });

  it("omits thumb and square when all derivatives match image (e.g. /files/asset/)", () => {
    const assetUrl = "https://locatinglegacies.org/files/asset/def.jpg";
    const rec = normalizeRecord(
      makeUpstreamItem(102, {
        large: assetUrl,
        medium: assetUrl,
        square: assetUrl,
      }),
      SITE_ITEM_URL,
    );

    expect(rec).not.toBeNull();
    expect(rec!.image).toBe(assetUrl);
    expect("thumb" in rec!).toBe(false);
    expect("square" in rec!).toBe(false);
  });

  it("populates thumb with square and omits redundant square when medium is absent", () => {
    const rec = normalizeRecord(
      makeUpstreamItem(103, {
        large: "https://locatinglegacies.org/files/large/ghi.jpg",
        medium: null,
        square: "https://locatinglegacies.org/files/square/ghi.jpg",
      }),
      SITE_ITEM_URL,
    );

    expect(rec).not.toBeNull();
    expect(rec!.image).toBe("https://locatinglegacies.org/files/large/ghi.jpg");
    expect(rec!.thumb).toBe("https://locatinglegacies.org/files/square/ghi.jpg");
    expect("square" in rec!).toBe(false);
  });

  it("preserves image as medium ?? square ?? null and omits redundant fields", () => {
    const mediumOnly = normalizeRecord(
      makeUpstreamItem(104, {
        medium: "https://locatinglegacies.org/files/medium/jkl.jpg",
        square: "https://locatinglegacies.org/files/square/jkl.jpg",
      }),
      SITE_ITEM_URL,
    );
    expect(mediumOnly!.image).toBe("https://locatinglegacies.org/files/medium/jkl.jpg");
    expect("thumb" in mediumOnly!).toBe(false);
    expect(mediumOnly!.square).toBe("https://locatinglegacies.org/files/square/jkl.jpg");

    const squareOnly = normalizeRecord(
      makeUpstreamItem(105, {
        square: "https://locatinglegacies.org/files/square/mno.jpg",
      }),
      SITE_ITEM_URL,
    );
    expect(squareOnly!.image).toBe("https://locatinglegacies.org/files/square/mno.jpg");
    expect("thumb" in squareOnly!).toBe(false);
    expect("square" in squareOnly!).toBe(false);

    const noImage = normalizeRecord(makeUpstreamItem(106), SITE_ITEM_URL);
    expect(noImage!.image).toBeNull();
    expect("thumb" in noImage!).toBe(false);
    expect("square" in noImage!).toBe(false);
  });

  it("keeps isValidPayload compatible with snapshots with or without thumb/square", () => {
    const legacySnapshot: LegaciesPayload = {
      meta: {
        fetchedAt: "2026-01-01T00:00:00.000Z",
        totalItems: 1,
        mappedItems: 1,
        institutions: 1,
        topTypes: [],
      },
      records: [
        {
          id: 1,
          title: "Legacy Memorial",
          description: null,
          lat: 35.1,
          lng: -89.9,
          classification: null,
          types: ["Marker"],
          type: "Marker",
          contexts: [],
          scope: null,
          periods: [],
          temporal: null,
          spatial: "Rhodes College",
          place: null,
          label: null,
          people: [],
          image: "https://locatinglegacies.org/files/large/legacy.jpg",
          itemUrl: "https://locatinglegacies.org/s/hub/item/1",
        },
      ],
    };

    const derivativeSnapshot: LegaciesPayload = {
      ...legacySnapshot,
      records: [
        {
          ...legacySnapshot.records[0],
          thumb: "https://locatinglegacies.org/files/medium/legacy.jpg",
          square: "https://locatinglegacies.org/files/square/legacy.jpg",
        },
      ],
    };

    expect(isValidPayload(legacySnapshot)).toBe(true);
    expect(isValidPayload(derivativeSnapshot)).toBe(true);
  });
});

describe("SEO routes thumbnail selection", () => {
  const req = (q: string) =>
    new Request(`https://llmap.example/api/seo?${q}`, { headers: { host: "llmap.example" } });

  beforeEach(() => {
    __resetCacheForTests();
    delete process.env.SITE_URL;
    const items = [
      makeUpstreamItem(201, {
        large: "https://locatinglegacies.org/files/large/one.jpg",
        medium: "https://locatinglegacies.org/files/medium/one.jpg",
        square: "https://locatinglegacies.org/files/square/one.jpg",
      }),
      makeUpstreamItem(202, {
        large: "https://locatinglegacies.org/files/large/two.jpg",
        medium: "https://locatinglegacies.org/files/medium/two.jpg",
        square: null,
      }),
      makeUpstreamItem(203, {
        large: "https://locatinglegacies.org/files/asset/three.jpg",
        medium: "https://locatinglegacies.org/files/asset/three.jpg",
        square: "https://locatinglegacies.org/files/asset/three.jpg",
      }),
      makeUpstreamItem(204, null),
    ];
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(items), {
        status: 200,
        headers: { "content-type": "application/json", "omeka-s-total-results": String(items.length) },
      })) as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    __resetCacheForTests();
  });

  it("renders r.square ?? r.thumb ?? r.image in /memorials index cards", async () => {
    const html = await (await seo.fetch(req("r=index"))).text();

    // Record 201 has distinct square -> uses square, not large or medium
    expect(html).toContain(
      '<img class="thumb" src="https://locatinglegacies.org/files/square/one.jpg" alt="" width="56" height="56" loading="lazy" decoding="async">',
    );
    expect(html).not.toContain("https://locatinglegacies.org/files/large/one.jpg");

    // Record 202 has thumb (medium) and no square -> falls back to thumb
    expect(html).toContain(
      '<img class="thumb" src="https://locatinglegacies.org/files/medium/two.jpg" alt="" width="56" height="56" loading="lazy" decoding="async">',
    );
    expect(html).not.toContain("https://locatinglegacies.org/files/large/two.jpg");

    // Record 203 is an /files/asset/ item (no thumb/square) -> falls back to image
    expect(html).toContain(
      '<img class="thumb" src="https://locatinglegacies.org/files/asset/three.jpg" alt="" width="56" height="56" loading="lazy" decoding="async">',
    );

    // Record 204 has no image -> renders empty placeholder
    expect(html).toContain('<span class="thumb thumb-empty" aria-hidden="true"></span>');
  });

  it("keeps full-resolution r.image on /memorials/:id and /sitemap.xml", async () => {
    const itemHtml = await (await seo.fetch(req("r=item&id=201"))).text();
    expect(itemHtml).toContain(
      '<figure><img src="https://locatinglegacies.org/files/large/one.jpg" alt="Photograph: Memorial 201" loading="eager" decoding="async"></figure>',
    );
    expect(itemHtml).toContain(
      '<meta property="og:image" content="https://locatinglegacies.org/files/large/one.jpg">',
    );
    expect(itemHtml).toContain('"image":"https://locatinglegacies.org/files/large/one.jpg"');
    expect(itemHtml).not.toContain("https://locatinglegacies.org/files/square/one.jpg");
    expect(itemHtml).not.toContain("https://locatinglegacies.org/files/medium/one.jpg");

    const sitemapXml = await (await seo.fetch(req("r=sitemap"))).text();
    expect(sitemapXml).toContain(
      "<image:image><image:loc>https://locatinglegacies.org/files/large/one.jpg</image:loc></image:image>",
    );
    expect(sitemapXml).not.toContain("https://locatinglegacies.org/files/square/one.jpg");
    expect(sitemapXml).not.toContain("https://locatinglegacies.org/files/medium/one.jpg");
  });
});

/* ── Catalog modal & dossier image selection (public/app.js) ────────── */

const PUBLIC_DIR = path.resolve(import.meta.dir, "../public");

function findChrome(): string | null {
  for (const candidate of [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

const SVG_PLACEHOLDER = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#445544"/></svg>`;

const CATALOG_FIXTURE = {
  meta: {
    fetchedAt: "2026-12-10T12:00:00.000Z",
    totalItems: 4,
    mappedItems: 4,
    institutions: 1,
    topTypes: [{ label: "Marker", count: 4 }],
  },
  records: [
    {
      id: 301,
      title: "Memorial With All Derivatives",
      description: "Has large, medium, and square.",
      lat: 35.1,
      lng: -89.9,
      classification: null,
      types: ["Marker"],
      type: "Marker",
      contexts: [],
      scope: null,
      periods: [],
      temporal: null,
      spatial: "Rhodes College; Memphis, Tennessee",
      place: "Campus Quad",
      label: "Campus Quad",
      people: [],
      image: "/img/large-301.svg",
      thumb: "/img/medium-301.svg",
      square: "/img/square-301.svg",
      itemUrl: "https://locatinglegacies.org/s/hub/item/301",
    },
    {
      id: 302,
      title: "Memorial With Square Only Derivative",
      description: "Has large and square, no thumb.",
      lat: 35.11,
      lng: -89.91,
      classification: null,
      types: ["Marker"],
      type: "Marker",
      contexts: [],
      scope: null,
      periods: [],
      temporal: null,
      spatial: "Rhodes College; Memphis, Tennessee",
      place: "North Hall",
      label: "North Hall",
      people: [],
      image: "/img/large-302.svg",
      square: "/img/square-302.svg",
      itemUrl: "https://locatinglegacies.org/s/hub/item/302",
    },
    {
      id: 303,
      title: "Legacy Snapshot Memorial",
      description: "Has image only, no thumb or square.",
      lat: 35.12,
      lng: -89.92,
      classification: null,
      types: ["Marker"],
      type: "Marker",
      contexts: [],
      scope: null,
      periods: [],
      temporal: null,
      spatial: "Rhodes College; Memphis, Tennessee",
      place: "South Hall",
      label: "South Hall",
      people: [],
      image: "/img/asset-303.svg",
      itemUrl: "https://locatinglegacies.org/s/hub/item/303",
    },
    {
      id: 304,
      title: "Unillustrated Memorial",
      description: "Has no image at all.",
      lat: 35.13,
      lng: -89.93,
      classification: null,
      types: ["Marker"],
      type: "Marker",
      contexts: [],
      scope: null,
      periods: [],
      temporal: null,
      spatial: "Rhodes College; Memphis, Tennessee",
      place: "East Lawn",
      label: "East Lawn",
      people: [],
      image: null,
      itemUrl: "https://locatinglegacies.org/s/hub/item/304",
    },
  ],
};

class CDPClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
  }

  static async connect(wsUrl: string): Promise<CDPClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Failed to connect to CDP at ${wsUrl}`));
    });
    return new CDPClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value as T;
  }

  async waitFor(expression: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${expression})`)) return;
      await Bun.sleep(40);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  close() {
    this.ws.close();
  }
}

const chromePath = findChrome();

describe.skipIf(!chromePath)("catalog modal and dossier image selection (public/app.js)", () => {
  let server: ReturnType<typeof Bun.serve>;
  let chromeProc: ReturnType<typeof Bun.spawn>;
  let cdp: CDPClient;
  let baseUrl = "";

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (
          url.pathname === "/data/legacies.json" ||
          url.pathname === "/api/legacies" ||
          url.pathname === "/data/legacies-map.json" ||
          url.pathname === "/api/legacies-map"
        ) {
          return new Response(JSON.stringify(CATALOG_FIXTURE), {
            headers: { "content-type": "application/json" },
          });
        }
        if (url.pathname === "/api/config") {
          return new Response("{}", { headers: { "content-type": "application/json" } });
        }
        if (url.pathname.startsWith("/img/")) {
          return new Response(SVG_PLACEHOLDER, {
            headers: { "content-type": "image/svg+xml" },
          });
        }
        const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
        const filePath = path.resolve(PUBLIC_DIR, rel);
        if (!filePath.startsWith(PUBLIC_DIR)) return new Response("Forbidden", { status: 403 });
        if (!existsSync(filePath)) return new Response("Not found", { status: 404 });
        return new Response(Bun.file(filePath));
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    chromeProc = Bun.spawn(
      [
        chromePath!,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--remote-debugging-port=0",
        "about:blank",
      ],
      { stderr: "pipe" },
    );

    const reader = chromeProc.stderr.getReader();
    let stderrBuf = "";
    let port = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      stderrBuf += new TextDecoder().decode(value);
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        port = m[1];
        break;
      }
    }
    reader.releaseLock();

    const targets = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget) throw new Error("No page target found in headless Chrome");

    cdp = await CDPClient.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
  });

  afterAll(() => {
    cdp?.close();
    chromeProc?.kill();
    server?.stop(true);
  });

  it("renders r.thumb ?? r.square ?? r.image in #catalog-grid and keeps r.image in #dossier", async () => {
    await cdp.send("Page.navigate", { url: `${baseUrl}/?id=301` });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden') && document.querySelector('.record-img')`,
    );

    // Dossier hero must keep full-resolution r.image
    const dossierImgSrc = await cdp.eval<string | null>(
      `document.querySelector('.record-img')?.getAttribute('src') ?? null`,
    );
    expect(dossierImgSrc).toBe("/img/large-301.svg");

    // Open catalog modal
    await cdp.eval(`document.getElementById('mapped-btn').click()`);
    await cdp.waitFor(`document.querySelectorAll('#catalog-grid .cat-card').length === 4`);

    const cards = await cdp.eval<Array<{ id: string | null; imgSrc: string | null; hasPlaceholder: boolean }>>(`
      Array.from(document.querySelectorAll('#catalog-grid .cat-card')).map((btn) => ({
        id: btn.getAttribute('data-id'),
        imgSrc: btn.querySelector('.cat-thumb')?.getAttribute('src') ?? null,
        hasPlaceholder: Boolean(btn.querySelector('.cat-placeholder')),
      }))
    `);

    const byId = new Map(cards.map((c) => [c.id, c]));
    expect(byId.get("301")).toEqual({ id: "301", imgSrc: "/img/medium-301.svg", hasPlaceholder: false });
    expect(byId.get("302")).toEqual({ id: "302", imgSrc: "/img/square-302.svg", hasPlaceholder: false });
    expect(byId.get("303")).toEqual({ id: "303", imgSrc: "/img/asset-303.svg", hasPlaceholder: false });
    expect(byId.get("304")).toEqual({ id: "304", imgSrc: null, hasPlaceholder: true });
  });
});
