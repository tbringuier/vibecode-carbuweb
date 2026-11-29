// Banc d'essai « tout le territoire » (réseau : IGN en direct ; nécessite un build/ à jour).
//   node tests/territory.mjs            tous les trajets
//   node tests/territory.mjs corse      trajets dont le nom contient « corse »
// Pas lancé par la CI (service externe, ~5 min). Vérifie, pour des trajets représentatifs de tous les
// types de routes et de régions :
//   - aucune station du couloir écartée en silence (proposée, d'en face, ou écartée avec une raison) ;
//   - pas de « trou » : une tranche de 10 km bordée de stations a au moins une station proposée ;
//   - péage cohérent (connu, ou inconnu avec la raison ; jamais négatif ni NaN) ;
//   - vrais détours IGN aboutis pour les premières stations du plan ;
//   - itinéraires alternatifs (sans péage, sans autoroute, secours) : distincts les uns des autres, pas
//     trop lents, analysés sans erreur, péage cohérent (ALTS=0 pour les sauter).
import { readFileSync, existsSync } from 'node:fs';

const B = new URL('../build/', import.meta.url);
if (!existsSync(new URL('data.json', B))) { console.error('build/ absent : lancez python main.py'); process.exit(2); }
const live = JSON.parse(readFileSync(new URL('data.json', B), 'utf8'));
const sd = JSON.parse(readFileSync(new URL(live.stations, B), 'utf8'));
const netFetch = globalThis.fetch;
globalThis.fetch = async (url, o) => (String(url).startsWith('http') ? netFetch(url, o)
  : { ok: true, status: 200, json: async () => (String(url).startsWith('data.json') ? live : sd) });

const { loadData } = await import('../templates/js/data.js');
const { state } = await import('../templates/js/state.js');
await loadData();
const R = await import('../templates/js/roads.js');
const T = await import('../templates/js/trip.js');
const G = await import('../templates/js/geo.js');
const IGN = await import('../templates/js/ign.js');
const roads = live.roads ? R.hydrateRoads(JSON.parse(readFileSync(new URL(live.roads, B), 'utf8'))) : null;

const P = (lat, lon) => ({ lat, lon });
const TRIPS = [
  ['ile-de-france voie express D301 (Montsoult → Villetaneuse)', P(49.0689, 2.3043), P(48.9558, 2.3420)],
  ['paris intra-muros (Bastille → La Défense)', P(48.8532, 2.3691), P(48.8919, 2.2381)],
  ['A1 Sanef non couverte (Lille → Paris)', P(50.6292, 3.0573), P(48.8566, 2.3522)],
  ['A6 APRR (Paris → Lyon)', P(48.8566, 2.3522), P(45.7578, 4.8320)],
  ['A7 ASF (Lyon → Marseille)', P(45.7578, 4.8320), P(43.2964, 5.3698)],
  ['A62 ASF (Bordeaux → Toulouse)', P(44.8378, -0.5792), P(43.6047, 1.4442)],
  ['bretagne N137 gratuite (Nantes → Rennes)', P(47.2184, -1.5536), P(48.1173, -1.6778)],
  ['bretagne N165 (Brest → Quimper)', P(48.3904, -4.4861), P(47.9960, -4.1024)],
  ['alsace A35 gratuite (Strasbourg → Mulhouse)', P(48.5734, 7.7521), P(47.7508, 7.3359)],
  ['A75 gratuite + viaduc de Millau (Clermont → Montpellier)', P(45.7772, 3.0870), P(43.6108, 3.8767)],
  ['A41 AREA (Grenoble → Chambéry)', P(45.1885, 5.7245), P(45.5646, 5.9178)],
  ['A8 Escota non couverte (Nice → Menton)', P(43.7102, 7.2620), P(43.7747, 7.4975)],
  ['A13 SAPN non couverte (Rouen → Caen)', P(49.4432, 1.0999), P(49.1829, -0.3707)],
  ['corse T20 (Ajaccio → Bastia)', P(41.9192, 8.7386), P(42.6977, 9.4508)],
  ['montagne N91 (Briançon → Grenoble)', P(44.8967, 6.6356), P(45.1885, 5.7245)],
  ['rural (Aurillac → Rodez)', P(44.9264, 2.4396), P(44.3506, 2.5750)],
  ['frontière A9 (Perpignan → Le Boulou)', P(42.6887, 2.8948), P(42.5236, 2.8331)],
  ['A40 ATMB (Annecy → Chamonix)', P(45.8992, 6.1294), P(45.9237, 6.8694)],
  ['lorraine A31 gratuite (Metz → Nancy)', P(49.1193, 6.1757), P(48.6921, 6.1844)],
  ['A64 ASF (Toulouse → Pau)', P(43.6047, 1.4442), P(43.2951, -0.3708)],
  ['A11 Cofiroute (Paris → Le Mans)', P(48.8566, 2.3522), P(48.0061, 0.1996)],
  ['A36 APRR (Dijon → Besançon)', P(47.3220, 5.0415), P(47.2378, 6.0241)],
  ['long trajet (Lille → Marseille)', P(50.6292, 3.0573), P(43.2964, 5.3698)]
];

