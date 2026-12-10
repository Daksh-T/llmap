/**
 * Local dev server — mimics Vercel routing
 * Run: bun dev.ts [port]
 *
 * Routes:
 *   /api/config                → api/config.ts handler
 *   /api/legacies              → api/legacies.ts handler
 *   /api/legacies-map          → api/legacies-map.ts handler
 *   /api/legacies-descriptions → api/legacies-descriptions.ts handler
 *   /robots.txt, /sitemap.xml, /llms.txt, /memorials, /memorials/:id → api/seo.ts
 *   /*                         → public/ static files
 */

import { readFile, stat } from "node:fs/promises";
import { join, extname } from "node:path";
import configHandler from "./api/config.ts";
import handler from "./api/legacies.ts";
import mapHandler from "./api/legacies-map.ts";
import descriptionsHandler from "./api/legacies-descriptions.ts";
import seoHandler from "./api/seo.ts";

const PORT = Number(process.argv[2]) || 3001;
const PUBLIC = join(import.meta.dir, "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".json": "application/json",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
  ".woff2":"font/woff2",
  ".webmanifest": "application/manifest+json",
  ".txt":  "text/plain; charset=utf-8",
};

Bun.serve({
  port: PORT,
  idleTimeout: 255, // seconds (Bun's maximum); a crawl of the upstream API can take a while

  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname;

    // ── API routes ─────────────────────────────────────────
    if (path === "/api/config") {
      return await configHandler.fetch();
    }

    if (path === "/api/legacies" || path === "/api/legacies-map" || path === "/api/legacies-descriptions") {
      try {
        if (path === "/api/legacies-map") return await mapHandler.fetch(req);
        if (path === "/api/legacies-descriptions") return await descriptionsHandler.fetch(req);
        return await handler.fetch(req);
      } catch (err) {
        console.error("[api] error:", err);
        return new Response(JSON.stringify({ error: "API error" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
    }

    // ── SEO pages (mirrors the rewrites in vercel.json) ─────
    const seoRoute =
      path === "/robots.txt" ? "r=robots"
      : path === "/sitemap.xml" ? "r=sitemap"
      : path === "/llms.txt" ? "r=llms"
      : path === "/memorials" ? "r=index"
      : /^\/memorials\/\d+$/.test(path) ? `r=item&id=${path.split("/").pop()}`
      : null;
    if (seoRoute) {
      return seoHandler.fetch(new Request(`${url.origin}/api/seo?${seoRoute}`, { headers: req.headers }));
    }

    // ── Static files ───────────────────────────────────────
    // Clean URLs: strip trailing slash, try .html fallback
    let filePath = join(PUBLIC, path);

    // Resolve index.html for directory-like paths
    if (path === "/" || path === "") {
      filePath = join(PUBLIC, "index.html");
    }

    try {
      const info = await stat(filePath);
      if (info.isDirectory()) {
        filePath = join(filePath, "index.html");
      }
    } catch {
      // Try appending .html (clean URLs)
      try {
        await stat(filePath + ".html");
        filePath = filePath + ".html";
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }

    try {
      const body = await readFile(filePath);
      const ext  = extname(filePath);
      const mime = MIME[ext] ?? "application/octet-stream";
      return new Response(body, { headers: { "content-type": mime } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },
});

console.log(`\n  ◆ Locating Legacies Atlas — dev server`);
console.log(`  ◆ http://localhost:${PORT}\n`);
