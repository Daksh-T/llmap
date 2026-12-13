/* ─────────────────────────────────────────────────────────
   Record search index and structural diffing

   Search haystacks are computed lazily on first search and stored in a
   WeakMap so record objects from /data/legacies.json and /api/legacies
   remain unmutated. Background refreshes compare live and snapshot record
   arrays structurally instead of serializing full JSON payloads.
   ───────────────────────────────────────────────────────── */

const haystackCache = new WeakMap();

export function buildHaystack(r) {
  const cached = haystackCache.get(r);
  if (cached && cached.desc === r.description) return cached.hay;
  const hay = [
    r.title,
    r.description,
    r.place,
    r.label,
    r.spatial,
    ...(r.types || []),
    ...(r.contexts || []),
    ...(r.periods || []),
    ...(r.people || []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  haystackCache.set(r, { desc: r.description, hay });
  return hay;
}

export function invalidateHaystack(r) {
  return haystackCache.delete(r);
}

export function hasCachedHaystack(r) {
  return haystackCache.has(r);
}

function arraysEqual(a, b) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function recordEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  const len = keysA.length;
  if (len !== keysB.length) return false;

  for (let i = 0; i < len; i++) {
    const key = keysA[i];
    if (key !== keysB[i] && !Object.hasOwn(b, key)) return false;
    const va = a[key];
    const vb = b[key];
    if (va === vb) continue;
    if (Array.isArray(va) && Array.isArray(vb)) {
      if (!arraysEqual(va, vb)) return false;
      continue;
    }
    return false;
  }
  return true;
}

export function recordsEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!recordEqual(a[i], b[i])) return false;
  }
  return true;
}
