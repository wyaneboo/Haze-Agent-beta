# How Haze agents work together on a research question

The **Manager** chooses a plan and decides what to report. The **task runtime** gives each specialist a specific assignment, passes along the evidence it needs and records the result. **HazeOps** collects originals, **DamageAccountant** builds a calculation, **WorkerShield** prepares possible actions and **EvidenceCritic** checks the work. These are five roles. One role can carry out several assignments, and many assignments run without calling a language model.

Consider this request in Manager chat.

> @task How could Malaysia have reduced health losses from haze in 2015 by at least 10%?

The [recorded run from 21 December 2026](../reports/malaysia-openai-chat-2026-12-21.json) used **four GPT-6 Luna calls, five tool calls and zero searches**. It read local copies of five originals. The Manager chose `apply_plan`, `wait`, `inspect` and `finalize`. The background scheduler stayed stopped throughout the one-off investigation.

## What starts the work

- **One question in chat.** [The chat handler](../../app/tasks/runtime.ts) recognizes `@task` in the current message and extracts the objective and any attached references. This step uses code. Ordinary chat can answer or look things up. A reply addressed to an open question updates that task. The [research coordinator](../../app/capabilities/research/coordinator.ts) checks for an eligible historical question and permission to use public evidence. Multiple outcomes or missing historical scope can trigger clarification. A source restriction rules out online research. Other tracked tasks go through normal task admission.
- **One question through the API.** `POST /api/research/objectives` calls the same investigation service with a question, optional category and optional evidence references. A plain `POST /api/tasks` request with only an objective skips the chat routing step. See the [research routes](../../app/capabilities/research/index.ts) and [intent and permission checks](../../app/capabilities/research/policy.ts).
- **Recurring research.** **Start Research** enables the backend scheduler. It seeds objectives and checks which work is due while the backend is running. Discovery, literature, news when configured, reassessment, changed evidence and unresolved objections can trigger work. The [scheduler](../../app/capabilities/research/scheduler.ts) considers permissions, category weights, capacity, previous attempts and daily budgets. A user can promote an objective for ongoing work. Pause and Stop affect scheduler-owned tasks. Stop cancels local work and preserves history.

The coordinator is server code. It checks the library for related work, can reuse an identical active task, and otherwise constructs a request under `damage-evidence-research`. The request fixes the question, outcome, target, comparison settings, evidence fingerprint, allowed inputs and deadline. A past result can point to useful originals. The new calculation and review still have to match the current request. See [admission](../../app/capabilities/research/admission.ts) and [evidence reuse](../../app/capabilities/research/library/reuse.ts).

### What survives an interruption

The [coordinator](../../app/capabilities/research/coordinator.ts) stores the scheduler setting separately from individual task status. The following assumes you reopen the same workspace and database.

| Event                                     | What happens next                                                                                                                                                                                                                                            |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Pause Research**                        | The scheduler pauses its queued and running work. **Resume** can continue eligible tasks from saved progress. Deadlines still apply.                                                                                                                         |
| **Stop Research**                         | The scheduler cancels its local work. **Start** makes interrupted ongoing objectives due again. A new attempt can reuse retained evidence and history. It starts with a new run.                                                                             |
| **Graceful server shutdown**              | A running scheduler parks its active tasks and keeps the running setting. While the server is off, no local research runs. On restart, the coordinator checks which parked tasks can resume automatically. A scheduler you paused or stopped stays that way. |
| **Crash or an unresolved remote request** | Saved records survive. The runtime checks receipts and can require an explicit recovery decision to avoid charging for the same operation twice. A manually paused task still needs its own Resume.                                                          |

## How the Manager talks to each specialist

The [Manager graph](../../app/agents/manager/graph.ts) and the [specialist graphs](../../app/orchestration/specialist-graph.ts) run separately. This diagram shows the usual research plan. Arrows between specialists mean that the runtime supplies the prior work as an input. The Manager can see progress at each stage.

