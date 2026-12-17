# Continuous haze research in the local Haze backend

**17 December 2026 · Design for review · Architecture A selected**

A policy analyst or journalist should be able to ask a single question in Manager chat and receive a reproducible damage account, proposed interventions and a reviewed comparison. The same researcher can keep looking for better solutions while the local backend is running. The operator can stop it at any time.

> How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?

This example illustrates the request format. The first release investigates historical episodes. The evidence determines which locations, periods and outcomes can support estimates. Future projections follow after historical validation.

## Decisions and boundaries

- **Maximise damage reduction.** An inclusive 10% is the minimum for a qualifying recommendation. Keep looking for better options within the user's constraints. Report a shortfall or an evidence gap when appropriate.
- **Research runs locally.** The computer and backend must be awake. Closing the browser leaves research running. Configured research and inference providers may still require network access. Use local embeddings for the memory index.
- **One Manager directs a team.** The team pursues explicit requests first and also generates its own objectives for Malaysia. It can discover new classes of intervention, revise or replace proposals and test combinations.
- **Preserve scientific meaning.** Separate historical what-if estimates, future projections, delivery records and measured effects. Each conclusion names its evidence, method, assumptions, outstanding objections and review status.
- **End at research and planning.** A finalised action is a proposal with its responsible party, rules and prerequisites. Operational authority, sending alerts, changing schedules and field delivery belong to separate approved processes. Existing pilot and evaluation records can inform research.
- **Keep the current workflows available.** Continue supporting ordinary chat, tracked tasks, manual imports, saved previews, programmes and recorded demos. The new automated route takes responsibility for preparing its own inputs.

The product decisions above and the settings below reflect the design discussion. The proposed implementation uses the following defaults where a decision affects the operator.

| Decision for review                  | Proposed behaviour                                                                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What starts ongoing work?            | A tracked chat request authorises one bounded investigation. Only **Start Research** enables unattended discovery.                                                      |
| When can the dashboard show leaders? | Independently checked findings can appear as **provisional** leaders if the method permits. Scientific qualification requires the exact human review.                   |
| What happens to unresolved dissent?  | Keep the affected claim on hold, close the investigation on time and retain the objection for a linked follow-up.                                                       |
| What can run before live validation? | Release the local research interface and verified methods incrementally. Keep unvalidated calculations in labelled exercises and show missing live evidence explicitly. |

The record layout, API boundaries, ranking tie rules, recovery details and test targets below are engineering proposals.

## Approaches

| Approach                                   | How it would work                                                                                                                                          | Trade-off                                                                                                                                                       |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A · Extend the local backend, selected** | Add a research coordinator to the existing TypeScript application. Use its task runtime, HazeOps, SQLite, permissions, evidence store and React interface. | One installation and one database owner. Interactive and autonomous jobs share capacity, so the coordinator must yield to the user.                             |
| B · Separate local research service        | Run a second worker process that requests tasks and evidence through the backend API.                                                                      | Independent process isolation and scaling, with extra deployment, failure recovery and cross-process coordination. The existing database still needs one owner. |

Keep scheduling, assessment, memory and review logic behind small interfaces inside A. The coordinator owns the lifetime of an objective. Each scientific investigation uses finite, independently recoverable tasks.

## What the operator experiences

1. From **Manager Workspace**, use `@task` for a single investigation, including while background research is stopped. Choose **Start Research** to enable Malaysia-wide discovery and follow a user objective over time. The Manager extracts the period, population, geography, pollutant and attribution, endpoint, units, usual management, target and constraints. Ask only about ambiguities that materially change the comparison. Ordinary questions keep their existing chat behaviour.
2. The Manager checks the research library for reusable evidence and previous objections, then requests missing or stale sources. It obtains a baseline, proposes interventions and sends the calculations for review. The operator can supply evidence but needs no prepared scenario JSON or preselected action.
3. A progress card links the objective, active investigation, specialist activity, evidence gaps and next check. Open **Damage Appraisal** for the baseline and **Damage reduction** for the comparison, simulations and plan. A saved preview opens the exact reviewed version and shows whether it remains current.
4. Review leaders separately for each outcome. A plan includes who would act, when, triggers, anticipated uptake, constraints, cost, possible adverse effects, assumptions, individual reviews and evidence links. Show the specific missing inputs when a comparison cannot be completed.
5. Later evidence can produce a linked revision. Show what changed, why the recommendation changed and the previous conclusion. Preserve earlier versions when a new estimate is less favourable.

