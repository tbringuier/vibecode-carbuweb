// map.js — Cartes Leaflet (chargées à la demande), fond plan (OpenStreetMap) ou satellite (photos
// aériennes IGN), pins SVG inline (aucune image externe).
// Économie de données : la carte n'est créée qu'à la demande et sans tuiles « retina » (4× moins de tuiles).
import { state, prefs, setMapStyle } from './state.js';
import { E, fmtEur, ICON } from './helpers.js';
import { loadLeaflet } from './vendor.js';
import { markLive } from './sources.js';

const OSM_A = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const IGN_A = 'Photos aériennes &copy; <a href="https://geoservices.ign.fr/">IGN</a>';
// Géoplateforme IGN (données publiques, licence ouverte, sans clé) : orthophotographies.
const IGN_URL = 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg';
const PIN = { blue: '#2563eb', green: '#16a34a', orange: '#d97706', red: '#dc2626', grey: '#6b7280' };
// Itinéraires 1, 2, 3 (trajet A → B) : teinte + numéro sur le tracé + trait plein (affiché) ou pointillé.
const ALT_COL = ['#2563eb', '#7c3aed', '#0f766e'];
const CLS_PIN = { cheap: 'green', mid: 'orange', dear: 'red' };

function pinIcon(L, c, label) {
  const col = PIN[c] || PIN.blue;
  const txt = label ? `<text x="12" y="15.2" text-anchor="middle" font-size="8.5" font-weight="800" fill="${col}" font-family="system-ui,sans-serif">${E(label)}</text>` : '<circle cx="12" cy="11.6" r="4.4" fill="#fff"/>';
  const inner = label ? '<circle cx="12" cy="12" r="7.4" fill="#fff"/>' : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 36" width="25" height="38" aria-hidden="true"><path d="M12 0C5.4 0 0 5.4 0 12c0 9 12 24 12 24s12-15 12-24C24 5.4 18.6 0 12 0z" fill="${col}" stroke="rgba(0,0,0,.28)" stroke-width="1"/>${inner}${txt}</svg>`;
  return L.divIcon({ className: 'pin-icon', html: svg, iconSize: [25, 38], iconAnchor: [12, 38], popupAnchor: [1, -32] });
}

// Bouton « Satellite / Plan » en haut à droite de chaque carte (choix mémorisé pour toutes les cartes).
function styleControl(L, m, layers) {
  const Ctl = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'map-style');
      b.type = 'button';
      const label = () => { const sat = prefs.mapStyle === 'sat'; b.innerHTML = `${sat ? ICON.map : ICON.sat} ${sat ? 'Plan' : 'Satellite'}`; b.setAttribute('aria-label', sat ? 'Afficher le plan' : 'Afficher la vue satellite'); };
      label();
      L.DomEvent.disableClickPropagation(b);
      L.DomEvent.on(b, 'click', e => {
        L.DomEvent.preventDefault(e);
        const next = prefs.mapStyle === 'sat' ? 'plan' : 'sat';
        m.removeLayer(layers[prefs.mapStyle]);
        setMapStyle(next);
        layers[next].addTo(m);
        label();
      });
      return b;
    }
  });
  new Ctl({ position: 'topright' }).addTo(m);
}

// Au-delà, les stations plus chères deviennent de petits points (cliquables) : la carte reste lisible.
const PILL_MAX = 40;
const dotIcon = L => L.divIcon({ className: 'mk-wrap', html: '<span class="mk-dot"></span>', iconSize: [0, 0], iconAnchor: [0, 0], popupAnchor: [0, -8] });

// Pastille de prix (carburant choisi) : posée au-dessus du point, pointe vers la station.
function pillIcon(L, cls, text, rank) {
  const html = `<span class="mk-pill mk-${cls || 'def'}">${rank ? `<b class="mk-rank">${E(rank)}</b>` : ''}${E(text)}</span>`;
  return L.divIcon({ className: 'mk-wrap', html, iconSize: [0, 0], iconAnchor: [0, 0], popupAnchor: [0, -34] });
}

