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
const DEG_TO_RAD = Math.PI / 180;
const toRad = (d) => d * DEG_TO_RAD;

function coordDistance(latA, lngA, latB, lngB) {
  const cos = Math.cos(((latA + latB) * 0.5) * DEG_TO_RAD);
  return Math.max(Math.abs(latA - latB) / cos, Math.abs(lngA - lngB));
}

// Distance in screen terms (longitude degrees): in Mercator a degree of
// latitude spans 1/cos(lat) more pixels than a degree of longitude
export function stackDistance(a, b) {
  return coordDistance(Number(a.lat), Number(a.lng), Number(b.lat), Number(b.lng));
}

// Admissible lower bound on coordDistance from (latA, lngA) to any point in [minLat..maxLat] x [minLng..maxLng]
function boxLowerBound(latA, lngA, minLat, maxLat, minLng, maxLng, bestD) {
  let dLng = 0;
  if (lngA < minLng) dLng = minLng - lngA;
  else if (lngA > maxLng) dLng = lngA - maxLng;
  if (dLng >= bestD) return dLng;

  let dLat = 0;
  if (latA < minLat) dLat = minLat - latA;
  else if (latA > maxLat) dLat = latA - maxLat;

  if (dLat > 0) {
    const midMin = (latA + minLat) * 0.5;
    const midMax = (latA + maxLat) * 0.5;
    if (midMin > -90 && midMax < 90) {
      if (dLat >= bestD) return dLat;
      const maxCos = midMin <= 0 && midMax >= 0 ? 1 : Math.cos((midMin > 0 ? midMin : midMax) * DEG_TO_RAD);
      const latLb = dLat / maxCos;
      return latLb > dLng ? latLb : dLng;
    }
  }
  return dLng;
}

// Admissible lower bound on coordDistance between any point in box Q and any point in box R
function boxBoxLowerBound(qMinLat, qMaxLat, qMinLng, qMaxLng, rMinLat, rMaxLat, rMinLng, rMaxLng, bestD) {
  let dLng = 0;
  if (qMaxLng < rMinLng) dLng = rMinLng - qMaxLng;
  else if (rMaxLng < qMinLng) dLng = qMinLng - rMaxLng;
  if (dLng >= bestD) return dLng;

  let dLat = 0;
  if (qMaxLat < rMinLat) dLat = rMinLat - qMaxLat;
  else if (rMaxLat < qMinLat) dLat = qMinLat - rMaxLat;

  if (dLat > 0) {
    const midMin = (qMinLat + rMinLat) * 0.5;
    const midMax = (qMaxLat + rMaxLat) * 0.5;
    if (midMin > -90 && midMax < 90) {
      if (dLat >= bestD) return dLat;
      const maxCos = midMin <= 0 && midMax >= 0 ? 1 : Math.cos((midMin > 0 ? midMin : midMax) * DEG_TO_RAD);
      const latLb = dLat / maxCos;
      return latLb > dLng ? latLb : dLng;
    }
  }
  return dLng;
}

// 3-way quickselect partitioning pts[start..end) around index k by coords[pts[i]]
function nthElement(pts, start, end, k, coords) {
  let lo = start;
  let hi = end - 1;
  while (lo < hi) {
    const pivot = coords[pts[(lo + hi) >> 1]];
    let lt = lo;
    let i = lo;
    let gt = hi;
    while (i <= gt) {
      const v = coords[pts[i]];
      if (v < pivot) {
        const t = pts[lt]; pts[lt] = pts[i]; pts[i] = t;
        lt++;
        i++;
      } else if (v > pivot) {
        const t = pts[i]; pts[i] = pts[gt]; pts[gt] = t;
        gt--;
      } else {
        i++;
      }
    }
    if (k < lt) hi = lt - 1;
    else if (k > gt) lo = gt + 1;
    else return;
  }
}

const KD_LEAF_SIZE = 8;

