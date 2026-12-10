/* ─────────────────────────────────────────────────────────
   Marker layout

   Where every memorial is drawn, as a continuous function of zoom. Nothing
   here regroups when the zoom changes: stacks and campuses are fixed by real
   distance, so markers glide and grow rather than swap form.

   - A stack is memorials on effectively the same spot. It is drawn as one
     marker with a ring, and taps cycle through it.
   - A campus is the stacks of one town or grounds. Zoomed out, a campus
     keeps its true shape but stops shrinking at a legible footprint that
     grows with its count. Zoomed in past that point, it is simply the map.
   ───────────────────────────────────────────────────────── */

// Distances are in "screen degrees" (see stackDistance): about 14m and 2km
// at the latitudes of this collection.
export const SAME_SPOT = 0.00015;
export const SAME_CAMPUS = 0.02;

const EARTH_CIRCUMFERENCE = 40075016.686;
const toRad = (d) => (d * Math.PI) / 180;

// Distance in screen terms (longitude degrees): in Mercator a degree of
// latitude spans 1/cos(lat) more pixels than a degree of longitude
export function stackDistance(a, b) {
  const latA = Number(a.lat), latB = Number(b.lat);
  const cos = Math.cos(toRad((latA + latB) / 2));
  return Math.max(Math.abs(latA - latB) / cos, Math.abs(Number(a.lng) - Number(b.lng)));
}

/*
 * The index order: the leaf order of a single-linkage tree over stackDistance.
 * Stacks and campuses are clusters of that tree, so each is one unbroken run
 * of the list, and stepping through a stack walks down it.
 */
export function proximityOrder(records) {
  const n = records.length;
  if (n < 3) return records.slice();
  // Prim's minimum spanning tree; its edges, shortest first, build the tree
  const inTree = new Uint8Array(n);
  const best = new Float64Array(n).fill(Infinity);
  const from = new Int32Array(n).fill(-1);
  const edges = [];
  best[0] = 0;
  for (let k = 0; k < n; k++) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!inTree[i] && (u < 0 || best[i] < best[u])) u = i;
    inTree[u] = 1;
    if (from[u] >= 0) edges.push([best[u], from[u], u]);
    for (let v = 0; v < n; v++) {
      if (inTree[v]) continue;
      const d = stackDistance(records[u], records[v]);
      if (d < best[v]) { best[v] = d; from[v] = u; }
    }
  }
  edges.sort((x, y) => x[0] - y[0]);

  const parent = records.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const runs = records.map((_, i) => [i]);
  const gap = (i, j) => stackDistance(records[i], records[j]);
  for (const [, u, v] of edges) {
    const ru = find(u), rv = find(v);
    let left = runs[ru], right = runs[rv];
    // Of the ways to join the two runs, keep the one whose seam is shortest
    if (gap(left[0], right[0]) < gap(left[left.length - 1], right[0])) left = left.reverse();
    if (gap(left[left.length - 1], right[right.length - 1]) < gap(left[left.length - 1], right[0])) right = right.reverse();
    parent[rv] = ru;
    runs[ru] = left.concat(right);
    runs[rv] = null;
  }
  return runs[find(0)].map((i) => records[i]);
}

// Single-linkage groups at `threshold`, each in the order of `items`
export function groupByDistance(items, threshold, position = (x) => x) {
  const groups = [];
  const assigned = new Set();
  for (const item of items) {
    if (assigned.has(item)) continue;
    const group = [item];
    assigned.add(item);
    for (let gi = 0; gi < group.length; gi++) {
      const member = position(group[gi]);
      for (const other of items) {
        if (assigned.has(other)) continue;
        if (stackDistance(member, position(other)) < threshold) {
          group.push(other);
          assigned.add(other);
        }
      }
    }
    groups.push(group);
  }
  const index = new Map(items.map((x, i) => [x, i]));
  for (const group of groups) group.sort((x, y) => index.get(x) - index.get(y));
  return groups;
}

const centroid = (points) => {
  let lat = 0, lng = 0;
  for (const p of points) { lat += Number(p.lat); lng += Number(p.lng); }
  return { lat: lat / points.length, lng: lng / points.length };
};

// Screen pixels per metre at a zoom and latitude (512px tiles)
export const pxPerMetre = (zoom, lat) => (512 * 2 ** zoom) / (EARTH_CIRCUMFERENCE * Math.cos(toRad(lat)));

// The smallest a campus is drawn: its radius in pixels, by memorial count
export const campusFootprint = (count) => (count > 1 ? 3 + 2.6 * Math.sqrt(count) : 0);

function metresBetween(a, b) {
  const cos = Math.cos(toRad(a.lat));
  return Math.hypot((b.lng - a.lng) * 111320 * cos, (b.lat - a.lat) * 110574);
}

/**
 * Stacks (arrays of records, in `records` order) and, for each, its point
 * and campus. `records` should already be in proximityOrder.
 */
export function buildLayout(records) {
  const stacks = groupByDistance(records, SAME_SPOT).map((members) => ({ members, ...centroid(members) }));
  for (const group of groupByDistance(stacks, SAME_CAMPUS)) {
    const count = group.reduce((n, s) => n + s.members.length, 0);
    const centre = centroid(group.flatMap((s) => s.members));
    const extent = Math.max(...group.map((s) => metresBetween(centre, s)));
    const campus = {
      ...centre,
      // Below this many pixels per metre the campus stops shrinking
      minScale: extent > 0 ? campusFootprint(count) / extent : 0,
    };
    for (const s of group) s.campus = campus;
  }
  return stacks;
}

/**
 * How much a stack's offset from its campus centre is enlarged at a zoom:
 * 1 once the campus is drawn at its true size, more when zoomed out.
 * Continuous in zoom.
 */
export function magnification(stack, zoom) {
  const { campus } = stack;
  if (!campus?.minScale) return 1;
  return Math.max(1, campus.minScale / pxPerMetre(zoom, campus.lat));
}

// Where a stack is drawn at a zoom, as a map coordinate
export function stackDisplayPosition(stack, zoom, out) {
  const f = magnification(stack, zoom);
  const c = stack.campus ?? stack;
  const lat = c.lat + (stack.lat - c.lat) * f;
  const lng = c.lng + (stack.lng - c.lng) * f;
  if (out) {
    out.lat = lat;
    out.lng = lng;
    return out;
  }
  return { lat, lng };
}

// Marker size relative to its full size, easing from 0.45 (national) to 1
export function markerScale(zoom) {
  const t = Math.min(1, Math.max(0, (zoom - 4) / 9));
  return 0.45 + 0.55 * t * t * (3 - 2 * t);
}
