// tour.js — Visite guidée : au premier lancement (ou depuis Réglages / le pied de page), une fenêtre en
// diapositives animées passe en revue chaque fonction : recherche, comparaison, trajet, autoroute,
// « Y aller », historique, favoris et véhicules, puis le choix des carburants.
// Chargé à la demande par app.js (import dynamique) : un visiteur régulier ne télécharge rien.
// Animations 100 % CSS (tour.css, classes .ob-*) : jouées une fois à l'arrivée sur une diapositive, finies
// en moins de 5 s (WCAG 2.2.2), état final immédiat en « mouvement réduit ». Illustrations décoratives
// (aria-hidden) ; chaque étape est annoncée aux lecteurs d'écran par #tour-live.
// Aucun accès au DOM au chargement du module (testé sous Node).
import { state, prefs, setWelcomed, FUELS } from './state.js';
import { $, E, ICON, fmtInt, fmtP, fmtEur2, fmtCts, fmtEurSigned } from './helpers.js';
import { fuelChips } from './filters.js';
import { openDialog, closeDialog, isOpen } from './dialog.js';

const SEARCH = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>';
// Pompe de l'icône de l'appli (icon.svg), dessinée en ligne pour être animée.
const PUMP = '<svg class="ob-pump" viewBox="0 0 512 512"><defs><linearGradient id="ob-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#6366f1"/><stop offset="1" stop-color="#3b82f6"/></linearGradient></defs><rect width="512" height="512" rx="96" fill="url(#ob-g)"/><rect x="176" y="120" width="160" height="220" rx="24" fill="#f8fafc"/><rect x="196" y="200" width="120" height="100" rx="12" fill="#e2e8f0"/><rect x="236" y="160" width="40" height="36" rx="8" fill="#cbd5e1"/><path d="M196 340h120v52a24 24 0 0 1-24 24h-72a24 24 0 0 1-24-24v-52z" fill="#94a3b8"/><circle class="ob-pump-dot" cx="256" cy="250" r="28" fill="#fbbf24"/></svg>';
const STAR_O = '<svg class="ob-star-o" viewBox="0 0 24 24"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
const STAR_F = '<svg class="ob-star-f" viewBox="0 0 24 24"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" fill="currentColor"/></svg>';
// Tracés des illustrations (repère 320 × 180, celui de .ob-stage) : trajet A → B, courbe des prix 2007 → 2026.
const ROUTE = 'M34 148 C 90 150, 96 92, 150 96 S 230 40, 288 36';
const HIST = 'M22 136 L33 121 L42 93 L49 144 L62 130 L80 102 L93 94 L105 103 L128 126 L145 147 L157 121 L181 84 L190 95 L202 124 L217 95 L227 27 L235 20 L242 55 L248 35 L258 64 L270 75 L290 68';
const HIST_AVG = 'M22 133 L33 116 L42 87 L49 141 L62 125 L80 97 L93 91 L105 98 L128 121 L145 144 L157 116 L181 79 L190 92 L202 118 L217 90 L227 24 L235 15 L242 49 L248 32 L258 59 L270 70 L290 65';

// Prix d'exemple réalistes : médiane nationale du premier carburant choisi (repli 1,750 €).
export function samplePrices(list = state.db?.list || [], fuel = prefs.fuels[0] || FUELS[0]) {
  const ps = [];
  for (const s of list) { const p = s.fuels?.[fuel]?.p; if (p > 0) ps.push(p); }
  ps.sort((a, b) => a - b);
  const med = ps.length ? ps[ps.length >> 1] : 1.75;
  const low = Math.round((med - 0.04) * 1000) / 1000;
  return { fuel: FUELS.includes(fuel) ? fuel : FUELS[0], low, mid: low + 0.016, high: low + 0.063 };
}

const tag = (cls, fuel, p) => `<span class="ptag ${cls}"><span class="ptag-f">${E(fuel)}</span><span class="ptag-v">${fmtP(p)} €</span></span>`;