function buildKdTree(pts, m, lats, lngs) {
  const maxNodes = Math.max(1, 2 * m);
  const nodeStart = new Int32Array(maxNodes);
  const nodeEnd = new Int32Array(maxNodes);
  const nodeLeft = new Int32Array(maxNodes).fill(-1);
  const nodeRight = new Int32Array(maxNodes).fill(-1);
  const nodeMinLat = new Float64Array(maxNodes);
  const nodeMaxLat = new Float64Array(maxNodes);
  const nodeMinLng = new Float64Array(maxNodes);
  const nodeMaxLng = new Float64Array(maxNodes);
  let nodeCount = 0;

  function build(start, end) {
    const id = nodeCount++;
    nodeStart[id] = start;
    nodeEnd[id] = end;

    let minLat = Infinity, maxLat = -Infinity;
    let minLng = Infinity, maxLng = -Infinity;
    for (let i = start; i < end; i++) {
      const p = pts[i];
      const lat = lats[p];
      const lng = lngs[p];
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
    }
    nodeMinLat[id] = minLat;
    nodeMaxLat[id] = maxLat;
    nodeMinLng[id] = minLng;
    nodeMaxLng[id] = maxLng;

    if (end - start <= KD_LEAF_SIZE || (minLat === maxLat && minLng === maxLng)) {
      return id;
    }

    const mid = (start + end) >> 1;
    const midLat = (minLat + maxLat) * 0.5;
    const cos = midLat > -90 && midLat < 90 ? Math.cos(midLat * DEG_TO_RAD) : 1;
    const latSpan = (maxLat - minLat) / cos;
    const lngSpan = maxLng - minLng;
    nthElement(pts, start, end, mid, latSpan >= lngSpan ? lats : lngs);

    nodeLeft[id] = build(start, mid);
    nodeRight[id] = build(mid, end);
    return id;
  }

  build(0, m);
  return {
    nodeCount,
    nodeStart,
    nodeEnd,
    nodeLeft,
    nodeRight,
    nodeMinLat,
    nodeMaxLat,
    nodeMinLng,
    nodeMaxLng,
  };
}

/*
 * The index order: the leaf order of a single-linkage tree over stackDistance.
 * Stacks and campuses are clusters of that tree, so each is one unbroken run
 * of the list, and stepping through a stack walks down it.
 */
