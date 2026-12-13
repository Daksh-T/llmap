import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  applySearchShortcutHint,
  getSearchShortcutHint,
  handleGlobalSearchShortcut,
  isApplePlatform,
  isSearchShortcut,
} from "../public/js/search-shortcut.js";

function makeKeyEvent(overrides: Partial<{
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
}> = {}) {
  let prevented = false;
  return {
    key: overrides.key ?? "k",
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    altKey: overrides.altKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    target: overrides.target ?? { tagName: "BODY", isContentEditable: false },
    preventDefault() {
      prevented = true;
    },
    get defaultPrevented() {
      return prevented;
    },
  };
}

function isTypingTargetMock(target: { tagName?: string; isContentEditable?: boolean } | null) {
  if (!target) return false;
  return Boolean(target.isContentEditable) || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(target.tagName ?? "");
}

function makeFakeElement() {
  const attrs = new Map<string, string>();
  return {
    textContent: "",
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
  };
}

describe("global search shortcut (WCAG 2.2 SC 2.1.4)", () => {
  it("ignores unmodified '/' so character keys never steal focus or open search", () => {
    let focused = 0;
    let openedSheet = 0;
    const event = makeKeyEvent({ key: "/" });

    const handled = handleGlobalSearchShortcut(event, {
      hasOpenDialog: false,
      isTypingTarget: isTypingTargetMock,
      isMobile: () => false,
      openSearchSheet: () => { openedSheet++; },
      focusSearchInput: () => { focused++; },
    });

    expect(handled).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(focused).toBe(0);
    expect(openedSheet).toBe(0);
    expect(isSearchShortcut(event)).toBe(false);
  });

  it("ignores unmodified 'k' and other character keys", () => {
    expect(isSearchShortcut(makeKeyEvent({ key: "k" }))).toBe(false);
    expect(isSearchShortcut(makeKeyEvent({ key: "K" }))).toBe(false);
    expect(isSearchShortcut(makeKeyEvent({ key: "/" }))).toBe(false);
  });

  it("focuses #search-input on desktop for Ctrl+K and Meta+K", () => {
    for (const combo of [
      { key: "k", ctrlKey: true },
      { key: "K", ctrlKey: true },
      { key: "k", metaKey: true },
      { key: "K", metaKey: true },
    ]) {
      let focused = 0;
      let openedSheet = 0;
      const event = makeKeyEvent(combo);

      const handled = handleGlobalSearchShortcut(event, {
        hasOpenDialog: false,
        isTypingTarget: isTypingTargetMock,
        isMobile: () => false,
        openSearchSheet: () => { openedSheet++; },
        focusSearchInput: () => { focused++; },
      });

      expect(handled).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(focused).toBe(1);
      expect(openedSheet).toBe(0);
    }
  });

  it("opens #search-sheet on mobile for Ctrl+K and Meta+K", () => {
    for (const combo of [
      { key: "k", ctrlKey: true },
      { key: "k", metaKey: true },
    ]) {
      let focused = 0;
      let openedSheet = 0;
      const event = makeKeyEvent(combo);

      const handled = handleGlobalSearchShortcut(event, {
        hasOpenDialog: false,
        isTypingTarget: isTypingTargetMock,
        isMobile: () => true,
        openSearchSheet: () => { openedSheet++; },
        focusSearchInput: () => { focused++; },
      });

      expect(handled).toBe(true);
      expect(event.defaultPrevented).toBe(true);
      expect(openedSheet).toBe(1);
      expect(focused).toBe(0);
    }
  });

  it("does not trigger when altKey or shiftKey is pressed", () => {
    for (const combo of [
      { key: "k", ctrlKey: true, shiftKey: true },
      { key: "k", ctrlKey: true, altKey: true },
      { key: "k", metaKey: true, shiftKey: true },
      { key: "k", metaKey: true, altKey: true },
      { key: "k", ctrlKey: true, altKey: true, shiftKey: true },
    ]) {
      let focused = 0;
      let openedSheet = 0;
      const event = makeKeyEvent(combo);

      const handled = handleGlobalSearchShortcut(event, {
        hasOpenDialog: false,
        isTypingTarget: isTypingTargetMock,
        isMobile: () => false,
        openSearchSheet: () => { openedSheet++; },
        focusSearchInput: () => { focused++; },
      });

      expect(handled).toBe(false);
      expect(event.defaultPrevented).toBe(false);
      expect(focused).toBe(0);
      expect(openedSheet).toBe(0);
    }
  });

  it("does not trigger inside typing targets", () => {
    for (const target of [
      { tagName: "INPUT" },
      { tagName: "TEXTAREA" },
      { tagName: "SELECT" },
      { tagName: "BUTTON" },
      { tagName: "A" },
      { tagName: "DIV", isContentEditable: true },
    ]) {
      let focused = 0;
      let openedSheet = 0;
      const event = makeKeyEvent({ key: "k", ctrlKey: true, target });

      const handled = handleGlobalSearchShortcut(event, {
        hasOpenDialog: false,
        isTypingTarget: isTypingTargetMock,
        isMobile: () => false,
        openSearchSheet: () => { openedSheet++; },
        focusSearchInput: () => { focused++; },
      });

      expect(handled).toBe(false);
      expect(event.defaultPrevented).toBe(false);
      expect(focused).toBe(0);
      expect(openedSheet).toBe(0);
    }
  });

  it("does not trigger when a dialog is open", () => {
    let focused = 0;
    let openedSheet = 0;
    const event = makeKeyEvent({ key: "k", metaKey: true });

    const handled = handleGlobalSearchShortcut(event, {
      hasOpenDialog: true,
      isTypingTarget: isTypingTargetMock,
      isMobile: () => false,
      openSearchSheet: () => { openedSheet++; },
      focusSearchInput: () => { focused++; },
    });

    expect(handled).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    expect(focused).toBe(0);
    expect(openedSheet).toBe(0);
  });
});

