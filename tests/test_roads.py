"""Donnees autoroutes (pipeline/roads.py) et resilience des sources : sans reseau."""

import json
import os
import unittest
from tempfile import TemporaryDirectory
from unittest import mock

from pipeline import roads, sources
from pipeline.export import build_payloads, station_position

INFO = """name;osm_name;operator_ref;lat;lon;nbs_booth;booth_node_id;booth_way_id;type;operator_osm
PEAGE DE VIENNE;Péage de Vienne;;45.4761;4.8330;2;[1,2];;close;ASF
CHANAS;Chanas;12;45.3211;4.8098;2;[3];;close;ASF
PEAGE DE LANCON;Péage de Lançon;;43.58;5.18;2;[4];;close;ASF
CONDRIEU;Condrieu;10;45.5055;4.8406;2;[5];;open;ASF
SAINT ARNOULT;Saint-Arnoult;;48.57;1.93;1;[6];;close;Cofiroute
LE MANS NORD - LE MANS ZI NORD;Le-Mans-ZI-Nord;;48.03;0.21;1;[7];;close;Cofiroute
MARTINIQUE;X;;14.6;-61.0;1;[];;close;X
"""
CLOSE = """name_from;name_to;distance;price1;price2;price3;price4;price5
PEAGE DE VIENNE;CHANAS;;4.2;7.3;10.7;12.0;2.6
CHANAS;PEAGE DE VIENNE;;4.2;7.3;10.7;12.0;2.6
PEAGE DE VIENNE;PEAGE DE LANCON;;28,0;45.7;60.3;81.7;17.0
CHANAS;PEAGE DE LANCON;;24.5;36.9;52.9;70.2;14.3
CHANAS;INCONNUE;;1.0;1;1;1;1
SAINT ARNOULT;LE MANS ZI NORD;;22.9;35;50;65;14
"""
OPEN = """name;distance;price1;price2;price3;price4;price5
CONDRIEU;;1,1;1.1;1.1;1.1;1.1
"""


class JunctionTests(unittest.TestCase):
    def test_parse_junctions_keeps_real_exits(self):
        els = [
            {"lat": 45.3, "lon": 4.8, "tags": {"ref": "12"}},
            {"lat": 45.3, "lon": 4.8, "tags": {"ref": "12"}},                              # doublon
            {"lat": 45.4, "lon": 4.8, "tags": {"name": "Aire de Saint-Rambert"}},         # aire
            {"lat": 45.5, "lon": 4.8, "tags": {"destination:ref": "A 47", "name": "Saint-Étienne"}},  # autoroute
            {"lat": 45.6, "lon": 4.8, "tags": {}},                                         # anonyme (voie express)
            {"lat": 45.7, "lon": 4.8, "tags": {"exit_to": "Vienne;Lyon"}},
            {"lat": 14.6, "lon": -61.0, "tags": {"ref": "3"}},                              # outre-mer
        ]
        self.assertEqual(roads.parse_junctions(els), [[45.3, 4.8, "12", ""], [45.6, 4.8, "", ""], [45.7, 4.8, "", "Vienne"]])


class TollTests(unittest.TestCase):
    def test_parse_and_official_override(self):
        gates, pairs = roads.parse_toll_csvs(INFO, CLOSE, OPEN)
        self.assertNotIn("MARTINIQUE", gates)
        self.assertEqual(gates["CONDRIEU"]["prices"], [110, 110, 110])
        self.assertTrue(gates["CONDRIEU"]["open"])
        self.assertEqual(pairs[("CHANAS", "PEAGE DE VIENNE")], [420, 730, 260])
        self.assertEqual(pairs[("PEAGE DE LANCON", "PEAGE DE VIENNE")], [2800, 4570, 1700], "virgule decimale")
        self.assertEqual(pairs[("LE MANS NORD - LE MANS ZI NORD", "SAINT ARNOULT")], [2290, 3500, 1400], "alias « A - B »")
        self.assertEqual(len(pairs), 4, "paires symetriques fusionnees, gare inconnue ignoree")
        official = "gare_entree,gare_sortie,distance_tarifaire_km,tarif_classe_1,tarif_classe_2,tarif_classe_3,tarif_classe_4,tarif_classe_5\n" \
                   "Péage de Vienne,Chanas,30,4.3,7.4,10.8,12.1,2.7\nST ARNOULT,CHANAS,500,50,60,70,80,30\nNULLE PART,CHANAS,1,1,1,1,1,1\n"
        self.assertEqual(roads.apply_official_prices(gates, pairs, official), 2)
        self.assertEqual(pairs[("CHANAS", "PEAGE DE VIENNE")], [430, 740, 270], "tarif officiel prioritaire")
        self.assertEqual(pairs[("CHANAS", "SAINT ARNOULT")], [5000, 6000, 3000], "ST = SAINT")

    def test_norm_and_euros(self):
        self.assertEqual(roads.norm_name("Péage de Saint-Arnoult"), roads.norm_name("PEAGE DE ST ARNOULT"))
        self.assertEqual(roads.parse_euros("2,3"), 230)
        self.assertIsNone(roads.parse_euros(""))
        self.assertIsNone(roads.parse_euros("abc"))


