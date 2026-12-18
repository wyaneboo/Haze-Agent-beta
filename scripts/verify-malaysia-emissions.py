"""Compare the reported regional emissions values in the two supplied PDFs.

Read-only. Requires the same PyMuPDF installation as the source package's
verify.py --check-pdfs. No regional estimate enters the Malaysia health model.
"""

import argparse
import hashlib
import json
import re
from decimal import Decimal
from pathlib import Path

try:
    import pymupdf as pdf
except ImportError:
    import fitz as pdf


SOURCES = {
    "study": (4, "7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86"),
    "thesis": (148, "0b4d45780fab4f9f566c9228e8164e9bef2361ee7771f5d34fc4266fa1286b2f"),
}


def source_text(path, digest, pages):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Unrecognised original {path.name}. Recheck its scope and version.")
    with pdf.open(stream=data, filetype="pdf") as document:
        return [" ".join(document[page - 1].get_text().split()) for page in pages]


def extract(text):
    pairs = re.findall(
        r"PM2\.5 emissions by (\d+)% from (\d+\.\d{2})(?: Tg)? to (\d+\.\d{2}) Tg",
        text,
    )
    if len(pairs) != 1:
        raise ValueError("Expected one PM2.5 emissions comparison per cited page.")
    return pairs[0]


def reduction(baseline, residual):
    return 100 * (baseline - residual) / baseline


def check(directory):
    records = {}
    for label, (page, digest) in SOURCES.items():
        pages = [page, 5] if label == "study" else [page]
        texts = source_text(directory / "sources" / f"{label}.pdf", digest, pages)
        reported, before, after = extract(texts[0])
        records[label] = {
            "page": page, "sha256": digest, "reported_percent": int(reported),
            "baseline_Tg": before, "restoration_Tg": after,
        }
        if label == "study":
            other = re.findall(r"(\d+)% reduction under the National Parks scenario", texts[1])
            if len(other) != 1:
                raise ValueError("Recheck the National Parks comparison on study page 5.")
            records[label]["national_parks_percent_page_5"] = int(other[0])

    study = records["study"]
    base = Decimal(study["baseline_Tg"])
    residual = Decimal(study["restoration_Tg"])
    # Test the most favourable possible rounding of the two printed masses.
    half = Decimal("0.005")
    low = reduction(base - half, residual + half)
    high = reduction(base + half, residual - half)
    target = Decimal(study["reported_percent"])
    compatible = low < target + Decimal("0.5") and high >= target - Decimal("0.5")
    return {
        "scope": "Regional fire PM2.5 emissions during August to October 2015",
        "scenario": "Prior peatland restoration under the National Parks assumptions",
        "sources": records,
        "calculated_percent": format(reduction(base, residual), ".4f"),
        "rounding_bounds_percent": [format(x, ".4f") for x in (low, high)],
        "reported_whole_percent_compatible_with_nearest_rounding": compatible,
        "status": "review_required" if not compatible else "arithmetic_consistent",
        "limit": "Published arithmetic only. No raw inventory reconstruction, exposure estimate or Malaysian health effect follows from this comparison.",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Path to Malaysia_Haze_2015")
    print(json.dumps(check(parser.parse_args().directory), indent=2))
