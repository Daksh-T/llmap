import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const cssPath = new URL("../public/styles.css", import.meta.url);
const css = readFileSync(cssPath, "utf8");

type RGB = [number, number, number];
type RGBA = [number, number, number, number];

const SURFACE_TOKENS = [
  "--bg",
  "--surface",
  "--surface-2",
  "--surface-3",
  "--surface-4",
  "--map-shell",
] as const;

const CONTROL_TOKENS = [
  "--control-border",
  "--control-border-strong",
  "--control-border-accent",
  "--control-indicator",
] as const;

/** Strip CSS comments so regex parsing ignores commented-out blocks. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Extract the balanced `{ ... }` body starting at the opening brace index. */
function readBraceBlock(source: string, openBraceIndex: number): { body: string; endIndex: number } {
  let depth = 0;
  for (let i = openBraceIndex; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}") {
      depth--;
      if (depth === 0) {
        return {
          body: source.slice(openBraceIndex + 1, i),
          endIndex: i,
        };
      }
    }
  }
  throw new Error(`Unclosed brace starting at index ${openBraceIndex}`);
}

/** Extract custom property declarations (`--name: value;`) from a CSS block body. */
function parseCustomProperties(blockBody: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const declRe = /(--[\w-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = declRe.exec(blockBody)) !== null) {
    vars[match[1]] = match[2].trim();
  }
  return vars;
}

/** Find all top-level (non-@media) blocks matching an exact selector. */
function extractTopLevelSelectorVars(source: string, targetSelector: string): Record<string, string> {
  const clean = stripComments(source);
  const vars: Record<string, string> = {};
  let i = 0;
  while (i < clean.length) {
    const braceIdx = clean.indexOf("{", i);
    if (braceIdx === -1) break;
    const header = clean.slice(i, braceIdx).trim();
    const { body, endIndex } = readBraceBlock(clean, braceIdx);
    if (!header.startsWith("@")) {
      const selectors = header.split(",").map((s) => s.trim());
      if (selectors.includes(targetSelector)) {
        Object.assign(vars, parseCustomProperties(body));
      }
    }
    i = endIndex + 1;
  }
  return vars;
}

/** Find all blocks matching an exact selector inside `@media (prefers-contrast: more)`. */
function extractPrefersContrastVars(source: string, targetSelector: string): Record<string, string> {
  const clean = stripComments(source);
  const vars: Record<string, string> = {};
  const mediaRe = /@media\s*\(\s*prefers-contrast\s*:\s*more\s*\)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = mediaRe.exec(clean)) !== null) {
    const openBrace = match.index + match[0].length - 1;
    const { body } = readBraceBlock(clean, openBrace);
    let i = 0;
    while (i < body.length) {
      const braceIdx = body.indexOf("{", i);
      if (braceIdx === -1) break;
      const header = body.slice(i, braceIdx).trim();
      const inner = readBraceBlock(body, braceIdx);
      const selectors = header.split(",").map((s) => s.trim());
      if (selectors.includes(targetSelector)) {
        Object.assign(vars, parseCustomProperties(inner.body));
      }
      i = inner.endIndex + 1;
    }
  }
  return vars;
}

function parseColor(value: string): RGBA {
  const trimmed = value.trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1];
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
        1,
      ];
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
      1,
    ];
  }

  const rgbaMatch =
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
  if (rgbaMatch) {
    return [
      Number(rgbaMatch[1]),
      Number(rgbaMatch[2]),
      Number(rgbaMatch[3]),
      rgbaMatch[4] === undefined ? 1 : Number(rgbaMatch[4]),
    ];
  }

  throw new Error(`Unsupported color format: "${value}"`);
}

function compositeOver(fg: RGBA, bg: RGB): RGB {
  const [fr, fgC, fb, alpha] = fg;
  return [
    fr * alpha + bg[0] * (1 - alpha),
    fgC * alpha + bg[1] * (1 - alpha),
    fb * alpha + bg[2] * (1 - alpha),
  ];
}

function relativeLuminance([r, g, b]: RGB): number {
  const linearize = (channel: number) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(c1: RGB, c2: RGB): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("control boundary contrast tokens", () => {
  const darkBase = extractTopLevelSelectorVars(css, ":root");
  const lightBase = extractTopLevelSelectorVars(css, 'body[data-theme="light"]');
  const darkHighContrast = extractPrefersContrastVars(css, ":root");
  const lightHighContrast = extractPrefersContrastVars(css, 'body[data-theme="light"]');

  it("defines default semantic control tokens matching existing subtle borders", () => {
    expect(darkBase["--control-border"]).toBe(darkBase["--border-mid"]);
    expect(darkBase["--control-border-strong"]).toBe(darkBase["--border-strong"]);
    expect(darkBase["--control-border-accent"]).toBe(darkBase["--border-warm"]);
    expect(darkBase["--control-indicator"]).toBe("rgba(150, 150, 140, 0.9)");

    expect(lightBase["--control-border"]).toBe(lightBase["--border-mid"]);
    expect(lightBase["--control-border-strong"]).toBe(lightBase["--border-strong"]);
    expect(lightBase["--control-border-accent"]).toBe(lightBase["--border-warm"]);
    expect(lightBase["--control-indicator"]).toBe("rgba(150, 150, 140, 0.9)");
  });

  for (const [themeName, surfaces, overrides] of [
    ["dark (:root)", darkBase, darkHighContrast],
    ['light (body[data-theme="light"])', lightBase, lightHighContrast],
  ] as const) {
    it(`meets >= 3.0:1 contrast for all prefers-contrast: more control tokens on every ${themeName} surface`, () => {
      for (const controlToken of CONTROL_TOKENS) {
        const rawControl = overrides[controlToken];
        expect(rawControl, `${themeName} missing ${controlToken} in @media (prefers-contrast: more)`).toBeDefined();
        const fg = parseColor(rawControl);

        for (const surfaceToken of SURFACE_TOKENS) {
          const rawSurface = surfaces[surfaceToken];
          expect(rawSurface, `${themeName} missing surface token ${surfaceToken}`).toBeDefined();
          const [sr, sg, sb] = parseColor(rawSurface);
          const bg: RGB = [sr, sg, sb];
          const composited = compositeOver(fg, bg);
          const ratio = contrastRatio(composited, bg);

          expect(
            ratio,
            `${themeName} ${controlToken} (${rawControl}) vs ${surfaceToken} (${rawSurface}) = ${ratio.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }
    });
  }

  it("keeps decorative elements on --border-mid and uses --control-indicator for select chevron", () => {
    const clean = stripComments(css);
    expect(clean).toMatch(/\.entry-tag\s*\{[^}]*border:\s*1px solid var\(--border-mid\)/);
    expect(clean).toMatch(/\.record-divider\s*\{[^}]*background:\s*var\(--border-mid\)/);
    expect(clean).not.toContain("stroke='rgba(150,150,140,0.9)'");
    expect(clean).toMatch(/\.select-wrap::after\s*\{[^}]*background-color:\s*var\(--control-indicator\)/);
  });
});