const only = process.argv[2] ? TRIPS.filter(t => t[0].toLowerCase().includes(process.argv[2].toLowerCase())) : TRIPS;
const fuel = 'Gazole', detourMax = 10, REALS = 4;
let problems = 0;
const rows = [];
for (const [name, a, b] of only) {
  const t0 = Date.now();
  let route, fast = null;
  try {
    // Comme l'appli : tracé rapide, puis détaillé (réessayé depuis les extrémités du rapide si besoin).
    fast = await IGN.route([a, b], { resources: ['bdtopo-osrm'] }).catch(() => null);
    route = await IGN.route([a, b], { resources: ['bdtopo-pgr'] }).catch(() => null);
    if (!route && fast) route = await IGN.route([{ lat: fast.lat[0], lon: fast.lon[0] }, { lat: fast.lat.at(-1), lon: fast.lon.at(-1) }], { resources: ['bdtopo-pgr'] }).catch(() => null);
    route ||= fast || await IGN.route([a, b], { resources: ['bdtopo-valhalla'] });
  } catch (e) { problems++; console.log(`✕ ${name} : itinéraire impossible (${e.kind} ${e.message})`); continue; }
  const tRoute = Date.now() - t0;
  const issues0 = [];
  const ta = performance.now();
  T.analyze(route, { fuel, stations: state.db.list, roads, detourMax });
  const tFirst = performance.now() - ta, tb = performance.now();
  const an = T.analyze(route, { fuel, stations: state.db.list, roads, detourMax });   // rejouée (cache des projections)
  const tAgain = performance.now() - tb;
  if (tAgain > 150) issues0.push(`analyse rejouée lente (${tAgain.toFixed(0)} ms)`);
  const base = roads?.hasTolls ? R.routeToll(route, roads, { cls: 1 }) : null;
  T.estimateExitTolls(an, { roads, cls: 1, entry: null, baseToll: base });
  T.evaluate(an, { liters: 50, conso: 6.5 });
  const issues = issues0;
  // 1. Comptabilité : toute station du couloir proche (≤ 300 m) est proposée, d'en face, ou écartée avec raison.
  const accounted = new Set([...an.cands, ...an.opposite, ...an.dropped].map(x => x.s.id));
  const { visiblePrice } = await import('../templates/js/freshness.js');
  const close = state.db.list.filter(s => visiblePrice(s, fuel) && G.project(route, s.lat, s.lon, 0.3));
  const silent = close.filter(s => !accounted.has(s.id));
  if (silent.length) issues.push(`${silent.length} station(s) proche(s) ignorée(s) sans raison : ${silent.slice(0, 3).map(s => `${s.name} ${s.city}`).join(', ')}`);
  const closeDropped = an.dropped.filter(x => x.d <= 0.3 && x.reason !== 'hors-horizon');
  // 2. Trous : tranche de 10 km avec une station à moins de 1 km du tracé mais aucune station proposée/considérée.
  const end = route.cum.at(-1), win = 10, gaps = [];
  for (let k = 0; k * win < end; k++) {
    const lo = k * win, hi = lo + win;
    const near = an.cands.concat(an.dropped, an.opposite).filter(x => x.at >= lo && x.at < hi && x.d <= 1);
    if (!near.length) continue;
    const has = an.cands.some(x => x.at >= lo && x.at < hi) || an.opposite.some(x => x.at >= lo && x.at < hi);
    if (!has) gaps.push(`km ${lo}-${hi} (${near.map(x => `${x.s.name} ${x.s.city}: ${x.reason || 'opp'}`).slice(0, 2).join(' ; ')})`);
  }
  if (gaps.length) issues.push(`trous : ${gaps.join(' | ')}`);
  // 3. Péage cohérent.
  if (base && (!Number.isFinite(base.total) || base.total < 0)) issues.push(`péage incohérent ${base.total}`);
  const tollTxt = !base ? 'n/a' : route.resource !== 'bdtopo-pgr' ? 'non calculé' : base.known ? `${base.total.toFixed(2)} €` : `inconnu (${base.missing[0] || '?'})`;
  // 4. Vrais détours pour les premières stations du plan.
  const plan = T.realPlan(an).slice(0, REALS);
  let ok = 0, ko = 0;
  for (const c of plan) {
    const ends = T.detourEnds(an, c);
    try {
      const via = await IGN.route([ends.p1, { lat: c.s.lat, lon: c.s.lon }, ends.p2]);
      const direct = await IGN.route([ends.p1, ends.p2], { resources: [via.resource] });
      const r = T.applyReal(an, c, via, ends, { roads, cls: 1, entry: null, baseToll: base, direct });
      if (r.ok && Number.isFinite(r.km) && Number.isFinite(r.min)) ok++; else { ko++; issues.push(`détour incohérent ${c.s.name} ${c.s.city} (${r.km.toFixed(2)} km)`); }
    } catch (e) { ko++; issues.push(`détour impossible ${c.s.name} ${c.s.city} (${e.kind || e.message})`); }
  }
  // 5. Itinéraires alternatifs, comme l'appli (file 'alt', nouvel essai depuis les extrémités du tracé rapide).
  let altTxt = '';
  if (process.env.ALTS !== '0') {
    const fn = (pts, o) => IGN.route(pts, { lane: 'alt', ...o }).catch(e => {
      if (e?.kind !== 'nopath' || !fast?.lat) throw e;
      return IGN.route([{ lat: fast.lat[0], lon: fast.lon[0] }, ...pts.slice(1, -1), { lat: fast.lat.at(-1), lon: fast.lon.at(-1) }], { lane: 'alt', ...o });
    });
    try {
      const res = await T.alternatives([a, b], Promise.resolve(route), fn);
      const kept = [route, ...res.filter(r => r.ok).map(r => r.route)];
      for (const r of res.filter(x => x.ok)) {
        const k = r.kind, ar = r.route;
        if (ar.min > route.min * k.maxRatio + 1e-6) issues.push(`${k.id} trop lent (${Math.round(ar.min)} min)`);
        for (const o of kept) if (o !== ar && T.sameAs(ar, o, k)) issues.push(`${k.id} identique à un autre itinéraire (${Math.round(T.routeShare(ar, o) * 100)} % commun)`);
        const aan = T.analyze(ar, { fuel, stations: state.db.list, roads, detourMax });
        const ab = roads?.hasTolls ? R.routeToll(ar, roads, { cls: 1 }) : null;
        if (ab && (!Number.isFinite(ab.total) || ab.total < 0)) issues.push(`${k.id} : péage incohérent ${ab.total}`);
        T.estimateExitTolls(aan, { roads, cls: 1, entry: null, baseToll: ab });
        T.evaluate(aan, { liters: 50, conso: 6.5 });
        if (aan.cands.some(c => !Number.isFinite(c.cost))) issues.push(`${k.id} : coût réel non calculé`);
        r.n = aan.cands.filter(c => c.within).length;
        r.toll = !ab ? 'n/a' : ar.resource !== 'bdtopo-pgr' ? 'non calculé' : !ab.parts.length ? '0 €' : ab.known ? `${ab.total.toFixed(2)} €` : 'inconnu';
      }
      altTxt = ` · itinéraires : ${res.filter(r => r.ok).map(r => `${r.kind.id} ${Math.round(r.route.km)} km ${Math.round(r.route.min)} min (péage ${r.toll}, ${r.n} st.)`).join(', ') || 'aucun autre'}${res.some(r => !r.ok) ? ` [écartés : ${res.filter(r => !r.ok).map(r => `${r.kind.id}=${r.why}`).join(' ')}]` : ''}`;
      if (res.some(r => !r.ok && r.why === 'error' && !r.kind.fallback)) issues.push(`itinéraire alternatif impossible : ${res.filter(r => r.why === 'error').map(r => `${r.kind.id} (${r.err?.kind || r.err?.message})`).join(', ')}`);
    } catch (e) { issues.push(`itinéraires alternatifs : ${e.message}`); }
  }
  const within = an.cands.filter(c => c.within).length;
  const n8 = Array(8).fill(0);
  for (const c of an.cands) n8[Math.min(7, Math.floor(c.at / end * 8))]++;
  if (issues.length) problems++;
  const mark = issues.length ? '✕' : '✓';
  console.log(`${mark} ${name} — ${route.resource} ${Math.round(route.km)} km en ${(tRoute / 1000).toFixed(1)} s · péage ${tollTxt} · ${within} accessibles, ${an.cands.length - within} considérées, ${an.opposite.length} d'en face, ${an.exits.length} sorties · détours réels ${ok}/${ok + ko} · analyse ${tFirst.toFixed(0)} puis ${tAgain.toFixed(0)} ms · par huitième : ${n8.join(' ')}${closeDropped.length ? ` · ${closeDropped.length} proche(s) écartée(s) (${[...new Set(closeDropped.map(x => x.reason))].join(', ')})` : ''}${altTxt}`);
  issues.forEach(i => console.log(`    ! ${i}`));
  rows.push({ name, issues: issues.length });
}
console.log(`\n${only.length - problems}/${only.length} trajets sans anomalie.`);
process.exit(problems ? 1 : 0);