Illustrative status for a synthetic exercise, using lost workdays as the sole target.

```text
Klang · Historical exercise · Productivity          Research running
Goal                   At least 10% fewer lost workdays
Highest potential      Option A    25% central estimate    72/100 meet target
Most robust            Option B    20% central estimate    94/100 meet target
Open question          Uptake evidence for Option A
Next activity          Check for workforce participation studies
[View evidence]  [Compare simulations]  [Pause]  [Stop Research]
```

The dashboard shows last activity, next due time, current work, backlog, model and tool usage, outstanding remote cancellations and the reason for waiting. Offer Start, Pause, Resume and Stop on the researcher even between investigations. Keep individual task controls within their task view. To promote a one-off result, explicitly add its objective to ongoing research and recheck its evidence.

## Backend integration

| Existing component                                                                                                                                                                                                       | Change within the same backend                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Composition](../../../app/composition.ts) and [extension host](../../../app/orchestration/ports.ts)                                                                                                                     | Register a coordinator, tools and read views in `createExecutionRegistry`. Attach due-work handling at `startApplicationServices`. Bind shutdown at the [task HTTP host](../../../app/tasks/http.ts). Close timers and drain or cancel owned work before the store closes. |
| [HazeOps](../../../app/agents/hazeops/service.ts) and [damage evidence maintenance](../../../app/capabilities/damage-evidence-maintenance/index.ts)                                                                      | Reuse source schedules, archived captures, provider throttles and change signals. Translate relevant changes into durable work. Share one acquisition across compatible subscriptions.                                                                                     |
| [Task runtime](../../../app/tasks/runtime.ts) and [programme service](../../../app/capabilities/damage-reduction-programmes/service.ts)                                                                                  | Follow the existing transaction, reservation, task binding and after-commit dispatch pattern. Reuse finite LangGraph Manager and specialist runs.                                                                                                                          |
| [Research](../../../app/capabilities/damage-evidence-research/index.ts), [appraisal](../../../app/capabilities/damage-appraisal/README.md) and [planning](../../../app/capabilities/damage-reduction-planning/README.md) | Assemble versioned evidence inputs and calculated comparisons. Add a separate derived-evidence path to the producer, independent checker and current-result reader.                                                                                                        |
| [Manager](../../../frontend/src/features/manager/ManagerPage.tsx) and [preview](../../../frontend/src/features/damage-reduction/DamageReductionPage.tsx)                                                                 | Connect the chat task to its objective, settings, progress and saved results. Add a server-backed research section to Advanced settings.                                                                                                                                   |

### Durable state

Keep the existing SQLite owner. Apply additive, versioned migrations. Scope every row, index, read and deduplication key by principal, workspace and execution mode. Use server-owned identity and the existing local HTTP boundary.

| Record                           | Responsibility                                                                                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Researcher and settings revision | Run state, generation, effective schedule, priorities, budgets and configuration history.                                                                              |
| Objective                        | Durable question, origin (user or autonomous), scope and constraints, priority, current revision, status and last reviewed result.                                     |
| Investigation                    | One bounded attempt to answer an objective, pinned inputs and settings, predecessor, trigger, deadlines, round counts, terminal outcome and exact task/run references. |
| Work item and receipt            | Due time, reason, resource reservation, lease, generation, deduplication key, attempt outcome and charged usage.                                                       |
| Claim and reviews                | Exact candidate, appraisal, scenario set, results, reviewer findings, objection history and resolution references.                                                     |
| Library entry and dependencies   | Rebuildable search summary, original artifact references, links to previous work, source revisions and follow-up triggers.                                             |

