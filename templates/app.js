// Carbu'Web — app.js : point d'entrée (module ES).
// Toutes les interactions passent par délégation d'événements : un élément porte
// data-act="…" (clic), data-change="…" (change) ou data-input="…" (saisie) et le nom
// est résolu dans les tables ci-dessous. Aucun gestionnaire inline, rien sur window.
import { state, prefs, setWelcomed } from './js/state.js';
import { $, E } from './js/helpers.js';
import { loadData } from './js/data.js';
import { go, back, render, rerender, registerViews, onScreenChange, initRouter, share, TABS } from './js/navigation.js';
import { onFiltersChange, toggleFuel, allFuels, toggleVehicle, fuelChips } from './js/filters.js';
import { onSearchInput, clearSearch, doSearch, renderRecent, clearRecentList } from './js/search.js';
import { locateMe, primeGeo, renderNear, onRadiusInput, rerenderNearList } from './js/near.js';
import { renderZone } from './js/zone.js';
import { renderStation } from './js/station.js';
import { renderExplorer, onExploreChange, sortDash, toggleReg, renderRanking } from './js/explore.js';
import { histSet } from './js/history.js';
import { renderFavs, toggleCurrent, togglePlace, removeFav, adjFavRadius, moveFav } from './js/favorites.js';
import { openVForm, closeVForm, saveVForm, delV, pickIcon, toggleVFuel, onVehiclesChange } from './js/vehicles.js';
import { openSettings, closeSettings, onDefaultRadius, onMaxAge, onTheme, onDataSaver, onNavApp, onMapStyle, onTripPref, applyTheme, exportData, importData, onImportFile, resetAll, refreshData, refreshEvery, scheduleRefresh, syncFooter } from './js/settings.js';
import { openGoSheet, onGoApp } from './js/directions.js';
import { closeDialog, topDialog, trapFocus } from './js/dialog.js';
import { showMapNow } from './js/map.js';
import { renderTripForm, renderTrip, renderHighwayForm, renderHighway, renderHighwayList, onTripInput, pickPlace, pickFirstPlace, useMyPosition, swapPlaces, submitTrip, detectHighway, setHwOrigin, onTripEntry, onTripLiters, setTripView, retryTrip, rerenderTrip, recalcFromHere, leaveTrip, openTripSettings, homeHighwayBanner, hoverStop, focusStop, showTripMap, toggleTripOpen, selectAlt, startAltsNow } from './js/tripview.js';

applyTheme();

// ---------------------------------------------------------------------------
// Vues
// ---------------------------------------------------------------------------

function renderHome(tab) {
  for (const t of TABS) $(`pane-${t}`).classList.toggle('hidden', t !== tab);
  if (tab === 'recherche') {
    $('onboard').classList.toggle('hidden', prefs.welcomed);
    $('home-filters').innerHTML = fuelChips();
    if ($('sinput').value.trim()) doSearch(); else { $('sresults').innerHTML = ''; renderRecent(); }
    homeHighwayBanner();
  } else if (tab === 'explorer') renderExplorer();
  else renderFavs();
}
registerViews({ home: renderHome, station: renderStation, near: renderNear, zone: renderZone, tripform: renderTripForm, trip: renderTrip, hwform: renderHighwayForm, highway: renderHighway });
onScreenChange(() => { closeAllDialogs(); leaveTrip(); });

// Visite guidée : module chargé à la demande (premier lancement, encart de l'accueil, Réglages, pied de page).
let tour = null;
const withTour = fn => import('./js/tour.js').then(m => { tour = m; fn(m); }).catch(e => console.warn('tour', e));
const onSearchTab = () => state.route?.view === 'home' && state.route.tab === 'recherche';
// Premier lancement sur l'accueil seulement : pas sur un lien profond ouvert depuis l'extérieur, ni pour
// un habitué qui a déjà des favoris, véhicules ou récents (l'encart de l'accueil lui propose la visite).
const firstLaunch = () => !prefs.welcomed && onSearchTab() && !prefs.favs.length && !prefs.vehicles.length && !prefs.recent.length;

// Filtres carburants / véhicule : la vue courante est redessinée (défilement conservé), ainsi que les
// puces de la dernière étape de la visite guidée si elle est ouverte.
onFiltersChange(() => { rerender(); tour?.syncTour(); });
onVehiclesChange(() => rerender());

// ---------------------------------------------------------------------------
// Actions (délégation)
// ---------------------------------------------------------------------------

