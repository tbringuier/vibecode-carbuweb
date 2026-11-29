// geo.js — Géométrie des trajets (fonctions pures, testées sans navigateur) : décodage des tracés,
// index spatial, projection d'un point (distance au tracé, position le long du trajet, côté),
// échantillonnage, simplification pour la carte.
//
// Un trajet (`route`) est un objet :
//   { lat:[], lon:[], cum:[km depuis le départ], tm:[minutes depuis le départ],
//     seg:[indice d'étape du segment k→k+1], steps:[{km, min, ref, toll, hw, name}], km, min, resource }
// Le sens de circulation est celui du tracé : en France on roule à droite, une station
// « à droite » du tracé est donc du bon côté d'une chaussée séparée.
import { hav } from './helpers.js';

// Polyligne encodée (format Google, précision 5) -> [[lat, lon], …].
export function decodePolyline(str, precision = 5) {
  const out = [], f = 10 ** precision;
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (let k = 0; k < 2; k++) {
      let shift = 0, res = 0, b;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20 && i < str.length + 1);
      const d = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += d; else lon += d;
    }
    out.push([lat / f, lon / f]);
  }
  return out;
}

// Assemble un trajet à partir d'étapes [{pts:[[lat,lon]…], km, min, ref, toll, hw, name}].
// Les durées sont réparties dans chaque étape au prorata des longueurs.
export function buildRoute(steps, meta = {}) {
  const lat = [], lon = [], cum = [], tm = [], seg = [];
  let km = 0, min = 0;
  steps.forEach((st, si) => {
    const pts = st.pts || [];
    if (!pts.length) return;
    let start = 0;
    if (lat.length && Math.abs(lat[lat.length - 1] - pts[0][0]) < 1e-7 && Math.abs(lon[lon.length - 1] - pts[0][1]) < 1e-7) start = 1;
    else if (lat.length) seg[lat.length - 1] = si;
    let len = 0;
    for (let k = 1; k < pts.length; k++) len += hav(pts[k - 1][0], pts[k - 1][1], pts[k][0], pts[k][1]);
    const rate = len > 0 && Number.isFinite(st.min) ? st.min / len : 0;
    for (let k = start; k < pts.length; k++) {
      if (lat.length) {
        const d = hav(lat[lat.length - 1], lon[lon.length - 1], pts[k][0], pts[k][1]);
        km += d; min += d * rate;
        seg[lat.length - 1] = si;
      }
      lat.push(pts[k][0]); lon.push(pts[k][1]); cum.push(km); tm.push(min);
    }
  });
  seg.length = Math.max(0, lat.length - 1);
  const clean = steps.map(({ pts, ...rest }) => rest);
  return { lat, lon, cum, tm, seg, steps: clean, km: meta.km ?? km, min: meta.min ?? min, resource: meta.resource || '', geoKm: km };
}

// ---------------------------------------------------------------------------
// Projection plane locale (équirectangulaire, km) et index par grille
// ---------------------------------------------------------------------------

const KM_LAT = 111.195;
const CELL = 0.02;   // degrés (~2 km)

export function routeIndex(route) {
  if (route.idx) return route.idx;
  const lat0 = route.lat.length ? route.lat[Math.floor(route.lat.length / 2)] : 46;
  const kx = KM_LAT * Math.cos(lat0 * Math.PI / 180);
  const grid = new Map();
  const key = (a, b) => a * 100000 + b;
  for (let k = 0; k + 1 < route.lat.length; k++) {
    const a0 = Math.floor(Math.min(route.lat[k], route.lat[k + 1]) / CELL), a1 = Math.floor(Math.max(route.lat[k], route.lat[k + 1]) / CELL);
    const b0 = Math.floor(Math.min(route.lon[k], route.lon[k + 1]) / CELL), b1 = Math.floor(Math.max(route.lon[k], route.lon[k + 1]) / CELL);
    for (let a = a0; a <= a1; a++) for (let b = b0; b <= b1; b++) {
      const kk = key(a, b);
      let arr = grid.get(kk); if (!arr) grid.set(kk, arr = []);
      arr.push(k);
    }
  }
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
  for (let k = 0; k < route.lat.length; k++) {
    if (route.lat[k] < minLat) minLat = route.lat[k]; if (route.lat[k] > maxLat) maxLat = route.lat[k];
    if (route.lon[k] < minLon) minLon = route.lon[k]; if (route.lon[k] > maxLon) maxLon = route.lon[k];
  }
  return (route.idx = { grid, key, kx, bbox: [minLat, minLon, maxLat, maxLon] });
}

