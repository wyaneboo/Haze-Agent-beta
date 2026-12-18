"""Stream tests for the standalone EIDC checker. No public data needed."""
import hashlib
import importlib.util
import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("finn_check", Path(__file__).with_name("verify-finnpeat.py"))
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


def rows(value):
    return (
        b"DAY,TIME,LATI,LONGI,PM25,\n"
        b"212,413,0,111,1000,\n"
        b"213,413,7.406,141.109,10,\n"
        b"304,413,-12.555,94.262,1,\n"
        b"304,413,17.33,104," + str(value).encode("ascii") + b",\n"
        b"305,413,0,111,2000,\n"
    )


class CheckInventory(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.root = Path(self.dir.name)
        (self.root / "data").mkdir()
        self.files = {check.baseline: rows(9), check.restoration: rows(4)}
        pins = {k: (len(v), hashlib.sha256(v).hexdigest()) for k, v in self.files.items()}
        pinned = patch.dict(check.expected, pins)
        pinned.start()
        self.addCleanup(pinned.stop)

    def test_single_file_is_not_a_comparison(self):
        (self.root / check.baseline).write_bytes(self.files[check.baseline])
        report = check.check_directory(self.root)
        self.assertNotIn("reduction_percent", report)
        self.assertNotIn("same_ordered_observations", report)
        self.assertNotIn(check.restoration, report)
        self.assertEqual(report[check.baseline]["kg"], "20")
        self.assertEqual(report[check.baseline]["included_records"], 3)
        self.assertEqual(report[check.baseline]["catalogue_box"]["kg"], "11")
        self.assertEqual(report[check.baseline]["catalogue_box"]["included_records"], 2)

    def test_hash_mismatch_fails_before_any_result(self):
        with self.assertRaises(ValueError):
            check.check_directory(self.root)
        (self.root / check.baseline).write_bytes(self.files[check.baseline].replace(b"104,9", b"104,8"))
        with self.assertRaisesRegex(ValueError, "digest"):
            check.check_directory(self.root)
        (self.root / check.baseline).write_bytes(self.files[check.baseline][:-1])
        with self.assertRaisesRegex(ValueError, "size"):
            check.check_directory(self.root)

    def test_members_and_complete_zip_agree_without_forcing_geographic_equivalence(self):
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
            for name, payload in self.files.items():
                (self.root / name).write_bytes(payload)
                archive.writestr(name, payload)
        with zipfile.ZipFile(data) as archive:
            result = check.check_data(archive)
        self.assertEqual(check.check_directory(self.root), result)
        self.assertEqual(result["reduction_percent"], "25")
        self.assertEqual(result["catalogue_box_reduction_percent"], "0")
        self.assertTrue(result["same_ordered_observations"])
        self.assertEqual(result["difference_kg"], "5")

    def test_same_sample_size_does_not_prove_matching_observation_times(self):
        self.files[check.restoration] = self.files[check.restoration].replace(b"304,413", b"304,415")
        for name, payload in self.files.items():
            (self.root / name).write_bytes(payload)
            check.expected[name] = (len(payload), hashlib.sha256(payload).hexdigest())
        report = check.check_directory(self.root)
        self.assertFalse(report["same_ordered_observations"])
        self.assertNotIn("paired_bound", report)

    def test_mask_bound_includes_every_decrease_and_excludes_increases(self):
        self.files[check.restoration] = rows(4).replace(b"141.109,10,", b"141.109,12,")
        for name, payload in self.files.items():
            (self.root / name).write_bytes(payload)
            check.expected[name] = (len(payload), hashlib.sha256(payload).hexdigest())
        report = check.check_directory(self.root)
        self.assertEqual(report["difference_kg"], "3")
        bound = report["paired_bound"]
        self.assertEqual(bound["lower_records"], 1)
        self.assertEqual(bound["higher_records"], 1)
        self.assertEqual(bound["unchanged_records"], 1)
        self.assertEqual(bound["maximum_decrease_kg"], "5")
        self.assertEqual(bound["increases_kg"], "2")
        self.assertTrue(bound["below_printed_minimum"])

    def test_printed_boundary_alone_never_establishes_equivalence(self):
        mass = check.Decimal
        exact = check.paired_bound([mass("2170000000")], [mass(0)])
        self.assertFalse(exact["below_printed_minimum"])
        self.assertEqual(mass(exact["printed_minimum_Tg"]), mass("2.170"))
        self.assertNotIn("equivalent", exact)

    def test_invalid_location_is_rejected(self):
        for location in [b"NaN", b"91.9"]:
            with self.assertRaisesRegex(ValueError, "coordinate"):
                check.records(io.BytesIO(rows(9).replace(b"17.33", location)), hashlib.sha256())


if __name__ == "__main__":
    unittest.main()