class HighwayTests(unittest.TestCase):
    def test_summarize_excludes_foreign_parts(self):
        line = lambda *pts: [[lon, lat] for lat, lon in pts]  # noqa: E731
        feats = [
            {"properties": {"numero": "A7", "gestionnaire": "ASF"}, "geometry": {"type": "MultiLineString", "coordinates": [line((45.70, 4.83), (44.5, 4.75), (43.30, 5.37))]}},
            {"properties": {"numero": "A7", "gestionnaire": "Espagne"}, "geometry": {"type": "LineString", "coordinates": line((42.46, 2.86), (41.5, 2.2))}},
            {"properties": {"numero": "A903520", "gestionnaire": "X"}, "geometry": {"type": "LineString", "coordinates": line((45.0, 4.0), (45.5, 4.0))}},
            {"properties": {"numero": "A1", "gestionnaire": "Sanef"}, "geometry": {"type": "LineString", "coordinates": line((14.6, -61.0), (14.7, -61.1))}},
        ]
        out = roads.summarize_highways(feats)
        self.assertEqual([h["ref"] for h in out], ["A7"])
        self.assertEqual(out[0]["a"], [45.7, 4.83], "terminus nord en premier")
        self.assertGreater(out[0]["km"], 270)

    def test_terminus_label_prefers_big_city(self):
        st = [(45.75, 4.85, "LYON")] * 30 + [(45.71, 4.83, "PIERRE-BENITE")] * 3
        self.assertEqual(roads.terminus_label(45.70, 4.83, st), "LYON")
        self.assertEqual(roads.terminus_label(40.0, 0.0, st), "")


class DocTests(unittest.TestCase):
    def test_build_doc_is_compact_and_labelled(self):
        gates, pairs = roads.parse_toll_csvs(INFO, CLOSE, OPEN)
        gates["PEAGE DE VIENNE"]["main"] = True
        for k in ("CHANAS", "PEAGE DE LANCON", "CONDRIEU"):
            gates[k]["main"] = False
        tolls = {"gates": gates, "pairs": [[a, b, *p] for (a, b), p in pairs.items()], "year": 2026, "official": 0}
        hw = {"highways": [{"ref": "A7", "a": [45.70, 4.83], "b": [43.30, 5.37], "km": 290}]}
        jn = {"junctions": [[45.32, 4.80, "12", ""], [45.0, 4.0, "1", "Nommée"]]}
        st = [(45.321, 4.808, "CHANAS"), (45.70, 4.83, "LYON"), (43.30, 5.37, "MARSEILLE")]
        doc = roads.build_roads_doc(jn, tolls, hw, st)
        self.assertEqual(doc["j"][0], [45.32, 4.80, "12", "", "CHANAS"], "sortie sans nom : commune proche")
        self.assertEqual(doc["j"][1][4], "")
        names = [g[0] for g in doc["g"]]
        vienne = doc["g"][names.index("PEAGE DE VIENNE")]
        self.assertEqual(vienne[4] & roads.F_MAIN, roads.F_MAIN)
        self.assertEqual(doc["g"][names.index("CONDRIEU")][4] & roads.F_OPEN, roads.F_OPEN)
        self.assertTrue(doc["g"][names.index("SAINT ARNOULT")][4] & roads.F_UNKNOWN)
        self.assertTrue(all(i < j for i, j, *_ in doc["c"]))
        self.assertEqual(doc["h"][0][:4], ["A7", 45.70, 4.83, "LYON"])
        with TemporaryDirectory() as d:
            name = roads.write_roads(doc, d)
            self.assertRegex(name, r"^roads\.[0-9a-f]{12}\.json$")
            self.assertEqual(os.listdir(d), [name])
            self.assertEqual(roads.write_roads({**doc, "built": "autre"}, d), name, "nom stable si seules les dates changent")