// Point le plus proche du tracé à moins de maxKm : {d (km), s (km le long), k (segment), t, side}.
// side : +1 à gauche du sens de circulation, −1 à droite (0 si sur le tracé). null si trop loin.
// `range` [k0, k1] limite la recherche à une portion (suivi en direct).
export function project(route, lat, lon, maxKm = 1, range = null) {
  const { grid, key, kx } = routeIndex(route);
  const n = Math.ceil((maxKm / KM_LAT) / CELL) + 1, m = Math.ceil((maxKm / Math.max(10, kx)) / CELL) + 1;
  const a = Math.floor(lat / CELL), b = Math.floor(lon / CELL);
  let best = null;
  const seen = new Set();
  for (let i = a - n; i <= a + n; i++) for (let j = b - m; j <= b + m; j++) {
    const arr = grid.get(key(i, j)); if (!arr) continue;
    for (const k of arr) {
      if (seen.has(k)) continue; seen.add(k);
      if (range && (k < range[0] || k > range[1])) continue;
      const r = segDist(route, k, lat, lon, kx);
      if (r.d <= maxKm && (!best || r.d < best.d - 1e-9)) best = r;
    }
  }
  return best;
}

function segDist(route, k, lat, lon, kx) {
  const x1 = route.lon[k] * kx, y1 = route.lat[k] * KM_LAT, x2 = route.lon[k + 1] * kx, y2 = route.lat[k + 1] * KM_LAT;
  const x = lon * kx, y = lat * KM_LAT;
  const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / L2)) : 0;
  const px = x1 + t * dx, py = y1 + t * dy;
  const d = Math.hypot(x - px, y - py);
  const cross = dx * (y - y1) - dy * (x - x1);
  const segKm = route.cum[k + 1] - route.cum[k];
  return { d, k, t, s: route.cum[k] + t * segKm, side: d < 1e-6 ? 0 : cross > 0 ? 1 : -1 };
}

// Position et temps à une distance donnée le long du trajet.
export function segAt(route, s) {
  const c = route.cum;
  if (s <= 0) return 0;
  if (s >= c[c.length - 1]) return Math.max(0, c.length - 2);
  let lo = 0, hi = c.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (c[mid] <= s) lo = mid; else hi = mid; }
  return lo;
}
export function pointAt(route, s) {
  const k = segAt(route, s), c = route.cum;
  const L = c[k + 1] - c[k], t = L > 0 ? Math.max(0, Math.min(1, (s - c[k]) / L)) : 0;
  return { lat: route.lat[k] + t * (route.lat[k + 1] - route.lat[k]), lon: route.lon[k] + t * (route.lon[k + 1] - route.lon[k]), k };
}
export function timeAt(route, s) {
  const k = segAt(route, s), c = route.cum;
  const L = c[k + 1] - c[k], t = L > 0 ? Math.max(0, Math.min(1, (s - c[k]) / L)) : 0;
  return route.tm[k] + t * (route.tm[k + 1] - route.tm[k]);
}
// Distance le long du trajet atteinte après `min` minutes depuis `s0`.
export function sAfter(route, s0, min) {
  const target = timeAt(route, s0) + min, tm = route.tm;
  if (target >= tm[tm.length - 1]) return route.cum[route.cum.length - 1];
  let lo = 0, hi = tm.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (tm[mid] <= target) lo = mid; else hi = mid; }
  const T = tm[hi] - tm[lo], t = T > 0 ? (target - tm[lo]) / T : 0;
  return route.cum[lo] + t * (route.cum[hi] - route.cum[lo]);
}
// Étape (attributs de la voie) à une distance donnée.
export const stepAt = (route, s) => route.steps[route.seg[segAt(route, s)]] || null;

// Sous-tracé [s0, s1] (pour la carte) : [[lat, lon], …].
export function slice(route, s0, s1) {
  const out = [], a = pointAt(route, s0), b = pointAt(route, s1);
  out.push([a.lat, a.lon]);
  for (let k = a.k + 1; k <= b.k; k++) out.push([route.lat[k], route.lon[k]]);
  out.push([b.lat, b.lon]);
  return out;
}

