import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

// Mutable hooks controlled by each test before importing/invoking createMapLibreEngine
let loadScriptImpl: (src: string) => Promise<void> = async () => {};
let loadStyleImpl: (href: string) => Promise<void> = async () => {};

mock.module("../public/js/load.js", () => ({
  loadScript: (src: string) => loadScriptImpl(src),
  loadStyle: (href: string) => loadStyleImpl(href),
  withTimeout: <T>(promise: Promise<T>, ms: number, message: string) => {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  },
}));

const { createMapLibreEngine } = await import("../public/js/map-maplibre.js");

type FakeMapInstance = {
  options: Record<string, any>;
  handlers: Map<string, Array<(...args: any[]) => void>>;
  setStyleCalls: any[];
  emit: (event: string, payload?: any) => void;
};

function createFakeMapLibre() {
  const instances: FakeMapInstance[] = [];

  class FakeMap {
    options: Record<string, any>;
    handlers = new Map<string, Array<(...args: any[]) => void>>();
    setStyleCalls: any[] = [];
    touchZoomRotate = { disableRotation() {} };
    keyboard = { disableRotation() {} };
    scrollZoom = { setWheelZoomRate() {}, setZoomRate() {} };
    doubleClickZoom = { disable() {}, enable() {} };

    constructor(options: Record<string, any>) {
      this.options = options;
      instances.push(this);
    }

    addControl() {}
    getCanvas() {
      return {
        style: {},
        setAttribute() {},
        addEventListener() {},
        focus() {},
      };
    }
    getCanvasContainer() {
      return { appendChild() {} };
    }
    on(event: string, fn: (...args: any[]) => void) {
      const list = this.handlers.get(event) ?? [];
      list.push(fn);
      this.handlers.set(event, list);
    }
    once(event: string, fn: (...args: any[]) => void) {
      const wrapper = (...args: any[]) => {
        const list = this.handlers.get(event) ?? [];
        this.handlers.set(
          event,
          list.filter((f) => f !== wrapper),
        );
        fn(...args);
      };
      this.on(event, wrapper);
    }
    emit(event: string, payload?: any) {
      for (const fn of [...(this.handlers.get(event) ?? [])]) fn(payload);
    }
    isStyleLoaded() {
      return true;
    }
    setStyle(style: any) {
      this.setStyleCalls.push(style);
    }
    triggerRepaint() {}
    getZoom() {
      return 4;
    }
    getCenter() {
      return { lat: 35.5, lng: -88 };
    }
    isMoving() {
      return false;
    }
    project() {
      return { x: 100, y: 100 };
    }
    jumpTo() {}
    easeTo() {}
    flyTo() {}
    fitBounds() {}
    resize() {}
  }

  class FakeControl {}
  class FakePopup {
    setHTML() { return this; }
    setLngLat() { return this; }
    addTo() { return this; }
    remove() {}
  }

  return {
    instances,
    maplibregl: {
      Map: FakeMap,
      NavigationControl: FakeControl,
      AttributionControl: FakeControl,
      Popup: FakePopup,
    },
  };
}

