# Historical haze evidence review

**17 December 2026 · Phase 9 remains open.** The strongest paired estimate found covers regional mortality from the 2015 fires. Its published comparison can be checked arithmetically. A Malaysian estimate requires a different geographic extraction, matching time and outcome definitions, and independent reconstruction. No live method was enabled.

## What the historical cases support

The [October acquisition report](damage-evidence-web-search-implementation-report-2026-10-27.md) records provider tests and unsuccessful live task attempts. Its [case-selection manifest](../../data/damage-evidence-verification/2026-10-27/case-selection.json) selected no case. All three requests concern **fire-attributed deaths in Malaysia**. Fire attribution and both intervention records remained missing in each. A 2024 population record for Klang cannot supply the 2019 workforce denominator.

| Requested period                | Primary evidence reviewed                                                                                                                                                                                                                                                                                                                                                  | Remaining mismatch                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| September–October 2006 and 2015 | [Koplitz et al. (2016)](https://iopscience.iop.org/article/10.1088/1748-9326/11/9/094023) report Malaysia-specific model estimates for the two fire seasons. The [author copy, PDF pp. 5–7](https://projects.iq.harvard.edu/files/acmg/files/koplitz_fires_2016.pdf#page=5) reports 2,300 excess deaths in 2006 (95% interval 600–4,000) and 6,500 in 2015 (1,700–11,300). | Their exposure comparison covers July–October and uses assumptions about common transport between years. The estimates cannot be assigned to deaths occurring in September–October alone. The two years also differ in fire conditions, so one cannot stand in for an intervention on the other.                     |
| September–October 2015          | [Crippa et al. (2016), Fig. 4 and Methods](https://www.nature.com/articles/srep37074) compare simulations with and without fire emissions. The regional short-term estimate is 11,880 excess deaths (95% interval 6,153–17,270).                                                                                                                                           | The time window is promising. Malaysia-specific daily fields, local baseline rates and a matching intervention comparison remain unverified. Combining this regional acute estimate with a different study’s national or annual estimate would mix endpoints.                                                        |
| September 2019                  | The ASEAN Specialised Meteorological Centre documents smoke transport into Malaysia in the [first fortnight](https://asmc.asean.org/haze-review-of-land-fires-and-smoke-haze-situation-for-first-fortnight-of-september-2019/) and [second fortnight](https://asmc.asean.org/haze-review-of-land-fires-and-smoke-haze-situation-for-second-fortnight-of-september-2019/).  | These observations establish episode context. They leave both Malaysian attributable deaths and the separate Klang workday question unresolved. The latter needs a defined employed population, ordinary attendance records, a reference exposure, a local work-loss relationship and matched intervention evidence. |

The Koplitz and Crippa details above were checked against indexed passages from the original papers. Opening the complete publisher copies failed during this check. They remain leads pending original-byte capture and review.

## A reproducible arithmetic check on a published pair

[Kiely et al. (2021), pp. 4–5 and 7–8](https://repository.library.noaa.gov/view/noaa/68743/noaa_68743_DS1.pdf#page=5) modelled the 2015 fire season with a counterfactual in which 2.49 million hectares of peatland in Sumatra and Kalimantan had already been restored. Their [archived emissions data](https://catalogue.ceh.ac.uk/documents/fdae44ed-8b22-4935-b889-b4b271138385) use national parks as an analogue for protection. The scenario assumes implementation before the episode and targets sites using historical fire information through 2015. Its feasibility under information available before the fires needs review.

The study uses FINNpeatSM emissions for 1 August–31 October, WRF-Chem transport, an annual PM₂.₅ exposure calculation and the Global Exposure Mortality Model. The authors simulate fire-free conditions for attribution and recalculate health impacts with restoration for the intervention comparison. Their **regional** pair on p. 5 gives the following check using integer arithmetic.

| Quantity                        |                    Result |
| ------------------------------- | ------------------------: |
| Baseline modelled excess deaths |                    55,819 |
| Remaining under restoration     |                    43,905 |
| Difference                      |                    11,914 |
| Relative reduction              | 11,914 / 55,819 ≈ 21.344% |
| Inclusive 10% test              |          119,140 ≥ 55,819 |

This reproduces the published rounded 21% from the two reported counts. It verifies one subtraction and threshold comparison. Reproduction of emissions, transport, exposure, mortality risk and uncertainty remains outstanding. One modelled pair cannot support a 100-case robustness claim. There is no basis here to apply the regional fraction to Malaysian deaths, observed workplace attendance or actual delivered effects.

I retrieved the [NOAA repository PDF](https://repository.library.noaa.gov/view/noaa/68743/noaa_68743_DS1.pdf) in memory and matched its SHA-512 against the [repository record](https://repository.library.noaa.gov/view/noaa/68743). The file was 1,285,040 bytes with SHA-256 `7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86`. This review records a source locator and digest only. The application’s immutable artifact archive and expert review process have yet to receive the paper.

## Source changes and the release decision

A real inventory revision exists. [Van der Werf et al. (2025), Table 8](https://www.nature.com/articles/s41597-025-06127-w.pdf#page=15) report 2015 Indonesian fire **carbon monoxide** estimates of 110 Tg CO in GFED4s and 122 Tg CO in GFED5. The [inventory publisher](https://www.globalfiredata.org/data.html) identifies the historical releases. This change does not revise the FINNpeatSM inputs to the paired calculation. Carbon monoxide emissions alone cannot supply Malaysian PM₂.₅ exposure or deaths.

The live workflow still needs all of the following.

1. Retain original versioned inputs for one compatible Malaysian episode, with date coverage, geography, population, exposure contrast, rates, effect definition and uncertainty.
2. Rebuild that baseline independently, resolve differences and reproduce an intervention on the same scope, with feasible timing, coverage, costs and local constraints. Preserve missing cases and obtain current independent and human expert reviews of the exact claim.
3. Observe a numerical update to a dependency actually used in that account, retain both source versions, and demonstrate a linked recalculation and fresh reviews through the application. A catalogue change or a test injection cannot establish this.

The exercise tests, this literature check and live qualification have separate evidence requirements. No operational approval, expert sign-off or field effect was inferred.