// Simplification (Douglas-Peucker itératif, tolérance en km) pour l'affichage.
export function simplify(pts, tolKm = 0.03) {
  if (pts.length < 3) return pts.slice();
  const lat0 = pts[0][0], kx = KM_LAT * Math.cos(lat0 * Math.PI / 180);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const x1 = pts[i][1] * kx, y1 = pts[i][0] * KM_LAT, x2 = pts[j][1] * kx, y2 = pts[j][0] * KM_LAT;
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1e-9;
    let md = -1, mi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = Math.abs(dy * (pts[k][1] * kx - x1) - dx * (pts[k][0] * KM_LAT - y1)) / L;
      if (d > md) { md = d; mi = k; }
    }
    if (md > tolKm) { keep[mi] = 1; stack.push([i, mi], [mi, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}

// Portions contiguës du trajet dont l'étape vérifie `pred` : [{s0, s1, step}].
export function sections(route, pred) {
  const out = [];
  let cur = null;
  for (let k = 0; k < route.seg.length; k++) {
    const st = route.steps[route.seg[k]];
    const ok = !!st && pred(st);
    if (ok && cur && cur.ref === st.ref) cur.s1 = route.cum[k + 1];
    else if (ok) { cur = { s0: route.cum[k], s1: route.cum[k + 1], ref: st.ref, step: st }; out.push(cur); }
    else cur = null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Itinéraires alternatifs : ressemblance de deux tracés, point décalé, aller-retour à retirer
// ---------------------------------------------------------------------------

// Part de la longueur de `a` à moins de `tolKm` du tracé `b` (échantillon tous les `stepKm`) : 1 = même
// itinéraire, 0 = aucun tronçon commun. Les chaussées séparées d'une autoroute sont à ~15 m l'une de l'autre.
export function overlapShare(a, b, tolKm = 0.15, stepKm = 0.25) {
  const n = a.lat.length;
  if (n < 2 || b.lat.length < 2) return 0;
  routeIndex(b);
  let tot = 0, ok = 0, acc = stepKm;
  for (let k = 1; k < n; k++) {
    acc += a.cum[k] - a.cum[k - 1];
    if (acc < stepKm && k < n - 1) continue;
    tot += acc;
    if (project(b, a.lat[k], a.lon[k], tolKm)) ok += acc;
    acc = 0;
  }
  return tot > 0 ? ok / tot : 0;
}

// Point à `km` km de (lat, lon) dans la direction `deg` (0 = nord, 90 = est).
export function offsetPoint(lat, lon, deg, km) {
  const r = deg * Math.PI / 180;
  return { lat: lat + km * Math.cos(r) / KM_LAT, lon: lon + km * Math.sin(r) / (KM_LAT * Math.cos(lat * Math.PI / 180)) };
}

// Aller-retour par le même chemin autour du sommet le plus proche de (lat, lon) (point de passage accroché
// à une impasse) : {k0, k1, km} (sommets k0 et k1 au même endroit), km = 0 sans aller-retour.
export function spurAt(route, lat, lon, tolKm = 0.03) {
  let k = 0, best = Infinity;
  for (let i = 0; i < route.lat.length; i++) {
    const d = hav(lat, lon, route.lat[i], route.lon[i]);
    if (d < best) { best = d; k = i; }
  }
  let k0 = k, k1 = k;
  const last = route.lat.length - 1;
  while (k0 > 0 && k1 < last && hav(route.lat[k0 - 1], route.lon[k0 - 1], route.lat[k1 + 1], route.lon[k1 + 1]) < tolKm) { k0--; k1++; }
  // Sommets non symétriques (aller et retour découpés différemment) : on avance du côté le plus court.
  for (let moved = true; moved;) {
    moved = false;
    if (k1 < last && hav(route.lat[k0], route.lon[k0], route.lat[k1 + 1], route.lon[k1 + 1]) < tolKm) { k1++; moved = true; }
    else if (k0 > 0 && hav(route.lat[k0 - 1], route.lon[k0 - 1], route.lat[k1], route.lon[k1]) < tolKm) { k0--; moved = true; }
  }
  return { k0, k1, km: route.cum[k1] - route.cum[k0] };
}

// Retire l'aller-retour [k0, k1] (sommets au même endroit) : nouveau trajet, distance et durée diminuées.
export function cutSpur(route, { k0, k1 }) {
  if (!(k1 > k0)) return route;
  const dKm = route.cum[k1] - route.cum[k0], dMin = route.tm[k1] - route.tm[k0];
  const pick = arr => arr.slice(0, k0 + 1).concat(arr.slice(k1 + 1));
  const shift = (arr, d) => arr.slice(0, k0 + 1).concat(arr.slice(k1 + 1).map(v => v - d));
  return {
    ...route, idx: undefined, projCache: undefined,
    lat: pick(route.lat), lon: pick(route.lon), cum: shift(route.cum, dKm), tm: shift(route.tm, dMin),
    seg: route.seg.slice(0, k0).concat(route.seg.slice(k1)),
    km: Math.max(0, route.km - dKm), min: Math.max(0, route.min - dMin), geoKm: route.geoKm - dKm
  };
}
