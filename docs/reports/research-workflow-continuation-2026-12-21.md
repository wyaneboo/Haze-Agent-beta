# Research workflow continuation

21 December 2026 · [Original handoff](research-workflow-handoff-2026-12-18.md) · [Offline results](malaysia-sandbox-2026-12-21.html)

**All four engineering checks now have passing regressions. Historical validation remains open.** In the [OpenAI API evaluation](malaysia-openai-replay-2026-12-21.json), seven questions produced 12 conditional simulations, 22 automated checks and zero qualified actions. GPT-6 Luna made 18 verified calls in the final run. The sandbox used the local publications and made no literature searches. Earlier local-model trials are excluded from this evaluation. No one was contacted. The operator scheduler and earlier trials stayed stopped.

## Run one question in the sandbox

From the repository root, use the pinned Node version and installed dependencies. Build once after changing the backend. The default question covers the 2015 Malaysia haze episode.

```powershell
npm.cmd run build
npm.cmd run research:sandbox -- --list
npm.cmd run research:sandbox
npm.cmd run research:sandbox -- "How could Malaysia have reduced health losses from haze in 2015 by over 20%?"
```

The [sandbox command](../../scripts/research-sandbox.mjs) runs one tracked question in a fresh store without starting a server or scheduler. The default uses **GPT-6 Luna via the OpenAI API** and requires `OPENAI_API_KEY` in the shell or local `.env`. The Manager sends the research question, task context and evidence summaries to OpenAI. Use public evidence only. The [request guard](../../scripts/research-openai-check.mjs) permits only authenticated Chat Completions requests for that model at `api.openai.com`, sets `store` to false and rejects redirects. The command fails if the key or service is unavailable. It has no local model fallback.

The last line gives the path to `.state/research-sandbox-*/results.json`. It records the question, model, API call count, blocked requests, stopped state, verified receipts and investigations. `apiCalls` counts OpenAI requests and `externalAttempts` counts blocked requests to other destinations or unauthorized requests. The `--fixture` option is a deterministic software test with no model inference. It cannot establish model performance.

Use trusted local folders. For 2015, set `HAZE_MY_2015_DIRECTORY` to the supplied case folder in the shell or local `.env`. The 2019 studies use `HAZE_CREA_2019_DIRECTORY` and `HAZE_BMJ_2019_DIRECTORY`, defaulting to `tmp/pdfs` and `tmp/matched_exposure`. Only the selected publication folder and OpenAI key are taken from `.env`. Missing comparisons, unsupported questions, rejected attachments and failed checks cause the command to exit with an error. A valid comparison can still have open scientific gaps.

For the 2015 question, `--evidence` accepts one completed decision or paired release. Repeat the flag to include one of each. Use `--update-pairs` for a first or revised paired release after the initial comparison. These are optional local file paths. For example, with two existing paired releases, run

```powershell
npm.cmd run research:sandbox -- --evidence .\earlier.json --update-pairs .\later.json
```

The export then contains both assessments. Only the second is current. The [command tests](../../scripts/research-sandbox.test.mjs) include a fictional update, an empty source folder, conflicting targets, a network path, an oversized file and a wrong study hash.

## What changed

| Handoff check                                                            | Behaviour verified                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Operational feasibility](../../tests/unit/research-feasibility.test.ts) | Zero or insufficient capacity, unresolved approval, missing prerequisites and late availability exclude an action from both rankings. The [historical comparison](../../tests/unit/research-historical.test.ts) retained the feasible alternative even after an uptake revision.                       |
| [Targets and budgets](../../tests/unit/research-constraints.test.ts)     | `３０％` and `30%` agree. “Over 20%” excludes equality in the central result and individual cases. A higher configured minimum still applies. Ambiguous limits prompt clarification. Budgets use whole sen, so “under RM 4,000” caps the cost at RM 3,999.99.                                          |
| [Combined actions](../../tests/unit/research-historical.test.ts)         | Case, spacing and common joint labels lead to the same checks. The study must describe overlap or disjoint groups and supply the combined residuals for the matched cases. Missing and duplicate cases cannot be filled from individual effects.                                                       |
| [Research memory](../../tests/unit/research-discovery-memory.test.ts)    | A related Klang investigation retrieves staggered shifts, a no-benefit finding and paid breaks. Null findings and potential harms can displace routine mentions under the [three-source limit](../../tests/unit/research-acquisition.test.ts). Reopened originals receive fresh review before ranking. |