// Diapositives : {key, short (points d'étape), title, text (HTML statique), art (illustration), extra, small}.
export function tourSlides(ex = samplePrices(), count = state.db?.list.length || 0) {
  const { fuel, low, mid, high } = ex;
  const fc = `ob-f-${fuel.toLowerCase()}`;
  const LITERS = 45, aire = low + 0.21, gain = (aire - low) * LITERS - 1.65;
  return [
    {
      key: 'hello', short: 'Bienvenue', title: 'Bienvenue sur Carbu’Web',
      text: `Les prix officiels ${count ? `de <b>${fmtInt(count)} stations</b>` : 'de toutes les stations'} en France, mis à jour plusieurs fois par jour. Gratuit, sans publicité et sans compte. Voici l’essentiel en une minute.`,
      art: `<div class="ob-stage">
        <span class="ob-ring"></span><span class="ob-ring ob-ring2"></span>${PUMP}
        <span class="ob-bub ob-bub1 cheap">${fmtP(low)} €</span><span class="ob-bub ob-bub2 mid">${fmtP(mid)} €</span><span class="ob-bub ob-bub3 dear">${fmtP(high)} €</span>
        ${count ? `<span class="ob-count"><b data-count="${count}">${fmtInt(count)}</b> stations</span>` : ''}
      </div>`
    },
    {
      key: 'near', short: 'Autour de vous', title: 'Les stations autour de vous',
      text: 'Tapez une ville, un code postal ou une adresse, ou touchez <b>Autour de moi</b>. Le rayon se règle d’un geste, juste au-dessus de la liste.',
      art: `<div class="ob-stage ob-wide">
        <svg class="ob-svg" viewBox="0 0 320 180" preserveAspectRatio="none">
          <rect class="ob-land" width="320" height="180"/>
          <path class="ob-water" d="M0 0 H320 V22 C 270 34, 230 12, 180 26 S 70 44, 0 30 Z"/>
          <rect class="ob-park" x="188" y="118" width="74" height="48" rx="10"/>
          <path class="ob-casing" d="M-10 132 C 80 112, 170 142, 330 100 M116 -10 L150 190 M236 -10 C 226 60, 262 120, 252 190 M-10 76 L330 62"/>
          <path class="ob-street" d="M-10 132 C 80 112, 170 142, 330 100 M116 -10 L150 190 M236 -10 C 226 60, 262 120, 252 190 M-10 76 L330 62"/>
        </svg>
        <span class="ob-sbar">${SEARCH}<span class="ob-type"><span>L</span><span>y</span><span>o</span><span>n</span></span><span class="ob-caret"></span></span>
        <span class="ob-me"><span class="ob-pulse"></span><span class="ob-pulse ob-pulse2"></span></span>
        <span class="ob-pin ob-pin1 cheap">${fmtP(low)}</span><span class="ob-pin ob-pin2 mid">${fmtP(mid)}</span>
        <span class="ob-pin ob-pin3 dear">${fmtP(high)}</span><span class="ob-pin ob-pin4 mid">${fmtP(mid + 0.005)}</span>
      </div>`
    },
    {
      key: 'compare', short: 'Comparer', title: 'Comparez d’un coup d’œil',
      text: '<b>Vert</b>\u00a0: le moins cher du secteur. <b>Orange</b>\u00a0: à moins de 3 centimes. <b>Rouge</b>\u00a0: plus cher. L’écart est toujours écrit en centimes et un badge signale un prix qui date.',
      art: `<div class="ob-stage ob-list">
        <span class="ob-row ob-row1"><span class="ob-rk">1</span><span class="ob-ri"><b>Station du Parc</b><small>1,2 km</small></span>${tag('cheap', fuel, low)}<span class="ob-gap ok">Le moins cher</span></span>
        <span class="ob-row ob-row2"><span class="ob-rk">2</span><span class="ob-ri"><b>Relais des Halles</b><small>2,8 km</small></span>${tag('mid', fuel, mid)}<span class="ob-gap">${fmtCts(mid - low)}</span></span>
        <span class="ob-row ob-row3"><span class="ob-rk">3</span><span class="ob-ri"><b>Garage du Centre</b><small>3,5 km <span class="fresh warn">9 j</span></small></span>${tag('dear', fuel, high)}<span class="ob-gap">${fmtCts(high - low)}</span></span>
      </div>`
    },
    {
      key: 'trip', short: 'Trajet', title: 'Le meilleur plein sur votre trajet',
      text: 'Indiquez un départ et une arrivée\u00a0: jusqu’à <b>3 itinéraires</b> (le plus rapide, sans péage, sans autoroute) et toutes leurs stations, classées par <b>coût réel du plein</b>, carburant du détour et péage compris.',
      art: `<div class="ob-stage">
        <svg class="ob-svg" viewBox="0 0 320 180">
          <path class="ob-route-bg" d="${ROUTE}"/><path class="ob-route" pathLength="1" d="${ROUTE}"/>
          <circle class="ob-st" cx="72" cy="138" r="5"/><circle class="ob-st ob-st2" cx="107" cy="109" r="5"/>
          <circle class="ob-st best" cx="153" cy="96" r="7"/><circle class="ob-st ob-st4" cx="198" cy="82" r="5"/>
          <circle class="ob-st ob-st5" cx="241" cy="53" r="5"/>
        </svg>
        <span class="ob-end ob-end-a">A</span><span class="ob-end ob-end-b">B</span>
        <span class="ob-best"><b>${ICON.fuel} Meilleur plein</b><span>${fmtEur2(low * LITERS + 0.35)} · détour 4 min</span></span>
      </div>`
    },
    {
      key: 'highway', short: 'Autoroute', title: 'Sur l’autoroute',
      text: 'Carbu’Web reconnaît votre autoroute et votre sens, puis compare les aires et les stations proches des sorties, péage en plus compris\u00a0: sortir vaut-il le coup\u00a0? La réponse est chiffrée.',
      art: `<div class="ob-stage ob-wide">
        <svg class="ob-svg" viewBox="0 0 320 180" preserveAspectRatio="none">
          <rect class="ob-grass" width="320" height="180"/>
          <polygon class="ob-asph" points="140,4 180,4 304,180 16,180"/>
          <path class="ob-edge" d="M142 4 L22 180 M178 4 L298 180"/>
          <path class="ob-lane" d="M155 4 L114 180 M165 4 L206 180"/>
        </svg>
        <span class="ob-dir">${ICON.highway} A7 · vers Marseille</span>
        <span class="ob-panel ob-panel1"><b>Aire de Vienne</b><span>${fmtP(aire)} €</span></span>
        <span class="ob-panel ob-panel2"><b>Sortie 12</b><span>${fmtP(low)} €</span></span>
        <span class="ob-car"></span>
        <span class="ob-verdict"><b>✓ Rentable\u00a0: ${fmtEurSigned(gain)}</b><span>en sortant, péage compris</span></span>
      </div>`
    },
    {
      key: 'go', short: 'Y aller', title: 'Y aller en un geste',
      text: 'Le bouton <b>Y aller</b> ouvre Waze, Google Maps, Plans ou le GPS de votre téléphone, directement vers la station choisie.',
      art: `<div class="ob-stage ob-go">
        <span class="ob-gcard"><span class="ob-ri"><b>Station du Parc</b><small>${E(fuel)} ${fmtP(low)} € · 1,2 km</small></span><span class="ob-gbtn">${ICON.route} Y aller<span class="ob-tap"></span></span></span>
        <span class="ob-apps"><span class="ob-app">${ICON.route} Waze</span><span class="ob-app ob-app2">${ICON.route} Google Maps</span><span class="ob-app ob-app3">${ICON.route} Plans</span></span>
      </div>`
    },
    {
      key: 'history', short: 'Historique', title: 'L’historique depuis 2007',
      text: 'Chaque station a sa courbe de prix, comparée à la moyenne du département. L’onglet <b>Explorer</b> montre les moyennes et le classement par région.',
      art: `<div class="ob-stage ob-hist ${fc}">
        <svg class="ob-svg" viewBox="0 0 320 180">
          <path class="ob-grid" d="M22 40 H300 M22 80 H300 M22 120 H300 M22 158 H300"/>
          <path class="ob-avg" d="${HIST_AVG}"/><path class="ob-line" pathLength="1" d="${HIST}"/>
          <circle class="ob-dot-end" cx="290" cy="68" r="5"/>
          <g class="ob-years"><text x="22" y="174">2007</text><text x="89" y="174">2012</text><text x="157" y="174">2017</text><text x="224" y="174">2022</text><text x="290" y="174">2026</text></g>
        </svg>
        <span class="ob-legend"><span class="ob-lg-l"></span>Station <span class="ob-lg-d"></span>Département</span>
        <span class="ob-trend">▼ ${fmtCts(-0.024)} en 7 jours</span>
      </div>`
    },
    {
      key: 'fav', short: 'Favoris', title: 'Vos favoris et votre véhicule',
      text: 'L’étoile garde une station ou un lieu dans <b>Favoris</b>. Ajoutez votre véhicule dans <b>Réglages</b>\u00a0: ses carburants sont choisis pour vous et le prix du plein s’affiche.',
      art: `<div class="ob-stage">
        <span class="ob-star">${STAR_O}${STAR_F}</span>
        <span class="ob-spark ob-sp1"></span><span class="ob-spark ob-sp2"></span><span class="ob-spark ob-sp3"></span>
        <span class="ob-spark ob-sp4"></span><span class="ob-spark ob-sp5"></span><span class="ob-spark ob-sp6"></span>
        <span class="ob-row ob-fcard"><span class="ob-fstar">${ICON.star}</span><span class="ob-ri"><b>Station du Parc</b><small>Favori</small></span>${tag('cheap', fuel, low)}</span>
        <span class="ob-veh"><span class="ob-vchip"><span>🚗</span> Ma voiture · ${LITERS} L</span><span class="ob-full">Plein estimé <b>${fmtEur2(low * LITERS)}</b></span><span class="ob-gauge"><span class="ob-gauge-i"></span></span></span>
      </div>`
    },
    {
      key: 'ready', short: 'À vous', title: 'À vous de jouer\u00a0!', small: true,
      text: 'Choisissez vos carburants (plusieurs possibles)\u00a0: toutes les listes s’adaptent. Rien ne quitte votre appareil\u00a0: aucun compte, aucun cookie, aucun traceur.',
      art: `<div class="ob-ready">
        <svg class="ob-shield" viewBox="0 0 24 24"><path class="ob-sh" d="M12 2.5 4.5 5.4v5.8c0 4.7 3.2 8.9 7.5 10.3 4.3-1.4 7.5-5.6 7.5-10.3V5.4L12 2.5z"/><path class="ob-check" pathLength="1" d="M8.4 12.2l2.5 2.5 4.8-5"/></svg>
        <span class="ob-zeros"><span class="ob-z">0 compte</span><span class="ob-z ob-z2">0 cookie</span><span class="ob-z ob-z3">0 traceur</span></span>
      </div>`,
      extra: `<div class="tour-fuels">${fuelChips('Mes carburants')}</div>
        <div class="tour-cta"><button type="button" class="btn btn-p" data-act="tour-locate">${ICON.gps} Autour de moi</button><button type="button" class="btn" data-act="tour-search">${SEARCH} Chercher une ville</button></div>
        <p class="tour-note">Thème sombre, économie de données, sauvegarde\u00a0: tout est dans <b>Réglages</b>, comme cette présentation.</p>`
    }
  ];
}

