"""Offline checks. Set HAZE_MY_2015_DIRECTORY and HAZE_KIELY_2020_PDF for the originals."""

import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("verify-regional-mortality.py")
CASE = os.environ.get("HAZE_MY_2015_DIRECTORY")
EARLIER = os.environ.get("HAZE_KIELY_2020_PDF")


def run_check(folder, earlier=None):
    args = [sys.executable, str(SCRIPT), str(folder)]
    if earlier:
        args.extend(["--earlier-paper", str(earlier)])
    return subprocess.run(args, capture_output=True, text=True, timeout=30)


class RegionalMortality(unittest.TestCase):
    @unittest.skipUnless(CASE and EARLIER, "Provide the case and the independent 2020 paper")
    def test_originals_distinguish_weather_change_from_two_restoration_estimates(self):
        result = run_check(CASE, EARLIER)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual((report["year"], report["scope"]), (2015, "regional"))
        self.assertFalse(report["malaysia_input_revision_verified"])
        self.assertFalse(report["eligible_for_ranking"])
        self.assertFalse(report["approved"])
        self.assertEqual(report["weather_sensitivity"]["monthly"],
                         {"with_fires": 369294, "without_fires": 325253, "fire_attributable": 44041})
        self.assertEqual(report["weather_sensitivity"]["every_15_16_days"],
                         {"with_fires": 329178, "without_fires": 273359, "fire_attributable": 55819})
        self.assertEqual(report["weather_sensitivity"]["change_in_fire_attributable"], 11778)
        main = report["restoration"]["simulation"]
        approx = report["restoration"]["emissions_approximation"]
        self.assertEqual((main["baseline"], main["after"], main["avoided"]), (55819, 43905, 11914))
        self.assertEqual((approx["baseline"], approx["after"], approx["avoided"]), (55819, 43530, 12289))
        self.assertEqual((approx["deaths_per_tg"], approx["reduction_tg"]), (4110, 2.99))
        self.assertEqual(report["earlier_paper"]["fire_attributable"], 44041)
        self.assertEqual(report["earlier_paper"]["population_doi"], "10.7927/H4JW8BX5")
        self.assertEqual(report["study_population_doi"], "10.7927/H4NP22DQ")
        self.assertEqual(report["earlier_paper"]["source"]["pages"], [8, 12])
        self.assertEqual({k: v["pages"] for k, v in report["sources"].items()},
                         {"thesis": [202, 203, 204], "study": [5, 7, 10], "supplement": [4, 5]})

    @unittest.skipUnless(CASE, "Provide the original case folder")
    def test_default_run_makes_no_claim_of_comparing_a_separate_paper(self):
        result = run_check(CASE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(json.loads(result.stdout)["earlier_paper"])

    @unittest.skipUnless(CASE and EARLIER, "Provide the case and the independent 2020 paper")
    def test_tampered_inputs_fail_without_partial_json_even_for_optional_paper(self):
        with tempfile.TemporaryDirectory() as folder:
            sources = Path(folder) / "sources"
            sources.mkdir()
            originals = [Path(CASE) / "sources" / f"{key}.pdf" for key in ("study", "thesis", "supplement")]
            earlier = Path(folder) / "Kiely2020.pdf"
            copies = {sources / src.name: src.read_bytes() for src in originals}
            copies[earlier] = Path(EARLIER).read_bytes()
            for path, original in copies.items():
                path.write_bytes(original)
            for path, original in copies.items():
                with self.subTest(file=path.name):
                    path.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
                    result = run_check(folder, earlier)
                    path.write_bytes(original)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(path.name, result.stderr)
                    self.assertIn("SHA-256", result.stderr)

    def test_rejects_swapped_weather_columns_or_inconsistent_totals(self):
        read_weather = runpy.run_path(str(SCRIPT))["read_weather"]
        table = ("Table A.2: Air quality Simulation 1 Simulation 2 "
                 "Mortality (deaths) 369,294 329,178 Mortality no fires (deaths) 325,253 273,359 "
                 "Mortality from fires (deaths) 44,041 55,819")
        self.assertEqual(read_weather(table)["monthly"]["fire_attributable"], 44041)
        for old, new in (("Simulation 1 Simulation 2", "Simulation 2 Simulation 1"),
                         ("325,253", "325,252"), ("55,819", "55,818")):
            with self.subTest(wrong=new), self.assertRaises(ValueError):
                read_weather(table.replace(old, new))

    def test_restoration_requires_the_matched_baseline_scenario_and_table_rate(self):
        restoration = runpy.run_path(str(SCRIPT))["restoration"]
        study = ("The National Parks restoration scenario results in smaller reductions, and we use "
                 "this scenario in our estimates of the benefits of peatland restoration. "
                 "We modeled regional air quality in 2015. The excess deaths in the region due to "
                 "PM2.5 from fires is reduced by 11,914 (21%), from 55,819 to 43,905 with peatland restoration.")
        supplement = {
            4: "For 2015 the reduction in PM2.5 emissions and SOA after 2.49Mha restoration is 2.99 Tg.",
            5: ("Supplementary Tables 5: restoring 2.49 Mha to the level of National Parks. "
                "The reduction in mortality is based on 4110 deaths per Tg. Mortality without restoration "
                "Mortality after restoration 2014 0.41 541,086 475,166 13,705 12,019 "
                "2015 2.99 2,187,614 1,709,374 55,819 43,530"),
        }
        self.assertEqual(restoration(study, supplement, 55819)["simulation"]["avoided"], 11914)
        with self.assertRaises(ValueError):
            restoration(study, supplement, 44041)
        with self.assertRaises(ValueError):
            restoration(study.replace("National Parks", "No peat fire"), supplement, 55819)
        for old, new in (("4110", "4200"), ("55,819", "44,041"), ("43,530", "43,905")):
            with self.subTest(wrong=new), self.assertRaises(ValueError):
                restoration(study, {**supplement, 5: supplement[5].replace(old, new)}, 55819)


if __name__ == "__main__":
    unittest.main()