```mermaid
flowchart TD
    Q["Tracked question or due objective"] --> C["ResearchCoordinator"]
    C --> M["Manager"]
    M -->|apply_plan| R["Task runtime"]
    R --> H["HazeOps · scope and originals"]
    H -->|evidence and gaps| A["DamageAccountant · calculation"]
    A -->|calculation and evidence| W["WorkerShield · proposals"]
    W -->|when needed| D["EvidenceCritic · discipline checks"]
    D -->|review records| V["EvidenceCritic · final check"]
    W -->|proposals, calculation and evidence| V
    V -->|assessment| R
    R -->|events, summaries and references| M
    M -->|finalize| F["Checked answer and investigation record"]
```

### One decision can start the whole plan

The [Manager instructions](../../app/agents/manager/instructions.ts) and [context builder](../../app/agents/manager/context.ts) give the model the objective, corrections, permitted actions, remaining resources, assignment status, new events, reviews and a bounded view of the available artifacts. The model proposes one structured decision. Here is an illustrative `action` field from a planning decision.

```json
{
  "type": "apply_plan",
  "template": "plan:damage-evidence-research",
  "reason": "Check the 2015 Malaysian health valuation against the published restoration scenario."
}
```

The full [decision](../../app/contracts/manager.ts) also identifies the run, generation, objective revision, plan revision and event cursor. The runtime checks these fields before acting. It [expands the selected template](../../app/orchestration/manager-plan-policy.ts) into assignments with a definition ID, brief, input, tools and prerequisite IDs. Each assignment has its own ID and revision. Specialists cannot create further assignments.

### What crosses each handoff

The [registered research plan](../../app/capabilities/research/specialists.ts) defines these inputs and outputs. Plan keys such as `account` become assignment IDs at dispatch. Look for the definition ID, such as `research.account`, in the saved task.

| Assignment                                 | What the runtime supplies                                                     | What comes back                                                                                                                                                                                                         |
| ------------------------------------------ | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **HazeOps** · `scope`                      | The question, attached evidence, a bounded public query or a registered study | A scope record, search leads, original captures or explicit gaps, depending on the route                                                                                                                                |
| **HazeOps** · `originals` when needed      | Scope outputs, permitted retrieval tools, remaining steps and deadline        | `damage.evidence.capture` records and a `research.acquisition` log of actions, reasons, results and sources, or `evidence.gap`                                                                                          |
| **DamageAccountant** · `account`           | Exact evidence references, comparison settings, target and any budget         | An unreviewed `research.calculation` with inputs, units, sources, available baseline and comparison details                                                                                                             |
| **WorkerShield** · `propose`               | The same evidence and the calculation                                         | `research.proposals` pointing to that calculation, with applicable actions, responsible parties, costs, prerequisites, adoption, adverse effects and gaps. The list can be empty.                                       |
| **EvidenceCritic** · `check-*` when needed | The same evidence, calculation and exact proposal version                     | One `research.domain-review` for each requested discipline, including reasons for any hold                                                                                                                              |
| **EvidenceCritic** · `review`              | All required inputs and any discipline reviews                                | `research.assessment` linking both drafts, reviewer identity and revision, verification result, calculations, objections and unresolved gaps                                                                            |
| **Manager** · `finalize`                   | Current products, source references, review coverage and remaining gaps       | A decision selecting supported work and sources, with uncertainty and unfinished work. The [research renderer](../../app/capabilities/research/final-answer.ts) verifies those links and formats the published figures. |

For example, WorkerShield reopens the sources and reproduces the calculation before saving proposals. EvidenceCritic compares **both** drafts with what it reconstructs. A different calculation, missing review or stale reference prevents that version from passing. The [draft definitions](../../app/capabilities/research/assessment/draft.ts) and [specialist tests](../../tests/unit/research-specialists.test.ts) show these checks.

### What counts as a message

1. **An assignment** tells a specialist what to do. The [task store](../../app/tasks/store.ts) waits for usable completed dependencies, then adds their output references to the assignment's inputs. Each reference contains `id`, `version` and `sha256`. A short handle such as `ref:3` only means something within the [current reference catalogue](../../app/orchestration/manager-reference-contract.ts).
2. **A result and events** tell the Manager what happened. The runtime saves status, summary, support, uncertainty and output references in `assignment.summary`. Events such as `assignment_started`, `artifact_saved` and `assignment_completed` let the Manager resume from a saved cursor. It can wait, inspect an unread artifact, revise work where allowed or finalize. The next specialist can start as soon as its dependencies are ready.
3. **A peer message** is optional. The research plan above uses dependencies. In workflows that need direct messages, the Manager must grant a purpose-bound channel with `coordinate` for two named assignment revisions. The store allows six messages and 12 KiB total, for up to ten minutes or the remaining run time. A message cannot approve a claim.

