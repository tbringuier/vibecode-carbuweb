// trip.js — Analyse d'un trajet (sans DOM, testée sous Node) : stations accessibles le long du tracé,
// classées par coût réel du plein (prix × litres + carburant du détour + péage en plus).
//
// Trois sortes de stations :
//   'aire'  station d'autoroute (source officielle) du bon côté de la chaussée : aucun détour ;
//   'exit'  station proche d'une sortie de la chaussée suivie : sortir, faire le plein, revenir ;
//   'route' station au bord d'une route ordinaire du trajet (ou accolée à une voie express) : petit crochet.
// Couloir : toutes les stations à moins de `corridor` km du tracé, sur tout le trajet. Aucune n'est
// écartée faute de sortie connue (voie express sans sorties OSM, données absentes) : son détour est
// alors estimé, puis vérifié par l'IGN.
// Le détour est d'abord estimé (vol d'oiseau), puis remplacé par le vrai détour calculé par l'IGN
// (tripview.js) pour les meilleures stations : `applyReal()`.
import { hav, angleDiff, bearing } from './helpers.js';
import { visiblePrice } from './freshness.js';
import { project, pointAt, timeAt, sAfter, stepAt, routeIndex, overlapShare, offsetPoint, spurAt, cutSpur } from './geo.js';
import { tollEvents, priceEvents, startsOnToll } from './roads.js';

export const ROAD_F = 1.3;           // distance routière ≈ vol d'oiseau × 1,3 (petits trajets)
const AIRE_KM = 0.6;                 // une station d'autoroute est à moins de 600 m de sa chaussée
const ON_LINE_KM = 0.02;             // trop près du tracé pour juger du côté : indice d'adresse
// Sortie de la chaussée suivie : nœud OSM sur le tracé IGN (< 6 m) ou à sa droite ; les nœuds de la
// chaussée d'en face sont à 12-15 m à gauche (mesuré sur l'A7).
const EXIT_ON_KM = 0.006, EXIT_RIGHT_KM = 0.04;
const EXIT_SEARCH_KM = 25;           // sorties envisagées autour d'une station (le long du trajet)
const SIDE_ACCESS_KM = 0.15;         // voie express : station accolée à droite, accès direct
const CONSIDER_F = 4;                // stations « considérées » (affichées, non recommandées) : détour estimé ≤ 4 × le maximum

// Autoroute au sens strict (numéro A ou section payante) : on n'en sort que par une sortie. Les autres
// voies « de type autoroutier » (N104, D301…) ont souvent des accès directs aux stations riveraines.
export const isMotorway = step => !!step && (/^A\d/.test(step.ref || '') || step.toll === true);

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

