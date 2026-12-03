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
- `/robots.txt`, `/sitemap.xml`, `/memorials`, `/memorials/:id` → `api/seo.ts`

Run the tests with `bun test`.

## How it loads fast

- **Data snapshot.** `bun run build` (Vercel's build command) fetches every memorial once and writes `public/data/legacies.json`. The page preloads it from the CDN, so first paint never waits on the upstream Omeka API. If the snapshot is missing the client falls back to `/api/legacies`, and a snapshot older than 6 hours is refreshed quietly in the background.
- **`/api/legacies`** is CDN-cached for 15 minutes and then served stale for up to a week while it refreshes in the background, so visitors never trigger a cold upstream crawl.
- **Same-origin assets.** MapLibre and the fonts are served from this site (no unpkg / Google Fonts round trips) and preloaded in parallel with the data.

Redeploy (or add a Vercel deploy hook on a schedule) to refresh the snapshot.

## Maps

- **Default:** MapLibre GL with CARTO vector basemaps. Rendering is GPU-based and markers are GPU circle layers, so zooming and pinching are continuous. If the basemap can't load, a plain background is used and the markers keep working.
- **Apple Maps:** on Apple devices (iPhone, iPad, Mac) the map is drawn with Apple's MapKit JS when a MapKit token is configured. Any MapKit failure falls back to the default map. Force either engine with `?map=apple` or `?map=standard`.

To enable Apple Maps, set one of these in the Vercel project's environment variables:

| Variable | Notes |
| --- | --- |
| `MAPKIT_TOKEN` | A domain-restricted MapKit JS token from the Apple Developer portal (Certificates, IDs & Profiles → Keys / Maps IDs). |
| `MAPKIT_TEAM_ID`, `MAPKIT_KEY_ID`, `MAPKIT_PRIVATE_KEY` | Alternatively, a MapKit key (`.p8` contents); `/api/config` then signs short-lived tokens itself. |

`CARTO_API_KEY` (optional) is appended to CARTO basemap requests.

## Search engines

- Every memorial has a server-rendered page at `/memorials/:id` with a canonical URL, Open Graph tags and schema.org structured data (`LandmarksOrHistoricalBuildings`, `BreadcrumbList`). `/memorials` lists them all, grouped by institution.
- `/sitemap.xml` (with image entries) and `/robots.txt` are generated from live data.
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
