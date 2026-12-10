/**
 * Build step (runs on Vercel before deploy, and before `bun run dev`).
 *
 *  1. Copies the map engine and web fonts into public/ so the page loads
 *     them from its own origin (no extra DNS/TLS round trips to CDNs).
 *  2. Writes a static data snapshot to public/data/legacies.json so first
 *     paint never waits on the upstream Omeka API. It is a full live crawl;
 *     if the upstream can't be read, the snapshot currently deployed at
 *     SITE_URL is carried forward. The client refreshes stale snapshots in
 *     the background, and the API functions use the snapshot as their
 *     last-known-good copy.
 *
 * Usage: bun scripts/build.ts [--skip-data]
 */

import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  fetchLiveLegaciesData,
  isValidPayload,
  toDescriptionsPayload,
  toMapPayload,
  type LegaciesPayload,
} from "../api/legacies.ts";

const ROOT = join(import.meta.dir, "..");
const PUBLIC = join(ROOT, "public");
const NM = join(ROOT, "node_modules");

const FONTS: Array<{ family: string; pkg: string; slug: string; weight: number; style: "normal" | "italic" }> = [
  { family: "Playfair Display", pkg: "playfair-display", slug: "playfair-display", weight: 400, style: "italic" },
  { family: "Playfair Display", pkg: "playfair-display", slug: "playfair-display", weight: 600, style: "normal" },
  { family: "Playfair Display", pkg: "playfair-display", slug: "playfair-display", weight: 700, style: "normal" },
];

// Variable fonts: one file covers the whole weight range.
const VARIABLE_FONTS: Array<{ family: string; pkg: string; slug: string; weights: string }> = [
  { family: "Funnel Sans", pkg: "funnel-sans", slug: "funnel-sans", weights: "300 800" },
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
  for (const f of VARIABLE_FONTS) {
    const name = `${f.slug}-latin-wght-normal.woff2`;
    await copyFile(join(NM, "@fontsource-variable", f.pkg, "files", name), join(fonts, name));
    faces.push(
      `@font-face{font-family:"${f.family}";font-style:normal;font-weight:${f.weights};` +
        `font-display:swap;src:url(/fonts/${name}) format("woff2-variations");unicode-range:${LATIN_RANGE};}`,
    );
  }
  await writeFile(join(fonts, "fonts.css"), faces.join("\n") + "\n");
  console.log(`  ✓ vendor + ${FONTS.length + VARIABLE_FONTS.length} fonts copied`);
}

const SITE_URL = process.env.SITE_URL?.trim() || "https://llmap-iota.vercel.app";

// The build has no function time limit, so the crawl is given plenty of room.
const BUILD_FETCH = { requestTimeoutMs: 120_000, deadlineMs: 8 * 60_000, attempts: 4, retryDelayMs: 5_000 };

async function deployedSnapshot() {
  const response = await fetch(new URL("/data/legacies.json", SITE_URL), { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const payload = await response.json();
  if (!isValidPayload(payload)) throw new Error("invalid payload");
  return payload;
}

async function writeSnapshots(dataDir: string, payload: LegaciesPayload) {
  await Promise.all([
    writeFile(join(dataDir, "legacies.json"), JSON.stringify(payload)),
    writeFile(join(dataDir, "legacies-map.json"), JSON.stringify(toMapPayload(payload))),
    writeFile(join(dataDir, "legacies-descriptions.json"), JSON.stringify(toDescriptionsPayload(payload))),
  ]);
}

async function snapshotData() {
  const started = Date.now();
  const dataDir = join(PUBLIC, "data");
  await mkdir(dataDir, { recursive: true });

  try {
    const payload = await fetchLiveLegaciesData(BUILD_FETCH);
    await writeSnapshots(dataDir, payload);
    console.log(`  ✓ data snapshot: ${payload.records.length} live records in ${Date.now() - started}ms`);
    return;
  } catch (error) {
    console.warn(`  ! live crawl failed: ${error instanceof Error ? error.message : error}`);
  }

  try {
    const payload = await deployedSnapshot();
    await writeSnapshots(dataDir, payload);
    console.log(`  ✓ data snapshot: carried forward ${payload.records.length} records from ${payload.meta.fetchedAt}`);
  } catch (error) {
    // Never fail the deploy over this; the page then loads from /api/legacies-map or /api/legacies.
    await Promise.all([
      rm(join(dataDir, "legacies.json"), { force: true }),
      rm(join(dataDir, "legacies-map.json"), { force: true }),
      rm(join(dataDir, "legacies-descriptions.json"), { force: true }),
    ]);
    console.warn(`  ! data snapshot skipped (${error instanceof Error ? error.message : error})`);
  }
}

await copyAssets();
if (!process.argv.includes("--skip-data")) await snapshotData();