// Leaflet chargé, et par carte : clé du contenu fixe (trajet), calque des marqueurs, calque de l'étape.
let Lib = null;
const extras = {};
const pendingFocus = {};

export function destroyMap(id) {
  const m = state.maps[id];
  if (m) { try { m.stop(); m.remove(); } catch { /* conteneur déjà retiré du DOM */ } delete state.maps[id]; }
  delete extras[id];
}

// Tuiles haute définition (4× plus de données) seulement hors économie de données et hors réseau
// mobile détecté (Android : navigator.connection.type ; ailleurs l'information n'existe pas).
const hiDpiTiles = () => !prefs.dataSaver && devicePixelRatio > 1 && !['cellular', 'bluetooth', 'wimax'].includes(navigator.connection?.type) && !/(^|-)2g|3g/.test(navigator.connection?.effectiveType || '');

// Économie de données : une carte demandée reste affichée tant qu'on reste sur la même vue.
const forced = {};
const deferred = id => prefs.dataSaver && forced[id] !== location.hash;

// Conteneur de carte : placeholder cliquable en mode économie de données.
export function mapSlot(id, cls = 'd-map') {
  if (deferred(id)) return `<div id="${id}" class="${cls} map-off"><button type="button" class="btn btn-sm" data-act="show-map" data-map="${id}">${ICON.map} Afficher la carte</button></div>`;
  return `<div id="${id}" class="${cls}" aria-label="Carte"></div>`;
}

// Mémorise la dernière demande par conteneur : le bouton « Afficher la carte » la rejoue.
const requests = {};
export function showMapNow(id) { forced[id] = location.hash; const r = requests[id]; if (r) renderMap(id, r.markers, r.opts); }

/**
 * markers : [{lat, lon, label, sub, id, cls ('cheap'|'mid'|'dear'|''), rank, price}]
 * opts    : {center: {lat, lon, label, radiusKm}, line: [[lat, lon]…] (trajet), ends: [{lat, lon, label}] (départ, arrivée),
 *            me: {lat, lon} (position suivie), key: identifiant du contenu fixe,
 *            lines: [{line, n, sel, label}] (plusieurs itinéraires, à la place de `line`), onLine(i) : itinéraire touché}
 * Même `key` qu'à l'appel précédent (trajet inchangé) : seuls les marqueurs, les tracés et la position sont
 * remplacés, la vue (zoom, déplacement de l'utilisateur) est conservée.
 */
