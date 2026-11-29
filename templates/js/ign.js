// ign.js — Services publics de l'IGN (Géoplateforme, sans clé) interrogés depuis le navigateur :
//   - calcul d'itinéraire : moteur « bdtopo-pgr » (numéro de route, nature de la voie, accès payant
//     tronçon par tronçon), repli sur « bdtopo-osrm » puis « bdtopo-valhalla » (sans ces attributs) ;
//   - WFS BD TOPO : tronçons d'autoroute autour d'une position (numéro, sens de circulation).
// Requêtes en file (limite d'environ 1 requête par seconde côté IGN), annulables, avec nouvelle tentative.
import { decodePolyline, buildRoute } from './geo.js';
import { markLive } from './sources.js';

const ROUTE_URL = 'https://data.geopf.fr/navigation/itineraire';
const WFS_URL = 'https://data.geopf.fr/wfs/ows';
export const RESOURCES = ['bdtopo-pgr', 'bdtopo-osrm', 'bdtopo-valhalla'];
const GAP_MS = 350;      // entre la fin d'une requête et la suivante, dans une même file
const START_MS = 250;    // entre deux départs, toutes files confondues (IGN : 5 requêtes/s par adresse IP au plus)

// Files d'attente : une requête à la fois par file, espacées de GAP_MS. Les demandes prioritaires (station
// survolée ou choisie) passent devant le balayage des vrais détours. Les itinéraires alternatifs ont leur
// propre file (`lane: 'alt'`) : un calcul long (25 s pour 1 000 km) ne bloque pas les vrais détours.
const lanes = {};
let lastStart = 0;
const lane = name => (lanes[name] ||= { hi: [], lo: [], running: false, last: 0 });
function queued(fn, hi = false, name = 'main') {
  const q = lane(name);
  return new Promise((resolve, reject) => { (hi ? q.hi : q.lo).push({ fn, resolve, reject }); pump(q); });
}
async function pump(q) {
  if (q.running) return;
  q.running = true;
  while (q.hi.length || q.lo.length) {
    const job = q.hi.shift() || q.lo.shift();
    // Une autre file a pu partir pendant l'attente : nouveau contrôle avant de lancer.
    for (let wait; (wait = Math.max(q.last + GAP_MS, lastStart + START_MS) - Date.now()) > 0;) await new Promise(r => setTimeout(r, wait));
    lastStart = Date.now();
    try { job.resolve(await job.fn()); } catch (e) { job.reject(e); } finally { q.last = Date.now(); }
  }
  q.running = false;
}
export const queueLength = () => Object.values(lanes).reduce((n, q) => n + q.hi.length + q.lo.length, 0);

class RouteError extends Error { constructor(msg, kind) { super(msg); this.kind = kind; } }

// Délais maximaux : une requête sans réponse ne doit jamais bloquer la file (moteur suivant ensuite).
export const TIMEOUT = { route: 60000, detour: 12000, wfs: 10000 };   // trajet : ~25 s pour 1 000 km (pgr)

