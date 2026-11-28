// tripview.js — Écrans « Sur mon trajet » (#t) et « Sur l'autoroute » (#a) : saisie, détection de
// l'autoroute (GPS + IGN), résultats (frise du trajet, classement par coût réel), vrais détours
// calculés en arrière-plan, suivi en direct de la position, bandeau « Vous roulez sur l'A7 » de l'accueil.
import { state, prefs, tripParams, pushRecent, PAGE, TOLL_CLASSES, PRICE_EPS } from './state.js';
import { $, E, ICON, notice, loader, fmtEur2, fmtEurSigned, fmtRoadKm, fmtMin, cardinal, bearing, hav, norm, titleCase, plural, toast } from './helpers.js';
import { fuelChips } from './filters.js';
import { sortFuelFor, markersFor } from './lists.js';
import { ptag, classFor } from './prices.js';
import { mapSlot, renderMap, mapFocus, mapFitAll } from './map.js';
import { go, setHeader, setTitle, shareBtn, tripHash, highwayHash, nearHash } from './navigation.js';
import { route as ignRoute, motorwaysNear, TIMEOUT } from './ign.js';
import { loadRoads, routeToll, entryCandidates, startsOnToll, tollEvents } from './roads.js';
import { analyze, evaluate, estimateExitTolls, ranked, considered, representatives, bestNoDetour, bestAire, realPlan, detourEnds, applyReal, progressOf } from './trip.js';
import { simplify, timeAt, sections, pointAt, stepAt } from './geo.js';
import { sampleMotion, compassHeading, pickCarriageway, directionTo, watchPosition, stopWatch, MOVING_KMH } from './gps.js';
import { markLive } from './sources.js';
import { openSettings } from './settings.js';
import { recentTripRow } from './search.js';

const ME = 'Ma position';
const REAL_MAX = 150;           // vrais détours calculés au plus par trajet (~0,5 s chacun)
const LIVE_PAINT_MS = 8000;     // suivi en direct : redessin au plus toutes les 8 s
const placeLabel = p => (p.label === ME ? ME : titleCase(p.label));

// ---------------------------------------------------------------------------
// Saisie du trajet (#t)
// ---------------------------------------------------------------------------

const field = (k, label, v) => `<div class="tf-row">
    <span class="tf-dot tf-${k}" aria-hidden="true">${k.toUpperCase()}</span>
    <label class="sr-only" for="tf-${k}">${label}</label>
    <input type="search" id="tf-${k}" class="inp" data-input="trip-q" data-f="${k}" placeholder="${label} : ville, adresse…" value="${E(v?.label || '')}" autocomplete="off" enterkeyhint="${k === 'a' ? 'next' : 'go'}" spellcheck="false">
    ${k === 'a' ? `<button type="button" class="btn btn-sm tf-me" data-act="trip-me">${ICON.gps}<span>Ma position</span></button>` : ''}
  </div>`;

export function renderTripForm() {
  setHeader('Sur mon trajet', 'Les stations les plus intéressantes entre un départ et une arrivée');
  const f = state.tripForm;
  // Position récente connue : départ prérempli (le plus direct), modifiable.
  if (!f.a && state.geo && Date.now() - state.geo.t < 5 * 60000) f.a = { lat: +state.geo.lat.toFixed(5), lon: +state.geo.lon.toFixed(5), label: ME };
  const recents = prefs.recent.filter(r => r.t === 't' || r.t === 'a');
  $('d-body').innerHTML = `<div class="card trip-form">
      <div class="tf-pts">${field('a', 'Départ', f.a)}<button type="button" class="btn btn-g btn-i tf-swap" data-act="trip-swap" aria-label="Inverser le départ et l’arrivée" title="Inverser">${ICON.swap}</button>${field('b', 'Arrivée', f.b)}</div>
      <div id="tf-sugg" class="tf-sugg" aria-live="polite"></div>
      <button type="button" class="btn btn-p tf-go" data-act="trip-go">${ICON.trip} Voir les stations sur le trajet</button>
      <p class="tf-note">Le trajet est calculé par l’IGN : seuls le départ et l’arrivée lui sont transmis. Détour maximum ${prefs.trip.detour} min, horizon ${horizonTxt()} — <button type="button" class="btn-link" data-act="trip-settings">modifier</button>.</p>
    </div>
    <a class="card hw-teaser" href="#a">${ICON.highway}<span><b>Déjà sur l’autoroute ?</b><span>Stations de votre côté et près des prochaines sorties, péage compris.</span></span>${ICON.chev}</a>
    ${recents.length ? `<section class="recent"><h2 class="sec-l">${ICON.history} Récents</h2><div class="card card-list" id="tf-recent"></div></section>` : ''}`;
  if (recents.length) $('tf-recent').innerHTML = recents.map(recentTripRow).join('');
  if (!f.a) $('tf-a')?.focus(); else if (!f.b) $('tf-b')?.focus();
}
const horizonTxt = () => (prefs.trip.horizon ? fmtMin(prefs.trip.horizon) : 'tout le trajet');

// Villes connues localement (stations) : suggestions immédiates et secours si Nominatim ne répond pas.
let cityIdx = null, cityVer = -1;
function cities() {
  if (cityVer === state.dataVersion && cityIdx) return cityIdx;
  const m = new Map();
  for (const s of state.db.list) {
    if (!s.city) continue;
    const k = norm(s.city) + '|' + s.deptCode;
    let c = m.get(k); if (!c) m.set(k, c = { name: s.city, dept: s.deptCode, n: 0, lat: 0, lon: 0, key: norm(s.city) });
    c.n++; c.lat += s.lat; c.lon += s.lon;
  }
  cityIdx = [...m.values()].map(c => ({ ...c, lat: c.lat / c.n, lon: c.lon / c.n })).sort((a, b) => b.n - a.n);
  cityVer = state.dataVersion;
  return cityIdx;
}
const geoCache = new Map();
let qT = null, qAC = null;

