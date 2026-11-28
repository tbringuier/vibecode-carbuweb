import json
import logging
import os
import time

import requests

from .config import (
    EXCEL_FILE,
    EXCEL_RT_FILE,
    EXCEL_URL,
    EXCEL_RT_URL,
    OSM_FILE,
    OVERPASS_ENDPOINTS,
    OVERPASS_MAX_ATTEMPTS,
    HTTP_USER_AGENT,
    TODAY,
)
from . import sources
from .cleanup import previous_osm_mappings
from .helpers import build_download_url, fetch

log = logging.getLogger("carbuweb")


def _download_xlsx(url, path, label):
    """Telecharge un export XLSX vers `path` (fichier partiel supprime en cas d'echec)."""
    log.info("Téléchargement %s (%s) ...", label, TODAY)
    tmp = path + ".part"
    try:
        resp = fetch(build_download_url(url), stream=True, timeout=180, retries=10)
        with open(tmp, "wb") as f:
            for chunk in resp.iter_content(chunk_size=8192):
                f.write(chunk)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)
    log.info("%s OK → %s", label, path)


def download_daily_prices():
    """Télécharge l'export quotidien data.gouv (toujours, pour données à jour)."""
    _download_xlsx(EXCEL_URL, EXCEL_FILE, "prix quotidiens")


def download_flux_prices():
    """Toujours retélécharger le flux instantané (ne pas réutiliser un fichier figé)."""
    _download_xlsx(EXCEL_RT_URL, EXCEL_RT_FILE, "flux instantané")


def download_price_sources():
    """Les deux exports de prix, chacun facultatif : il suffit que l'un des deux reponde.

    Le flux instantane contient toutes les stations avec leurs prix les plus recents ;
    l'export quotidien complete les stations absentes du flux. Si les deux echouent,
    le build s'arrete et le site garde sa version precedente.
    """
    ok = 0
    for sid, fn, path in (("prix-quotidien", download_daily_prices, EXCEL_FILE), ("prix-flux", download_flux_prices, EXCEL_RT_FILE)):
        try:
            fn()
            sources.record(sid, "ok")
            ok += 1
        except Exception as exc:  # noqa: BLE001
            if os.path.exists(path):
                log.warning("%s : echec du telechargement (%s), fichier du jour deja present reutilise.", sid, exc)
                sources.record(sid, "fallback", f"Téléchargement en échec, copie du jour réutilisée : {exc}")
                ok += 1
            else:
                log.error("%s : source injoignable (%s).", sid, exc)
                sources.record(sid, "error", str(exc))
    if not ok:
        raise RuntimeError("Aucune source de prix disponible : build interrompu (le site garde sa version precedente).")


def overpass_query(query, label, timeout=300):
    """Requete Overpass avec rotation des miroirs et pauses croissantes. Leve la derniere erreur."""
    log.info("Overpass : %s (jusqu'a %d tentatives, %d miroirs) ...", label, OVERPASS_MAX_ATTEMPTS, len(OVERPASS_ENDPOINTS))
    headers = {"User-Agent": HTTP_USER_AGENT}
    last_exc = None
    for attempt in range(1, OVERPASS_MAX_ATTEMPTS + 1):
        url = OVERPASS_ENDPOINTS[(attempt - 1) % len(OVERPASS_ENDPOINTS)]
        try:
            r = requests.post(url, data={"data": query}, headers=headers, timeout=timeout)
            r.raise_for_status()
            doc = r.json()
            if doc.get("remark") and "error" in doc["remark"].lower():
                raise RuntimeError(doc["remark"][:200])
            log.info("Overpass OK on attempt %d/%d (%s)", attempt, OVERPASS_MAX_ATTEMPTS, url)
            return doc
        except Exception as exc:  # noqa: BLE001
            last_exc = exc
            log.warning("Attempt %d/%d failed (%s): %s", attempt, OVERPASS_MAX_ATTEMPTS, url, exc)
            if attempt < OVERPASS_MAX_ATTEMPTS:
                # Pause plus longue après plusieurs échecs d'affilée sur le même miroir
                cycle = (attempt - 1) // len(OVERPASS_ENDPOINTS) + 1
                time.sleep(min(5 * cycle, 120))
    raise last_exc


def download_osm():
    # `out tags center` : position OSM de la station (souvent plus precise que la source officielle).
    query = (
        '[out:json][timeout:300];'
        '(node["ref:FR:prix-carburants"];'
        'way["ref:FR:prix-carburants"];'
        'relation["ref:FR:prix-carburants"];);out tags center;'
    )
    doc = overpass_query(query, "noms et positions des stations")
    mapping = {}
    for el in doc.get("elements", []):
        tags = el.get("tags", {})
        sid = tags.get("ref:FR:prix-carburants")
        if sid:
            entry = {
                "nom": tags.get("name", tags.get("brand")) or None,
                "url": f"https://www.openstreetmap.org/{el['type']}/{el['id']}",
            }
            lat = el.get("lat", (el.get("center") or {}).get("lat"))
            lon = el.get("lon", (el.get("center") or {}).get("lon"))
            if lat is not None and lon is not None:
                entry["lat"], entry["lon"] = round(float(lat), 6), round(float(lon), 6)
            mapping[sid] = entry
    with open(OSM_FILE, "w", encoding="utf-8") as f:
        json.dump(mapping, f, ensure_ascii=False)
    log.info("OSM mapping built — %d stations.", len(mapping))


def resolve_osm_mapping():
    """Chemin du mapping OSM a utiliser pour ce build.

    Ordre : mapping du jour deja present (cache) → requete Overpass → dernier
    mapping d'un jour precedent. Le secours n'est pas copie sous le nom du jour,
    pour que le build suivant retente Overpass.
    """
    if os.path.exists(OSM_FILE):
        sources.record("osm-stations", "ok", "Copie du jour", TODAY)
        return OSM_FILE
    try:
        download_osm()
        sources.record("osm-stations", "ok")
        return OSM_FILE
    except Exception as exc:
        fallbacks = previous_osm_mappings()
        if not fallbacks:
            # Facultatif : sans mapping, les stations gardent leur nom generique et leur position source.
            sources.record("osm-stations", "error", str(exc))
            log.warning("Overpass indisponible (%s) et aucun mapping precedent : stations sans enseigne.", exc)
            return None
        sources.record("osm-stations", "fallback", f"Overpass injoignable : {exc}", os.path.basename(fallbacks[0])[12:22])
        log.warning(
            "Overpass indisponible (%s) — repli sur le mapping precedent %s",
            exc,
            os.path.basename(fallbacks[0]),
        )
        return fallbacks[0]
