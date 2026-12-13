import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

const PUBLIC_DIR = path.resolve(import.meta.dir, "../public");

function findChrome(): string | null {
  for (const candidate of [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

const FIXTURE_PHOTO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
  <rect width="800" height="500" fill="#3a4538"/>
  <rect x="40" y="40" width="720" height="420" fill="#5b6755" stroke="#d3a35c" stroke-width="6"/>
</svg>`;

const FIXTURE_DATA = {
  meta: {
    fetchedAt: "2026-12-10T12:00:00.000Z",
    total: 1,
    institutions: 1,
  },
  records: [
    {
      id: 1755,
      title: "Stained glass portrait of St. Peter Claver",
      description:
        "A memorial window in Alumni Memorial Chapel acknowledging the history of slavery and the enslaved.",
      lat: 39.3465,
      lng: -76.6186,
      place: "Alumni Memorial Chapel",
      label: "Loyola University Maryland",
      spatial: "Loyola University Maryland; Baltimore, Maryland",
      type: "Visual Work of Art",
      types: ["Visual Work of Art"],
      contexts: ["Chapel"],
      periods: ["20th Century"],
      people: ["St. Peter Claver"],
      image: "/test-photo.svg",
      itemUrl: "https://locatinglegacies.org/item/1755",
    },
  ],
};

class CDPClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
  }

  static async connect(wsUrl: string): Promise<CDPClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Failed to connect to CDP at ${wsUrl}`));
    });
    return new CDPClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value as T;
  }

  async click(selector: string): Promise<void> {
    const pt = await this.eval<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pt) throw new Error(`Element not found: ${selector}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
  }

  async drag(selector: string, dx: number, dy = 0): Promise<void> {
    const pt = await this.eval<{ x: number; y: number } | null>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (!pt) throw new Error(`Element not found: ${selector}`);
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", buttons: 1, clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x + dx / 2, y: pt.y + dy / 2, button: "left", buttons: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x + dx, y: pt.y + dy, button: "left", buttons: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x + dx, y: pt.y + dy, button: "left", buttons: 0, clickCount: 1 });
  }

  async waitFor(expression: string, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${expression})`)) return;
      await Bun.sleep(40);
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }

  close() {
    this.ws.close();
  }
}

const chromePath = findChrome();

