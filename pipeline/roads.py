"""Donnees autoroutes servies au navigateur : sorties, gares et tarifs de peage, autoroutes.

Trois parties independantes, chacune facultative (une source en panne degrade seulement la
fonctionnalite qui en depend, jamais le build) :

- ``junctions`` : sorties d'autoroute (OpenStreetMap, ``highway=motorway_junction``) ;
- ``tolls``     : gares de peage + tarifs gare a gare (OpenTollData, ODbL ; tarifs officiels
                  APRR / AREA de data.gouv.fr prioritaires) + position des cabines (voie
                  principale ou bretelle, OpenStreetMap) ;
- ``highways``  : autoroutes et leurs terminus (IGN BD TOPO, WFS public).

Chaque partie est mise en cache dans ``datasets/roads-<partie>-<date>.json`` : une copie de
moins de ROADS_MAX_AGE_DAYS jours est reutilisee sans requete ; au-dela, la source est
interrogee et, si elle ne repond pas, la derniere copie sert de secours.

Format publie (``build/roads.<hash>.json``, decode par ``templates/js/roads.js``) :

    {"v":1, "built":iso,
     "j":[[lat, lon, "numero", "nom", "commune proche"], ...],    # sorties (commune : station la
                                                                     #   plus proche, si pas de nom)
     "g":[[nom, libelle, lat, lon, flags, societe, c1, c2, c5], ...] # gares ; flags : 1 = ouverte
                                                                     #   (forfait c1/c2/c5 en centimes),
                                                                     #   2 = sur la voie principale,
                                                                     #   4 = position cabine inconnue
     "c":[[i, j, c1, c2, c5], ...],                                  # systeme ferme, i < j, centimes
     "h":[[ref, lat1, lon1, ville1, lat2, lon2, ville2, km], ...],   # autoroutes (terminus)
     "tolls":{"year":..., "official":nb de tarifs officiels}}
"""

import csv
import hashlib
import io
import json
import logging
import math
import os
import re
import unicodedata
from collections import Counter
from datetime import date, datetime
from zoneinfo import ZoneInfo

from . import sources
from .config import (
    APRR_DATASET_API,
    DATASETS_DIR,
    HIGHWAY_FOREIGN_MANAGERS,
    HIGHWAY_MIN_KM,
    IGN_WFS_URL,
    METRO_BBOX,
    OPENTOLLDATA_BASE,
    ROADS_FILE_PREFIX,
    ROADS_FORMAT_VERSION,
    ROADS_MAX_AGE_DAYS,
    TODAY,
)

log = logging.getLogger("carbuweb")

ROAD_PARTS = ("junctions", "tolls", "highways")
# Version du contenu de chaque partie : une copie en cache d'une version anterieure est re-telechargee
# (sinon une correction du filtrage attendrait l'expiration du cache, 7 jours).
PART_VERSION = {"junctions": 2, "tolls": 2, "highways": 1}
PARIS = ZoneInfo("Europe/Paris")
F_OPEN, F_MAIN, F_UNKNOWN = 1, 2, 4

# ---------------------------------------------------------------------------
# Outils
# ---------------------------------------------------------------------------


def hav_km(lat1, lon1, lat2, lon2):
    k = math.pi / 180
    a = math.sin((lat2 - lat1) * k / 2) ** 2 + math.cos(lat1 * k) * math.cos(lat2 * k) * math.sin((lon2 - lon1) * k / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(a))


def in_metro(lat, lon):
    a, b, c, d = METRO_BBOX
    return a <= lat <= c and b <= lon <= d


def norm_name(s):
    """Nom de gare comparable entre sources : majuscules sans accents ni ponctuation."""
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().upper()
    s = re.sub(r"\bSAINTE?\b", lambda m: "STE" if m.group(0) == "SAINTE" else "ST", s)
    return re.sub(r"[^A-Z0-9]+", " ", s).strip()


def parse_euros(raw):
    """« 2,3 » / « 2.30 » -> 230 centimes ; vide ou invalide -> None."""
    s = str(raw or "").strip().replace(",", ".")
    if not s:
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return round(v * 100) if 0 <= v < 500 else None