An optional [feasibility record](../../app/contracts/research-evidence.ts) stores decimal strings for `availableCapacity` and `requiredCapacity`, a shared `capacityUnit`, `approval`, `dependencies` and an ISO date in `availableFrom`. Availability on the inclusive end date is allowed. Legacy descriptions remain readable. The English checks catch explicit conflicts but cannot establish actual readiness from arbitrary prose.

The follow-up audit caught four more failures in older descriptions. An action could lead both rankings despite having zero of twelve seats available, missing employer approval, an unsatisfied dependency or a deployment date after the episode. The corrected rankings keep the feasible alternative. Statements that an overlap analysis is still needed or that no adjustment was made also block a joint action. The comparison accepts explicit disjoint groups or documented overlap treatment. Chat now asks for clarification before starting work on split targets such as `15/20%`, budget ranges with one currency marker and spending rates per worker or month.

A [linked investigation](../../tests/unit/research-dispute-history.test.ts) exceeded its admitted Manager input by 282 bytes. The reduced view omits empty gap lists and repeated assignments' matching objective revision and capability. The stored assignments, corrections, source versions and review history remain intact. The input limit is unchanged.

## Historical evidence

The [2015 replay](malaysia-2015-peatland-replay.md) reproduced about US$1.30 billion in modelled baseline losses, US$980 million remaining and **US$320 million avoided, or 24.6%**. The six PDFs matched their expected hashes. The chart check gave a 23.2% to 26.4% sensitivity range for pixel resolution and baseline rounding. It has no confidence level.

The genuine Health Facts revision changed the estimated population from 30,485,200 to 31,186,100. The [reassessment test](../../tests/unit/research-peatland-workflow.test.ts) retired the old result, preserved its history and recalculated avoided loss per resident from US$10.50 to US$10.26. The national figures stayed unchanged.

The [seven API cases](malaysia-openai-replay-2026-12-21.json) include all source hashes, recorded evidence gaps and qualification decisions. The 2019 annual air pollution studies have different populations and counterfactuals. Combining their results would double count outcomes.

The local revision archive also showed that the 17 and 23 November 2023 releases for the BMJ study kept the same ten workbooks. The changes concerned code. Neither those releases nor the separate 2023 population workbook revisions change the 2015 national health calculation.

### Evidence still needed

1. A qualified independent assessment of the method and its application to Malaysia.
2. Verifiable national baseline and intervention outcomes from the same uncertainty draws.
3. A genuine upstream revision affecting national losses, followed through automatic reassessment.

