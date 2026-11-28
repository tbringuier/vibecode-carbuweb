// sources.js — Sources de données : celles récupérées au build (état publié dans data.json)
// et celles interrogées en direct par le navigateur (état de la session). Rubrique repliée
// « Sources de données » des réglages. Chaque source a un repli : sa panne ne bloque que
// la fonctionnalité qui en dépend.
import { state } from './state.js';
import { E, ago } from './helpers.js';

export const LIVE = {
  'ign-route': { name: 'Calcul d’itinéraire (IGN Géoplateforme)', url: 'https://geoservices.ign.fr/services-geoplateforme-itineraire', use: 'Tracé des trajets, vrais détours, sections à péage', fallback: 'Trois moteurs essayés à la suite ; sinon détours estimés à vol d’oiseau' },
  'ign-wfs': { name: 'Détection de l’autoroute (IGN BD TOPO)', url: 'https://geoservices.ign.fr/bdtopo', use: 'Autoroute et sens de la chaussée sous votre position', fallback: 'Choix manuel de l’autoroute et du sens' },
  nominatim: { name: 'Recherche d’adresses (Nominatim, OpenStreetMap)', url: 'https://nominatim.org/', use: 'Villes et adresses de la recherche et des trajets', fallback: 'Villes et codes postaux des stations' },
  'tiles-osm': { name: 'Fond de carte (OpenStreetMap France)', url: 'https://www.openstreetmap.fr/', use: 'Cartes en mode plan', fallback: 'Listes utilisables sans carte' },
  'tiles-ign': { name: 'Photos aériennes (IGN)', url: 'https://geoservices.ign.fr/', use: 'Cartes en mode satellite', fallback: 'Mode plan' },
  cdn: { name: 'Bibliothèques de cartes et graphiques (cdnjs)', url: 'https://cdnjs.com/', use: 'Leaflet (cartes) et Chart.js (historique)', fallback: 'Listes et tableaux sans carte ni graphique' }
};

const live = {};   // id -> {status: 'ok'|'error', t, detail, n}

export function markLive(id, ok, detail = '') {
  const prev = live[id];
  if (ok && prev?.status === 'ok' && Date.now() - prev.t < 5000) { prev.n++; return; }
  live[id] = { status: ok ? 'ok' : 'error', t: Date.now(), detail: String(detail || '').slice(0, 160), n: (prev?.n || 0) + 1 };
}
export const liveStatus = id => live[id] || null;

const STATUS = {
  ok: ['ok', 'Opérationnelle'], cache: ['ok', 'Copie récente'], fallback: ['warn', 'Secours : copie précédente'],
  error: ['err', 'Indisponible'], idle: ['idle', 'Pas encore utilisée']
};
const badge = s => { const [c, t] = STATUS[s] || STATUS.idle; return `<span class="src-st src-${c}">${c === 'ok' ? '✓' : c === 'err' ? '✕' : c === 'warn' ? '!' : '·'} ${t}</span>`; };
// Date seule (copie d'un jour donné) : « du 28/11/2026 » ; horodatage : « il y a 2 h ».
const when = iso => {
  const s = String(iso || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `du ${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  const t = Date.parse(s);
  return Number.isFinite(t) ? ago(t) : E(s);
};

// Contenu de la rubrique (appelé à l'ouverture des réglages et à chaque dépliage).
export function sourcesHtml() {
  const built = (state.db?.sources || []).map(s => `<li class="src">
      <div class="src-h"><a href="${E(s.url)}" target="_blank" rel="noopener">${E(s.name)}</a>${badge(s.status)}</div>
      <div class="src-m"><span class="pill">Récupérée au build</span> ${s.date ? `données ${when(s.date)}` : ''}</div>
      <div class="src-u">${E(s.use)}</div>${s.detail ? `<div class="src-d">${E(s.detail)}</div>` : ''}
    </li>`).join('');
  const now = Object.entries(LIVE).map(([id, s]) => {
    const st = live[id];
    return `<li class="src">
      <div class="src-h"><a href="${E(s.url)}" target="_blank" rel="noopener">${E(s.name)}</a>${badge(st?.status || 'idle')}</div>
      <div class="src-m"><span class="pill">Interrogée en direct</span> ${st ? `dernier appel ${ago(st.t)}` : ''}</div>
      <div class="src-u">${E(s.use)}</div>
      <div class="src-d">${st?.status === 'error' && st.detail ? `${E(st.detail)} · ` : ''}En cas de panne : ${E(s.fallback)}</div>
    </li>`;
  }).join('');
  return `<p class="m-sec-desc">Les prix et les données routières sont <b>récupérés au moment de la publication du site</b> (plusieurs fois par jour) ; si une source ne répond pas, la copie précédente est utilisée. Les services « en direct » sont appelés par votre navigateur seulement quand vous en avez besoin.</p>
    <h4 class="src-t">Récupérées au build</h4><ul class="src-l">${built || '<li class="src"><span class="u-text-muted">État non publié par ce build.</span></li>'}</ul>
    <h4 class="src-t">Interrogées en direct</h4><ul class="src-l">${now}</ul>`;
}
