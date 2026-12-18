"""Reproduce the 2019 Malaysia PM2.5 comparisons in Lelieveld et al. (BMJ, 2023)."""

import argparse
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from urllib.request import urlopen
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile


PMC = "https://pmc-oa-opendata.s3.amazonaws.com/PMC10686100.1/"
# Supplement number, byte count and SHA-256 for each country workbook.
RELEASES = {
    "ref": (6, 73405, "5bb3962e59767aece27fddec041e285a6fc3161dce46e6d8f0655327fcecef1f"),
    "noFFQ": (5, 73324, "5e2ada46e74c4b12be127e8c746a163f4a2014582a2d21f234f5a985af3a475f"),
    "noFFH": (4, 73094, "5b0f52a743485eb556158cbcbd1bdc20c7a379142298963c546d3d04f425c54b"),
    "noFF": (3, 70744, "db1c4eb15413ee6841ca6a5101e20c37a569af4c36f1acceffa0a569509e854f"),
}


def read_estimate(data, scenario):
    """Read only the fixed structure of these authenticated workbooks."""
    with ZipFile(BytesIO(data)) as archive:
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        sheets = workbook.findall(".//{*}sheet")
        if len(sheets) != 1 or sheets[0].get("name") != "Sheet 1":
            raise ValueError("Expected one worksheet named Sheet 1")
        strings = [
            element.findtext("{*}t", "").strip()
            for element in ET.fromstring(archive.read("xl/sharedStrings.xml"))
        ]
        sheet = ET.fromstring(archive.read("xl/worksheets/sheet1.xml"))
    cells = {cell.get("r"): cell for cell in sheet.iterfind(".//{*}c")}
    labels = {
        "A1": "country",
        "A177": "Malaysia",
        "AI1": f"NCD+LRI+LRI5-_{scenario}",
        "AJ1": "CI lower limit",
        "AK1": "CI upper limit",
    }
    for ref, expected in labels.items():
        cell = cells[ref]
        if cell.get("t") != "s" or strings[int(cell.findtext("{*}v"))] != expected:
            raise ValueError(f"Expected {expected} at {ref}")

    # AL:AN include ozone. AI:AK are the corresponding PM2.5 estimates only.
    values = []
    for ref in ("AI177", "AJ177", "AK177"):
        cell = cells[ref]
        if cell.get("t", "n") != "n" or cell.find("{*}f") is not None:
            raise ValueError(f"Expected a reported number at {ref}")
        # XLSX serializes binary64 values (e.g. 16592.900000000001 for 16592.9).
        # Convert the shortest round-trip numeral to decimal before subtracting.
        values.append(Decimal(str(float(cell.findtext("{*}v")))))
    estimate, low, high = values
    if not all(value.is_finite() for value in values) or not 0 <= low <= estimate <= high:
        raise ValueError(f"Invalid mortality estimate for {scenario}")
    return estimate, low, high


def load_record(scenario, directory):
    number, size, digest = RELEASES[scenario]
    name = f"lelj077784.ww{number}.xlsx"
    url = PMC + name
    if directory is None:
        with urlopen(url, timeout=30) as response:
            if response.status != 200 or response.url != url:
                raise ValueError(f"Unexpected response for {url}")
            data = response.read(size + 1)
    else:
        with (directory / name).open("rb") as release:
            data = release.read(size + 1)
    if len(data) != size or sha256(data).hexdigest() != digest:
        raise ValueError(f"{name} does not match the expected size and SHA-256")
    value, low, high = read_estimate(data, scenario)
    return {
        "scenario": scenario,
        "value": value,
        "ci95": [low, high],
        "source": {
            "url": url,
            "bytes": size,
            "sha256": digest,
            "sheet": "Sheet 1",
            "countryCell": "A177",
            "header": f"NCD+LRI+LRI5-_{scenario}",
            "cells": "AI177:AK177",
        },
    }


def report(directory):
    baseline = load_record("ref", directory)
    reference = baseline["value"]
    comparisons = []
    for share, scenario in ((25, "noFFQ"), (50, "noFFH"), (100, "noFF")):
        residual = load_record(scenario, directory)
        avoided = reference - residual["value"]
        comparisons.append(
            {
                "phaseoutExposureBenefitPercent": share,
                "residual": residual,
                "avoided": avoided,
                "reductionPercent": 100 * avoided / reference,
            }
        )
    return {
        "studyUrl": "https://www.bmj.com/content/383/bmj-2023-077784",
        "dataUrl": "https://doi.org/10.17617/3.T7XAXH",
        "country": "Malaysia",
        "year": 2019,
        "endpoint": "PM2.5-attributable deaths per year",
        "population": (
            "The study covers adults older than 25 and lower respiratory infections in children under five."
        ),
        "scope": "Malaysian mortality under a global fossil fuel phaseout using 2019 conditions.",
        "method": (
            "Compare the study's FUSION estimates of PM2.5 mortality with its reference, excluding ozone. "
            "Avoided deaths equal the reference minus the residual. Divide that difference by "
            "the reference and multiply by 100 for the percentage reduction."
        ),
        "caveats": [
            "Scenario percentages are shares of the exposure benefit of full phaseout. "
            "They do not specify emissions cuts or changes in total ambient PM2.5.",
            "These modeled scenarios do not establish the observed impact of a Malaysian policy.",
            "Each 95% interval applies to its own burden. The tables supply no paired interval for the difference.",
            "This calculation provides no independent expert decision or action approval.",
        ],
        "baseline": baseline,
        "comparisons": comparisons,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--offline-dir",
        type=Path,
        help="Read lelj077784.ww3.xlsx through ww6.xlsx here without network access.",
    )
    args = parser.parse_args()
    try:
        print(json.dumps(report(args.offline_dir), indent=2, default=float, allow_nan=False))
    except (OSError, ValueError, InvalidOperation, BadZipFile, ET.ParseError, KeyError) as error:
        parser.error(str(error))
