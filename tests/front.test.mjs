// Tests unitaires du front (Node >= 22, modules intégrés uniquement : pas de npm).
//   node --test tests/front.test.mjs
// Les modules testés n'accèdent pas au DOM au chargement (localStorage absent : lectures tolérées).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';

const { fmtP, fmtEur, fmtCts, fmtKm, titleCase, norm, E } = await import('../templates/js/helpers.js');
const { APPS } = await import('../templates/js/directions.js');
const { isExpired, freshBadge } = await import('../templates/js/freshness.js');
const { cleanFav, cleanVehicle, importPrefs, prefs, favKey } = await import('../templates/js/state.js');
const nb = s => s.replace(/[  ]/g, ' ');

test('formats de prix français', () => {
  assert.equal(nb(fmtP(1.789)), '1,789');
  assert.equal(nb(fmtP('2.04')), '2,040');
  assert.equal(nb(fmtEur(0.9)), '0,900 €');
  assert.equal(fmtP(NaN), '—');
  assert.equal(nb(fmtCts(0.012)), '+1,2 ct');
  assert.equal(nb(fmtCts(-0.008)), '−0,8 ct');
  assert.equal(nb(fmtCts(0.00001)), '= 0 ct');
  assert.equal(nb(fmtKm(4)), '~5,0 km');
});

test('casse et normalisation', () => {
  assert.equal(titleCase('SAINT-DENIS-LÈS-BOURG'), 'Saint-Denis-lès-Bourg');
  assert.equal(titleCase('Rue de Paris'), 'Rue de Paris');
  assert.equal(norm("Provence-Alpes-Côte d'Azur"), 'provence alpes cote d azur');
  assert.equal(E('<a href="x">\'</a>'), '&lt;a href=&quot;x&quot;&gt;&#39;&lt;/a&gt;');
});

test('liens « Y aller » (applications de navigation)', () => {
  assert.equal(APPS.waze.url(45.75, 4.83), 'https://waze.com/ul?ll=45.75,4.83&navigate=yes');
  assert.equal(APPS.gmaps.url(45.75, 4.83), 'https://www.google.com/maps/dir/?api=1&destination=45.75,4.83&travelmode=driving');
  assert.equal(APPS.apple.url(45.75, 4.83), 'https://maps.apple.com/?daddr=45.75,4.83&dirflg=d');
  assert.equal(APPS.geo.url(45.75, 4.83, 'Total & Co'), 'geo:45.75,4.83?q=45.75,4.83(Total%20%26%20Co)');
});

test('fraîcheur et filtre d’ancienneté', () => {
  const d = n => ({ p: 1.8, t: Date.now() - n * 86400000 - 3600000 });
  assert.equal(isExpired(d(3), 14), false);
  assert.equal(isExpired(d(20), 14), true);
  assert.equal(isExpired(d(400), 0), false);
  assert.equal(freshBadge(d(2)), '');
  assert.match(freshBadge(d(10)), /warn/);
  assert.match(freshBadge(d(40)), /&gt;1 mois/);
});

test('validation des favoris / véhicules (stockage corrompu)', () => {
  assert.equal(cleanFav({ type: 'station', id: 'abc' }), null);
  assert.equal(cleanFav({ type: 'address', lat: 'x', lon: 2 }), null);
  assert.deepEqual(cleanFav({ type: 'address', lat: '48.1', lon: '-1.6', name: 'Rennes', radius: '500' }), { type: 'address', id: '48.10000--1.60000', name: 'Rennes', lat: 48.1, lon: -1.6, radius: 50 });
  assert.equal(cleanVehicle({ id: 'v1', name: 'A', fuels: ['Kérosène'] }), null);
  assert.deepEqual(cleanVehicle({ id: 'v1', name: 'Clio', icon: '💥', fuels: ['SP98', 'E10'], tank: '45' }), { id: 'v1', name: 'Clio', icon: '🚗', fuels: ['E10', 'SP98'], tank: 45, conso: null, cls: 1 });
  assert.deepEqual(cleanVehicle({ id: 'v2', name: 'Van', fuels: ['Gazole'], conso: '8.25', cls: '2' }), { id: 'v2', name: 'Van', icon: '🚗', fuels: ['Gazole'], tank: null, conso: 8.3, cls: 2 });
  assert.equal(cleanVehicle({ id: 'v3', name: 'M', fuels: ['SP98'], conso: 99, cls: 4 }).conso, null, 'consommation hors bornes ignorée');
  assert.equal(cleanVehicle({ id: 'v3', name: 'M', fuels: ['SP98'], cls: 4 }).cls, 1, 'classe inconnue -> 1');
  // La clé d'un lieu favori doit se retrouver depuis son adresse #p/lat,lon (5 décimales).
  assert.equal(favKey(45.7578137, 4.8320114), favKey(+(45.7578137).toFixed(5), +(4.8320114).toFixed(5)));
  assert.throws(() => importPrefs({ app: 'autre' }));
  importPrefs({ app: 'carbuweb', history: { period: 'x', gran: '<b>', cmp: 'false' }, navApp: 'minitel', mapStyle: 'sat' });
  assert.deepEqual(prefs.hist, { period: '1y', cmp: true }, 'préférences historique validées');
  assert.equal(prefs.navApp, 'ask', 'application inconnue -> demander');
  assert.equal(prefs.mapStyle, 'sat');
  const r = importPrefs({ app: 'carbuweb', favorites: [{ type: 'station', id: '1000001' }, { type: 'station', id: '1000001' }, null], vehicles: [], fuels: [] });
  assert.equal(r.favs, 1, 'doublons et entrées invalides écartés');
  assert.equal(prefs.fuels.length, 6, 'sélection vide -> tous les carburants');
  importPrefs({ app: 'carbuweb', trip: { detour: 7, horizon: 60, liters: '40', conso: 'x', cls: 5, toll: -3 } });
  assert.deepEqual(prefs.trip, { detour: 10, horizon: 60, liters: 40, conso: 6.5, cls: 5, toll: 0 }, 'réglages trajet validés');
});

