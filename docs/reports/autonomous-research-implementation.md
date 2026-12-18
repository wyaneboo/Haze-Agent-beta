# Autonomous haze research preview

For the current workflow, see [Local research workflow and validation](research-workflow-verification.md). This page describes the initial preview at `3840aad` and its repeatable synthetic exercise.

17 December 2026 · [Design](../superpowers/specs/2026-12-17-autonomous-haze-research-design.md) · [Implementation checklist](../superpowers/plans/2026-12-17-autonomous-haze-research.md)

## Run an isolated exercise

Use the repository's Node 24 environment and installed root and frontend dependencies. In a fresh PowerShell session at the repository root, run the following commands. The explicit state directory keeps the exercise separate from normal task state.

```powershell
$env:HAZE_EXECUTION_MODE = 'fixture'
$env:HAZE_TASK_STATE_DIR = Join-Path (Get-Location) '.state/research-exercise'
$env:SAMPLE_MODE = 'false'
npm --prefix frontend run dev
```

Open the local address Vite prints and go to Manager. Leave the researcher stopped. Submit this message verbatim.

> @task How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?

Follow the task card to **Damage Appraisal** and **Damage reduction**. Search the library for Klang to reopen the saved investigation. No uploaded scenario or external provider is needed for this exercise. The dashboard can also follow an ordinary task without making it an ongoing objective.

| Synthetic check     | Expected result                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Historical baseline | Both routes yield 1,000 lost workdays for working adults. The separate income exercise values those workdays at MYR 100,000 in 2019 prices. |
| Highest potential   | A projects 25% centrally and meets the target in 72 of 100 matched cases. It misses the robustness criterion.                               |
| Most robust         | B projects 20% centrally and meets the target in 94 of 100 cases.                                                                           |
| Joint proposal      | Held pending evidence for the combined effect. No credit for adding standalone effects.                                                     |

These are synthetic arithmetic and workflow checks. Case counts do not establish probabilities, observed effects, human approval or field readiness. The workday and income figures describe the same loss and must not be added together.

## Operate the researcher

- A tracked question creates a one-off investigation. **Add to ongoing research** requests a fresh review and keeps the one-off in history. **Start Research** enables background work. Settings changes alone cannot start it.
- Check the category weights, cadence, daily allowances and available permits before starting. The default pool covers one maximum-size investigation per enabled category. Each tool slot is reserved as a possible search until the task settles. Charges use the task receipts. The daily boundary is midnight in Kuala Lumpur.
- **Pause** parks work. **Resume** rechecks scope, generation, source permissions, limits and deadlines. An uncertain dispatch stays charged and needs explicit task recovery. **Stop Research** cancels researcher-owned runs. Independent tasks retain their controls. Closing a browser tab leaves a running backend active.
- Set `HAZE_AUTONOMOUS_RESEARCH=false` in the server environment to disable background work. Replay and sample mode cannot start it. Use a separate state directory for each exercise.
- Settings, task bindings, evidence, search summaries and history share the local task database. A new assessment revision or changed supporting capture withdraws affected current comparisons. Open a previous investigation to inspect its original evidence, proposals and holds.

## Checks at the initial preview revision

The local Manager path uses HazeOps, DamageAccountant, WorkerShield and EvidenceCritic assignments. The reference exercise uses deterministic domain checks and independent arithmetic replay. Its objections have a common deadline and a bounded revision history. Each coordinator investigation currently binds one finite task. A multi-task dispute spanning multiple run IDs and separately staffed multidisciplinary review remain unverified.

The browser exercise submitted the question while stopped, opened both previews, reloaded the saved appraisal, found the library entry and checked a settings revision. Isolated backend checks cover restart, task ownership, scoped access, exact source invalidation, budget changes, delayed receipts, stale submissions and replayed mutations.

The [library benchmark](research-library-benchmark.md) used 10,000 synthetic summaries. An exact ID or action query returned the expected first result in 50 of 50 cases each. An English paraphrase returned it in 40 of 50. Retrieval supplies leads for further checks. It cannot confer scientific approval.

The existing Manager prompt and input accounting were adjusted to keep prior programme and evaluation workflows within their original byte limits. The compatibility test supplies a dummy key to its loopback provider. Authentication requirements are unchanged.

## Verification record

| Command                    | Outcome                                                                                                                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`        | Passed both backend TypeScript projects.                                                                                                                                                                                          |
| `npm test`                 | All 1,786 tests in 142 files passed.                                                                                                                                                                                              |
| `npm run frontend:check`   | TypeScript and Vite passed. 375 tests passed and one was skipped. Vite warned about bundles over 500 kB.                                                                                                                          |
| `npm run test:integration` | Build and existing fixture checks passed for general tasks, appraisal, reduction, preview, programme, pilot, evaluation and crash recovery.                                                                                       |
| `npm run test:crashes`     | Passed the runtime and trace crash checks plus the new research crash check. After forced exit before dispatch, restart recovered the same task and run once, settled its reservation and preserved Stop through another restart. |
| `npm run routes:test`      | 61 passed and two skipped.                                                                                                                                                                                                        |
| `npm run lint`             | 12 errors in seven unchanged files. The same errors reproduced against the original commit `9115c8e` in the sample model, chat state and provider or chat tests.                                                                  |

The remote recovery check uses controlled receipts. The crash test kills an isolated process after SQLite commits the reservation. No production provider, human review or field intervention was used for these checks.

## Initial release boundary

Live research can collect permitted evidence and report gaps. The numerical methods in this preview are restricted to the reference exercise. The [historical evidence review](autonomous-research-historical-evidence.md) records the original publications checked and the missing evidence. A matched Malaysian baseline and intervention, an independent reconstruction, qualified human review and a genuine upstream change followed through reassessment remain open. No prospective forecast, operational change or measured benefit has been authorised.