class ResilienceTests(unittest.TestCase):
    def setUp(self):
        sources.reset()
        self.tmp = TemporaryDirectory()
        self.patches = [mock.patch.object(roads, "DATASETS_DIR", self.tmp.name), mock.patch.object(roads, "TODAY", "2026-11-28"),
                        mock.patch("pipeline.cleanup.DATASETS_DIR", self.tmp.name), mock.patch("pipeline.cleanup.TODAY", "2026-11-28")]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in self.patches:
            p.stop()
        self.tmp.cleanup()

    def _write(self, day, data):
        with open(os.path.join(self.tmp.name, f"roads-junctions-{day}.json"), "w") as f:
            json.dump(data, f)

    def _status(self):
        return {s["id"]: s["status"] for s in sources.export()}

    def test_fresh_fetch_is_cached(self):
        data = roads.resolve_part("junctions", "osm-sorties", lambda: {"junctions": [[1, 2, "3", ""]]})
        self.assertEqual(data["junctions"][0][2], "3")
        self.assertTrue(os.path.exists(os.path.join(self.tmp.name, "roads-junctions-2026-11-28.json")))
        self.assertEqual(self._status()["osm-sorties"], "ok")

    def test_recent_copy_skips_request(self):
        self._write("2026-11-25", {"junctions": [[1, 2, "old", ""]], "_v": roads.PART_VERSION["junctions"]})
        fetcher = mock.Mock(side_effect=AssertionError("ne doit pas etre appele"))
        self.assertEqual(roads.resolve_part("junctions", "osm-sorties", fetcher)["junctions"][0][2], "old")
        self.assertEqual(self._status()["osm-sorties"], "cache")

    def test_outdated_version_is_refetched_but_kept_as_fallback(self):
        self._write("2026-11-27", {"junctions": [[1, 2, "v1", ""]]})   # sans _v : version 1
        data = roads.resolve_part("junctions", "osm-sorties", lambda: {"junctions": [[1, 2, "v2", ""]]})
        self.assertEqual((data["junctions"][0][2], data["_v"]), ("v2", roads.PART_VERSION["junctions"]))
        data = roads.resolve_part("junctions", "osm-sorties", mock.Mock(side_effect=AssertionError("cache du jour a jour")))
        self.assertEqual(data["junctions"][0][2], "v2")

    def test_old_copy_is_fallback_when_source_fails(self):
        self._write("2026-10-01", {"junctions": [[1, 2, "old", ""]]})
        data = roads.resolve_part("junctions", "osm-sorties", mock.Mock(side_effect=RuntimeError("504")))
        self.assertEqual(data["junctions"][0][2], "old")
        self.assertEqual(self._status()["osm-sorties"], "fallback")

    def test_no_copy_and_failure_degrades(self):
        self.assertIsNone(roads.resolve_part("junctions", "osm-sorties", mock.Mock(side_effect=RuntimeError("504"))))
        self.assertEqual(self._status()["osm-sorties"], "error")

    def test_empty_answer_is_a_failure(self):
        self._write("2026-10-01", {"junctions": [[1, 2, "old", ""]]})
        self.assertEqual(roads.resolve_part("junctions", "osm-sorties", lambda: {"junctions": []})["junctions"][0][2], "old")

    def test_phase_never_raises(self):
        with mock.patch.object(roads, "resolve_part", side_effect=RuntimeError("boom")):
            self.assertIsNone(roads.run_roads_phase([], self.tmp.name))
        with mock.patch.object(roads, "resolve_part", return_value=None):
            self.assertIsNone(roads.run_roads_phase([], self.tmp.name))

    def test_one_price_source_is_enough(self):
        from pipeline import download

        with TemporaryDirectory() as d, \
                mock.patch.object(download, "EXCEL_FILE", os.path.join(d, "q.xlsx")), \
                mock.patch.object(download, "EXCEL_RT_FILE", os.path.join(d, "f.xlsx")), \
                mock.patch.object(download, "download_daily_prices", side_effect=RuntimeError("HTTP 503")), \
                mock.patch.object(download, "download_flux_prices"):
            download.download_price_sources()
            self.assertEqual(self._status(), {"prix-quotidien": "error", "prix-flux": "ok"})
            with mock.patch.object(download, "download_flux_prices", side_effect=RuntimeError("HTTP 503")):
                with self.assertRaises(RuntimeError):
                    download.download_price_sources()


class ExportTests(unittest.TestCase):
    def test_osm_position_and_highway_index(self):
        base = {"adresse": "A7", "ville": "X", "code_postal": "26000", "region": "R", "departement": "D",
                "carburants_disponibles": {}, "carburants_en_rupture": {}}
        close = {**base, "lat": 45.0, "lon": 4.0, "osm_lat": 45.0012, "osm_lon": 4.0008, "autoroute": True}
        far = {**base, "lat": 45.0, "lon": 4.0, "osm_lat": 45.2, "osm_lon": 4.0}
        self.assertEqual(station_position(close), (45.0012, 4.0008), "OSM < 300 m : plus precise")
        self.assertEqual(station_position(far), (45.0, 4.0), "OSM trop loin : position officielle")
        self.assertEqual(station_position({**base, "lat": None, "lon": None, "osm_lat": 45.1, "osm_lon": 4.1}), (45.1, 4.1))
        st, _ = build_payloads({"stations": {"1000001": close, "1000002": far}, "meta": {}})
        self.assertEqual(st["a"], [0])
        self.assertEqual(st["s"][0][7:9], [45.0012, 4.0008])


if __name__ == "__main__":
    unittest.main()
