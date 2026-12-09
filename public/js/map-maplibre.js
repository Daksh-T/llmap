/* ─────────────────────────────────────────────────────────
   MapLibre GL engine (default)

   Vector basemap rendered on the GPU, so zooming and pinching are
   continuous rather than tile-level steps. Markers are drawn as GPU
   circle layers (not DOM elements), so hundreds of them cost nothing
   per frame while the camera moves.
   ───────────────────────────────────────────────────────── */

import { loadScript, loadStyle, withTimeout } from "./load.js";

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

const SOURCE = "atlas-markers";
const RING_LAYER = "atlas-ring";
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const HIT_LAYER = "atlas-hit";

/*
 * A stack of memorials wears a ring split into one segment per memorial, in
 * the order taps cycle through them, starting at twelve o'clock. Bigger
 * stacks get a wider, thicker ring with finer segments (log-scaled, so 80
 * still reads busier than 9). Once a stack is selected, its current segment is lit and
 * the rest dim, so each tap visibly steps the light round.
 */
const MAX_SEGMENTS = 36;

function ringGeometry(count, coreSize) {
  const thickness = 2.5 + Math.min(2.5, Math.log2(count) / 2.5);
  const radius = coreSize / 2 + 2 + 2.5 + thickness / 2 + 1.4 * Math.log2(count);
  return { thickness, radius, outer: radius + thickness / 2 + 2 };
}

function drawRing({ colors, current, coreSize }, trackColor) {
  const count = colors.length;
  const { thickness, radius, outer } = ringGeometry(count, coreSize);
  const dpr = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
  const half = Math.ceil(outer + 1);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = half * 2 * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  ctx.translate(half, half);

  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.strokeStyle = trackColor;
  ctx.lineWidth = thickness + 2;
  ctx.stroke();

  const segments = Math.min(count, MAX_SEGMENTS);
  const step = (Math.PI * 2) / segments;
  const gap = Math.min(step * 0.45, (count <= 16 ? 2 : 1.4) / radius);
  const lit = current < 0 ? -1 : Math.floor((current * segments) / count);
  const order = [...Array(segments).keys()].filter((i) => i !== lit);
  if (lit >= 0) order.push(lit);
  for (const i of order) {
    const isLit = i === lit;
    // In a fine ring the lit slot is a sliver, so it is drawn at least 8px long
    const sweep = isLit ? Math.max(step - gap, 8 / radius) : step - gap;
    const start = -Math.PI / 2 + (i + 0.5) * step - sweep / 2;
    ctx.beginPath();
    ctx.arc(0, 0, isLit ? radius + 0.75 : radius, start, start + sweep);
    ctx.strokeStyle = colors[isLit ? current : Math.floor((i * count) / segments)];
    ctx.globalAlpha = lit < 0 ? 0.92 : isLit ? 1 : 0.5;
    ctx.lineWidth = isLit ? thickness + 1.5 : thickness;
    ctx.stroke();
  }

  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data, pixelRatio: dpr };
}