All numerical results and source materials retain the existing immutable artifact identity of ID, version and SHA-256. Persist the objective revision, task ID, run ID and assignment revision wherever a decision depends on them. Link existing programmes by reference. Retain support for old records that have no research objective.

The proposed API under `/api/research` exposes status, paged objectives, investigation history, comparison detail, library search and settings. Mutations create objectives, change settings or control the researcher. Use strict versioned schemas, expected revisions, same-origin checks and idempotency keys. An identical retry returns its receipt. Reject a stale revision or conflicting retry. Manager chat and the dashboard call the same application service, with a turn-bound key to prevent double admission. Reuse task progress events and existing task URLs.

Record the permitted research sources and tools with the objective. Recheck them for each child run. An explicit research scope or a current grant enables existing evidence tools. Keep one-task Nightshift permissions bound to that task. A queued item awaiting permission yields its slot.

### Execution and recovery

- A due event claims a work item, checks the current generation, permissions, settings and capacity, and reserves spend. Commit the task binding, admission, reservation and receipt atomically using the extension host. Start execution after commit. Include execution mode in deterministic child admission keys. Keep network calls, inference and embeddings outside SQLite transactions.
- Coalesce duplicate work for the same objective revision, trigger and evidence fingerprint. An edited scope supersedes affected work. Compare the active generation and evidence again before promoting results. Late results remain in history.
- One investigation may span several short tasks. The existing default investigation run is five minutes. Store the two-hour objection deadline on the investigation so retries and new task IDs cannot reset it. Reserve capacity for review and final reporting before admitting more searches.
- Reconcile pending work on restart against committed receipts and leases. Resume recoverable work owned by a running researcher, distinguishing shutdown from an operator pause. Preserve charges and flag dispatched attempts with unknown outcomes for explicit resolution under existing recovery rules. Coalesce missed intervals into one due check per source.
- **Pause** blocks new dispatches and parks active tasks at safe boundaries. **Resume** revalidates inputs, deadlines and budgets. **Stop Research** durably changes the generation, disables future dispatches and cancels owned queued work. Guard direct bound-task updates and Continue through the existing mutation hook. Request cancellation of active local and remote work. Display outstanding remote status until confirmed. A stopped researcher stays stopped across restarts, schedule changes and late events until explicit Start. Independent user tasks and shared sources with other subscribers keep their own controls.
- Finalisation records a reviewed outcome, a shortfall, an unresolved finding or a gap. Continuing research belongs to the objective. Later cycles always have an identifiable reason, such as a new source, a scheduled reassessment or an untested approach.

## From a research question to a reviewed preview

### 1. Establish one comparable baseline per outcome

HazeOps looks up prior work first, then acquires originals for uncovered, changed or explicitly refreshed inputs. Capture source locators, observation and publication dates, method and parser versions, transformation history, geography, affected population, exclusions, units and coverage gaps. A news item can open an investigation. A numerical revision requires validated numerical evidence.

The baseline compares ordinary management during the episode with a declared reference exposure. The intervention comparison then asks how much of that baseline damage would have remained under a proposed action. Keep the two comparisons explicit.

| Route                   | Evidence and calculation                                                                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Published estimate      | Extract a compatible outcome, source location, counterfactual, scope, uncertainty and method from an original publication. Reuse the [published-effect workflow](../../../app/capabilities/damage-evidence-review/science.ts).                                                                             |
| Independent calculation | Register a versioned, deterministic method for each supported outcome. Pin the publication defining it, input requirements, valid populations and exposure range, baseline rates, exposure and reference exposure, effect parameters, uncertainty treatment, exclusions and independent reference outputs. |
| Both available          | Check comparable scope and shared sources first. Show each result and the difference. Apply the method's documented reconciliation rule. Flag material disagreement for review and withhold the disputed baseline until resolved.                                                                          |