## Which steps call a language model

The [runtime](../../app/tasks/runtime.ts) pins model routes for a run. The [Manager decision loop](../../app/agents/manager/decision.ts) calls the model to propose actions in live research. On the GPT-6 Luna route the [model adapter](../../app/adapters/agent-model.ts) sends the role and instructions as a system message and the serialized context as a user message to OpenAI Chat Completions. Even with local publications and zero web searches, the question and evidence summaries can reach OpenAI.

A configured model for a specialist role only matters when its assignment takes the model branch. The specialist graph runs a registered `execute` function when available.

- **Registered studies.** HazeOps uses [`research.peatland`](../../app/capabilities/research/assessment/peatland.ts) or [`research.ambient`](../../app/capabilities/research/assessment/ambient.ts) to open specified originals directly. These branches skip broad discovery.
- **Open discovery.** [`research.literature` and `research.acquire`](../../app/capabilities/research/assessment/originals.ts) use code to run the approved Europe PMC query or retrieve originals and reassess coverage. The alternative [`damage-evidence-research.discover`](../../app/capabilities/damage-evidence-research/index.ts) uses the [HazeOps prompt](../../app/agents/hazeops/index.ts). Its model receives the brief, input, references, tool descriptions and action history. A successful sequence can be `tool` → `save_tool_result` → `finish`. The runtime saves the actual tool result. Search snippets can suggest what to read next. Numerical claims need original evidence.
- **Calculation, proposals and review.** The research definitions run [assessment code](../../app/capabilities/research/assessment.ts). [Screening](../../app/capabilities/research/assessment/screening.ts) selects checks for a reported result. A full [intervention panel](../../app/capabilities/research/assessment/panel.ts) checks environment, statistics, economics, operations, behaviour and red-team concerns, plus epidemiology for mortality and public health. Each is an EvidenceCritic assignment. A material objection holds the candidate regardless of how many other checks pass.

## Walkthrough of an unattended workdays investigation

The 23 December 2026 productivity run asked for a historical Malaysian haze episode and a comparison of interventions. The [scheduler](../../app/capabilities/research/scheduler.ts) supplied that broad question. The Manager had to find an episode before it could report a year-specific result. The saved run had **three GPT-6 Luna calls**, all by the Manager, and **one external search**, by HazeOps. Each completed specialist step also wrote an `assignment.summary`.

| Step                            | Input                                                           | Observed output                                                                                        |
| ------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Manager call 1                  | Question, permissions and registered plans                      | `apply_plan` for `damage-evidence-research`                                                            |
| HazeOps · `research.literature` | A public query about Malaysia, haze, workdays and interventions | `websearch.capture` with zero Europe PMC results                                                       |
| HazeOps · `research.acquire`    | The capture and summary                                         | `evidence.gap` because there were no original documents to open                                        |
| DamageAccountant                | Capture, gap and summaries                                      | `research.calculation` with `baseline: null` and unit `workdays`                                       |
| WorkerShield                    | Prior outputs and calculation                                   | `research.proposals` with an empty proposal list                                                       |
| EvidenceCritic                  | Prior outputs and proposals                                     | `research.assessment` with `verified: false`, status `gap` and seven outstanding evidence requirements |
| Manager calls 2 and 3           | Returned references and inspection results                      | `inspect`, followed by an invalid `world.lookup` request                                               |

The earlier runtime accepted the outer decision and failed when the tool checked its input. A corrected Manager can use the following action to examine an **unread** task artifact when the current catalogue supplies that handle.

```json
{ "type": "inspect", "artifacts": ["ref:1"] }
```

A [World Model lookup](../../app/contracts/world-services.ts) instead filters records in the workspace. A valid example is