function makeStyleResponse(id = "land", extraLayers: any[] = []) {
  return new Response(
    JSON.stringify({
      version: 8,
      sources: {},
      layers: [{ id, type: "background" }, ...extraLayers],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function makeContainer() {
  return {
    dataset: {} as Record<string, string>,
    clientWidth: 800,
    clientHeight: 600,
  };
}

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  (globalThis as any).window = { devicePixelRatio: 1 };
  (globalThis as any).document = {
    createElement: () => ({
      className: "",
      style: { cssText: "" },
      setAttribute() {},
      getContext: () => ({
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {},
        arc() {},
        stroke() {},
        fill() {},
        setTransform() {},
        clearRect() {},
      }),
    }),
  };
  loadStyleImpl = async () => {};
  loadScriptImpl = async () => {};
});

afterEach(() => {
  (globalThis as any).window = originalWindow;
  (globalThis as any).document = originalDocument;
  globalThis.fetch = originalFetch;
});

describe("createMapLibreEngine", () => {
  it("starts loadScript and primary style fetch concurrently before MapLibre finishes loading", async () => {
    const fake = createFakeMapLibre();
    let resolveScript!: () => void;
    let scriptStarted = false;
    let styleFetchStartedWhileScriptPending = false;

    loadScriptImpl = (src: string) => {
      expect(src).toBe("/vendor/maplibre-gl.js");
      scriptStarted = true;
      return new Promise<void>((resolve) => {
        resolveScript = () => {
          (globalThis as any).window.maplibregl = fake.maplibregl;
          resolve();
        };
      });
    };

    const fetchedUrls: string[] = [];
    globalThis.fetch = mock(async (input: any) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (scriptStarted && !(globalThis as any).window.maplibregl) {
        styleFetchStartedWhileScriptPending = true;
      }
      return makeStyleResponse("stadia-dark");
    }) as any;

    const getCartoApiKey = mock(async () => "should-not-be-called");

    const enginePromise = createMapLibreEngine(makeContainer(), {
      theme: "dark",
      getCartoApiKey,
    });

    // Yield microtasks so both Promise.all branches kick off
    await Promise.resolve();
    await Promise.resolve();

    expect(scriptStarted).toBe(true);
    expect(fetchedUrls).toEqual(["https://tiles.stadiamaps.com/styles/alidade_smooth_dark.json"]);
    expect(styleFetchStartedWhileScriptPending).toBe(true);

    resolveScript();
    const engine = await enginePromise;

    expect(engine.kind).toBe("maplibre");
    expect(getCartoApiKey).not.toHaveBeenCalled();
    expect(fake.instances).toHaveLength(1);
  });

  it("completes primary Stadia Maps boot without calling getCartoApiKey and filters busy layers", async () => {
    const fake = createFakeMapLibre();
    (globalThis as any).window.maplibregl = fake.maplibregl;

    globalThis.fetch = mock(async () =>
      makeStyleResponse("water", [
        { id: "poi-label", "source-layer": "poi", type: "symbol" },
        { id: "highway-shield", "source-layer": "transportation_name", type: "symbol" },
        { id: "roads", "source-layer": "transportation", type: "line" },
      ]),
    ) as any;

    // Simulate a hanging / failing /api/config resolver — must never be awaited on Stadia success
    const getCartoApiKey = mock(() => new Promise<string>(() => {}));
    const container = makeContainer();

    await createMapLibreEngine(container, {
      theme: "dark",
      getCartoApiKey,
    });

    expect(getCartoApiKey).not.toHaveBeenCalled();
    expect(container.dataset.basemapFilter).toBe("off");
    const layerIds = fake.instances[0].options.style.layers.map((l: any) => l.id);
    expect(layerIds).toEqual(["water", "roads"]);
  });

  it("lazily resolves getCartoApiKey on Stadia 403 fallback and injects key in style and transformRequest", async () => {
    const fake = createFakeMapLibre();
    (globalThis as any).window.maplibregl = fake.maplibregl;

    const fetchedUrls: string[] = [];
    globalThis.fetch = mock(async (input: any) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes("tiles.stadiamaps.com")) {
        return new Response("Forbidden", { status: 403 });
      }
      if (url.includes("basemaps.cartocdn.com")) {
        return makeStyleResponse("carto-voyager");
      }
      return new Response("Not Found", { status: 404 });
    }) as any;

    const getCartoApiKey = mock(async () => "cb1_lazy_key");
    const container = makeContainer();

    await createMapLibreEngine(container, {
      theme: "dark",
      getCartoApiKey,
    });

    expect(getCartoApiKey).toHaveBeenCalledTimes(1);
    expect(fetchedUrls).toEqual([
      "https://tiles.stadiamaps.com/styles/alidade_smooth_dark.json",
      "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?key=cb1_lazy_key",
    ]);
    expect(container.dataset.basemapFilter).toBe("on");

    const { transformRequest } = fake.instances[0].options;
    const cartoTile = transformRequest("https://tiles-a.basemaps.cartocdn.com/vectortiles/carto.streets/1/0/0.mvt");
    expect(cartoTile).toEqual({
      url: "https://tiles-a.basemaps.cartocdn.com/vectortiles/carto.streets/1/0/0.mvt?key=cb1_lazy_key",
    });
    expect(transformRequest("https://tiles.stadiamaps.com/data/openmaptiles.json")).toBeUndefined();
  });

  it("supports legacy plain string cartoApiKey option without getCartoApiKey", async () => {
    const fake = createFakeMapLibre();
    (globalThis as any).window.maplibregl = fake.maplibregl;

    const fetchedUrls: string[] = [];
    globalThis.fetch = mock(async (input: any) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes("tiles.stadiamaps.com")) return new Response("Forbidden", { status: 403 });
      return makeStyleResponse("carto-voyager");
    }) as any;

    await createMapLibreEngine(makeContainer(), {
      theme: "dark",
      cartoApiKey: "cb1_plain_string",
    });

    expect(fetchedUrls[1]).toBe(
      "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?key=cb1_plain_string",
    );
    const { transformRequest } = fake.instances[0].options;
    expect(transformRequest("https://tiles-b.basemaps.cartocdn.com/sprite.json")).toEqual({
      url: "https://tiles-b.basemaps.cartocdn.com/sprite.json?key=cb1_plain_string",
    });
  });

  it("preserves light theme fallback order (Stadia -> OpenFreeMap -> CARTO -> FALLBACK_STYLE)", async () => {
    const fake = createFakeMapLibre();
    (globalThis as any).window.maplibregl = fake.maplibregl;

    const fetchedUrls: string[] = [];
    globalThis.fetch = mock(async (input: any) => {
      const url = String(input);
      fetchedUrls.push(url);
      return new Response("Unavailable", { status: 503 });
    }) as any;

    const getCartoApiKey = mock(async () => "cb1_light_key");
    const container = makeContainer();

    await createMapLibreEngine(container, {
      theme: "light",
      getCartoApiKey,
    });

    expect(fetchedUrls).toEqual([
      "https://tiles.stadiamaps.com/styles/outdoors.json",
      "https://tiles.openfreemap.org/styles/liberty",
      "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json?key=cb1_light_key",
    ]);
    expect(getCartoApiKey).toHaveBeenCalledTimes(1);
    expect(container.dataset.basemapFilter).toBe("off");
    expect(fake.instances[0].options.style.layers[0].paint["background-color"]).toBe("#e9e3d6");
  });

  it("resolves getCartoApiKey lazily during mid-session refusedHosts error recovery", async () => {
    const fake = createFakeMapLibre();
    (globalThis as any).window.maplibregl = fake.maplibregl;

    const fetchedUrls: string[] = [];
    globalThis.fetch = mock(async (input: any) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes("tiles.stadiamaps.com")) return makeStyleResponse("stadia-dark");
      if (url.includes("basemaps.cartocdn.com")) return makeStyleResponse("carto-voyager");
      return new Response("Not Found", { status: 404 });
    }) as any;

    const getCartoApiKey = mock(async () => "cb1_recovery_key");
    await createMapLibreEngine(makeContainer(), {
      theme: "dark",
      getCartoApiKey,
    });

    expect(getCartoApiKey).not.toHaveBeenCalled();

    // Trigger mid-session 403 from Stadia tile host
    const mapInstance = fake.instances[0];
    mapInstance.emit("error", {
      error: { status: 403, url: "https://tiles.stadiamaps.com/data/v3/0/0/0.pbf", message: "Forbidden" },
    });

    // Wait for async resolveStyle().then(...)
    await new Promise((r) => setTimeout(r, 20));

    expect(getCartoApiKey).toHaveBeenCalledTimes(1);
    expect(fetchedUrls).toEqual([
      "https://tiles.stadiamaps.com/styles/alidade_smooth_dark.json",
      "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?key=cb1_recovery_key",
    ]);
    expect(mapInstance.setStyleCalls).toHaveLength(1);
    expect(mapInstance.options.transformRequest("https://a.basemaps.cartocdn.com/tile.pbf")).toEqual({
      url: "https://a.basemaps.cartocdn.com/tile.pbf?key=cb1_recovery_key",
    });
  });
});