export async function createMapLibreEngine(container, options) {
  const { theme: initialTheme, cartoApiKey = "", onMarkerClick, onMoveStart, onMoveEnd, onZoom, hoverTooltips } = options;

  await Promise.all([
    window.maplibregl ? Promise.resolve() : loadScript("/vendor/maplibre-gl.js"),
    loadStyle("/vendor/maplibre-gl.css"),
  ]);
  const maplibregl = window.maplibregl;
  if (!maplibregl) throw new Error("MapLibre failed to initialise");

  let theme = initialTheme;
  let markerData = { type: "FeatureCollection", features: [] };
  // Ring images in use, by id; re-added whenever a new basemap style wipes them
  const ringImages = new Map();
  let latestRings = new Set();
  const styleCache = new Map();
  // Set when a basemap host refuses requests mid-session (quota, auth); its
  // styles are skipped from then on.
  const refusedHosts = new Set();

  async function resolveStyle(t) {
    if (styleCache.has(t)) return styleCache.get(t);
    for (const { url, filter } of STYLES[t] || STYLES.dark) {
      if (refusedHosts.has(new URL(url).hostname)) continue;
      try {
        const u = new URL(url);
        if (cartoApiKey && u.hostname.endsWith("cartocdn.com")) u.searchParams.set("key", cartoApiKey);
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

  // Styles that are already themed render unfiltered; see .map-canvas in styles.css
  const applyBasemap = ({ filter }) => {
    container.dataset.basemapFilter = filter ? "on" : "off";
  };
  const initial = await resolveStyle(theme);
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
  map.on("zoom", () => onZoom?.(map.getZoom()));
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

  /* ── Marker layers ─────────────────────────────────── */

  const paintFor = (t) => MARKER_THEME[t] || MARKER_THEME.dark;

  function ensureLayers() {
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: "geojson", data: markerData, promoteId: "gi" });
    }
    const c = paintFor(theme);
    const radius = ["/", ["get", "size"], 2];
    const sortKey = ["get", "active"];

    const layers = [
      {
        id: "atlas-halo",
        filter: ["all", ["==", ["get", "active"], 1], ["==", ["get", "count"], 1]],
        paint: {
          "circle-radius": ["+", radius, 7],
          "circle-color": c.activeFill,
          "circle-stroke-width": 1,
          "circle-stroke-color": c.activeRing,
        },
      },
      {
        id: "atlas-core",
        layout: { "circle-sort-key": sortKey },
        paint: {
          "circle-radius": radius,
          "circle-color": ["get", "color"],
          "circle-opacity": 0.96,
          "circle-stroke-width": ["case", ["==", ["get", "active"], 1], 2.5, 2],
          "circle-stroke-color": c.ring,
        },
      },
      {
        id: HIT_LAYER,
        layout: { "circle-sort-key": sortKey },
        paint: {
          // Invisible, generous hit target — bigger for fingers
          "circle-radius": ["+", ["max", radius, ["get", "outer"]], hoverTooltips ? 4 : 12],
          "circle-color": "#000",
          "circle-opacity": 0,
        },
      },
    ];

    layers.splice(layers.findIndex((l) => l.id === "atlas-core"), 0, {
      id: RING_LAYER,
      type: "symbol",
      filter: [">=", ["get", "count"], 2],
      layout: {
        "icon-image": ["get", "ring"],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "symbol-sort-key": sortKey,
        // A touch smaller at overview zooms, where campuses sit close together
        "icon-size": ["interpolate", ["linear"], ["zoom"], 4, 0.85, 10, 1],
      },
      paint: {
        "icon-opacity": ["case", ["boolean", ["feature-state", "hover"], false], 1, 0.88],
      },
    });

    for (const [id, spec] of ringImages) addRingImage(id, spec);

    for (const layer of layers) {
      if (map.getLayer(layer.id)) {
        for (const [key, value] of Object.entries(layer.paint)) map.setPaintProperty(layer.id, key, value);
        continue;
      }
      map.addLayer({ type: "circle", source: SOURCE, ...layer });
    }
  }

  function addRingImage(id, spec) {
    if (map.hasImage(id)) map.removeImage(id);
    map.addImage(id, drawRing(spec, paintFor(theme).track), { pixelRatio: Math.max(2, Math.ceil(window.devicePixelRatio || 1)) });
  }

  map.on("style.load", ensureLayers);
  map.on("styleimagemissing", ({ id }) => {
    const spec = ringImages.get(id);
    if (spec) addRingImage(id, spec);
  });

  /* ── Interaction ───────────────────────────────────── */

  function featureAt(point) {
    const tol = hoverTooltips ? 4 : 10;
    const features = map.queryRenderedFeatures(
      [[point.x - tol, point.y - tol], [point.x + tol, point.y + tol]],
      { layers: [HIT_LAYER] },
    );
    if (!features.length) return null;
    // Lean a few pixels toward the active marker (not more: zoomed in, its
    // neighbours sit close by), then the nearest one. Markers within a pixel
    // or two of each other (common when zoomed out) go to the bigger stack,
    // which is also the bigger circle, so repeated taps land on the same one.
    let best = null;
    let bestDist = Infinity;
    for (const f of features) {
      // Use the exact coordinates: rendered geometry is rounded to tile
      // precision (about a kilometre at low zoom), which made taps on
      // neighbouring markers pick one at random.
      const p = map.project([f.properties.lng, f.properties.lat]);
      const d = Math.hypot(p.x - point.x, p.y - point.y) - (f.properties.active ? 6 : 0);
      const tie = best && Math.abs(d - bestDist) < 2;
      if (tie ? f.properties.count > best.properties.count : d < bestDist) {
        best = f;
        bestDist = Math.min(d, bestDist);
      }
    }
    return best;
  }

  map.on("click", (event) => {
    const feature = featureAt(event.point);
    if (feature) onMarkerClick?.(feature.properties.gi);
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
  let hoveredGi = null;

  let hoverStateGi = null;
  const setHover = (gi) => {
    if (gi === hoverStateGi) return;
    if (hoverStateGi != null) map.setFeatureState({ source: SOURCE, id: hoverStateGi }, { hover: false });
    if (gi != null) map.setFeatureState({ source: SOURCE, id: gi }, { hover: true });
    hoverStateGi = gi;
  };

  map.on("mousemove", (event) => {
    const feature = featureAt(event.point);
    canvas.style.cursor = feature ? "pointer" : "";
    setHover(feature ? feature.properties.gi : null);
    if (!popup) return;
    if (!feature) {
      if (hoveredGi != null) popup.remove();
      hoveredGi = null;
      return;
    }
    const gi = feature.properties.gi;
    if (gi !== hoveredGi) {
      hoveredGi = gi;
      popup.setHTML(feature.properties.tooltip);
    }
    popup.setLngLat([feature.properties.lng, feature.properties.lat]).addTo(map);
  });
  canvas.addEventListener("mouseleave", () => {
    setHover(null);
    popup?.remove();
    hoveredGi = null;
  });
  map.on("movestart", () => {
    popup?.remove();
    hoveredGi = null;
  });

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
      resolveStyle(next).then((entry) => {
        if (theme !== next) return;
        applyBasemap(entry);
        map.setStyle(entry.style);
      });
    },

    setMarkers(descriptors) {
      const used = new Set();
      for (const d of descriptors) {
        if (!d.ring) continue;
        d.ringId = `ring:${d.size}:${d.current}:${d.ring.join(",")}`;
        used.add(d.ringId);
        if (!ringImages.has(d.ringId)) {
          const spec = { colors: d.ring, current: d.current, coreSize: d.size };
          ringImages.set(d.ringId, spec);
          try { addRingImage(d.ringId, spec); } catch { /* added on styleimagemissing */ }
        }
      }
      markerData = {
        type: "FeatureCollection",
        features: descriptors.map((d) => ({
          type: "Feature",
          geometry: { type: "Point", coordinates: [d.lng, d.lat] },
          properties: {
            gi: d.gi,
            lat: d.lat,
            lng: d.lng,
            color: d.color,
            ring: d.ringId || "",
            outer: d.ring ? ringGeometry(d.count, d.size).outer : 0,
            count: d.count,
            active: d.active ? 1 : 0,
            size: d.size,
            tooltip: d.tooltip,
          },
        })),
      };
      map.getSource(SOURCE)?.setData(markerData);
      // Old rings stay until the new data has rendered, so none goes missing mid-swap
      latestRings = used;
      map.once("idle", () => {
        for (const id of ringImages.keys()) {
          if (latestRings.has(id)) continue;
          ringImages.delete(id);
          if (map.hasImage(id)) map.removeImage(id);
        }
      });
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