def _http(url, **kw):
    from .helpers import fetch

    return fetch(url, timeout=kw.pop("timeout", 120), retries=kw.pop("retries", 3), **kw)


def _part_path(part, day=None):
    # Date lue a l'appel (et non figee a l'import) : TODAY peut etre remplace (tests).
    return os.path.join(DATASETS_DIR, f"{ROADS_FILE_PREFIX}{part}-{day or TODAY}.json")


def _latest_copy(part):
    """(chemin, date) de la copie la plus recente (du jour ou precedente), sinon None."""
    from .cleanup import previous_dataset_files

    today = _part_path(part)
    if os.path.isfile(today):
        return today, TODAY
    prev = previous_dataset_files(f"{ROADS_FILE_PREFIX}{part}-")
    if not prev:
        return None
    m = re.search(r"(\d{4}-\d{2}-\d{2})\.json$", prev[0])
    return prev[0], (m.group(1) if m else "")


def _load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def resolve_part(part, sid, fetcher, max_age=ROADS_MAX_AGE_DAYS):
    """Donnees d'une partie : copie recente, sinon source, sinon copie de secours, sinon None."""
    copy = _latest_copy(part)
    age = None
    if copy:
        try:
            age = (date.fromisoformat(TODAY) - date.fromisoformat(copy[1])).days
        except ValueError:
            age = None
    version = PART_VERSION.get(part, 1)
    if copy and age is not None and age < max_age:
        try:
            data = _load(copy[0])
            if data.get("_v", 1) != version:
                raise ValueError(f"version {data.get('_v', 1)} perimee (attendue {version})")
            note = "Copie du jour" if age == 0 else f"Copie de moins de {max_age} jours réutilisée (données peu changeantes)"
            sources.record(sid, "ok" if age == 0 else "cache", note, copy[1])
            _replay_sub_sources(data, "cache" if age else None, copy[1])
            return data
        except (OSError, ValueError) as exc:
            log.warning("Autoroutes : copie %s illisible (%s), nouvelle requete.", copy[0], exc)
    try:
        data = fetcher()
        if not data or not any(v for k, v in data.items() if not k.startswith("_")):
            raise RuntimeError("réponse vide")
        data["_v"] = version
        tmp = _part_path(part) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, _part_path(part))
        sources.record(sid, "ok")
        return data
    except Exception as exc:  # noqa: BLE001
        if copy:
            try:
                data = _load(copy[0])
                log.warning("Autoroutes : %s injoignable (%s), repli sur %s.", sid, exc, os.path.basename(copy[0]))
                sources.record(sid, "fallback", f"Source injoignable ({exc}) : copie précédente utilisée", copy[1])
                _replay_sub_sources(data, "fallback", copy[1])
                return data
            except (OSError, ValueError):
                pass
        log.warning("Autoroutes : %s indisponible (%s) et aucune copie : fonctionnalite degradee.", sid, exc)
        sources.record(sid, "error", str(exc))
        return None


def _replay_sub_sources(data, status, day):
    """Sous-sources d'une partie en cache (peages) : reprendre leur etat d'origine."""
    for sid, st in ((data or {}).get("_sources") or {}).items():
        if status and st.get("status") in ("ok", "cache"):
            sources.record(sid, status, st.get("detail") or "", day)
        else:
            sources.record(sid, st.get("status", "error"), st.get("detail") or "", st.get("date") or day)


# ---------------------------------------------------------------------------
# Sorties (OpenStreetMap)
# ---------------------------------------------------------------------------

_NOT_EXIT = re.compile(r"\b(aire|échangeur|echangeur|bifurcation|diffuseur de service)\b", re.I)