export function onTripInput(el) {
  const k = el.dataset.f;
  state.tripForm.field = k;
  state.tripForm[k] = null;
  clearTimeout(qT);
  qT = setTimeout(() => suggest(k, el.value), 250);
}
async function suggest(k, q) {
  const box = $('tf-sugg'); if (!box) return;
  qAC?.abort();
  const ac = qAC = new AbortController();
  const n = norm(q);
  if (n.length < 2) { box.innerHTML = ''; return; }
  const opt = (p, sub) => `<button type="button" class="tf-opt" data-act="trip-pick" data-f="${k}" data-lat="${p.lat}" data-lon="${p.lon}" data-label="${E(p.label)}"><span class="tf-opt-n">${E(p.label)}</span>${sub ? `<span class="tf-opt-s">${E(sub)}</span>` : ''}</button>`;
  const local = cities().filter(c => c.key.startsWith(n) || (n.length > 3 && c.key.includes(n))).slice(0, 4)
    .map(c => opt({ lat: +c.lat.toFixed(5), lon: +c.lon.toFixed(5), label: titleCase(c.name) }, `${c.dept ? `${c.dept} · ` : ''}${plural(c.n, 'station', 'stations')}`));
  const paint = (osm, pending) => {
    if (ac.signal.aborted || !$('tf-sugg')) return;
    const all = [...osm, ...local];
    $('tf-sugg').innerHTML = all.length || pending ? `<div class="card card-list tf-list" role="listbox" aria-label="Suggestions">${all.join('')}${pending ? `<div class="tf-pending">${loader('Recherche d’adresses…')}</div>` : ''}</div>` : notice('Lieu introuvable', 'Essayez une ville ou un code postal.', 'notice-sm');
  };
  paint([], true);
  let osm = [];
  try {
    if (!geoCache.has(n)) {
      const tm = setTimeout(() => ac.abort(), 8000);   // Nominatim lent : les villes locales suffisent
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(q)}&countrycodes=fr&limit=5&accept-language=fr`, { signal: ac.signal }).finally(() => clearTimeout(tm));
      markLive('nominatim', r.ok, r.ok ? '' : `HTTP ${r.status}`);
      if (r.ok) geoCache.set(n, await r.json());
    }
    osm = (geoCache.get(n) || []).map(p => {
      const name = (p.name || p.display_name.split(',')[0]).trim();
      return opt({ lat: +(+p.lat).toFixed(5), lon: +(+p.lon).toFixed(5), label: name }, p.display_name.split(',').slice(1, -2).join(',').trim());
    });
  } catch (e) {
    if (e.name === 'AbortError' && qAC !== ac) return;   // nouvelle saisie : réponse périmée
    markLive('nominatim', false, e.name === 'AbortError' ? 'Délai dépassé' : e.message);
  }
  if (qAC !== ac) return;
  paint(osm, false);
}
export function pickPlace(el) {
  const k = el.dataset.f;
  const p = { lat: +el.dataset.lat, lon: +el.dataset.lon, label: el.dataset.label };
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return;
  state.tripForm[k] = p;
  const inp = $(`tf-${k}`); if (inp) inp.value = p.label;
  if ($('tf-sugg')) $('tf-sugg').innerHTML = '';
  const other = k === 'a' ? 'b' : 'a';
  if (state.tripForm[other]) submitTrip(); else $(`tf-${other}`)?.focus();
}
export function pickFirstPlace() { const b = document.querySelector('#tf-sugg .tf-opt'); if (b) pickPlace(b); else submitTrip(); }
export function useMyPosition() {
  const set = g => { state.tripForm.a = { lat: +g.lat.toFixed(5), lon: +g.lon.toFixed(5), label: ME }; const i = $('tf-a'); if (i) i.value = ME; if (state.tripForm.b) submitTrip(); else $('tf-b')?.focus(); };
  if (state.geo && Date.now() - state.geo.t < 5 * 60000) { set(state.geo); return; }
  if (!navigator.geolocation) { toast('Géolocalisation non disponible'); return; }
  toast('Localisation en cours…');
  navigator.geolocation.getCurrentPosition(p => { state.geo = { lat: p.coords.latitude, lon: p.coords.longitude, t: Date.now() }; set(state.geo); },
    e => toast(e?.code === 1 ? 'Accès à la position refusé' : 'Position introuvable'), { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 });
}
export function swapPlaces() {
  const f = state.tripForm;
  [f.a, f.b] = [f.b, f.a];
  const a = $('tf-a'), b = $('tf-b');
  if (a && b) [a.value, b.value] = [f.a?.label || '', f.b?.label || ''];
}
export function submitTrip() {
  const { a, b } = state.tripForm;
  if (!a || !b) { toast(!a ? 'Choisissez le départ dans la liste' : 'Choisissez l’arrivée dans la liste'); $(!a ? 'tf-a' : 'tf-b')?.focus(); return; }
  if (hav(a.lat, a.lon, b.lat, b.lon) < 0.5) { toast('Le départ et l’arrivée sont au même endroit'); return; }
  go(tripHash(a, b));
}

// ---------------------------------------------------------------------------
// Mode autoroute (#a) : détection par la position, ou choix manuel
// ---------------------------------------------------------------------------

export function renderHighwayForm() {
  setHeader('Sur l’autoroute', 'Stations de votre côté et près des prochaines sorties');
  $('d-body').innerHTML = `<section class="card hw-detect" aria-labelledby="hw-detect-t">
      <h2 id="hw-detect-t" class="card-t">${ICON.gps} Je roule sur l’autoroute</h2>
      <p class="m-sec-desc">Carbu’Web prend 3 positions pour connaître votre sens de circulation, puis repère l’autoroute et votre chaussée. Vous voyez les aires de votre côté et les stations près des sorties, péage compris.</p>
      <button type="button" class="btn btn-p" data-act="hw-detect">${ICON.gps} Détecter mon autoroute</button>
      <div id="hw-status" class="hw-status" aria-live="polite"></div>
    </section>
    <section class="hw-pick" aria-labelledby="hw-pick-t">
      <div class="sec-h"><h2 id="hw-pick-t" class="sec-l">Ou choisissez l’autoroute et le sens</h2></div>
      <div class="hw-pick-ctl">
        <div class="seg" role="group" aria-label="Point de départ">
          <button type="button" class="seg-b" data-act="hw-origin" data-v="start" aria-pressed="${state.hwOrigin !== 'me'}">Tout le trajet</button>
          <button type="button" class="seg-b" data-act="hw-origin" data-v="me" aria-pressed="${state.hwOrigin === 'me'}">Depuis ma position</button>
        </div>
        <label class="sr-only" for="hw-q">Filtrer les autoroutes</label>
        <input type="search" id="hw-q" class="inp inp-sm hw-q" data-input="hw-q" placeholder="A7, Lyon, Bordeaux…" autocomplete="off">
      </div>
      <div id="hw-list">${loader('Chargement des autoroutes…')}</div>
    </section>`;
  loadRoads().then(() => { if (state.route?.view === 'hwform') renderHighwayList(); });
  // Permission déjà accordée : détection immédiate, sans geste supplémentaire.
  navigator.permissions?.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted' && state.route?.view === 'hwform') detectHighway(); }).catch(() => {});
}

export function renderHighwayList() {
  const box = $('hw-list'); if (!box) return;
  const roads = state.roads;
  if (!roads?.highways.length) { box.innerHTML = notice('Liste des autoroutes indisponible', 'Les données autoroutes n’ont pas pu être chargées. Utilisez « Sur mon trajet » avec votre destination.', 'notice-sm'); return; }
  const q = norm($('hw-q')?.value || '');
  const from = state.hwOrigin === 'me' && state.geo ? { lat: state.geo.lat, lon: state.geo.lon, label: ME } : null;
  const list = roads.highways.filter(h => !q || norm(`${h.ref} ${h.a.label} ${h.b.label}`).includes(q) || norm(h.ref) === q.replace(/\s/g, ''));
  const dirBtn = (h, dir) => {
    const t = dir ? h.b : h.a, o = dir ? h.a : h.b;
    const c = cardinal(bearing(o.lat, o.lon, t.lat, t.lon));
    return `<a class="btn btn-sm hw-dir" href="${highwayHash(h.ref, dir, from)}"><span aria-hidden="true">${c.arrow}</span> ${c.name} <span class="hw-dir-to">vers ${E(titleCase(t.label))}</span></a>`;
  };
  box.innerHTML = list.length ? `<div class="card card-list">${list.map(h => `<div class="hw-row">
      <span class="hw-ref">${E(h.ref)}</span>
      <span class="hw-info"><b>${E(titleCase(h.a.label))} ↔ ${E(titleCase(h.b.label))}</b><span>≈ ${Math.round(h.km)} km</span></span>
      <span class="hw-dirs">${dirBtn(h, 1)}${dirBtn(h, 0)}</span>
    </div>`).join('')}</div>` : notice('Aucune autoroute', 'Essayez un numéro (A7) ou une ville.', 'notice-sm');
}
export function setHwOrigin(v) {
  state.hwOrigin = v === 'me' ? 'me' : 'start';
  document.querySelectorAll('[data-act="hw-origin"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === state.hwOrigin)));
  if (state.hwOrigin === 'me' && !(state.geo && Date.now() - state.geo.t < 5 * 60000)) {
    navigator.geolocation?.getCurrentPosition(p => { state.geo = { lat: p.coords.latitude, lon: p.coords.longitude, t: Date.now() }; renderHighwayList(); },
      () => { toast('Position indisponible : départ au début de l’autoroute'); setHwOrigin('start'); }, { timeout: 12000, maximumAge: 60000 });
  }
  renderHighwayList();
}

// Détection : 3 positions → vitesse et cap (boussole à l'arrêt) → chaussée IGN → autoroute et sens.
let detectReq = 0;
export async function detectHighway({ silent = false } = {}) {
  const req = ++detectReq;
  const status = (html, cls = '') => { if (!silent && req === detectReq) { const el = $('hw-status'); if (el) el.innerHTML = `<div class="hw-st ${cls}">${html}</div>`; } };
  try {
    status(loader('Position 1 sur 3…'));
    const m = await sampleMotion({ n: 3, onFix: (i, n) => status(loader(i < n ? `Position ${i + 1} sur ${n}…` : 'Analyse du déplacement…')) });
    if (req !== detectReq) return null;
    state.geo = { lat: m.lat, lon: m.lon, t: Date.now() };
    state.motion = m;
    let heading = m.moving ? m.heading : null;
    if (heading == null && !silent) { status(loader('À l’arrêt : lecture de la boussole…')); heading = await compassHeading(); }
    status(loader('Recherche de l’autoroute (IGN)…'));
    const [roads, feats] = await Promise.all([loadRoads(), motorwaysNear(m.lat, m.lon, { radius: Math.min(400, Math.max(150, (m.acc || 50) * 2)) })]);
    if (req !== detectReq) return null;
    const cw = pickCarriageway(feats, m.lat, m.lon, heading);
    if (!cw) { status(`<b>Aucune autoroute sous votre position</b><span>Choisissez une autoroute ci-dessous, ou cherchez les stations <a href="${nearHash(m.lat, m.lon, ME)}">autour de vous</a>.</span>`, 'hw-st-warn'); return null; }
    const hw = roads?.highway(cw.ref);
    if (!hw) { status(`<b>Vous êtes sur l’${E(cw.ref)}</b><span>Cette autoroute n’est pas dans la liste : indiquez votre destination dans « <a href="#t">Sur mon trajet</a> ».</span>`, 'hw-st-warn'); return null; }
    const dir = directionTo(hw, m.lat, m.lon, cw.bearing);
    const c = cardinal(cw.bearing);
    const res = { ref: cw.ref, dir, hw, motion: m, card: c, sure: cw.sure, from: { lat: +m.lat.toFixed(5), lon: +m.lon.toFixed(5), label: ME } };
    if (!silent) {
      status(`<b>${E(cw.ref)} ${c.arrow} ${c.name} · vers ${E(titleCase((dir ? hw.b : hw.a).label))}</b><span>${m.moving ? `${m.speed} km/h` : 'À l’arrêt'}${cw.sure ? '' : ' · sens à confirmer'}</span>`, 'hw-st-ok');
      go(highwayHash(cw.ref, dir, res.from));
    }
    return res;
  } catch (e) {
    if (req !== detectReq) return null;
    const msg = e?.code === 1 ? 'L’accès à la position a été refusé : autorisez-le dans les réglages du navigateur, ou choisissez l’autoroute ci-dessous.'
      : e?.kind || e?.name === 'TypeError' ? 'Le service de l’IGN ne répond pas : choisissez l’autoroute ci-dessous.'
        : 'Position introuvable pour le moment : réessayez ou choisissez l’autoroute ci-dessous.';
    status(`<b>Détection impossible</b><span>${E(msg)}</span>`, 'hw-st-warn');
    return null;
  }
}

// Bandeau de l'accueil : « Vous roulez sur l'A7 ↓ Sud » (position déjà autorisée, en mouvement rapide).
let bannerAt = 0;
export async function homeHighwayBanner() {
  const box = $('hw-banner'); if (!box) return;
  if (Date.now() - bannerAt < 120000) return;
  bannerAt = Date.now();
  try {
    const p = await navigator.permissions?.query({ name: 'geolocation' });
    if (p?.state !== 'granted') return;
    const m = await sampleMotion({ n: 3, timeout: 10000 });
    state.geo = { lat: m.lat, lon: m.lon, t: Date.now() }; state.motion = m;
    if (!m.moving || m.speed < 60) return;
    const [roads, feats] = await Promise.all([loadRoads(), motorwaysNear(m.lat, m.lon, { radius: 200 })]);
    const cw = pickCarriageway(feats, m.lat, m.lon, m.heading);
    const hw = cw && roads?.highway(cw.ref);
    if (!hw || state.route?.view !== 'home') return;
    const dir = directionTo(hw, m.lat, m.lon, cw.bearing), c = cardinal(cw.bearing);
    box.innerHTML = `<a class="hw-banner" href="${highwayHash(cw.ref, dir, { lat: m.lat, lon: m.lon, label: ME })}">${ICON.highway}<span><b>Vous roulez sur l’${E(cw.ref)} ${c.arrow} ${c.name}</b><span>vers ${E(titleCase((dir ? hw.b : hw.a).label))} · voir les stations devant vous</span></span>${ICON.chev}</a>`;
    box.classList.remove('hidden');
  } catch { /* bandeau facultatif */ }
}

// ---------------------------------------------------------------------------
// Résultats (#t/… et #a/…)
// ---------------------------------------------------------------------------
//
// Déroulé : tracé rapide (bdtopo-osrm, ~1 s) affiché tout de suite, puis tracé détaillé (bdtopo-pgr :
// autoroutes, sections payantes) qui le remplace ; ensuite, balayage des vrais détours sur tout le trajet
// (realPlan) avec barre de progression. Survoler une station montre le trajet avec cette étape sur la
// carte ; la choisir (clic) cadre l'étape et propose « Y aller », le trajet complet avec l'étape, la fiche.

export const renderTrip = r => renderResults(r);
export const renderHighway = r => renderResults(r);

function isLive(r) { return (r.view === 'trip' ? r.a : r.from)?.label === ME; }

function renderResults(r) {
  const key = JSON.stringify(r);
  let t = state.trip;
  if (t?.key !== key) {
    leaveTrip();
    t = state.trip = {
      key, r, mode: r.view === 'trip' ? 'trip' : 'hw', status: 'loading', phase: 'roads', route: null, precise: false, final: false,
      roads: null, vias: new Map(), directs: new Map(), failed: new Set(), inflight: new Map(), from: 0, react: 0, live: isLive(r), off: 0,
      realBusy: false, realN: 0, planLeft: 0
    };
    state.tripView = t.mode === 'hw' ? 'line' : 'rank';
    state.tripLiters = null;
    state.tripSel = null;
    if (t.live && state.motion && Date.now() - state.motion.t < 120000) t.react = reactKm(state.motion.speed);
    compute(t);
  }
  header(t);
  const fuel = sortFuelFor(false);
  const liters = state.tripLiters || tripParams().liters;
  $('d-body').innerHTML = `<div id="trip-live" class="trip-live hidden" aria-live="polite"></div>
    <div class="toolbar card">
      ${fuelChips()}
      <div class="toolbar-row">
        <div class="sort-w"><label class="sort-l" for="trip-fuel">Plein de</label><select id="trip-fuel" class="inp inp-sm" data-change="sort">${prefs.fuels.map(f => `<option value="${f}"${f === fuel ? ' selected' : ''}>${f}</option>`).join('')}</select></div>
        <div class="sort-w"><label class="sort-l" for="trip-liters">Litres</label><input type="number" id="trip-liters" class="inp inp-sm inp-num" min="1" max="999" step="1" inputmode="numeric" value="${Math.round(liters)}" data-input="trip-liters"></div>
        <button type="button" class="chip chip-ghost trip-set" data-act="trip-settings">Détour ≤ ${prefs.trip.detour} min · ${prefs.trip.horizon ? `horizon ${fmtMin(prefs.trip.horizon)}` : 'tout le trajet'}</button>
      </div>
    </div>
    <div id="trip-prog" class="trip-prog" aria-live="polite"></div>
    <div id="trip-sum"></div>
    <div id="trip-best"></div>
    <div id="trip-tabs" class="seg trip-tabs" role="group" aria-label="Présentation">
      <button type="button" class="seg-b" data-act="trip-view" data-v="line" aria-pressed="${state.tripView === 'line'}">Sur le trajet</button>
      <button type="button" class="seg-b" data-act="trip-view" data-v="rank" aria-pressed="${state.tripView === 'rank'}">Classement</button>
    </div>
    <div class="split">
      <div class="split-side">${mapSlot('trip-map', 'd-map d-map-sticky')}</div>
      <div class="split-main" id="trip-list" aria-live="polite"></div>
    </div>`;
  paint(t);
}

function header(t) {
  const r = t.r;
  if (t.mode === 'trip') {
    setHeader(`${placeLabel(r.a)} → ${placeLabel(r.b)}`, t.route ? `${fmtRoadKm(t.route.km)} · ${fmtMin(t.route.min)}` : 'Calcul du trajet…', shareBtn());
    return;
  }
  const hw = state.roads?.highway(r.ref);
  if (!hw) { setHeader(`Autoroute ${r.ref}`, 'Chargement…', shareBtn()); return; }
  const dest = r.dir ? hw.b : hw.a, orig = r.dir ? hw.a : hw.b;
  const c = cardinal(bearing(orig.lat, orig.lon, dest.lat, dest.lon));
  const title = `${r.ref} ${c.arrow} ${c.name}`;
  setHeader(title, `vers ${titleCase(dest.label)}${r.from ? ` · depuis ${placeLabel(r.from)}` : ` · depuis ${titleCase(orig.label)}`}`,
    `<a class="btn btn-g btn-i" href="${highwayHash(r.ref, r.dir ? 0 : 1, r.from)}" aria-label="Sens inverse : vers ${E(titleCase(orig.label))}" title="Sens inverse">${ICON.swap}</a>${shareBtn()}`);
  setTitle(title);
}

const reactKm = kmh => Math.max(1.5, (kmh || 0) / 60);   // ~1 min de réaction à la vitesse actuelle
const onScreen = t => state.trip === t && state.route && JSON.stringify(state.route) === t.key;

async function compute(t) {
  const my = ++state.tripReq;
  t.ac = new AbortController();
  const r = t.r, signal = t.ac.signal;
  try {
    paintProgress(t);
    // Données autoroutes : attendues 8 s au plus (le mode autoroute en a besoin) ; un trajet A → B
    // démarre sans elles et les intègre à leur arrivée (sorties, péages).
    const roadsP = loadRoads();
    const roads = t.mode === 'hw' ? await roadsP : await Promise.race([roadsP, new Promise(res => setTimeout(() => res(undefined), 8000))]);
    if (my !== state.tripReq) return;
    t.roads = roads || null;
    if (roads === undefined) roadsP.then(rd => { if (rd && my === state.tripReq && !t.roads) { t.roads = rd; if (t.route) { tollSetup(t); schedulePaint(t); } } });
    let pts;
    if (t.mode === 'trip') pts = [r.a, r.b];
    else {
      const hw = roads?.highway(r.ref);
      if (!hw) throw Object.assign(new Error(roads ? `L’autoroute ${r.ref} n’est pas dans la liste.` : 'Les données autoroutes sont indisponibles.'), { kind: 'data' });
      pts = [r.from || (r.dir ? hw.a : hw.b), r.dir ? hw.b : hw.a];
      if (onScreen(t)) header(t);
    }
    t.phase = 'route';
    paint(t);
    // Les deux demandes partent ensemble (file IGN : la rapide d'abord).
    const fastP = ignRoute(pts, { signal, resources: ['bdtopo-osrm'] }).catch(e => e);
    const fullP = ignRoute(pts, { signal, resources: ['bdtopo-pgr'] }).catch(e => e);
    const fast = await fastP;
    if (my !== state.tripReq) return;
    if (fast?.lat && !t.route) { t.route = fast; ready(t, my, false); }
    t.phase = 'precise';
    paintProgress(t);
    let full = await fullP;
    if (my !== state.tripReq) return;
    // Moteur détaillé sans chemin (départ en zone piétonne, point mal accroché) : nouvel essai depuis les
    // extrémités du tracé rapide, qui sont sur une route ouverte aux voitures.
    if (!full?.lat && t.route && full?.kind !== 'network') {
      const a = { lat: t.route.lat[0], lon: t.route.lon[0] }, z = { lat: t.route.lat.at(-1), lon: t.route.lon.at(-1) };
      full = await ignRoute([a, z], { signal, resources: ['bdtopo-pgr'] }).catch(e => e);
      if (my !== state.tripReq) return;
    }
    if (!full?.lat && !t.route) full = await ignRoute(pts, { signal, resources: ['bdtopo-valhalla'] });
    if (full?.lat) t.route = full;
    if (!t.route) throw (full instanceof Error ? full : fast);
    t.precise = t.route.resource === 'bdtopo-pgr';
    ready(t, my, true);
  } catch (e) {
    if (e?.name === 'AbortError' || my !== state.tripReq) return;
    t.status = 'error'; t.err = e;
    paint(t);
  }
}

// Tracé disponible (rapide ou définitif) : péage, analyse, affichage ; au définitif, vrais détours.
function ready(t, my, final) {
  tollSetup(t);
  t.status = 'ready';
  t.final = final;
  t.vias.clear(); t.directs.clear();   // (aucun détour n'est calculé avant le tracé définitif)
  analysis(t);
  if (onScreen(t)) { header(t); paint(t); }
  if (!final) return;
  const r = t.r;
  if (t.mode === 'trip' && r.a.label !== ME) pushRecent({ t: 't', a: r.a, b: r.b });
  if (t.mode === 'hw') pushRecent({ t: 'a', ref: r.ref, dir: r.dir });
  if (t.live) startLive(t);
  refineReal(t, my);
}

// Péage du trajet (gare d'entrée estimée si le départ est déjà sur une section payante).
function tollSetup(t) {
  const roads = t.roads, cls = tripParams().cls;
  t.tollCls = cls;
  if (!roads?.hasTolls) { t.baseToll = null; return; }
  t.events = tollEvents(t.route, roads);
  t.entryCands = startsOnToll(t.route) ? entryCandidates(t.route, roads, t.events) : [];
  const chosen = t.entryCands.find(c => c.gate.i === state.tripEntry)?.gate;
  t.entry = chosen || t.entryCands[0]?.gate || null;
  t.entryGuessed = !!t.entryCands.length && !chosen;
  t.baseToll = routeToll(t.route, roads, { cls, entry: t.entry });
}
export function onTripEntry(el) {
  state.tripEntry = +el.value;
  const t = state.trip; if (!t?.route) return;
  tollSetup(t); paint(t);
}

// Analyse (rejouée à chaque changement de carburant, de litres, de réglages ou de position).
function analysis(t) {
  const fuel = sortFuelFor(false);
  const P = tripParams();
  if (t.tollCls !== P.cls) tollSetup(t);   // véhicule ou classe changés : péage du trajet recalculé
  const an = analyze(t.route, {
    fuel, stations: state.db.list, roads: t.roads, ref: t.mode === 'hw' ? t.r.ref : null,
    from: t.from, react: t.react, horizon: prefs.trip.horizon, detourMax: prefs.trip.detour
  });
  for (const c of an.cands) {
    const v = t.vias.get(viaKey(c));
    if (v) applyReal(an, c, v.via, v.ends, { roads: t.roads, cls: P.cls, entry: t.entry, baseToll: t.baseToll, direct: v.direct });
  }
  estimateExitTolls(an, { roads: t.roads, cls: P.cls, entry: t.entry, baseToll: t.baseToll });
  evaluate(an, { liters: state.tripLiters || P.liters, conso: P.conso, manualToll: prefs.trip.toll });
  t.an = an;
  return an;
}
const viaKey = c => `${c.s.id}|${c.exit ? c.exit.j.i : 'r'}`;
const candByKey = (t, k) => (k && t?.an ? t.an.cands.find(c => viaKey(c) === k) || null : null);

// Vrai détour d'une station (point avant la sortie → station → point après le retour), une seule
// requête à la fois par station ; `priority` : station survolée ou choisie, avant le balayage.
function evalVia(t, c, priority = false) {
  const k = viaKey(c);
  if (t.vias.has(k)) return Promise.resolve(true);
  if (t.failed.has(k)) return Promise.resolve(false);
  if (t.inflight.has(k)) return t.inflight.get(k);
  const ends = detourEnds(t.an, c);
  const p = (async () => {
    try {
      const via = await ignRoute([ends.p1, { lat: c.s.lat, lon: c.s.lon }, ends.p2], { signal: t.ac.signal, priority, timeout: TIMEOUT.detour });
      // Trajet direct de référence, même moteur, partagé entre stations voisines.
      const dk = `${ends.key}|${via.resource}`;
      if (!t.directs.has(dk)) t.directs.set(dk, ignRoute([ends.p1, ends.p2], { signal: t.ac.signal, resources: [via.resource], priority, timeout: TIMEOUT.detour }));
      let direct;
      try { direct = await t.directs.get(dk); } catch (e) { t.directs.delete(dk); throw e; }
      t.vias.set(k, { via, ends, direct });
      t.realN++;
      t.realErr = null;
      return true;
    } catch (e) {
      if (e?.name === 'AbortError') throw e;
      t.failed.add(k);
      if (e?.kind === 'network') t.realErr = 'Service de l’IGN injoignable : détours estimés.';
      if (e?.kind === 'timeout') t.slow = (t.slow || 0) + 1;
      return false;
    } finally { t.inflight.delete(k); }
  })();
  t.inflight.set(k, p);
  return p;
}

// Balayage de tout le trajet : les meilleures d'abord, puis la meilleure de chaque sortie et de chaque
// tranche de 10 km dans l'ordre du trajet ; nouveau plan toutes les 10 évaluations (le classement bouge).
async function refineReal(t, my) {
  if (t.realBusy || !t.final) return;
  t.realBusy = true;
  t.realErr = null;   // nouvelle tentative (réseau revenu, suivi en direct)
  paintProgress(t);
  try {
    for (let round = 0; round < 20; round++) {
      if (my !== state.tripReq || !t.an) return;
      const done = c => t.vias.has(viaKey(c)) || t.failed.has(viaKey(c));
      const plan = realPlan(t.an, { done });
      t.planLeft = plan.length;
      // Économie de données : balayage limité (~5 Ko par détour).
      const max = prefs.dataSaver ? 30 : REAL_MAX;
      if (!plan.length || t.realN >= max) break;
      for (const c of plan.slice(0, 10)) {
        if (my !== state.tripReq || t.realN >= max) return;
        await evalVia(t, c);
        t.planLeft = Math.max(0, t.planLeft - 1);
        schedulePaint(t);
        if (t.realErr) return;
      }
      analysis(t);
    }
  } catch (e) {
    if (e?.name !== 'AbortError') console.warn('détours', e);
  } finally { t.realBusy = false; t.planLeft = 0; schedulePaint(t); }
}
let paintT = null;
function schedulePaint(t) { clearTimeout(paintT); paintT = setTimeout(() => { if (state.trip === t) paintResults(t); }, 350); }

// Redessine l'écran de résultats (hors barre d'outils : le focus de la saisie est conservé).
function paint(t) {
  if (state.trip !== t || !$('trip-list')) return;
  paintProgress(t);
  if (t.status === 'loading') {
    $('trip-list').innerHTML = loader(t.phase === 'roads' ? 'Chargement des sorties et des péages…' : 'Calcul de l’itinéraire (IGN)…');
    return;
  }
  if (t.status === 'error') {
    const r = t.r, dest = r.view === 'trip' ? r.b : null;
    const msg = t.err?.kind === 'data' ? E(t.err.message) : t.err?.kind === 'nopath' ? 'Aucun itinéraire routier trouvé entre ces deux points.' : 'Le service d’itinéraire de l’IGN ne répond pas (connexion ou panne).';
    $('trip-list').innerHTML = `${notice('Trajet indisponible', `${msg} ${dest ? `En attendant, voyez les <a href="${nearHash(dest.lat, dest.lon, dest.label)}">stations autour de l’arrivée</a>.` : ''}`)}<div class="u-center u-mt-075"><button type="button" class="btn btn-sm" data-act="trip-retry">${ICON.refresh} Réessayer</button></div>`;
    ['trip-sum', 'trip-best'].forEach(id => { const el = $(id); if (el) el.innerHTML = ''; });
    return;
  }
  paintResults(t);
}
export function rerenderTrip() { const t = state.trip; if (t?.route && $('trip-list')) paintResults(t); }
export function onTripLiters(el) {
  const v = parseInt(el.value, 10);
  state.tripLiters = Number.isFinite(v) && v >= 1 && v <= 999 ? v : null;
  clearTimeout(paintT); paintT = setTimeout(() => state.trip && paintResults(state.trip), 300);
}
export function setTripView(v) {
  state.tripView = v === 'line' ? 'line' : 'rank';
  document.querySelectorAll('[data-act="trip-view"]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === state.tripView)));
  state.listLimit = 0;
  if (state.trip?.an) paintList(state.trip, state.trip.an);
}
export function retryTrip() { if (state.trip) { const r = state.trip.r; state.trip = null; renderResults(r); } }

function paintResults(t) {
  if (state.trip !== t || !t.route || !$('trip-list')) return;
  const an = analysis(t);
  paintProgress(t);
  paintSummary(t, an);
  paintBest(t, an);
  paintList(t, an);
  // Carte : représentants de tout le trajet (pastilles) + stations considérées au-delà du détour (points gris).
  const reps = representatives(an).sort((x, y) => x.cost - y.cost);
  const markers = markersFor(reps.map(c => ({ s: c.s, p: c.price, dist: c.d })), an.fuel, 400)
    .concat(considered(an).slice(0, 300).map(c => ({ lat: c.s.lat, lon: c.s.lon, id: c.s.id, label: c.s.name, sub: `${c.s.addr}, ${c.s.city} · détour estimé ${fmtMin(c.det.min)}`, price: c.price, fuel: an.fuel, far: true })));
  const line = simplify(t.route.lat.map((la, i) => [la, t.route.lon[i]]), 0.04);
  const pa = { lat: t.route.lat[0], lon: t.route.lon[0], label: t.mode === 'trip' ? placeLabel(t.r.a) : (t.r.from ? placeLabel(t.r.from) : 'Début') };
  const pb = { lat: t.route.lat.at(-1), lon: t.route.lon.at(-1), label: t.mode === 'trip' ? placeLabel(t.r.b) : 'Fin de l’autoroute' };
  renderMap('trip-map', markers, { line, ends: [pa, pb], me: t.live && t.me ? t.me : null, key: `${t.key}|${t.route.resource}` });
  if (state.tripSel) showStop(t, state.tripSel, null);
}

// Barre de progression + bande « tout le trajet » : chaque station accessible est un trait, vert une fois
// son vrai détour calculé ; les sections d'autoroute sont ombrées ; la position suivie est marquée.
function paintProgress(t) {
  const box = $('trip-prog');
  if (!box || state.trip !== t) return;
  if (t.status === 'error') { box.innerHTML = ''; return; }
  let label = '', value = null, max = null;
  if (!t.route) label = t.phase === 'roads' ? 'Chargement des sorties et des péages…' : 'Calcul de l’itinéraire (IGN)…';
  else if (!t.final) label = 'Trajet affiché · calcul détaillé (autoroutes, péages) en cours…';
  else if (t.realBusy) { label = 'Évaluation des vrais détours sur tout le trajet'; value = t.realN; max = t.realN + t.planLeft; }
  const busy = !!label;
  let strip = '';
  if (t.route && t.an) {
    const end = t.route.cum.at(-1) || 1, X = s => (Math.max(0, Math.min(end, s)) / end * 1000).toFixed(1);
    const hw = sections(t.route, st => st.hw).map(sec => `<rect class="tp-hw" x="${X(sec.s0)}" y="5" width="${Math.max(1, X(sec.s1) - X(sec.s0)).toFixed(1)}" height="8"/>`).join('');
    const ticks = t.an.cands.filter(c => c.within).map(c => `<rect class="tp-t${c.det?.real ? ' is-real' : ''}" x="${X(c.at)}" y="${c.det?.real ? 1 : 3}" width="3" height="${c.det?.real ? 16 : 12}"/>`).join('');
    const span = t.an.s1 > t.an.s0 ? `<rect class="tp-range" x="${X(t.an.s0)}" y="0" width="${Math.max(1, X(t.an.s1) - X(t.an.s0)).toFixed(1)}" height="18"/>` : '';
    const me = t.from > 0.1 ? `<rect class="tp-me" x="${X(t.from)}" y="0" width="4" height="18"/>` : '';
    const nReal = t.an.cands.filter(c => c.det?.real).length, nIn = t.an.cands.filter(c => c.within).length;
    strip = `<svg class="tp-strip" viewBox="0 0 1003 18" preserveAspectRatio="none" role="img" aria-label="Stations accessibles le long du trajet : ${nIn}, dont ${nReal} au détour vérifié">${span}<rect class="tp-bg" x="0" y="8" width="1003" height="2"/>${hw}${ticks}${me}</svg>
      <div class="tp-ax"><span>Départ</span><span class="tp-leg"><span class="tp-k tp-k-t" aria-hidden="true"></span>détour estimé <span class="tp-k tp-k-r" aria-hidden="true"></span>détour vérifié <span class="tp-k tp-k-hw" aria-hidden="true"></span>autoroute</span><span>${t.mode === 'trip' ? 'Arrivée' : 'Fin'} · ${fmtRoadKm(end)}</span></div>`;
  }
  const done = t.final && !busy ? `<span class="tp-l">✓ Trajet couvert de bout en bout · ${plural(t.realN, 'détour vérifié', 'détours vérifiés')} par l’IGN (les meilleures stations, puis la meilleure de chaque sortie et de chaque tranche de 10 km)</span>` : '';
  box.innerHTML = `<div class="tp${busy ? ' is-busy' : ''}">
      ${busy ? `<div class="tp-h"><span class="tp-l">${E(label)}</span>${max ? `<span class="tp-n">${value} / ${max}</span>` : ''}</div>
      <progress class="tp-bar"${max ? ` max="${max}" value="${value}"` : ''} aria-label="${E(label)}"></progress>` : done ? `<div class="tp-h">${done}</div>` : ''}
      ${strip}
    </div>`;
}

function paintSummary(t, an) {
  const box = $('trip-sum'); if (!box) return;
  const route = t.route, P = tripParams();
  const left = route.km - an.from, leftMin = route.min * (1 - timeAt(route, an.from) / Math.max(1e-6, route.tm.at(-1)));
  const notes = [];
  if (t.final && route.resource !== 'bdtopo-pgr') notes.push('Calcul détaillé de l’IGN indisponible : autoroutes reconnues par leur nom, péage non calculé.');
  if (!t.roads) notes.push('Données autoroutes indisponibles : sorties et péages non pris en compte.');
  else if (!t.roads.hasJunctions) notes.push('Sorties d’autoroute indisponibles : détours estimés.');
  if (t.realErr) notes.push(t.realErr);
  let toll = '';
  const bt = t.baseToll;
  if (!t.roads?.hasTolls) toll = '<span class="ts-k">Péage</span> tarifs indisponibles';
  else if (!t.final) toll = '<span class="ts-k">Péage</span> calcul en cours…';
  else if (route.resource !== 'bdtopo-pgr') toll = '<span class="ts-k">Péage</span> non calculé';
  else if (!bt.parts.length) toll = '<span class="ts-k">Péage</span> aucun';
  else {
    const det = bt.parts.map(p => `<li>${p.gate ? `Barrière ${E(p.gate.label)}` : `${p.from ? E(p.from.label) : 'Entrée inconnue'} → ${E(p.to.label)}`} : <b>${p.price == null ? 'tarif inconnu' : fmtEur2(p.price)}</b></li>`).join('');
    toll = `<details class="ts-toll"${state.tripOpen.toll ? ' open' : ''}><summary data-act="trip-open" data-k="toll"><span class="ts-k">Péage ${E(TOLL_CLASSES[P.cls].split(' (')[0].toLowerCase())}</span> ${bt.known ? `<b>${fmtEur2(bt.total)}</b>` : `<b>${bt.total ? `au moins ${fmtEur2(bt.total)}` : 'inconnu'}</b>`}</summary><ul>${det}</ul>${bt.missing.length ? `<p class="ts-miss">Tarif manquant : ${E(bt.missing.join(', '))}. Réseaux couverts : ASF, APRR, AREA, Cofiroute.</p>` : ''}<p class="ts-src">Tarifs ${E(t.roads.tolls?.year || '')} : OpenTollData (ODbL) et data.gouv.fr (APRR / AREA).</p></details>`;
  }
  const entry = t.entryCands?.length ? `<div class="ts-entry"><label class="sort-l" for="trip-entry">Entrée sur la section payante${t.entryGuessed ? ' (estimée)' : ''}</label><select id="trip-entry" class="inp inp-sm" data-change="trip-entry">${t.entryCands.map(c => `<option value="${c.gate.i}"${c.gate === t.entry ? ' selected' : ''}>${E(c.gate.label)} (${fmtRoadKm(c.d)})</option>`).join('')}</select></div>` : '';
  const nIn = an.cands.filter(c => c.within).length, nFar = an.cands.length - nIn;
  box.innerHTML = `<div class="card trip-sum">
      <div class="ts-row"><span><span class="ts-k">${an.from > 0.2 ? 'Reste' : 'Trajet'}</span> <b>${fmtRoadKm(left)}</b> · ${fmtMin(leftMin)}</span><span>${toll}</span></div>
      ${entry}
      <p class="ts-meta">${plural(nIn, 'station accessible', 'stations accessibles')} sur tout le trajet (détour ≤ ${an.detourMax} min${prefs.trip.horizon ? `, dans les ${fmtMin(prefs.trip.horizon)}` : ''}) · ${plural(nFar, 'autre considérée', 'autres considérées')} jusqu’à ${fmtRoadKm(an.corridor)} du trajet</p>
      ${notes.length ? `<p class="ts-note">${notes.map(E).join(' ')}</p>` : ''}
    </div>`;
}

const detTxt = c => (c.type === 'aire' ? 'sans détour'
  : c.det.km < 0.05 && c.det.min < 0.5 ? `sans détour${c.det.real ? '' : ' (estimé)'}`
    : `détour ${fmtRoadKm(c.det.km)} · ${fmtMin(c.det.min)}${c.det.real ? '' : ' (estimé)'}`);
const tollTxt = c => (c.type !== 'exit' ? '' : c.tollKnown ? (c.tollExtra > 0.004 ? `péage en plus ${fmtEur2(c.tollExtra)}${c.tollFrom === 'tariff' && c.exit?.tollEst?.gate ? ` (gare de ${E(c.exit.tollEst.gate.label)})` : ''}` : 'sans péage en plus') : `péage en plus : ${c.tollExtra ? `${fmtEur2(c.tollExtra)} (saisi)` : 'inconnu'}`);
// Textes bruts : échappés par E() au moment de l'insertion.
const exitName = ex => `Sortie${ex.ref ? ` ${ex.ref}` : ''}${ex.name ? ` · ${ex.name}` : ex.near ? ` · près de ${titleCase(ex.near)}` : ''}`;
const typeTxt = c => (c.type === 'aire' ? `Aire · ${c.sure ? 'votre côté' : 'côté à vérifier'}` : c.type === 'exit' ? (c.exit ? exitName(c.exit) : 'Hors autoroute') : 'Sur le trajet');
const whereTxt = (an, c) => `km ${Math.round(c.at - an.from)} · dans ${fmtMin(timeAt(an.route, c.at) - timeAt(an.route, an.from))}`;
const isSel = c => state.tripSel === viaKey(c);

// Verdict « sortir ou pas » : gain net (plein + détour + péage) et seuil de péage si inconnu.
function verdictTxt(gain, c, ref) {
  const ok = gain > 0.05;
  let t = `${ok ? '✓ Rentable' : '✕ Pas rentable'} : ${fmtEurSigned(gain)} par rapport à ${E(ref.s.name)} (${E(ref.s.city)})`;
  if (c.type === 'exit' && !c.tollKnown) {
    const be = ref.cost - (c.cost - c.tollExtra);
    t += be > 0 ? ` · rentable tant que le péage en plus reste sous ${fmtEur2(be)}` : ' · pas rentable même sans péage';
  }
  return t;
}

// Actions de la station choisie : trajet avec l'étape, Y aller, trajet complet (Google Maps), fiche.
function stopActions(t, an, c) {
  const r = t.route, d = c.det;
  const o = t.live && t.me ? t.me : { lat: r.lat[0], lon: r.lon[0] }, dst = { lat: r.lat.at(-1), lon: r.lon.at(-1) };
  const ll = p => `${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)}`;
  const gm = `https://www.google.com/maps/dir/?api=1&origin=${ll(o)}&destination=${ll(dst)}&waypoints=${ll(c.s)}&travelmode=driving`;
  const extra = c.type === 'aire' || (d.km < 0.05 && d.min < 0.5) ? 'sans détour' : `+${fmtRoadKm(d.km)} · ${d.min < 0.5 ? 'moins d’une minute' : `+${fmtMin(d.min)}`}${d.real ? '' : ', estimé'}`;
  const pending = !d.real && c.type !== 'aire' && t.inflight.has(viaKey(c));
  return `<div class="sa">
      <p class="sa-sum"><b>Trajet avec cette étape</b> : ${fmtRoadKm(r.km - an.from + d.km)} · ${fmtMin(r.min - timeAt(r, an.from) + d.min)} (${extra})${c.tollExtra > 0.004 ? ` · péage en plus ${fmtEur2(c.tollExtra)}` : ''}${pending ? ' · <span class="sa-wait">calcul du détour exact…</span>' : ''}</p>
      <div class="sa-btns">
        <button type="button" class="btn btn-p btn-sm" data-act="go" data-id="${E(c.s.id)}">Y aller</button>
        <a class="btn btn-sm" href="${E(gm)}" target="_blank" rel="noopener">Trajet complet avec l’étape</a>
        <a class="btn btn-sm" href="#s/${encodeURIComponent(c.s.id)}">Fiche station</a>
        <button type="button" class="btn btn-sm btn-g sa-map" data-act="trip-map-view">${ICON.map} Carte</button>
      </div>
    </div>`;
}
// Station sélectionnable (survol = aperçu sur la carte, clic = étape choisie + actions).
const stopWrap = (cls, c, inner, t, an) => `<div class="${cls}${isSel(c) ? ' is-sel' : ''}" data-hover="trip-stop" data-k="${E(viaKey(c))}">${inner}${isSel(c) ? stopActions(t, an, c) : ''}</div>`;
const stopBtn = (cls, c, body) => `<button type="button" class="${cls}" data-act="trip-focus" data-k="${E(viaKey(c))}" aria-expanded="${isSel(c)}" title="${isSel(c) ? 'Masquer l’étape' : 'Voir le trajet avec cette étape'}">${body}</button>`;

