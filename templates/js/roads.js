// roads.js — Données autoroutes (build/roads.<hash>.json, chargé à la demande) : sorties,
// gares et tarifs de péage, autoroutes et leurs terminus ; calcul du péage d'un tracé.
//
// Péage d'un tracé (système fermé : ticket pris à une gare, payé à la suivante ; système ouvert :
// forfait à chaque barrière) :
//   1. événements : passages « gratuit → payant » et « payant → gratuit » du tracé (attributs IGN),
//      rattachés à la gare la plus proche, et barrières situées sur la voie principale (OSM) ;
//   2. tarification dans l'ordre du trajet : ticket, paiement, barrière ouverte.
// Un tarif inconnu (société non couverte, gare absente) rend le total incomplet, jamais faux.
import { state } from './state.js';
import { hav } from './helpers.js';
import { project, pointAt, stepAt } from './geo.js';

const F_OPEN = 1, F_MAIN = 2;
const CLS_COL = { 1: 0, 2: 1, 5: 2 };
const CELL = 0.1;

let loading = null;
// Charge et indexe le fichier (une fois par version de données). null si indisponible.
export async function loadRoads() {
  const file = state.db?.roads;
  if (!file) return null;
  if (state.roads?.file === file) return state.roads;
  if (loading?.file === file) return loading.p;
  const p = (async () => {
    try {
      const r = await fetch(file, { cache: 'default' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const doc = await r.json();
      if (doc.v !== 1) throw new Error('format');
      state.roads = hydrateRoads(doc, file);
      return state.roads;
    } catch (e) { console.warn('roads', e); return null; } finally { loading = null; }
  })();
  loading = { file, p };
  return p;
}

const gkey = (lat, lon) => Math.floor(lat / CELL) * 10000 + Math.floor(lon / CELL);
function gridOf(items) {
  const g = new Map();
  items.forEach((it, i) => { const k = gkey(it.lat, it.lon); let a = g.get(k); if (!a) g.set(k, a = []); a.push(i); });
  return g;
}
function near(grid, items, lat, lon, km) {
  const out = [], n = Math.ceil(km / (111 * CELL)) + 1, m = Math.ceil(km / (111 * CELL * Math.max(0.3, Math.cos(lat * Math.PI / 180)))) + 1;
  const a = Math.floor(lat / CELL), b = Math.floor(lon / CELL);
  for (let i = a - n; i <= a + n; i++) for (let j = b - m; j <= b + m; j++) {
    for (const idx of grid.get(i * 10000 + j) || []) {
      const it = items[idx], d = hav(lat, lon, it.lat, it.lon);
      if (d <= km) out.push({ it, d });
    }
  }
  return out.sort((x, y) => x.d - y.d);
}

export function hydrateRoads(doc, file = '') {
  const junctions = (doc.j || []).map(([lat, lon, ref, name, near], i) => ({ i, lat, lon, ref: ref || '', name: name || '', near: near || '' }));
  const gates = (doc.g || []).map(([name, label, lat, lon, flags, op, c1, c2, c5], i) => ({
    i, name, label: label || name, lat, lon, op: op || '', open: !!(flags & F_OPEN), main: !!(flags & F_MAIN),
    prices: c1 == null ? null : [c1, c2, c5]
  }));
  const pairs = new Map();
  for (const [i, j, c1, c2, c5] of doc.c || []) pairs.set(i * 4096 + j, [c1, c2, c5]);
  const highways = (doc.h || []).map(([ref, la, oa, na, lb, ob, nb, km]) => ({ ref, a: { lat: la, lon: oa, label: na }, b: { lat: lb, lon: ob, label: nb }, km }));
  const jGrid = gridOf(junctions), gGrid = gridOf(gates);
  return {
    file, built: doc.built, tolls: doc.tolls || null, junctions, gates, pairs, highways,
    hasJunctions: junctions.length > 0, hasTolls: gates.length > 0 && pairs.size > 0,
    nearJunctions: (lat, lon, km) => near(jGrid, junctions, lat, lon, km),
    nearGates: (lat, lon, km) => near(gGrid, gates, lat, lon, km),
    highway: ref => highways.find(h => h.ref === ref) || null
  };
}

// Tarif (euros) entre deux gares d'un système fermé, ou null.
export function closedPrice(roads, a, b, cls = 1) {
  if (!a || !b || a === b) return a && a === b ? 0 : null;
  const [i, j] = a.i < b.i ? [a.i, b.i] : [b.i, a.i];
  const p = roads.pairs.get(i * 4096 + j);
  const c = p?.[CLS_COL[cls] ?? 0];
  return c == null ? null : c / 100;
}
export function openPrice(gate, cls = 1) {
  const c = gate?.prices?.[CLS_COL[cls] ?? 0];
  return c == null ? null : c / 100;
}

// ---------------------------------------------------------------------------
// Événements de péage le long d'un tracé
// ---------------------------------------------------------------------------

const TRANSITION_KM = 1.5;   // une gare se trouve près du changement gratuit/payant
const MAIN_KM = 0.12;        // barrière de voie principale : traversée par le tracé

/**
 * [{s, gate, kind: 'enter'|'leave'|'main'}] triés le long du tracé.
 * `kind` 'enter' / 'leave' : changement d'accès (gratuit ↔ payant) ; 'main' : barrière traversée.
 */
export function tollEvents(route, roads) {
  if (!roads?.hasTolls) return [];
  const ev = [];
  // 1. Changements d'accès (attributs IGN ; absents avec les moteurs de secours).
  let prev = null;
  for (let k = 0; k < route.seg.length; k++) {
    const st = route.steps[route.seg[k]];
    const toll = st?.toll;
    if (toll == null) { prev = null; continue; }
    if (prev != null && toll !== prev) {
      const s = route.cum[k], lat = route.lat[k], lon = route.lon[k];
      // Sur la chaussée principale, la gare est une barrière de voie principale ; sur une bretelle, une
      // gare de bretelle (Crolles : barrière et gare de l'échangeur à quelques centaines de mètres).
      const near = roads.nearGates(lat, lon, TRANSITION_KM);
      const onRamp = /bretelle/i.test(st.nature || '') || /bretelle/i.test(route.steps[route.seg[Math.max(0, k - 1)]]?.nature || '');
      const g = near.find(x => x.it.main === !onRamp && x.d <= 0.8) || near[0];
      ev.push({ s, gate: g?.it || null, kind: toll ? 'enter' : 'leave' });
    }
    prev = toll;
  }
  // 2. Barrières de voie principale traversées par le tracé (sur autoroute).
  const box = route.idx?.bbox;
  for (const g of roads.gates) {
    if (!g.main) continue;
    if (box && (g.lat < box[0] - 0.05 || g.lat > box[2] + 0.05 || g.lon < box[1] - 0.05 || g.lon > box[3] + 0.05)) continue;
    const p = project(route, g.lat, g.lon, MAIN_KM);
    if (!p) continue;
    const st = route.steps[route.seg[p.k]];
    if (st && (st.hw || st.toll)) ev.push({ s: p.s, gate: g, kind: 'main' });
  }
  ev.sort((a, b) => a.s - b.s);
  // Une barrière de voie principale est souvent aussi un changement d'accès : un seul événement.
  return ev.filter((e, i) => !(e.kind === 'main' && ev.some((o, j) => j !== i && o.kind !== 'main' && o.gate === e.gate && Math.abs(o.s - e.s) < 3)));
}

/**
 * Prix d'une suite d'événements.
 * `entry` : gare d'entrée quand le tracé commence sur une section payante (sinon inconnue).
 * Retour : {total, known, parts:[{from, to, gate, price}], missing:[texte], startsOnToll}
 */
export function priceEvents(events, roads, { cls = 1, entry = null, startsOnToll = false } = {}) {
  let ticket = startsOnToll ? (entry || 'unknown') : null;
  // Passage « gratuit → payant » sans gare connue : soit un tronçon de système ouvert sans barrière
  // sur le trajet (sans coût), soit un réseau non couvert. Tranché par la suite : une gare connue
  // rencontrée ensuite prouve que le réseau est couvert.
  let ungated = false;
  let total = 0, known = true;
  const parts = [], missing = [];
  const pay = (from, to) => {
    if (from === 'unknown') { known = false; missing.push(`entrée inconnue → ${to.label}`); parts.push({ from: null, to, price: null }); return; }
    const p = closedPrice(roads, from, to, cls);
    if (p == null) { known = false; missing.push(`${from.label} → ${to.label}`); parts.push({ from, to, price: null }); return; }
    total += p; parts.push({ from, to, price: p });
  };
  // Après paiement à une barrière de voie principale, nouveau ticket seulement si une gare tarifée suit.
  const ticketAfter = (g, i) => events.slice(i + 1).some(e => e.gate && !e.gate.open && closedPrice(roads, g, e.gate, cls) != null);
  const seenOpen = new Set(), soft = new Set();
  events.forEach((e, i) => {
    const g = e.gate;
    if (!g) {
      if (e.kind === 'enter') { if (!ticket) ungated = true; return; }
      if (ungated) { known = false; missing.push('section payante sans tarif connu'); }
      else if (ticket && ticket !== 'unknown' && !soft.has(i)) { known = false; missing.push(`${ticket.label} → sortie sans tarif connu`); }
      ticket = null; ungated = false;
      return;
    }
    ungated = false;
    if (g.open) {
      if (seenOpen.has(g.i)) return;
      seenOpen.add(g.i);
      const p = openPrice(g, cls);
      if (p == null) { known = false; missing.push(g.label); parts.push({ gate: g, price: null }); } else { total += p; parts.push({ gate: g, price: p }); }
      return;
    }
    if (e.kind === 'enter') { ticket = g; return; }
    if (e.kind === 'leave') { if (ticket) pay(ticket, g); ticket = null; return; }
    // Barrière fermée de voie principale : début du système, ou paiement (puis nouveau ticket éventuel).
    if (!ticket) { ticket = g; return; }
    pay(ticket, g);
    ticket = ticketAfter(g, i) ? g : null;
    // Un ticket « de continuation » qui finit sans gare connue n'a rien coûté (fin de système).
    if (!ticket) events.forEach((x, j) => { if (j > i && !x.gate && x.kind === 'leave') soft.add(j); });
  });
  return { total: Math.round(total * 100) / 100, known, parts, missing, startsOnToll };
}

// Le tracé commence-t-il sur une section payante (ticket déjà pris avant le départ) ?
export const startsOnToll = route => route.steps[route.seg[0]]?.toll === true;

// Gares d'entrée plausibles quand le départ est sur une section payante : gares fermées proches,
// hors gares situées devant sur le tracé, ayant un tarif vers au moins une gare du trajet.
export function entryCandidates(route, roads, events, max = 8) {
  if (!roads?.hasTolls) return [];
  const p0 = pointAt(route, 0);
  const ahead = new Set(events.map(e => e.gate?.i));
  const targets = events.filter(e => e.gate && !e.gate.open).map(e => e.gate);
  const out = [];
  for (const { it: g, d } of roads.nearGates(p0.lat, p0.lon, 120)) {
    if (g.open || ahead.has(g.i)) continue;
    const pr = project(route, g.lat, g.lon, 1.5);
    if (pr && pr.s > 0.5) continue;   // gare devant soi sur le trajet
    if (targets.length && !targets.some(t => closedPrice(roads, g, t) != null)) continue;
    out.push({ gate: g, d });
    if (out.length >= max) break;
  }
  return out;
}

// Prix d'un tracé complet (raccourci).
export function routeToll(route, roads, opts = {}) {
  const events = tollEvents(route, roads);
  return { events, ...priceEvents(events, roads, { ...opts, startsOnToll: startsOnToll(route) }) };
}

// Section payante à une distance donnée (null = inconnu).
export const tollAt = (route, s) => stepAt(route, s)?.toll ?? null;