describe.skipIf(!chromePath)("dossier expand/restore pointer accessibility", () => {
  let server: ReturnType<typeof Bun.serve>;
  let chromeProc: ReturnType<typeof Bun.spawn>;
  let cdp: CDPClient;
  let baseUrl = "";

  beforeAll(async () => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (
          url.pathname === "/data/legacies.json" ||
          url.pathname === "/api/legacies" ||
          url.pathname === "/data/legacies-map.json" ||
          url.pathname === "/api/legacies-map"
        ) {
          return new Response(JSON.stringify(FIXTURE_DATA), {
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url.pathname === "/data/legacies-descriptions.json" ||
          url.pathname === "/api/legacies-descriptions"
        ) {
          return new Response(
            JSON.stringify({
              meta: { fetchedAt: FIXTURE_DATA.meta.fetchedAt },
              descriptions: Object.fromEntries(
                FIXTURE_DATA.records.map((r) => [String(r.id), r.description]),
              ),
            }),
            { headers: { "content-type": "application/json" } },
          );
        }
        if (url.pathname === "/api/config") {
          return new Response("{}", { headers: { "content-type": "application/json" } });
        }
        if (url.pathname === "/test-photo.svg") {
          return new Response(FIXTURE_PHOTO_SVG, {
            headers: { "content-type": "image/svg+xml" },
          });
        }
        const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
        const filePath = path.resolve(PUBLIC_DIR, rel);
        if (!filePath.startsWith(PUBLIC_DIR)) return new Response("Forbidden", { status: 403 });
        const file = Bun.file(filePath);
        return new Response(file);
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    chromeProc = Bun.spawn(
      [
        chromePath!,
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--remote-debugging-port=0",
        "about:blank",
      ],
      { stderr: "pipe" },
    );

    const reader = chromeProc.stderr.getReader();
    let stderrBuf = "";
    let port = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      stderrBuf += new TextDecoder().decode(value);
      const m = stderrBuf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        port = m[1];
        break;
      }
    }
    reader.releaseLock();

    const targets = (await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget) throw new Error("No page target found in headless Chrome");

    cdp = await CDPClient.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
  });

  afterAll(() => {
    cdp?.close();
    chromeProc?.kill();
    server?.stop(true);
  });

  async function openDesktopDossier() {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: `${baseUrl}/?id=1755` });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden') && document.querySelector('.record-img-wrap.is-loaded')`,
    );
    await Bun.sleep(280);
  }

  it("meets >= 24x24px target sizes and keeps #dossier-handle 8px wide with photo flush", async () => {
    await openDesktopDossier();

    const metrics = await cdp.eval(`(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      return {
        dossier: rect(document.getElementById('dossier')),
        handle: rect(document.getElementById('dossier-handle')),
        expand: rect(document.getElementById('dossier-expand')),
        close: rect(document.getElementById('dossier-close')),
        ledgerToggle: rect(document.getElementById('ledger-toggle')),
        imgWrap: rect(document.querySelector('.record-img-wrap')),
        scrollClientWidth: document.querySelector('.dossier-scroll').clientWidth,
      };
    })()`);

    expect(metrics.expand.width).toBeGreaterThanOrEqual(24);
    expect(metrics.expand.height).toBeGreaterThanOrEqual(24);
    expect(Math.round(metrics.expand.width)).toBe(28);
    expect(Math.round(metrics.expand.height)).toBe(28);

    expect(metrics.close.width).toBeGreaterThanOrEqual(24);
    expect(metrics.close.height).toBeGreaterThanOrEqual(24);
    expect(Math.round(metrics.close.width)).toBe(28);
    expect(Math.round(metrics.close.height)).toBe(28);

    expect(metrics.ledgerToggle.width).toBeGreaterThanOrEqual(24);
    expect(metrics.ledgerToggle.height).toBeGreaterThanOrEqual(24);

    // Handle remains 8px wide and photo stays flush with the dossier panel edge
    expect(Math.round(metrics.handle.width)).toBe(8);
    expect(Math.abs(metrics.imgWrap.left - metrics.dossier.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.imgWrap.width - metrics.scrollClientWidth)).toBeLessThanOrEqual(1);
  });

  it("expands and restores #dossier width and ARIA state on single-pointer clicks", async () => {
    await openDesktopDossier();

    const initial = await cdp.eval(`(() => ({
      width: Math.round(document.getElementById('dossier').getBoundingClientRect().width),
      expanded: document.getElementById('dossier-expand').getAttribute('aria-expanded'),
      label: document.getElementById('dossier-expand').getAttribute('aria-label'),
      valuenow: document.getElementById('dossier-handle').getAttribute('aria-valuenow'),
    }))()`);
    expect(initial).toEqual({
      width: 370,
      expanded: "false",
      label: "Expand details panel",
      valuenow: "370",
    });

    await cdp.click("#dossier-expand");
    await cdp.waitFor(`Math.round(document.getElementById('dossier').getBoundingClientRect().width) === 560`);

    const expanded = await cdp.eval(`(() => ({
      width: Math.round(document.getElementById('dossier').getBoundingClientRect().width),
      expanded: document.getElementById('dossier-expand').getAttribute('aria-expanded'),
      label: document.getElementById('dossier-expand').getAttribute('aria-label'),
      valuenow: document.getElementById('dossier-handle').getAttribute('aria-valuenow'),
      offset: document.getElementById('workspace').style.getPropertyValue('--dossier-offset'),
    }))()`);
    expect(expanded).toEqual({
      width: 560,
      expanded: "true",
      label: "Restore details panel",
      valuenow: "560",
      offset: "560px",
    });

    await cdp.click("#dossier-expand");
    await cdp.waitFor(`Math.round(document.getElementById('dossier').getBoundingClientRect().width) === 370`);

    const restored = await cdp.eval(`(() => ({
      width: Math.round(document.getElementById('dossier').getBoundingClientRect().width),
      expanded: document.getElementById('dossier-expand').getAttribute('aria-expanded'),
      label: document.getElementById('dossier-expand').getAttribute('aria-label'),
      valuenow: document.getElementById('dossier-handle').getAttribute('aria-valuenow'),
      offset: document.getElementById('workspace').style.getPropertyValue('--dossier-offset'),
    }))()`);
    expect(restored).toEqual({
      width: 370,
      expanded: "false",
      label: "Expand details panel",
      valuenow: "370",
      offset: "370px",
    });
  });

  it("restores default width when #dossier-expand is clicked after manually dragging wider", async () => {
    await openDesktopDossier();

    // Drag the left handle 150px to the left -> ~520px wide
    await cdp.drag("#dossier-handle", -150);
    await Bun.sleep(60);

    const afterDrag = await cdp.eval(`(() => ({
      width: Math.round(document.getElementById('dossier').getBoundingClientRect().width),
      expanded: document.getElementById('dossier-expand').getAttribute('aria-expanded'),
      valuenow: Number(document.getElementById('dossier-handle').getAttribute('aria-valuenow')),
    }))()`);
    expect(afterDrag.width).toBeGreaterThanOrEqual(500);
    expect(afterDrag.expanded).toBe("true");
    expect(afterDrag.valuenow).toBe(afterDrag.width);

    // Clicking the expand toggle while expanded restores to default 370px
    await cdp.click("#dossier-expand");
    await Bun.sleep(300);

    const afterRestore = await cdp.eval(`(() => ({
      width: Math.round(document.getElementById('dossier').getBoundingClientRect().width),
      expanded: document.getElementById('dossier-expand').getAttribute('aria-expanded'),
      valuenow: document.getElementById('dossier-handle').getAttribute('aria-valuenow'),
    }))()`);
    expect(afterRestore).toEqual({
      width: 370,
      expanded: "false",
      valuenow: "370",
    });
  });

  it("preserves keyboard resizing on #dossier-handle", async () => {
    await openDesktopDossier();

    await cdp.eval(`document.getElementById('dossier-handle').focus()`);
    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft" });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft" });
    await Bun.sleep(280);

    const afterArrow = await cdp.eval(`Number(document.getElementById('dossier-handle').getAttribute('aria-valuenow'))`);
    expect(afterArrow).toBe(386);

    await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home" });
    await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home" });
    await Bun.sleep(280);

    const atMax = await cdp.eval(`(() => ({
      valuenow: Number(document.getElementById('dossier-handle').getAttribute('aria-valuenow')),
      expanded: document.getElementById('dossier-expand').getAttribute('aria-expanded'),
    }))()`);
    expect(atMax).toEqual({ valuenow: 640, expanded: "true" });
  });

  it("hides #dossier-expand on mobile and keeps .dossier-grabber working", async () => {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send("Page.navigate", { url: `${baseUrl}/?id=1755` });
    await cdp.waitFor(
      `document.querySelector('#dossier') && !document.querySelector('#dossier').classList.contains('is-hidden')`,
    );
    await Bun.sleep(320);

    const mobileState = await cdp.eval(`(() => {
      const expandStyle = getComputedStyle(document.getElementById('dossier-expand'));
      const closeRect = document.getElementById('dossier-close').getBoundingClientRect();
      const grabberStyle = getComputedStyle(document.getElementById('dossier-grabber'));
      return {
        expandDisplay: expandStyle.display,
        closeW: Math.round(closeRect.width),
        closeH: Math.round(closeRect.height),
        grabberDisplay: grabberStyle.display,
      };
    })()`);

    expect(mobileState.expandDisplay).toBe("none");
    expect(mobileState.closeW).toBeGreaterThanOrEqual(40);
    expect(mobileState.closeH).toBeGreaterThanOrEqual(40);
    expect(mobileState.grabberDisplay).toBe("flex");

    await cdp.click("#dossier-grabber");
    await Bun.sleep(100);
    const expandedSheet = await cdp.eval(`(() => ({
      hasExpandedClass: document.getElementById('dossier').classList.contains('is-expanded'),
      grabberExpanded: document.getElementById('dossier-grabber').getAttribute('aria-expanded'),
    }))()`);
    expect(expandedSheet).toEqual({ hasExpandedClass: true, grabberExpanded: "true" });
  });
});