For each method, require an explicit input-to-output calculation, unit checks, handling of missing data and an independent reconstruction. Begin with the highest-priority historical outcome that has compatible evidence. Establish a reference case before enabling that method for live numeric recommendations. A raw pollution reading alone leaves attributable effects unresolved. Record fire-specific and all-PM2.5 results separately. Assign damage to the occurrence period. Aggregate only disjoint populations with compatible time coverage.

The DamageAccountant assembles physical outcomes and compatible financial and welfare views from reviewed quantities. Preserve the distinction between income loss, resource use and welfare valuation, with overlap and transfer reconciliation. A currency comparison requires matching currency, price year and valuation period. Missing quantities stay unknown. Track the exact account revision used by each action.

The [retained historical case review](../../../data/damage-evidence-verification/2026-10-27/case-selection.json) found insufficient evidence in its 2006, 2015 and 2019 candidates. Collecting the missing original publications, local parameters and expert reviews is a real dependency. Use synthetic fixtures to test the workflow and label them throughout.

### 2. Discover and test actions

WorkerShield and its domain specialists can propose actions without a user-supplied candidate. Search exposure protection, source prevention, technology, workplace practices, infrastructure, economic incentives, education, environmental management and public policy. Permit new categories with explicit mechanisms. Compare distinct versions and retain rejected alternatives and reasons.

For each candidate, record who would implement it, scope, trigger, action, reach, uptake, effect among affected participants, costs, timing, capacity, dependencies, approvals, subgroup constraints and source references. Check whether each study matches the action, population, outcome, units and comparator. Preserve the distinction between a published effect and its local applicability. Hard constraint violations block that candidate. Missing operational assumptions may support conditional simulations. A missing scientific relationship goes to the research backlog.

Use matched, independently supplied residuals when available. For calculated estimates, select a registered method with compatible inputs. The existing [A/B comparison](../../../app/capabilities/damage-evidence-review/comparison.ts) models remaining damage as `B × (1 − adoption × effectiveness)`. Its use requires an applicable model, compatible damage shares and an effect conditional on uptake. A study reporting the population-wide effect already includes uptake. For joint actions require a reviewed joint method or paired residuals covering their overlap.

The new calculated route must support one or more candidate versions against the same baseline, independent of the existing A/B cost ordering. Extend the new candidate contract beyond the two digital action types. The existing digital pilot workflow retains its own action types, permissions and approvals.

### 3. Calculate and compare

Keep the [v1 import path](../../../app/capabilities/damage-reduction-planning/inputs.ts) and [independent checker](../../../app/capabilities/damage-reduction-planning/checker.ts) strict. Introduce a versioned calculated request with pinned baseline, original dependencies, scope, action version, method, parameter sources, scenario manifest and settings revision. Classify every calculation as derived and propagate synthetic ancestry. Route it explicitly through assessment, independent reconstruction, planning, plan review, current-claim checks and the saved preview. Reuse exact comparison arithmetic. Preserve original decimal inputs and exact ratios or surface a precision gap.

For each matched case, use a positive baseline `B` and nonnegative remaining damage `I`.

```text
avoided damage       = B − I
relative reduction   = (B − I) / B
meets 10%            = 10 × (B − I) ≥ B
robustness criterion = misses × 100 ≤ configured tolerance percent × case count
```

Compare before display rounding. Respect any stricter user target. Report worsening as a negative reduction. Missing or incompatible inputs, unsupported scope, or a nonpositive baseline leave the percentage decision unresolved. Report avoided damage, incremental costs and net benefits separately.

