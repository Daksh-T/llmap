/* ─────────────────────────────────────────────────────────
   Apple Maps engine (MapKit JS)

   Used on Apple devices when a MapKit JS token is configured
   (see /api/config). Renders Apple's own map natively — not a
   screenshot layered into another library — so pinch and scroll
   zoom are Apple's. Any failure (bad token, CDN blocked, timeout)
   rejects, and the app falls back to the MapLibre engine.
   ───────────────────────────────────────────────────────── */

import { loadScript, withTimeout } from "./load.js";

const MAPKIT_SRC = "https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js";
const TILE = 512; // shared zoom convention with the MapLibre engine

function initMapKit(token) {
  if (window.mapkit?.__llmapReady) return Promise.resolve(window.mapkit);

  return new Promise((resolve, reject) => {
    window.__llmapMapkitLoaded = () => {
      const mk = window.mapkit;
      const onError = (event) => reject(new Error(`MapKit: ${event?.status || "error"}`));
      mk.addEventListener("error", onError);
      mk.addEventListener("configuration-change", (event) => {
        if (event.status === "Initialized" || event.status === "Refreshed") {
          mk.removeEventListener("error", onError);
          mk.__llmapReady = true;
          resolve(mk);
        }
      });
      mk.init({ authorizationCallback: (done) => done(token) });
    };

    loadScript(MAPKIT_SRC, {
      crossorigin: "anonymous",
      "data-callback": "__llmapMapkitLoaded",
      "data-libraries": "map,annotations",
    }).catch(reject);
  });
}