describe("platform-aware search shortcut hint", () => {
  it("detects Apple platforms via userAgentData.platform, platform, and userAgent fallbacks", () => {
    expect(isApplePlatform({ userAgentData: { platform: "macOS" }, platform: "Win32" })).toBe(true);
    expect(isApplePlatform({ userAgentData: { platform: "Windows" }, platform: "MacIntel" })).toBe(false);
    expect(isApplePlatform({ platform: "MacIntel" })).toBe(true);
    expect(isApplePlatform({ platform: "iPhone" })).toBe(true);
    expect(isApplePlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })).toBe(true);
    expect(isApplePlatform({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe(false);
    expect(isApplePlatform({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe(false);
  });

  it("formats ⌘K on macOS and Ctrl + K on non-macOS platforms", () => {
    const macHint = getSearchShortcutHint({ userAgentData: { platform: "macOS" } });
    expect(macHint.isApple).toBe(true);
    expect(macHint.label).toBe("⌘K");
    expect(macHint.ariaKeyshortcuts).toBe("Control+K Meta+K");

    const winHint = getSearchShortcutHint({ userAgentData: { platform: "Windows" } });
    expect(winHint.isApple).toBe(false);
    expect(winHint.label).toBe("Ctrl + K");
    expect(winHint.ariaKeyshortcuts).toBe("Control+K Meta+K");
  });

  it("applies hint text, aria-keyshortcuts, and title to search elements", () => {
    const hintEl = makeFakeElement();
    const searchInput = makeFakeElement();
    const mobileSearchBtn = makeFakeElement();

    applySearchShortcutHint(
      { hintEl, searchInput, mobileSearchBtn },
      { userAgentData: { platform: "macOS" } },
    );
    expect(hintEl.textContent).toBe("⌘K");
    expect(searchInput.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(mobileSearchBtn.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(mobileSearchBtn.getAttribute("title")).toBe("Search (⌘K)");

    applySearchShortcutHint(
      { hintEl, searchInput, mobileSearchBtn },
      { platform: "Linux x86_64" },
    );
    expect(hintEl.textContent).toBe("Ctrl + K");
    expect(searchInput.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(mobileSearchBtn.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(mobileSearchBtn.getAttribute("title")).toBe("Search (Ctrl + K)");
  });

  it("wires aria-keyshortcuts and shortcut hint markup in public/index.html and public/app.js", () => {
    const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

    expect(html).toContain('id="search-shortcut-hint"');
    expect(html).toMatch(/id="search-input"[\s\S]*?aria-keyshortcuts="Control\+K Meta\+K"/);
    expect(html).toMatch(/id="mobile-search-btn"[\s\S]*?aria-keyshortcuts="Control\+K Meta\+K"/);
    expect(appJs).not.toContain('event.key === "/"');
    expect(appJs).toContain("handleGlobalSearchShortcut");
    expect(appJs).toContain("applySearchShortcutHint");
  });
});