Freeze a common set of relevant external conditions before comparing options. Generate distinct cases deterministically using documented operational ranges and dependence assumptions. Record the generation method, parameter grid or seed, case IDs and versions. Use separate candidate-specific parameters under matching conditions. Revisions to a shared case set trigger comparisons for all affected candidates. Preserve the previous set.

- Default to **100** cases with **10% maximum misses**. Exactly 90 of 100 meeting the target passes. At 89 the option falls short. At zero tolerance all must pass. A set with unresolved rows is incomplete. Report the count and retain the intended denominator. Repeated samples of the same case cannot fill a missing evidence gap.
- The pass rate describes the tested cases. A probability or confidence statement requires its own validated method. For operational unknowns, report a break-even value when supported. In a synthetic proportional example with a 20% effect among participants, the minimum uptake to avoid 10% of baseline damage is 50%.
- The [existing sensitivity diagnostic](../../../app/contracts/damage-reduction-sensitivity.ts) accepts 2–16 supplied pairs. Build a bounded batch calculation with independent replay from pinned originals. Persist a compact manifest and bounded results so 100 cases fit within task and artifact limits. Keep the diagnostic available. Validate configurable case counts against measured capacity before admission.

### 4. Select two leaders

Optimise each compatible outcome separately. Compare candidates against the same scope, accounting basis, evidence cutoff and constraints. Apply the target to the supported central estimate. If only exploratory assumptions are available, show conditional scenarios and the evidence still required. A 10% minimum never becomes an assumed intervention effect.

| Result            | Proposed decision rule                                                                                                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Highest potential | Largest supported central reduction among feasible candidates meeting the target. Show its downside and pass rate, even when it misses the robustness criterion.              |
| Most robust       | Among target-qualified candidates meeting the configured miss tolerance on a complete common set, prefer the highest worst-case reduction, then the higher central reduction. |

Preserve ties and allow one action to hold both positions. Show the best supported shortfall and gaps if either position is empty. Return each outcome's own units and comparisons. User budgets and implementation constraints filter eligibility. Research allocation weights only govern compute time. Claims apply to the candidates examined. A new discovery can lower a prior estimate or withdraw its current eligibility.

### 5. Research team and ReAct cycle

Use named specialist assignments under the existing Manager. Give each a specific brief, allowed tools, pinned inputs, output schema and responsibility. The Manager selects relevant reviewers. Independent specialists can work in waves within the two current shared specialist slots. Keep delegation one level deep.

| Team member                 | Responsibility                                                                                                                                                                                                                                                            |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manager                     | Preserve the objective, assign work, compare candidates, request revisions and report eligible conclusions.                                                                                                                                                               |
| HazeOps                     | Retrieve and retain evidence, refresh sources and report acquisition gaps.                                                                                                                                                                                                |
| DamageAccountant            | Execute registered methods, assemble accounts, calculate cases and report break-even conditions.                                                                                                                                                                          |
| WorkerShield                | Propose actions, test operational constraints and prepare a conditional plan.                                                                                                                                                                                             |
| Domain reviewers            | Epidemiology reviews health endpoints, environmental science examines exposure and attribution, economics checks valuation, statistics checks assumptions and case selection. Policy, technology and behavioural specialists examine authority, feasibility and adoption. |
| Red team and EvidenceCritic | Challenge weak assumptions and inspect dissent. EvidenceCritic independently reconstructs calculations, checks sources, reviews the exact final plan and records outstanding objections.                                                                                  |

The **ReAct loop** runs before each plan is finalised. Identify one decision-changing gap, perform an authorised lookup, research task, candidate revision or simulation, then compare the result with the evidence and constraints. Record the action, result, sources and concise decision rationale. An improved candidate gets a new version, calculation and independent review. A missed target may trigger replacement or a supported combination. Meeting the target permits continued exploration.

Each investigation stops when useful leads run out, the iteration, time or resource limit is reached, or a material input requires the user. Waiting releases capacity. The next investigation draws from the backlog.

### Verification and disagreements

