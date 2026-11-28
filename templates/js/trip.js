// trip.js — Analyse d'un trajet (sans DOM, testée sous Node) : stations accessibles le long du tracé,
// classées par coût réel du plein (prix × litres + carburant du détour + péage en plus).
//
// Trois sortes de stations :
//   'aire'  station d'autoroute (source officielle) du bon côté de la chaussée : aucun détour ;
//   'exit'  station proche d'une sortie de la chaussée suivie : sortir, faire le plein, revenir ;
//   'route' station au bord d'une route ordinaire du trajet : petit crochet.
// Le détour est d'abord estimé (vol d'oiseau), puis remplacé par le vrai détour calculé par l'IGN
// (tripview.js) pour les meilleures stations : `applyReal()`.
import { hav, angleDiff, bearing } from './helpers.js';
import { visiblePrice } from './freshness.js';
import { project, pointAt, timeAt, sAfter, stepAt, routeIndex } from './geo.js';
import { tollEvents, priceEvents, startsOnToll } from './roads.js';

export const ROAD_F = 1.3;           // distance routière ≈ vol d'oiseau × 1,3 (petits trajets)
const AIRE_KM = 0.6;                 // une station d'autoroute est à moins de 600 m de sa chaussée
const ON_LINE_KM = 0.02;             // trop près du tracé pour juger du côté : indice d'adresse
// Sortie de la chaussée suivie : nœud OSM sur le tracé IGN (< 6 m) ou à sa droite ; les nœuds de la
// chaussée d'en face sont à 12-15 m à gauche (mesuré sur l'A7).
const EXIT_ON_KM = 0.006, EXIT_RIGHT_KM = 0.04;
const EXIT_SEARCH_KM = 25;           // sorties envisagées autour d'une station (le long du trajet)

// Correspondance d'un numéro d'autoroute : « A7N » appartient à l'A7, « A71 » non.
export const refMatch = (stepRef, ref) => !!stepRef && (stepRef === ref || (stepRef.startsWith(ref) && /^[A-Z]$/.test(stepRef.slice(ref.length))));