const d = el => el.dataset;
const CLICK = {
  'locate': () => locateMe(),
  'search-clear': () => clearSearch(),
  'recent-clear': () => clearRecentList(),
  'fuel': el => toggleFuel(d(el).fuel),
  'fuel-all': () => allFuels(),
  'vehicle': el => toggleVehicle(d(el).id),
  'more': el => {
    if (d(el).list === 'explore') { state.expLimit = (state.expLimit || 40) + 40; renderRanking(); }
    else { state.listLimit = (state.listLimit || 40) + 40; if (d(el).list === 'near') rerenderNearList(); else if (d(el).list === 'trip') rerenderTrip(); else rerender(); }
  },
  'trip-pick': el => pickPlace(el),
  'trip-me': () => useMyPosition(),
  'trip-swap': () => swapPlaces(),
  'trip-go': () => submitTrip(),
  'trip-view': el => setTripView(d(el).v),
  'trip-retry': () => retryTrip(),
  'trip-recalc': () => recalcFromHere(),
  'trip-settings': () => openTripSettings(),
  'hw-detect': () => detectHighway(),
  'trip-focus': el => focusStop(el),
  'trip-map-view': () => showTripMap(),
  'trip-open': el => toggleTripOpen(el),
  'trip-alt': el => selectAlt(el),
  'trip-alts-go': () => startAltsNow(),
  'hw-origin': el => setHwOrigin(d(el).v),
  'fav-current': () => toggleCurrent(),
  'fav-place': el => togglePlace(+d(el).lat, +d(el).lon, d(el).name),
  'fav-remove': el => removeFav(+d(el).i),
  'fav-radius': el => adjFavRadius(+d(el).i, +d(el).d),
  'share': () => share(),
  'back': () => back(),
  'show-map': el => showMapNow(d(el).map),
  'hist-period': el => histSet('period', d(el).period),
  'go': el => openGoSheet(d(el).id),
  'go-app': el => onGoApp(el),
  'dialog-close': () => closeDialog(),
  'dash-sort': el => sortDash(d(el).fuel),
  'reg-toggle': el => toggleReg(el),
  'settings': () => openSettings(),
  'settings-close': () => closeSettings(),
  'v-add': () => openVForm(),
  'v-edit': el => openVForm(d(el).id),
  'v-del': el => delV(d(el).id),
  'v-icon': el => pickIcon(el),
  'v-fuel': el => toggleVFuel(el),
  'v-save': () => saveVForm(),
  'v-cancel': () => closeVForm(),
  'export': () => exportData(),
  'import': () => importData(),
  'reset': () => resetAll(),
  'refresh': () => refreshData({ manual: true }),
  'reload': () => location.reload(),
  'welcome-ok': () => { setWelcomed(); $('onboard').classList.add('hidden'); $('sinput').focus(); },
  'tour': () => { closeAllDialogs(); withTour(m => m.openTour()); },
  'tour-next': () => tour?.tourStep(1),
  'tour-prev': () => tour?.tourStep(-1),
  'tour-go': el => tour?.tourShow(+d(el).i),
  'tour-close': () => tour?.closeTour(),
  'tour-locate': () => { tour?.closeTour(); if (!onSearchTab()) go('#'); locateMe(); },
  'tour-search': () => { tour?.closeTour(); if (!onSearchTab()) go('#'); $('sinput').focus(); }
};
const CHANGE = {
  'sort': el => { state.sortFuel = el.value; state.listLimit = 0; if (state.route?.view === 'near') rerenderNearList(); else rerender(); },
  'trip-entry': el => onTripEntry(el),
  'trip-pref': el => onTripPref(el),
  'exp': el => onExploreChange(el),
  'exp-rank': el => { state.sortFuel = el.value; state.expLimit = 0; renderRanking(); },
  'hist-cmp': el => histSet('cmp', el.checked),
  'max-age': el => onMaxAge(el),
  'theme': el => onTheme(el),
  'data-saver': el => onDataSaver(el),
  'nav-app': el => onNavApp(el),
  'map-style': el => onMapStyle(el),
  'import-file': el => onImportFile(el)
};
// Survol (souris uniquement) : data-hover="nom" -> HOVER[nom](élément, entrée ?).
const HOVER = {
  'trip-stop': (el, on) => hoverStop(el, on)
};
const INPUT = {
  'search': () => onSearchInput(),
  'trip-q': el => onTripInput(el),
  'trip-liters': el => onTripLiters(el),
  'hw-q': () => renderHighwayList(),
  'radius': el => onRadiusInput(el),
  'default-radius': el => onDefaultRadius(el)
};