Preserve each reviewer's verdict against the exact claim and version. Aggregate required checks explicitly so a later approval cannot erase prior dissent. The author of a result cannot supply its independent review.

| Level                    | Evidence required                                                                                                                                               |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exploratory              | A hypothesis, lead or proposed action.                                                                                                                          |
| Simulated                | Reproducible calculations with labelled assumptions.                                                                                                            |
| Independently checked    | Exact-source and arithmetic review and applicable domain checks.                                                                                                |
| Scientifically qualified | A current, separately supplied human expert decision for the exact method, inputs, population and intended use.                                                 |
| Empirically evaluated    | External evaluation evidence tied to the protocol, delivery, deviations and outcome. Show its actual finding, including null, negative or inconclusive results. |

Display the underlying statuses separately. Require at least independent checks and current evidence for a provisional leader. Restrict hypotheses and illustrative assumptions to the exploratory and simulation views. A method requiring a qualified human decision retains that prerequisite. Apply all existing eligibility checks to the original inputs, including expiry and withdrawal. Synthetic comparisons stay in their own view. Determining an achieved effect requires the existing evaluation and qualification checks. Keep simulated, delivered and evaluated states distinct. Preserve current World Model acceptance rules.

A substantiated material objection holds the affected claim and dependent recommendations. Advisory comments remain visible. The first material objection starts **one shared two-hour deadline** per investigation. All reviewers share at most **five resolution rounds** within the overall ReAct and resource limits. Record the disputed evidence, assigned reviewer, attempted resolution and verdict. Close earlier if no useful evidence remains.

To clear a hold, require a documented response and a fresh review from the objecting specialty plus independent confirmation by EvidenceCritic against the revised claim. An outstanding material disagreement keeps the hold in place regardless of votes. An unchanged retry, reassignment or a different reviewer alone cannot dismiss it. The Manager can continue with unaffected candidates.

At expiry close the investigation, retain supported findings, dissent and unresolved questions, then move on. Use a wall-clock deadline and check it before scheduling work, on recovery and on resume. A later qualifying trigger creates a linked follow-up. Repeated objections and restarts retain the original deadline.

## Research memory and evidence changes

Give HazeOps a dedicated, searchable library in the same database. Finalisation saves a versioned compact JSON summary for every concluded action, plan, simulation batch or investigation, including failed approaches, unresolved disputes and evidence gaps. Link detailed case results and sources by exact reference. Keep a new version on correction.

| Summary fields | Content                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity       | Project, objective and investigation IDs, version, origin, parent, status and dates.                                                              |
| Search         | Short summary, geography, population, episode, category, endpoint, unit, keywords, intervention and mechanism.                                    |
| Findings       | Baseline version, target, projected result, tested case count, pass count, verification levels, constraints, objections and next evidence needed. |
| Detail         | Pointers to original captures, parameters, method, full simulations, plan, reviews and external evaluations.                                      |

1. Search **before** issuing an external search assignment. Use scoped metadata and exact identifiers, SQLite full-text retrieval and a local embedding index. Combine ranked matches, deduplicate by investigation and surface why each matched. An explicit request for fresh research still schedules the requested lookup.
2. Return short JSON summaries to the agent, then open detailed evidence only for relevant candidates. Proposed starting limits are 30 summaries and five detailed matches per page, with paging and a byte budget. Apply access and execution-mode filters before exposing a match. Store embedding model versions and rebuild stale index entries asynchronously. If embeddings are unavailable, retain exact and text search and display degraded coverage.
3. Recheck original evidence, scope, freshness, method, permission, holds, review and source versions before reuse. A similar case supplies leads. Recalculate for the new geography or population using applicable parameters. Search externally for missing or changed evidence. Preserve the original synthetic or hypothetical labels across reuse.
4. Use [reverse support links](../../../app/tasks/world-store.ts) plus indexed project-to-source references to identify affected results. Match new publications to unresolved questions by topic and applicability. A materially revised source, relevant new evidence, newly applicable method or explicit request can open a follow-up. Deduplicate trigger fingerprints. Unchanged captures leave finished investigations closed.
5. Withdraw stale results from current ranking as soon as their support changes. Retain an explanation and history. Publish a successor only after fresh checks. Make summary writes and indexing work durable in the same transaction as finalisation. The immutable artifacts remain the source for rebuilding indexes.

