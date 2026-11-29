# Carbu'Web — Guide Claude Code

Comparateur de prix carburants en France. Site statique regenere par CI (cron `*/5` demande, mais GitHub n'execute en pratique que ~3 runs/jour) (GitHub Actions → GitHub Pages). Domaine : `carbuweb.folf.fr`.

**Deux parties independantes :**
- `pipeline/` : Python, telecharge les donnees, construit la base du jour puis `build/` (donnees navigateur compactes + site)
- `templates/` : Source frontend (JS/CSS/HTML), jamais servi directement — copie + minification dans `build/`

**Historique des prix** : branche git orpheline `history` (donnees seulement), mise a jour par `pipeline/history.py` a chaque build et servie sous `build/history/`. Sources : archives annuelles officielles **depuis 2007** (toutes les annees manquantes importees au build suivant, dans un budget de temps) + prix du build courant.

**Trajets et autoroute** : « Sur mon trajet » (A → B) et « Sur l'autoroute » (detection GPS ou choix manuel, sens en points cardinaux) classent les stations par cout reel du plein (prix × litres + carburant du detour + peage en plus). Un trajet A → B propose **jusqu'a 3 itineraires** (le plus rapide, sans peage, sans autoroute ; secours : le plus court, itineraire bis), chacun avec ses stations, ou toutes leurs stations dans un meme classement. Itineraires et vrais detours : IGN Geoplateforme (navigateur, sans cle) ; sorties, gares et tarifs de peage, terminus des autoroutes : `build/roads.<hash>.json` (pipeline, charge a la demande).

**Premier lancement** : visite guidee animee (9 etapes : recherche, comparaison, trajet (3 itineraires), autoroute, « Y aller », historique, favoris et vehicule, choix des carburants), relancable depuis Reglages et le pied de page.

**Objectifs produit** : interface evidente pour n'importe qui (libelles en clair, pas de jargon, etat visible sans couleur seule), economie de donnees mobiles, aucun traceur ni cookie, **chaque source de donnees a un repli** (sa panne ne degrade que la fonctionnalite qui en depend ; etat visible dans Reglages > Sources de donnees).

---

## 1. Decider quoi modifier

| Tache | Fichiers a toucher |
|-------|--------------------|
| Nouvelle fonctionnalite UI | `templates/js/[module].js` + `templates/index.html` si nouveaux IDs + `templates/css/[vue].css` + action dans `templates/app.js` (tables `CLICK`/`CHANGE`/`INPUT`) |
| Nouvel ecran (route) | `templates/js/navigation.js` (`parseHash` + constructeur de hash) + vue enregistree dans `app.js` (`registerViews`) |
| Modifier le pipeline de donnees | `pipeline/[phase].py` + `pipeline/config.py` si nouvelles constantes |
| Changer les donnees servies au navigateur | `pipeline/export.py` (format v3) **ET** `templates/js/data.js` (hydratation) + `tests/test_export.py` + `tests/front.test.mjs` |
| Changer la base complete (database-*.json) | `pipeline/aggregates.py` ou `stations.py` ; verifier `export.py` et `history.py` qui la lisent |
| Modifier les styles | `templates/css/[fichier].css` uniquement — jamais de `style=` inline |
| Ajouter une classe utilitaire generique | `templates/css/utilities.css` (prefixe `.u-*`) |
| Mettre a jour le PWA manifest | `templates/manifest.webmanifest` + `pipeline/generate.py` (copie) |
| Modifier la generation du site | `pipeline/generate.py` + verifier placeholders dans `templates/index.html` |
| Ajouter un carburant | `pipeline/config.py` (ALL_FUELS) **ET** `templates/js/state.js` (FUELS) — les deux **doivent** etre synchronises (+ jeton `--fuel-*`, classe `.sw-*`) |
| Modifier les seuils de fraicheur des prix | `templates/js/freshness.js` |
| Modifier les seuils de classification prix (cheap/mid/dear) | `templates/js/state.js` (PRICE_EPS, PRICE_NEAR) + `templates/js/helpers.js` (`NEAR_KM`, voisinage) |
| Modifier le rayon de recherche | `templates/js/state.js` (RADIUS_*) ; curseur inline : `filters.js` (`radiusControl`) + `near.js` |
| Modifier le selecteur de carburants / vehicule | `templates/js/filters.js` (`fuelChips()`, **unique** composant de choix des carburants, utilise partout) |
| Modifier « Y aller » (applications de navigation) | `templates/js/directions.js` (+ reglage dans `settings.js`) |
| Modifier les cartes (fonds plan / satellite) | `templates/js/map.js` |
| Modifier le workflow CI / deploiement | `.github/workflows/build.yml` (jobs `build` puis `deploy` separes) |
| Modifier les placeholders HTML | `pipeline/generate.py` (liste exhaustive) + `templates/index.html` |
| Modifier l'historique (sources, fusion, zones, garde-fous, import retroactif) | `pipeline/history.py` + constantes `HISTORY_*` de `pipeline/config.py` + `tests/test_history.py` |
| Changer le format des fichiers d'historique | `pipeline/history.py` (incrementer `HISTORY_SCHEMA`, `README_TEXT`) **ET** decodeurs de `templates/js/history.js` |
| Modifier l'affichage de l'historique (graphiques, periodes, tableaux) | `templates/js/history.js` + `templates/css/history.css` |
| Modifier le format d'affichage des prix | `templates/js/helpers.js` (`fmtP`, `fmtEur`, `fmtCts`) + `templates/js/prices.js` (`ptag`) — jamais de `toFixed` sur un prix affiche |
| Ajouter une preference persistee | `templates/js/state.js` (cle `LS`, lecture validee, setter, `exportPrefs`/`importPrefs`) |
| Modifier les ecrans trajet / autoroute (saisie, frise, classement, detection, suivi en direct, bandeau d'accueil) | `templates/js/tripview.js` + `templates/css/trip.css` (+ actions `trip-*` / `hw-*` dans `app.js`) |
| Modifier l'analyse d'un trajet (couloir, aires du bon cote, sorties, estimation du detour, cout reel, verdict) | `templates/js/trip.js` (sans DOM) + `tests/front.test.mjs` (jeux figes `tests/fixtures/`) + **`node tests/territory.mjs`** (23 trajets reels sur tout le territoire, reseau, itineraires alternatifs compris) |
| Modifier les itineraires alternatifs (candidats, contraintes IGN, doublons, itineraire bis, description « par … », cartes de choix, vue « toutes les stations ») | `templates/js/trip.js` (`ALT_KINDS`, `altVerdict`, `bisVia`, `alternatives`, `mainRoads`) + `templates/js/geo.js` (`overlapShare`, `offsetPoint`, `spurAt`, `cutSpur`) + `templates/js/tripview.js` (`startAlts`, `paintAlts`, `chooseAlt`, `paintAll*`, `viaText`) + `templates/js/map.js` (`opts.lines`, `onLine`) + `templates/css/trip.css` (`.alt-*`) + tests « itineraires alternatifs » de `tests/front.test.mjs` + `node tests/territory.mjs` |
| Modifier le calcul du peage (evenements, tickets, barrieres) | `templates/js/roads.js` (`tollEvents`, `priceEvents`) + tests front |
| Modifier les donnees autoroutes (sorties, gares, tarifs, terminus) ou leurs sources | `pipeline/roads.py` + constantes `ROADS_*` / `OPENTOLLDATA_*` / `IGN_WFS_URL` de `config.py` + `tests/test_roads.py` + `templates/js/roads.js` (`hydrateRoads`) |
| Modifier les appels IGN (itineraire, WFS) | `templates/js/ign.js` (file d'attente, moteurs de secours) |
| Modifier la detection GPS (3 positions, boussole, chaussee, terminus) | `templates/js/gps.js` |
| Ajouter / modifier une source de donnees | build : `pipeline/sources.py` (`CATALOG` + `record()`), repli obligatoire ; navigateur : `templates/js/sources.js` (`LIVE` + `markLive()`) |
| Modifier la visite guidee du premier lancement (etapes, textes, illustrations animees, declenchement) | `templates/js/tour.js` (`tourSlides()`, ouverture / navigation) + `templates/css/tour.css` (classes `.ob-*`, animations) + coquille `#tour` et encart `#onboard` dans `templates/index.html` + actions `tour*` / `firstLaunch()` dans `app.js` + tests « visite guidee » de `tests/front.test.mjs` |
| Modifier les parametres trajet (detour max, horizon, litres, consommation, classe, peage saisi) | `templates/js/state.js` (`prefs.trip`, `tripParams()`) + `templates/index.html` (section `#m-trip`) + `settings.js` (`onTripPref`) |

**Modules JS — responsabilites :**

| Module | Role |
|--------|------|
| `app.js` | Point d'entree : demarrage, tables d'actions (delegation d'evenements), vue d'accueil (+ bandeau autoroute, invitation `#onboard`), fenetres (`closeTop()` : Echap, fond, changement d'ecran), raccourcis clavier (Entree dans la saisie d'un trajet, fleches dans la visite guidee), rafraichissement au retour, `leaveTrip()` a chaque changement d'ecran, visite guidee au premier lancement (`firstLaunch()`, `import()` a la demande de `tour.js`) |
| `state.js` | Constantes, preferences persistees (lecture validee, ecriture tolerante aux erreurs, sauvegarde/restauration), etat d'execution |
| `data.js` | Chargement econome (`data.json` + `stations.<hash>.json`, requetes conditionnelles), hydratation, index derives (recherche, codes postaux, zones), statistiques par zone |
| `helpers.js` | `E()`, `norm()`, formats FR (prix, centimes, km, dates relatives), `hav()`, `titleCase()`, `toast()` (avec action « Annuler »), icones SVG |
| `navigation.js` | Routeur par fragment d'URL (`#s/…`, `#p/…`, `#z/…`, `#t[/…]`, `#a[/…]`, `#explorer`, `#favoris`), constructeurs `tripHash()` / `highwayHash()`, retour + restauration du defilement, en-tete des ecrans de detail, partage |
| `filters.js` | Selecteur unique de carburants (puces, selection multiple) + puces vehicules, curseur de rayon |
| `lists.js` | Lignes de liste partagees, tri, pagination « Voir plus », bandeau « Meilleurs prix », marqueurs de carte |
| `search.js` | Recherche accueil (zones + stations locales, puis Nominatim), recents (lieux, stations, trajets, autoroutes : `recentTripRow`) |
| `near.js` | Geolocalisation + ecran « autour d'un point » (rayon inline, tri) |
| `zone.js` | Ecran region / departement (navigation entre departements) |
| `station.js` | Fiche station : « Y aller », prix + rang local + ecart a la moyenne, alternatives, carte, historique |
| `explore.js` | Explorer : prix moyens nationaux, filtres (carburants + zone), classement, tableau regional |
| `favorites.js` | Favoris lieux + stations (avec « Y aller »), reordonnancement (glisser ou fleches), suppression annulable |
| `vehicles.js` | Profils vehicules (CRUD) dans les reglages : carburants, reservoir, consommation, classe de peage |
| `settings.js` | Reglages : trajets et autoroute (`onTripPref`), application de navigation, theme, fond de carte, economie de donnees, sauvegarde/restauration/effacement, rafraichissement des prix, sources de donnees, pied de page |
| `dialog.js` | Fenetres modales : ouverture/fermeture, pile, focus piege (parties `inert` exclues), retour du focus (element encore visible, sinon `#mc`) |
| `directions.js` | « Y aller » omnicanal : Waze / Google Maps / Apple Plans partout, geo: sur Android, choix memorise, fenetre de choix |
| `prices.js` | Voisinage (cache), rang local, classe de prix, meilleur prix, plein estime, `ptag()` |
| `history.js` | Historique : une courbe par carburant choisi (station + moyenne du departement en pointilles), evolution par zone (Explorer), tableaux de synthese, tendance 7 j |
| `freshness.js` | Anciennete des prix : `isExpired()`, `visiblePrice()`, badges, libelles |
| `map.js` | Cartes Leaflet (chargees a la demande), pastilles de prix du carburant choisi, trace d'itineraire + depart / arrivee / position (`opts.line`, `ends`, `me`), plusieurs itineraires numerotes (`opts.lines` : affiche en trait plein, autres en pointilles cliquables, `onLine(i)`), mise a jour sur place (`opts.key` : marqueurs remplaces, vue conservee), etape mise en avant (`mapFocus`, `mapFitAll`), points gris des stations « considerees » (`far`), bouton Plan / Satellite (photos IGN), « Y aller » dans les bulles, carte differee en economie de donnees |
| `vendor.js` | Chargement a la demande de Leaflet et Chart.js (SRI) |
| `drag-drop.js` | TouchDragReorder (favoris + vehicules) |
| `geo.js` | Geometrie pure des trajets : polyligne IGN, assemblage des etapes, index par grille, projection (distance, position le long du trajet, cote gauche/droite), echantillonnage, simplification ; itineraires alternatifs : part commune de deux traces (`overlapShare`), point decale (`offsetPoint`), aller-retour en impasse (`spurAt`, `cutSpur`) |
| `ign.js` | IGN Geoplateforme : itineraire (`bdtopo-pgr` puis `bdtopo-osrm` puis `bdtopo-valhalla` ; `optimization` fastest/shortest, `constraints`), WFS BD TOPO (troncons d'autoroute autour d'un point) ; files d'attente par `lane` ('main' : trajet + vrais detours, a deux niveaux `priority` ; 'alt' : itineraires alternatifs), departs espaces toutes files confondues (`START_MS`), delai maximal par requete (`TIMEOUT`), nouvelle tentative |
| `roads.js` | Donnees autoroutes (chargement a la demande, index), tarifs gare a gare, evenements et prix du peage d'un trace, gares d'entree plausibles |
| `trip.js` | Analyse d'un trajet (sans DOM) : stations du couloir (`aire` / `exit` / `route`, `opposite`, `dropped` avec raison), sorties de la chaussee suivie, estimation puis vrai detour (`applyReal`, reference = trajet direct meme moteur), peage en plus, cout reel, classement, stations considerees, plan de couverture (`realPlan`), representants pour la carte ; itineraires alternatifs (`ALT_KINDS`, `altVerdict`, `bisVia`, `alternatives` avec fonction de calcul injectee, `mainRoads` « par A77, N7 ») |
| `gps.js` | 3 positions -> vitesse et cap ; boussole a l'arret ; chaussee sous la position ; terminus vise ; suivi en direct |
| `tripview.js` | Ecrans `#t` (saisie A → B, trajet) et `#a` (autoroute : detection, choix, resultats) : trace rapide puis detaille, itineraires alternatifs (`t.alts`, un etat par itineraire ; cartes de choix `#trip-alts` : duree, peage, carburant, stations, « trajet le moins cher » ; vue « toutes les stations des 3 itineraires » `t.sel = -1`), barre de progression + bande « tout le trajet » (une par itineraire affiche), recommandation, frise, classement (+ stations considerees), balayage des vrais detours (a tour de role entre itineraires affiches), etape survolee / choisie sur la carte (`hoverStop`, `focusStop`), suivi en direct, bandeau « Vous roulez sur l'A7 » |
| `tour.js` | Visite guidee (chargee a la demande) : etapes (`tourSlides()`, prix d'exemple = mediane nationale du jour `samplePrices()`), fenetre `#tour` (`openTour`, `tourStep`, `tourShow`, `closeTour` = visite vue), points d'etape, balayage tactile, annonce `#tour-live`, compteur de stations, puces de carburants de la derniere etape (`syncTour`) |
| `sources.js` | Etat des sources (build : `data.json` ; navigateur : appels de la session) et rubrique repliee « Sources de donnees » des reglages |

---

## 2. Mise a jour de ce fichier (obligatoire)

**Ce fichier doit etre mis a jour a chaque modification qui change l'architecture, les conventions ou les flux de donnees.**

Cas qui declenchent une mise a jour obligatoire :
- Ajout ou suppression d'un module JS → mettre a jour le tableau des modules section 1
- Ajout d'un nouveau type de tache recurrente → ajouter une ligne dans le tableau "Decider quoi modifier"
- Nouvelle convention ou regle etablie → section 3
- Nouveau piege decouvert → section 6
- Changement du format des donnees navigateur ou de la branche `history` → section 4
- Nouvelle commande utile → section 7
- Nouveau placeholder HTML → section 3 (liste placeholders) + section 7

**Ne jamais laisser ce fichier desynchronise du code.** Un CLAUDE.md obsolete est pire qu'un CLAUDE.md absent.

---

## 3. Conventions strictes (jamais devier)

**Ne jamais modifier `build/`** — genere automatiquement, ecrase au prochain build.

**Pas de styles inline** — ni dans `templates/index.html`, ni dans les template strings JS (`style="..."`), ni via `el.style.x` (seule exception documentee : `drag-drop.js` positionne le fantome). Tout CSS vit dans `templates/css/`. Besoins ponctuels : classes `.u-*` de `utilities.css`.

**Pas de gestionnaire inline, rien sur `window`** — toutes les interactions passent par delegation (`app.js`) : un element porte `data-act="nom"` (clic), `data-change="nom"` (evenement change), `data-input="nom"` (saisie) ou `data-hover="nom"` (survol a la souris seulement : `HOVER[nom](el, entree)`, ignore au toucher), et `nom` est resolu dans les tables `CLICK` / `CHANGE` / `INPUT` / `HOVER`. Les parametres passent par `data-*` (lus via `dataset`, donc jamais interpretes comme du code). Ne jamais reintroduire `onclick="..."`.

**Navigation = liens `<a href="#…">`** — toute destination (station, lieu, zone, onglet) est un vrai lien construit avec `stationHash()`, `nearHash()`, `zoneHash()` ; `app.js` intercepte le clic gauche simple et appelle `go()`. Clic molette / Ctrl+clic ouvrent un nouvel onglet (lien profond).

**Pas de `var`** — uniquement `const` et `let`.

**Synchronisation FUELS obligatoire** — `pipeline/config.py` (ALL_FUELS) et `templates/js/state.js` (FUELS) listent exactement les memes carburants dans le meme ordre : `["Gazole", "SP95", "E10", "SP98", "E85", "GPLc"]`. Chaque carburant a un jeton couleur `--fuel-<nom en minuscules>` (clair + sombre + `[data-theme="dark"]`, `variables.css`) et une classe `.sw-<nom>` (`history.css`). Le format v3 transmet les carburants par index dans cet ordre.

**Prix affiches au format francais** — toujours via `fmtP()` / `fmtEur()` (3 decimales, virgule : `1,789 €`) et `fmtCts()` pour les ecarts (`+1,2 ct`). Les etiquettes prix des listes passent par `ptag()` (`prices.js`).

**Texte externe → toujours `E()`** — `E()` (`helpers.js`) echappe `& < > " '` ; obligatoire sur tout contenu venant de l'utilisateur, des donnees, de Nominatim ou des noms de stations/villes, y compris dans les attributs `data-*` et `aria-label`.

**Etat jamais porte par la seule couleur** — prix : couleur + rang / ecart ecrit ; puces : `aria-pressed` + coche ✓ ; variations : fleche ▲▼ + signe ; verdict de sortie : ✓ / ✕ + texte « Rentable / Pas rentable » + montant signe ; directions : nom du point cardinal + fleche (`cardinal()`), jamais la fleche seule ; itineraires : numero 1 / 2 / 3 + nom (« Sans peage »), teinte `--alt-n` en complement, sur la carte trait plein (affiche) ou pointille + numero pose sur le trace, carte choisie « ✓ affiche » + `aria-pressed`.

**Couleurs des graphiques** — une teinte fixe par carburant (`fuelColor()` lit `--fuel-*`), identique dans tous les graphiques ; palette validee daltonisme dans l'ordre FUELS, ne pas la permuter. Pas de camembert, pas de double axe ; tout graphique est accompagne d'un tableau de synthese chiffre (pas de tableau brut par periode).

**Un seul selecteur de carburants** — le composant `fuelChips()` (`filters.js`) est le seul moyen de choisir des carburants, partout (accueil, listes, fiche station, Explorer, favoris, formulaire vehicule avec la meme apparence). Toutes les vues (listes, prix, historique, classement, tableaux) affichent `prefs.fuels`. Quand un seul carburant est necessaire (tri, classement), on le choisit parmi la selection avec `sortSelect()`. Ne pas ajouter de selecteur de carburant propre a une vue.

**Noms de carburants** — jamais de `text-transform: uppercase` (« GPLc » deviendrait « GPLC »).

**Pas de framework, pas de bundler, pas de npm** — vanilla JS ES modules uniquement. Bibliotheques externes (Leaflet, Chart.js) chargees a la demande par `vendor.js`, versions figees + SRI.

**Placeholders HTML** — format `{{NOM_MAJUSCULES}}` uniquement. Liste complete actuelle : `{{BUILD_DATE}}`, `{{BUILD_DATETIME_PARIS}}`, `{{BUILD_DATETIME_ISO}}`, `{{STATION_COUNT}}`, `{{FUEL_DATA_UPDATE_FOOTER_HTML}}`, `{{GIT_COMMIT_HTML}}`, `{{APP_JS}}`, `{{ICON_SVG}}`, `{{STYLES_CSS}}`. Ne pas en inventer sans les implementer dans `pipeline/generate.py`.

**Ordre CSS fixe** — `pipeline/generate.py` concatene : variables → base → layout → nav → search → station → explore → favorites → vehicles → history → trip → tour → components → map → utilities. `variables.css` en tete, `utilities.css` en queue.

**Theme** — tokens dans `variables.css` : clair par defaut, sombre sous `@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) }` **et** `:root[data-theme="dark"]` (meme bloc duplique : le garder synchronise). Reglages > Theme pose `data-theme` sur `<html>`.

**Timestamps** — base complete : `maj_iso` en ISO 8601 avec offset Paris, jamais UTC brut. Donnees navigateur : minutes depuis l'epoch (`t0` + delta), hydratees en millisecondes (`entry.t`).

**IDs HTML ↔ JS coherents** — tout ID utilise dans JS doit exister dans `templates/index.html`. Exceptions dynamiques connues : `footer-fuel-data-datetime` (injecte par `{{FUEL_DATA_UPDATE_FOOTER_HTML}}`), `near-r`, `near-sort`, `near-results`, `near-best`, `near-map`, `zone-sort`, `zone-map`, `station-map`, `explore-map`, `exp-rank`, `hist-body`, `hist-chart`, `zone-chart`, `osm-slot`, `go-remember`, `tf-a`, `tf-b`, `tf-sugg`, `tf-recent`, `trip-live`, `trip-sum`, `trip-best`, `trip-list`, `trip-liters`, `trip-map`, `hw-status`, `hw-list`, `hw-q`, `trip-prog`, `trip-alts`, `trip-tabs`.

**Historique : la branche `history` n'est ecrite que par la CI** — jamais de commit manuel dessus ; la reconstruire si besoin avec `python -m pipeline.history backfill …` puis laisser la CI publier.

**Fenetres = `<div role="dialog">`** (`#settings-modal`, `#go-sheet`, `#tour`) — pas de balise `<dialog>`. Ouverture/fermeture via `dialog.js` (`openDialog` / `closeDialog`, classe `.hidden`), focus piege, Echap et clic sur le fond (appui commence sur le fond) ferment la fenetre du dessus via `closeTop()` (`app.js`) : une fenetre qui a sa propre fermeture (reglages, visite) y est aiguillee.

**Animations (visite guidee)** — CSS uniquement, jouees une fois sur l'etape affichee (`.tour-slide.is-active`), toutes finies en moins de 5 s (WCAG 2.2.2 : sinon il faudrait un bouton pause), jamais `infinite`, `fill-mode both` (etat final garde). « Mouvement reduit » : `base.css` annule les durees, `tour.css` les delais (etat final immediat) ; le compteur JS saute a la valeur finale. Illustrations decoratives (`aria-hidden`), le texte de l'etape est annonce par `#tour-live` ; etat d'etape lisible sans couleur (« 3 sur 9 », point courant plus large, `aria-current="step"`).

**Liens externes dans la delegation** — un `<a href="https://…">` portant `data-act` (ex. « Y aller ») n'est pas bloque : `app.js` n'appelle `preventDefault()` que pour les autres elements.

**Pas d'horaires d'ouverture** — retires (donnees source trop souvent absentes ou fausses) : ni exportes, ni affiches. Ne pas les reintroduire sans source fiable.

**Preferences persistees** — uniquement via `state.js` : chaque lecture est validee (`cleanFav`, `cleanVehicle`, bornes numeriques), chaque ecriture passe par `write()` (try/catch : navigation privee, quota). Toute nouvelle preference doit aussi etre couverte par `exportPrefs()` / `importPrefs()`.

**Sources de donnees resilientes** — toute source a un repli et un etat. Build : `sources.record(id, 'ok'|'cache'|'fallback'|'error')`, publie dans `data.json` (`sources`) ; seules les deux sources de prix sont indispensables (une seule suffit). Navigateur : `markLive(id, ok)` a chaque appel externe (IGN, Nominatim, tuiles, CDN). Une nouvelle source = une entree `CATALOG` / `LIVE` avec son repli decrit.

**Services externes interroges par le navigateur** — Nominatim (recherche), tuiles OSM / IGN, IGN itineraire + WFS (seulement depart, arrivee, stations candidates ou position : jamais d'identifiant). Ne jamais envoyer la liste des favoris ni des donnees de l'appareil.

**Cout reel d'un plein** — `prix × litres + km de detour × consommation / 100 × prix + peage en plus` (`trip.js` `evaluate`). Le peage en plus vient, par ordre de preference, du vrai detour IGN, des tarifs (gare de la sortie), de « section gratuite », sinon de la valeur saisie (`prefs.trip.toll`) et le verdict affiche le seuil de rentabilite.

**Suppression = annulable** — retirer un favori ou un vehicule affiche un toast « Annuler » (`toast(msg, {label, fn})`) plutot qu'une confirmation bloquante. Seul « Tout effacer » demande confirmation.

---

## 4. Architecture & flux de donnees

**Flux build Python :**
```
download.py
  └── dedup.py (phase 1 : dedoublonnage quotidien)
        └── stations.py (phases 2-3 : creation + fusion flux instantane)
              └── purge.py (phase 4 : stations sans prix)
                    └── aggregates.py (phase 5 : agregats + index) → datasets/database-<date>.json
                          └── generate.py → build/ (export.py : data.json + stations.<hash>.json ; HTML/CSS/JS)
                                └── history.py (phase 6 : branche history → build/history/, jamais bloquante)
```

**Phase historique (`pipeline/history.py`) :**
```
archives annuelles : annee courante + precedente (si Last-Modified a change),
                     puis toutes les annees manquantes jusqu'a 2007 (HISTORY_BACKFILL_PER_RUN, defaut 30)
                     tant que HISTORY_BACKFILL_BUDGET_S (defaut 900 s) n'est pas depasse
                     (~15 s/an, ~1,2 Go de RAM pour 2007→aujourd'hui)
  → remplacent les releves des jours qu'elles couvrent (elles font foi)
prix du build (database du jour)
  → completent la fin de serie (jour = date UTC de maj_iso, convention des archives)
garde-fou : stations jamais supprimees, releves −1 % max, sinon rien n'est ecrit
moyennes de zone recalculees sur les seules plages modifiees (tableaux de differences)
  → fichiers station modifies + zones + index.json, puis copie dans build/history/
```

**Flux runtime JS :**
```
app.js (module)
  → applyTheme() ; initRouter()
  → loadData() : data.json (revalide, ETag) → stations.<hash>.json (cache HTTP) → hydratation → state.db
  → render() : route courante (fragment d'URL) → vue enregistree
  → premier lancement (accueil, rien d'enregistre, visite jamais vue) : import('./js/tour.js') → openTour()
    (lien profond ou habitue : invitation `#onboard` sur l'accueil a la place)
  → primeGeo() (si permission deja accordee) ; scheduleRefresh() (20 min, page visible, sauf economie de donnees)
  → interactions : delegation data-act / data-change / data-input → modules specialises
  → retour sur l'onglet apres une pause → refreshData() (requete conditionnelle)

trajet A → B (#t/A/B) — itineraires alternatifs, en parallele du plus rapide (file IGN 'alt') :
  alternatives() : 'peage' (waytype=autoroute interdit) + 'autoroute' (nature=type_autoroutier interdite)
  lances tout de suite ; compares au plus rapide detaille (part commune >= ALT_SAME = doublon, trop lent
  = ecarte) ; si besoin, secours 'court' (shortest, importance 1 a 3, doit etre plus court) puis 'bis-g'
  / 'bis-d' (point decale de 20 % au milieu du trajet, impasse retiree) ; 3 itineraires au plus
  → chaque itineraire retenu : peage, analyse, carte de choix, trace numerote ; vrais detours de
  l'itineraire affiche (ou des 3, a tour de role, budget partage) ; economie de donnees : a la demande

trajet (#t/A/B) ou autoroute (#a/A7/1[/position]) — tripview.js :
  loadRoads() + ign.route() (pgr → osrm → valhalla) → tollEvents/priceEvents (peage, gare d'entree estimee
  si le depart est deja sur une section payante) → analyze() (couloir, aires du bon cote, sorties de la
  chaussee, horizon) → estimateExitTolls() → evaluate() (cout reel) → affichage
  → en arriere-plan : vrai detour IGN (point avant la sortie → station → point apres le retour) pour les
    meilleures stations et la meilleure de chaque sortie (40 max) → applyReal() → redessin
  → depart « Ma position » : suivi en direct (watchPosition), progression projetee sur le trajet
mode autoroute par la position : sampleMotion (3 positions) → [boussole a l'arret] → motorwaysNear (WFS)
  → pickCarriageway (chaussee dans le sens du cap) → directionTo (terminus) → #a/<ref>/<0|1>/<position>
```

**Etat (`state.js`) :**
- `prefs` : preferences persistees (`radius`, `maxAge`, `fuels`, `favs`, `vehicles` {…, tank, conso, cls}, `activeV`, `hist` {period, cmp}, `dataSaver`, `theme`, `recent` (lieux `p`, stations `s`, trajets `t`, autoroutes `a`), `welcomed` (visite guidee vue, passee ou refusee : `setWelcomed()`), `navApp` ('ask'|'waze'|'gmaps'|'apple'|'geo'), `mapStyle` ('plan'|'sat'), `trip` {detour, horizon (min, 0 = tout), liters, conso, cls, toll}) — modifiees uniquement via les setters / `save*()` du module ; `tripParams()` = vehicule actif sinon `prefs.trip`
- `state` : etat d'execution (`db`, `route`, `origin`, `geo`, `motion`, `sortFuel`, pagination, cartes, graphiques, caches de l'historique, `roads`, `trip` {key, route, vias, an…}, `tripReq`, `tripForm`, `tripView`, `tripLiters`, `tripEntry`, `hwOrigin`…)
- Cles localStorage : constante `LS` (`carbuRadius`, `carbuFavorites`, `carbuVehicles`, `carbuActiveVehicle`, `carbuFuelSel`, `carbuWelcome`, `carbuMaxAge`, `carbuHistory`, `carbuDataSaver`, `carbuTheme`, `carbuRecent`, `carbuNavApp`, `carbuMapStyle`, `carbuTrip`). `carbuFuels` (ancien filtre sans UI) est purge au demarrage.

**Donnees navigateur (format v3, `pipeline/export.py` → `templates/js/data.js`) :**
```
stations.<hash>.json   (nom adresse par contenu ; ~0,9 Mo brut, ~360 Ko gzip, en cache tant qu'il ne change pas)
  {"v":3, "fuels":[...], "regions":[nom], "depts":[[nom, code, i_region]], "brands":[nom],
   "s":[[id, i_brand|-1, osm ("n123"/"w123"/""), adresse, ville, cp, i_dept, lat, lon], ...],
   "a":[index des stations d'autoroute (champ pop = "A" de la source)]}
  departement : nom de la source (code postal en secours) ; code 2A/2B pour la Corse
  lat/lon : position OpenStreetMap si a moins de 300 m de la position officielle (souvent arrondie
            a ~100 m : le cote de l'autoroute en depend), sinon position officielle

data.json              (~520 Ko brut, ~145 Ko gzip, seul fichier re-telecharge quand les prix changent)
  {"v":3, "built", "updated", "updated_label", "stations":"stations.<hash>.json", "n", "t0":minutes,
   "p":[[i_carburant, prix millimes, minutes depuis t0, ...], ...]   (aligne ligne a ligne sur "s")
   "r":{"<index>":[i_carburant, jour depuis 1970, ...]},             (ruptures de moins de EXPORT_RUPTURE_MAX_AGE_DAYS)
   "roads":"roads.<hash>.json" (absent si aucune donnee autoroute), "sources":[{id, name, url, use, mode, status, detail, date}]}

roads.<hash>.json      (~750 Ko brut, ~250 Ko gzip, charge seulement par les ecrans trajet / autoroute)
  {"v":1, "built", "j":[[lat, lon, numero, nom, commune proche], ...],          sorties (OSM motorway_junction)
   "g":[[nom, libelle, lat, lon, flags, societe, c1, c2, c5], ...],             gares ; flags 1 = ouverte (forfait
        c1/c2/c5 en centimes, classes 1/2/5), 2 = sur la voie principale, 4 = position des cabines inconnue
   "c":[[i, j, c1, c2, c5], ...],                                              systeme ferme, i < j (symetrique)
   "h":[[ref, lat_a, lon_a, ville_a, lat_b, lon_b, ville_b, km], ...],         autoroutes (terminus a = nord)
   "tolls":{"year", "official"}}
```
**Phase autoroutes (`pipeline/roads.py`, dans `generate.py`, jamais bloquante) :**
```
junctions : Overpass motorway_junction (numero, nom ; sinon commune de la station la plus proche) ;
            sorties sans numero ni nom gardees (voies express), sauf aires et bifurcations vers une autoroute
tolls     : OpenTollData (gares + tarifs, ODbL) ← tarifs officiels APRR/AREA data.gouv.fr prioritaires
            + Overpass : cabines sur highway=motorway/trunk (voie principale) ou motorway_link (bretelle)
highways  : IGN WFS route_numerotee_ou_nommee (Autoroute) → terminus (points les plus eloignes), hors
            parties etrangeres / outre-mer ; libelle = ville la plus importante (nb de stations) a 14 km
cache     : datasets/roads-<partie>-<date>.json reutilise 7 jours sans requete ; au-dela nouvelle requete,
            copie precedente en secours ; aucune copie → partie absente (fonction degradee).
            `PART_VERSION` : changer le filtrage d'une partie = incrementer sa version (sinon la CI garde
            l'ancienne copie jusqu'a 7 jours)
```
**Station hydratee :**
```js
{ id, name, brand, osm, addr, city, cp, dept, deptCode, region, lat, lon,
  fuels: { Gazole: { p: 1.789, t: 1764200000000 } }, rupt: null | { E85: jourDepuis1970 } }
```
Statistiques (moyenne, minimum, nombre par carburant, France / region / departement) calculees cote navigateur (`zoneStats()`), sur les prix visibles (filtre d'anciennete applique).

**Branche `history` (servie sous `build/history/`) :**
```
index.json                         manifeste : v, fuels, ttl_days, keepalive_days, first_day, last_day,
                                   zones_until, stations, records, annual{annee: last_modified…},
                                   regions{nom: slug}, depts{code: {nom, region}}
stations/<2 derniers chiffres>/<id>.json
    {"v":1,"id":…,"m":{"n","a","cp","c"},"f":{"Gazole":[j0,p0,dj1,dp1,…]}}
    j = jours depuis 1970-01-01, p = prix en millimes, deltas apres le premier couple ;
    resolution journaliere (prix de cloture), entree seulement si le prix change
    ou reconfirmation apres 30 j ; un releve vaut au plus 45 j
zones/fr.json | zones/region/<slug>.json | zones/dept/<code postal 2-3 chiffres>.json
    {"d0":jour,"len":n,"f":{"Gazole":{"a":[moyenne millimes, deltas],"n":[nb stations, deltas]}}}
README.md, .gitattributes          documentation du format (non publies sur le site)
```
Volume : ~225 Mo bruts pour 2007→2026 (~35 M releves, ~14 500 stations). CI : un commit par build qui change des donnees ; au-dela de `HISTORY_KEEP_COMMITS` (30) commits, les plus anciens sont fusionnes en un commit racine puis `push --force-with-lease`. Tout est reconstructible depuis les archives officielles.

---

## 5. Workflow de validation (obligatoire avant tout commit)

Executer dans l'ordre. Stopper et corriger si une etape echoue.

```bash
# Etape 1 — Syntaxe JS (OBLIGATOIRE)
for f in templates/js/*.js templates/app.js; do node -c "$f" && echo "OK: $f"; done

# Etape 2 — Tests pipeline + historique + export (OBLIGATOIRE)
python3 -m unittest tests.test_pipeline_freshness tests.test_history tests.test_export tests.test_roads -v

# Etape 3 — Tests front (OBLIGATOIRE ; decode aussi build/ s'il existe)
node --test tests/front.test.mjs

# Etape 4 — Coherence IDs HTML<->JS + absence de gestionnaires inline (OBLIGATOIRE)
python3 << 'EOF'
import re, glob
js = open('templates/app.js').read() + ''.join(open(f).read() for f in glob.glob('templates/js/*.js'))
html = open('templates/index.html').read()
js_ids = set(re.findall(r"\$\(['\"]([^'\"]+)['\"]\)", js)) | set(re.findall(r"getElementById\(['\"]([^'\"]+)['\"]\)", js))
html_ids = set(re.findall(r'id="([^"]+)"', html))
dynamic = {'footer-fuel-data-datetime', 'near-r', 'near-sort', 'near-results', 'near-best', 'near-map', 'zone-sort', 'zone-map', 'station-map', 'explore-map', 'exp-rank', 'hist-body', 'hist-chart', 'zone-chart', 'osm-slot', 'go-remember', 'tf-a', 'tf-b', 'tf-sugg', 'tf-recent', 'trip-live', 'trip-sum', 'trip-best', 'trip-list', 'trip-liters', 'trip-map', 'hw-status', 'hw-list', 'hw-q', 'trip-prog', 'trip-alts', 'trip-tabs'}
missing = js_ids - html_ids - dynamic
inline = re.findall(r'\son[a-z]+="', html + js)
print(f'ERREUR IDs manquants: {missing}' if missing else 'IDs OK')
print(f'ERREUR gestionnaires inline: {len(inline)}' if inline else 'Pas de gestionnaire inline')
EOF

# Etape 5 — Build complet + syntaxe JS genere (OBLIGATOIRE)
python main.py && for f in build/js/*.js; do node -c "$f"; done && node -c build/app.*.js

# Etape 6 — Smoke test local (recommande pour changements UI : bureau ET mobile, clair ET sombre)
cd build && python -m http.server 8000
```

---

## 6. Pieges connus & anti-patterns

**JS — zones de vigilance :**

- **Delegation** : un bouton dans un lien, ou un lien dans un element `data-act`, declenche les deux. Garder les actions sur des `<button>` hors des `<a>` (ex. etoile Nominatim a cote du lien `.s-link`).
- **Routeur** : `render()` detruit toutes les cartes Leaflet puis redessine la vue. Pour une mise a jour partielle sans perdre le focus (curseur de rayon, tri, « Voir plus »), redessiner seulement la zone de resultats (`rerenderNearList()`), pas toute la vue. `rerender()` conserve le defilement.
- **Pile de navigation** : `history.state.d` = profondeur ; `back()` revient en arriere si l'appli a empile un ecran, sinon remplace par l'accueil (lien profond ouvert depuis l'exterieur). La position de defilement est stockee dans `history.state.y`.
- **Voisinage** (`prices.js`) : cache par station, invalide automatiquement quand `state.dataVersion` change. Rayon fixe `NEAR_KM` (6 km a vol d'oiseau ≈ 7,5 km de route), independant du rayon de recherche.
- **Index derives** (`data.js`) : recherche, codes postaux, zones et statistiques sont memoises et vides a chaque nouvelle donnee ; les statistiques dependent aussi de `prefs.maxAge` (cle de cache), `invalidateDerived('stats')` apres un changement d'anciennete.
- **`TouchDragReorder`** : s'attache au conteneur au rendu. Toujours `destroy()` l'instance precedente (`state.favDnD` / `state.vehicleDnD`) avant de redessiner.
- **Nominatim (geocodage)** : API externe limitee. Recherche debouncee (300 ms) et annulable (`AbortController`) ; garder le controle `ac.signal.aborted` avant d'ecrire dans `#osm-slot`.
- **Historique asynchrone** : `renderStationHistory` / `renderZoneHistory` chargent des fichiers statiques puis ecrivent dans le DOM. Garder les jetons `state.histReq` / `state.zoneReq` et le controle `#hist-body[data-sid]` / route courante : l'utilisateur peut avoir change d'ecran entre-temps. Reponses en cache (`state.histCache`), vide par `refreshData()`.
- **Chart.js et Leaflet charges a la demande** : toute fonction qui les utilise est asynchrone (`await loadChart()` / `loadLeaflet()`) et doit reverifier que la vue est toujours affichee apres l'attente.
- **Jours de l'historique** : numeros de jour UTC (`Date.UTC(...) / 86400000`), formates avec `timeZone: 'UTC'`. Le prix live prolonge la courbe jusqu'a aujourd'hui avec la meme convention que le pipeline (date UTC de l'horodatage).
- **Moyennes de zone** : jours trop peu couverts (< 25 % du nombre median de stations) masques (`zoneDaily`). Fichiers de departement indexes par prefixe de code postal (`histDeptCode`, Corse = `20`), alors que l'interface affiche 2A / 2B.
- **Cle des lieux favoris** : `favKey()` arrondit a 5 decimales, exactement comme `nearHash()`. Toute autre precision casse la reconnaissance d'un favori depuis son lien (doublons, rayon personnalise ignore).
- **Navigation vers l'ecran courant** : `go()` ne fait que remonter en haut de page (pas d'entree d'historique) ; les lieux GPS tardifs ne naviguent que si l'accueil est toujours affiche (`locateMe`).
- **Favoris stations absentes** : un favori station absent des donnees n'est PAS supprime (la station peut reapparaitre) — carte inerte avec une note.
- **Fonds de carte** : plan = `tile.openstreetmap.fr` ; satellite = orthophotos IGN (Geoplateforme `data.geopf.fr`, licence ouverte, sans cle, zoom ≤ 19). Le choix (`prefs.mapStyle`) vaut pour toutes les cartes.
- **« Y aller » omnicanal** : Waze, Google Maps et Apple Plans sont proposes sur tous les appareils (appli ou version web), Apple Plans en premier sur appareil Apple ; `geo:` seulement sur Android (`availableApps()`). Le lien `geo:` s'ouvre dans l'onglet courant (pas de `target`).
- **Pastilles de prix sur les cartes** : `markersFor()` (`lists.js`) donne le prix du carburant trie (ou du premier carburant choisi) ; `map.js` affiche une pastille pour les `PILL_MAX` (40) stations les moins cheres, des points pour les autres, les moins cheres au premier plan (`zIndexOffset`).
- **Historique multi-carburants** : la comparaison au departement (pointilles) est limitee a `CMP_MAX_FUELS` (2) carburants affiches, au-dela le graphique deviendrait illisible.
- **Economie de donnees** : cartes differees (`mapSlot()` affiche un bouton ; `showMapNow()` memorise le choix pour la vue courante), tuiles non « retina », pas de rafraichissement periodique. Activee par defaut si `navigator.connection.saveData`.
- **Fraicheur** : `isExpired()` = plus de `maxAge` jours revolus ; toujours passer par `visiblePrice()` pour afficher ou comparer un prix (filtre coherent partout, y compris les statistiques).

**Visite guidee — zones de vigilance :**

- **Chargement a la demande** : `app.js` ne connait le module qu'apres `withTour()` (`tour?.…` dans les actions). Ne pas l'importer statiquement (poids inutile pour un habitue).
- **Etapes superposees** : toutes dans la meme cellule de grille ; seule `.is-active` est dans le flux, les autres sont `position: absolute; inset: 0` (rognees a sa taille : pas de defilement dans le vide) et `inert` (ni focus ni lecteur d'ecran). La carte a une hauteur fixe sur grand ecran (« Suivant » ne bouge pas).
- **Illustrations** : repere 320 × 180 (`.ob-stage`, 16:9) ; les elements HTML poses sur le SVG utilisent les memes coordonnees en %. `.ob-wide` (plan, autoroute) etire le decor (`preserveAspectRatio="none"` + `vector-effect: non-scaling-stroke`). Position par `translate` / `left` / `top`, jamais par `transform` (reserve aux animations). Le test front exige que chaque classe `.ob-*` du HTML soit stylee et inversement.
- **Specificite** : `tour.css` precede `components.css` : surcharger `.btn` avec deux classes (`.btn.tour-next`), `.dialog-backdrop` avec `.tour-bg.dialog-backdrop`.
- **Fermeture = visite vue** : `closeTour()` (bouton, Echap, fond, changement d'ecran via `closeAllDialogs()`) appelle `setWelcomed()` et masque `#onboard`. Les puces de carburants de la derniere etape sont redessinees par `syncTour()` (appele par `onFiltersChange`), focus conserve.

**Trajets et autoroute — zones de vigilance :**

- **Cote de la chaussee** : on roule a droite ; une station est accessible si elle est a droite du trace IGN (`project().side === -1`). A moins de 20 m du trace (coordonnees imprecises), l'indice d'adresse (« Aire de X Est », hors « Sens A - B ») tranche (`sideHint`).
- **Sorties de la chaussee suivie** : le noeud OSM est a < 6 m du trace IGN ou a sa droite ; ceux de la chaussee d'en face sont a 12-15 m a gauche (mesure sur l'A7). Ne pas relacher `EXIT_ON_KM` (une sortie d'en face serait proposee).
- **Peage, attributs IGN** : la BD TOPO marque « A peage » des troncons de systeme ouvert sans barriere sur le trajet (A7 entre Condrieu et Vienne, apres Lancon). Un passage gratuit/payant sans gare connue ne coute rien si une gare connue suit ; sans aucune gare connue (Sanef…), le total est « inconnu », jamais faux. Apres paiement a une barriere de voie principale, nouveau ticket seulement si une gare tarifee suit (`priceEvents`).
- **Gares sur bretelle** : une gare proche du trace n'est pas forcement traversee (Condrieu, Auberives a 24-40 m). Seules les barrieres de voie principale (flag 2, cabines sur `highway=motorway`) sont detectees par proximite ; les autres le sont aux passages gratuit/payant.
- **Moteurs IGN** : `bdtopo-pgr` (seul a donner numero, nature et acces payant) peut repondre « No path found » sur un point mal accroche ; `ign.route()` essaie alors `bdtopo-osrm` puis `bdtopo-valhalla` (autoroutes reconnues par leur nom, peage non calcule). Limite ~1 requete/s : tout passe par la file `queued()`.
- **Vrai detour coherent** : un detour plus court que l'aller-retour a vol d'oiseau trahit une station accrochee a l'autoroute elle-meme → ignore (`applyReal`, `ok:false`), l'estimation reste affichee « (estime) ».
- **GPS** : certains navigateurs renvoient `speed = 0` au lieu de « inconnue » (le deplacement mesure l'emporte) ; `POSITION_UNAVAILABLE` peut survenir au demarrage ou dans un tunnel : `sampleMotion` continue jusqu'au delai, seul un refus (code 1) l'arrete.
- **Ecran quitte** : `leaveTrip()` (appele par `onScreenChange`) arrete le suivi GPS et invalide `state.tripReq` ; toute reponse asynchrone verifie son jeton avant d'ecrire dans le DOM.
- **Redessin** : changer de carburant / litres / reglages ne recalcule pas l'itineraire (`state.trip.key` = route) ; les vrais detours sont gardes par station et sortie (`t.vias`), les trajets directs de reference par bornes (`t.directs`) ; projections des stations mises en cache sur le trace (`route.projCache`). La carte n'est pas recreee pendant le balayage (`opts.key`), seuls les marqueurs changent ; l'etat des sections repliables survit (`state.tripOpen`).
- **Couloir sur tout le trajet** : aucune station du couloir n'est ecartee faute de sortie connue. « Type autoroutier » IGN ≠ autoroute : les voies express (N104, D301, N165… : numero non « A » et gratuites, `isMotorway()` faux) ont des acces directs, une station accolee a droite (< 150 m) est `route`. Une station « autoroute » de la source loin de toute chaussee d'autoroute est traitee comme ordinaire (la source en classe a tort). Chaque exclusion a une raison (`dropped` : `hors-horizon`, `trop-loin`, `autre-route`) verifiee par `tests/territory.mjs`.
- **Vrai detour = via − direct du meme moteur** : la duree lue dans le grand trajet n'est pas comparable a un petit trajet recalcule (ecarts de plus d'une minute) ; bornes arrondies a 500 m pour partager le trajet direct entre stations voisines.
- **Balayage** (`realPlan`) : les 8 meilleures, puis dans l'ordre du trajet la meilleure de chaque sortie et de chaque tranche de 10 km ; nouveau plan toutes les 10 evaluations ; 150 au plus (30 en economie de donnees). Une station survolee (apres 350 ms : la carte cadre l'etape) ou choisie passe en priorite dans la file IGN ; la vue reste sur l'etape jusqu'au bouton « Tout le trajet » de la carte. Une etape choisie sortie de la partie affichee du classement reste visible en encart (`pinnedHtml`).
- **Leaflet et animations** : remplacer les marqueurs pendant un zoom anime leve `_leaflet_pos` ; la mise a jour sur place attend `moveend` (`renderMap`), les recadrages sont proteges.
- **Delais IGN** : `TIMEOUT` (trajet 60 s — ~25 s pour 1 000 km avec pgr —, detour 12 s, WFS 10 s) ; une requete muette passe au moteur suivant, la file n'est jamais bloquee. Fichier autoroutes attendu 8 s au plus pour un trajet A → B (integre a son arrivee). Nominatim : 8 s, puis villes locales.

**Itineraires alternatifs — zones de vigilance :**

- **Pas d'« alternatives » a l'IGN** : elles viennent des contraintes (`GetCapabilities` : `waytype` autoroute/tunnel/pont pour tous les moteurs ; `nature`, `importance`, `cpx_classement_administratif`… pour `bdtopo-pgr` seulement). `waytype=autoroute` interdit = **sans peage** (0 km payant, l'A77 et l'A31 gratuites restent) ; « sans autoroute » = `nature=type_autoroutier` interdite. Valeurs numeriques en nombre (`importance` : `4`, pas `'4'` → « NOT a number »). `avoid` sur le classement administratif ne change rien (penalite trop faible), « le plus court » pur passe par de petites routes (11 h pour Paris → Lyon) : d'ou `importance >= 4` interdite.
- **Doublons** : un candidat est le meme itineraire s'il partage >= 80 % de son trace (`overlapShare`, tolerance 150 m) avec un itineraire retenu ; l'ecran l'ecrit (« Sans peage : identique a l'itineraire 1 »), jamais de carte en double. Itineraire bis : point de passage en plein champ = aller-retour en impasse → retire (`cutSpur`) jusqu'a 2 km, au-dela refuse.
- **File 'alt'** : un calcul `pgr` long (25 s pour 1 000 km) ne doit pas bloquer les vrais detours ; les departs restent espaces de `START_MS` toutes files confondues (IGN : 5 requetes/s par IP).
- **Etat par itineraire** : tout ce qui depend du trace vit dans `x` (`t.alts[i]` : route, vias, directs, failed, peage, `from`) ; cle d'une station choisie `"<i>~<id>|<sortie>"` (`stopKey`, `candByKey`). `analysis(x)` est memoisee : tout nouveau parametre d'analyse doit entrer dans sa cle, sinon l'ecran ne se met pas a jour.
- **Leaflet, carte neuve** : ajouter les traces directement a la carte (pas via un `layerGroup`) avant les autres couches vectorielles : sinon le moteur de rendu SVG est initialise apres le trace (« reading 'min' », trace absent).
- **Suivi en direct** : la progression est calculee sur chaque itineraire (debut commun) ; sur un autre itineraire propose pendant 2 positions, il devient l'itineraire affiche (toast).

**Python — zones de vigilance :**

- **Correlation flux↔quotidien** dans `stations.py` : utilise 2 niveaux de precision lat/lon (5 et 3 decimales). Ne jamais changer la cle de correlation sans adapter les deux niveaux.
- **`parse_price_cell()`** dans `helpers.py` : parseur canonique pour les prix quotidiens et le flux instantane. Ne pas reintroduire de `float(...)` direct sur une cellule Excel brute.
- **`purge_infinity()`** dans `helpers.py` : appeler avant toute serialisation JSON. Les prix non renseignes sont `float('inf')` en interne.
- **Validation prix** : 0.01–10.0 EUR/L (+ plages par carburant `FUEL_PRICE_RANGES`). Les stations hors plage sont ignorees silencieusement.
- **`price_entry_should_replace()`** dans `helpers.py` : comparateur unique de fraicheur. Une entree avec horodatage complet prime sur une date seule le meme jour ; a egalite stricte, le flux peut primer si `prefer_incoming_on_tie=True`.
- **Mapping OSM avec secours** : `resolve_osm_mapping()` (`download.py`) prend le mapping du jour s'il existe, sinon interroge Overpass, sinon retombe sur le mapping precedent le plus recent. Ne jamais copier le secours sous le nom du jour. `overpass.openstreetmap.fr` est exclu (403 depuis les runners GitHub).
- **Departements** : le code postal ne suffit pas (communes limitrophes, Corse 20xxx). `export.py` prend le nom de departement de la source et ne deduit du code postal que les « Inconnu ».
- **Horaires source** : presents dans la base complete (`parse_hours`) mais volontairement non exportes vers le navigateur (trop souvent absents ou « Ferme » par defaut).
- **DST** : les comparaisons de timestamps utilisent l'offset Europe/Paris.
- **Horodatages des exports XLSX decales** : data.economie.gouv.fr ajoute `+01:00`/`+02:00` a des heures deja locales. L'historique prend la **date UTC** de `maj_iso` (`snapshot_day`) pour retomber sur le jour des archives. Ne pas « corriger » vers la date locale.
- **Archives annuelles** : prix en euros (`"1.789"`) depuis ~2022, en millimes (`"1789"`) avant, et `maj` avec espace + microsecondes en 2007 — `parse_annual_price()` gere les deux. Fichier courant republie chaque nuit vers 23:40 UTC.
- **Memoire de l'historique** : series encodees en memoire (`HistoryStore`), decodees seulement pour les paires modifiees. ~1,2 Go pour 2007→2026 ; ne pas tout decoder en tuples (x7).
- **Phase historique non bloquante** : `run_history_phase()` attrape tout. Une erreur laisse la branche intacte et le site sort avec l'historique precedent.
- **Tests** : tout test qui appelle `pipeline.main.main()` doit patcher `run_history_phase` (sinon reseau + modification du depot `.history` local) ; `generate_site` lance la phase autoroutes (reseau si pas de copie : `CARBUWEB_ROADS=0` ou patch de `run_roads_phase`).
- **Sources de prix** : `download_price_sources()` tolere l'echec de l'une des deux (quotidien ou flux) ; `build_database` construit alors la base depuis la seule source presente. Telechargement via `<fichier>.part` puis `os.replace` (jamais de fichier partiel).
- **Overpass** : trois requetes (stations, sorties, cabines de peage), toutes via `overpass_query()` (rotation des miroirs, pauses croissantes) ; souvent 502/504 aux heures chargees.
- **Tarifs de peage** : OpenTollData est symetrique (A→B = B→A), stocke une fois (i < j). Une gare peut s'appeler « LE MANS NORD - LE MANS ZI NORD » dans la liste des gares et par l'une des parties dans les tarifs : alias normalises (`_gate_aliases`, `norm_name()` : accents, ST/SAINT, ponctuation), aussi pour les tarifs officiels APRR (data.gouv).

**CSS/Build — zones de vigilance :**

- **Ordre CSS fixe** : `variables.css` en premier, `utilities.css` en dernier.
- **Cache-bust** : `app.<ts>.js`, `styles.<ts>.css`, `icon.<ts>.svg` horodates ; les modules `build/js/*.js` gardent leur nom mais **tous les imports relatifs recoivent `?v=<ts>`** (`version_imports()` dans `generate.py`) : sans cela un module en cache survivrait a un deploiement (exports manquants → page blanche). Ne pas ecrire d'import relatif que la regex ne reconnaitrait pas (toujours `from './x.js'`).
- **Minification JS** : `generate.py` retire les commentaires `//` en debut de ligne et les lignes vides. Ne pas mettre de code fonctionnel apres `//` sur la meme ligne.
- **Assets statiques copies** : `sw.js` (auto-destruction d'un ancien service worker de cache), `CNAME`, `manifest.webmanifest`, `icon.svg`. Nouvel asset non-template → boucle `for extra in (...)` de `generate.py`.
- **`stations.<hash>.json`** : un seul publie (les anciens sont supprimes). Un client qui recevrait un `data.json` perime (cache CDN) pointant vers un fichier disparu recharge `data.json?t=…` (voir `loadData`).
- **`build/history/` hors miroir `pages`** : le step CI du miroir exclut `history/`. Il reste dans l'artefact GitHub Pages.
- **`color-mix(in oklab, ...)`** et `:has()` : navigateurs modernes uniquement (Safari 16.2+, Chrome 111+, Firefox 121+).

---

## 7. Reference rapide

**Commandes courantes :**
```bash
python main.py                       # Build complet (retelecharge quotidien + flux, reconstruit la base)
python -m pipeline                   # Equivalent
cd build && python -m http.server 8000  # Servir localement
rm datasets/prix-carburant-*.xlsx    # Forcer re-telechargement donnees
rm datasets/osm_mapping-*.json       # Forcer reconstruction mapping OSM local
CARBUWEB_HISTORY=0 python main.py    # Build sans la phase historique (rapide, hors ligne cote archives)
CARBUWEB_ROADS=0 python main.py      # Build sans les donnees autoroutes (ecrans trajet en mode degrade)
rm datasets/roads-*.json             # Forcer le re-telechargement des sorties / peages / autoroutes
python -c "from pipeline.generate import generate_site; generate_site()"   # Regenerer build/ sans retelecharger les prix
python -m pipeline.history           # Mettre a jour l'historique depuis la database du jour (+ archives a jour / manquantes)
python -m pipeline.history backfill 2007 2008 [--zip 2008=chemin.zip]   # Importer des annees precises
python -m pipeline.history rebuild-zones   # Recalculer toutes les moyennes de zone
node --test tests/front.test.mjs     # Tests unitaires du front
node tests/territory.mjs [filtre]    # Banc d'essai reseau : 23 trajets reels sur tout le territoire (couloir sans trou, aucune station perdue, peage coherent, vrais detours, itineraires alternatifs distincts ; ALTS=0 pour les sauter) ; apres un build
```

**Variables d'environnement historique :** `CARBUWEB_HISTORY_DIR` (depot, defaut `.history/`, checkout de la branche en CI), `CARBUWEB_HISTORY` (`0` desactive), `CARBUWEB_HISTORY_BACKFILL` (annees passees importees par build, defaut 30 = toutes), `CARBUWEB_HISTORY_BACKFILL_BUDGET` (secondes, defaut 900, 0 = sans limite).

**Sources de donnees :**
- Prix quotidiens : XLSX ~9 Mo, une ligne par station/carburant (avec doublons) — dernier prix seulement
- Archives annuelles : `donnees.roulez-eco.fr/opendata/annee/AAAA` depuis 2007, zip 10–35 Mo (XML ISO-8859-1), tous les changements de prix de l'annee ; annee en cours republiee chaque nuit
- Flux instantane : XLSX ~2.5 Mo, une ligne par station (toujours plus recent)
- OSM : Overpass API (3 instances en rotation), cache local journalier, repli sur le mapping precedent
- Geocodage : Nominatim (navigateur, a la demande ; secours : villes des stations) ; tuiles : `tile.openstreetmap.fr` (plan) et IGN Geoplateforme (satellite), a la demande
- Itineraires et vrais detours : IGN Geoplateforme `data.geopf.fr/navigation/itineraire` (navigateur, sans cle) ; chaussee sous la position : WFS BD TOPO `troncon_de_route` (navigateur)
- Sorties d'autoroute : Overpass `highway=motorway_junction` ; peages : OpenTollData (`github.com/louis2038/OpenTollData`, ODbL : attribution dans « A propos » et le detail du peage) + `data.gouv.fr` « Tarifs autoroutes APRR » (Licence Ouverte) ; terminus : WFS IGN `route_numerotee_ou_nommee` — tous au build, caches 7 jours

**Poids reseau (gzip) :** premiere visite ≈ 148 Ko (prix) + 358 Ko (stations) + ~75 Ko (HTML/CSS/JS) ; visite suivante sans nouveaux prix ≈ quelques requetes 304 ; nouveaux prix ≈ 148 Ko. Leaflet (~45 Ko) et Chart.js (~60 Ko) seulement si une carte / un graphique est affiche ; `js/tour.js` (~6 Ko) seulement au premier lancement ou a la relance de la visite (ses styles, ~5 Ko, sont dans la feuille commune) ; `roads.<hash>.json` (~250 Ko) seulement sur les ecrans trajet / autoroute ; un trajet ≈ 2 traces IGN (rapide puis detaille, 50-350 Ko chacun) + 2 a 4 traces d'itineraires alternatifs (50-350 Ko chacun ; en economie de donnees seulement sur demande) + ~5 Ko par vrai detour et par trajet direct de reference (150 au plus par itineraire affiche, partages entre les 3 en vue commune ; 30 en economie de donnees).

**Design system :**
- Accent : `#2563eb` (bleu) ; polices systeme (aucun telechargement)
- Itineraires 1 / 2 / 3 : `--alt-1` `#2563eb`, `--alt-2` `#7c3aed`, `--alt-3` `#0f766e` (`variables.css`, identiques en clair et sombre, texte blanc), memes valeurs que `ALT_COL` de `map.js`
- Decor des illustrations de la visite : `--ob-land`, `--ob-road`, `--ob-asphalt` (`variables.css`, clair + sombre) ; panneaux d'autoroute bleu fixe `#1f4fbf`
- Semantique : vert (bon prix / baisse), ambre (moyen / avertissement), rouge (cher / hausse / rupture)
- Theme : automatique (systeme), clair ou sombre force (Reglages)
- Mobile-first : barre du bas sur mobile, onglets en haut sur grand ecran ; listes + carte collante a droite au-dela de 1024 px

**Badges fraicheur :**
- < 7 jours : aucun badge
- 7–14 jours : badge ambre
- 15–29 jours : badge rouge
- 30+ jours : badge rouge "> 1 mois"

**Prix :**
- Unite : EUR/L, float arrondi 3 decimales (millimes dans les fichiers)
- Classement local (fiche, favoris) : par rapport aux stations a moins de `NEAR_KM` ; listes : par rapport au moins cher de la liste
- Cheap : ≤ min + 0.0005 EUR · Mid : ≤ min + 0.030 EUR · Dear : au-dela

**CI/CD :**
- Cron `*/5 * * * *` mais GitHub throttle fortement : ~1 run toutes les 5-9 h. Forcer : `gh workflow run "Build & Deploy"`
- Job `build` : telechargements + `main.py` + force push branche `pages` + `upload-pages-artifact`. Job `deploy` (separe, `needs: build`) : `deploy-pages` avec une seconde tentative apres 60 s — ne pas refusionner les deux jobs
- Cache GitHub Actions pour le mapping OSM (`osm-mapping-<date>`) et les donnees autoroutes (`roads-<date>`, fichiers `datasets/roads-*.json`)
- Concurrence : les runs precedents sont annules automatiquement (sans risque pour l'historique : le push est atomique et le run suivant reimporte les memes sources ; l'import retroactif est borne par son budget de temps)
- Historique : step « Recuperer la branche d'historique » (clone `--depth 35` dans `.history/`, ou `git init` au premier run) → `CARBUWEB_HISTORY_DIR=.history` pour le build → step « Publier l'historique » (commit, consolidation glissante, `push --force-with-lease`, `continue-on-error`)
