"""Verify retained EIDC metadata or the complete ZIP for the 2015 emissions pair.

Run python scripts/verify-finnpeat.py to check retained metadata only.
Save the EIDC supporting documents ZIP as tmp/finnpeat-public-sd.zip
or use --metadata PATH. This script makes no network requests.
Pass --archive PATH to independently verify and aggregate a complete data ZIP.
Pass --directory PATH for individually retained originals in PATH/data.
One intact file supports only a subtotal, never a reduction.
The provider creates ZIPs dynamically. Match each original member hash.

Kiely, L., Spracklen, D.V. and Wiedinmyer, C. (2021), Fire emissions
data before and after peatland restoration, Indonesia, 2004-2015, NERC EDS
Environmental Information Data Centre, https://doi.org/10.5285/fdae44ed-8b22-4935-b889-b4b271138385
Open Government Licence (University of Leeds)
https://catalogue.ceh.ac.uk/documents/fdae44ed-8b22-4935-b889-b4b271138385

DAY is ordinal day. PM25 is kg per fire per day in the two 2015 archives.
All archived locations are included. No reader should infer a country mask,
mortality change or health valuation from a regional emissions calculation.
"""
import argparse
import hashlib
import json
import pathlib
import zipfile
from datetime import date
from decimal import Decimal, localcontext

uid = "fdae44ed-8b22-4935-b889-b4b271138385"
base = "https://data-package.ceh.ac.uk/"
baseline = "data/finnpeatsm_seas_2015_moz4.txt"
restoration = "data/finnpeatsm_seas_after_restoration_2015_moz4.txt"
doc = "supporting-documents/file_descriptions_for_finnpeatsm.docx"
expected = {
    baseline: (233515622, "e396fe4b1e947eafc1958a9f32d90f0256157bdee2506f4afb93badc310ff132"),
    restoration: (233599307, "7b32a751eb1fea0e196ee7fba2281f6951ea9e0e3ba8b43f04a37357072bfca2"),
    doc: (33585, "8f0dfcc60f22dfd554397a4949523a884850fd95e537552b84dbaa70f3929ab4"),
}
start = date(2015, 8, 1).timetuple().tm_yday
end = date(2015, 10, 31).timetuple().tm_yday
catalogue_box = "94.262 -12.555, 141.109 7.406"
west, south, east, north = map(Decimal, catalogue_box.replace(",", "").split())


def member(archive, name):
    if archive.namelist().count(name) != 1 or archive.getinfo(name).file_size != expected[name][0]:
        raise ValueError(f"Unexpected file or size for {name}")
    return archive.open(name)


def records(stream, digest, masses=None):
    # The archived data rows can have a trailing comma after their final column.
    header = stream.readline()
    digest.update(header)
    columns = [field.strip() for field in header.strip().rstrip(b",").split(b",")]
    if any(columns.count(col) != 1 for col in (b"DAY", b"TIME", b"PM25", b"LATI", b"LONGI")):
        raise ValueError("Missing or duplicated day, time, PM25 or coordinate column")
    day_index, pm_index = columns.index(b"DAY"), columns.index(b"PM25")
    lat_index, lon_index = columns.index(b"LATI"), columns.index(b"LONGI")
    observation = (day_index, columns.index(b"TIME"), lat_index, lon_index)
    ordered = hashlib.sha256()
    included, total = 0, Decimal(0)
    inside, subtotal = 0, Decimal(0)
    for raw in stream:
        digest.update(raw)
        row = raw.strip().rstrip(b",").split(b",")
        if len(row) != len(columns):
            raise ValueError("Inconsistent row length")
        day = int(row[day_index])
        if not 1 <= day <= 365:
            raise ValueError("Not a 2015 ordinal day")
        if start <= day <= end:
            mass = Decimal(row[pm_index].decode("ascii").strip())
            if not mass.is_finite() or mass < 0:
                raise ValueError("Invalid PM25 quantity")
            lat = Decimal(row[lat_index].decode("ascii").strip())
            lon = Decimal(row[lon_index].decode("ascii").strip())
            if not (lat.is_finite() and lon.is_finite() and -90 <= lat <= 90 and -180 <= lon <= 180):
                raise ValueError("Invalid geographic coordinate")
            ordered.update(b",".join(row[i].strip() for i in observation) + b"\n")
            if masses is not None:
                masses.append(mass)
            if west <= lon <= east and south <= lat <= north:
                inside += 1
                subtotal += mass
            total += mass
            included += 1
    if not included or total <= 0:
        raise ValueError("No positive fire-season emissions")
    return {
        "included_records": included, "kg": str(total), "Tg": str(total / 10**9),
        "ordered_observations_sha256": ordered.hexdigest(),
        "catalogue_box": {
            "included_records": inside, "kg": str(subtotal), "Tg": str(subtotal / 10**9),
            "outside_records": included - inside, "outside_kg": str(total - subtotal),
        },
    }


def paired_bound(before, after):
    """For a common subset, dropping increases can only raise the difference."""
    decreases = increases = Decimal(0)
    lower = higher = unchanged = 0
    for original, restored in zip(before, after, strict=True):
        if restored < original:
            decreases += original - restored
            lower += 1
        elif restored > original:
            increases += restored - original
            higher += 1
        else:
            unchanged += 1
    printed_before, printed_after = Decimal("9.45"), Decimal("7.27")
    half_step = Decimal("0.005")
    minimum = (printed_before - half_step) - (printed_after + half_step)
    return {
        "lower_records": lower,
        "higher_records": higher,
        "unchanged_records": unchanged,
        "increases_kg": str(increases),
        "maximum_decrease_kg": str(decreases),
        "maximum_decrease_Tg": str(decreases / 10**9),
        "article": "https://repository.library.noaa.gov/view/noaa/68743/noaa_68743_DS1.pdf#page=4",
        "printed_Tg": [str(printed_before), str(printed_after)],
        "assumption": "Both printed masses were rounded to the nearest 0.01 Tg.",
        "printed_minimum_Tg": str(minimum),
        "below_printed_minimum": decreases < minimum * 10**9,
        "scope": "Sum of all positive baseline minus restoration differences. No common subset "
                 "of the matched August-October records can exceed it. Different preprocessing, "
                 "periods, input versions or scenario-specific weights are outside this check.",
    }