## Scheduling and Settings

The researcher is opt-in. In live mode, check persistent run state, sample mode, server switches and available permissions at every admission, including manual ticks and retries. Sample, replay and fixture execution use isolated data and simulated time for verification. Keep the existing source refresh service usable independently of autonomous research.

**Manager Workspace → Advanced settings → Autonomous research** stores preferences on the backend. Show effective limits, next due dates and the reason for any override. Validate changes on the server, then apply them at the next scheduling decision. Keep settings snapshots for existing calculations. A changed scientific target, tolerance or case set creates a new assessment revision. Restore defaults changes settings without starting a stopped researcher.

### Research priorities

| Order | Independently optimised category | Initial share |
| ----- | -------------------------------- | ------------: |
| 1     | Mortality                        |           35% |
| 2     | Public health                    |           25% |
| 3     | Financial losses                 |           20% |
| 4     | Social welfare                   |           12% |
| 5     | Productivity                     |            8% |

Allow reordering, editing weights and enabling or disabling categories. Show normalised percentages among enabled categories. Require a positive total for active categories. With all disabled, background discovery is idle. Explicit requests have priority over autonomous work.

Use weighted fair scheduling across eligible background investigations. Proposed accounting unit is charged model calls, with tool and provider quotas enforced separately. Persist accumulated usage and give waiting work a turn. Redistribute unused capacity to ready investigations and prioritise material new evidence, deteriorating plans and high-value unresolved questions. Limit bursts so lower-weight categories progress. Avoid a duplicate job when a user requests work already underway.

### Adjustable research cadence

| Activity               | Minimum | Normal | Maximum |
| ---------------------- | ------: | -----: | ------: |
| News                   |   2 min | 10 min |     1 h |
| Scientific literature  |  30 min |    6 h |    24 h |
| Intervention discovery |  15 min |    2 h |    12 h |
| Plan reassessment      |  30 min |   24 h |    72 h |

Default to adaptive scheduling. Shorten intervals with relevant changes and promising leads. Lengthen them after repeated unchanged results or failures. Clamp to operator bounds and source restrictions, honour provider backoff and record the decision. Numerical datasets follow their publication cadence. A validated relevant change can wake reassessment immediately. A low-resource idle check defaults to 30 minutes and must respect earlier scheduled work.

| Additional setting             | Starting behaviour                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Simultaneous investigations    | 2, subject to the shared runtime limits.                                                                    |
| ReAct iterations               | Up to 10 per investigation, with the five objection rounds counted within that limit.                       |
| Objection resolution           | Two hours shared, five rounds, early close on no progress, automatic follow-up when evidence changes.       |
| Target and tolerance           | At least 10% reduction, 100 cases, at most 10% misses. Accept stricter targets.                             |
| Research automation            | Enable evidence-triggered reassessment, uncertainty investigation and retention of both leaders by default. |
| Daily model and search budgets | Configurable finite caps. Show charged, reserved and available amounts and the next reset.                  |

Before starting unattended work, show the configured daily limits. As an engineering default, pool one standard investigation's configured model and tool allowance per enabled category per day. Count external searches against tool usage and a configurable search ceiling, initially capped at the pooled tool allowance. A lower provider or runtime limit wins. Reset daily accounting at midnight in Asia/Kuala_Lumpur. Track outstanding reservations across the reset. Reserve actual task maxima and settle usage once. Defer unaffordable background tasks until capacity returns. If the daily limit is smaller than one admission, display the minimum or offer an eligible smaller task. Stop blocks all new unattended work.