// Décodage des fichiers réellement générés (si un build est présent).
const BUILD = new URL('../build/', import.meta.url);
const dataPath = new URL('data.json', BUILD);
test('hydratation de build/data.json + stations.<hash>.json', { skip: !existsSync(dataPath) && 'pas de build' }, async () => {
  const live = JSON.parse(readFileSync(dataPath, 'utf8'));
  const sd = JSON.parse(readFileSync(new URL(live.stations, BUILD), 'utf8'));
  assert.equal(live.v, 3);
  assert.equal(sd.s.length, live.n);
  assert.equal(live.p.length, live.n);
  globalThis.fetch = async url => ({ ok: true, status: 200, json: async () => (String(url).startsWith('data.json') ? live : sd) });
  const { loadData, station, zoneStats, searchIndex } = await import('../templates/js/data.js');
  const { state } = await import('../templates/js/state.js');
  assert.equal(await loadData(), true);
  assert.equal(state.db.list.length, live.n);
  const s = state.db.list[0];
  assert.ok(s.id && s.name && Number.isFinite(s.lat) && s.dept && s.region, 'station complète');
  assert.equal(s.hours, undefined, 'pas d’horaires publiés');
  assert.equal(station(s.id), s);
  assert.equal(state.db.list.filter(x => x.hw).length, (sd.a || []).length, 'stations d’autoroute');
  assert.ok(Array.isArray(state.db.sources), 'état des sources publié');
  if (live.roads) {
    // Fichier autoroutes réel : décodage, tarifs cohérents, autoroutes et sorties.
    assert.equal(state.db.roads, live.roads);
    const R = await import('../templates/js/roads.js');
    const roads = R.hydrateRoads(JSON.parse(readFileSync(new URL(live.roads, BUILD), 'utf8')));
    assert.ok(roads.highways.length > 40 && roads.highway('A7') && roads.junctions.length > 1000);
    const g = n => roads.gates.find(x => x.name === n);
    if (g('PEAGE DE VIENNE') && g('PEAGE DE LANCON')) assert.ok(R.closedPrice(roads, g('PEAGE DE VIENNE'), g('PEAGE DE LANCON')) > 20);
  }
  const f = Object.values(state.db.list.find(x => Object.keys(x.fuels).length).fuels)[0];
  assert.ok(f.p > 0.3 && f.p < 4 && f.t > Date.UTC(2020, 0, 1), 'prix et horodatage décodés');
  const st = zoneStats();
  assert.ok(st.fr.Gazole.n > 1000 && st.fr.Gazole.avg > 1 && st.fr.Gazole.min <= st.fr.Gazole.avg);
  assert.ok(searchIndex().length === live.n);
  assert.equal(await loadData(), false, 'données inchangées : pas de nouvelle hydratation');
  assert.ok(readdirSync(BUILD).filter(n => /^stations\..+\.json$/.test(n)).length === 1, 'un seul fichier stations publié');
});

// ---------------------------------------------------------------------------
// Visite guidée (premier lancement)
// ---------------------------------------------------------------------------
const TOUR = await import('../templates/js/tour.js');
const { FUELS } = await import('../templates/js/state.js');
const tourHtml = (fuel = 'Gazole', n = 9663) => {
  const sl = TOUR.tourSlides(TOUR.samplePrices([], fuel), n);
  return sl.map((s, i) => TOUR.slideHtml(s, i, sl.length)).join('') + TOUR.dotsHtml(sl);
};

