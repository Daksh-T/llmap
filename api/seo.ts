/**
 * Crawlable, server-rendered pages for search engines (and for anyone
 * without JavaScript). The atlas itself is a client-rendered map, which
 * crawlers index poorly; these give every memorial its own indexable URL.
 *
 *   /robots.txt          → ?r=robots
 *   /sitemap.xml         → ?r=sitemap
 *   /llms.txt            → ?r=llms    (plain-text guide for AI crawlers and agents)
 *   /memorials           → ?r=index   (every memorial, grouped by institution)
 *   /memorials/:id       → ?r=item    (one memorial, with structured data)
 *
 * Rewrites live in vercel.json (and dev.ts for local development).
 */

import { getSharedLegaciesPayload } from "./legacies";

type Rec = Awaited<ReturnType<typeof getSharedLegaciesPayload>>["records"][number];

const SITE_NAME = "Locating Legacies Atlas";
const DEFAULT_SITE_URL = "https://llmap-iota.vercel.app";
const CACHE = "public, max-age=300, s-maxage=3600, stale-while-revalidate=604800";

function siteUrl(req: Request) {
  const configured = process.env.SITE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (host && !/^(localhost|127\.|\[::1\])/.test(host)) {
    const proto = req.headers.get("x-forwarded-proto") || "https";
    return `${proto}://${host}`;
  }
  return host ? `http://${host}` : DEFAULT_SITE_URL;
}

function esc(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// JSON inside <script> must not be able to close the tag
function jsonLd(data: unknown) {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}

function truncate(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd()}…`;
}

// Source titles sometimes end in a full stop ("Portrait of X."), which reads oddly in a tab or result.
function cleanTitle(title: string) {
  return title.trim().replace(/(?<![A-Z]\.[A-Z]|\b[A-Z]|\b(?:Jr|Sr|St|Dr|Mr|Mrs|Ms|Rev|Inc|Co|Ave))\.$/, "").trim();
}

// "Davidson College; Davidson, North Carolina" → institution + town. A few
// source records use a comma instead of the semicolon; treat them the same.
function splitSpatial(spatial: string | null) {
  if (!spatial) return { institution: null, town: null };
  const at = spatial.includes(";") ? spatial.indexOf(";") : spatial.indexOf(",");
  if (at < 0) return { institution: spatial.trim(), town: null };
  return { institution: spatial.slice(0, at).trim(), town: spatial.slice(at + 1).trim() || null };
}

function institutionName(spatial: string | null) {
  return splitSpatial(spatial).institution;
}

// Same palette and hash as the map's markers (public/app.js typeColor), so a
// type has the same colour on both.
const TYPE_COLOURS = ["#e8903a", "#e86464", "#5ab8e0", "#72c47a", "#c47ecf", "#e0c04a", "#50c8a8", "#e07898", "#7898e0", "#d4784a"];
function typeColour(type: string | null) {
  if (!type) return TYPE_COLOURS[0];
  let h = 0;
  for (let i = 0; i < type.length; i++) h = (Math.imul(31, h) + type.charCodeAt(i)) | 0;
  return TYPE_COLOURS[Math.abs(h) % TYPE_COLOURS.length];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function placeOf(rec: Rec) {
  return rec.place || rec.label || rec.spatial || null;
}

function html(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "Cache-Control": CACHE },
  });
}

function layout({
  title,
  description,
  canonical,
  image,
  structured,
  body,
  noindex = false,
}: {
  title: string;
  description: string;
  canonical: string;
  image?: string | null;
  structured?: unknown;
  body: string;
  noindex?: boolean;
}) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark light">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="${noindex ? "noindex, follow" : "index, follow, max-image-preview:large"}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(image || new URL("/atlas-preview.jpg", canonical).toString())}">
<meta property="og:image:alt" content="${esc(image ? `Photograph: ${title.split(" | ")[0]}` : `${SITE_NAME}: a map of memorials across U.S. campuses`)}">
<meta property="og:locale" content="en_US">
<meta name="twitter:card" content="${image ? "summary" : "summary_large_image"}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/icon-192.png" sizes="192x192" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="stylesheet" href="/fonts/fonts.css">
<link rel="stylesheet" href="/page.css">
${structured ? `<script type="application/ld+json">${jsonLd(structured)}</script>` : ""}
</head>
<body>
<a class="skip-link" href="#content">Skip to content</a>
<header class="site-head">
  <a class="site-brand" href="/"><span class="pip" aria-hidden="true"></span>${SITE_NAME}</a>
  <nav aria-label="Site">
    <a href="/">Map</a>
    <a href="/memorials">All memorials</a>
    <a href="https://locatinglegacies.org/" rel="noopener">Locating Slavery's Legacies</a>
  </nav>
</header>
<main id="content" tabindex="-1">
${body}
</main>
<footer class="site-foot">
  <p>Data from the <a href="https://locatinglegacies.org/" rel="noopener">Locating Slavery's Legacies</a> project. Map data &copy; OpenStreetMap contributors.</p>
</footer>
</body>
</html>`;
}