function paintBest(t, an) {
  const box = $('trip-best'); if (!box) return;
  const rk = ranked(an);
  if (!rk.length) {
    box.innerHTML = notice(`Aucune station ${an.fuel} accessible`, `Aucune station ne propose ${E(an.fuel)} avec un détour de moins de ${an.detourMax} min${prefs.trip.horizon ? ` dans les ${fmtMin(prefs.trip.horizon)}` : ''}. <button type="button" class="btn-link" data-act="trip-settings">Élargir le détour</button>`);
    return;
  }
  const best = rk[0], ref = t.mode === 'hw' ? bestAire(an) : bestNoDetour(an);
  const card = (c, title, extra = '') => stopWrap(`tb-c${c === best ? ' tb-best' : ''}`, c, stopBtn('tb-b', c, `
      <span class="tb-t">${title}</span>
      <span class="tb-n">${E(c.s.name)} <span class="tb-city">${E(c.s.city)}</span></span>
      <span class="tb-p">${ptag(c.s, an.fuel, c === best ? 'cheap' : '')}</span>
      <span class="tb-m">${E(typeTxt(c))} · ${whereTxt(an, c)}</span>
      <span class="tb-m">${detTxt(c)}${tollTxt(c) ? ` · ${tollTxt(c)}` : ''}</span>
      <span class="tb-cost">Plein ${fmtEur2(c.fill)} · <b>coût réel ${fmtEur2(c.cost)}</b></span>${extra}`), t, an);
  let html = card(best, 'Le plus intéressant', ref && ref !== best ? `<span class="tb-gain">${verdictTxt(ref.cost - best.cost, best, ref)}</span>` : '');
  if (ref && ref !== best) html += card(ref, t.mode === 'hw' ? 'Sans sortir de l’autoroute' : 'Sans détour');
  box.innerHTML = `<section class="trip-best" aria-label="Recommandation"><div class="tb-g">${html}</div></section>`;
}