def aggregate(names, open_input):
    totals = {}
    paired = {baseline: [], restoration: []} if len(names) == 2 else {}
    with localcontext() as context:
        context.prec = 45
        for name in names:
            digest = hashlib.sha256()
            with open_input(name) as stream:
                totals[name] = records(stream, digest, paired.get(name))
            if digest.hexdigest() != expected[name][1]:
                raise ValueError(f"Source digest mismatch for {name}")
        if baseline not in totals or restoration not in totals:
            return totals
        before = Decimal(totals[baseline]["kg"])
        after = Decimal(totals[restoration]["kg"])
        totals["same_ordered_observations"] = (
            totals[baseline]["ordered_observations_sha256"]
            == totals[restoration]["ordered_observations_sha256"]
        )
        totals["difference_kg"] = str(before - after)
        if totals["same_ordered_observations"]:
            bound = paired_bound(paired[baseline], paired[restoration])
            if Decimal(bound["maximum_decrease_kg"]) - Decimal(bound["increases_kg"]) != before - after:
                raise ValueError("Paired and aggregate mass differences disagree")
            totals["paired_bound"] = bound
        totals["reduction_percent"] = str((before - after) * 100 / before)
        before_box = Decimal(totals[baseline]["catalogue_box"]["kg"])
        after_box = Decimal(totals[restoration]["catalogue_box"]["kg"])
        if before_box > 0:
            totals["catalogue_box_reduction_percent"] = str((before_box - after_box) * 100 / before_box)
    return totals


def check_data(archive):
    return aggregate((baseline, restoration), lambda name: member(archive, name))


def check_directory(directory):
    names = [name for name in (baseline, restoration) if (directory / name).is_file()]
    if not names:
        raise ValueError("Neither 2015 file is present")
    for name in names:
        if (directory / name).stat().st_size != expected[name][0]:
            raise ValueError(f"Unexpected size for {name}")
    return aggregate(names, lambda name: (directory / name).open("rb"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--archive", type=pathlib.Path)
    source.add_argument("--directory", type=pathlib.Path)
    parser.add_argument(
        "--metadata",
        type=pathlib.Path,
        default=pathlib.Path(__file__).resolve().parents[1] / "tmp" / "finnpeat-public-sd.zip",
    )
    args = parser.parse_args()
    with zipfile.ZipFile(args.metadata) as metadata:
        if metadata.namelist().count("ro-crate-metadata.json") != 1:
            raise ValueError("Missing or duplicate manifest")
        raw = json.loads(metadata.read("ro-crate-metadata.json"))["@graph"]
        boxes = [v.get("box") for v in raw if v.get("@id") == "#geoshape0"]
        if boxes != [catalogue_box]:
            raise ValueError("Published dataset bounds changed")
        manifest = {v["@id"]: v for v in raw if v.get("@type") == "File"}
        if len(manifest) != sum(v.get("@type") == "File" for v in raw):
            raise ValueError("Duplicate source record in manifest")
        for name, (size, digest) in expected.items():
            if (manifest[name]["bytes"], manifest[name]["sha256"]) != (size, digest):
                raise ValueError(f"Source manifest changed for {name}")
        with member(metadata, doc) as info:
            if hashlib.sha256(info.read()).hexdigest() != expected[doc][1]:
                raise ValueError("Unexpected supporting file")
    summary = {
        "source_doi": "10.5285/" + uid,
        "metadata_url": base + "sd/" + uid + ".zip",
        "data_url": base + "data/" + uid + ".zip",
        "total_manifest_bytes": sum(row["bytes"] for row in manifest.values()),
        "relationship": "Baseline and restoration are scenarios in one release. Neither supersedes the other.",
        "metadata_verified": True,
        "data_verified": False,
        "sources": [manifest[name] for name in expected],
        "scope": "All archived locations, 2015 days 213-304 inclusive, PM25 kg/day, 1 Tg = 1e9 kg.",
        "limits": "Regional emissions only. The exact processing used for the published masses remains unverified. No Malaysian health effect follows.",
        "checked": "Supporting document and manifest only. No emissions totals calculated.",
    }
    if args.archive or args.directory:
        summary["observation_check"] = (
            "SHA-256 over DAY,TIME,LATI,LONGI in source order, trimmed fields joined by commas "
            "and LF after each in-season row. Matching times and places do not establish a health effect."
        )
        summary["catalogue_box"] = {
            "west_south_east_north": catalogue_box,
            "locator": "ro-crate-metadata.json #geoshape0",
            "meaning": "Diagnostic filter only. The catalogue rectangle is not an Indonesian land mask or the authors' exact simulation domain.",
        }
    if args.archive:
        with zipfile.ZipFile(args.archive) as archive:
            summary["totals"] = check_data(archive)
    elif args.directory:
        summary["totals"] = check_directory(args.directory)
    if "totals" in summary:
        summary["verified_2015_files"] = [
            name for name in (baseline, restoration) if name in summary["totals"]
        ]
        summary["checked"] = "One verified original. No intervention comparison is possible."
    if "totals" in summary and "reduction_percent" in summary["totals"]:
        summary["data_verified"] = True
        summary["checked"] = "Both 2015 file hashes verified. PM25 summed at all locations and separately in the catalogue rectangle."
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
