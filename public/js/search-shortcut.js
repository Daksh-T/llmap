/**
 * Platform-aware global search shortcut helpers (WCAG 2.2 SC 2.1.4).
 *
 * Requires a non-printable modifier key (Ctrl+K or Meta+K) rather than an
 * unmodified character key so speech-input and keyboard users are not
 * interrupted when typing or dictating single characters.
 */

export function isApplePlatform(nav = globalThis.navigator) {
  const platform = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "";
  return /mac|iphone|ipad|ipod|ios/i.test(platform);
}

export function getSearchShortcutHint(nav = globalThis.navigator) {
  const isApple = isApplePlatform(nav);
  return {
    isApple,
    label: isApple ? "⌘K" : "Ctrl + K",
    ariaKeyshortcuts: "Control+K Meta+K",
  };
}

export function isSearchShortcut(event) {
  return (
    Boolean(event) &&
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    typeof event.key === "string" &&
    event.key.toLowerCase() === "k"
  );
}

export function handleGlobalSearchShortcut(
  event,
  { hasOpenDialog, isTypingTarget, isMobile, openSearchSheet, focusSearchInput },
) {
  if (hasOpenDialog) return false;
  if (!isSearchShortcut(event)) return false;
  if (isTypingTarget(event.target)) return false;

  event.preventDefault();
  if (isMobile()) openSearchSheet();
  else focusSearchInput();
  return true;
}

export function applySearchShortcutHint(
  { hintEl, searchInput, mobileSearchBtn },
  nav = globalThis.navigator,
) {
  const hint = getSearchShortcutHint(nav);
  if (hintEl) hintEl.textContent = hint.label;
  if (searchInput) searchInput.setAttribute("aria-keyshortcuts", hint.ariaKeyshortcuts);
  if (mobileSearchBtn) {
    mobileSearchBtn.setAttribute("aria-keyshortcuts", hint.ariaKeyshortcuts);
    mobileSearchBtn.setAttribute("title", `Search (${hint.label})`);
  }
  return hint;
}