def parse_junctions(elements):
    """Noeuds motorway_junction -> [[lat, lon, numero, nom]] (sorties reelles, metropole).

    Les sorties sans numero ni nom sont gardees (frequentes sur les voies express : N137, N165…),
    sauf acces a une aire et bifurcation vers une autre autoroute.
    """
    out = []
    seen = set()
    for el in elements:
        tags = el.get("tags") or {}
        lat, lon = el.get("lat"), el.get("lon")
        if lat is None or lon is None or not in_metro(lat, lon):
            continue
        ref = str(tags.get("ref") or "").strip()
        name = str(tags.get("name") or tags.get("exit_to") or tags.get("destination") or "").split(";")[0].strip()
        dref = str(tags.get("destination:ref") or "")
        if not ref:
            # Sans numero : acces a une aire ou bifurcation vers une autre autoroute -> ignore.
            if (name and _NOT_EXIT.search(name)) or re.match(r"^A ?\d", dref):
                continue
        key = (round(lat, 5), round(lon, 5))
        if key in seen:
            continue
        seen.add(key)
        out.append([round(lat, 6), round(lon, 6), ref[:12], name[:60]])
    return out


def fetch_junctions():
    from .download import overpass_query

    q = ('[out:json][timeout:240];area["ISO3166-1"="FR"][admin_level=2]->.fr;'
         'node["highway"="motorway_junction"](area.fr);out qt;')
    doc = overpass_query(q, "sorties d'autoroute", timeout=300)
    junctions = parse_junctions(doc.get("elements") or [])
    if len(junctions) < 1000:
        raise RuntimeError(f"seulement {len(junctions)} sorties")
    log.info("Autoroutes : %d sorties.", len(junctions))
    return {"junctions": junctions}


# ---------------------------------------------------------------------------
# Peages (OpenTollData + data.gouv.fr APRR + OpenStreetMap)
# ---------------------------------------------------------------------------


def parse_toll_csvs(info_text, close_text, open_text):
    """CSV OpenTollData -> (gates, pairs).

    gates : {nom: {label, lat, lon, open, op, booths:[ids], prices:[c1,c2,c5]|None}}
    pairs : {(nom_a, nom_b) trie: [c1, c2, c5]}
    """
    gates = {}
    for r in csv.DictReader(io.StringIO(info_text), delimiter=";"):
        name = (r.get("name") or "").strip()
        try:
            lat, lon = float(r.get("lat") or ""), float(r.get("lon") or "")
        except ValueError:
            continue
        if not name or not in_metro(lat, lon):
            continue
        try:
            booths = [int(x) for x in json.loads(r.get("booth_node_id") or "[]")]
        except (ValueError, TypeError):
            booths = []
        gates[name] = {
            "label": (r.get("osm_name") or "").strip() or name.title(),
            "lat": round(lat, 6), "lon": round(lon, 6),
            "open": (r.get("type") or "").strip() == "open",
            "op": (r.get("operator_osm") or "").strip()[:20],
            "booths": booths, "prices": None,
        }
    # Une gare peut etre nommee « LE MANS NORD - LE MANS ZI NORD » dans la liste des gares et par l'une
    # ou l'autre partie dans les tarifs : chaque partie (et le nom OSM) est un alias, compare normalise.
    alias = _gate_aliases(gates)
    resolve = lambda n: alias.get(norm_name(n))  # noqa: E731
    for r in csv.DictReader(io.StringIO(open_text), delimiter=";"):
        g = gates.get(resolve(r.get("name")) or "")
        prices = [parse_euros(r.get(f"price{c}")) for c in (1, 2, 5)]
        if g and prices[0] is not None:
            g["prices"] = prices
    pairs = {}
    for r in csv.DictReader(io.StringIO(close_text), delimiter=";"):
        a, b = resolve(r.get("name_from")), resolve(r.get("name_to"))
        if not a or not b or a == b:
            continue
        prices = [parse_euros(r.get(f"price{c}")) for c in (1, 2, 5)]
        if prices[0] is None:
            continue
        pairs[tuple(sorted((a, b)))] = prices
    return gates, pairs


def _gate_aliases(gates):
    """{nom normalise: nom de gare} : nom complet, chaque partie « A - B », nom OSM."""
    alias = {}
    for name, g in gates.items():
        for a in [name, *name.split(" - "), g.get("label") or ""]:
            k = norm_name(a)
            if k:
                alias.setdefault(k, name)
    for name in gates:   # le nom exact l'emporte toujours sur un alias
        alias[norm_name(name)] = name
    return alias