export async function renderMap(id, markers, opts = {}) {
  requests[id] = { markers, opts };
  const el = document.getElementById(id);
  if (!el || deferred(id)) return;
  let L;
  try { L = await loadLeaflet(); markLive('cdn', true); } catch (e) {
    markLive('cdn', false, e?.message || 'Leaflet non chargé');
    el.innerHTML = '<div class="map-empty">Carte indisponible (hors ligne ?)</div>'; return;
  }
  Lib = L;
  const el2 = document.getElementById(id);
  if (!el2 || requests[id]?.markers !== markers) return;  // vue changée pendant le chargement
  const prev = extras[id];
  if (opts.key && prev?.key === opts.key && state.maps[id]?.getContainer() === el2) {
    const m0 = state.maps[id];
    // Pendant une animation (cadrage d'une étape), Leaflet ne supporte pas le remplacement des
    // marqueurs (_leaflet_pos) : mise à jour reportée à la fin du mouvement.
    if (m0._animatingZoom || m0._panAnim?._inProgress) {
      m0.once('moveend', () => { if (requests[id]?.markers === markers) renderMap(id, markers, opts); });
      return;
    }
    prev.markers.clearLayers();
    addMarkers(L, prev.markers, markers);
    prev.me?.remove(); prev.me = null;
    if (opts.me) prev.me = meMarker(L, opts.me).addTo(state.maps[id]);
    prev.onLine = opts.onLine || null;
    const lines = lineList(opts);
    if (linesKey(lines) !== prev.linesKey) {
      const grew = lines.length > prev.nLines;
      drawLines(L, m0, prev, lines, id);
      // Nouvel itinéraire arrivé : vue d'ensemble, sauf si une étape est examinée.
      if (grew && !prev.focus && prev.lineBounds) { try { m0.fitBounds(prev.lineBounds, { padding: [24, 24] }); } catch { /* carte en cours de remplacement */ } }
    }
    return;
  }
  destroyMap(id);
  el2.classList.remove('map-off');
  el2.innerHTML = '';
  const m = L.map(el2, { zoomControl: false, scrollWheelZoom: false, tap: true });
  L.control.zoom({ position: 'topleft', zoomInTitle: 'Zoomer', zoomOutTitle: 'Dézoomer' }).addTo(m);
  const retina = hiDpiTiles();
  const layers = {
    plan: L.tileLayer('https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', { subdomains: 'abc', maxZoom: 19, minZoom: 4, attribution: OSM_A, detectRetina: retina }),
    sat: L.tileLayer(IGN_URL, { maxZoom: 19, minZoom: 4, attribution: IGN_A, detectRetina: retina })
  };
  for (const [k, layer] of Object.entries(layers)) {
    const src = k === 'sat' ? 'tiles-ign' : 'tiles-osm';
    layer.once('tileload', () => markLive(src, true));
    layer.on('tileerror', () => markLive(src, false, 'Tuiles non chargées'));
  }
  layers[prefs.mapStyle].addTo(m);
  styleControl(L, m, layers);
  // Molette active seulement après un clic sur la carte : le défilement de la page n'est pas capturé.
  m.on('click', () => m.scrollWheelZoom.enable());
  m.on('mouseout', () => m.scrollWheelZoom.disable());
  state.maps[id] = m;
  const bounds = [];
  const c = opts.center;
  let circleBounds = null;
  const ex = { key: opts.key || null, markers: null, me: null, lineBounds: null, focus: null, lines: null, linesKey: '', nLines: 0, onLine: opts.onLine || null };
  drawLines(L, m, ex, lineList(opts), id);
  const lineBounds = ex.lineBounds;
  (opts.ends || []).forEach((p, i) => {
    L.circleMarker([p.lat, p.lon], { radius: 8, color: '#fff', fillColor: i ? PIN.red : PIN.green, fillOpacity: 1, weight: 3 })
      .bindPopup(`<div class="pop-body"><b>${i ? 'Arrivée' : 'Départ'}</b><span class="pop-meta">${E(p.label || '')}</span></div>`).addTo(m);
  });
  const me = opts.me ? meMarker(L, opts.me).addTo(m) : null;
  if (c) {
    if (c.radiusKm) {
      L.circle([c.lat, c.lon], { radius: c.radiusKm * 1000, color: PIN.blue, fillColor: PIN.blue, fillOpacity: .04, weight: 1.5, dashArray: '6 4', interactive: false }).addTo(m);
      circleBounds = L.latLng(c.lat, c.lon).toBounds(c.radiusKm * 2000);
    }
    L.circleMarker([c.lat, c.lon], { radius: 7, color: '#fff', fillColor: PIN.blue, fillOpacity: 1, weight: 3 }).bindPopup(`<div class="pop-body"><b>${E(c.label || 'Point de recherche')}</b></div>`).addTo(m);
    bounds.push([c.lat, c.lon]);
  }
  const group = L.layerGroup().addTo(m);
  bounds.push(...addMarkers(L, group, markers));
  Object.assign(ex, { markers: group, me });
  extras[id] = ex;
  if (lineBounds) m.fitBounds(lineBounds, { padding: [24, 24] });
  else if (circleBounds) m.fitBounds(circleBounds, { padding: [12, 12] });
  else if (bounds.length > 1) m.fitBounds(bounds, { padding: [28, 28], maxZoom: 14 });
  else if (bounds.length) m.setView(bounds[0], 14);
  else m.setView([46.6, 2.5], 5);
  // Leaflet mesure son conteneur : recalcul après stabilisation de la mise en page.
  requestAnimationFrame(() => state.maps[id] === m && m.invalidateSize());
  setTimeout(() => state.maps[id] === m && m.invalidateSize(), 200);
  if (pendingFocus[id] !== undefined) { const f = pendingFocus[id]; delete pendingFocus[id]; mapFocus(id, f); }
}

