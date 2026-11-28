"""Etat des sources de donnees recuperees au build (publie dans data.json, rubrique « Sources »).

Chaque phase qui telecharge quelque chose appelle ``record()`` : succes, repli sur une copie
precedente ou echec. Le site reste publiable tant qu'une source de prix repond ; les autres
sources sont facultatives et leur absence degrade seulement la fonctionnalite concernee.

Statuts :
    ok        donnees fraiches de ce build
    cache     copie recente reutilisee volontairement (source peu changeante, pas de requete)
    fallback  source injoignable : copie d'un build precedent utilisee
    error     source injoignable et aucune copie : fonctionnalite degradee
"""

from datetime import datetime
from zoneinfo import ZoneInfo

PARIS = ZoneInfo("Europe/Paris")

# id -> description fixe (nom affiche, URL publique, ce qui depend de la source).
CATALOG = {
    "prix-quotidien": ("Prix des carburants (export quotidien)", "https://data.economie.gouv.fr/explore/dataset/prix-carburants-quotidien/",
                       "Prix et stations (le flux instantané prend le relais s’il manque)"),
    "prix-flux": ("Prix des carburants (flux instantané)", "https://data.economie.gouv.fr/explore/dataset/prix-des-carburants-en-france-flux-instantane-v2/",
                  "Prix les plus récents (l’export quotidien prend le relais s’il manque)"),
    "osm-stations": ("Noms et positions des stations (OpenStreetMap)", "https://www.openstreetmap.org/",
                     "Enseignes et positions précises des stations"),
    "osm-sorties": ("Sorties d’autoroute (OpenStreetMap)", "https://wiki.openstreetmap.org/wiki/FR:Tag:highway%3Dmotorway_junction",
                    "Sorties proposées pour faire le plein hors autoroute"),
    "peages": ("Tarifs des péages (OpenTollData, ODbL)", "https://github.com/louis2038/OpenTollData",
               "Coût du péage d’un trajet et surcoût d’une sortie (ASF, APRR, AREA, Cofiroute)"),
    "peages-aprr": ("Tarifs officiels APRR / AREA (data.gouv.fr)", "https://www.data.gouv.fr/datasets/tarifs-autoroutes-aprr",
                    "Tarifs officiels prioritaires sur le réseau APRR / AREA"),
    "osm-peages": ("Position des barrières de péage (OpenStreetMap)", "https://www.openstreetmap.org/",
                   "Distinction péage sur l’autoroute / sur la bretelle"),
    "autoroutes": ("Tracé des autoroutes (IGN BD TOPO)", "https://geoservices.ign.fr/bdtopo",
                   "Liste des autoroutes et de leurs terminus (mode autoroute manuel)"),
    "historique": ("Historique des prix (archives officielles depuis 2007)", "https://donnees.roulez-eco.fr/opendata/annee",
                   "Courbes d’évolution des prix (stations, régions, départements)"),
}

_state = {}


def reset():
    _state.clear()


def record(sid, status, detail="", data_date=None):
    """Enregistre l'etat d'une source pour ce build (la derniere ecriture l'emporte)."""
    _state[sid] = {
        "status": status,
        "detail": str(detail)[:200],
        "date": data_date or datetime.now(PARIS).isoformat(timespec="minutes"),
    }


def export():
    """Liste publiee dans data.json : [{id, name, url, use, mode, status, detail, date}]."""
    out = []
    for sid, (name, url, use) in CATALOG.items():
        st = _state.get(sid)
        if st is None:
            continue
        out.append({"id": sid, "name": name, "url": url, "use": use, "mode": "build", **st})
    return out


def update_data_json(build_dir):
    """Reecrit l'etat des sources dans build/data.json (phases executees apres sa generation)."""
    import json
    import os

    path = os.path.join(build_dir, "data.json")
    if not _state:
        return
    try:
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        doc["sources"] = export()
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, path)
    except (OSError, ValueError):
        pass