export const slideHtml = (s, i, n) => `<section class="tour-slide" data-i="${i}" role="group" aria-roledescription="étape" aria-label="${i + 1} sur ${n} : ${E(s.short)}">
  <div class="ob-art${s.small ? ' ob-art-sm' : ''}" aria-hidden="true">${s.art}</div>
  <div class="tour-txt"><h3 class="tour-h">${E(s.title)}</h3><p class="tour-p">${s.text}</p>${s.extra || ''}</div>
</section>`;
export const dotsHtml = list => list.map((s, i) => `<button type="button" class="tour-dot" data-act="tour-go" data-i="${i}" aria-label="Étape ${i + 1} : ${E(s.short)}"></button>`).join('');
const plain = h => h.replace(/<[^>]+>/g, '');

// ---------------------------------------------------------------------------
// Fenêtre
// ---------------------------------------------------------------------------

let slides = [], cur = 0, raf = 0, liveT = null, swipeBound = false;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function openTour() {
  if (!$('tour') || isOpen('tour')) return;
  slides = tourSlides();
  $('tour-slides').innerHTML = slides.map((s, i) => slideHtml(s, i, slides.length)).join('');
  $('tour-dots').innerHTML = dotsHtml(slides);
  bindSwipe();
  openDialog('tour');
  cur = -1;
  tourShow(0);
  $('tour-next').focus();
}