export async function createMapKitEngine(container, options) {
  const { theme: initialTheme, token, onMarkerClick, onMoveStart, onMoveEnd, hoverTooltips } = options;
  if (!token) throw new Error("No MapKit token configured");

  const mapkit = await withTimeout(initMapKit(token), 7000, "MapKit timed out");

  const scheme = (t) => (t === "light" ? mapkit.Map.ColorSchemes.Light : mapkit.Map.ColorSchemes.Dark);

  const size = () => ({
    width: Math.max(1, container.clientWidth),
    height: Math.max(1, container.clientHeight),
  });

  function regionFor(lat, lng, zoom) {
    const { width, height } = size();
    const lngDelta = Math.min(360, (360 * width) / (TILE * 2 ** zoom));
    const latDelta = Math.min(170, lngDelta * (height / width) * Math.cos((lat * Math.PI) / 180));
    return new mapkit.CoordinateRegion(
      new mapkit.Coordinate(lat, lng),
      new mapkit.CoordinateSpan(latDelta, lngDelta),
    );
  }

  const map = new mapkit.Map(container, {
    colorScheme: scheme(initialTheme),
    showsCompass: mapkit.FeatureVisibility.Hidden,
    showsScale: mapkit.FeatureVisibility.Hidden,
    showsMapTypeControl: false,
    showsZoomControl: true,
    showsUserLocationControl: false,
    isRotationEnabled: false,
    pointOfInterestFilter: mapkit.PointOfInterestFilter?.excludingAllCategories,
    region: regionFor(35.5, -88, 3.4),
  });

  map.addEventListener("region-change-start", () => onMoveStart?.());
  map.addEventListener("region-change-end", () => onMoveEnd?.());

  /* ── Tooltip (pointer devices) ─────────────────────── */

  const tooltip = document.createElement("div");
  tooltip.className = "atlas-tooltip mapkit-tooltip";
  tooltip.setAttribute("aria-hidden", "true");
  tooltip.hidden = true;
  container.append(tooltip);

  function showTooltip(element, html) {
    if (!hoverTooltips) return;
    tooltip.innerHTML = html;
    tooltip.hidden = false;
    const host = container.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    tooltip.style.left = `${rect.left + rect.width / 2 - host.left}px`;
    tooltip.style.top = `${rect.top - host.top}px`;
  }
  const hideTooltip = () => { tooltip.hidden = true; };
  map.addEventListener("region-change-start", hideTooltip);

  /* ── Annotations ───────────────────────────────────── */

  let annotations = [];
  let signature = "";
  const hit = hoverTooltips ? 20 : 30;

  function markerHtml(d) {
    const echoes = d.echoes
      .slice(0, 3)
      .map((c, i) => `<span class="atlas-marker-echo echo-${i + 1}" style="--echo-color:${c}"></span>`)
      .join("");
    return `<div class="atlas-marker${d.active ? " is-active" : ""}${d.count > 1 ? " is-stack" : ""}"
      style="--marker-color:${d.color}; --marker-size:${d.size}px">${echoes}<span class="atlas-marker-core"></span></div>`;
  }

  function buildElement(d) {
    const el = document.createElement("div");
    el.className = "atlas-marker-shell";
    const box = d.size + hit;
    el.style.width = el.style.height = `${box}px`;
    el.innerHTML = markerHtml(d);
    el.addEventListener("mouseenter", () => showTooltip(el, el.__tooltip));
    el.addEventListener("mouseleave", hideTooltip);
    el.__tooltip = d.tooltip;
    return el;
  }

  function create(d) {
    const element = buildElement(d);
    const box = d.size + hit;
    const annotation = new mapkit.Annotation(new mapkit.Coordinate(d.lat, d.lng), () => element, {
      // MapKit anchors custom annotations at their bottom centre
      anchorOffset: new DOMPoint(0, box / 2),
      calloutEnabled: false,
      animates: false,
      size: { width: box, height: box },
      displayPriority: mapkit.Annotation.DisplayPriority?.Required ?? 1000,
      accessibilityLabel: d.label,
      data: { gi: d.gi },
    });
    annotation.__element = element;
    annotation.addEventListener("select", () => {
      onMarkerClick?.(annotation.data.gi);
      // Deselect so tapping the same marker again cycles through its stack
      setTimeout(() => { map.selectedAnnotation = null; }, 0);
    });
    return annotation;
  }

  function update(annotation, d) {
    const element = annotation.__element;
    const box = d.size + hit;
    element.style.width = element.style.height = `${box}px`;
    element.innerHTML = markerHtml(d);
    element.__tooltip = d.tooltip;
    annotation.anchorOffset = new DOMPoint(0, box / 2);
    annotation.size = { width: box, height: box };
    annotation.accessibilityLabel = d.label;
  }

  const toBounds = (region) => region.toBoundingRegion();

  return {
    kind: "mapkit",

    setTheme(next) {
      map.colorScheme = scheme(next);
    },

    setMarkers(descriptors) {
      const nextSignature = descriptors.map((d) => `${d.lat},${d.lng},${d.count}`).join("|");
      if (nextSignature === signature && annotations.length === descriptors.length) {
        // Same markers, only selection/colour changed — restyle in place
        descriptors.forEach((d, i) => update(annotations[i], d));
        return;
      }
      if (annotations.length) map.removeAnnotations(annotations);
      annotations = descriptors.map(create);
      signature = nextSignature;
      if (annotations.length) map.addAnnotations(annotations);
    },

    flyTo({ lat, lng, zoom, bottomInset = 0, animate = true }) {
      map.padding = new mapkit.Padding(0, 0, bottomInset, 0);
      map.setRegionAnimated(regionFor(lat, lng, zoom), animate);
    },

    fitBounds({ south, west, north, east }, { maxZoom, pad = 40, bottomInset = 0, animate = true }) {
      map.padding = new mapkit.Padding(pad, pad, pad + bottomInset, pad);
      const lat = (south + north) / 2;
      const lng = (west + east) / 2;
      const { width } = size();
      const lngSpan = Math.max(east - west, 1e-4);
      const fitZoom = Math.log2((360 * width) / (TILE * lngSpan));
      if (fitZoom > maxZoom) {
        map.setRegionAnimated(regionFor(lat, lng, maxZoom), animate);
        return;
      }
      map.setRegionAnimated(
        new mapkit.CoordinateRegion(
          new mapkit.Coordinate(lat, lng),
          new mapkit.CoordinateSpan(Math.max(north - south, 1e-4) * 1.1, lngSpan * 1.1),
        ),
        animate,
      );
    },

    getZoom() {
      const { width } = size();
      return Math.log2((360 * width) / (TILE * Math.max(map.region.span.longitudeDelta, 1e-9)));
    },

    getCenter() {
      const c = map.center;
      return { lat: c.latitude, lng: c.longitude };
    },

    isVisible(lat, lng, { bottomInset = 0, margin = 0.12 } = {}) {
      const b = toBounds(map.region);
      const latPad = (b.northLatitude - b.southLatitude) * margin;
      const lngPad = (b.eastLongitude - b.westLongitude) * margin;
      const { height } = size();
      const bottomShare = bottomInset / height;
      const south = b.southLatitude + (b.northLatitude - b.southLatitude) * bottomShare;
      return (
        lat < b.northLatitude - latPad &&
        lat > south + latPad &&
        lng > b.westLongitude + lngPad &&
        lng < b.eastLongitude - lngPad
      );
    },

    resize() {},
    focus: () => container.focus({ preventScroll: true }),
    keyboardTarget: container,
  };
}
