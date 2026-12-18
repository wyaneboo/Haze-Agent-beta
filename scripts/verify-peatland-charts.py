"""Read the original PDF figures and print a reproducible Malaysia chart check.

Requires Python 3.9+ and PyMuPDF. From the case folder, run
    python verify-peatland-charts.py .
or pass the case folder by path or HAZE_MY_2015_DIRECTORY.
The program reads local files only and writes one JSON document to stdout.
"""

import argparse
import hashlib
import json
import os
from fractions import Fraction
from pathlib import Path

import pymupdf


MANIFEST_SHA256 = "6a63dbedca35057c1920335f56c4e9a7ffdb100213544dd0f2ba9415c292dde8"
AXIS_MILLIONS = 4000
BASELINE_MILLIONS = 1300
HALF_ROUNDING_UNIT = 50
# Coordinates refer to the native images, with no page rendering or scaling.
# The legend patch labelled Health (DALYS) Malaysia supplies the colour.
FIGURES = {
    "study": {
        "page": 6,
        "figure": "Fig. 5",
        "baseline_page": 2,
        "size": (1000, 554),
        "legend": (130, 107),
        "columns": (889, 911, 935),
        "tick_x": 84,
        "tick_count": 9,
    },
    "thesis": {
        "page": 151,
        "figure": "Figure 4.5",
        "baseline_page": 144,
        "size": (565, 275),
        "legend": (77, 71),
        "columns": (495, 510, 525),
        "tick_x": 47,
        "tick_count": 5,
    },
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def checked_bytes(path, digest, size):
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    require(len(data) == size, f"Size mismatch in {path.name}")
    require(hashlib.sha256(data).hexdigest() == digest, f"SHA-256 mismatch in {path.name}")
    return data


def runs(image, x, predicate):
    """Contiguous inclusive row ranges with a matching colour at column x."""
    ranges = []
    for y in range(image.height):
        if predicate(image.pixel(x, y)):
            if ranges and ranges[-1][1] == y - 1:
                ranges[-1][1] = y
            else:
                ranges.append([y, y])
    return ranges


def display(value):
    return float(round(value, 6))


def bounds(low, high):
    return {"low": display(low), "high": display(high)}


def measure(raw, spec):
    with pymupdf.open(stream=raw, filetype="pdf") as pdf:
        page = pdf[spec["page"] - 1]
        require(spec["figure"] in page.get_text(), "Missing figure caption")
        baseline = " ".join(pdf[spec["baseline_page"] - 1].get_text().split())
        require("US$1.3 billion for Malaysia" in baseline, "Missing Malaysian baseline")
        images = page.get_images()
        require(len(images) == 1, "Ambiguous figure image")
        image = pymupdf.Pixmap(pdf, images[0][0])
    require((image.width, image.height) == spec["size"], "Unexpected image size")
    require(image.n == 3 and not image.alpha, "Expected RGB image")
    purple = image.pixel(*spec["legend"])
    require(purple == (128, 0, 128), "Malaysia legend colour changed")

    def is_malaysia(rgb):
        return max(abs(a - b) for a, b in zip(rgb, purple)) <= 55

    segments = []
    for x in spec["columns"]:
        matches = runs(image, x, is_malaysia)
        require(len(matches) == 1, f"Ambiguous Malaysia segment at x={x}")
        segments.append({"x": x, "y_inclusive": matches[0]})
    top, bottom = segments[0]["y_inclusive"]
    require(all(s["y_inclusive"] == [top, bottom] for s in segments),
            "The three samples disagree")
    height = bottom - top + 1
    ticks = runs(image, spec["tick_x"], lambda rgb: max(rgb) < 135)
    require(len(ticks) == spec["tick_count"], "Unexpected number of axis ticks")
    centres = [Fraction(first + last, 2) for first, last in ticks]
    span = centres[-1] - centres[0]
    step = span / (len(centres) - 1)
    require(all(abs(y - (centres[0] + i * step)) <= 1 for i, y in enumerate(centres)),
            "Axis ticks are inconsistent with the linear scale")
    require(centres[0] < top < bottom < centres[-1], "Segment outside the axis")
    per_pixel = AXIS_MILLIONS / span
    # Each endpoint can shift by half a pixel. Minimise the ratio using the
    # shortest segment and longest axis, and reverse both for the upper bound.
    require(span > 1 and height > 1, "Insufficient chart resolution")
    low = AXIS_MILLIONS * (height - 1) / (span + 1)
    high = AXIS_MILLIONS * (height + 1) / (span - 1)
    result = {
        "figure": spec["figure"],
        "pdf_page": spec["page"],
        "baseline_pdf_page": spec["baseline_page"],
        "image_size_px": spec["size"],
        "legend_xy": spec["legend"],
        "legend_rgb": purple,
        "samples": segments,
        "tick_x": spec["tick_x"],
        "tick_centres_y": [float(y) for y in centres],
        "axis_span_px": float(span),
        "segment_px": height,
        "avoided_usd_million": display(height * per_pixel),
        "one_pixel_usd_million": bounds(low, high),
    }
    return result, (low, high)


def verify(folder):
    manifest = json.loads(checked_bytes(folder / "case.json", MANIFEST_SHA256, 8384))
    sources, measurements, ranges = {}, {}, {}
    for key, spec in FIGURES.items():
        name = f"sources/{key}.pdf"
        source, = [record for record in manifest["sources"] if record["file"] == name]
        raw = checked_bytes(folder / name, source["sha256"], source["size_bytes"])
        sources[key] = source
        measurements[key], ranges[key] = measure(raw, spec)
    overlap_low = max(low for low, _ in ranges.values())
    overlap_high = min(high for _, high in ranges.values())
    baseline_low = BASELINE_MILLIONS - HALF_ROUNDING_UNIT
    baseline_high = BASELINE_MILLIONS + HALF_ROUNDING_UNIT
    low, high = ranges["study"]
    return {
        "case": manifest["case_id"],
        "manifest_sha256": MANIFEST_SHA256,
        "status": "review_required",
        "outcome": "Malaysia, modeled health losses avoided in 2015 under prior peatland restoration",
        "unit": "million 2015 USD",
        "sources": sources,
        "method": {
            "coordinates": "Native image pixels, zero-based from top left. PDF pages count from 1.",
            "colour": "Within 55 per RGB channel of the Malaysia legend. Tick channels below 135.",
            "axis_usd_million": [0, AXIS_MILLIONS],
            "axis": "Bottom to top tick centres, verified against the intermediate linear ticks.",
            "avoided": "Inclusive segment height multiplied by 4000 and divided by the tick span.",
            "sensitivity": "Allow half a pixel per endpoint of both lengths. Vary segment height and tick span independently by one pixel in opposite directions.",
            "low": "4000 times (segment height - 1) divided by (tick span + 1).",
            "high": "4000 times (segment height + 1) divided by (tick span - 1).",
            "baseline": "Assume the published USD 1.3 billion was rounded to the nearest USD 0.1 billion.",
            "percent": "100 times journal low divided by baseline high, through journal high divided by baseline low.",
            "rounding": "Exact fractions until display, then six decimal places for reproducibility.",
        },
        "measurements": measurements,
        "overlap_usd_million": bounds(overlap_low, overlap_high) if overlap_low <= overlap_high else None,
        "study_baseline_usd_million": {"low": baseline_low, "high": baseline_high},
        "study_reduction_percent": bounds(100 * low / baseline_high, 100 * high / baseline_low),
        "confirmed_revision": False,
        "paired_uncertainty": False,
        "limitations": [
            "The thesis and the journal article describe related work. They are not independent replications.",
            "The charts cannot establish an upstream revision to the Malaysian estimate.",
            "Pixel and rounding sensitivity do not measure model error, sampling uncertainty or paired uncertainty.",
            "The chart does not measure deaths avoided, feasible delivery or realized savings.",
            "The Indonesia-derived valuation and the chart extraction still require independent assessment.",
        ],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", nargs="?", type=Path, default=os.getenv("HAZE_MY_2015_DIRECTORY", "."))
    print(json.dumps(verify(parser.parse_args().folder), indent=2, allow_nan=False))