function rankRow(t, an, c, i, min, best) {
  return stopWrap('tr-item', c, stopBtn('s-item tr-main', c, `
      ${i ? `<span class="s-rank">${i}</span>` : ''}
      <span class="s-info"><span class="s-name"><span class="s-name-t">${E(c.s.name)}</span><span class="tr-type tr-${c.type}">${E(typeTxt(c))}</span></span>
        <span class="s-addr">${E(c.s.addr)}${c.s.addr ? ', ' : ''}${E(c.s.cp)} ${E(c.s.city)}</span>
        <span class="s-meta"><span class="tr-at">${whereTxt(an, c)}</span><span class="tr-det${c.det.real ? ' is-real' : ''}">${detTxt(c)}</span>${tollTxt(c) ? `<span class="tr-toll">${tollTxt(c)}</span>` : ''}</span></span>
      <span class="s-price">${ptag(c.s, an.fuel, classFor(c.price - min))}<span class="tank">coût réel ${fmtEur2(c.cost)}</span>${best && c !== best ? `<span class="tr-delta">${fmtEurSigned(c.cost - best.cost)}</span>` : ''}</span>`), t, an);
}

// Étape choisie hors de la partie affichée (le classement bouge pendant le balayage) : encart en tête.
function pinnedHtml(t, an, shown) {
  const c = candByKey(t, state.tripSel);
  if (!c || shown.has(c)) return '';
  const rk = ranked(an), min = Math.min(...an.cands.map(x => x.price));
  return `<section class="tr-pin" aria-label="Étape choisie"><h2 class="sec-l">Étape choisie${c.within ? ` · ${rk.indexOf(c) + 1}ᵉ du classement` : ' · au-delà du détour maximum'}</h2><div class="card card-list">${rankRow(t, an, c, 0, min, rk[0])}</div></section>`;
}

