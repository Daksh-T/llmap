/**
 * Build step (runs on Vercel before deploy, and before `bun run dev`).
 *
 *  1. Copies the map engine and web fonts into public/ so the page loads
 *     them from its own origin (no extra DNS/TLS round trips to CDNs).
 *  2. Writes a static data snapshot to public/data/legacies.json so first
 *     paint never waits on the upstream Omeka API. The client falls back to
 *     /api/legacies if the snapshot is missing and refreshes stale snapshots
 *     in the background.
 *
 * Usage: bun scripts/build.ts [--skip-data]
 */

import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fetchLiveLegaciesData } from "../api/legacies.ts";

const ROOT = join(import.meta.dir, "..");
const PUBLIC = join(ROOT, "public");
const NM = join(ROOT, "node_modules");

const FONTS: Array<{ family: string; pkg: string; slug: string; weight: number; style: "normal" | "italic" }> = [
  { family: "Playfair Display", pkg: "playfair-display", slug: "playfair-display", weight: 400, style: "italic" },
  { family: "Playfair Display", pkg: "playfair-display", slug: "playfair-display", weight: 600, style: "normal" },
  { family: "Playfair Display", pkg: "playfair-display", slug: "playfair-display", weight: 700, style: "normal" },
  { family: "IBM Plex Sans", pkg: "ibm-plex-sans", slug: "ibm-plex-sans", weight: 400, style: "normal" },
  { family: "IBM Plex Sans", pkg: "ibm-plex-sans", slug: "ibm-plex-sans", weight: 500, style: "normal" },
  { family: "IBM Plex Sans", pkg: "ibm-plex-sans", slug: "ibm-plex-sans", weight: 600, style: "normal" },
  { family: "IBM Plex Mono", pkg: "ibm-plex-mono", slug: "ibm-plex-mono", weight: 400, style: "normal" },
  { family: "IBM Plex Mono", pkg: "ibm-plex-mono", slug: "ibm-plex-mono", weight: 500, style: "normal" },
];

// Latin + common punctuation; matches Fontsource's "latin" subset
const LATIN_RANGE =
  "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";

async function copyAssets() {
  const vendor = join(PUBLIC, "vendor");
  const fonts = join(PUBLIC, "fonts");
  await mkdir(vendor, { recursive: true });
  await mkdir(fonts, { recursive: true });

  for (const file of ["maplibre-gl.js", "maplibre-gl.css"]) {
    await copyFile(join(NM, "maplibre-gl", "dist", file), join(vendor, file));
  }

  const faces: string[] = [];
  for (const f of FONTS) {
    const name = `${f.slug}-latin-${f.weight}-${f.style}.woff2`;
    await copyFile(join(NM, "@fontsource", f.pkg, "files", name), join(fonts, name));
    faces.push(
      `@font-face{font-family:"${f.family}";font-style:${f.style};font-weight:${f.weight};` +
        `font-display:swap;src:url(/fonts/${name}) format("woff2");unicode-range:${LATIN_RANGE};}`,
    );
  }
  await writeFile(join(fonts, "fonts.css"), faces.join("\n") + "\n");
  console.log(`  ✓ vendor + ${FONTS.length} fonts copied`);
}

// Only live data is snapshotted. The archive fallback has no descriptions or
// types, so if the live API is down at build time we ship no snapshot and the
// page loads from /api/legacies instead (which retries live on every request).
async function snapshotData() {
  const started = Date.now();
  const target = join(PUBLIC, "data", "legacies.json");
  let lastError: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const payload = await fetchLiveLegaciesData();
      await mkdir(join(PUBLIC, "data"), { recursive: true });
      await writeFile(target, JSON.stringify(payload));
      console.log(
        `  ✓ data snapshot: ${payload.records.length} live records in ${Date.now() - started}ms (attempt ${attempt})`,
      );
      return;
    } catch (error) {
      lastError = error;
      console.warn(`  ! live data attempt ${attempt} failed: ${error instanceof Error ? error.message : error}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  // Never fail the deploy over this, and never ship a stale or archive snapshot.
  await rm(target, { force: true });
  console.warn(`  ! data snapshot skipped; the page will load from /api/legacies (${lastError instanceof Error ? lastError.message : lastError})`);
}

await copyAssets();
if (!process.argv.includes("--skip-data")) await snapshotData();