// Vitesse moyenne d'un détour : rues et ronds-points de près (40-45 km/h), routes départementales
// au-delà (jusqu'à 70 km/h pour une station à 10 km).
const detourKmh = (crowKm, base) => Math.min(70, base + crowKm * 3);
export function estimateExit(exit, st) {
  const crow = hav(exit.j.lat, exit.j.lon, st.lat, st.lon), km = 2 * crow * ROAD_F + 0.8;
  return { km, min: km / detourKmh(crow, 45) * 60 + 3 };
}
export function estimateRoad(dKm) {
  const km = 2 * dKm * ROAD_F;
  return { km, min: km / detourKmh(dKm, 40) * 60 + (dKm > 0.03 ? 0.5 : 0) };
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
  // Toute station du couloir finit dans `cands`, `opposite` ou `dropped` (avec sa raison) : rien n'est
  // écarté en silence (vérifié sur tout le territoire par tests/territory.mjs).
  const cands = [], opposite = [], dropped = [];
  const inRange = x => x >= s0 && x <= s1;
  // Projections des stations sur le tracé : calculées une fois par trajet, couloir et jeu de stations.
  const pk = `${corridor}`;
  const cache = route.projCache ||= new Map();
  let proj = cache.get(pk);
  if (!proj || proj.stations !== stations) {
    proj = { stations, list: [] };
    for (const st of stations) {
      if (st.lat < a - pad || st.lat > c + pad || st.lon < b - pad * 1.5 || st.lon > d + pad * 1.5) continue;
      const p = project(route, st.lat, st.lon, corridor);
      if (p) proj.list.push([st, p]);
    }
    cache.set(pk, proj);
  }
  for (const [st, p] of proj.list) {
    const e = visiblePrice(st, fuel);
    if (!e) continue;
    const step = route.steps[route.seg[p.k]];
    const drop = reason => { dropped.push({ s: st, at: p.s, d: p.d, reason }); };
    // Station d'autoroute (source officielle) au bord de sa chaussée : accessible depuis celle-ci seulement.
    // Loin de toute chaussée d'autoroute du trajet (position imprécise, station de ville mal classée,
    // autoroute non empruntée) : traitée comme une station ordinaire ci-dessous.
    if (st.hw && step?.hw && p.d <= AIRE_KM) {
      if (ref && !refMatch(step.ref, ref)) { drop('autre-route'); continue; }
      if (!inRange(p.s)) { drop('hors-horizon'); continue; }
      const k = p.k, head = bearing(route.lat[k], route.lon[k], route.lat[k + 1], route.lon[k + 1]);
      let side = p.side, sure = true;
      if (p.d < ON_LINE_KM) { side = sideHint(st.addr, head) || -1; sure = false; }
      const cand = { s: st, type: 'aire', at: p.s, d: p.d, price: e.p, est: { km: 0, min: 0 }, real: null, toll: step.toll, road: step.ref, sure };
      (side === 1 ? opposite : cands).push(cand);
      continue;
    }
    if (step?.hw) {
      if (ref && !refMatch(step.ref, ref)) { drop('autre-route'); continue; }
      // Voie express : station accolée du bon côté, accessible sans sortir.
      if (!isMotorway(step) && p.d <= SIDE_ACCESS_KM && (p.side === -1 || p.d < ON_LINE_KM)) {
        if (!inRange(p.s)) { drop('hors-horizon'); continue; }
        cands.push({ s: st, type: 'route', at: p.s, d: p.d, price: e.p, est: estimateRoad(p.d), real: null, toll: step.toll, road: step.ref });
        continue;
      }
      // Station hors autoroute près d'une section d'autoroute : par la sortie la moins coûteuse.
      let best = null;
      for (const ex of exits) {
        if (Math.abs(ex.s - p.s) > EXIT_SEARCH_KM) continue;
        const est = estimateExit(ex, st);
        if (!best || est.min < best.est.min) best = { ex, est };
      }
      if (!best) {
        // Aucune sortie connue à proximité (voie express, données absentes) : estimation prudente,
        // sortie supposée à quelques km ; le vrai détour IGN tranchera.
        const est = estimateRoad(p.d); est.km += 4; est.min += 6;
        if (!inRange(p.s)) { drop('hors-horizon'); continue; }
        if (est.min > detourMax * CONSIDER_F) { drop('trop-loin'); continue; }
        cands.push({ s: st, type: 'exit', at: p.s, d: p.d, price: e.p, est, real: null, exit: null, toll: step.toll, road: step.ref });
        continue;
      }
      if (!inRange(best.ex.s)) { drop('hors-horizon'); continue; }
      if (best.est.min > detourMax * CONSIDER_F) { drop('trop-loin'); continue; }
      const cand = { s: st, type: 'exit', at: best.ex.s, d: p.d, price: e.p, est: best.est, real: null, exit: best.ex, toll: best.ex.toll, road: best.ex.road };
      best.ex.cands.push(cand);
      cands.push(cand);
      continue;
    }
    if (ref) { drop('autre-route'); continue; }
    if (!inRange(p.s)) { drop('hors-horizon'); continue; }
    const est = estimateRoad(p.d);
    if (est.min > detourMax * CONSIDER_F) { drop('trop-loin'); continue; }
    cands.push({ s: st, type: 'route', at: p.s, d: p.d, price: e.p, est, real: null, toll: step?.toll ?? null, road: step?.ref || '' });
  }
  return { route, fuel, s0, s1, from, exits, cands, opposite, dropped, ref, detourMax, corridor };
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

// Stations au-delà du détour maximum mais dans le couloir (« considérées »), les plus proches d'abord.
export const considered = an => an.cands.filter(c => !c.within).sort((x, y) => x.det.min - y.det.min || x.at - y.at);

// Plan des vrais détours, pour couvrir tout le trajet : d'abord les `top` meilleures stations, puis,
// dans l'ordre du trajet, la meilleure de chaque sortie et de chaque tranche de `bucketKm` km.
// `done(c)` : détour déjà calculé ou en échec (exclu du plan).
export function realPlan(an, { top = 8, bucketKm = 10, done = () => false } = {}) {
  const ok = c => c.type !== 'aire' && !c.real?.ok && !done(c) && c.est.min <= an.detourMax * 1.5;
  const byCost = an.cands.filter(c => c.type !== 'aire' && c.est.min <= an.detourMax * 1.5).sort((x, y) => x.cost - y.cost);
  const head = byCost.filter(ok).slice(0, top);
  const reps = new Map();
  for (const c of byCost) {
    const k = c.exit ? `e${c.exit.j.i}` : `b${Math.floor(c.at / bucketKm)}`;
    if (!reps.has(k)) reps.set(k, c);   // la meilleure de chaque sortie / tranche (évaluée ou non)
  }
  const sweep = [...reps.values()].filter(c => ok(c) && !head.includes(c)).sort((x, y) => x.at - y.at);
  return [...head, ...sweep];
}
// Compatibilité : candidats à évaluer (plan complet).
export const realTargets = (an, n = 5) => realPlan(an, { top: n });

// Représentants pour la carte : aires, meilleure station de chaque sortie et de chaque tranche, plus les
// meilleures du classement : les pastilles couvrent tout le trajet, pas seulement les villes.
export function representatives(an, { top = 30, bucketKm = 10 } = {}) {
  const rk = ranked(an), out = new Set(rk.slice(0, top));
  const seen = new Set();
  for (const c of rk) {
    const k = c.type === 'aire' ? `a${c.s.id}` : c.exit ? `e${c.exit.j.i}` : `b${Math.floor(c.at / bucketKm)}`;
    if (!seen.has(k)) { seen.add(k); out.add(c); }
  }
  return [...out];
}

// Points de départ / d'arrivée du détour réel (sur la chaussée suivie, avant la sortie et après le retour).
// Hors sortie, les bornes sont arrondies à 500 m : les stations voisines partagent le même trajet direct
// de référence (une requête pour plusieurs stations). `key` identifie ce trajet direct.
export function detourEnds(an, c) {
  const end = an.route.cum[an.route.cum.length - 1];
  const s = c.type === 'exit' && c.exit ? c.exit.s : c.at;
  let s1, s2;
  if (c.type === 'exit' && c.exit) { s1 = s - 2; s2 = s + 4; } else { s1 = Math.floor((s - 1.5) * 2) / 2; s2 = s1 + 3.5; }
  s1 = Math.max(an.from, s1); s2 = Math.min(end, s2);
  return { s1, s2, p1: pointAt(an.route, s1), p2: pointAt(an.route, s2), key: `${s1.toFixed(2)}|${s2.toFixed(2)}` };
}

/**
 * Applique un détour réel calculé : via = itinéraire p1 → station → p2.
 * baseToll : péage du trajet (même gare d'entrée, même classe) pour en déduire le surcoût.
 */
export function applyReal(an, c, via, { s1, s2 }, { roads, cls, entry, baseToll, direct = null }) {
  // Référence : le trajet direct entre les mêmes points, calculé par le même moteur (les durées lues
  // dans le grand trajet ne sont pas comparables à un petit trajet recalculé).
  const base = direct ? { km: direct.km, min: direct.min } : { km: s2 - s1, min: timeAt(an.route, s2) - timeAt(an.route, s1) };
  const km = via.km - base.km;
  let min = via.min - base.min;
  if (min < 0) min = Math.max(0, km) / 40 * 60;   // écart de calcul : durée déduite de la distance
  // Contrôle de cohérence : un détour plus court que l'aller-retour à vol d'oiseau trahit un point
  // accroché à la mauvaise route (station trop près de l'autoroute).
  const crow = c.type === 'exit' && c.exit ? hav(c.exit.j.lat, c.exit.j.lon, c.s.lat, c.s.lon) : c.d;
  // Station collée au tracé : quelques mètres ou secondes en moins sont des arrondis, pas une erreur.
  // (près du départ ou d'un raccourci, le détour réel peut être inférieur à l'aller-retour perpendiculaire)
  const ok = km >= Math.max(-0.3, crow * 0.6 - 0.3);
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

// ---------------------------------------------------------------------------
// Itinéraires alternatifs (trajet A → B) : jusqu'à 3 tracés différents, chacun avec ses stations
// ---------------------------------------------------------------------------
//
// L'IGN ne propose pas d'« itinéraires alternatifs » : ils sont obtenus par des contraintes de calcul
// (comme « Éviter les péages / les autoroutes » des GPS). Candidats, dans l'ordre :
//   'peage'     sans péage : autoroutes payantes interdites (`waytype=autoroute` : 0 km payant, les
//               autoroutes gratuites restent permises — vérifié sur Paris → Lyon : A77 puis N7) ;
//   'autoroute' sans autoroute ni voie rapide (`nature=type_autoroutier` interdite) ;
// puis, seulement si l'un d'eux se confond avec un itinéraire déjà retenu (trajet sans péage, Metz → Nancy) :
//   'court'     le plus court par les routes principales (importance 1 à 3), gardé s'il est plus court ;
//   'bis-g/-d'  itinéraire bis : passage forcé par un point décalé de 20 % de la distance à gauche / à
//               droite du milieu du trajet (aller-retour en impasse retiré, refusé au-delà de 2 km).
// Un candidat est écarté s'il partage plus de ALT_SAME de son tracé avec un itinéraire retenu, ou s'il
// est trop lent (maxRatio × la durée du plus rapide). Exception : « sans péage » face à un itinéraire
// payant ne diffère parfois que par un court passage (viaduc de Millau sur l'A75 gratuite) ; il reste
// proposé tant qu'il n'est pas quasi identique (ALT_SAME_TOLL) : c'est précisément le péage qui change.
// La comparaison est symétrique : un itinéraire presque entièrement contenu dans un autre (« sans péage »
// de 96 km inclus dans « sans autoroute » de 103 km, Annecy → Chamonix) est le même.
export const ALT_SAME = 0.8, ALT_SAME_TOLL = 0.98;
export const hasToll = route => route.steps.some(st => st.toll === true && st.km > 0.2);
export const routeShare = (a, b) => Math.max(overlapShare(a, b), overlapShare(b, a));
// Même itinéraire, au sens du candidat `kind` (exception « sans péage » face à un itinéraire payant).
export const sameAs = (route, other, kind) => routeShare(route, other) >= (kind.noToll && !hasToll(route) && hasToll(other) ? ALT_SAME_TOLL : ALT_SAME);
const BANNED = (key, operator, value) => ({ constraintType: 'banned', key, operator, value });
export const MAIN_KIND = { id: 'rapide', label: 'Le plus rapide', desc: 'Autoroutes comprises' };
export const ALT_KINDS = [
  { id: 'peage', label: 'Sans péage', desc: 'Autoroutes payantes évitées', constraints: [BANNED('waytype', '=', 'autoroute')], resources: ['bdtopo-pgr', 'bdtopo-osrm'], maxRatio: 3, noToll: true },
  { id: 'autoroute', label: 'Sans autoroute', desc: 'Ni autoroute ni voie rapide', constraints: [BANNED('nature', '=', 'type_autoroutier')], resources: ['bdtopo-pgr'], maxRatio: 3 },
  { id: 'court', label: 'Le plus court', desc: 'Moins de kilomètres, par les routes principales', optimization: 'shortest', constraints: [BANNED('importance', '>=', 4)], resources: ['bdtopo-pgr'], maxRatio: 1.5, shorter: true, fallback: true },
  { id: 'bis-g', label: 'Itinéraire bis', desc: 'Un autre chemin', via: 1, resources: ['bdtopo-pgr'], maxRatio: 1.6, fallback: true },
  { id: 'bis-d', label: 'Itinéraire bis', desc: 'Un autre chemin', via: -1, resources: ['bdtopo-pgr'], maxRatio: 1.6, fallback: true }
];
const SPUR_MAX_KM = 2;

// Point de passage de l'itinéraire bis : milieu du trajet décalé perpendiculairement au départ → arrivée,
// à gauche (side = 1) ou à droite (−1), de 20 % de la distance à vol d'oiseau (4 à 30 km).
export function bisVia(route, side) {
  const n = route.lat.length - 1;
  const a = { lat: route.lat[0], lon: route.lon[0] }, b = { lat: route.lat[n], lon: route.lon[n] };
  const m = pointAt(route, route.cum[n] / 2);
  const d = Math.min(30, Math.max(4, hav(a.lat, a.lon, b.lat, b.lon) * 0.2));
  return offsetPoint(m.lat, m.lon, (bearing(a.lat, a.lon, b.lat, b.lon) - 90 * side + 360) % 360, d);
}

// Verdict d'un candidat face aux itinéraires retenus (le plus rapide en tête) :
// {ok, why: 'slow'|'longer'|'same'|'detour', same: indice de l'itinéraire retenu identique}.
export function altVerdict(route, kept, kind) {
  const base = kept[0];
  if (kind.maxRatio && route.min > base.min * kind.maxRatio) return { ok: false, why: 'slow' };
  if (kind.shorter && route.km > base.km * 0.99) return { ok: false, why: 'longer' };
  for (let i = 0; i < kept.length; i++) if (sameAs(route, kept[i], kind)) return { ok: false, why: 'same', same: i };
  return { ok: true };
}

/**
 * Calcule les itinéraires alternatifs. `mainP` : promesse du plus rapide (tracé détaillé) ;
 * `routeFn(points, {optimization, constraints, resources})` : calcul IGN (file 'alt').
 * Les deux candidats principaux partent tout de suite (en parallèle du plus rapide), les secours seulement
 * si besoin. `onUpdate(list)` après chaque candidat : [{kind, route?, ok, why?, same?, err?}].
 * Au plus `max` itinéraires au total, le plus rapide compris.
 */
export async function alternatives(pts, mainP, routeFn, { max = 3, onUpdate = () => {} } = {}) {
  const out = [];
  const launch = (k, p) => routeFn(p, { optimization: k.optimization || 'fastest', constraints: k.constraints || null, resources: k.resources }).catch(e => e);
  const early = new Map(ALT_KINDS.filter(k => !k.fallback).map(k => [k.id, launch(k, pts)]));
  const main = await mainP;
  const kept = [main];
  for (const k of ALT_KINDS) {
    if (kept.length >= max) break;
    const via = k.via ? bisVia(main, k.via) : null;
    let r = await (early.get(k.id) || launch(k, via ? [pts[0], via, pts[pts.length - 1]] : pts));
    if (r?.name === 'AbortError') throw r;
    if (!r?.lat) { out.push({ kind: k, ok: false, why: 'error', err: r }); onUpdate(out); continue; }
    if (via) {
      const sp = spurAt(r, via.lat, via.lon);
      if (sp.km > SPUR_MAX_KM) { out.push({ kind: k, ok: false, why: 'detour' }); onUpdate(out); continue; }
      r = cutSpur(r, sp);
    }
    const v = altVerdict(r, kept, k);
    out.push({ kind: k, route: r, ...v });
    if (v.ok) kept.push(r);
    onUpdate(out);
  }
  return out;
}

// Routes principales d'un itinéraire (« par A77, N7 ») : numéros couvrant au moins 15 % du trajet, dans
// l'ordre du trajet.
export function mainRoads(route, max = 3) {
  const km = new Map(), first = new Map();
  route.steps.forEach((st, i) => {
    const r = st.ref;
    if (!r) return;
    km.set(r, (km.get(r) || 0) + (st.km || 0));
    if (!first.has(r)) first.set(r, i);
  });
  const tot = route.km || [...km.values()].reduce((a, b) => a + b, 0);
  return [...km.entries()].filter(([, k]) => k >= tot * 0.15).sort((a, b) => b[1] - a[1]).slice(0, max)
    .sort((a, b) => first.get(a[0]) - first.get(b[0])).map(([r]) => r);
}

export { stepAt, timeAt };