def apply_official_prices(gates, pairs, csv_text):
    """Tarifs officiels (data.gouv.fr, colonnes gare_entree/gare_sortie/tarif_classe_X) prioritaires."""
    by_norm = _gate_aliases(gates)
    n = 0
    for r in csv.DictReader(io.StringIO(csv_text)):
        a = by_norm.get(norm_name(r.get("gare_entree")))
        b = by_norm.get(norm_name(r.get("gare_sortie")))
        if not a or not b or a == b:
            continue
        prices = [parse_euros(r.get(f"tarif_classe_{c}")) for c in (1, 2, 5)]
        if prices[0] is None:
            continue
        key = tuple(sorted((a, b)))
        if pairs.get(key) != prices:
            pairs[key] = prices
        n += 1
    return n


def _latest_official_csvs():
    """[(titre, url)] des fichiers les plus recents APRR et AREA du jeu data.gouv.fr."""
    meta = _http(APRR_DATASET_API, timeout=60).json()
    best = {}
    for res in meta.get("resources") or []:
        m = re.match(r"^\s*(APRR|AREA)\b.*?(\d{4}-\d{2})", res.get("title") or "")
        if m and (res.get("format") or "").lower() == "csv":
            net, when = m.group(1), m.group(2)
            if net not in best or when > best[net][0]:
                best[net] = (when, res.get("title"), res.get("url"))
    return [(t, u) for _, t, u in best.values()]


def classify_booths(gates):
    """Cabines sur la voie principale (highway=motorway/trunk) ou sur une bretelle (OpenStreetMap)."""
    from .download import overpass_query

    ids = sorted({b for g in gates.values() for b in g["booths"]})
    if not ids:
        raise RuntimeError("aucune cabine référencée")
    doc = overpass_query(f'[out:json][timeout:180];node(id:{",".join(map(str, ids))})->.b;way(bn.b)[highway];out body qt;',
                         "position des cabines de peage", timeout=240)
    kinds = {}
    wanted = set(ids)
    for w in doc.get("elements") or []:
        hw = (w.get("tags") or {}).get("highway")
        for n in w.get("nodes") or []:
            if n in wanted:
                kinds.setdefault(n, set()).add(hw)
    for g in gates.values():
        k = set().union(*(kinds.get(b, set()) for b in g["booths"])) if g["booths"] else set()
        g["main"] = None if not k else bool(k & {"motorway", "trunk"})
    return sum(1 for g in gates.values() if g.get("main"))


def fetch_tolls():
    sub = {}

    def mark(sid, status, detail=""):
        sources.record(sid, status, detail)
        sub[sid] = {"status": status, "detail": str(detail)[:200], "date": datetime.now(PARIS).isoformat(timespec="minutes")}

    texts = [_http(OPENTOLLDATA_BASE + f, timeout=120).text for f in
             ("GLOBAL_toll_info.csv", "GLOBAL_data_price_close.csv", "GLOBAL_data_price_open.csv")]
    gates, pairs = parse_toll_csvs(*texts)
    if len(gates) < 100 or len(pairs) < 1000:
        raise RuntimeError(f"données incomplètes ({len(gates)} gares, {len(pairs)} tarifs)")
    mark("peages", "ok", f"{len(gates)} gares, {len(pairs)} tarifs")
    official = 0
    try:
        for title, url in _latest_official_csvs():
            official += apply_official_prices(gates, pairs, _http(url, timeout=120).text)
        mark("peages-aprr", "ok" if official else "error", f"{official} tarifs officiels appliqués" if official else "aucune gare reconnue")
    except Exception as exc:  # noqa: BLE001
        log.warning("Autoroutes : tarifs officiels APRR indisponibles (%s).", exc)
        mark("peages-aprr", "error", str(exc))
    try:
        n_main = classify_booths(gates)
        mark("osm-peages", "ok", f"{n_main} gares sur la voie principale")
    except Exception as exc:  # noqa: BLE001
        # Sans cette information, seules les entrees/sorties du systeme payant sont detectees.
        log.warning("Autoroutes : position des cabines indisponible (%s).", exc)
        mark("osm-peages", "error", str(exc))
        for g in gates.values():
            g["main"] = None
    log.info("Autoroutes : %d gares de peage, %d tarifs (%d officiels).", len(gates), len(pairs), official)
    return {
        "gates": {k: {kk: vv for kk, vv in v.items() if kk != "booths"} for k, v in gates.items()},
        "pairs": [[a, b, *p] for (a, b), p in sorted(pairs.items())],
        "official": official,
        "year": datetime.now(PARIS).year,
        "_sources": sub,
    }


