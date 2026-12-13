/* ─────────────────────────────────────────────────────────
   MapLibre GL engine (default)

   Vector basemap rendered on the GPU, so zooming and pinching are
   continuous rather than tile-level steps. Markers are drawn on one 2D
   canvas over it (not DOM elements), redrawn in the map's render frame,
   so hundreds of them stay in step with the camera.
   ───────────────────────────────────────────────────────── */

import { loadScript, loadStyle, withTimeout } from "./load.js";
import { markerScale, stackDisplayPosition } from "./layout.js";

// Basemaps, tried in order. Stadia (Alidade Smooth Dark, Outdoors) is
// authorised by domain, so no key ships to the browser; localhost works too.
// OpenFreeMap Liberty needs no key. CARTO is the last resort for both; its
// light Voyager style is darkened with a CSS filter for the dark theme.
// `filter: false` means the style is shown as designed, with no CSS filter.
const STYLES = {
  dark: [
    { url: "https://tiles.stadiamaps.com/styles/alidade_smooth_dark.json", filter: false },
    { url: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json", filter: true },
    { url: "https://tiles.openfreemap.org/styles/liberty", filter: true },
  ],
  light: [
    { url: "https://tiles.stadiamaps.com/styles/outdoors.json", filter: false },
    { url: "https://tiles.openfreemap.org/styles/liberty", filter: false },
    { url: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json", filter: true },
  ],
};

// Layers that compete with the memorial markers: points of interest, road
// shields, airports, peaks, ski runs, footpaths, one-way arrows. They are
// removed from whichever basemap loads.
const BUSY_SOURCE_LAYERS = new Set(["poi", "aerodrome_label", "mountain_peak", "piste"]);
const BUSY_LAYER_ID = /(^|[-_])(poi|shield|aeroway|airport|cablecar|ski|path|peak|arrow)s?([-_]|$)/;

function quietStyle(style) {
  return {
    ...style,
    layers: style.layers.filter(
      (layer) => !BUSY_SOURCE_LAYERS.has(layer["source-layer"]) && !BUSY_LAYER_ID.test(layer.id),
    ),
  };
}

// Last resort: a plain background so the memorials still show and work.
const FALLBACK_STYLE = (theme) => ({
  version: 8,
  sources: {},
  layers: [
    {
      id: "background",
      type: "background",
      paint: { "background-color": theme === "light" ? "#e9e3d6" : "#2a3128" },
    },
  ],
});

const MARKER_THEME = {
  dark: {
    track: "rgba(251, 247, 232, 0.12)",
    ring: "rgba(251, 247, 232, 0.84)",
    activeRing: "rgba(250, 244, 220, 0.76)",
    activeFill: "rgba(250, 244, 220, 0.14)",
  },
  light: {
    track: "rgba(255, 255, 255, 0.7)",
    ring: "rgba(255, 255, 255, 0.92)",
    activeRing: "rgba(255, 255, 255, 0.9)",
    activeFill: "rgba(255, 255, 255, 0.22)",
  },
};

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

/*
 * A stack of memorials wears a ring split into one segment per memorial, in
 * the order taps cycle through them, starting at twelve o'clock. Bigger
 * stacks get a wider ring with finer segments (log-scaled, so 27 still reads
 * busier than 9). Once a stack is selected, its current segment is lit and
 * the rest dim, so each tap visibly steps the light round.
 */
const MAX_SEGMENTS = 36;

function ringGeometry(count, coreSize) {
  const thickness = count <= 6 ? 3 : count <= 16 ? 2.5 : 2;
  const radius = coreSize / 2 + 2 + 2.5 + thickness / 2 + 1.1 * Math.log2(count);
  return { thickness, radius, outer: radius + thickness / 2 + 2 };
}

function strokeRingSegment(ctx, i, isLit, colors, current, count, segments, step, gap, radius, thickness, lit, opacity) {
  // In a fine ring the lit slot is a sliver, so it is drawn at least 8px long
  const sweep = isLit ? Math.max(step - gap, 8 / radius) : step - gap;
  const start = -Math.PI / 2 + (i + 0.5) * step - sweep / 2;
  ctx.beginPath();
  ctx.arc(0, 0, isLit ? radius + 0.75 : radius, start, start + sweep);
  ctx.strokeStyle = colors[isLit ? current : Math.floor((i * count) / segments)];
  ctx.globalAlpha = opacity * (lit < 0 ? 0.92 : isLit ? 1 : 0.5);
  ctx.lineWidth = isLit ? thickness + 1.5 : thickness;
  ctx.stroke();
}

// Draws a stack's ring centred on the origin of `ctx`
function drawRing(ctx, colors, current, coreSize, trackColor, opacity = 1, geom = ringGeometry(colors.length, coreSize)) {
  const count = colors.length;
  const { thickness, radius } = geom;

  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.strokeStyle = trackColor;
  ctx.globalAlpha = opacity;
  ctx.lineWidth = thickness + 2;
  ctx.stroke();

  const segments = Math.min(count, MAX_SEGMENTS);
  const step = (Math.PI * 2) / segments;
  const gap = Math.min(step * 0.45, (count <= 16 ? 2 : 1.4) / radius);
  const lit = current < 0 ? -1 : Math.floor((current * segments) / count);
  for (let i = 0; i < segments; i++) {
    if (i === lit) continue;
    strokeRingSegment(ctx, i, false, colors, current, count, segments, step, gap, radius, thickness, lit, opacity);
  }
  if (lit >= 0) {
    strokeRingSegment(ctx, lit, true, colors, current, count, segments, step, gap, radius, thickness, lit, opacity);
  }
  ctx.globalAlpha = 1;
}

/**
 * State controller for hoverable, Escape-dismissible marker tooltips
 * (WCAG 2.2 SC 1.4.13 / SCR39).
 */
export function createTooltipController({
  delayMs = 200,
  scheduleTimer = (fn, ms) => setTimeout(fn, ms),
  cancelTimer = (id) => clearTimeout(id),
  onShow = () => {},
  onHide = () => {},
  isOpen,
} = {}) {
  let hoveredGi = null;
  let popupHovered = false;
  let dismissedGi = null;
  let closeTimer = null;

  const isCurrentlyOpen = () => (isOpen ? Boolean(isOpen()) : hoveredGi != null);

  const clearCloseTimer = () => {
    if (closeTimer == null) return;
    cancelTimer(closeTimer);
    closeTimer = null;
  };

  const hideNow = () => {
    clearCloseTimer();
    const wasOpen = hoveredGi != null || isCurrentlyOpen();
    hoveredGi = null;
    popupHovered = false;
    if (wasOpen) onHide();
  };

  const scheduleClose = () => {
    if (popupHovered || closeTimer != null || hoveredGi == null) return;
    closeTimer = scheduleTimer(() => {
      closeTimer = null;
      if (!popupHovered) hideNow();
    }, delayMs);
  };

  return {
    onMarkerMove(feature) {
      if (!feature) {
        dismissedGi = null;
        scheduleClose();
        return;
      }
      const { gi } = feature;
      if (dismissedGi != null && gi !== dismissedGi) dismissedGi = null;
      if (gi === dismissedGi) return;
      clearCloseTimer();
      const changed = gi !== hoveredGi;
      hoveredGi = gi;
      onShow(feature, { changed });
    },

    onCanvasLeave() {
      dismissedGi = null;
      scheduleClose();
    },

    onPopupEnter() {
      popupHovered = true;
      clearCloseTimer();
    },

    onPopupLeave() {
      popupHovered = false;
      scheduleClose();
    },

    onEscape({ modalOpen = false } = {}) {
      if (modalOpen || !isCurrentlyOpen()) return false;
      const gi = hoveredGi;
      clearCloseTimer();
      dismissedGi = gi;
      hoveredGi = null;
      popupHovered = false;
      onHide();
      return true;
    },

    onMoveStart() {
      dismissedGi = null;
      hideNow();
    },
  };
}

export async function createMapLibreEngine(container, options) {
  const {
    theme: initialTheme,
    cartoApiKey: initialCartoApiKey = "",
    getCartoApiKey,
    onMarkerClick,
    onMoveStart,
    onMoveEnd,
    hoverTooltips,
  } = options;

  let theme = initialTheme;
  let cartoApiKey = initialCartoApiKey || "";
  let cartoApiKeyPromise = null;
  const styleCache = new Map();
  // Set when a basemap host refuses requests mid-session (quota, auth); its
  // styles are skipped from then on.
  const refusedHosts = new Set();

  async function ensureCartoApiKey() {
    if (cartoApiKey) return cartoApiKey;
    if (typeof getCartoApiKey !== "function") return "";
    if (!cartoApiKeyPromise) {
      cartoApiKeyPromise = Promise.resolve()
        .then(() => getCartoApiKey())
        .then((key) => {
          cartoApiKey = typeof key === "string" ? key : "";
          return cartoApiKey;
        })
        .catch(() => "");
    }
    return cartoApiKeyPromise;
  }

  async function resolveStyle(t) {
    if (styleCache.has(t)) return styleCache.get(t);
    for (const { url, filter } of STYLES[t] || STYLES.dark) {
      if (refusedHosts.has(new URL(url).hostname)) continue;
      try {
        const u = new URL(url);
        if (u.hostname.endsWith("cartocdn.com")) {
          const key = await ensureCartoApiKey();
          if (key) u.searchParams.set("key", key);
        }
        const res = await withTimeout(fetch(u), 5000, "timed out");
        if (!res.ok) throw new Error(String(res.status));
        const style = await res.json();
        if (!Array.isArray(style?.layers)) throw new Error("not a style");
        const entry = { style: quietStyle(style), filter };
        styleCache.set(t, entry);
        return entry;
      } catch (err) {
        console.warn(`[map] basemap ${url} unavailable (${err.message}); trying the next one`);
      }
    }
    const fallback = { style: FALLBACK_STYLE(t), filter: false };
    styleCache.set(t, fallback);
    return fallback;
  }

  const [, , initial] = await Promise.all([
    window.maplibregl ? Promise.resolve() : loadScript("/vendor/maplibre-gl.js"),
    loadStyle("/vendor/maplibre-gl.css"),
    resolveStyle(theme),
  ]);
  const maplibregl = window.maplibregl;
  if (!maplibregl) throw new Error("MapLibre failed to initialise");

  // Styles that are already themed render unfiltered; see .map-canvas in styles.css
  const applyBasemap = ({ filter }) => {
    container.dataset.basemapFilter = filter ? "on" : "off";
  };
  applyBasemap(initial);

  const map = new maplibregl.Map({
    container,
    style: initial.style,
    center: [-88, 35.5],
    zoom: 3.4,
    minZoom: 2,
    maxZoom: 19,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    renderWorldCopies: false,
    fadeDuration: 120,
    maxTileCacheZoomLevels: 6,
    transformRequest: (url) => {
      if (!cartoApiKey) return undefined;
      try {
        const u = new URL(url);
        if (!u.hostname.endsWith("cartocdn.com")) return undefined;
        u.searchParams.set("key", cartoApiKey);
        return { url: u.toString() };
      } catch {
        return undefined;
      }
    },
  });

  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.scrollZoom.setWheelZoomRate(1 / 300);
  map.scrollZoom.setZoomRate(1 / 90);

  map.addControl(
    new maplibregl.NavigationControl({ showCompass: false, visualizePitch: false }),
    "top-right",
  );
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

  const canvas = map.getCanvas();
  canvas.setAttribute("aria-label", "Map of memorial locations");
  canvas.setAttribute("aria-describedby", "map-help");
  canvas.setAttribute("role", "region");

  map.on("movestart", () => onMoveStart?.());
  map.on("moveend", () => onMoveEnd?.());
  map.on("error", (event) => {
    const error = event?.error;
    console.warn("[map]", error?.message || event);
    // A tile host that starts refusing requests (e.g. its free quota ran out)
    // is dropped for the rest of the visit, and the next basemap is loaded.
    if (![401, 402, 403, 429].includes(error?.status) || !error?.url) return;
    let host;
    try { host = new URL(error.url).hostname; } catch { return; }
    if (refusedHosts.has(host) || !Object.values(STYLES).flat().some((s) => new URL(s.url).hostname === host)) return;
    refusedHosts.add(host);
    styleCache.clear();
    const current = theme;
    resolveStyle(current).then((entry) => {
      if (theme !== current) return;
      applyBasemap(entry);
      map.setStyle(entry.style);
    });
  });

  /* ── Markers ───────────────────────────────────────── */

  // Drawn on a 2D canvas over the map and redrawn in the map's own render
  // frame, so every marker moves and grows in step with the camera. Their
  // positions and sizes are continuous in zoom (see layout.js).

  const HIT_PAD_MAX = 12;
  const paintFor = (t) => MARKER_THEME[t] || MARKER_THEME.dark;
  const overlay = document.createElement("canvas");
  overlay.className = "atlas-markers";
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;";
  map.getCanvasContainer().appendChild(overlay);
  const octx = overlay.getContext("2d");
  // Pre-allocated marker slots and reused per-frame buffers
  let placed = [];
  const visible = [];
  const projectCoord = [0, 0];
  let lastZoom = NaN;
  let hoverGi = null;
  let viewportW = 0;
  let viewportH = 0;
  let viewportDpr = 0;

  function invalidateRingSprites() {
    for (let i = 0; i < placed.length; i++) {
      placed[i].ringSprite = null;
    }
  }

  function syncOverlaySize() {
    const dpr = window.devicePixelRatio || 1;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (dpr !== viewportDpr) invalidateRingSprites();
    viewportW = w;
    viewportH = h;
    viewportDpr = dpr;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (overlay.width !== targetW || overlay.height !== targetH) {
      overlay.width = targetW;
      overlay.height = targetH;
    }
    overlay.style.width = `${w}px`;
    overlay.style.height = `${h}px`;
  }

  syncOverlaySize();
  map.on("resize", syncOverlaySize);

  function getRingSprite(slot, trackColor) {
    if (slot.ringSprite) return slot.ringSprite;
    const { m, ringGeom } = slot;
    const dpr = viewportDpr || 1;
    const half = Math.ceil(ringGeom.outer) + 1;
    const pxSize = Math.ceil(half * 2 * dpr);
    const spriteCanvas = document.createElement("canvas");
    spriteCanvas.width = pxSize;
    spriteCanvas.height = pxSize;
    const sctx = spriteCanvas.getContext("2d");
    if (!sctx) return null;
    sctx.setTransform(dpr, 0, 0, dpr, pxSize / 2, pxSize / 2);
    drawRing(sctx, m.ring, m.current, m.size, trackColor, 1, ringGeom);
    const sprite = { canvas: spriteCanvas, half: pxSize / (2 * dpr) };
    slot.ringSprite = sprite;
    return sprite;
  }

  function placeMarkers() {
    const zoom = map.getZoom();
    const zoomChanged = zoom !== lastZoom;
    const k = zoomChanged ? markerScale(zoom) : 0;
    for (let i = 0; i < placed.length; i++) {
      const slot = placed[i];
      if (zoomChanged) {
        const { m } = slot;
        stackDisplayPosition(m.stack, zoom, slot.pos);
        slot.k = k;
        const core = (m.size / 2) * k;
        slot.core = core;
        slot.reach = slot.ringGeom ? slot.ringGeom.outer * k : core + 2;
      }
      projectCoord[0] = slot.pos.lng;
      projectCoord[1] = slot.pos.lat;
      const pt = map.project(projectCoord);
      slot.x = pt.x;
      slot.y = pt.y;
    }
    lastZoom = zoom;
  }

  function drawMarker(slot, c) {
    const { m, x, y, k, core } = slot;
    octx.save();
    octx.translate(x, y);
    if (m.count > 1) {
      const sprite = getRingSprite(slot, c.track);
      if (sprite) {
        const drawHalf = sprite.half * k;
        octx.globalAlpha = m.gi === hoverGi ? 1 : 0.88;
        octx.drawImage(sprite.canvas, -drawHalf, -drawHalf, drawHalf * 2, drawHalf * 2);
        octx.globalAlpha = 1;
      } else {
        octx.save();
        octx.scale(k, k);
        drawRing(octx, m.ring, m.current, m.size, c.track, m.gi === hoverGi ? 1 : 0.88, slot.ringGeom);
        octx.restore();
      }
    } else if (m.active) {
      octx.beginPath();
      octx.arc(0, 0, core + 7 * k, 0, Math.PI * 2);
      octx.globalAlpha = 1;
      octx.fillStyle = c.activeFill;
      octx.fill();
      octx.lineWidth = 1;
      octx.strokeStyle = c.activeRing;
      octx.stroke();
    }
    octx.beginPath();
    octx.arc(0, 0, core, 0, Math.PI * 2);
    octx.globalAlpha = 0.96;
    octx.fillStyle = m.color;
    octx.fill();
    octx.globalAlpha = 1;
    octx.lineWidth = (m.active ? 2.5 : 2) * Math.max(0.6, k);
    octx.strokeStyle = c.ring;
    octx.stroke();
    octx.restore();
  }

  function drawMarkers() {
    const dpr = window.devicePixelRatio || 1;
    if (viewportW === 0 || dpr !== viewportDpr) syncOverlaySize();
    const w = viewportW;
    const h = viewportH;
    octx.setTransform(viewportDpr, 0, 0, viewportDpr, 0, 0);
    octx.clearRect(0, 0, w, h);
    placeMarkers();
    const c = paintFor(theme);
    visible.length = 0;
    let activeSlot = null;
    let activeCount = 0;
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      const hitMargin = (p.core > p.reach ? p.core : p.reach) + HIT_PAD_MAX;
      if (p.x > -hitMargin && p.y > -hitMargin && p.x < w + hitMargin && p.y < h + hitMargin) {
        visible.push(p);
        if (p.x > -p.reach && p.y > -p.reach && p.x < w + p.reach && p.y < h + p.reach) {
          if (p.m.active) {
            activeSlot = p;
            activeCount++;
          } else {
            drawMarker(p, c);
          }
        }
      }
    }
    // Selected last, so it sits on top
    if (activeCount === 1) {
      drawMarker(activeSlot, c);
    } else if (activeCount > 1) {
      for (let i = 0; i < visible.length; i++) {
        const p = visible[i];
        if (p.m.active && p.x > -p.reach && p.y > -p.reach && p.x < w + p.reach && p.y < h + p.reach) {
          drawMarker(p, c);
        }
      }
    }
  }

  map.on("render", drawMarkers);

  /* ── Interaction ───────────────────────────────────── */

  // The marker under a point, as drawn in the last frame
  function featureAt(point) {
    const pad = hoverTooltips ? 4 : 12;
    // Lean a few pixels toward the active marker (not more: zoomed in, its
    // neighbours sit close by), then the nearest one. Markers within a pixel
    // or two of each other go to the bigger stack, so repeated taps land on
    // the same one.
    let best = null;
    let bestDist = Infinity;
    const px = point.x;
    const py = point.y;
    for (let i = 0; i < visible.length; i++) {
      const p = visible[i];
      const limit = (p.core > p.reach ? p.core : p.reach) + pad;
      const dx = p.x - px;
      if (dx > limit || dx < -limit) continue;
      const dy = p.y - py;
      if (dy > limit || dy < -limit) continue;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > limit) continue;
      const d = dist - (p.m.active ? 6 : 0);
      const tie = best && Math.abs(d - bestDist) < 2;
      if (tie ? p.m.count > best.m.count : d < bestDist) {
        best = p;
        bestDist = Math.min(d, bestDist);
      }
    }
    return best;
  }

  map.on("click", (event) => {
    const feature = featureAt(event.point);
    if (feature) onMarkerClick?.(feature.m.gi);
  });

  // Repeated taps or clicks on a marker cycle through its stack; they must
  // not also zoom the map (double-click / double-tap zoom). Turn that
  // gesture off while the pointer is on a marker, and back on shortly after.
  let dblZoomTimer = 0;
  const suppressDoubleZoom = () => {
    map.doubleClickZoom.disable();
    clearTimeout(dblZoomTimer);
    dblZoomTimer = setTimeout(() => map.doubleClickZoom.enable(), 500);
  };
  map.on("mousedown", (event) => {
    if (featureAt(event.point)) suppressDoubleZoom();
  });
  map.on("touchstart", (event) => {
    if (event.points?.length === 1 && featureAt(event.point)) suppressDoubleZoom();
  });
  map.on("dblclick", (event) => {
    if (featureAt(event.point)) event.preventDefault();
  });

  const popup = hoverTooltips
    ? new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        className: "atlas-tooltip",
        offset: 14,
        maxWidth: "300px",
        anchor: "bottom",
      })
    : null;

  const setHover = (gi) => {
    if (gi === hoverGi) return;
    hoverGi = gi;
    map.triggerRepaint();
  };

  let boundPopupEl = null;
  const bindPopupElement = (controller) => {
    const popupEl = popup?.getElement();
    if (!popupEl || popupEl === boundPopupEl) return;
    boundPopupEl = popupEl;
    popupEl.setAttribute("role", "tooltip");
    popupEl.addEventListener("mouseenter", () => controller.onPopupEnter());
    popupEl.addEventListener("mouseleave", () => controller.onPopupLeave());
  };

  const tooltipController = popup
    ? createTooltipController({
        delayMs: 200,
        isOpen: () => popup.isOpen(),
        onShow(feature, { changed }) {
          if (changed || !popup.isOpen()) {
            popup.setHTML(feature.m.tooltip);
            popup.setLngLat([feature.pos.lng, feature.pos.lat]).addTo(map);
            bindPopupElement(tooltipController);
          }
        },
        onHide() {
          popup.remove();
        },
      })
    : null;

  map.on("mousemove", (event) => {
    const feature = featureAt(event.point);
    canvas.style.cursor = feature ? "pointer" : "";
    setHover(feature ? feature.m.gi : null);
    tooltipController?.onMarkerMove(feature ? { gi: feature.m.gi, m: feature.m, pos: feature.pos } : null);
  });
  canvas.addEventListener("mouseleave", () => {
    setHover(null);
    tooltipController?.onCanvasLeave();
  });
  map.on("movestart", () => {
    tooltipController?.onMoveStart();
  });
  if (tooltipController) {
    const isModalOpen = () =>
      Boolean(
        container.closest?.("[inert]") ||
          document.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])'),
      );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Escape") return;
        if (!tooltipController.onEscape({ modalOpen: isModalOpen() })) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      true,
    );
  }

  /* ── Wait for the basemap ───────────────────────────── */

  await new Promise((resolve) => (map.isStyleLoaded() ? resolve() : map.once("style.load", resolve)));

  // Side panels slide over the map rather than resizing it (resizing a WebGL
  // canvas every frame stutters). `insets` is how much of each side they cover;
  // every camera move frames its target inside the uncovered area.
  let insets = { left: 0, right: 0 };
  let lastBottomInset = 0;
  let insetFrame = 0;
  const padding = (bottomInset = 0, base = 0) => {
    lastBottomInset = bottomInset;
    return { top: base, right: base + insets.right, left: base + insets.left, bottom: base + bottomInset };
  };

  /* ── Engine interface ──────────────────────────────── */

  return {
    kind: "maplibre",

    setTheme(next) {
      if (next === theme) return;
      theme = next;
      invalidateRingSprites();
      resolveStyle(next).then((entry) => {
        if (theme !== next) return;
        applyBasemap(entry);
        map.setStyle(entry.style);
      });
    },

    setMarkers(descriptors) {
      placed = descriptors.map((m) => ({
        m,
        x: 0,
        y: 0,
        k: 1,
        core: 0,
        reach: 0,
        pos: { lat: 0, lng: 0 },
        ringGeom: m.count > 1 ? ringGeometry(m.count, m.size) : null,
        ringSprite: null,
      }));
      if (descriptors.length === 0) visible.length = 0;
      lastZoom = NaN;
      map.triggerRepaint();
    },

    flyTo({ lat, lng, zoom, bottomInset = 0, mode = "fly", animate = true }) {
      const camera = { center: [lng, lat], zoom, padding: padding(bottomInset) };
      if (!animate) map.jumpTo(camera);
      else if (mode === "pan") map.easeTo({ ...camera, duration: 380 });
      else map.flyTo({ ...camera, duration: mode === "near" ? 650 : 1100, curve: 1.3 });
    },

    fitBounds({ south, west, north, east }, { maxZoom, pad = 40, bottomInset = 0, animate = true }) {
      map.fitBounds([[west, south], [east, north]], {
        padding: padding(bottomInset, pad),
        maxZoom,
        animate,
        duration: 700,
      });
    },

    /**
     * Panels covering the map's sides changed. Glides the view so what was in
     * the visible middle stays there, in step with the panel's CSS slide. If a
     * camera move starts in the same tick (selecting a memorial), that move
     * already frames with the new insets, so it is left alone.
     */
    setInsets({ left = 0, right = 0 } = {}, { duration = 240 } = {}) {
      if (left === insets.left && right === insets.right) return;
      insets = { left, right };
      cancelAnimationFrame(insetFrame);
      insetFrame = requestAnimationFrame(() => {
        if (map.isMoving()) return;
        map.easeTo({ padding: padding(lastBottomInset), duration, easing: easeOutCubic });
      });
    },

    /** Screen position (CSS px, relative to the map) of a coordinate. */
    project(lat, lng) {
      const p = map.project([lng, lat]);
      return { x: p.x, y: p.y };
    },

    isMoving: () => map.isMoving(),

    getZoom: () => map.getZoom(),
    getCenter() {
      const c = map.getCenter();
      return { lat: c.lat, lng: c.lng };
    },

    isVisible(lat, lng, { bottomInset = 0, margin = 0.12 } = {}) {
      const p = map.project([lng, lat]);
      const w = container.clientWidth - insets.left - insets.right;
      const h = container.clientHeight - bottomInset;
      const x = p.x - insets.left;
      return x > w * margin && x < w * (1 - margin) && p.y > h * margin && p.y < h * (1 - margin);
    },

    resize: () => map.resize(),
    focus: () => canvas.focus({ preventScroll: true }),
    keyboardTarget: canvas,
  };
}
