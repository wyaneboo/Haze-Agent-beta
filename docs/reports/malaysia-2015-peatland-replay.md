# Malaysia's 2015 haze and peatland restoration

**Historical calculation reproduced. Independent assessment of this application is pending.** This comparison concerns the value of lost healthy life. It cannot establish Malaysian mortality, hospital bills, realised savings or the feasibility of a local programme.

## Ask Manager

Use a live research workspace with the supplied `Malaysia_Haze_2015` folder configured on the server. Send this question.

> @task How could Malaysia have reduced health losses from haze in 2015 by at least 10%?

Manager can identify the study without a proposed action. Open **Damage Appraisal** or **Damage reduction** and expand **How the target was checked**. **Download research JSON** retains the comparison, calculations, source references and limitations. The conditional result has no approved operational leader. The background researcher can remain stopped throughout a one-off investigation.

## Which evidence checks passed?

The [review packet](../../output/research/Malaysia_Haze_2015/README.md) and [offline decision form](../../output/research/Malaysia_Haze_2015/review-form.html) are separate from the immutable original package. A reviewer can assess the national valuation and the per-resident calculation independently. The app checks the selected edition, hashes, dates, scope and record provenance. A submitted opinion is labelled separately from authenticated scientific approval. Paired uncertainty and the applicability of the original national estimate still require independent evidence.

Choose **Prepare review in Manager** from the matching preview to open a tracked draft. With the reviewer’s consent, select only the completed decision JSON or use its saved reference. Selecting the file stores it in the task service. **Send** starts a new comparison using the currently configured originals. Check the edition and both verdicts in the new preview.