The [paper](https://www.nature.com/articles/s41467-021-27353-x) and the [archived emissions inventory](https://catalogue.ceh.ac.uk/documents/fdae44ed-8b22-4935-b889-b4b271138385) describe different quantities. A regional fire emissions difference cannot supply the national health uncertainty. Preliminary metadata checks on 21 December found no linked material revision in [Crossref](https://api.crossref.org/works?filter=updates%3A10.1038%2Fs41467-021-27353-x&rows=5), [Europe PMC](https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=DOI%3A10.1038%2Fs41467-021-27353-x&resultType=core&format=json) or [DataCite](https://api.datacite.org/dois/10.5285/fdae44ed-8b22-4935-b889-b4b271138385). These catalogues can miss unlinked updates. The offline check verified the supporting archive and manifest. Windows denied access to the two retained raw regional emissions files, so this run did not recompute the [earlier regional totals](../../output/research/Malaysia_Haze_2015/emissions-2015-replay.json).

The [release criteria](../superpowers/specs/2026-12-17-autonomous-haze-research-design.md#release-checks) keep prospective planning after historical validation. Forecast support and continuous 24-hour reliability remain unverified.

## Reassess paired losses in Manager

The [OpenAI browser run](malaysia-openai-chat-2026-12-21.json) sent `@task How could Malaysia have reduced health losses from haze in 2015 by at least 10%?` with no attachment. Four API calls, including two with strict output formatting, led to both damage previews, a JSON download and a library entry that reopened the same result. The verifier checked the selected route for every admitted role and confirmed the scheduler stayed stopped.

In the separate scripted [browser exercise](../../scripts/verify-research-browser.mjs), **Attach public evidence to @task** accepts paired JSON files. **Prepare review in Manager** is reserved for a single completed expert decision.

On a current one-off 2015 assessment, open **Update paired evidence**, choose the public JSON and check the draw count and issue date. **Start reassessment** saves the file and reruns the same question. Select **Open reassessment in Manager**, then **Damage reduction** and **What changed**. The original URL still opens the earlier record. The development workspace has separate chat, research and search settings. Use the sandbox command above to restrict network calls to OpenAI inference.

The [update endpoint](../../tests/unit/research-paired-update.test.ts) accepts `POST /api/research/objectives/{id}/paired` with an idempotency key, `expected_revision`, `investigation_id` and the imported file's exact ID, version and SHA-256. It checks the study, current investigation and release date. Replacing an existing release requires later, changed paired data. A repeated request with the same key returns its original receipt. A stale update, a different study or a reordering of identical rows cannot replace the current result. The new investigation retains applicable review inputs and rechecks the evidence. Identical original files were reused with four fresh automated votes in the [reuse test](../../tests/unit/research-peatland-review.test.ts).

The browser exercise used fictional paired losses. Its first range ran from a US$50 increase to a US$200 reduction. After the update, the range ran from US$200 to US$250 avoided. The national estimate stayed fixed. A separate interactive GPT-6 Luna run started with a question alone and then added two fictional draws. Six verified API calls produced two linked assessments, zero searches and no qualified action. These exercises demonstrate revision handling only.

The [paired input contract](../../app/contracts/peatland-review.ts) accepts the following fields. The normal attachment limit of 1 MiB also applies.

| Field                         | Required value                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `schema_version`              | `haze.research.peatland-pairs.v1`                                                                                                     |
| `case`                        | `MY-2015-haze-peat-restoration`                                                                                                       |
| `study_sha256`                | `7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86`                                                                    |
| `unit`                        | `2015 USD`                                                                                                                            |
| `source_locator`, `issued_at` | Identifiable source and ISO timestamp no later than import or assessment                                                              |
| `pairing_basis`               | `same-model-draw`                                                                                                                     |
| `draws`                       | 2 to 10,000 objects. Each has a unique string `id`, positive integer `baseline` and nonnegative integer `remaining` in whole dollars. |

Each pair yields a signed difference and a percentage using its own baseline. The statistics reviewer recomputes the extrema from the pinned file. The preview, library entries and JSON preserve the source reference. Revision comparisons show changes to the release, count and ranges. The [test data](../../tests/unit/research-peatland-review.test.ts) include increased losses. A supplied declaration cannot verify pairing, establish a confidence level, replace the chart value or qualify an action. Separate marginal intervals must never be paired by row order.

## Repeat the seven cases and browser checks

Use the pinned Node version and installed dependencies from the repository root. Set `HAZE_MY_2015_DIRECTORY` and `OPENAI_API_KEY` in the shell or local `.env`. The seven-question verification starts and stops a scheduler in a disposable store. Each browser check uses a separate temporary store. The two commands with `--openai` send requests to the OpenAI API and may incur charges. The last command runs the scripted interface tests.

```powershell
$env:HAZE_CREA_2019_DIRECTORY = (Resolve-Path tmp/pdfs).Path
$env:HAZE_BMJ_2019_DIRECTORY = (Resolve-Path tmp/matched_exposure).Path
npm.cmd run build
node --env-file-if-exists=.env scripts/verify-local-research.mjs --openai
npm.cmd exec --offline --package=@playwright/cli -- node --env-file-if-exists=.env scripts/verify-research-browser.mjs --openai
npm.cmd exec --offline --package=@playwright/cli -- node --env-file-if-exists=.env scripts/verify-research-browser.mjs
```

The first replay prints a fresh `.state/local-sources-*/results.json`. It checks the route, model, unique response IDs, completion state and token counts against saved records and reconciles the number of API requests. The [report copy](malaysia-openai-replay-2026-12-21.json) omits provider response IDs. Omitting `--openai` from the seven-question verifier runs only the scripted integration test.

The browser check needs an installed Chromium. This run used the cached shell via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. The [offline results page](malaysia-sandbox-2026-12-21.html) is a self-contained snapshot with expandable checks and original file references. It makes no network requests.

## Verification on 21 December

- The final backend run passed **2,714 tests across 204 files** with three skips. Local PDF, workbook and article checks were enabled. An earlier run overlapped a rebuild and picked up unfinished changes. The final run used a stable build.
- All 156 focused regression tests passed for operational feasibility, targets, joint effects, retrieval and historical comparisons. These tests are included in the backend total.
- All eleven sandbox and provider checks passed. They cover blocking other destinations, refusing missing API credentials, guarding legacy inference scripts when a cloud profile is set and preserving the linked evidence history.
- Both builds, type checks and dependency pin checks passed. The latest frontend suite passed 469 tests with one skip. Vite reported a chunk above 500 kB.
- The first OpenAI one-off run failed when a citation pointed outside its selected sources. A later run exceeded the short answer limit. The [research contract checks](../../tests/unit/research-openai.test.ts) now distinguish eligible source markers from reviewed work products and held proposals. The compact answer requires a single short assessment, with uncertainty and open work in separate fields. Invalid or duplicate markers and text longer than 360 characters are rejected.
- The browser run exposed an intermittent failure to follow the compact answer schema. The [OpenAI adapter](../../app/adapters/research-openai.ts) now sends a strict format for completed, reviewed research plans. It derives the source choices from the current reference catalogue. Runtime checks still reject held proposals, repeated citations and stale decisions. Pending assignments, corrections and unresolved external jobs keep their existing choices.
- The final seven-question run used 18 verified GPT-6 Luna calls with 86,908 input and 3,553 output tokens. Eight requests used the strict format. The source hashes, scenario summaries, gaps and qualification decisions matched the earlier OpenAI run. The browser, one-off and revision exercises used separate calls. The model helped manage the workflow. The registered calculations and evidence checks still determine the result.
- The [memory benchmark](../../scripts/benchmark-research-library.mjs) returned the expected record or topic first for all 300 queries over 10,000 synthetic actions, including paraphrases and filters. The slowest group had a 95th percentile of 21.62 ms. The vocabulary repeats across these cases.
- The integration suite passed for general tasks, appraisal, reduction, preview, programmes, pilot, evaluation and crash recovery. Route checks passed 61 tests with two skips.
- Browser checks covered desktop and phone layouts, chat to preview, JSON download, library reopen, a fictional paired upload and revision, earlier URL access, review drafts, pause, resume and durable Stop. The offline page matched all 22 automated findings and 11 annual scenario rows at both widths.
- A short isolated scheduling exercise completed one investigation and stopped. A separate copy of the failed CPU trial recovered one linked admission with dispatch intercepted, no outbound calls and the original SQLite digest unchanged. No day-long trial was launched.
- The offline review form checked exact source hashes, independent national and per-resident decisions, required fields and date order using fictional data.
- Prettier passed for changed code. ESLint passed on changed backend code, tests and scripts. The repository configuration skips frontend TSX. Frontend checks used TypeScript, tests and the production build. Repository-wide ESLint reported ten errors in six unchanged files involving the sample model, chat state and model or provider tests.