export function proximityOrder(records) {
  const n = records.length;
  if (n < 3) return records.slice();

  // Pre-parse coordinates once into typed arrays and isolate non-finite points
  const lats = new Float64Array(n);
  const lngs = new Float64Array(n);
  const valid = [];
  const invalid = [];
  for (let i = 0; i < n; i++) {
    const lat = Number(records[i].lat);
    const lng = Number(records[i].lng);
    lats[i] = lat;
    lngs[i] = lng;
    if (Number.isFinite(lat) && Number.isFinite(lng)) valid.push(i);
    else invalid.push(i);
  }

  const m = valid.length;
  if (m < 3) {
    if (invalid.length === 0) return records.slice();
    const out = new Array(n);
    let k = 0;
    for (let i = 0; i < m; i++) out[k++] = records[valid[i]];
    for (let i = 0; i < invalid.length; i++) out[k++] = records[invalid[i]];
    return out;
  }

  // Exact single-linkage MST via 2D k-d tree + Boruvka rounds
  const pts = Int32Array.from(valid);
  const tree = buildKdTree(pts, m, lats, lngs);
  const {
    nodeCount,
    nodeStart,
    nodeEnd,
    nodeLeft,
    nodeRight,
    nodeMinLat,
    nodeMaxLat,
    nodeMinLng,
    nodeMaxLng,
  } = tree;
  const nodeComp = new Int32Array(nodeCount);

  const ufParent = new Int32Array(n);
  const ufRoot = new Int32Array(n);
  const ufRank = new Uint8Array(n);
  for (let i = 0; i < m; i++) ufParent[valid[i]] = valid[i];

  const findUf = (i) => {
    let r = i;
    while (ufParent[r] !== r) r = ufParent[r];
    while (ufParent[i] !== r) {
      const next = ufParent[i];
      ufParent[i] = r;
      i = next;
    }
    return r;
  };

  const compBestDist = new Float64Array(n);
  const compBestU = new Int32Array(n);
  const compBestV = new Int32Array(n);
  const compSize = new Int32Array(n);
  const activeComps = new Int32Array(m);
  const qStack = new Int32Array(256);
  const rStack = new Int32Array(256);
  const lbStack = new Float64Array(256);
  const walkStack = new Int32Array(128);

  const edges = [];
  const roundEdges = [];
  let components = m;

  while (components > 1) {
    let activeCount = 0;
    for (let i = 0; i < m; i++) {
      const p = valid[i];
      const r = findUf(p);
      ufRoot[p] = r;
      if (r === p) {
        compBestDist[p] = Infinity;
        compBestU[p] = -1;
        compBestV[p] = -1;
        compSize[p] = 0;
        activeComps[activeCount++] = p;
      }
    }
    for (let i = 0; i < m; i++) compSize[ufRoot[valid[i]]]++;

    let skipComp = -1;
    if (components === 2) {
      const c0 = activeComps[0];
      const c1 = activeComps[1];
      skipComp = compSize[c0] >= compSize[c1] ? c0 : c1;
    }

    // Bottom-up component homogeneity labels for O(1) subtree pruning
    for (let id = nodeCount - 1; id >= 0; id--) {
      const left = nodeLeft[id];
      if (left < 0) {
        const s = nodeStart[id];
        const e = nodeEnd[id];
        const c = ufRoot[pts[s]];
        let same = true;
        for (let i = s + 1; i < e; i++) {
          if (ufRoot[pts[i]] !== c) {
            same = false;
            break;
          }
        }
        nodeComp[id] = same ? c : -1;
      } else {
        const cl = nodeComp[left];
        nodeComp[id] = cl >= 0 && cl === nodeComp[nodeRight[id]] ? cl : -1;
      }
    }

    // Walk k-d tree top-down to visit maximal homogeneous subtrees (dual-tree) and mixed leaves (single-point)
    let wsp = 0;
    walkStack[wsp++] = 0;

    while (wsp > 0) {
      const rootQ = walkStack[--wsp];
      const qComp = nodeComp[rootQ];

      if (qComp >= 0) {
        if (qComp === skipComp) continue;
        let bestD = compBestDist[qComp];
        if (bestD === 0) continue;
        let bestU = compBestU[qComp];
        let bestV = compBestV[qComp];

        let sp = 0;
        qStack[sp] = rootQ;
        rStack[sp] = 0;
        lbStack[sp] = 0;
        sp++;

        while (sp > 0) {
          sp--;
          if (lbStack[sp] >= bestD) continue;
          const qn = qStack[sp];
          const rn = rStack[sp];
          if (nodeComp[rn] === qComp) continue;

          const qLeft = nodeLeft[qn];
          const rLeft = nodeLeft[rn];

          if (qLeft < 0 && rLeft < 0) {
            const qs = nodeStart[qn];
            const qe = nodeEnd[qn];
            const rs = nodeStart[rn];
            const re = nodeEnd[rn];
            for (let qi = qs; qi < qe; qi++) {
              const q = pts[qi];
              const qLat = lats[q];
              const qLng = lngs[q];
              const qLatInRange = qLat > -90 && qLat < 90;
              for (let ri = rs; ri < re; ri++) {
                const p = pts[ri];
                const pComp = ufRoot[p];
                if (pComp === qComp) continue;
                const dLng = Math.abs(qLng - lngs[p]);
                if (dLng >= bestD) continue;
                const pLat = lats[p];
                const dLat = Math.abs(qLat - pLat);
                if (qLatInRange && pLat > -90 && pLat < 90 && dLat >= bestD) continue;
                const cos = Math.cos(((qLat + pLat) * 0.5) * DEG_TO_RAD);
                const latScaled = dLat / cos;
                const d = latScaled > dLng ? latScaled : dLng;
                if (d < bestD) {
                  bestD = d;
                  bestU = q;
                  bestV = p;
                  if (d < compBestDist[pComp]) {
                    compBestDist[pComp] = d;
                    compBestU[pComp] = p;
                    compBestV[pComp] = q;
                  }
                  if (bestD === 0) {
                    sp = 0;
                    qi = qe;
                    break;
                  }
                }
              }
            }
          } else if (qLeft >= 0 && (rLeft < 0 || (nodeEnd[qn] - nodeStart[qn]) >= (nodeEnd[rn] - nodeStart[rn]))) {
            const qRight = nodeRight[qn];
            const rMinLat = nodeMinLat[rn], rMaxLat = nodeMaxLat[rn];
            const rMinLng = nodeMinLng[rn], rMaxLng = nodeMaxLng[rn];
            const lbL = boxBoxLowerBound(
              nodeMinLat[qLeft], nodeMaxLat[qLeft], nodeMinLng[qLeft], nodeMaxLng[qLeft],
              rMinLat, rMaxLat, rMinLng, rMaxLng, bestD,
            );
            const lbR = boxBoxLowerBound(
              nodeMinLat[qRight], nodeMaxLat[qRight], nodeMinLng[qRight], nodeMaxLng[qRight],
              rMinLat, rMaxLat, rMinLng, rMaxLng, bestD,
            );
            if (lbL <= lbR) {
              if (lbR < bestD) { qStack[sp] = qRight; rStack[sp] = rn; lbStack[sp] = lbR; sp++; }
              if (lbL < bestD) { qStack[sp] = qLeft; rStack[sp] = rn; lbStack[sp] = lbL; sp++; }
            } else {
              if (lbL < bestD) { qStack[sp] = qLeft; rStack[sp] = rn; lbStack[sp] = lbL; sp++; }
              if (lbR < bestD) { qStack[sp] = qRight; rStack[sp] = rn; lbStack[sp] = lbR; sp++; }
            }
          } else {
            const rRight = nodeRight[rn];
            const qMinLat = nodeMinLat[qn], qMaxLat = nodeMaxLat[qn];
            const qMinLng = nodeMinLng[qn], qMaxLng = nodeMaxLng[qn];
            const lbL = nodeComp[rLeft] === qComp
              ? Infinity
              : boxBoxLowerBound(
                  qMinLat, qMaxLat, qMinLng, qMaxLng,
                  nodeMinLat[rLeft], nodeMaxLat[rLeft], nodeMinLng[rLeft], nodeMaxLng[rLeft], bestD,
                );
            const lbR = nodeComp[rRight] === qComp
              ? Infinity
              : boxBoxLowerBound(
                  qMinLat, qMaxLat, qMinLng, qMaxLng,
                  nodeMinLat[rRight], nodeMaxLat[rRight], nodeMinLng[rRight], nodeMaxLng[rRight], bestD,
                );
            if (lbL <= lbR) {
              if (lbR < bestD) { qStack[sp] = qn; rStack[sp] = rRight; lbStack[sp] = lbR; sp++; }
              if (lbL < bestD) { qStack[sp] = qn; rStack[sp] = rLeft; lbStack[sp] = lbL; sp++; }
            } else {
              if (lbL < bestD) { qStack[sp] = qn; rStack[sp] = rLeft; lbStack[sp] = lbL; sp++; }
              if (lbR < bestD) { qStack[sp] = qn; rStack[sp] = rRight; lbStack[sp] = lbR; sp++; }
            }
          }
        }

        if (bestU >= 0 && bestD < compBestDist[qComp]) {
          compBestDist[qComp] = bestD;
          compBestU[qComp] = bestU;
          compBestV[qComp] = bestV;
        }
        continue;
      }

      const leftQ = nodeLeft[rootQ];
      if (leftQ >= 0) {
        walkStack[wsp++] = nodeRight[rootQ];
        walkStack[wsp++] = leftQ;
        continue;
      }

      // Mixed leaf: single-point k-d tree query for each point in the leaf
      const ls = nodeStart[rootQ];
      const le = nodeEnd[rootQ];
      for (let i = ls; i < le; i++) {
        const q = pts[i];
        const comp = ufRoot[q];
        if (comp === skipComp) continue;
        let bestD = compBestDist[comp];
        if (bestD === 0) continue;

        const qLat = lats[q];
        const qLng = lngs[q];
        const qLatInRange = qLat > -90 && qLat < 90;
        let bestU = compBestU[comp];
        let bestV = compBestV[comp];

        let sp = 0;
        rStack[sp] = 0;
        lbStack[sp] = 0;
        sp++;

        while (sp > 0) {
          sp--;
          const id = rStack[sp];
          if (lbStack[sp] >= bestD) continue;
          if (nodeComp[id] === comp) continue;

          const left = nodeLeft[id];
          if (left < 0) {
            const s = nodeStart[id];
            const e = nodeEnd[id];
            for (let j = s; j < e; j++) {
              const p = pts[j];
              const pComp = ufRoot[p];
              if (pComp === comp) continue;
              const dLng = Math.abs(qLng - lngs[p]);
              if (dLng >= bestD) continue;
              const pLat = lats[p];
              const dLat = Math.abs(qLat - pLat);
              if (qLatInRange && pLat > -90 && pLat < 90 && dLat >= bestD) continue;
              const cos = Math.cos(((qLat + pLat) * 0.5) * DEG_TO_RAD);
              const latScaled = dLat / cos;
              const d = latScaled > dLng ? latScaled : dLng;
              if (d < bestD) {
                bestD = d;
                bestU = q;
                bestV = p;
                if (d < compBestDist[pComp]) {
                  compBestDist[pComp] = d;
                  compBestU[pComp] = p;
                  compBestV[pComp] = q;
                }
                if (bestD === 0) {
                  sp = 0;
                  break;
                }
              }
            }
          } else {
            const right = nodeRight[id];
            const lbL = nodeComp[left] === comp
              ? Infinity
              : boxLowerBound(qLat, qLng, nodeMinLat[left], nodeMaxLat[left], nodeMinLng[left], nodeMaxLng[left], bestD);
            const lbR = nodeComp[right] === comp
              ? Infinity
              : boxLowerBound(qLat, qLng, nodeMinLat[right], nodeMaxLat[right], nodeMinLng[right], nodeMaxLng[right], bestD);

            if (lbL <= lbR) {
              if (lbR < bestD) { rStack[sp] = right; lbStack[sp] = lbR; sp++; }
              if (lbL < bestD) { rStack[sp] = left; lbStack[sp] = lbL; sp++; }
            } else {
              if (lbL < bestD) { rStack[sp] = left; lbStack[sp] = lbL; sp++; }
              if (lbR < bestD) { rStack[sp] = right; lbStack[sp] = lbR; sp++; }
            }
          }
        }

        if (bestU >= 0 && bestD < compBestDist[comp]) {
          compBestDist[comp] = bestD;
          compBestU[comp] = bestU;
          compBestV[comp] = bestV;
        }
      }
    }

    // Sort this round's candidate edges by weight so equal-weight merges stay exact
    roundEdges.length = 0;
    for (let i = 0; i < activeCount; i++) {
      const c = activeComps[i];
      if (compBestU[c] >= 0) roundEdges.push([compBestDist[c], compBestU[c], compBestV[c]]);
    }
    roundEdges.sort((x, y) => x[0] - y[0]);

    let merged = 0;
    for (let i = 0; i < roundEdges.length; i++) {
      const edge = roundEdges[i];
      let ru = findUf(edge[1]);
      let rv = findUf(edge[2]);
      if (ru === rv) continue;
      if (ufRank[ru] < ufRank[rv]) {
        const t = ru; ru = rv; rv = t;
      }
      ufParent[rv] = ru;
      if (ufRank[ru] === ufRank[rv]) ufRank[ru]++;
      edges.push(edge);
      components--;
      merged++;
    }
    if (merged === 0) break;
  }

  edges.sort((x, y) => {
    if (x[0] !== y[0]) return x[0] - y[0];
    const minX = x[1] < x[2] ? x[1] : x[2];
    const minY = y[1] < y[2] ? y[1] : y[2];
    if (minX !== minY) return minX - minY;
    const maxX = x[1] > x[2] ? x[1] : x[2];
    const maxY = y[1] > y[2] ? y[1] : y[2];
    return maxX - maxY;
  });

  // O(1) linked-list endpoint splicing with shortest-seam reversal
  const runParent = new Int32Array(n);
  const head = new Int32Array(n);
  const tail = new Int32Array(n);
  const nb0 = new Int32Array(n).fill(-1);
  const nb1 = new Int32Array(n).fill(-1);
  for (let i = 0; i < m; i++) {
    const p = valid[i];
    runParent[p] = p;
    head[p] = p;
    tail[p] = p;
  }

  const findRun = (i) => {
    let r = i;
    while (runParent[r] !== r) r = runParent[r];
    while (runParent[i] !== r) {
      const next = runParent[i];
      runParent[i] = r;
      i = next;
    }
    return r;
  };

  for (let e = 0; e < edges.length; e++) {
    const ru = findRun(edges[e][1]);
    const rv = findRun(edges[e][2]);
    if (ru === rv) continue;

    let lHead = head[ru], lTail = tail[ru];
    let rHead = head[rv], rTail = tail[rv];
    // Of the ways to join the two runs, keep the one whose seam is shortest
    if (coordDistance(lats[lHead], lngs[lHead], lats[rHead], lngs[rHead]) <
        coordDistance(lats[lTail], lngs[lTail], lats[rHead], lngs[rHead])) {
      const tmp = lHead; lHead = lTail; lTail = tmp;
    }
    if (coordDistance(lats[lTail], lngs[lTail], lats[rTail], lngs[rTail]) <
        coordDistance(lats[lTail], lngs[lTail], lats[rHead], lngs[rHead])) {
      const tmp = rHead; rHead = rTail; rTail = tmp;
    }

    if (nb0[lTail] === -1) nb0[lTail] = rHead;
    else nb1[lTail] = rHead;
    if (nb0[rHead] === -1) nb0[rHead] = lTail;
    else nb1[rHead] = lTail;

    runParent[rv] = ru;
    head[ru] = lHead;
    tail[ru] = rTail;
  }

  const out = new Array(n);
  let outIdx = 0;
  for (let i = 0; i < m; i++) {
    const p = valid[i];
    if (runParent[p] !== p) continue;
    let prev = -1;
    let curr = head[p];
    while (curr !== -1) {
      out[outIdx++] = records[curr];
      const next = nb0[curr] === prev ? nb1[curr] : nb0[curr];
      prev = curr;
      curr = next;
    }
  }
  for (let i = 0; i < invalid.length; i++) out[outIdx++] = records[invalid[i]];
  return out;
}

