import { afterEach, describe, expect, it } from "bun:test";
import { createMapLibreEngine } from "../public/js/map-maplibre.js";

type Listener = (...args: any[]) => void;

function createMockCtx() {
  const ops: Array<{ op: string; args?: any[]; fillStyle?: string; strokeStyle?: string; globalAlpha?: number; x?: number; y?: number }> = [];
  let tx = 0;
  let ty = 0;
  const stack: Array<{ tx: number; ty: number }> = [];
  const ctx: any = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    ops,
    save() {
      stack.push({ tx, ty });
    },
    restore() {
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    translate(x: number, y: number) {
      tx += x;
      ty += y;
    },
    scale() {},
    setTransform() {
      tx = 0;
      ty = 0;
    },
    clearRect() {},
    beginPath() {},
    arc(...args: any[]) {
      ops.push({ op: "arc", args, x: tx, y: ty });
    },
    fill() {
      ops.push({ op: "fill", fillStyle: ctx.fillStyle, globalAlpha: ctx.globalAlpha, x: tx, y: ty });
    },
    stroke() {
      ops.push({ op: "stroke", strokeStyle: ctx.strokeStyle, globalAlpha: ctx.globalAlpha, x: tx, y: ty });
    },
    drawImage(...args: any[]) {
      ops.push({ op: "drawImage", args, globalAlpha: ctx.globalAlpha, x: tx, y: ty });
    },
  };
  return ctx;
}