// Tracés : liste normalisée, clé de contenu, dessin (non affichés d'abord, l'affiché par-dessus).
const lineList = opts => (opts.lines?.length ? opts.lines.filter(l => l.line?.length > 1) : opts.line?.length > 1 ? [{ line: opts.line, n: 1, sel: true }] : []);
const linesKey = lines => lines.map(l => `${l.n}:${l.sel ? 1 : 0}:${l.line.length}:${l.line[0]}:${l.line[l.line.length - 1]}`).join('|');
// Ajout direct à la carte (pas de calque intermédiaire) : sur une carte neuve, sans vue encore, le moteur de
// rendu SVG doit être enregistré par le premier tracé, avant tout autre ajout (sinon Leaflet dessine le
// tracé avant d'avoir initialisé son cadre : « reading 'min' » et tracé absent).
function drawLines(L, m, ex, lines, id) {
  (ex.lines || []).forEach(l => l.remove());
  const g = [], add = layer => { g.push(layer.addTo(m)); return layer; };
  const multi = lines.length > 1;
  let bounds = null;
  for (const l of [...lines].sort((a, b) => Number(a.sel) - Number(b.sel))) {
    const col = multi ? ALT_COL[(l.n - 1) % ALT_COL.length] : PIN.blue;
    const pl = add(L.polyline(l.line, { color: col, weight: l.sel ? 5 : 4, opacity: l.sel ? .75 : .55, dashArray: l.sel ? null : '7 9', interactive: false }));
    bounds = bounds ? bounds.extend(pl.getBounds()) : pl.getBounds();
    if (!multi) continue;
    // Numéro de l'itinéraire au milieu du tracé ; un tracé non affiché se choisit en le touchant.
    const mid = l.line[Math.floor(l.line.length / 2)];
    add(L.marker(mid, { icon: L.divIcon({ className: 'mk-wrap', html: `<span class="mk-alt mk-alt-${l.n}${l.sel ? ' is-sel' : ''}">${l.n}</span>`, iconSize: [0, 0], iconAnchor: [0, 0] }), title: `Itinéraire ${l.n}${l.label ? ` : ${l.label}` : ''}`, keyboard: false, zIndexOffset: 50000 })
      .on('click', () => extras[id]?.onLine?.(l.n - 1)));
    if (!l.sel) add(L.polyline(l.line, { color: col, weight: 18, opacity: 0, interactive: true }).on('click', () => extras[id]?.onLine?.(l.n - 1)));
  }
  ex.lines = g;
  ex.linesKey = linesKey(lines);
  ex.nLines = lines.length;
  ex.lineBounds = bounds;
}

const meMarker = (L, p) => L.circleMarker([p.lat, p.lon], { radius: 7, color: '#fff', fillColor: PIN.blue, fillOpacity: 1, weight: 3 }).bindPopup('<div class="pop-body"><b>Vous êtes ici</b></div>');

// Marqueurs dans un calque ; les moins chers passent au premier plan quand les pastilles se chevauchent.
function addMarkers(L, group, markers) {
  const byPrice = markers.map((mk, i) => [Number.isFinite(mk.price) ? mk.price : Infinity, i]).sort((a, b) => a[0] - b[0]);
  const zRank = new Array(markers.length), bounds = [], icons = {};
  const icon = (c, lbl) => { const k = c + '|' + (lbl || ''); return icons[k] ||= pinIcon(L, c, lbl); };
  let dot = null, far = null;
  byPrice.forEach(([, i], r) => { zRank[i] = r; });
  markers.forEach((mk, i) => {
    const acts = mk.id ? `<span class="pop-acts">${mk.link !== false ? `<a class="pop-btn" href="#s/${encodeURIComponent(mk.id)}">Voir la station</a>` : ''}<button type="button" class="pop-btn pop-btn-2" data-act="go" data-id="${E(mk.id)}">Y aller</button></span>` : '';
    const pop = `<div class="pop-body"><b>${E(mk.label)}</b>${mk.sub ? `<span class="pop-meta">${E(mk.sub)}</span>` : ''}${Number.isFinite(mk.price) ? `<b class="pop-price">${mk.fuel ? `${E(mk.fuel)} ` : ''}${fmtEur(mk.price)}</b>` : ''}${acts}</div>`;
    // `far` : station considérée mais au-delà du détour maximum (petit point gris).
    const ic = mk.far ? (far ||= L.divIcon({ className: 'mk-wrap', html: '<span class="mk-dot mk-far"></span>', iconSize: [0, 0], iconAnchor: [0, 0], popupAnchor: [0, -8] }))
      : mk.pill ? (zRank[i] < PILL_MAX ? pillIcon(L, mk.cls, mk.pill, mk.rank) : (dot ||= dotIcon(L))) : icon(CLS_PIN[mk.cls] || 'blue', mk.rank);
    L.marker([mk.lat, mk.lon], { icon: ic, title: mk.pill ? `${mk.label} · ${mk.pill}` : mk.label, riseOnHover: true, zIndexOffset: mk.far ? -100000 : (markers.length - zRank[i]) * 1000 }).bindPopup(pop).addTo(group);
    bounds.push([mk.lat, mk.lon]);
  });
  return bounds;
}

