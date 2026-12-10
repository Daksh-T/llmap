import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { __resetCacheForTests } from "./legacies";
import seo from "./seo";

const originalFetch = globalThis.fetch;

function upstreamItem(id: number, title: string) {
  return {
    "o:id": id,
    "o:title": title,
    "o-module-mapping:marker": [
      { "o-module-mapping:lat": "35.1", "o-module-mapping:lng": "-89.9", "o-module-mapping:label": "Library" },
    ],
    "dcterms:description": [{ "@value": "A memorial description." }],
    "dcterms:type": [{ "@value": "Marker" }],
    "dcterms:spatial": [{ "@value": "Rhodes College; Memphis, Tennessee" }],
    "o:modified": { "@value": `2023-0${id % 9 + 1}-05T00:22:42+00:00` },
  };
}

function mockUpstream(items: unknown[]) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(items), {
      status: 200,
      headers: { "content-type": "application/json", "omeka-s-total-results": String(items.length) },
    })) as typeof fetch;
}

const req = (q: string) =>
  new Request(`https://llmap.example/api/seo?${q}`, { headers: { host: "llmap.example" } });

describe("SEO routes", () => {
  beforeEach(() => {
    __resetCacheForTests();
    delete process.env.SITE_URL;
    mockUpstream([upstreamItem(7, "Hall <of> Names"), upstreamItem(9, "Second Marker")]);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    __resetCacheForTests();
  });

  it("serves robots.txt pointing at the sitemap", async () => {
    const res = await seo.fetch(req("r=robots"));
    const text = await res.text();
    expect(text).toContain("Allow: /");
    expect(text).toContain("Sitemap: https://llmap.example/sitemap.xml");
  });

  it("lists every memorial in the sitemap", async () => {
    const res = await seo.fetch(req("r=sitemap"));
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();
    expect(xml).toContain("<loc>https://llmap.example/</loc>");
    expect(xml).toContain("<loc>https://llmap.example/memorials/7</loc>");
    expect(xml).toContain("<loc>https://llmap.example/memorials/9</loc>");
  });

  it("uses each memorial's source edit date as lastmod", async () => {
    const xml = await (await seo.fetch(req("r=sitemap"))).text();
    expect(xml).toContain("<loc>https://llmap.example/memorials/7</loc><lastmod>2023-08-05</lastmod>");
    expect(xml).toContain("<loc>https://llmap.example/memorials/9</loc><lastmod>2023-01-05</lastmod>");
    expect(xml).toContain("<loc>https://llmap.example/</loc><lastmod>2023-08-05</lastmod>");
    expect(xml).not.toContain("<priority>");
  });

  it("serves llms.txt listing every memorial as markdown", async () => {
    const res = await seo.fetch(req("r=llms"));
    expect(res.headers.get("content-type")).toContain("text/markdown");
    const text = await res.text();
    expect(text.startsWith("# Locating Legacies Atlas")).toBe(true);
    expect(text).toContain("### Rhodes College");
    expect(text).toContain("- [Hall <of> Names](https://llmap.example/memorials/7): Marker");
  });

  it("renders an escaped, indexable memorial page with structured data", async () => {
    const res = await seo.fetch(req("r=item&id=7"));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h1>Hall &lt;of&gt; Names</h1>");
    expect(html).not.toContain("<of>");
    expect(html).toContain('<link rel="canonical" href="https://llmap.example/memorials/7">');
    expect(html).toContain('"@type":"LandmarksOrHistoricalBuildings"');
    expect(html).toContain('href="/?id=7"');
  });

  it("renders the index grouped by institution", async () => {
    const html = await (await seo.fetch(req("r=index"))).text();
    expect(html).toContain('<h2 id="inst-0" tabindex="-1">Rhodes College</h2>');
    expect(html).toContain('<p class="school-meta">Memphis, Tennessee · 2 memorials</p>');
    expect(html).toContain('<span class="toc-count">2 memorials</span>');
    expect(html).toContain('<h3 class="card-title"><a href="/memorials/9">Second Marker</a></h3>');
  });

  it("merges comma- and semicolon-separated institutions and lists other locations last", async () => {
    const wm = (id: number, spatial: string | null) => {
      const item: Record<string, unknown> = upstreamItem(id, `Item ${id}`);
      if (spatial) item["dcterms:spatial"] = [{ "@value": spatial }];
      else delete item["dcterms:spatial"];
      return item;
    };
    mockUpstream([
      wm(1, "William & Mary; Williamsburg, Virginia"),
      wm(2, "William & Mary, Williamsburg, Virginia"),
      wm(3, null),
      wm(4, "Agnes Scott College; Decatur, Georgia"),
    ]);
    const html = await (await seo.fetch(req("r=index"))).text();
    expect(html.match(/<h2 id="inst-\d+" tabindex="-1">William &amp; Mary<\/h2>/g)?.length).toBe(1);
    expect(html).toContain("Williamsburg, Virginia · 2 memorials");
    expect(html).toContain("at 2 U.S. colleges and universities");
    const order = [...html.matchAll(/<h2 id="inst-\d+" tabindex="-1">([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(order).toEqual(["Agnes Scott College", "William &amp; Mary", "Other locations"]);
  });

  it("returns a noindex 404 for unknown memorials", async () => {
    const res = await seo.fetch(req("r=item&id=12345"));
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("noindex");
  });

  it("prefers SITE_URL for canonical links", async () => {
    process.env.SITE_URL = "https://atlas.example.org/";
    const text = await (await seo.fetch(req("r=robots"))).text();
    expect(text).toContain("Sitemap: https://atlas.example.org/sitemap.xml");
    delete process.env.SITE_URL;
  });
});

describe("Heading focus-visible styles", () => {
  const pageCss = readFileSync(new URL("../public/page.css", import.meta.url), "utf8");
  const stylesCss = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");

  it("preserves :focus-visible outlines on /memorials anchor headings", () => {
    expect(pageCss).not.toMatch(/\.school-head\s+h2:focus(?!:not\(:focus-visible\))[^{]*\{[^}]*outline\s*:\s*(?:none|0)/);
    expect(pageCss).not.toMatch(/\.toc-title:focus(?!:not\(:focus-visible\))[^{]*\{[^}]*outline\s*:\s*(?:none|0)/);
    expect(pageCss).toContain(
      ".school-head h2:focus:not(:focus-visible), .toc-title:focus:not(:focus-visible) { outline: none; }",
    );
    expect(pageCss).toContain(
      ".school-head h2:focus-visible, .toc-title:focus-visible { outline: 2px solid var(--focus); outline-offset: 4px; }",
    );
    expect(pageCss).toMatch(
      /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?\.school-head h2:focus-visible,\s*\.toc-title:focus-visible\s*\{\s*outline-color:\s*Highlight;\s*\}/,
    );
  });

  it("preserves :focus-visible outline on #record-title in the map app", () => {
    expect(stylesCss).not.toMatch(/\.record-title:focus(?!:not\(:focus-visible\))[^{]*\{[^}]*outline\s*:\s*(?:none|0)/);
    expect(stylesCss).toContain(".record-title:focus:not(:focus-visible) { outline: none; }");
    expect(stylesCss).toContain(
      ".record-title:focus-visible { outline: 2px solid var(--focus-outline); outline-offset: 4px; }",
    );
  });
});