function createMockCanvas() {
  const ctx = createMockCtx();
  const listeners = new Map<string, Listener[]>();
  const canvas: any = {
    width: 0,
    height: 0,
    className: "",
    style: { cssText: "", width: "", height: "", cursor: "" },
    attributes: new Map<string, string>(),
    ctx,
    setAttribute(k: string, v: string) {
      this.attributes.set(k, v);
    },
    getContext(kind: string) {
      return kind === "2d" ? ctx : null;
    },
    addEventListener(type: string, fn: Listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(fn);
    },
    emit(type: string, event?: any) {
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    focus() {},
  };
  return canvas;
}

function createHarness(options: { hoverTooltips?: boolean; width?: number; height?: number; dpr?: number } = {}) {
  const { hoverTooltips = true, width = 800, height = 600, dpr = 1 } = options;

  let clientWidthReads = 0;
  let clientHeightReads = 0;
  let currentW = width;
  let currentH = height;

  const container: any = {
    dataset: {},
    get clientWidth() {
      clientWidthReads++;
      return currentW;
    },
    get clientHeight() {
      clientHeightReads++;
      return currentH;
    },
  };

  const createdCanvases: any[] = [];
  const mapCanvas = createMockCanvas();
  const canvasContainer = {
    children: [] as any[],
    appendChild(el: any) {
      this.children.push(el);
      return el;
    },
  };

  const mapListeners = new Map<string, Listener[]>();
  const onceListeners = new Map<string, Listener[]>();
  let zoom = 10;
  const projectArgRefs: any[] = [];
  let repaintCount = 0;

  // Simple linear projection: lng -> x, lat -> y (direct pixel coordinates for deterministic tests)
  const mapInstance: any = {
    touchZoomRotate: { disableRotation() {} },
    keyboard: { disableRotation() {} },
    scrollZoom: { setWheelZoomRate() {}, setZoomRate() {} },
    doubleClickZoom: { disable() {}, enable() {} },
    addControl() {},
    getCanvas: () => mapCanvas,
    getCanvasContainer: () => canvasContainer,
    getZoom: () => zoom,
    setZoom(z: number) {
      zoom = z;
    },
    getCenter: () => ({ lat: 0, lng: 0 }),
    isStyleLoaded: () => true,
    isMoving: () => false,
    setStyle() {},
    resize() {},
    triggerRepaint() {
      repaintCount++;
    },
    project(coord: [number, number]) {
      projectArgRefs.push(coord);
      return { x: coord[0], y: coord[1] };
    },
    on(type: string, fn: Listener) {
      if (!mapListeners.has(type)) mapListeners.set(type, []);
      mapListeners.get(type)!.push(fn);
    },
    once(type: string, fn: Listener) {
      if (!onceListeners.has(type)) onceListeners.set(type, []);
      onceListeners.get(type)!.push(fn);
    },
    emit(type: string, event?: any) {
      for (const fn of mapListeners.get(type) ?? []) fn(event);
      const once = onceListeners.get(type);
      if (once) {
        onceListeners.delete(type);
        for (const fn of once) fn(event);
      }
    },
  };

  const popupCalls: Array<{ method: string; arg?: any }> = [];
  class MockPopup {
    private open = false;
    private el = {
      setAttribute() {},
      addEventListener() {},
    };
    isOpen() {
      return this.open;
    }
    getElement() {
      return this.open ? this.el : null;
    }
    setHTML(html: string) {
      popupCalls.push({ method: "setHTML", arg: html });
      return this;
    }
    setLngLat(lngLat: [number, number]) {
      popupCalls.push({ method: "setLngLat", arg: lngLat });
      return this;
    }
    addTo(_map: any) {
      this.open = true;
      popupCalls.push({ method: "addTo" });
      return this;
    }
    remove() {
      this.open = false;
      popupCalls.push({ method: "remove" });
      return this;
    }
  }

  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;
  const prevFetch = globalThis.fetch;

  (globalThis as any).document = {
    querySelector: () => ({}),
    addEventListener() {},
    createElement(tag: string) {
      if (tag === "canvas") {
        const c = createMockCanvas();
        createdCanvases.push(c);
        return c;
      }
      return { style: {} };
    },
  };

  (globalThis as any).window = {
    devicePixelRatio: dpr,
    maplibregl: {
      Map: class {
        constructor() {
          return mapInstance;
        }
      },
      NavigationControl: class {},
      AttributionControl: class {},
      Popup: MockPopup,
    },
  };

  globalThis.fetch = (async () => ({
    ok: true,
    json: async () => ({ version: 8, sources: {}, layers: [] }),
  })) as any;

  const restore = () => {
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    globalThis.fetch = prevFetch;
  };

  return {
    container,
    mapInstance,
    mapCanvas,
    createdCanvases,
    popupCalls,
    projectArgRefs,
    getLayoutReads: () => ({ w: clientWidthReads, h: clientHeightReads }),
    resetLayoutReads: () => {
      clientWidthReads = 0;
      clientHeightReads = 0;
    },
    setViewportSize: (w: number, h: number) => {
      currentW = w;
      currentH = h;
    },
    getRepaintCount: () => repaintCount,
    hoverTooltips,
    restore,
  };
}

function makeDescriptor(gi: number, x: number, y: number, opts: { count?: number; active?: boolean; color?: string; size?: number; tooltip?: string } = {}) {
  const count = opts.count ?? 1;
  const active = opts.active ?? false;
  const size = opts.size ?? (count === 1 ? (active ? 20 : 14) : active ? 17 : 13);
  const color = opts.color ?? `#c${gi}`;
  return {
    gi,
    stack: { lat: y, lng: x, members: [] },
    color,
    ring: count > 1 ? Array.from({ length: count }, (_, i) => `#r${gi}_${i}`) : null,
    current: active ? 0 : -1,
    count,
    active,
    size,
    label: `Marker ${gi}`,
    tooltip: opts.tooltip ?? `<strong>Marker ${gi}</strong>`,
  };
}

let activeRestore: (() => void) | null = null;
afterEach(() => {
  activeRestore?.();
  activeRestore = null;
});

describe("createMapLibreEngine optimizations", () => {
  it("caches overlay dimensions and avoids DOM layout reads during steady-state renders", async () => {
    const h = createHarness({ width: 800, height: 600, dpr: 2 });
    activeRestore = h.restore;

    const engine = await createMapLibreEngine(h.container, { theme: "dark", hoverTooltips: true });
    const overlay = h.createdCanvases[0];
    expect(overlay.width).toBe(1600);
    expect(overlay.height).toBe(1200);

    engine.setMarkers([makeDescriptor(0, 100, 100)]);
    h.resetLayoutReads();

    for (let i = 0; i < 5; i++) {
      h.mapInstance.emit("render");
    }
    expect(h.getLayoutReads()).toEqual({ w: 0, h: 0 });

    // Resize updates cached dimensions
    h.setViewportSize(1024, 768);
    h.mapInstance.emit("resize");
    expect(overlay.width).toBe(2048);
    expect(overlay.height).toBe(1536);

    h.resetLayoutReads();
    h.mapInstance.emit("render");
    expect(h.getLayoutReads()).toEqual({ w: 0, h: 0 });

    // Inverse viewport/DPR change keeping same backing pixels still updates CSS size
    h.setViewportSize(2048, 1536);
    (globalThis as any).window.devicePixelRatio = 1;
    h.mapInstance.emit("resize");
    expect(overlay.width).toBe(2048);
    expect(overlay.height).toBe(1536);
    expect(overlay.style.width).toBe("2048px");
    expect(overlay.style.height).toBe("1536px");
  });

  it("reuses a single coordinate tuple for map.project and draws the active marker last without sorting", async () => {
    const h = createHarness();
    activeRestore = h.restore;

    const engine = await createMapLibreEngine(h.container, { theme: "dark", hoverTooltips: true });
    const overlay = h.createdCanvases[0];
    engine.setMarkers([
      makeDescriptor(0, 100, 100, { active: true, color: "#active" }),
      makeDescriptor(1, 200, 100, { active: false, color: "#second" }),
      makeDescriptor(2, 300, 100, { active: false, color: "#third" }),
      makeDescriptor(3, 1200, 100, { active: false, color: "#offscreen" }),
    ]);

    h.projectArgRefs.length = 0;
    overlay.ctx.ops.length = 0;
    h.mapInstance.emit("render");

    // All 4 map.project calls reused the exact same 2-element array
    expect(h.projectArgRefs.length).toBe(4);
    expect(new Set(h.projectArgRefs).size).toBe(1);

    // Core fills should draw non-active visible markers first and active marker last
    const coreFills = overlay.ctx.ops
      .filter((op: any) => op.op === "fill" && op.fillStyle.startsWith("#"))
      .map((op: any) => op.fillStyle);
    expect(coreFills).toEqual(["#second", "#third", "#active"]);
  });

  it("caches ring sprites and invalidates them on setMarkers, setTheme, and DPR change", async () => {
    const h = createHarness({ dpr: 1 });
    activeRestore = h.restore;

    const engine = await createMapLibreEngine(h.container, { theme: "dark", hoverTooltips: true });
    const overlay = h.createdCanvases[0];

    engine.setMarkers([
      makeDescriptor(0, 150, 150, { count: 4 }),
      makeDescriptor(1, 250, 150, { count: 1 }),
    ]);

    // First render creates 1 ring sprite canvas and draws it via drawImage
    const canvasesBefore = h.createdCanvases.length;
    overlay.ctx.ops.length = 0;
    h.mapInstance.emit("render");
    expect(h.createdCanvases.length).toBe(canvasesBefore + 1);
    expect(overlay.ctx.ops.filter((op: any) => op.op === "drawImage").length).toBe(1);

    // Second render reuses the cached sprite (no new canvas, still 1 drawImage)
    overlay.ctx.ops.length = 0;
    h.mapInstance.emit("render");
    expect(h.createdCanvases.length).toBe(canvasesBefore + 1);
    expect(overlay.ctx.ops.filter((op: any) => op.op === "drawImage").length).toBe(1);

    // Theme change invalidates cached sprites and rebuilds with light track color
    engine.setTheme("light");
    h.mapInstance.emit("render");
    expect(h.createdCanvases.length).toBe(canvasesBefore + 2);
    const lightSprite = h.createdCanvases[h.createdCanvases.length - 1];
    const lightStrokes = lightSprite.ctx.ops.filter((op: any) => op.op === "stroke");
    expect(lightStrokes[0].strokeStyle).toBe("rgba(255, 255, 255, 0.7)");
    // 1 track stroke + 4 segment strokes
    expect(lightStrokes.length).toBe(5);

    // DPR change invalidates cached sprites and rebuilds at higher resolution
    (globalThis as any).window.devicePixelRatio = 2;
    h.mapInstance.emit("render");
    expect(h.createdCanvases.length).toBe(canvasesBefore + 3);
    const hiDprSprite = h.createdCanvases[h.createdCanvases.length - 1];
    expect(hiDprSprite.width).toBeGreaterThan(lightSprite.width);

    // setMarkers invalidates cached sprites and draws lit segment last
    engine.setMarkers([makeDescriptor(0, 150, 150, { count: 4, active: true })]);
    h.mapInstance.emit("render");
    expect(h.createdCanvases.length).toBe(canvasesBefore + 4);
    const activeSprite = h.createdCanvases[h.createdCanvases.length - 1];
    const activeStrokes = activeSprite.ctx.ops.filter((op: any) => op.op === "stroke");
    // Track + 3 non-lit segments (segments 1, 2, 3) + lit segment (segment 0) last
    expect(activeStrokes.map((s: any) => s.strokeStyle)).toEqual([
      "rgba(255, 255, 255, 0.7)",
      "#r0_1",
      "#r0_2",
      "#r0_3",
      "#r0_0",
    ]);
  });

  it("preserves hit-testing active bias, larger-stack tie-breaker, and edge-marker eligibility", async () => {
    const clicked: number[] = [];
    const h = createHarness({ hoverTooltips: false });
    activeRestore = h.restore;

    const engine = await createMapLibreEngine(h.container, {
      theme: "dark",
      hoverTooltips: false,
      onMarkerClick: (gi: number) => clicked.push(gi),
    });

    // Case 1: active bias (-6px): marker 0 (active) at x=100, marker 1 (inactive) at x=104.
    // Click at x=104 -> dist(0)=4 -> d=-2; dist(1)=0 -> d=0. Active wins!
    engine.setMarkers([
      makeDescriptor(0, 100, 100, { active: true, count: 1 }),
      makeDescriptor(1, 104, 100, { active: false, count: 1 }),
    ]);
    h.mapInstance.emit("render");
    h.mapInstance.emit("click", { point: { x: 104, y: 100 } });
    expect(clicked).toEqual([0]);

    // Case 2: 2px larger-stack tie-breaker: marker 2 (count=1) at x=200, marker 3 (count=5) at x=201.5.
    // Click at x=200 -> dist(2)=0, dist(3)=1.5 (< 2px tie), larger stack (3) wins!
    clicked.length = 0;
    engine.setMarkers([
      makeDescriptor(2, 200, 100, { active: false, count: 1 }),
      makeDescriptor(3, 201.5, 100, { active: false, count: 5 }),
    ]);
    h.mapInstance.emit("render");
    h.mapInstance.emit("click", { point: { x: 200, y: 100 } });
    expect(clicked).toEqual([3]);

    // Case 3: edge marker just outside viewport (x = -12) is still clickable within 12px hit padding
    clicked.length = 0;
    engine.setMarkers([makeDescriptor(4, -12, 100, { active: false, count: 1 })]);
    h.mapInstance.emit("render");
    h.mapInstance.emit("click", { point: { x: 0, y: 100 } });
    expect(clicked).toEqual([4]);
  });

  it("guards hover popup updates so pointer motion over the same marker does not re-attach the popup", async () => {
    const h = createHarness({ hoverTooltips: true });
    activeRestore = h.restore;

    const engine = await createMapLibreEngine(h.container, { theme: "dark", hoverTooltips: true });
    engine.setMarkers([
      makeDescriptor(0, 100, 100, { tooltip: "<strong>First</strong>" }),
      makeDescriptor(1, 200, 100, { tooltip: "<strong>Second</strong>" }),
    ]);
    h.mapInstance.emit("render");

    // Hover marker 0 and move around within it
    h.mapInstance.emit("mousemove", { point: { x: 100, y: 100 } });
    h.mapInstance.emit("mousemove", { point: { x: 101, y: 100 } });
    h.mapInstance.emit("mousemove", { point: { x: 102, y: 101 } });

    expect(h.popupCalls).toEqual([
      { method: "setHTML", arg: "<strong>First</strong>" },
      { method: "setLngLat", arg: [100, 100] },
      { method: "addTo" },
    ]);

    // Move to marker 1 -> updates popup once
    h.popupCalls.length = 0;
    h.mapInstance.emit("mousemove", { point: { x: 200, y: 100 } });
    h.mapInstance.emit("mousemove", { point: { x: 201, y: 100 } });
    expect(h.popupCalls).toEqual([
      { method: "setHTML", arg: "<strong>Second</strong>" },
      { method: "setLngLat", arg: [200, 100] },
      { method: "addTo" },
    ]);

    // movestart clears hoveredGi so next hover re-attaches popup
    h.popupCalls.length = 0;
    h.mapInstance.emit("movestart");
    h.mapInstance.emit("mousemove", { point: { x: 200, y: 100 } });
    expect(h.popupCalls).toEqual([
      { method: "remove" },
      { method: "setHTML", arg: "<strong>Second</strong>" },
      { method: "setLngLat", arg: [200, 100] },
      { method: "addTo" },
    ]);
  });

  it("retains last-frame visible markers across setMarkers() until the next render frame, and clears immediately when empty", async () => {
    const clicked: number[] = [];
    const h = createHarness({ hoverTooltips: true });
    activeRestore = h.restore;

    const engine = await createMapLibreEngine(h.container, {
      theme: "dark",
      hoverTooltips: true,
      onMarkerClick: (gi: number) => clicked.push(gi),
    });

    engine.setMarkers([makeDescriptor(0, 100, 100, { active: false, count: 2 })]);
    h.mapInstance.emit("render");

    // Calling setMarkers() with updated descriptors (e.g. after selecting a marker)
    // must not leave a dead window before the next render frame.
    engine.setMarkers([makeDescriptor(0, 100, 100, { active: true, count: 2 })]);

    let prevented = false;
    h.mapInstance.emit("dblclick", {
      point: { x: 100, y: 100 },
      preventDefault() {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);

    h.mapInstance.emit("click", { point: { x: 100, y: 100 } });
    expect(clicked).toEqual([0]);

    // After the next render frame, visible is repopulated with the new descriptors
    clicked.length = 0;
    engine.setMarkers([makeDescriptor(1, 250, 150, { active: false, count: 1 })]);
    h.mapInstance.emit("render");
    h.mapInstance.emit("click", { point: { x: 100, y: 100 } });
    h.mapInstance.emit("click", { point: { x: 250, y: 150 } });
    expect(clicked).toEqual([1]);

    // Clearing markers with an empty array clears visible immediately before render
    clicked.length = 0;
    engine.setMarkers([]);
    prevented = false;
    h.mapInstance.emit("dblclick", {
      point: { x: 250, y: 150 },
      preventDefault() {
        prevented = true;
      },
    });
    h.mapInstance.emit("click", { point: { x: 250, y: 150 } });
    expect(prevented).toBe(false);
    expect(clicked).toEqual([]);
  });
});