```json
{
  "type": "lookup",
  "tool": "world.lookup",
  "input": { "artifact_kind": "research.calculation", "limit": 2 }
}
```

The runtime now returns field-level feedback for an invalid lookup before it records the action or spends a tool call. The Manager can submit a corrected decision or conclude that the study evidence is insufficient. A valid request can still return no matches. The original failed run stays in history.

## Where the six damage-reduction steps fit

1. **Appraise the baseline.** DamageAccountant needs a matched population, outcome, period, unit and evidence for damage under usual management. A missing baseline stays unknown.
2. **Propose interventions.** WorkerShield records options the evidence supports, including feasibility and adoption assumptions. The current research plan can return an empty list.
3. **Find effectiveness evidence.** HazeOps normally searches before the calculation and proposal. A new investigation can pursue gaps. A proposal does not automatically trigger a separate literature search for every intervention.
4. **Calculate remaining damage.** When the baseline and avoided damage are comparable, remaining damage equals baseline minus avoided damage. Some studies instead provide paired damage estimates directly.
5. **Check the target.** For a positive baseline, the reduction percentage is `100 × (baseline − remaining) / baseline`. For example, a hypothetical reduction from 1,000 to 900 lost workdays meets a 10% point target exactly. A missing baseline cannot produce a percentage. The review and sensitivity checks still matter.
6. **Evaluate implementation.** This needs a separate programme with a registered comparison, delivery records, observed outcomes and a credible external evaluation. Haze can [check submitted evaluation records](../../app/capabilities/damage-reduction-programmes/evaluation-methods.ts) and track review and qualification. The research scheduler cannot observe field outcomes by itself. See the [programme evidence requirements](../architecture/damage-reduction/damage-reduction-reference.md).

## How to interpret the result

In the recorded Malaysia run, HazeOps checked the study, supplement, journal peer review, thesis and population release. The [2015 method](../../app/capabilities/research/assessment/peatland.ts) uses a transcribed national baseline and a measured segment of Figure 5. The population series affects only the per-resident values. The arithmetic is approximately **USD 1.30 billion minus USD 980 million**, or **USD 320 million avoided** in modeled health losses. Dividing by the baseline gives **24.6%**. The estimate clears the 10% target, yet the record has `qualified: false`. The reported range tests only chart precision. Uncertainty across paired scenarios and independent expert assessment remain open.

For a [scored intervention](../../app/capabilities/research/assessment/candidates.ts), the participant method multiplies baseline damage by reach, uptake and participant effectiveness. A population-wide effect already includes participation. The default 100 shared cases test sensitivity to operational conditions. They carry no probability weights. The [comparison code](../../app/capabilities/research/assessment/exact.ts) requires all cases to resolve and allows at most 10% misses by default for robustness. The largest central reduction and the best worst-case outcome can belong to different actions.

**A completed task can report an evidence gap.** Read the assessment separately. `gap` can include a conditional published comparison without a rankable intervention. `held` records an unresolved blocker. `shortfall` means an eligible option fell short and none met the target. `provisional` means at least one eligible option met the central target. None grants scientific qualification or field authority.

## What happens when work stalls

### Running the next scheduled check early

When **Autonomous research** shows **Running** with zero active and zero queued, look beside **Next check** for the category and time. Choose **Run next investigation now** to bring that check forward. It uses the usual budget and permissions, keeps the objective's history and leaves other scheduled checks in place. After the investigation, normal scheduling continues.

The button appears only when the scheduler is idle and the next check can run early. A provider delay, unresolved call or insufficient budget can keep it hidden. If the schedule changes before you click, refresh to see the updated check.

### Moving past an idle Manager

Under **Autonomous research**, look for **Waiting · No pending operations** beside a scheduled task. An expanded investigation also links to **Review wait reason and skip option**. Read the Manager's reason, then choose **Skip to next scheduled task** to end this attempt. The attempt is recorded as cancelled and its evidence stays in history. It cannot become the current reviewed result. The research objective stays on the schedule.

The scheduler checks for the next eligible task immediately. Future work keeps its due time and remains subject to the usual permissions, capacity and budget. Skipping requires a click. A waiting task with an open question, unfinished specialist work or an unresolved call has no skip option. If work arrives after the page loads, the server rejects the stale request.