function paintList(t, an) {
  const box = $('trip-list'); if (!box) return;
  if (state.tripView === 'line') { box.innerHTML = lineHtml(t, an); return; }
  const rk = ranked(an), far = considered(an);
  if (!rk.length && !far.length) { box.innerHTML = ''; return; }
  const lim = Math.max(PAGE, state.listLimit || 0), min = Math.min(...rk.concat(far).map(c => c.price));
  const rows = rk.slice(0, lim).map((c, i) => rankRow(t, an, c, i + 1, min, rk[0])).join('');
  const pin = pinnedHtml(t, an, new Set([...rk.slice(0, lim), ...(state.tripOpen.far ? far.slice(0, 80) : [])]));
  const more = rk.length > lim ? `<button type="button" class="btn btn-more" data-act="more" data-list="trip">Afficher ${Math.min(PAGE, rk.length - lim)} de plus <span class="u-text-muted">(${plural(rk.length - lim, 'restante', 'restantes')})</span></button>` : '';
  const farHtml = far.length ? `<details class="tr-far"${state.tripOpen.far ? ' open' : ''}><summary data-act="trip-open" data-k="far">${plural(far.length, 'autre station considérée', 'autres stations considérées')} : détour estimé de plus de ${an.detourMax} min</summary><div class="card card-list">${far.slice(0, 80).map(c => rankRow(t, an, c, 0, min, rk[0])).join('')}</div></details>` : '';
  box.innerHTML = `${pin}<div class="list-h"><h2 class="sec-l">Classées par coût réel du plein</h2><span class="count">${plural(rk.length, 'station', 'stations')} · tout le trajet</span></div>${rk.length ? `<div class="card card-list">${rows}</div>` : ''}${more}${farHtml}
    <p class="tr-legend">Coût réel = prix × litres + carburant du détour (consommation ${String(tripParams().conso).replace('.', ',')} L/100) + péage en plus pour sortir et revenir. Survolez ou touchez une station pour voir le trajet avec cette étape.</p>`;
}

