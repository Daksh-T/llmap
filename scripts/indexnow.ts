/**
 * Tell IndexNow search engines (Bing — which also feeds DuckDuckGo — Yandex,
 * Seznam, Naver…) that the site's pages changed, so they recrawl promptly.
 *
 * Usage:  bun run indexnow [https://your-site.example]
 * Defaults to SITE_URL, then the production domain. Run after a deploy.
 *
 * The key below is public by design: IndexNow verifies ownership by fetching
 * /<key>.txt from the same host, which this repo serves from public/.
 */

const KEY = "472c8cdfe4e83c34759fb0b1072b0e99";
const site = (process.argv[2] || process.env.SITE_URL || "https://llmap-iota.vercel.app").replace(/\/+$/, "");
const host = new URL(site).host;

const sitemap = await fetch(`${site}/sitemap.xml`);
if (!sitemap.ok) throw new Error(`Could not read ${site}/sitemap.xml (${sitemap.status})`);
const urls = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)]
  .map((m) => m[1].replaceAll("&amp;", "&"))
  .filter((u) => new URL(u).host === host);

for (let i = 0; i < urls.length; i += 10_000) {
  const res = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host, key: KEY, keyLocation: `${site}/${KEY}.txt`, urlList: urls.slice(i, i + 10_000) }),
  });
  console.log(`IndexNow: submitted ${Math.min(urls.length - i, 10_000)} URLs → ${res.status} ${res.statusText}`);
}
