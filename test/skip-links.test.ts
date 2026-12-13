import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { __resetCacheForTests } from "../api/legacies.ts";
import seoHandler from "../api/seo.ts";

const originalFetch = globalThis.fetch;

function mockUpstream() {
  const items = [
    {
      "o:id": 7,
      "o:title": "Hall of Names",
      "o-module-mapping:marker": [
        { "o-module-mapping:lat": "35.1", "o-module-mapping:lng": "-89.9", "o-module-mapping:label": "Library" },
      ],
      "dcterms:description": [{ "@value": "A memorial description." }],
      "dcterms:type": [{ "@value": "Marker" }],
      "dcterms:spatial": [{ "@value": "Rhodes College; Memphis, Tennessee" }],
      "o:modified": { "@value": "2023-08-05T00:22:42+00:00" },
    },
  ];
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(items), {
      status: 200,
      headers: { "content-type": "application/json", "omeka-s-total-results": String(items.length) },
    })) as typeof fetch;
}

describe("skip links and focus targets", () => {
  const indexHtml = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

  beforeEach(() => {
    __resetCacheForTests();
    mockUpstream();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    __resetCacheForTests();
  });

  it("places both skip links inside #app before the topbar", () => {
    const appStart = indexHtml.indexOf('<div class="app" id="app">');
    const topbarStart = indexHtml.indexOf('<header class="topbar">');
    const skipToMap = indexHtml.indexOf('<a class="skip-link" href="#map">');
    const skipToIndex = indexHtml.indexOf('<a class="skip-link" href="#results-list">');

    expect(appStart).toBeGreaterThan(-1);
    expect(topbarStart).toBeGreaterThan(appStart);
    expect(skipToMap).toBeGreaterThan(appStart);
    expect(skipToMap).toBeLessThan(topbarStart);
    expect(skipToIndex).toBeGreaterThan(skipToMap);
    expect(skipToIndex).toBeLessThan(topbarStart);
  });

  it("makes #map programmatically focusable while preserving ledger landmarks", () => {
    expect(indexHtml).toContain('<div id="map" class="map-canvas" tabindex="-1"></div>');
    expect(indexHtml).toContain('<nav class="ledger is-collapsed" id="ledger" aria-labelledby="ledger-heading">');
    expect(indexHtml).toContain('<ol id="results-list" class="ledger-scroll" tabindex="-1" aria-labelledby="ledger-heading"></ol>');
  });

  it("renders <main id=\"content\" tabindex=\"-1\"> on index, memorial, and 404 SEO pages", async () => {
    for (const query of ["r=index", "r=item&id=7", "r=item&id=999999999"]) {
      const res = await seoHandler.fetch(new Request(`https://llmap.example/api/seo?${query}`, { headers: { host: "llmap.example" } }));
      const html = await res.text();
      expect(html).toContain('<a class="skip-link" href="#content">Skip to content</a>');
      expect(html).toContain('<main id="content" tabindex="-1">');
    }
  });
});