document.addEventListener('click', e => {
  // Liens internes (#…) : navigation applicative (historique, défilement restauré).
  const a = e.target.closest('a[href^="#"]');
  if (a?.classList.contains('skip-link')) { e.preventDefault(); $('mc').focus(); $('mc').scrollIntoView(); return; }
  if (a && !e.defaultPrevented && e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    go(a.getAttribute('href') === '#' ? '#' : a.getAttribute('href'));
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const fn = CLICK[el.dataset.act];
  if (!fn) return;
  // Un lien externe (application de navigation) doit s'ouvrir normalement.
  if (!el.matches('a[href]:not([href^="#"])')) e.preventDefault();
  fn(el, e);
});
// Ferme la fenêtre du dessus avec sa propre fonction (réglages : formulaire véhicule ; visite : marquée vue).
function closeTop() {
  const id = topDialog();
  if (id === 'settings-modal') closeSettings();
  else if (id === 'tour' && tour) tour.closeTour();
  else closeDialog();
}
function closeAllDialogs() { while (topDialog()) closeTop(); }
document.addEventListener('change', e => { const el = e.target.closest('[data-change]'); CHANGE[el?.dataset.change]?.(el); });
// Survol délégué, réservé aux pointeurs qui survolent vraiment (pas d'effet fantôme au toucher).
const canHover = matchMedia('(hover: hover) and (pointer: fine)');
let hoverEl = null;
document.addEventListener('mouseover', e => {
  if (!canHover.matches) return;
  const el = e.target.closest?.('[data-hover]') || null;
  if (el === hoverEl) return;
  if (hoverEl) HOVER[hoverEl.dataset.hover]?.(hoverEl, false);
  hoverEl = el;
  if (el) HOVER[el.dataset.hover]?.(el, true);
});
document.addEventListener('input', e => { const el = e.target.closest('[data-input]'); INPUT[el?.dataset.input]?.(el); });
// Fermer une fenêtre en touchant le fond (appui commencé sur le fond : un glissé depuis la fenêtre ne ferme rien).
let pressOnBackdrop = false;
document.addEventListener('pointerdown', e => { pressOnBackdrop = !!e.target.classList?.contains('dialog-backdrop'); });
document.addEventListener('click', e => {
  if (!pressOnBackdrop || !e.target.classList?.contains('dialog-backdrop')) return;
  closeTop();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && topDialog()) { closeTop(); return; }
  // Visite guidée : flèches gauche / droite = étape précédente / suivante.
  if (topDialog() === 'tour' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.target.closest?.('input, select, textarea')) {
    e.preventDefault();
    tour?.tourStep(e.key === 'ArrowRight' ? 1 : -1);
    return;
  }
  trapFocus(e);
  // Réordonner un favori au clavier : flèches haut/bas sur la poignée.
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target.matches?.('#fav-list .fav-h')) {
    e.preventDefault();
    moveFav(+e.target.closest('[data-di]').dataset.di, e.key === 'ArrowUp' ? -1 : 1);
  }
  // « / » place le curseur dans la recherche (bureau).
  if (e.key === '/' && !topDialog() && !e.target.closest('input, textarea, select') && onSearchTab()) { e.preventDefault(); $('sinput').focus(); }
});
$('sinput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(state.searchT); doSearch(); } });
// Saisie d'un trajet : Entrée retient la première suggestion.
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches?.('[data-input="trip-q"]')) { e.preventDefault(); pickFirstPlace(); } });

// Retour sur l'appli après une pause : revalider les prix (requête conditionnelle, ~0 octet si inchangés).
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.db && Date.now() - state.lastFetch > refreshEvery()) refreshData();
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (prefs.theme === 'auto') { applyTheme(); rerender(); } });

// ---------------------------------------------------------------------------
// Démarrage
// ---------------------------------------------------------------------------

initRouter();
(async () => {
  try {
    await loadData();
  } catch (e) {
    $('loading').innerHTML = `<div class="error-block notice"><b>Impossible de charger les prix</b><span>${E(e.message || 'Erreur réseau')}</span><button type="button" class="btn btn-p btn-sm" data-act="reload">Réessayer</button></div>`;
    return;
  }
  $('loading').classList.add('hidden');
  syncFooter();
  render();
  if (firstLaunch()) withTour(m => m.openTour());
  primeGeo();
  scheduleRefresh();
  // Anciennes versions : un service worker de cache a existé, s'assurer qu'il a disparu.
  navigator.serviceWorker?.getRegistrations?.().then(rs => rs.forEach(r => r.unregister())).catch(() => {});
})();