# ---------------------------------------------------------------------------
# Autoroutes et terminus (IGN BD TOPO)
# ---------------------------------------------------------------------------


def summarize_highways(features):
    """Entites WFS route_numerotee_ou_nommee -> [{ref, a:[lat,lon], b:[lat,lon], km}]."""
    lines_by = {}
    for f in features:
        p = f.get("properties") or {}
        ref = str(p.get("numero") or "").strip().upper()
        if not re.fullmatch(r"A\d{1,3}", ref) or (p.get("gestionnaire") or "") in HIGHWAY_FOREIGN_MANAGERS:
            continue
        g = f.get("geometry") or {}
        lines = g.get("coordinates") or []
        if g.get("type") == "LineString":
            lines = [lines]
        for line in lines:
            pts = [(c[1], c[0]) for c in line if len(c) >= 2]
            if len(pts) >= 2 and all(in_metro(*pt) for pt in (pts[0], pts[-1])):
                lines_by.setdefault(ref, []).append(pts)
    out = []
    for ref, lines in lines_by.items():
        ends = [pt for line in lines for pt in (line[0], line[-1])]
        total = sum(hav_km(*a, *b) for line in lines for a, b in zip(line, line[1:]))
        best = (0, None, None)
        for i, a in enumerate(ends):
            for b in ends[i + 1:]:
                d = hav_km(*a, *b)
                if d > best[0]:
                    best = (d, a, b)
        if best[0] < HIGHWAY_MIN_KM:
            continue
        # Deux chaussees decrites separement : longueur ~ moitie du total, jamais moins que la corde.
        km = max(best[0], total / 2 if total > 1.6 * best[0] else total)
        a, b = sorted((best[1], best[2]), key=lambda pt: (-pt[0], pt[1]))   # terminus nord d'abord
        out.append({"ref": ref, "a": [round(a[0], 5), round(a[1], 5)], "b": [round(b[0], 5), round(b[1], 5)], "km": round(km)})
    out.sort(key=lambda h: (int(h["ref"][1:]), h["ref"]))
    return out


def fetch_highways():
    from .helpers import fetch

    params = ("?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&TYPENAMES=BDTOPO_V3:route_numerotee_ou_nommee"
              "&OUTPUTFORMAT=application/json&SRSNAME=EPSG:4326&PROPERTYNAME=numero,gestionnaire,geometrie"
              "&CQL_FILTER=type_de_route%3D%27Autoroute%27")
    doc = fetch(IGN_WFS_URL + params, timeout=180, retries=3).json()
    highways = summarize_highways(doc.get("features") or [])
    if len(highways) < 40:
        raise RuntimeError(f"seulement {len(highways)} autoroutes")
    log.info("Autoroutes : %d autoroutes (IGN).", len(highways))
    return {"highways": highways}


def terminus_label(lat, lon, stations, radius_km=14):
    """Ville la plus importante (nombre de stations) pres d'un terminus."""
    counts, nearest = Counter(), {}
    dlat = radius_km / 111
    for st in stations:
        if abs(st[0] - lat) > dlat or abs(st[1] - lon) > 2 * dlat:
            continue
        d = hav_km(lat, lon, st[0], st[1])
        if d <= radius_km and st[2]:
            counts[st[2]] += 1
            nearest[st[2]] = min(nearest.get(st[2], 99), d)
    if not counts:
        return ""
    return max(counts, key=lambda c: (counts[c] / (1 + nearest[c] / 6), -nearest[c]))


# ---------------------------------------------------------------------------
# Document publie
# ---------------------------------------------------------------------------


def _city(raw):
    s = str(raw or "").strip()
    s = re.sub(r"\s+(CEDEX\b|\d+(ER|EME|E)?\b).*$", "", s, flags=re.I)
    return s