| Check                  | Result                                                                                                                                                                                                            | Limits                                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Historical comparison  | [Kiely et al., pp. 2 and 4–8](https://www.nature.com/articles/s41467-021-27353-x.pdf#page=2) supply a rounded baseline and a chart of avoided losses by country.                                                  | Figure 5 requires an approximate reading. The study compares two modeled conditions.                                                                                                 |
| Independent assessment | The [referee reports](https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-021-27353-x/MediaObjects/41467_2021_27353_MOESM2_ESM.pdf#page=24) support publication after revisions.                       | No independent reviewer has approved this use of the Malaysia chart segment or the value transferred from Indonesia. The supplied decision is null.                                  |
| Actual revision        | The two Health Facts releases change the 2015 resident denominator. The backend withdrew the earlier result, retained it in history and recalculated the rates. Repeating the final input caused no new revision. | Both releases predate the paper. Neither changes the study's gridded population or the national health valuation. A revision of the national intervention effect remains unverified. |

## Reconstruct the estimate

The [paper's Figure 5](https://www.nature.com/articles/s41467-021-27353-x.pdf#page=6) considers 2.49 million hectares already restored in Sumatra and Kalimantan before the August–October 2015 fires. The comparison uses annualised PM₂.₅ exposure to model long-term losses. The study uses protected areas as a proxy for restoration and values one disability-adjusted life year at 4,710 in 2015 US dollars using Indonesian data.

The app uses a transcription tied to the exact original PDF. In the 1,000 × 554 image on PDF page 6, the Malaysia segment occupies rows 83 through 122 at column 911. The supplied Python verifier independently checks three columns, the scale and original documents. The app reconstructs the arithmetic from the pinned dimensions.

- The **baseline** is about US$1.3 billion.
- The **avoided loss** is approximately 40 ÷ 498 × US$4 billion, rounded to US$320 million.
- The **remaining loss** is approximately US$980 million.
- The approximate **reduction is 24.6%**. The central value exceeds the 10% target. The chart does not provide a paired uncertainty distribution or establish robustness.

The [supplement, pp. 4–5](https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-021-27353-x/MediaObjects/41467_2021_27353_MOESM1_ESM.pdf#page=4) discusses country allocation and the smaller contribution from fires outside Indonesia. Keep regional outcomes separate. The [earlier thesis, pp. 140, 144 and 150–151](https://etheses.whiterose.ac.uk/id/eprint/28571/) and the published article differ on the combined losses across places and categories. Both state the same rounded Malaysian health baseline.

### Does the decision depend on reading the chart?

The [independent chart check](../../output/research/Malaysia_Haze_2015/chart-resolution.json) measures the dark purple Malaysian segment of the 2015 bar against a scale of US$4 billion. The [earlier thesis, Figure 4.5 on PDF page 151](https://etheses.whiterose.ac.uk/id/eprint/28571/1/Kiely_L_SEE_PhD_2020.pdf#page=151) shows 18 pixels across a 219-pixel scale. The [journal article, Figure 5 on PDF page 6](https://repository.library.noaa.gov/view/noaa/68743/noaa_68743_DS1.pdf#page=6) shows 40 across 498 pixels. These publications describe related research.

The sensitivity check allows each endpoint of the segment and scale to move half a pixel. Using the shortest segment and longest scale, then reversing them, gives about US$313–330 million for the article and US$309–349 million for the thesis. The readings overlap. A change in the underlying national estimate cannot be inferred.

Suppose that US$1.3 billion was rounded to the nearest US$100 million. Dividing the lower article reading by US$1.35 billion and the upper by US$1.25 billion gives about **23.2% to 26.4%**. The 10% numerical target is met at both ends. A 25% decision depends on reading precision. These checks address only the two printing assumptions. They provide no probability, confidence interval, paired model uncertainty or independent expert decision. They contribute zero cases to operational ranking.

When acquiring the pinned PDFs, the TypeScript reader inflates each original image, checks every axis tick and verifies the segment across three interior columns. Separately, [the Python checker](../../scripts/verify-peatland-charts.py) uses the colour in each legend, measures spans directly and calculates the bounds as rational numbers. New comparisons record `chart-resolution.v1`. Older comparisons can reopen with their original settings.

## Follow the revision

Each rate divides the corresponding unrounded national amount used in the calculation by the number of residents. Cents are shown to check the arithmetic. Independent rounding can make the displayed figures differ by a cent when subtracted.

| Ministry of Health release                                                                                                 | 2015 residents | Baseline per resident | Remaining | Avoided | After replay |
| -------------------------------------------------------------------------------------------------------------------------- | -------------: | --------------------: | --------: | ------: | ------------ |
| [Health Facts 2016, p. 2](https://www.moh.gov.my/images/04-penerbitan/health-facts/KKM%20HEALTH%20FACTS%202016.pdf#page=2) |     30,485,200 |                $42.64 |    $32.15 |  $10.50 | Historical   |
| [Health Facts 2017, p. 2](https://www.moh.gov.my/images/04-penerbitan/health-facts/HEALTH%20FACTS%202017.pdf#page=2)       |     31,186,100 |                $41.69 |    $31.42 |  $10.26 | Current      |

The [application replay](../../tests/unit/research-peatland-workflow.test.ts) uses a scripted Manager and isolated state. It exercises the live assignment, acquisition, arithmetic, independent reconstruction, library lookup, promotion, maintenance refresh and scheduler. The repeat investigation must reopen five current sources and recalculate. The updated result must cite the final population release. The browser check opens both views with the real final release through the server configuration, then verifies the exported JSON.

## Regional mortality and the change in weather modeling

The [regional calculation](../../output/research/Malaysia_Haze_2015/regional-mortality-check.json) uses the same season in Equatorial Asia. The first two rows change the frequency of weather updates. The last two compare restoration with the **same** 55,819 baseline. All quantities below are modeled premature deaths over the study region.

| Calculation                                   | Subtraction                | Interpretation                         |
| --------------------------------------------- | -------------------------- | -------------------------------------- |
| Monthly weather updates                       | 369,294 − 325,253 = 44,041 | Attributable to fires                  |
| Weather updated every 15–16 days              | 329,178 − 273,359 = 55,819 | Attributable to fires                  |
| Restoration in the simulation                 | 55,819 − 43,905 = 11,914   | Avoided under restoration, about 21.3% |
| Restoration using the emissions approximation | 55,819 − 43,530 = 12,289   | Avoided under the simpler method       |

The [thesis, Appendix A.7 and Table A.2](https://etheses.whiterose.ac.uk/id/eprint/28571/1/Kiely_L_SEE_PhD_2020.pdf#page=203) documents the two weather runs. The [earlier paper, Table 2](https://eprints.whiterose.ac.uk/id/eprint/168411/1/Kiely_2020_Environ._Res._Lett._15_094054.pdf#page=8) also reports 44,041. The difference of 11,778 reflects model sensitivity. Comparing 44,041 to 43,905 would mix the effects of weather modeling and restoration.

The [article, pages 5 and 7](https://repository.library.noaa.gov/view/noaa/68743/noaa_68743_DS1.pdf#page=5) uses the shorter interval. The [supplement, pages 4–5](https://static-content.springer.com/esm/art%3A10.1038%2Fs41467-021-27353-x/MediaObjects/41467_2021_27353_MOESM1_ESM.pdf#page=5) gives the separate approximation. Their 375-death difference cannot supply a joint uncertainty distribution. Neither method gives the country-specific mortality benefit or a revision to the Malaysian valuation. The preview and export keep this check outside action rankings.

## A separate question about the physical model

The [article on pages 4–5](https://repository.library.noaa.gov/view/noaa/68743/noaa_68743_DS1.pdf#page=4) gives two percentages for regional PM₂.₅ emissions under the National Parks assumptions. Page 4 reports 24% alongside a change from 9.45 to 7.27 teragrams. Those masses imply **23.0688%**. Even allowing half of the last printed digit on each mass gives a range of 22.9751% to 23.1623%. That range describes numerical rounding only. Page 5 gives 23%. The [earlier thesis on page 148](https://etheses.whiterose.ac.uk/id/eprint/28571/1/Kiely_L_SEE_PhD_2020.pdf#page=148) has the same masses and 24% figure as page 4.

The [arithmetic check](../../output/research/Malaysia_Haze_2015/emissions-cross-check.json) flags the discrepancy for an independent reviewer. Kiely, Spracklen and Wiedinmyer (2021) deposited the [fire emissions inventory](https://catalogue.ceh.ac.uk/documents/fdae44ed-8b22-4935-b889-b4b271138385) with the NERC Environmental Information Data Centre. The University of Leeds provides the data under the Open Government Licence. These are two scenarios in one release. Neither file supersedes the other.

The [inventory check](../../output/research/Malaysia_Haze_2015/emissions-source-inventory.json) records the published sizes and hashes. The [raw data check](../../output/research/Malaysia_Haze_2015/emissions-2015-replay.json) verifies both 2015 members of the [EIDC package](https://data-package.ceh.ac.uk/data/fdae44ed-8b22-4935-b889-b4b271138385.zip). The baseline and restoration files passed CRC, byte count and SHA-256 checks. Only the required 2015 members were retained. This is not a certification of the entire multiyear ZIP.

The two files contain 153,026 August–October records in the same order, matched by day, UTC observation time, latitude and longitude. The calculation sums the PM25 column in kilograms per observation and converts to teragrams.

| Source or geographic coverage        | Baseline Tg | Restoration Tg | Decrease Tg | Reduction |
| ------------------------------------ | ----------: | -------------: | ----------: | --------: |
| All matched records                  |    9.631926 |       7.467742 |    2.164185 |    22.47% |
| Catalogue rectangle, 141,099 records |    9.555412 |       7.391228 |    2.164185 |    22.65% |
| Printed masses on page 4             |        9.45 |           7.27 |        2.18 |    23.07% |

## Reproduce locally

**A shared geographic filter alone cannot reproduce the two printed masses.** Emissions fell in 19,339 rows, rose by a combined 0.000099220 kg in 227 and were unchanged in 133,460. Keeping every decrease and dropping every increase gives an upper bound of 2.164185 Tg on the reduction for any common subset of these records. With the paper’s values rounded to the nearest 0.01 Tg, the smallest possible reduction is 9.445 − 7.275 = 2.170 Tg. A separate pass using Python’s CSV reader and exact decimal subtraction reproduced the sums.

The cause is unresolved. Ask for the simulation input version, date handling, gridding, scenario-specific adjustments and unrounded totals. These checks cannot establish which figures are correct or reconstruct atmospheric exposure. Regional emissions do not enter the Malaysian monetary calculation or action rankings.

To repeat the check, save the [EIDC supporting documents](https://data-package.ceh.ac.uk/sd/fdae44ed-8b22-4935-b889-b4b271138385.zip) as `tmp/finnpeat-public-sd.zip`. Run `python scripts/verify-finnpeat.py` for metadata only. Add `--archive DATA.zip` for a complete ZIP or `--directory tmp/eidc-2015/verified` to recheck the retained 2015 pair.

To recover complete members even when the data transfer ends early, run `python scripts/extract-finnpeat-2015.py DATA.zip --output-dir tmp/eidc-2015/verified`. Exit code 2 indicates an incomplete pair. Check the list of retained files and run `python scripts/verify-finnpeat.py --directory tmp/eidc-2015/verified`. A single file yields a subtotal only. The extractor verifies individual members and makes no claim about the integrity of the entire archive.

Set `HAZE_MY_2015_DIRECTORY` in the server's ignored `.env` to the directory containing `case.json`, `records` and `sources`. The research tool verifies the [registered hashes](../../app/capabilities/damage-evidence/malaysia-2015.ts) before using those files. A missing or altered local original leaves a gap. Online access to the study and thesis was unreliable during verification. Leave the original package unchanged.

From the repository root, with the project Node version, installed dependencies and PyMuPDF available to Python, run the following PowerShell commands. They use the configured directory without sending the file path to a search provider.

```powershell
$env:HAZE_MY_2015_DIRECTORY = node --env-file=.env -p 'process.env.HAZE_MY_2015_DIRECTORY'
python (Join-Path $env:HAZE_MY_2015_DIRECTORY 'verify.py') --check-pdfs
python scripts/verify-peatland-charts.py
python scripts/verify-malaysia-emissions.py $env:HAZE_MY_2015_DIRECTORY
python scripts/verify-regional-mortality.py $env:HAZE_MY_2015_DIRECTORY
$env:HAZE_EXPORT_REPLAY = 'true'
New-Item -ItemType Directory -Force -Path tmp | Out-Null
npm test -- --maxWorkers=1 tests/unit/damage-evidence-malaysia-2015.test.ts tests/unit/research-peatland.test.ts tests/unit/research-peatland-workflow.test.ts
npm run build
npm exec --package=@playwright/cli -- node scripts/verify-research-browser.mjs
npm exec --package=@playwright/cli -- node scripts/verify-malaysia-review-form.mjs
```

The replay writes `tmp/malaysia-2015-agent-replay.json`. Its investigation IDs refer to isolated test state. The durable original references are the publisher URLs, page locators and SHA-256 hashes. The Chromium check writes `tmp/malaysia-2015-preview.png`. These checks make no claim about a live model provider.

## What remains for an independent reviewer

To check the earlier article separately, save the linked 2020 PDF locally and add `--earlier-paper PATH` to the regional mortality command. Its page 12 cites `10.7927/H4JW8BX5` for GPWv4. The two papers give different identifiers. Resolving the citation difference still requires the actual input files.

The [population grid check](../../output/research/Malaysia_Haze_2015/population-grid-cross-check.json) found an ambiguity in reference 97. The paper names Population Count, but the cited DOI is registered as [Population Density](https://api.datacite.org/dois/10.7927/H4NP22DQ). The original [Population Count record](https://api.datacite.org/dois/10.7927/H4X63JVC) has a different identifier. The page 7 equations need people per grid cell. Establish the original raster, vintage, geographic alignment and any unit conversion before reproducing the health model. The discrepancy alone cannot establish that the wrong raster was used.

The original package contains an unsent review request. A decision should identify the reviewer, relevant qualifications, independence, decision date, validity, exact inputs and limitations. Assess whether the country allocation, annualisation, protected-area proxy, valuation transfer and chart precision justify this national historical use. Assess the auxiliary per-resident view separately. An exact country table and joint uncertainty data from the study authors would resolve different questions from scientific approval. Keep those distinctions in subsequent research.
