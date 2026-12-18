"""Read regional mortality estimates from the pinned PDFs and emit JSON offline.

Requires PyMuPDF. Give the original case folder as a positional argument.
Use --earlier-paper path/to/Kiely2020.pdf to check the separate 2020 publication.
Page numbers always refer to one-based PDF positions.
"""

import argparse
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re
from unicodedata import normalize

import pymupdf


SOURCES = {
    "thesis": {
        "file": "sources/thesis.pdf",
        "bytes": 5913900,
        "sha256": "0b4d45780fab4f9f566c9228e8164e9bef2361ee7771f5d34fc4266fa1286b2f",
        "url": "https://etheses.whiterose.ac.uk/id/eprint/28571/1/Kiely_L_SEE_PhD_2020.pdf",
        "pages": [202, 203, 204],
        "locator": "Kiely, Appendix A.7. Table A.2 on PDF p. 203 compares simulations 1 and 2.",
    },
    "study": {
        "file": "sources/study.pdf",
        "bytes": 1285040,
        "sha256": "7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86",
        "url": "https://link.springer.com/content/pdf/10.1038/s41467-021-27353-x.pdf",
        "pages": [5, 7, 10],
        "locator": "Kiely et al. (2021), regional excess deaths p. 5, methods p. 7, reference 97 p. 10.",
    },
    "supplement": {
        "file": "sources/supplement.pdf",
        "bytes": 411631,
        "sha256": "de149dc1293cace945bd02cc91caf76000e1539e705405f855a662a7c106f48e",
        "url": "https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-021-27353-x/"
               "MediaObjects/41467_2021_27353_MOESM1_ESM.pdf",
        "pages": [4, 5],
        "locator": "Kiely et al. (2021), section 5 p. 4, Table S5 caption and 2015 mortality columns p. 5.",
    },
}
EARLIER = {
    "bytes": 1572446,
    "sha256": "49b066e52056f2ab92c9849e03c875065b18685da017d821203b551279d01be3",
    "url": "https://eprints.whiterose.ac.uk/id/eprint/168411/1/Kiely_2020_Environ._Res._Lett._15_094054.pdf",
    "pages": [8, 12],
    "locator": "Kiely et al. (2020), Table 2, 2015 GEMM mortality p. 8, GPWv4 reference p. 12.",
}


def read_pages(path, source):
    with path.open("rb") as stream:
        data = stream.read(source["bytes"] + 1)
    if len(data) != source["bytes"] or sha256(data).hexdigest() != source["sha256"]:
        raise ValueError(f"{path.name} failed the size and SHA-256 check")
    with pymupdf.open(stream=data, filetype="pdf") as pdf:
        return {p: " ".join(normalize("NFKC", pdf[p - 1].get_text()).split())
                for p in source["pages"]}


def extract(page, pattern, locator):
    matches = list(re.finditer(pattern, page))
    if len(matches) != 1:
        raise ValueError(f"Expected one match for {locator}")
    return matches[0].groups()


def count(text):
    return int(text.replace(",", "").replace(" ", ""))


def read_weather(table):
    cells = extract(
        table,
        r"Table A\.2: .*?Simulation 1 Simulation 2 .*?Mortality \(deaths\) ([\d,]+) ([\d,]+) "
        r"Mortality no fires \(deaths\) ([\d,]+) ([\d,]+) "
        r"Mortality from fires \(deaths\) ([\d,]+) ([\d,]+)",
        "thesis p. 203, Table A.2 mortality rows",
    )
    result = {}
    for column, key in enumerate(("monthly", "every_15_16_days")):
        with_fires, without_fires, reported = map(count, cells[column::2])
        difference = with_fires - without_fires
        if difference != reported or difference <= 0:
            raise ValueError(f"Table A.2 mortality difference disagrees for {key}")
        result[key] = {"with_fires": with_fires, "without_fires": without_fires,
                       "fire_attributable": difference}
    return result


def weather_sensitivity(thesis, methods):
    extract(thesis[202], r"once a month .*?simulation1, .*?every 15 or 16 days .*?simulation2\.",
            "thesis p. 202, weather schedules")
    extract(methods, r"Meteorology was reinitialised every 15–16 days .*?except for 2015 "
            r".*?reinitialised once every month", "study p. 7, meteorology")
    result = read_weather(thesis[203])
    earlier, later = extract(thesis[204], r"simulation1 \(used in Chapter 3\).*?2015 was ([\d,]+)\. "
                             r".*?mortality from fires, to ([\d,]+) \(used in Chapter 4\)",
                             "thesis p. 204, change between chapters")
    monthly = result["monthly"]["fire_attributable"]
    twice_monthly = result["every_15_16_days"]["fire_attributable"]
    if (monthly, twice_monthly) != (count(earlier), count(later)):
        raise ValueError("Table A.2 and the thesis discussion disagree")
    result["change_in_fire_attributable"] = twice_monthly - monthly
    return result