/* ── robots.txt ─────────────────────────────────────── */

function robots(base: string) {
  return new Response(
    [
      "User-agent: *",
      "Allow: /",
      "Disallow: /api/config",
      "",
      `Sitemap: ${base}/sitemap.xml`,
      "",
    ].join("\n"),
    { headers: { "content-type": "text/plain; charset=utf-8", "Cache-Control": CACHE } },
  );
}

/* ── sitemap.xml ────────────────────────────────────── */

function latest(records: Rec[], fallback: string) {
  let max = "";
  for (const r of records) if (r.modified && r.modified > max) max = r.modified;
  return max || fallback;
}

function sitemap(base: string, records: Rec[], fetchedAt: string) {
  // lastmod is each memorial's real edit date in the source collection, so
  // crawlers only revisit pages that changed. Older snapshots lack it; omit then.
  const newest = latest(records, fetchedAt);
  const urls = [
    { loc: `${base}/`, lastmod: newest },
    { loc: `${base}/memorials`, lastmod: newest },
    ...records.map((r) => ({ loc: `${base}/memorials/${r.id}`, lastmod: r.modified, image: r.image })),
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls
  .map(
    (u: { loc: string; lastmod?: string | null; image?: string | null }) =>
      `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.slice(0, 10)}</lastmod>` : ""}${
        u.image ? `<image:image><image:loc>${esc(u.image)}</image:loc></image:image>` : ""
      }</url>`,
  )
  .join("\n")}
</urlset>
`;
  return new Response(body, {
    headers: { "content-type": "application/xml; charset=utf-8", "Cache-Control": CACHE },
  });
}

/* ── llms.txt (https://llmstxt.org) ─────────────────── */

function md(text: string) {
  return text.replace(/([\\\[\]])/g, "\\$1").replace(/\s+/g, " ").trim();
}

function llms(base: string, records: Rec[]) {
  const groups = new Map<string, Rec[]>();
  for (const r of records) {
    const key = institutionName(r.spatial) || "Other locations";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const sections = [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(
      ([name, list]) =>
        `### ${md(name)}\n\n${list
          .sort((a, b) => a.title.localeCompare(b.title))
          .map((r) => `- [${md(r.title)}](${base}/memorials/${r.id})${r.type ? `: ${md(r.type)}` : ""}`)
          .join("\n")}`,
    )
    .join("\n\n");

  const body = `# ${SITE_NAME}

> An interactive map of ${records.length} memorials, markers, buildings and landscapes that acknowledge slavery and its legacies at ${[...groups.keys()].filter((k) => k !== "Other locations").length} U.S. colleges and universities. Data comes from the Locating Slavery's Legacies project (https://locatinglegacies.org/).

Each memorial has a server-rendered page with its description, location, type, period, the people it memorializes, and schema.org structured data. The map at ${base}/ needs JavaScript; the pages below do not.

## Pages

- [Interactive map](${base}/): the atlas itself. Deep links: \`/?id=<memorial id>\`, \`/?q=<search>\`, \`/?type=<memorial type>\`
- [All memorials](${base}/memorials): every memorial as plain HTML, grouped by institution
- [Sitemap](${base}/sitemap.xml)
- [Source project: Locating Slavery's Legacies](https://locatinglegacies.org/)

## Memorials by institution

${sections}
`;
  return new Response(body, {
    headers: { "content-type": "text/markdown; charset=utf-8", "Cache-Control": CACHE },
  });
}

/* ── /memorials ─────────────────────────────────────── */

function indexPage(base: string, records: Rec[]) {
  const OTHER = "Other locations";
  const groups = new Map<string, { town: string | null; list: Rec[] }>();
  for (const r of records) {
    const { institution, town } = splitSpatial(r.spatial);
    const key = institution || OTHER;
    if (!groups.has(key)) groups.set(key, { town, list: [] });
    const g = groups.get(key)!;
    g.town ||= town;
    g.list.push(r);
  }
  // Alphabetical, with the catch-all last
  const sorted = [...groups.entries()].sort((a, b) =>
    a[0] === OTHER ? 1 : b[0] === OTHER ? -1 : a[0].localeCompare(b[0]),
  );
  const schools = sorted.filter(([name]) => name !== OTHER).length;
  const canonical = `${base}/memorials`;
  const description = `Browse all ${records.length} memorials, markers and named buildings acknowledging slavery's legacies at ${schools} U.S. colleges and universities, by school.`;

  // Screen readers hear a short link (the memorial's name) followed by its
  // type and place as plain text; the whole card stays clickable via CSS.
  const sep = `<span class="visually-hidden">, </span>`;
  const item = (r: Rec) => {
    const place = placeOf(r);
    const where = place && place !== r.spatial && !r.spatial?.startsWith(place) ? place : null;
    const thumb = r.square ?? r.thumb ?? r.image;
    return `<li class="memorial-card">
      ${
        thumb
          ? `<img class="thumb" src="${esc(thumb)}" alt="" width="56" height="56" loading="lazy" decoding="async">`
          : `<span class="thumb thumb-empty" aria-hidden="true"></span>`
      }
      <div class="card-text">
        <h3 class="card-title"><a href="/memorials/${r.id}">${esc(cleanTitle(r.title))}</a></h3>
        <p class="card-meta">${
          r.type ? `<span class="type"><span class="dot" style="--dot:${typeColour(r.type)}" aria-hidden="true"></span>${esc(r.type)}</span>` : ""
        }${r.type && where ? sep : ""}${where ? `<span class="where">${esc(where)}</span>` : ""}</p>
      </div>
    </li>`;
  };

  const body = `
<h1>All mapped memorials</h1>
<p class="lede">${esc(description)} Explore them on the <a href="/">interactive map</a>.</p>
<nav class="toc" aria-labelledby="toc-title">
  <h2 id="toc-title" class="toc-title" tabindex="-1">Jump to a school</h2>
  <ul>${sorted
    .map(
      ([name, g], i) => `<li><a href="#inst-${i}">
      <span class="toc-name">${esc(name)}</span>${g.town ? `${sep}<span class="toc-town">${esc(g.town)}</span>` : ""}${sep}<span class="toc-count">${plural(g.list.length, "memorial")}</span>
    </a></li>`,
    )
    .join("")}</ul>
</nav>
${sorted
  .map(
    ([name, g], i) => `
<section class="school">
  <div class="school-head">
    <h2 id="inst-${i}" tabindex="-1">${esc(name)}</h2>
    <p class="school-meta">${[g.town, plural(g.list.length, "memorial")].filter(Boolean).map(esc).join(" · ")}</p>
  </div>
  <ul class="memorial-grid">
    ${g.list
      .sort((a, b) => a.title.localeCompare(b.title))
      .map(item)
      .join("")}
  </ul>
  <p class="back-top"><a href="#toc-title">Back to all schools</a></p>
</section>`,
  )
  .join("")}`;

  return html(
    layout({
      title: `All mapped memorials — ${SITE_NAME}`,
      description,
      canonical,
      body,
      structured: {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: "All mapped memorials",
        url: canonical,
        description,
        isPartOf: { "@type": "WebSite", "@id": `${base}/#website`, name: SITE_NAME, url: `${base}/` },
        mainEntity: {
          "@type": "ItemList",
          numberOfItems: records.length,
          itemListElement: records.map((r, i) => ({
            "@type": "ListItem",
            position: i + 1,
            url: `${base}/memorials/${r.id}`,
            name: r.title,
          })),
        },
      },
    }),
  );
}

/* ── /memorials/:id ─────────────────────────────────── */

function itemPage(base: string, rec: Rec) {
  const canonical = `${base}/memorials/${rec.id}`;
  const name = cleanTitle(rec.title);
  const inst = institutionName(rec.spatial);
  const place = placeOf(rec);
  const types = rec.types?.length ? rec.types : rec.type ? [rec.type] : [];
  const periods = rec.periods?.length ? rec.periods : rec.temporal ? [rec.temporal] : [];
  const contexts = rec.contexts?.length ? rec.contexts : rec.scope ? [rec.scope] : [];
  const description = truncate(
    rec.description ||
      `${name}${types.length ? ` — ${types.join(", ").toLowerCase()}` : ""}${inst ? ` at ${inst}` : ""}, part of the Locating Slavery's Legacies project.`,
    158,
  );
  const title = `${name}${inst ? ` — ${inst}` : ""} | ${SITE_NAME}`;

  const details = [
    ["Location", place],
    ["Institution", rec.spatial !== place ? [inst, splitSpatial(rec.spatial).town].filter(Boolean).join(", ") : null],
    ["Type", types.join(" · ")],
    ["Legacies classification", rec.classification],
    ["Memorial context", contexts.join(" · ")],
    ["Period", periods.join(" · ")],
  ].filter(([, v]) => v);

  const body = `
<nav class="crumbs" aria-label="Breadcrumb">
  <ol><li><a href="/">Map</a></li><li><a href="/memorials">All memorials</a></li><li aria-current="page">${esc(name)}</li></ol>
</nav>
<article class="memorial">
  <h1>${esc(name)}</h1>
  ${rec.image ? `<figure><img src="${esc(rec.image)}" alt="Photograph: ${esc(name)}" loading="eager" decoding="async"></figure>` : ""}
  <p class="desc">${esc(rec.description || "No public description was provided in the source record.")}</p>
  <dl class="details">
    ${details.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}
    ${rec.people?.length ? `<div><dt>Memorialized</dt><dd><ul>${rec.people.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></dd></div>` : ""}
  </dl>
  <p class="actions">
    <a class="button primary" href="/?id=${rec.id}">View on the map</a>
    <a class="button" href="${esc(rec.itemUrl)}" rel="noopener">Source record at Locating Legacies</a>
  </p>
</article>`;

  const structured = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "LandmarksOrHistoricalBuildings",
        "@id": `${canonical}#place`,
        name: name,
        url: canonical,
        description: rec.description || description,
        ...(rec.image ? { image: rec.image } : {}),
        geo: { "@type": "GeoCoordinates", latitude: rec.lat, longitude: rec.lng },
        hasMap: `${base}/?id=${rec.id}`,
        subjectOf: { "@type": "WebPage", url: canonical, isPartOf: { "@type": "WebSite", "@id": `${base}/#website`, name: SITE_NAME, url: `${base}/` } },
        ...(rec.modified ? { dateModified: rec.modified } : {}),
        sameAs: rec.itemUrl,
        ...(inst
          ? {
              containedInPlace: {
                "@type": "CollegeOrUniversity",
                name: inst,
                ...(rec.spatial?.includes(";") ? { address: rec.spatial.split(";")[1].trim() } : {}),
              },
            }
          : {}),
        ...(rec.people?.length
          ? { about: rec.people.map((name) => ({ "@type": "Person", name })) }
          : {}),
        ...(types.length ? { keywords: types.join(", ") } : {}),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Map", item: `${base}/` },
          { "@type": "ListItem", position: 2, name: "All memorials", item: `${base}/memorials` },
          { "@type": "ListItem", position: 3, name: name, item: canonical },
        ],
      },
    ],
  };

  return html(layout({ title, description, canonical, image: rec.image, structured, body }));
}