## Delivery sequence and proof

Use the existing task service throughout. Each phase adds a working path and a regression check. The following phases describe the selected order. Implementation tasks follow design approval.

| Phase | Deliverable                 | Proof required                                                                                                                                                                                                                                |
| ----: | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|     1 | Historical appraisal        | A scoped request produces published and independently calculated baseline routes with reconstructable inputs. Test incompatible and missing evidence.                                                                                         |
|     2 | Intervention discovery      | A candidate is proposed from sources without an uploaded action. Check missing uptake, a different population, an unsupported combination and an open-ended category.                                                                         |
|     3 | Simulation and optimisation | Reconstruct a 100-case batch. Check 10% equality, just below, 90 versus 89 passes, unresolved cases, zero baseline, ties and two different leaders.                                                                                           |
|     4 | Multidisciplinary review    | Run specialised assignments under the slot limit. Reject self-review, stale evidence and attempts to grant expert status by model agreement.                                                                                                  |
|     5 | ReAct and dispute handling  | Revise a rejected proposal, check the new version, expire several objections under one deadline and continue unrelated work.                                                                                                                  |
|     6 | Memory                      | Reuse a prior action, retrieve a paraphrased match, revalidate changed evidence, test duplicate follow-ups and rebuild the index. Benchmark on 10,000 synthetic summaries and record retrieval quality, latency, memory and model input size. |
|     7 | Continuous local researcher | Exercise priority, borrowing, backoff, budgets, idle work, duplicate ticks, restart recovery and Stop during execution, between tasks and during remote waits.                                                                                |
|     8 | Dashboard and controls      | Start from chat, follow progress, edit priorities and cadence, reopen a reviewed comparison, stop and restart the backend. Confirm settings persist and stopped work stays stopped.                                                           |
|     9 | Historical validation       | Replay the physical, monetary and intervention examples. Separately verify a real matched Malaysian episode, an independent calculation and a genuine source change through reassessment. Report any unmet live gates.                        |
|    10 | Prospective planning        | Introduce explicit forecast inputs, horizon, forecast vintage and validation against held-out periods. Apply the same comparison and review rules to matched future conditions.                                                               |

### Release checks

- **Local preview** requires the relevant phase checks, successful recovery and isolation, and a reproducible synthetic end-to-end trace. Allow live evidence collection and gap reports with explicit coverage. Enable each numerical method only for scopes with its reference checks and required reviews in place.
- **Validated historical workflow** requires the phase 9 real-world evidence, a reviewed matched baseline and intervention, and a genuine upstream update. Keep this milestone open while any are unavailable. **Prospective planning** follows that milestone and requires its own forecast validation.
- Exercise the complete chat-to-preview path with no operator-prepared scenario file. A traceable gap is a valid response to inadequate evidence. A successful quantitative reference case must also demonstrate a supported numerical result, even if it falls short of 10%.
- Re-run existing task, appraisal, reduction preview, programme and evaluation checks, backend and frontend type checks, tests and builds. Verify manual v1 imports, previous saved task URLs, role permissions, original review records and chat progress after migration.
- Use a controllable clock, fault injection and isolated state for automated checks. Include a crash between reservation and dispatch, duplicate receipts, restart during a dispute, revoked evidence, concurrent control attempts and a delayed result after Stop.
- Record live evidence separately from synthetic tests. The [existing source report](../../reports/damage-evidence-web-search-implementation-report-2026-10-27.md) identifies unresolved historical evidence and qualification needs. A simulation result alone cannot establish field impact.

### Choices left to the implementer

Choose internal table and tool names, retrieval ranking implementation, local embedding model, task batch sizes within measured limits and UI component layout. Record the selected method publications and reference cases for review before enabling each quantitative pathway. Any change to the agreed thresholds, priority order, autonomous authority or scientific qualification rules returns to the operator for a decision.