def restoration(study, supplement, expected_baseline):
    extract(study, r"The National Parks restoration scenario .*?and we use this scenario "
            r".*?benefits of peatland restoration", "study p. 5, selected restoration scenario")
    avoided, before, after = map(count, extract(
        study, r"regional air quality in 2015\..*?excess deaths in the region .*?from fires "
        r"is reduced by ([\d,]+) \(\d+%\), from ([\d,]+) to ([\d,]+) with peatland restoration",
        "study p. 5, regional excess deaths",
    ))
    if before != expected_baseline or before - after != avoided:
        raise ValueError("Study mortality figures disagree with Table A.2 or the reported reduction")
    (reduction,) = extract(supplement[4], r"For 2015 the reduction in PM2\.5 emissions .*?"
                           r"after 2\.49Mha .*?is (\d+\.\d+) Tg", "supplement p. 4, 2015 emissions")
    (rate,) = extract(supplement[5], r"Supplementary Tables 5: .*?2\.49 Mha .*?National Parks.*?"
                      r"mortality is based on (\d+) deaths per Tg", "Table S5 caption")
    tg, reference, estimate = extract(
        supplement[5], r"Mortality without restoration Mortality after restoration .*?"
        r"2015 (\d+\.\d+) [\d,]+ [\d,]+ ([\d,]+) ([\d,]+)", "Table S5 mortality columns",
    )
    approximate_avoided = count(reference) - count(estimate)
    if (count(reference) != before or Decimal(tg) != Decimal(reduction)
            or round(Decimal(tg) * int(rate)) != approximate_avoided):
        raise ValueError("Table S5 disagrees with the baseline, emissions reduction or stated rate")
    return {
        "simulation": {"baseline": before, "after": after, "avoided": avoided},
        "emissions_approximation": {
            "baseline": count(reference), "after": count(estimate), "avoided": approximate_avoided,
            "deaths_per_tg": int(rate), "reduction_tg": float(tg),
        },
    }


def population_doi(page):
    (doi,) = extract(page, r"\(GPWv4\): Population Count\. Columbia University[. (]*"
                     r"https://\s*doi\.org/(10\.7927/[A-Z0-9]+)", "GPWv4 Population Count reference")
    return doi


def earlier_paper(path, monthly):
    pages = read_pages(path, EARLIER)
    (deaths,) = extract(pages[8], r"Table 2\. .*?calculated using GEMM.*?Mortality \(deaths\) "
                        r"YLL \(years\) DALY \(years\).*?2015 (?:\d+\.\d+ ){3}(\d+ \d{3}) \(",
                        "2020 paper p. 8, Table 2 mortality for 2015")
    if count(deaths) != monthly:
        raise ValueError("The 2020 publication disagrees with the monthly simulation in Table A.2")
    return {
        "source": EARLIER,
        "fire_attributable": count(deaths),
        "population_doi": population_doi(pages[12]),
        "finding": "Table 2 agrees with the monthly run. Both articles name GPWv4 Population Count "
                   "but cite different DOIs. Whether the underlying raster changed remains unknown.",
    }


def report(folder, earlier):
    pages = {name: read_pages(folder / source["file"], source) for name, source in SOURCES.items()}
    study = pages["study"]
    weather = weather_sensitivity(pages["thesis"], study[7])
    comparisons = restoration(study[5], pages["supplement"], weather["every_15_16_days"]["fire_attributable"])
    return {
        "case": "MY-2015-haze-peat-restoration",
        "year": 2015,
        "scope": "regional",
        "endpoint": "Modeled premature deaths from PM2.5 over the study region, using annualized exposure.",
        "weather_sensitivity": weather,
        "intervention": "Restoration of 2.49 million hectares of Indonesian peatland using the National Parks proxy.",
        "restoration": comparisons,
        "sources": SOURCES,
        "study_population_doi": population_doi(study[10]),
        "earlier_paper": earlier_paper(earlier, weather["monthly"]["fire_attributable"]) if earlier else None,
        "malaysia_input_revision_verified": False,
        "eligible_for_ranking": False,
        "approved": False,
        "limits": [
            "The meteorology comparison isolates a modeling choice. It cannot estimate the effect of restoration.",
            "Both restoration calculations use the baseline with meteorology reset every 15–16 days. "
            "Keep the simulation and the "
            "Table S5 emissions approximation separate. Their difference supplies no uncertainty interval.",
            "Regional results cannot establish Malaysia's mortality, avoided deaths or financial losses.",
            "A GPWv4 citation cannot identify the exact raster used. No revised Malaysian input is verified.",
            "The checks reproduce published arithmetic. They supply neither a new simulation nor independent expert approval.",
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case_folder", type=Path)
    parser.add_argument("--earlier-paper", type=Path, help="Separate local Kiely et al. (2020) PDF")
    args = parser.parse_args()
    try:
        result = report(args.case_folder, args.earlier_paper)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
