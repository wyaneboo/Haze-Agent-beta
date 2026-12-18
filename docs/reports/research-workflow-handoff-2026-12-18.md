# Autonomous research workflow handoff

18 December 2026 · Local research preview · Work paused after 12h 55m 38s

The local research team can take a question from Manager, investigate historical evidence, propose actions, compare scenarios and save a damage preview. The user can start with a question alone. The system still needs stronger checks on recommendations, scientific validation of the Malaysian case and support for future scenarios.

**Resume with feasibility verification.** The research scheduler and both long-running trials were stopped. Leave them stopped until the operator requests a restart. The operator excluded tests that require waiting hours for a deadline. Continuous 24-hour reliability remains unverified.

## What works locally

| Capability | Status at handoff |
| --- | --- |
| Manager chat to damage preview | A tracked question reached appraisal, comparison, JSON export and library retrieval without a user-prepared scenario file or a real-world intervention. |
| Action discovery and literature search | The researcher can find papers, open originals and propose actions. Live news needs a separately configured provider. |
| ReAct loop | The researcher checks evidence, revises proposals and reassesses them before finalising an action. |
| Damage comparison | The preview compares baseline losses with estimated losses under an intervention and shows gaps when evidence is insufficient. |
| Selection and uncertainty | The minimum target is 10%. Users can request a higher target and adjust uncertainty settings. The preview identifies the largest eligible reduction and the most robust qualifying option separately. |
| Specialist review | Automated specialists review proposals. The default objection deadline is two hours. The team can record unresolved objections, conclude the project and move on. |
| Scheduling and controls | Adaptive scheduling and priorities are adjustable in Settings. Start, Pause, Resume and Stop are available. Unattended work requires the computer to stay awake and the backend to keep running. |
| Research memory | The separate library stores investigations, actions, plans and simulations. Researchers can search summaries and retrieve detailed JSON. Reuse of unfamiliar proposals and conflicting evidence needs improvement. |
| Local model | Scheduled research and one-off `@task` research use local Qwen 2.5 1.5B in the port 5176 workspace. Public searches use the network. Ordinary chat uses the configured NVIDIA service. |

Default research priorities, in order, are mortality, public health, financial losses, social welfare and productivity.

## Engineering work remaining

These are findings from the code review. Confirm them with focused regression tests when work resumes.

| Priority | Work | Completion check |
| --- | --- | --- |
| 1 | Verify operational feasibility before ranking. | An action with zero capacity, denied approval, a missing dependency or a start date after the episode cannot lead either ranking. A feasible alternative remains eligible. |
| 2 | Enforce the requested target and budget consistently. | Equivalent number formats such as `30%` and `３０％` produce the same constraints. A request for over 20% excludes exactly 20%. Ambiguous limits trigger clarification. |
| 3 | Strengthen combined intervention checks. | Capitalisation of the joint action category cannot bypass checks. Combined effects require evidence for overlap and remaining damage under the combined actions. |
| 4 | Retain unfamiliar proposals and conflicting findings in memory. | A later investigation can retrieve the Klang staggered-shifts proposal, the study reporting no benefit and the paid-breaks alternative. The researcher rechecks the evidence before ranking any option. |

## Phase 9 — Historical validation

The six original PDFs in the supplied Malaysia 2015 haze evidence folder were inspected. `python verify.py --check-pdfs` passed. The peatland restoration comparison produced these approximate historical estimates.

| Measure | Modelled estimate |
| --- | ---: |
| Baseline health losses | US$1.30 billion |
| Health losses under the intervention | US$980 million |
| Avoided health losses | US$320 million |
| **Damage reduction** | **24.6%** |

**The result remains conditional.** It exceeds the 10% threshold, but no action qualified for recommendation. The estimate describes a modelled historical scenario. It does not establish observed field impact.

Three requirements remain open for this case.

1. Obtain an independent qualified expert's assessment of the method and its applicability to the Malaysian episode and intervention.
2. Obtain paired uncertainty estimates that account for how baseline and intervention losses vary together.
3. Demonstrate automatic reassessment using a genuine revision to a source that affects the national loss calculation. The available population revision changed only the per-resident figure.

## Phase 10 — Future scenario planning

After historical validation, add forecast inputs, record when each forecast was issued and define the planning horizon. Compare preventive actions against the same forecast conditions, apply the review and ranking rules, and validate results against periods held out of development.

## Where to resume

- [Agreed workflow and release criteria](../superpowers/specs/2026-12-17-autonomous-haze-research-design.md)
- [Local setup, controls and verification history](research-workflow-verification.md)
- [Malaysia 2015 historical replay](malaysia-2015-peatland-replay.md)
- [Saved application replay and review packet](../../output/research/Malaysia_Haze_2015/README.md)
- [Manager workspace](http://127.0.0.1:5176/manager) when the local server is running
