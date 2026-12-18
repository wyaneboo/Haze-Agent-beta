"""Small synthetic ZIPs only. Run python -B scripts/test_extract_finnpeat_2015.py."""

from contextlib import redirect_stdout
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile


SCRIPT = Path(__file__).with_name("extract-finnpeat-2015.py")
BASE = "data/finnpeatsm_seas_2015_moz4.txt"
AFTER = "data/finnpeatsm_seas_after_restoration_2015_moz4.txt"
spec = importlib.util.spec_from_file_location("extract", SCRIPT)
extract = importlib.util.module_from_spec(spec)
spec.loader.exec_module(extract)
BEFORE_DATA = b"before" * 100000
AFTER_DATA = b"after restoration"


class StreamingBuffer(io.BytesIO):
    def seek(self, *args):
        raise io.UnsupportedOperation("stream")


def prefix(*members):
    stream = StreamingBuffer()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in members:
            archive.writestr(name, data)
        return stream.getvalue()  # No central directory or end-of-archive record.


class ExtractTest(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.archive = Path(sandbox.name) / "prefix.zip"
        self.directory = Path(sandbox.name) / "out"
        self.args = [str(self.archive), "--output-dir", str(self.directory)]
        self.addCleanup(setattr, extract, "TARGETS", extract.TARGETS)
        extract.TARGETS = {
            name: (len(data), hashlib.sha256(data).hexdigest())
            for name, data in [(BASE, BEFORE_DATA), (AFTER, AFTER_DATA)]
        }

    def check(self, contents, code, verified):
        self.archive.write_bytes(contents)
        output = io.StringIO()
        with redirect_stdout(output):
            result = extract.main(self.args)
        report = json.loads(output.getvalue())
        self.assertEqual(result, code, report)
        self.assertEqual(report["verified"], verified)
        self.assertEqual(report["missing"], [n for n in (BASE, AFTER) if n not in verified])
        self.assertFalse(report["archive_verified"])

    def test_streams_exact_targets_in_either_order_without_central_directory(self):
        contents = prefix(
            ("../escape", b"ignored"),
            ("other/" + BASE, b"wrong path"),
            (AFTER, AFTER_DATA),
            ("data/other", b"unrelated"),
            (BASE, BEFORE_DATA),
        )
        self.check(contents, 0, [AFTER, BASE])
        self.assertEqual((self.directory / BASE).read_bytes(), BEFORE_DATA)
        self.assertEqual((self.directory / AFTER).read_bytes(), AFTER_DATA)
        self.assertFalse((self.directory.parent / "escape").exists())
        self.assertCountEqual(
            list((self.directory / "data").iterdir()),
            [self.directory / BASE, self.directory / AFTER],
        )

    def test_prefix_retains_first_file_and_can_be_rechecked_on_growth(self):
        contents = prefix((BASE, BEFORE_DATA), (AFTER, AFTER_DATA))
        for removed in (18, 1):  # truncated DEFLATE data and truncated descriptor
            self.check(contents[:-removed], 2, [BASE])
            self.assertEqual(list((self.directory / "data").iterdir()), [self.directory / BASE])
        self.check(contents, 0, [BASE, AFTER])

    def test_bad_hash_or_false_descriptor_does_not_publish(self):
        original = prefix((AFTER, AFTER_DATA))
        for damaged in [
            prefix((AFTER, AFTER_DATA.upper())),
            original[:-8] + b"\0" * 8,
            original[:-12] + b"\0" * 4 + original[-8:],
        ]:
            self.check(damaged, 1, [])
            self.assertEqual(list((self.directory / "data").iterdir()), [])

    def test_supports_known_sizes_and_optional_descriptor_signature(self):
        start = io.BytesIO()
        with zipfile.ZipFile(start, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("ignored", b"test")
            archive.writestr(BASE, BEFORE_DATA)
            head = start.getvalue()
        tail = prefix((AFTER, AFTER_DATA))
        self.check(head + tail[:-16] + tail[-12:], 0, [BASE, AFTER])

    def test_truncated_deflate_end_even_after_all_expected_bytes(self):
        # Raw, non-final DEFLATE block containing the complete plaintext.
        header = prefix((AFTER, AFTER_DATA))[:30 + len(AFTER)]
        length = len(AFTER_DATA)
        block = b"\0" + length.to_bytes(2, "little") + (65535 - length).to_bytes(2, "little")
        self.check(header + block + AFTER_DATA, 2, [])
        self.assertEqual(list((self.directory / "data").iterdir()), [])

    def test_preexisting_unrelated_file_is_never_overwritten(self):
        target = self.directory / BASE
        target.parent.mkdir(parents=True)
        for prior in (b"prior", BEFORE_DATA.upper()):
            target.write_bytes(prior)
            self.check(prefix((BASE, BEFORE_DATA)), 1, [])
            self.assertEqual(target.read_bytes(), prior)

    def test_cli_rejects_complete_member_with_wrong_official_size(self):
        self.archive.write_bytes(prefix((BASE, b"too small")))
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPT), *self.args],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(json.loads(result.stdout)["verified"], [])
        self.assertFalse((self.directory / BASE).exists())


if __name__ == "__main__":
    unittest.main()