test('visite guidée : étapes, prix d’exemple, HTML sans style ni gestionnaire inline', () => {
  const list = [1.7, 1.8, 1.9, 0].map(p => ({ fuels: { Gazole: { p } } }));
  const ex = TOUR.samplePrices(list, 'Gazole');
  assert.equal(ex.fuel, 'Gazole');
  assert.equal(ex.low, 1.76, 'médiane nationale − 4 centimes (prix nuls ignorés)');
  assert.ok(ex.low < ex.mid && ex.mid < ex.high);
  assert.equal(TOUR.samplePrices([], 'Kérosène').fuel, 'Gazole', 'carburant inconnu -> premier carburant');
  assert.equal(TOUR.samplePrices([]).low, 1.71, 'sans données : prix de repli');
  const slides = TOUR.tourSlides(ex, 9663);
  assert.equal(slides.length, 9);
  assert.equal(new Set(slides.map(s => s.key)).size, slides.length, 'clés uniques');
  for (const s of slides) assert.ok(s.title && s.short && s.text && s.art, `étape ${s.key} complète`);
  const html = slides.map((s, i) => TOUR.slideHtml(s, i, slides.length)).join('') + TOUR.dotsHtml(slides);
  assert.doesNotMatch(html, /\sstyle=/, 'aucun style inline');
  assert.doesNotMatch(html, /\son[a-z]+=/, 'aucun gestionnaire inline');
  assert.match(nb(html), /de <b>9 663 stations<\/b>/);
  assert.match(nb(html), /1,760 €/, 'prix au format français');
  assert.match(html, /aria-label="3 sur 9 : Comparer"/);
  assert.equal((html.match(/class="tour-dot"/g) || []).length, 9, 'un point par étape');
  assert.equal((html.match(/class="ob-art[^"]*" aria-hidden="true"/g) || []).length, 9, 'illustrations décoratives masquées aux lecteurs d’écran');
  assert.doesNotMatch(tourHtml('Gazole', 0), /data-count/, 'sans données : pas de compteur de stations');
});

test('visite guidée : actions déléguées existantes, classes .ob-* toutes stylées, animations finies', () => {
  const app = readFileSync(new URL('../templates/app.js', import.meta.url), 'utf8');
  const html = FUELS.map(f => tourHtml(f)).join('');
  for (const act of new Set([...html.matchAll(/data-act="([^"]+)"/g)].map(m => m[1]))) {
    assert.match(app, new RegExp(`'${act}':`), `action ${act} absente de app.js`);
  }
  const css = readFileSync(new URL('../templates/css/tour.css', import.meta.url), 'utf8');
  const used = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(/\s+/)).filter(c => c.startsWith('ob-')));
  const styled = new Set([...css.matchAll(/\.(ob-[a-z0-9-]+)/g)].map(m => m[1]));
  assert.deepEqual([...used].filter(c => !styled.has(c)), [], 'classe sans style');
  assert.deepEqual([...styled].filter(c => !used.has(c)), [], 'style sans élément');
  // WCAG 2.2.2 : aucune animation sans fin (toutes s'arrêtent en moins de 5 s, vérifié au navigateur).
  assert.doesNotMatch(css, /infinite/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  const gen = readFileSync(new URL('../pipeline/generate.py', import.meta.url), 'utf8');
  assert.match(gen, /"trip\.css", "tour\.css", "components\.css"/, 'tour.css dans l’ordre CSS du build');
});

// ---------------------------------------------------------------------------
// Trajets et autoroute (réponses IGN et données autoroutes réelles figées dans tests/fixtures)
// ---------------------------------------------------------------------------
import { gunzipSync } from 'node:zlib';
const fx = name => JSON.parse(name.endsWith('.gz') ? gunzipSync(readFileSync(new URL(`fixtures/${name}`, import.meta.url))).toString() : readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8'));
const G = await import('../templates/js/geo.js');
const H = await import('../templates/js/helpers.js');
const R = await import('../templates/js/roads.js');
const T = await import('../templates/js/trip.js');
const GPS = await import('../templates/js/gps.js');
const IGN = await import('../templates/js/ign.js');
const mockFetch = doc => { globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => doc }); };

test('géométrie : polyligne, projection, côté de la route', () => {
  assert.deepEqual(G.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@'), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
  // Route plein sud le long d'un méridien : l'ouest est à droite.
  const r = G.buildRoute([{ pts: [[45, 5], [44.9, 5], [44.8, 5]], km: 22.2, min: 12, ref: 'A7', toll: true, hw: true }]);
  assert.ok(Math.abs(r.cum.at(-1) - 22.24) < 0.05);
  const west = G.project(r, 44.9, 4.995, 1), east = G.project(r, 44.9, 5.005, 1);
  assert.equal(west.side, -1, 'ouest = à droite en allant au sud');
  assert.equal(east.side, 1);
  assert.ok(Math.abs(west.s - 11.12) < 0.05 && Math.abs(west.d - 0.394) < 0.01);
  assert.ok(Math.abs(G.timeAt(r, 11.12) - 6) < 0.05, 'durée répartie au prorata');
  assert.ok(Math.abs(G.sAfter(r, 0, 6) - 11.12) < 0.05);
  assert.equal(G.project(r, 44.9, 5.2, 1), null, 'hors couloir');
  assert.equal(G.simplify([[45, 5], [44.95, 5.00001], [44.9, 5]], 0.01).length, 2);
});

test('directions en clair (points cardinaux)', () => {
  assert.deepEqual(H.cardinal(178), { name: 'Sud', arrow: '↓' });
  assert.deepEqual(H.cardinal(-40), { name: 'Nord-Ouest', arrow: '↖' });
  assert.ok(Math.abs(H.bearing(45.76, 4.84, 43.3, 5.37) - 171) < 2, 'Lyon → Marseille : sud');
  assert.equal(nb(H.fmtMin(65)), '1 h 05');
  assert.equal(nb(H.fmtMin(0.2)), '< 1 min');
  assert.equal(nb(H.fmtEurSigned(-0.7)), '−0,70 €');
});

test('GPS : 3 positions -> vitesse, cap, mouvement', () => {
  const t0 = 1e12;
  const m = GPS.motionFromFixes([{ lat: 45, lon: 5, acc: 8, t: t0 }, { lat: 44.9997, lon: 5, acc: 8, t: t0 + 1000 }, { lat: 44.9994, lon: 5, acc: 8, t: t0 + 2000 }]);
  assert.ok(m.moving && Math.abs(m.speed - 120) < 2 && Math.abs(m.heading - 180) < 1);
  const still = GPS.motionFromFixes([{ lat: 45, lon: 5, acc: 20, t: t0 }, { lat: 45.00005, lon: 5, acc: 20, t: t0 + 1000 }, { lat: 45, lon: 5.00004, acc: 20, t: t0 + 2000 }]);
  assert.equal(still.moving, false, 'bruit GPS à l’arrêt : pas de cap');
  assert.equal(still.heading, null);
  const zero = GPS.motionFromFixes([{ lat: 45, lon: 5, acc: 8, t: t0, speed: 0 }, { lat: 44.9997, lon: 5, acc: 8, t: t0 + 1000, speed: 0 }, { lat: 44.9994, lon: 5, acc: 8, t: t0 + 2000, speed: 0 }]);
  assert.ok(zero.moving && zero.speed > 100, 'vitesse GPS à 0 mais déplacement mesuré : en mouvement');
  const doppler = GPS.motionFromFixes([{ lat: 45, lon: 5, acc: 8, t: t0, speed: 25 }, { lat: 44.9997, lon: 5, acc: 8, t: t0 + 1000, speed: 26 }, { lat: 44.9994, lon: 5, acc: 8, t: t0 + 2000, speed: 27 }]);
  assert.equal(doppler.speed, 94, 'vitesse Doppler prioritaire');
});

test('mode autoroute : chaussée sous la position et terminus visé (WFS IGN réel, A7 à Chanas)', () => {
  const feats = fx('wfs-a7-chanas.json').features.map(f => ({ ref: f.properties.cpx_numero, name: '', toll: true, sens: f.properties.sens_de_circulation, lines: (f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates]).map(l => l.map(c => [c[1], c[0]])) }));
  const south = GPS.pickCarriageway(feats, 45.3, 4.819, 175), north = GPS.pickCarriageway(feats, 45.3, 4.819, 355);
  assert.equal(south.ref, 'A7');
  // Ici l'A7 file au sud-est (136°) : une chaussée par sens, de caps opposés.
  assert.ok(H.angleDiff(south.bearing, 136) < 10 && H.angleDiff(north.bearing, 316) < 10 && H.angleDiff(south.bearing, north.bearing) > 170, 'une chaussée par sens');
  assert.equal(GPS.pickCarriageway(feats, 45.3, 4.819, 46), null, 'cap perpendiculaire (route qui passe dessous) : pas sur cette autoroute');
  const a7 = { ref: 'A7', a: { lat: 45.7045, lon: 4.83378, label: 'Lyon' }, b: { lat: 43.30603, lon: 5.37533, label: 'Marseille' } };
  assert.equal(GPS.directionTo(a7, 45.3, 4.819, south.bearing), 1, 'vers Marseille');
  assert.equal(GPS.directionTo(a7, 45.3, 4.819, north.bearing), 0, 'vers Lyon');
  assert.equal(GPS.directionTo(a7, 43.33, 5.36, 0), 0, 'près du terminus sud en roulant au nord : vers Lyon');
  assert.ok(T.refMatch('A7N', 'A7') && !T.refMatch('A71', 'A7'));
  assert.equal(T.sideHint('AIRE DE LANCON EST', 180), 1, '« Est » en allant au sud : à gauche');
  assert.equal(T.sideHint('AIRE DE MONTELIMAR OUEST', 180), -1);
  assert.equal(T.sideHint('Aire X - Sens Lyon Marseille', 180), 0);
});

test('péage d’un trajet : Lyon → Marseille (tracé IGN réel, tarifs ASF)', async () => {
  mockFetch(fx('ign-lyon-marseille.json.gz'));
  const route = await IGN.route([{ lat: 45.7472, lon: 4.8412 }, { lat: 43.303, lon: 5.381 }]);
  assert.equal(route.resource, 'bdtopo-pgr');
  assert.ok(Math.abs(route.km - 314.65) < 0.01 && route.steps.some(s => s.toll) && route.steps.some(s => s.hw && s.ref === 'A7'));
  const roads = R.hydrateRoads(fx('roads-a7.json.gz'));
  const t = R.routeToll(route, roads, { cls: 1 });
  assert.equal(t.known, true, JSON.stringify(t.missing));
  assert.equal(t.total, 28, 'Vienne (ticket) → Lançon (paiement), classe 1');
  assert.deepEqual(t.parts.map(p => [p.from.label, p.to.label]), [['Péage de Vienne', 'Péage de Lançon']]);
  assert.equal(R.routeToll(route, roads, { cls: 5 }).total, 17, 'moto (classe 5)');
  // Sorties de la chaussée sud uniquement, dans l'ordre (12 = Chanas, avant 13).
  const ex = T.exitsAlong(route, roads);
  const refs = ex.map(e => e.ref);
  assert.ok(refs.indexOf('12') >= 0 && refs.indexOf('12') < refs.indexOf('13'));
  assert.ok(!refs.includes('8'), 'sortie 8 : demi-échangeur, seulement vers le nord');
  assert.equal(refs.filter(r => r === '12').length, 1, 'le nœud de la chaussée d’en face est écarté');
  // Réseau non couvert (aucune gare connue) : total inconnu, jamais faux.
  const empty = R.hydrateRoads({ v: 1, j: [], g: [[ 'X', 'X', 0, 0, 0, '', null, null, null ]], c: [[0, 0, 1, 1, 1]], h: [] });
  const u = R.priceEvents([{ s: 1, gate: null, kind: 'enter' }, { s: 9, gate: null, kind: 'leave' }], empty);
  assert.equal(u.known, false);
});

test('analyse d’un trajet : aires du bon côté, sortie, vrai détour et péage en plus', async () => {
  mockFetch(fx('ign-lyon-marseille.json.gz'));
  const route = await IGN.route([{ lat: 45.7472, lon: 4.8412 }, { lat: 43.303, lon: 5.381 }]);
  const roads = R.hydrateRoads(fx('roads-a7.json.gz'));
  const now = Date.now();
  const st = (id, lat, lon, p, hw = false, addr = '') => ({ id, name: id, addr, city: 'X', cp: '', lat, lon, hw, fuels: { Gazole: { p, t: now } } });
  const stations = [
    st('chanas', 45.32128, 4.80769, 1.759),                                   // RN7, près de la sortie 12
    st('solaize', 45.652, 4.836, 2.099, true, 'AIRE DE SOLAIZE'),             // aire, côté sud
    st('serezin', 45.631, 4.819, 2.059, true, 'A7 AIRE DE SEREZIN DU RHONE'), // aire, côté nord
    st('montelimar', 44.516, 4.78, 2.049, true, 'AIRE DE MONTELIMAR OUEST'),
    st('lancon-est', 43.599, 5.159, 1.999, true, 'AIRE DE LANCON EST'),
    st('loin', 45.0, 5.6, 1.5)                                                // hors couloir
  ];
  const an = T.analyze(route, { fuel: 'Gazole', stations, roads, detourMax: 10 });
  const by = Object.fromEntries(an.cands.map(c => [c.s.id, c]));
  assert.deepEqual(Object.keys(by).sort(), ['chanas', 'montelimar', 'solaize']);
  assert.deepEqual(an.opposite.map(c => c.s.id).sort(), ['lancon-est', 'serezin']);
  assert.equal(by.chanas.type, 'exit');
  assert.equal(by.chanas.exit.ref, '12');
  T.evaluate(an, { liters: 50, conso: 6.5, manualToll: 0 });
  assert.equal(by.chanas.tollKnown, false, 'sans tarifs : péage en plus inconnu');
  // D'après les tarifs, avant tout vrai détour : ticket Vienne → Chanas puis Chanas → Lançon.
  T.estimateExitTolls(an, { roads, cls: 1, entry: null, baseToll: R.routeToll(route, roads, { cls: 1 }) });
  assert.deepEqual([by.chanas.exit.tollEst.extra, by.chanas.exit.tollEst.gate.label], [0.7, 'Chanas']);
  T.evaluate(an, { liters: 50, conso: 6.5 });
  assert.deepEqual([by.chanas.tollKnown, by.chanas.tollFrom], [true, 'tariff']);
  // Vrai détour IGN (sortie 12, station, retour) : +3,0 km, +7,4 min, péage 4,20 + 24,50 − 28,00 €.
  mockFetch(fx('ign-detour-chanas.json.gz'));
  const ends = T.detourEnds(an, by.chanas);
  const via = await IGN.route([ends.p1, by.chanas.s, ends.p2]);
  const base = R.routeToll(route, roads, { cls: 1 });
  const real = T.applyReal(an, by.chanas, via, ends, { roads, cls: 1, entry: null, baseToll: base });
  assert.ok(real.ok && Math.abs(real.km - 3.01) < 0.05 && Math.abs(real.min - 7.36) < 0.1, JSON.stringify(real));
  assert.equal(real.toll, 0.7);
  T.evaluate(an, { liters: 50, conso: 6.5 });
  const c = by.chanas;
  assert.ok(Math.abs(c.cost - (1.759 * 50 + 3.0144 * 0.065 * 1.759 + 0.7)) < 0.01);
  assert.equal(T.ranked(an)[0], c);
  assert.equal(T.bestAire(an).s.id, 'montelimar', 'aire la moins chère de votre côté');
  // Horizon de 75 min : Chanas (≈ 59 min, sortie de Lyon comprise) oui, Montélimar (≈ 2 h 03) non.
  const short = T.analyze(route, { fuel: 'Gazole', stations, roads, detourMax: 10, horizon: 75 });
  assert.ok(!short.cands.some(x => x.s.id === 'montelimar') && short.cands.some(x => x.s.id === 'chanas'));
  // Mode autoroute avec départ en route (km 50 parcourus) : Solaize est derrière.
  const later = T.analyze(route, { fuel: 'Gazole', stations, roads, detourMax: 10, ref: 'A7', from: 50, react: 2 });
  assert.ok(!later.cands.some(x => x.s.id === 'solaize'));
  assert.ok(Math.abs(T.progressOf(route, 45.30219, 4.81944, 40) - 57.4) < 1.5, 'suivi : position projetée sur le trajet');
});

test('couloir sur tout le trajet : voie express sans sorties connues (D301, cas Montsoult)', () => {
  const now = Date.now();
  // Trajet plein sud : route ordinaire (km 0-5), voie express D301 « type autoroutier » (km 5-15), route.
  const pts = (a, b) => Array.from({ length: 11 }, (_, i) => [a + (b - a) * i / 10, 2.3]);
  const route = G.buildRoute([
    { pts: pts(49.07, 49.025), km: 5, min: 6, ref: 'D9', toll: false, hw: false },
    { pts: pts(49.025, 48.935), km: 10, min: 7, ref: 'D301', toll: false, hw: true },
    { pts: pts(48.935, 48.89), km: 5, min: 6, ref: 'D931', toll: false, hw: false }
  ]);
  const st = (id, lat, lon) => ({ id, name: id, addr: '', city: 'X', cp: '', lat, lon, hw: false, fuels: { Gazole: { p: 1.8, t: now } } });
  const roads = R.hydrateRoads({ v: 1, j: [[46, 2, '1', '', '']], g: [], c: [], h: [] });   // sorties connues… ailleurs
  const stations = [
    st('accolee-droite', 48.98, 2.2994),   // 40 m à l'ouest = à droite en allant au sud
    st('accolee-gauche', 48.98, 2.3006),   // 40 m à l'est : de l'autre côté de la voie express
    st('a-1-km', 48.97, 2.313),            // 1 km de la voie express, aucune sortie connue
    st('debut', 49.05, 2.301), st('fin', 48.9, 2.301)
  ];
  const an = T.analyze(route, { fuel: 'Gazole', stations, roads, detourMax: 10 });
  const by = Object.fromEntries(an.cands.map(c => [c.s.id, c]));
  assert.deepEqual(Object.keys(by).sort(), ['a-1-km', 'accolee-droite', 'accolee-gauche', 'debut', 'fin'], 'aucune station du milieu écartée');
  assert.equal(by['accolee-droite'].type, 'route', 'accès direct depuis la voie express');
  assert.ok(by['accolee-droite'].est.min < 1);
  assert.equal(by['accolee-gauche'].type, 'exit', 'de l’autre côté : détour estimé prudent');
  assert.equal(by['a-1-km'].exit, null);
  // Une autoroute au sens strict (A…) ne donne pas d'accès direct.
  assert.ok(T.isMotorway({ ref: 'A7', toll: true }) && T.isMotorway({ ref: 'A86', toll: false }) && !T.isMotorway({ ref: 'D301', toll: false }));
  T.evaluate(an, { liters: 50, conso: 6.5 });
  // Plan des vrais détours : les meilleures, puis une station par tranche dans l'ordre du trajet.
  const plan = T.realPlan(an, { top: 1 });
  const ats = plan.slice(1).map(c => c.at);
  assert.deepEqual(ats, [...ats].sort((a, b) => a - b), 'balayage dans l’ordre du trajet');
  assert.ok(new Set(plan.map(c => Math.floor(c.at / 10))).size >= 2, 'plusieurs tranches couvertes');
  assert.ok(T.representatives(an).length >= 3);
});

test('file IGN : une demande prioritaire passe devant le balayage', async () => {
  const order = [];
  const doc = fx('ign-detour-chanas.json.gz');
  globalThis.fetch = async url => { order.push(new URL(url).searchParams.get('start')); await new Promise(r => setTimeout(r, 5)); return { ok: true, status: 200, json: async () => doc }; };
  const p = (i, priority) => IGN.route([{ lat: 45, lon: 4 + i / 100 }, { lat: 44, lon: 4 }], { resources: ['bdtopo-osrm'], priority });
  const all = [p(1), p(2), p(3), p(9, true)];
  await Promise.all(all);
  assert.deepEqual(order.map(s => s.split(',')[0]), ['4.010000', '4.090000', '4.020000', '4.030000']);
});

test('IGN muet : délai dépassé, moteur suivant, file jamais bloquée', async () => {
  const doc = fx('ign-detour-chanas.json.gz');
  const seen = [];
  globalThis.fetch = (url, { signal } = {}) => {
    const res = new URL(url).searchParams.get('resource');
    seen.push(res);
    if (res === 'bdtopo-pgr') return new Promise((_, rej) => signal.addEventListener('abort', () => rej(new DOMException('a', 'AbortError'))));
    return Promise.resolve({ ok: true, status: 200, json: async () => doc });
  };
  const r = await IGN.route([{ lat: 45, lon: 4 }, { lat: 44, lon: 4 }], { timeout: 60 });
  assert.equal(r.resource, 'bdtopo-osrm', 'moteur détaillé muet -> moteur suivant');
  assert.deepEqual(seen, ['bdtopo-pgr', 'bdtopo-osrm']);
  // Annulation par l'écran (changement de page) : AbortError, pas de repli.
  const ac = new AbortController();
  const p = IGN.route([{ lat: 45, lon: 4 }, { lat: 44, lon: 4 }], { signal: ac.signal, resources: ['bdtopo-pgr'], timeout: 5000 });
  setTimeout(() => ac.abort(), 20);
  await assert.rejects(p, e => e.name === 'AbortError');
});

// ---------------------------------------------------------------------------
// Itinéraires alternatifs (trajet A → B : le plus rapide, sans péage, sans autoroute, secours)
// ---------------------------------------------------------------------------

// Trajet vers le sud le long d'un méridien (lon), de lat a à lat b, avec étapes éventuelles.
const south = (lon, a = 45, b = 44, n = 21) => Array.from({ length: n }, (_, i) => [a + (b - a) * i / (n - 1), lon]);
const mkRoute = (pts, min, extra = {}) => G.buildRoute([{ pts, km: 0, min, ref: '', toll: false, hw: false, ...extra }], { min, resource: 'bdtopo-pgr' });

test('itinéraires alternatifs : ressemblance des tracés, point décalé, aller-retour retiré', () => {
  const a = mkRoute(south(5), 60);
  assert.equal(G.overlapShare(a, mkRoute(south(5), 60)), 1, 'même tracé');
  assert.equal(G.overlapShare(a, mkRoute(south(5.05), 60)), 0, 'tracé parallèle à ~4 km : aucun tronçon commun');
  // Moitié commune puis bifurcation vers l'est.
  const half = mkRoute([...south(5, 45, 44.5, 11), ...Array.from({ length: 10 }, (_, i) => [44.5 - (i + 1) * 0.05, 5 + (i + 1) * 0.05])], 60);
  const sh = G.overlapShare(half, a);
  assert.ok(sh > 0.3 && sh < 0.55, `moitié commune (${sh.toFixed(2)})`);
  const o = G.offsetPoint(45, 5, 90, 10);
  assert.ok(Math.abs(o.lat - 45) < 1e-9 && Math.abs(H.hav(45, 5, o.lat, o.lon) - 10) < 0.05, '10 km plein est');
  // Point de passage accroché à une impasse : aller-retour de 1 km vers l'est au km 55, retiré.
  const spurPts = [...south(5, 45, 44.5, 11), [44.5, 5.00635], [44.5, 5.0127], [44.5, 5.00635], [44.5, 5], ...south(5, 44.5, 44, 11).slice(1)];
  const r = mkRoute(spurPts, 60);
  const sp = G.spurAt(r, 44.5, 5.0127);
  assert.ok(Math.abs(sp.km - 2) < 0.05, `aller-retour de 2 km (${sp.km.toFixed(2)})`);
  assert.equal(G.spurAt(a, 44.5, 5.05).km, 0, 'pas d’aller-retour sur un tracé droit');
  const cut = G.cutSpur(r, sp);
  assert.equal(cut.lat.length, r.lat.length - 4);
  assert.equal(cut.seg.length, cut.lat.length - 1);
  assert.ok(Math.abs(cut.cum.at(-1) - a.cum.at(-1)) < 0.01 && Math.abs(cut.km - (r.km - sp.km)) < 1e-9, 'longueur sans l’impasse');
  assert.ok(cut.cum.every((v, i) => !i || v >= cut.cum[i - 1]) && cut.tm.every((v, i) => !i || v >= cut.tm[i - 1]), 'distances et durées croissantes');
  assert.ok(G.project(cut, 44.25, 5.001, 1), 'index spatial reconstruit');
});

test('itinéraires alternatifs : verdicts, point de passage de l’itinéraire bis, grands axes', () => {
  const main = mkRoute(south(5), 60), kind = T.ALT_KINDS.find(k => k.id === 'peage');
  assert.deepEqual(T.altVerdict(mkRoute(south(5), 70), [main], kind), { ok: false, why: 'same', same: 0 });
  assert.equal(T.altVerdict(mkRoute(south(5.05), 200), [main], kind).why, 'slow', 'plus de 3 fois plus long');
  assert.equal(T.altVerdict(mkRoute(south(5.05), 90), [main], kind).ok, true);
  // Symétrique : un tracé contenu dans un plus long (même chemin + crochet) est le même itinéraire.
  const loop = mkRoute([...south(5, 45, 44.6, 9), [44.55, 5.3], [44.45, 5.3], ...south(5, 44.4, 44, 9)], 90);
  const inner = mkRoute(south(5), 60);
  assert.ok(G.overlapShare(loop, inner) < T.ALT_SAME && G.overlapShare(inner, loop) >= T.ALT_SAME, 'recouvrement asymétrique');
  assert.equal(T.altVerdict(loop, [inner], kind).why, 'same');
  // Itinéraire payant sur un court passage (viaduc) : « sans péage » presque identique reste proposé.
  const viaduc = G.buildRoute([{ pts: south(5, 45, 44.5, 11), km: 55, min: 30, ref: 'A75', toll: false, hw: true }, { pts: south(5, 44.5, 44.45, 3), km: 5.5, min: 3, ref: 'A75', toll: true, hw: true }, { pts: south(5, 44.45, 44, 10), km: 50, min: 27, ref: 'A75', toll: false, hw: true }], { min: 60 });
  const town = mkRoute([...south(5, 45, 44.5, 11), [44.475, 5.03], ...south(5, 44.45, 44, 10)], 70);
  assert.ok(T.hasToll(viaduc) && !T.hasToll(town));
  assert.equal(T.altVerdict(town, [viaduc], kind).ok, true, 'détour par la ville pour éviter le viaduc payant');
  assert.equal(T.altVerdict(town, [viaduc], T.ALT_KINDS.find(k => k.id === 'autoroute')).why, 'same', 'règle ordinaire pour les autres candidats');
  const court = T.ALT_KINDS.find(k => k.id === 'court');
  assert.equal(T.altVerdict(mkRoute(south(5.05), 70), [main], court).why, 'longer', '« le plus court » doit l’être vraiment');
  // Vers le sud, la gauche est à l'est ; décalage de 20 % des 111 km à vol d'oiseau.
  const g = T.bisVia(main, 1), d = T.bisVia(main, -1);
  assert.ok(g.lon > 5 && d.lon < 5 && Math.abs(g.lat - 44.5) < 0.01);
  assert.ok(Math.abs(H.hav(44.5, 5, g.lat, g.lon) - 22.2) < 0.3);
  // Contraintes au format attendu par l'IGN (importance : nombre, sinon « NOT a number »).
  assert.deepEqual(kind.constraints, [{ constraintType: 'banned', key: 'waytype', operator: '=', value: 'autoroute' }]);
  assert.equal(typeof court.constraints[0].value, 'number');
  const steps = [['N7', 30], ['A7', 60], ['D1', 5], ['', 5]].map(([ref, km], i) => ({ pts: south(5, 45 - i * 0.2, 44.8 - i * 0.2, 3), km, min: km, ref, toll: false, hw: false }));
  assert.deepEqual(T.mainRoads(G.buildRoute(steps, { km: 100 })), ['N7', 'A7'], 'numéros ≥ 15 % du trajet, dans l’ordre du trajet');
});

test('itinéraires alternatifs : candidats lancés d’avance, secours seulement si besoin, au plus 3', async () => {
  const main = mkRoute(south(5), 60);
  let mainDone = false;
  const calls = [];
  const byKind = {
    autoroute: () => mkRoute(south(5.1), 150),                       // distinct
    peage: () => mkRoute(south(5), 61),                              // identique au plus rapide (trajet sans péage)
    court: () => mkRoute(south(4.95), 70),                           // plus long : écarté
  };
  const fn = async (pts, o) => {
    const k = o.optimization === 'shortest' ? 'court' : o.constraints?.[0]?.key === 'nature' ? 'autoroute' : o.constraints ? 'peage' : 'bis';
    calls.push({ k, early: !mainDone, n: pts.length });
    if (k === 'bis') {
      const via = pts[1];
      // Côté gauche : impasse de 3 km (refusé) ; côté droit : vrai détour par le point.
      if (via.lon > 5) return mkRoute([...south(5, 45, 44.5, 11), [44.5, 5.019], [44.5, 5.038], [44.5, 5.019], ...south(5, 44.5, 44, 11)], 70);
      return mkRoute([[45, 5], [44.75, 4.9], [via.lat, via.lon], [44.25, 4.9], [44, 5]], 80);
    }
    return byKind[k]();
  };
  const mainP = new Promise(res => setTimeout(() => { mainDone = true; res(main); }, 20));
  const seen = [];
  const out = await T.alternatives([{ lat: 45, lon: 5 }, { lat: 44, lon: 5 }], mainP, fn, { onUpdate: l => seen.push(l.length) });
  assert.deepEqual(calls.filter(c => c.early).map(c => c.k).sort(), ['autoroute', 'peage'], 'les deux candidats principaux partent avec le plus rapide');
  assert.deepEqual(out.map(r => [r.kind.id, r.ok, r.why || '']), [['peage', false, 'same'], ['autoroute', true, ''], ['court', false, 'longer'], ['bis-g', false, 'detour'], ['bis-d', true, '']]);
  assert.equal(calls.find(c => c.k === 'bis').n, 3, 'départ, point de passage, arrivée');
  assert.deepEqual(seen, [1, 2, 3, 4, 5], 'affichage mis à jour à chaque candidat');
  // Deux itinéraires distincts trouvés d'emblée : aucun secours demandé.
  calls.length = 0;
  byKind.peage = () => mkRoute(south(5.05), 90);
  const out2 = await T.alternatives([{ lat: 45, lon: 5 }, { lat: 44, lon: 5 }], Promise.resolve(main), fn);
  assert.deepEqual(out2.map(r => r.kind.id), ['peage', 'autoroute']);
  assert.ok(!calls.some(c => c.k === 'court' || c.k === 'bis'));
  // Service en panne pour un candidat : noté, les suivants sont essayés ; annulation propagée.
  byKind.peage = () => { throw Object.assign(new Error('HTTP 502'), { kind: 'http' }); };
  const out3 = await T.alternatives([{ lat: 45, lon: 5 }, { lat: 44, lon: 5 }], Promise.resolve(main), fn);
  assert.deepEqual([out3[0].why, out3[1].ok], ['error', true]);
  byKind.peage = () => { throw new DOMException('Annulé', 'AbortError'); };
  await assert.rejects(T.alternatives([{ lat: 45, lon: 5 }, { lat: 44, lon: 5 }], Promise.resolve(main), fn), e => e.name === 'AbortError');
});

test('IGN : contraintes et critère transmis, file des itinéraires alternatifs indépendante', async () => {
  const doc = fx('ign-detour-chanas.json.gz');
  const urls = [];
  let release;
  globalThis.fetch = async url => {
    const u = new URL(url);
    urls.push(u);
    if (u.searchParams.get('start').startsWith('1.')) await new Promise(r => { release = r; });   // calcul long (file principale)
    return { ok: true, status: 200, json: async () => doc };
  };
  const slow = IGN.route([{ lat: 45, lon: 1 }, { lat: 44, lon: 1 }], { resources: ['bdtopo-pgr'] });
  while (!release) await new Promise(r => setTimeout(r, 10));   // calcul long effectivement parti
  const kind = T.ALT_KINDS.find(k => k.id === 'court');
  const alt = await IGN.route([{ lat: 45, lon: 2 }, { lat: 44, lon: 2 }], { lane: 'alt', resources: ['bdtopo-pgr'], optimization: kind.optimization, constraints: kind.constraints });
  assert.ok(alt.lat.length > 1, 'servi pendant le calcul long de la file principale');
  const u = urls.find(x => x.searchParams.get('start').startsWith('2.'));
  assert.equal(u.searchParams.get('optimization'), 'shortest');
  assert.deepEqual(JSON.parse(u.searchParams.get('constraints')), { constraintType: 'banned', key: 'importance', operator: '>=', value: 4 });
  assert.equal(urls.find(x => x.searchParams.get('start').startsWith('1.')).searchParams.get('constraints'), null, 'sans contrainte par défaut');
  release();
  await slow;
});