### Diagnosing a stalled investigation

First check whether the investigation has an [execution failure](../../app/contracts/research-failure.ts). A failed lookup and a successful lookup that found no matching evidence call for different responses.

- **Missing evidence.** A one-off Manager can ask for a specific missing input. Scheduled research must report the gap. For example, a missing local participation estimate can lead to a [linked survey search](../../app/capabilities/research/resolution.ts). A new lead still needs review. Linked attempts preserve the original objections, elapsed time and rounds. The [defaults](../../app/capabilities/research/policy.ts) allow ten investigation iterations, five objection rounds and 120 minutes from the first material objection.
- **Invalid lookup.** `inspect` reads an existing task artifact. `lookup` runs a granted read-only tool with its own input schema. For example, the [Manager tests](../../tests/unit/manager-runtime.test.ts) show that sending `artifacts` and `purpose` to `world.lookup` triggers `invalid_lookup_input` before a tool attempt. The Manager can correct the query using `artifact_kind` and `limit`. A tool that actually runs and fails consumes an attempt.
- **Invalid model output.** The Manager can request up to two corrected decisions for distinct validation issues. A repeated issue stops correction. A model-driven specialist also has at most two corrections within its turn limit. Rejected replies consume budget and cannot dispatch actions. These correction rules apply to received replies.
- **Transport failure.** A dispatched call whose outcome is unknown remains charged. Recovery requires an explicit resume or authorized replacement as applicable. Stop cannot confirm remote cancellation. [Scheduled provider failures](../../app/capabilities/research/provider-wait.ts) can delay new work on that route for one minute, doubling up to 30 minutes or longer when the provider specifies a later retry.
- **Budget or deadline.** The [default investigation limits](../../app/tasks/runtime.ts) are 300 seconds, 40 model calls, 40 tool attempts, 16 assignments and 64 artifacts. These apply to a run across assignments and retries. The scheduler also reserves daily model, tool and search capacity for its own tasks. It allows up to two searches per scheduled investigation. Daily accounting resets at midnight in Malaysia. Check the admitted task and research status for effective limits.

## How to trace a run

An **objective** is the question. An **investigation** records one attempt and links to its **task** and **run**. An **assignment** identifies one piece of work within that run. SQLite stores the [execution records](../../app/tasks/store.ts), [research history](../../app/capabilities/research/repository.ts) and [library index](../../app/capabilities/research/library/schema.ts). LangGraph keeps separate execution checkpoints. [Finalization](../../app/capabilities/research/finalise.ts) rechecks the evidence and review before marking an investigation current. A replacement can leave earlier results readable as history.

Start from **Research library** or use the [task API](../../app/tasks/http.ts) and [research API](../../app/capabilities/research/index.ts). Substitute IDs from the same workspace.

| What you want to check                                    | Read                                                                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Scheduler state, model settings and budget                | `GET /api/research/status`                                                                                       |
| Task status, current run, assignments and selected result | `GET /api/tasks/{task_id}`                                                                                       |
| Ordered progress since a cursor                           | `GET /api/tasks/{task_id}/events?after=0`                                                                        |
| Manager decisions, tool activity and handoffs             | `GET /api/tasks/{task_id}/runs/{run_id}/trace`                                                                   |
| An exact source, calculation, proposal or review          | `GET /api/artifacts/{artifact_id}`                                                                               |
| The objective associated with a task                      | `GET /api/research/objectives?task_id={task_id}`                                                                 |
| The matching attempt and its assessment                   | `GET /api/research/objectives/{objective_id}/history` then `GET /api/research/investigations/{investigation_id}` |

For a surprising number, open the `research.assessment` artifact. Follow `content.calculation` to the exact `research.calculation` artifact, then check its `content.input.evidence` references against the originals. For a missing recommendation, inspect the gaps, unresolved objections and review status. The [coordinator tests](../../tests/unit/research-coordinator.test.ts), [retrieval tests](../../tests/unit/research-acquisition.test.ts), [2015 workflow tests](../../tests/unit/research-peatland-workflow.test.ts) and [provider recovery tests](../../tests/unit/research-provider-wait.test.ts) cover these paths.