def build_roads_doc(junctions, tolls, highways, stations):
    """Assemble le document compact. `stations` : [(lat, lon, ville)] pour nommer les terminus."""
    doc = {"v": ROADS_FORMAT_VERSION, "built": datetime.now(PARIS).isoformat(timespec="minutes"), "j": [], "g": [], "c": [], "h": []}
    if junctions:
        grid = {}
        for st in stations:
            grid.setdefault((int(st[0] // 0.05), int(st[1] // 0.05)), []).append(st)
        for lat, lon, ref, name in junctions.get("junctions") or []:
            near = ""
            if not name:
                best = 4.0
                a, b = int(lat // 0.05), int(lon // 0.05)
                for i in (a - 1, a, a + 1):
                    for j in (b - 1, b, b + 1):
                        for st in grid.get((i, j), ()):
                            d = hav_km(lat, lon, st[0], st[1])
                            if d < best and st[2]:
                                best, near = d, _city(st[2])
            doc["j"].append([lat, lon, ref, name, near])
    if tolls:
        names = sorted(tolls.get("gates") or {})
        idx = {n: i for i, n in enumerate(names)}
        for n in names:
            g = tolls["gates"][n]
            flags = (F_OPEN if g.get("open") else 0) | (F_MAIN if g.get("main") else 0) | (F_UNKNOWN if g.get("main") is None else 0)
            prices = g.get("prices") or [None, None, None]
            doc["g"].append([n, g.get("label") or n, g["lat"], g["lon"], flags, g.get("op") or "", *prices])
        for a, b, *p in tolls.get("pairs") or []:
            if a in idx and b in idx:
                i, j = sorted((idx[a], idx[b]))
                doc["c"].append([i, j, *p])
        doc["c"].sort()
        doc["tolls"] = {"year": tolls.get("year"), "official": tolls.get("official", 0)}
    if highways:
        cities = [(s[0], s[1], _city(s[2])) for s in stations]
        for h in highways.get("highways") or []:
            la = terminus_label(*h["a"], cities) or "Nord"
            lb = terminus_label(*h["b"], cities) or "Sud"
            doc["h"].append([h["ref"], *h["a"], la, *h["b"], lb, h["km"]])
    return doc


def write_roads(doc, build_dir):
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    # Nom adresse par contenu, horodatage exclu : meme nom tant que les donnees ne changent pas (cache HTTP).
    stable = json.dumps({k: v for k, v in doc.items() if k != "built"}, ensure_ascii=False, separators=(",", ":"))
    name = f"roads.{hashlib.sha1(stable.encode('utf-8')).hexdigest()[:12]}.json"
    with open(os.path.join(build_dir, name), "w", encoding="utf-8") as f:
        f.write(text)
    for old in os.listdir(build_dir):
        if old.startswith("roads.") and old.endswith(".json") and old != name:
            os.remove(os.path.join(build_dir, old))
    log.info("Autoroutes : %s (%d Ko) — %d sorties, %d gares, %d tarifs, %d autoroutes.",
             name, len(text.encode()) // 1024, len(doc["j"]), len(doc["g"]), len(doc["c"]), len(doc["h"]))
    return name


def run_roads_phase(stations_rows, build_dir):
    """Phase autoroutes : ne fait jamais echouer le build. Retourne le nom du fichier publie ou None.

    `stations_rows` : [(lat, lon, ville)] des stations publiees (libelles des terminus).
    """
    if os.environ.get("CARBUWEB_ROADS", "1").strip().lower() in ("0", "off", "false", "no"):
        log.info("Autoroutes desactivees (CARBUWEB_ROADS=0).")
        return None
    try:
        junctions = resolve_part("junctions", "osm-sorties", fetch_junctions)
        tolls = resolve_part("tolls", "peages", fetch_tolls)
        highways = resolve_part("highways", "autoroutes", fetch_highways)
        if not (junctions or tolls or highways):
            return None
        return write_roads(build_roads_doc(junctions, tolls, highways, stations_rows), build_dir)
    except Exception:  # noqa: BLE001
        log.exception("Autoroutes : phase abandonnee, le site est publie sans ces donnees.")
        return None