/**
 * Étape mise en avant sur une carte déjà affichée (trajet avec une station ajoutée) :
 * spec = {line: [[lat, lon]…] détour calculé, dash: [[lat, lon]…] détour estimé, point: {lat, lon},
 *         fit: 'zoom' (cadrer l'étape) | 'pan' (la rendre visible sans changer le zoom)} ; null = retirer.
 */
export function mapFocus(id, spec) {
  const m = state.maps[id], x = extras[id];
  if (!m || !x || !Lib) { pendingFocus[id] = spec; return; }
  x.focus?.remove(); x.focus = null;
  if (!spec) return;
  const L = Lib, g = L.layerGroup();
  if (spec.line?.length > 1) {
    L.polyline(spec.line, { color: '#fff', weight: 9, opacity: .9, interactive: false }).addTo(g);
    L.polyline(spec.line, { color: PIN.green, weight: 5, opacity: 1, interactive: false }).addTo(g);
  }
  if (spec.dash?.length > 1) L.polyline(spec.dash, { color: PIN.green, weight: 4, opacity: .9, dashArray: '6 7', interactive: false }).addTo(g);
  if (spec.point) L.circleMarker([spec.point.lat, spec.point.lon], { radius: 14, color: PIN.green, weight: 3, fillColor: PIN.green, fillOpacity: .15, interactive: false }).addTo(g);
  g.addTo(m);
  x.focus = g;
  if (x.lineBounds && !x.allBtn) x.allBtn = fitAllControl(L, m, id);
  const pts = [...(spec.line || []), ...(spec.dash || []), ...(spec.point ? [[spec.point.lat, spec.point.lon]] : [])];
  if (!pts.length) return;
  try {
    if (spec.fit === 'zoom') m.fitBounds(L.latLngBounds(pts), { padding: [56, 56], maxZoom: 14 });
    else if (spec.fit === 'pan' && spec.point && !m.getBounds().pad(-0.08).contains([spec.point.lat, spec.point.lon])) m.panTo([spec.point.lat, spec.point.lon]);
  } catch { /* carte en cours de remplacement */ }
}
// Bouton « Tout le trajet » (cartes de trajet), dans la carte : retire l'étape et recadre.
function fitAllControl(L, m, id) {
  const Ctl = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'map-style map-all');
      b.type = 'button';
      b.innerHTML = `${ICON.route} Tout le trajet`;
      b.setAttribute('aria-label', 'Voir tout le trajet');
      L.DomEvent.disableClickPropagation(b);
      L.DomEvent.on(b, 'click', e => { L.DomEvent.preventDefault(e); mapFocus(id, null); mapFitAll(id); });
      return b;
    }
  });
  return new Ctl({ position: 'bottomleft' }).addTo(m);
}

// Recadre sur tout le trajet (après avoir regardé une étape).
export function mapFitAll(id) {
  const m = state.maps[id], x = extras[id];
  try { if (m && x?.lineBounds) m.fitBounds(x.lineBounds, { padding: [24, 24] }); } catch { /* idem */ }
}