// Frise : aires de votre côté, sorties (meilleure station proche), aires d'en face, routes ordinaires.
function lineHtml(t, an) {
  const ref = t.mode === 'hw' ? bestAire(an) : bestNoDetour(an);
  const items = [];
  const seen = new Set();
  for (const c of an.cands) if (c.type === 'aire' && c.within) items.push({ at: c.at, kind: 'aire', c });
  for (const c of an.opposite) items.push({ at: c.at, kind: 'opp', c });
  for (const ex of an.exits) {
    const opts = ex.cands.filter(c => c.within).sort((x, y) => x.cost - y.cost);
    items.push({ at: ex.s, kind: 'exit', ex, opts });
    opts.forEach(c => seen.add(c));
  }
  // Hors autoroute (et voies express sans sortie connue) : la meilleure par tranche de 10 km.
  const buckets = new Map();
  for (const c of an.cands) {
    if (!c.within || c.type === 'aire' || seen.has(c)) continue;
    const k = Math.floor(c.at / 10);
    let b = buckets.get(k); if (!b) buckets.set(k, b = { at: c.at, kind: 'road', opts: [], k });
    b.opts.push(c); b.at = Math.min(b.at, c.at);
  }
  for (const b of buckets.values()) { b.opts.sort((x, y) => x.cost - y.cost); items.push(b); }
  items.sort((a, b) => a.at - b.at);
  const shown = new Set();
  for (const it of items) { if (it.c) shown.add(it.c); (it.opts || []).slice(0, it.kind === 'road' ? 2 : 1).forEach(c => shown.add(c)); }
  const pin = pinnedHtml(t, an, shown);
  if (!items.length) return pin + notice('Rien à afficher sur cette portion', 'Aucune aire, sortie ni station dans l’horizon choisi.');
  const fuel = an.fuel;
  const km = it => `<span class="tl-km"><b>km ${Math.round(it.at - an.from)}</b><span>${fmtMin(timeAt(an.route, it.at) - timeAt(an.route, an.from))}</span></span>`;
  const opt = (c, main) => stopWrap(`tl-opt${main ? ' is-main' : ''}`, c, stopBtn('tl-opt-b', c, `
      <span class="tl-on"><b>${E(c.s.name)}</b> <span class="u-text-muted">${E(c.s.city)}</span></span>
      <span class="tl-op">${ptag(c.s, fuel, ref && c.cost < ref.cost - 0.05 ? 'cheap' : '')}</span>
      <span class="tl-om">${detTxt(c)}${tollTxt(c) ? ` · ${tollTxt(c)}` : ''} · coût réel ${fmtEur2(c.cost)}</span>
      ${ref && ref !== c ? `<span class="tl-v ${ref.cost - c.cost > 0.05 ? 'is-ok' : 'is-no'}">${verdictTxt(ref.cost - c.cost, c, ref)}</span>` : ''}`), t, an);
  const li = it => {
    if (it.kind === 'aire') return `<li class="tl-i tl-aire">${km(it)}<span class="tl-ico" aria-hidden="true">${ICON.fuel}</span><div class="tl-b"><span class="tl-h">${E(typeTxt(it.c))}</span>${opt(it.c, it.c === ref)}</div></li>`;
    if (it.kind === 'opp') return `<li class="tl-i tl-opp">${km(it)}<span class="tl-ico" aria-hidden="true">${ICON.fuel}</span><div class="tl-b"><span class="tl-h">${E(it.c.s.name)} · de l’autre côté de l’autoroute, inaccessible dans votre sens</span></div></li>`;
    if (it.kind === 'road') {
      const st = stepAt(an.route, it.at);
      return `<li class="tl-i tl-road">${km(it)}<span class="tl-ico" aria-hidden="true">${ICON.trip}</span><div class="tl-b"><span class="tl-h">Le long du trajet${st?.ref ? ` · ${E(st.ref)}` : ''} · km ${Math.max(0, Math.round(it.k * 10 - an.from))} à ${Math.round(Math.min(an.route.cum.at(-1), (it.k + 1) * 10) - an.from)}</span>${it.opts.slice(0, 2).map((c, i) => opt(c, !i)).join('')}${it.opts.length > 2 ? `<span class="tl-more">+ ${plural(it.opts.length - 2, 'autre station', 'autres stations')} (voir « Classement »)</span>` : ''}</div></li>`;
    }
    const ex = it.ex;
    if (!it.opts.length && !ex.ref) return '';   // petite sortie sans numéro ni station : bruit
    if (!it.opts.length) return `<li class="tl-i tl-exit is-empty">${km(it)}<span class="tl-ico" aria-hidden="true">${ICON.exit}</span><div class="tl-b"><span class="tl-h">${E(exitName(ex))}</span><span class="tl-none">aucune station à moins de ${an.detourMax} min</span></div></li>`;
    return `<li class="tl-i tl-exit">${km(it)}<span class="tl-ico" aria-hidden="true">${ICON.exit}</span><div class="tl-b"><span class="tl-h">${E(exitName(ex))}${ex.toll === false ? ' <span class="pill">section gratuite</span>' : ''}</span>${opt(it.opts[0], true)}${it.opts.length > 1 ? `<span class="tl-more">+ ${plural(it.opts.length - 1, 'autre station', 'autres stations')} à cette sortie</span>` : ''}</div></li>`;
  };
  return `${pin}<div class="list-h"><h2 class="sec-l">${t.mode === 'hw' ? `${E(t.r.ref)} dans votre sens` : 'Dans l’ordre du trajet'}</h2><span class="count">${ref ? `comparé à ${E(ref.s.name)} (${E(ref.s.city)})` : ''}</span></div><ol class="tl">${items.map(li).join('')}</ol>
    <p class="tr-legend">« Rentable » : économie sur le plein, moins le carburant du détour et le péage en plus, par rapport à ${t.mode === 'hw' ? 'la station d’autoroute la moins chère de votre côté' : 'la meilleure station sans détour'}. Survolez ou touchez une station pour voir le trajet avec cette étape.</p>`;
}

