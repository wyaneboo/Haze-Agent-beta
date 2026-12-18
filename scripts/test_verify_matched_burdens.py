"""Explicit integration tests. Set MATCHED_BURDENS_DIR to use archived files offline."""

import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from urllib.request import urlopen
from zipfile import ZipFile


SCRIPT = Path(__file__).with_name("verify-matched-burdens.py")


class MatchedBurdens(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.files = {}
        directory = os.environ.get("MATCHED_BURDENS_DIR")
        for i in range(3, 7):
            name = f"lelj077784.ww{i}.xlsx"
            if directory:
                cls.files[name] = (Path(directory) / name).read_bytes()
            else:
                url = "https://pmc-oa-opendata.s3.amazonaws.com/PMC10686100.1/" + name
                with urlopen(url, timeout=30) as response:
                    cls.files[name] = response.read(80000)

    def run_report(self, files):
        with tempfile.TemporaryDirectory() as directory:
            for name, data in files.items():
                (Path(directory) / name).write_bytes(data)
            return subprocess.run(
                [sys.executable, str(SCRIPT), "--offline-dir", directory],
                capture_output=True,
                text=True,
                timeout=10,
            )

    def test_published_malaysia_values_exclude_ozone_and_preserve_subthreshold_result(self):
        result = self.run_report(self.files)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout, "Expected a JSON report")
        report = json.loads(result.stdout)
        self.assertEqual((report["country"], report["year"]), ("Malaysia", 2019))
        baseline = report["baseline"]
        self.assertEqual(baseline["value"], 20804.3)
        self.assertEqual(baseline["ci95"], [13830.4, 28699])
        self.assertTrue(baseline["source"]["url"].endswith("ww6.xlsx"))
        actual = report["comparisons"]
        self.assertEqual(len(actual), 3)
        expected = [
            (25, "noFFQ", 18734.8, [12289.8, 26231.8], 2069.5, 9.94746278),
            (50, "noFFH", 16592.9, [10660, 23639.3], 4211.4, 20.24293055),
            (100, "noFF", 12088, [7246.3, 18191.6], 8716.3, 41.89662714),
        ]
        for row, (share, code, value, ci, avoided, reduction) in zip(actual, expected):
            self.assertEqual(row["phaseoutExposureBenefitPercent"], share)
            self.assertEqual(row["residual"]["scenario"], code)
            self.assertEqual(row["residual"]["value"], value)
            self.assertEqual(row["residual"]["ci95"], ci)
            self.assertEqual(row["avoided"], avoided)
            self.assertAlmostEqual(row["reductionPercent"], reduction, places=7)

    def test_tamper_or_substitution_emits_no_partial_result(self):
        name = "lelj077784.ww3.xlsx"
        changed = bytearray(self.files[name])
        changed[-1] ^= 1
        for data in (changed, self.files["lelj077784.ww4.xlsx"]):
            with self.subTest(size=len(data)):
                result = self.run_report({**self.files, name: data})
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
                self.assertIn(name, result.stderr)
                self.assertIn("SHA-256", result.stderr)

    def test_missing_last_scenario_stays_offline_and_returns_no_partial_result(self):
        incomplete = self.files.copy()
        del incomplete["lelj077784.ww3.xlsx"]
        result = self.run_report(incomplete)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("lelj077784.ww3.xlsx", result.stderr)

    def test_rejects_wrong_labels_or_incoherent_burdens_even_after_repin(self):
        read_estimate = runpy.run_path(str(SCRIPT))["read_estimate"]
        source = self.files["lelj077784.ww3.xlsx"]
        for label, replacement in (
            (b"Malaysia", b"wrong"),
            (b"_noFF", b"_ref"),
            (b"NCD+LRI+LRI5-", b"CPO3"),
            (b"Sheet 1", b"Sheet 2"),
            (b"<v>12088</v>", b"<v>99999</v>"),
            (b"<v>12088</v>", b"<v>NaN</v>"),
        ):
            with self.subTest(replacement=replacement):
                modified = io.BytesIO()
                with ZipFile(io.BytesIO(source)) as original, ZipFile(modified, "w") as archive:
                    for name in original.namelist():
                        archive.writestr(name, original.read(name).replace(label, replacement))
                with self.assertRaises(ValueError):
                    read_estimate(modified.getvalue(), "noFF")


if __name__ == "__main__":
    unittest.main()