async function getJSON(url, signal, tries = 2, timeoutMs = TIMEOUT.route) {
  // Une seule nouvelle tentative, courte : un service en panne ne doit pas bloquer l'écran.
  for (let i = 0; ; i++) {
    if (signal?.aborted) throw new DOMException('Annulé', 'AbortError');
    const ctl = new AbortController();
    let timedOut = false;
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
    let r, body = null;
    try {
      try { r = await fetch(url, { signal: ctl.signal }); } catch (e) {
        if (signal?.aborted) throw new DOMException('Annulé', 'AbortError');
        if (timedOut) throw new RouteError('Délai dépassé', 'timeout');
        if (i + 1 >= tries) throw new RouteError('Service injoignable (hors ligne ?)', 'network');
        await new Promise(res => setTimeout(res, 1200)); continue;
      }
      if ((r.status === 429 || r.status >= 500) && i + 1 < tries) { await new Promise(res => setTimeout(res, 1500 * (i + 1))); continue; }
      try { body = await r.json(); } catch (e) {
        if (signal?.aborted) throw new DOMException('Annulé', 'AbortError');
        if (timedOut) throw new RouteError('Délai dépassé', 'timeout');
      }
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
    if (!r.ok || body?.error || !body) {
      const msg = String(body?.error?.message || `HTTP ${r.status}`).trim();
      throw new RouteError(msg, /no path/i.test(msg) ? 'nopath' : r.status === 429 ? 'rate' : 'http');
    }
    return body;
  }
}

const pt = p => `${(+p.lon).toFixed(6)},${(+p.lat).toFixed(6)}`;

// Normalise une étape IGN : attributs de voie selon le moteur.
function stepOf(s, resource) {
  const a = s.attributes || {};
  const name = String(a.name || a.cpx_toponyme_route_nommee || '').trim();
  let ref = String(a.cpx_numero || '').trim().toUpperCase(), toll = null, hw;
  if (resource === 'bdtopo-pgr') {
    toll = a.acces_vehicule_leger === 'A péage';
    hw = a.nature === 'Type autoroutier';
  } else {
    // Moteurs de secours : seul le nom de la voie est connu.
    hw = /autoroute|^A\s?\d/i.test(name);
    const m = name.match(/\bA\s?(\d{1,3})\b/i);
    if (!ref && m) ref = 'A' + m[1];
  }
  return { km: +s.distance || 0, min: +s.duration || 0, ref, toll, hw, name, nature: a.nature || '', pts: s.geometry ? decodePolyline(String(s.geometry)) : [] };
}

/**
 * Itinéraire entre des points [{lat, lon}, …] (départ, étapes, arrivée).
 * `resources` : moteurs à essayer dans l'ordre ; `priority` : passe devant les requêtes en attente ;
 * `optimization` : 'fastest' (plus rapide) ou 'shortest' (plus court) ; `constraints` : contraintes IGN
 * [{constraintType, key, operator, value}] (3 au plus ; `waytype` seul est compris par tous les moteurs) ;
 * `lane` : file d'attente ('main' ou 'alt'). Lève une RouteError si aucun moteur ne répond.
 */
export async function route(points, { signal, resources = RESOURCES, priority = false, timeout = TIMEOUT.route, optimization = 'fastest', constraints = null, lane: ln = 'main' } = {}) {
  let lastErr = null;
  for (const resource of resources) {
    const q = new URLSearchParams({
      resource, start: pt(points[0]), end: pt(points[points.length - 1]), profile: 'car', optimization,
      geometryFormat: 'polyline', getSteps: 'true', getBbox: 'false', distanceUnit: 'kilometer', timeUnit: 'minute', crs: 'EPSG:4326'
    });
    if (points.length > 2) q.set('intermediates', points.slice(1, -1).map(pt).join('|'));
    if (resource === 'bdtopo-pgr') q.set('waysAttributes', 'cpx_numero|acces_vehicule_leger|nature');
    if (constraints?.length) q.set('constraints', constraints.map(c => JSON.stringify(c)).join('|'));
    try {
      if (signal?.aborted) throw new DOMException('Annulé', 'AbortError');
      const doc = await queued(() => getJSON(`${ROUTE_URL}?${q}`, signal, 2, timeout), priority, ln);
      const steps = (doc.portions || []).flatMap(p => p.steps || []).map(s => stepOf(s, resource));
      if (!steps.some(s => s.pts.length) && doc.geometry) steps.splice(0, steps.length, { km: doc.distance, min: doc.duration, ref: '', toll: null, hw: false, name: '', pts: decodePolyline(String(doc.geometry)) });
      const r = buildRoute(steps, { km: +doc.distance, min: +doc.duration, resource });
      if (r.lat.length < 2) throw new RouteError('Tracé vide', 'http');
      markLive('ign-route', true);
      return r;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = e;
      // Moteur en panne ou « pas de chemin » (point mal accroché) : le moteur suivant réessaie.
    }
  }
  markLive('ign-route', false, lastErr?.message);
  throw lastErr || new RouteError('Itinéraire indisponible', 'http');
}

// Tronçons d'autoroute à moins de `radius` m : [{ref, name, toll, sens, pts:[[lat,lon]…]}].
export async function motorwaysNear(lat, lon, { radius = 300, signal } = {}) {
  const cql = `nature='Type autoroutier' AND DWITHIN(geometrie,POINT(${(+lat).toFixed(6)} ${(+lon).toFixed(6)}),${radius},meters)`;
  const q = new URLSearchParams({
    SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', TYPENAMES: 'BDTOPO_V3:troncon_de_route',
    OUTPUTFORMAT: 'application/json', COUNT: '80', SRSNAME: 'EPSG:4326',
    PROPERTYNAME: 'nature,cpx_numero,sens_de_circulation,acces_vehicule_leger,cpx_toponyme_route_nommee,geometrie', CQL_FILTER: cql
  });
  try {
    const doc = await getJSON(`${WFS_URL}?${q}`, signal, 2, TIMEOUT.wfs);
    markLive('ign-wfs', true);
    return (doc.features || []).map(f => {
      const p = f.properties || {}, g = f.geometry || {};
      const lines = g.type === 'MultiLineString' ? g.coordinates : [g.coordinates || []];
      return {
        ref: String(p.cpx_numero || '').trim().toUpperCase(), name: p.cpx_toponyme_route_nommee || '',
        toll: p.acces_vehicule_leger === 'A péage', sens: p.sens_de_circulation || '',
        lines: lines.map(l => l.map(c => [c[1], c[0]]))
      };
    });
  } catch (e) {
    if (e.name !== 'AbortError') markLive('ign-wfs', false, e.message);
    throw e;
  }
}