// ---------------------------------------------------------------------------
// Étape sur la carte : survol (aperçu) et choix (clic)
// ---------------------------------------------------------------------------

let hoverT = null, hovered = null;
function showStop(t, k, fit) {
  const c = candByKey(t, k);
  if (!c) { mapFocus('trip-map', null); return; }
  const v = t.vias.get(k);
  const spec = { point: { lat: c.s.lat, lon: c.s.lon }, fit };
  if (v?.via && v.via.lat.length > 1) spec.line = simplify(v.via.lat.map((la, i) => [la, v.via.lon[i]]), 0.008);
  else if (c.type !== 'aire') {
    // Détour pas encore calculé : tracé d'attente en pointillés (sortie ou point du trajet → station).
    const a = c.exit ? [c.exit.j.lat, c.exit.j.lon] : (p => [p.lat, p.lon])(pointAt(t.route, c.at));
    spec.dash = [a, [c.s.lat, c.s.lon]];
  }
  mapFocus('trip-map', spec);
}
// Survol (appareils à pointeur) : mise en avant immédiate ; après une courte pause, la carte cadre le trajet
// avec cette étape et le détour exact est demandé en priorité. La carte garde cette vue (pour l'examiner) ;
// le bouton « Tout le trajet » de la carte revient à la vue d'ensemble.
export function hoverStop(el, on) {
  const t = state.trip; if (!t?.an) return;
  clearTimeout(hoverT);
  if (!on) { hovered = null; return; }
  const k = el.dataset.k;
  hovered = k;
  showStop(t, k, null);
  hoverT = setTimeout(() => {
    if (hovered !== k || state.trip !== t) return;
    showStop(t, k, 'zoom');
    const c = candByKey(t, k);
    if (!c || c.type === 'aire' || t.vias.has(k) || !t.final) return;
    evalVia(t, c, true).then(ok => { if (!ok || state.trip !== t) return; schedulePaint(t); if (hovered === k || state.tripSel === k) showStop(t, k, 'zoom'); }).catch(() => {});
  }, 350);
}
// Clic : choisir l'étape (ou la retirer) ; la carte cadre le détour, les actions s'affichent.
export function focusStop(el) {
  const t = state.trip; if (!t?.an) return;
  const k = el.dataset.k;
  state.tripSel = state.tripSel === k ? null : k;
  paintBest(t, t.an); paintList(t, t.an);
  if (!state.tripSel) { mapFocus('trip-map', null); mapFitAll('trip-map'); return; }
  showStop(t, k, 'zoom');
  const c = candByKey(t, k);
  if (c && c.type !== 'aire' && !t.vias.has(k) && t.final) {
    evalVia(t, c, true).then(ok => { if (state.trip !== t || state.tripSel !== k) return; if (ok) { paintResults(t); showStop(t, k, 'zoom'); } }).catch(() => {});
    paintBest(t, t.an); paintList(t, t.an);   // « calcul du détour exact… »
  }
  // Petit écran : la carte est au-dessus de la liste, on la montre.
  if (!matchMedia('(min-width: 1024px)').matches) requestAnimationFrame(() => $('trip-map')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
}
export function showTripMap() { $('trip-map')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }

// ---------------------------------------------------------------------------
// Suivi en direct (départ = ma position)
// ---------------------------------------------------------------------------

function startLive(t) {
  let lastPaint = 0;
  const on = watchPosition(fix => {
    if (state.trip !== t) { stopWatch(); return; }
    state.geo = { lat: fix.lat, lon: fix.lon, t: Date.now() };
    const kmh = Number.isFinite(fix.speed) ? fix.speed * 3.6 : null;
    const s = progressOf(t.route, fix.lat, fix.lon, t.from);
    const box = $('trip-live');
    t.me = { lat: fix.lat, lon: fix.lon };
    if (s == null) {
      if (++t.off >= 3 && box) {
        box.innerHTML = `<span>${ICON.gps} Vous semblez avoir quitté ce trajet.</span><button type="button" class="btn btn-sm" data-act="trip-recalc">${ICON.refresh} Recalculer depuis ma position</button>`;
        box.classList.remove('hidden');
      }
      return;
    }
    t.off = 0;
    if (s > t.from) t.from = s;
    if (kmh != null) t.react = reactKm(kmh);
    if (box) {
      box.innerHTML = `<span class="live-dot" aria-hidden="true"></span><span>Suivi en direct · ${fmtRoadKm(t.from)} parcourus${kmh != null && kmh >= MOVING_KMH ? ` · ${Math.round(kmh)} km/h` : ''}</span>`;
      box.classList.remove('hidden');
    }
    if (Date.now() - lastPaint > LIVE_PAINT_MS) {
      lastPaint = Date.now();
      paintResults(t);
      // Nouvelles stations entrées dans l'horizon : le balayage reprend (barre de progression).
      refineReal(t, state.tripReq);
    } else paintProgress(t);
  });
  if (!on) t.live = false;
}

export function recalcFromHere() {
  const t = state.trip; if (!t) return;
  const g = state.geo; if (!g) { toast('Position inconnue'); return; }
  const from = { lat: +g.lat.toFixed(5), lon: +g.lon.toFixed(5), label: ME };
  go(t.mode === 'trip' ? tripHash(from, t.r.b) : highwayHash(t.r.ref, t.r.dir, from), { replace: true });
}

// Écran quitté : arrêter le suivi et ignorer les réponses en attente.
export function leaveTrip() {
  stopWatch();
  clearTimeout(hoverT); hovered = null;
  state.tripSel = null;
  if (state.trip) { state.trip.ac?.abort(); state.tripReq++; state.trip = null; }
  detectReq++;
}

export function openTripSettings() {
  openSettings();
  requestAnimationFrame(() => $('m-trip')?.scrollIntoView({ block: 'start' }));
}

// Sections repliables des résultats : leur état survit aux redessins (balayage, suivi en direct).
export function toggleTripOpen(el) {
  const k = el.dataset.k;
  state.tripOpen[k] = !state.tripOpen[k];
  const d = el.closest('details'); if (d) d.open = state.tripOpen[k];
}