const GRID_OFFSET = 33554432; // 2^25
const GRID_STRIDE = 67108864; // 2^26

// Single-linkage groups at `threshold`, each in the order of `items`
export function groupByDistance(items, threshold, position = (x) => x) {
  const n = items.length;
  if (n === 0) return [];
  if (!(threshold > 0)) return items.map((item) => [item]);

  const lats = new Float64Array(n);
  const lngs = new Float64Array(n);
  const cxs = new Float64Array(n);
  const cys = new Float64Array(n);
  const finite = new Uint8Array(n);
  let useNumericKey = true;

  for (let i = 0; i < n; i++) {
    const p = position(items[i]);
    const lat = p ? Number(p.lat) : NaN;
    const lng = p ? Number(p.lng) : NaN;
    lats[i] = lat;
    lngs[i] = lng;
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      finite[i] = 1;
      const cx = Math.floor(lng / threshold);
      const cy = Math.floor(lat / threshold);
      cxs[i] = cx;
      cys[i] = cy;
      if (useNumericKey && (cx <= -GRID_OFFSET || cx >= GRID_OFFSET - 1 || cy <= -GRID_OFFSET || cy >= GRID_OFFSET - 1)) {
        useNumericKey = false;
      }
    }
  }

  const grid = new Map();
  for (let i = 0; i < n; i++) {
    if (!finite[i]) continue;
    const cx = cxs[i];
    const cy = cys[i];
    const key = useNumericKey ? (cx + GRID_OFFSET) * GRID_STRIDE + (cy + GRID_OFFSET) : `${cx},${cy}`;
    let cell = grid.get(key);
    if (!cell) {
      cell = [];
      grid.set(key, cell);
    }
    cell.push(i);
  }

  const groups = [];
  const visited = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    if (!finite[i]) {
      groups.push([items[i]]);
      continue;
    }

    const groupIdx = [i];
    for (let gi = 0; gi < groupIdx.length; gi++) {
      const a = groupIdx[gi];
      const latA = lats[a];
      const lngA = lngs[a];
      const cx = cxs[a];
      const cy = cys[a];

      for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx;
        const base = useNumericKey ? (nx + GRID_OFFSET) * GRID_STRIDE + GRID_OFFSET : 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cy + dy;
          const key = useNumericKey ? base + ny : `${nx},${ny}`;
          const cell = grid.get(key);
          if (!cell) continue;
          for (let ci = 0; ci < cell.length; ci++) {
            const b = cell[ci];
            if (visited[b]) continue;
            if (coordDistance(latA, lngA, lats[b], lngs[b]) < threshold) {
              visited[b] = 1;
              groupIdx.push(b);
            }
          }
        }
      }
    }

    if (groupIdx.length > 1) groupIdx.sort((a, b) => a - b);
    const group = new Array(groupIdx.length);
    for (let k = 0; k < groupIdx.length; k++) group[k] = items[groupIdx[k]];
    groups.push(group);
  }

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