// Fermeture (bouton, Échap, fond, changement d'écran) : la visite est considérée comme vue.
export function closeTour(focusEl = null) {
  if (!isOpen('tour')) return;
  cancelAnimationFrame(raf); clearTimeout(liveT);
  setWelcomed();
  $('onboard')?.classList.add('hidden');
  closeDialog('tour', focusEl);
  $('tour-slides').innerHTML = '';
}

export function tourStep(d) {
  if (!isOpen('tour')) return;
  if (cur + d >= slides.length) { closeTour(); return; }
  tourShow(cur + d);
}

export function tourShow(i) {
  const els = [...document.querySelectorAll('#tour .tour-slide')];
  if (!els.length || !Number.isInteger(i) || i < 0 || i >= els.length || i === cur) return;
  // Le focus ne doit pas rester sur un élément devenu inerte (puce de carburant de la dernière étape).
  if (els[cur]?.contains(document.activeElement)) $('tour-next').focus();
  cur = i;
  els.forEach((el, k) => {
    el.classList.toggle('is-active', k === i);
    el.classList.toggle('is-before', k < i);
    el.classList.toggle('is-after', k > i);
    el.inert = k !== i;
  });
  document.querySelectorAll('#tour-dots .tour-dot').forEach((b, k) => {
    b.classList.toggle('is-done', k < i);
    if (k === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  });
  const n = els.length, last = i === n - 1;
  $('tour-step').textContent = `${i + 1} sur ${n}`;
  $('tour-prev').hidden = i === 0;
  $('tour-skip').hidden = last;
  $('tour-next').innerHTML = last ? 'Terminer' : `Suivant ${ICON.chev}`;
  $('tour-slides').scrollTop = 0;
  countUp(els[i].querySelector('[data-count]'));
  // Annonce de l'étape (le focus reste sur « Suivant ») ; vidée d'abord pour qu'une même phrase soit relue.
  const s = slides[i], live = $('tour-live');
  live.textContent = '';
  clearTimeout(liveT);
  liveT = setTimeout(() => { live.textContent = `Étape ${i + 1} sur ${n} : ${s.title}${/[!?.]$/.test(s.title) ? '' : '.'} ${plain(s.text)}`; }, 250);
}

// Puces de carburants de la dernière étape : redessinées après un choix (focus conservé sur la puce).
export function syncTour() {
  const host = document.querySelector('#tour .tour-fuels');
  if (!host || !isOpen('tour')) return;
  const ae = host.contains(document.activeElement) ? document.activeElement : null;
  const key = !ae ? null : FUELS.includes(ae.dataset.fuel) ? `[data-fuel="${ae.dataset.fuel}"]` : ae.dataset.id ? `[data-act="vehicle"][data-id="${CSS.escape(ae.dataset.id)}"]` : null;
  host.innerHTML = fuelChips('Mes carburants');
  if (ae) ((key && host.querySelector(key)) || host.querySelector('[data-act="fuel"]'))?.focus();
}

// Compteur de stations de la première étape (0 → total), sauf en « mouvement réduit ».
function countUp(el) {
  cancelAnimationFrame(raf);
  if (!el) return;
  const n = +el.dataset.count;
  if (reduced() || !(n > 0)) { el.textContent = fmtInt(n); return; }
  const t0 = performance.now() + 450, D = 1300;
  const tick = t => {
    const k = Math.min(1, Math.max(0, (t - t0) / D));
    el.textContent = fmtInt(Math.round(n * (1 - (1 - k) ** 3)));
    if (k < 1) raf = requestAnimationFrame(tick);
  };
  el.textContent = '0';
  raf = requestAnimationFrame(tick);
}

// Balayage horizontal (écran tactile) : étape suivante / précédente.
function bindSwipe() {
  if (swipeBound) return;
  swipeBound = true;
  const v = $('tour-slides');
  let x0 = null, y0 = 0;
  v.addEventListener('touchstart', e => { const t = e.touches[0]; x0 = e.touches.length === 1 ? t.clientX : null; y0 = t.clientY; }, { passive: true });
  v.addEventListener('touchend', e => {
    if (x0 === null) return;
    const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 48 && Math.abs(dx) > 1.5 * Math.abs(dy)) tourStep(dx < 0 ? 1 : -1);
  }, { passive: true });
}