function notFound(base: string) {
  return html(
    layout({
      title: `Memorial not found — ${SITE_NAME}`,
      description: "This memorial could not be found.",
      canonical: `${base}/memorials`,
      noindex: true,
      body: `<h1>Memorial not found</h1><p class="lede">It may have been removed from the source collection. Browse <a href="/memorials">all memorials</a> or return to the <a href="/">map</a>.</p>`,
    }),
    404,
  );
}

export default {
  async fetch(req: Request) {
    const url = new URL(req.url);
    const route = url.searchParams.get("r");
    const base = siteUrl(req);

    if (route === "robots") return robots(base);

    let payload;
    try {
      payload = await getSharedLegaciesPayload(url.origin);
    } catch {
      return new Response("Memorial data is temporarily unavailable.", {
        status: 503,
        headers: { "Retry-After": "120", "Cache-Control": "no-store" },
      });
    }

    switch (route) {
      case "sitemap":
        return sitemap(base, payload.records, payload.meta.fetchedAt);
      case "llms":
        return llms(base, payload.records);
      case "index":
        return indexPage(base, payload.records);
      case "item": {
        const id = Number(url.searchParams.get("id"));
        const rec = Number.isSafeInteger(id) ? payload.records.find((r) => r.id === id) : undefined;
        return rec ? itemPage(base, rec) : notFound(base);
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  },
};