// Indice de côté écrit dans l'adresse : « Aire de X Est », « Sens Lyon - Marseille ».
const SIDE_WORD = { NORD: 0, EST: 90, SUD: 180, OUEST: 270 };
export function sideHint(addr, heading) {
  const a = String(addr || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const m = a.match(/\b(NORD|SUD|EST|OUEST)\b(?!\s*-)/);
  if (!m || /\bSENS\b/.test(a)) return 0;
  // L'aire est du côté indiqué : à droite si ce côté est à +90° du cap.
  const d = angleDiff(SIDE_WORD[m[1]], (heading + 90) % 360);
  return d < 60 ? -1 : d > 120 ? 1 : 0;
}

// Sorties de la chaussée suivie, dans l'ordre du trajet : [{j, s, ref, name, toll}].
export function exitsAlong(route, roads, ref = null) {
  if (!roads?.hasJunctions) return [];
  routeIndex(route);
  const [a, b, c, d] = route.idx.bbox;
  const out = [];
  for (const j of roads.junctions) {
    if (j.lat < a - 0.02 || j.lat > c + 0.02 || j.lon < b - 0.03 || j.lon > d + 0.03) continue;
    const p = project(route, j.lat, j.lon, EXIT_RIGHT_KM);
    if (!p || !(p.d <= EXIT_ON_KM || p.side === -1)) continue;
    const st = route.steps[route.seg[p.k]];
    if (!st?.hw || (ref && !refMatch(st.ref, ref))) continue;
    out.push({ j, s: p.s, ref: j.ref, name: j.name, near: j.near, road: st.ref, toll: st.toll });
  }
  out.sort((x, y) => x.s - y.s);
  // Plusieurs noeuds pour une même sortie (bretelles successives) : garder le premier.
  return out.filter((e, i) => !out.slice(0, i).some(o => e.s - o.s < 0.6 && (o.ref === e.ref || !e.ref)));
}

export function estimateExit(exit, st) {
  const km = 2 * hav(exit.j.lat, exit.j.lon, st.lat, st.lon) * ROAD_F + 0.8;
  return { km, min: km / 45 * 60 + 3 };
}
export function estimateRoad(dKm) {
  const km = 2 * dKm * ROAD_F;
  return { km, min: km / 40 * 60 + (dKm > 0.03 ? 0.5 : 0) };
}

/**
 * Analyse d'un trajet.
 * opts : {fuel, stations, roads, ref (mode autoroute), from (km déjà parcourus), react (km avant
 *         lesquels on ne peut plus sortir), horizon (minutes, 0 = tout), detourMax (minutes)}
 */
export function analyze(route, opts) {
  const { fuel, stations, roads = null, ref = null, from = 0, react = 0, horizon = 0, detourMax = 10 } = opts;
  routeIndex(route);
  const end = route.cum[route.cum.length - 1];
  const s0 = Math.min(end, from + react);
  const s1 = horizon ? sAfter(route, from, horizon) : end;
  const corridor = Math.min(20, detourMax * 0.8 + 2);
  const exits = exitsAlong(route, roads, ref).filter(e => e.s >= s0 + 0.3 && e.s <= s1);
  exits.forEach(e => { e.cands = []; });
  const [a, b, c, d] = route.idx.bbox;
  const pad = corridor / 111;
  const cands = [], opposite = [];
  for (const st of stations) {
    if (st.lat < a - pad || st.lat > c + pad || st.lon < b - pad * 1.5 || st.lon > d + pad * 1.5) continue;
    const e = visiblePrice(st, fuel);
    if (!e) continue;
    const p = project(route, st.lat, st.lon, corridor);
    if (!p) continue;
    const step = route.steps[route.seg[p.k]];
    if (st.hw) {
      // Station d'autoroute : accessible seulement depuis sa chaussée.
      if (!step?.hw || p.d > AIRE_KM || (ref && !refMatch(step.ref, ref))) continue;
      if (p.s < s0 || p.s > s1) continue;
      const k = p.k, head = bearing(route.lat[k], route.lon[k], route.lat[k + 1], route.lon[k + 1]);
      let side = p.side, sure = true;
      if (p.d < ON_LINE_KM) { side = sideHint(st.addr, head) || -1; sure = false; }
      const cand = { s: st, type: 'aire', at: p.s, d: p.d, price: e.p, est: { km: 0, min: 0 }, real: null, toll: step.toll, road: step.ref, sure };
      (side === 1 ? opposite : cands).push(cand);
      continue;
    }
    if (step?.hw) {
      if (ref && !refMatch(step.ref, ref)) continue;
      // Station hors autoroute près d'une section d'autoroute : par la sortie la moins coûteuse.
      let best = null;
      for (const ex of exits) {
        if (Math.abs(ex.s - p.s) > EXIT_SEARCH_KM) continue;
        const est = estimateExit(ex, st);
        if (!best || est.min < best.est.min) best = { ex, est };
      }
      if (!best) {
        if (roads?.hasJunctions || ref) continue;
        // Sans données de sorties : estimation prudente (sortie supposée à quelques km).
        const est = estimateRoad(p.d); est.km += 4; est.min += 6;
        if (p.s < s0 || p.s > s1 || est.min > detourMax * 1.5) continue;
        cands.push({ s: st, type: 'exit', at: p.s, d: p.d, price: e.p, est, real: null, exit: null, toll: step.toll, road: step.ref });
        continue;
      }
      if (best.est.min > detourMax * 1.5) continue;
      const cand = { s: st, type: 'exit', at: best.ex.s, d: p.d, price: e.p, est: best.est, real: null, exit: best.ex, toll: best.ex.toll, road: best.ex.road };
      best.ex.cands.push(cand);
      cands.push(cand);
      continue;
    }
    if (ref) continue;
    if (p.s < s0 || p.s > s1) continue;
    const est = estimateRoad(p.d);
    if (est.min > detourMax * 1.5) continue;
    cands.push({ s: st, type: 'route', at: p.s, d: p.d, price: e.p, est, real: null, toll: step?.toll ?? null, road: step?.ref || '' });
  }
  return { route, fuel, s0, s1, from, exits, cands, opposite, ref, detourMax };
}

/**
 * Péage en plus pour sortir à une sortie puis revenir, d'après les tarifs (sans attendre le vrai détour) :
 * ticket payé à la gare de la sortie, nouveau ticket à la même gare. Mute `ex.tollEst` = {extra, known, gate}.
 * ctx : {roads, cls, entry, baseToll}
 */
export function estimateExitTolls(an, { roads, cls, entry, baseToll }) {
  if (!roads?.hasTolls || !baseToll) return;
  const ev = an.tollEv ||= tollEvents(an.route, roads);
  const starts = startsOnToll(an.route);
  for (const ex of an.exits) {
    if (!ex.cands?.length || ex.tollEst) continue;
    if (ex.toll === false) { ex.tollEst = { extra: 0, known: true, gate: null }; continue; }
    // Gare de la bretelle : la plus proche du nœud de sortie, hors barrières de voie principale.
    const g = roads.nearGates(ex.j.lat, ex.j.lon, 2.5).find(x => !x.it.main)?.it;
    if (!g || !baseToll.known) { ex.tollEst = { extra: 0, known: false, gate: g || null }; continue; }
    const at = ex.s;
    const composite = [...ev.filter(e => e.s < at), { s: at, gate: g, kind: 'leave' }, { s: at + 1e-6, gate: g, kind: 'enter' }, ...ev.filter(e => e.s >= at)];
    const pc = priceEvents(composite, roads, { cls, entry, startsOnToll: starts });
    ex.tollEst = pc.known ? { extra: Math.max(0, Math.round((pc.total - baseToll.total) * 100) / 100), known: true, gate: g } : { extra: 0, known: false, gate: g };
  }
}

/**
 * Coûts d'après les paramètres du plein. Mute chaque candidat :
 *   det {km, min, real}, fill (prix × litres), detourCost, tollExtra, tollKnown, cost, within (détour ≤ max)
 * p : {liters, conso, manualToll}
 */
export function evaluate(an, { liters, conso, manualToll = 0 }) {
  for (const c of an.cands) {
    const r = c.real?.ok ? c.real : null;
    c.det = r ? { km: Math.max(0, r.km), min: Math.max(0, r.min), real: true } : { ...c.est, real: false };
    c.fill = c.price * liters;
    c.detourCost = c.det.km * conso / 100 * c.price;
    if (c.type === 'aire' || c.type === 'route') { c.tollExtra = 0; c.tollKnown = true; }
    else if (r && r.tollKnown) { c.tollExtra = Math.max(0, r.toll); c.tollKnown = true; c.tollFrom = 'real'; }
    else if (c.toll === false) { c.tollExtra = 0; c.tollKnown = true; c.tollFrom = 'free'; }
    else if (c.exit?.tollEst?.known) { c.tollExtra = c.exit.tollEst.extra; c.tollKnown = true; c.tollFrom = 'tariff'; }
    else { c.tollExtra = manualToll || 0; c.tollKnown = false; c.tollFrom = 'manual'; }
    c.cost = c.fill + c.detourCost + c.tollExtra;
    c.within = c.det.min <= an.detourMax + 1e-9;
  }
  return an;
}

// Classement : coût réel croissant, puis position sur le trajet.
export const ranked = an => an.cands.filter(c => c.within).sort((x, y) => x.cost - y.cost || x.at - y.at);
// Meilleure station sans quitter la chaussée (aire) ou sans détour (≤ 1 min).
export const bestNoDetour = an => ranked(an).find(c => c.type === 'aire' || c.det.min <= 1) || null;
export const bestAire = an => ranked(an).find(c => c.type === 'aire') || null;

// Candidats pour lesquels calculer le vrai détour : les meilleurs du classement + le meilleur de chaque sortie.
export function realTargets(an, n = 8) {
  const out = [], seen = new Set();
  const add = c => { if (c && c.type !== 'aire' && !c.real && !seen.has(c)) { seen.add(c); out.push(c); } };
  an.cands.filter(c => c.type !== 'aire').sort((x, y) => x.cost - y.cost).slice(0, n).forEach(add);
  // Puis la meilleure station de chaque sortie, les moins chères d'abord (frise du mode autoroute).
  an.exits.map(ex => ex.cands.slice().sort((x, y) => x.cost - y.cost)[0]).filter(Boolean).sort((x, y) => x.cost - y.cost).forEach(add);
  return out;
}

// Points de départ / d'arrivée du détour réel (sur la chaussée suivie, avant la sortie et après le retour).
export function detourEnds(an, c) {
  const end = an.route.cum[an.route.cum.length - 1];
  const s = c.type === 'exit' && c.exit ? c.exit.s : c.at;
  const s1 = Math.max(an.from, s - (c.type === 'exit' ? 2 : 1.5));
  const s2 = Math.min(end, s + (c.type === 'exit' ? 4 : 1.5));
  return { s1, s2, p1: pointAt(an.route, s1), p2: pointAt(an.route, s2) };
}

/**
 * Applique un détour réel calculé : via = itinéraire p1 → station → p2.
 * baseToll : péage du trajet (même gare d'entrée, même classe) pour en déduire le surcoût.
 */
export function applyReal(an, c, via, { s1, s2 }, { roads, cls, entry, baseToll, direct = null }) {
  const base = direct ? { km: direct.km, min: direct.min } : { km: s2 - s1, min: timeAt(an.route, s2) - timeAt(an.route, s1) };
  const km = via.km - base.km, min = via.min - base.min;
  // Contrôle de cohérence : un détour plus court que l'aller-retour à vol d'oiseau trahit un point
  // accroché à la mauvaise route (station trop près de l'autoroute).
  const crow = c.type === 'exit' && c.exit ? hav(c.exit.j.lat, c.exit.j.lon, c.s.lat, c.s.lon) : c.d;
  const ok = km >= Math.max(0, 2 * crow * 0.85 - 0.3) && min >= 0;
  let toll = 0, tollKnown = false;
  if (ok && roads?.hasTolls && baseToll && via.steps.some(st => st.toll != null)) {
    const ev = an.tollEv ||= tollEvents(an.route, roads);
    const composite = [...ev.filter(e => e.s < s1), ...tollEvents(via, roads).map(e => ({ ...e, s: s1 + e.s * 1e-6 })), ...ev.filter(e => e.s > s2)];
    const pc = priceEvents(composite, roads, { cls, entry, startsOnToll: startsOnToll(an.route) });
    if (pc.known && baseToll.known) { toll = Math.round((pc.total - baseToll.total) * 100) / 100; tollKnown = true; }
  } else if (ok && c.toll === false && !via.steps.some(st => st.toll)) { tollKnown = true; }
  c.real = { ok, km, min, toll, tollKnown, resource: via.resource };
  return c.real;
}

// Progression le long du trajet d'une position GPS (suivi en direct) : km parcourus ou null si hors trajet.
export function progressOf(route, lat, lon, lastS = 0) {
  const k0 = Math.max(0, route.cum.findIndex(x => x >= lastS - 2));
  const p = project(route, lat, lon, 0.35, [k0, route.seg.length]) || project(route, lat, lon, 0.35);
  return p ? p.s : null;
}

export { stepAt, timeAt };
