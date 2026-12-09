# Locating Legacies Atlas

An editorial map of memorials to the enslaved and the legacies of slavery at U.S. colleges and universities, powered by the public Omeka API at `locatinglegacies.org`.

## Local development

```bash
bun install
bun run dev
```

`bun run dev` copies the map engine and fonts into `public/` (see `scripts/build.ts`) and starts the local Bun server in `dev.ts`, which mirrors the Vercel routing:

- `public/` for static assets
- `/api/legacies`, `/api/config` for the data and runtime config
- `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/memorials`, `/memorials/:id` → `api/seo.ts`

Run the tests with `bun test`.

## How it loads fast

- **Data snapshot.** `bun run build` (Vercel's build command) crawls every memorial once and writes `public/data/legacies.json`. The page preloads it from the CDN, so first paint never waits on the upstream Omeka API. Pages are fetched one at a time (500 per page) with generous timeouts and retries. A crawl that comes back short or malformed is rejected. If the upstream can't be read at build time, the snapshot already deployed at `SITE_URL` is carried forward. A snapshot older than 6 hours is refreshed quietly in the background.
- **`/api/legacies`** answers immediately from its last-known-good copy (the newest crawl it has made, else the build snapshot bundled with the function). When that copy is over an hour old, the next request starts one live crawl in the background; with no visitors, nothing runs. It waits on the upstream only when it has no copy at all. Fresh data is CDN-cached for an hour, a copy awaiting a refresh for 5 minutes, and the CDN serves stale for up to a week while it revalidates. The `/memorials` pages and sitemap read `/api/legacies` through the CDN (reusing each copy for 10 minutes), so the API route is the only thing that crawls the upstream.
- **Same-origin assets.** MapLibre and the fonts are served from this site (no unpkg / Google Fonts round trips) and preloaded in parallel with the data.

Redeploy (or add a Vercel deploy hook on a schedule) to refresh the snapshot.

## Maps

MapLibre GL renders the basemap and the memorial markers on the GPU, so zooming and pinching are continuous. Basemaps are tried in order:

1. **Dark theme: Stadia Maps Alidade Smooth Dark. Light theme: Stadia Maps Outdoors.** Stadia authorises requests by domain (`llmap-iota.vercel.app` is registered in the Stadia dashboard; `localhost` works without setup), so no API key ships to the browser. Add any new production domain there too.
2. **If Stadia is unreachable** (e.g. on preview deployments whose domain Stadia doesn't know): OpenFreeMap Liberty (no key) for light, then CARTO (Voyager darkened with a CSS filter for dark, Positron for light). `CARTO_API_KEY` (optional) is added to CARTO requests.

Points of interest, road shields, airports, peaks, ski runs, footpaths and one-way arrows are removed from whichever basemap loads, so nothing competes with the memorial markers.
3. A plain background — the markers, index and details keep working even with no basemap.

## Search engines

- Every memorial has a server-rendered page at `/memorials/:id` with a canonical URL, Open Graph tags and schema.org structured data (`LandmarksOrHistoricalBuildings`, `BreadcrumbList`). `/memorials` lists them all, grouped by institution.
- `/sitemap.xml` (with image entries and each memorial's real edit date as `lastmod`) and `/robots.txt` are generated from live data.
- `/llms.txt` is a markdown guide for AI crawlers and agents (Exa, Firecrawl, ChatGPT, Claude…) that links every memorial page.
- Raw data (`/api/legacies`, `/data/*`) is sent with `X-Robots-Tag: noindex`: crawlers can still fetch it to render the map, but it won't show up as a search result.
- The atlas supports shareable deep links: `/?id=123`, `/?q=chapel`, `/?type=Marker`.
- Set `SITE_URL` if the site moves to a custom domain; static tags in `public/index.html` currently point at `https://llmap-iota.vercel.app`.
- After a deploy, run `bun run indexnow` to notify Bing (which also powers DuckDuckGo) and other IndexNow engines. For Google, submit `/sitemap.xml` once in Google Search Console; Bing Webmaster Tools can import that setup.

## Accessibility

Targets WCAG 2.2 AA: skip links, landmarks and headings, labelled controls, keyboard access to every feature (the memorial index is the keyboard and screen-reader equivalent of the map markers), focus-trapped dialogs that return focus, live-region announcements, AA contrast in both themes, `prefers-reduced-motion` support and 24px+ touch targets (40px+ on phones).

## Deployment

```bash
bun run deploy
bun run deploy:prod
```
