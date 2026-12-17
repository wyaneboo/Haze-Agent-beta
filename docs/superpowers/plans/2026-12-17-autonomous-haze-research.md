# Autonomous haze research implementation plan

Implement the [historical research design](../specs/2026-12-17-autonomous-haze-research-design.md) in the local application. Use Superpowers and test each boundary with controlled evidence and clocks.

## Global Constraints

Use the TypeScript task runtime, its SQLite owner and scoped server identity (principal, workspace, mode). Only Start enables unattended research. Maintain strict separation of simulations, live evidence, human qualification and operational authority. Do not loosen existing v1 workflows. Use codebase-memory-mcp first for discovery on project C-Users-ASUS-Desktop-Cracks-GenAI-works-Hackathon-old. Use the phase proofs in the design as test requirements.

## Review Focus

- Never count missing cases as passes or round before testing the target.
- A late completion cannot outlive a stop or stale source.
- Scope joins must isolate identically named projects in separate workspaces and modes.
- A stale settings form must leave the effective policy intact.
- A synthetic result must never become a live claim.

### Task 1: Historical assessment and independent replay

- [ ] Test phases 1 to 5 in tests/unit/research-assessment.test.ts with Vitest. Include exact 10%, 90 vs 89 passes, holds and shared deadlines.
- [ ] Build app/capabilities/research/assessment.ts and supporting modules. Export assessResearch(input) for an immutable comparison and a scoped synthetic reference exercise. Return gaps for unsupported live methods. Include sources, methodological checks, proposals, independent reconstruction, reviewer and resolution history.
- [ ] Verify with npm test -- tests/unit/research-assessment.test.ts and check reference cases.

### Task 2: Research library

- [ ] Write tests/unit/research-library.test.ts for isolation, paraphrases, stale sources and deduplication.
- [ ] Implement ResearchLibrary in app/capabilities/research/library.ts and supporting files. Use node:sqlite DatabaseSync. Store versioned searchable summaries and indexed exact dependencies, combining local embeddings with FTS and bounded paging. Support transactional finalisation and asynchronous rebuilding.
- [ ] Run npm test -- tests/unit/research-library.test.ts and benchmark 10,000 synthetic summaries with recorded results.

### Task 3: Manager dashboard

- [ ] Add frontend research tests covering controls, settings, tracked tasks, historical results and stale forms.
- [ ] Implement phase 8 in frontend/src/features/manager and the preview UI. Use /api/research and existing task URLs. Preserve normal chat and other previews.
- [ ] Verify with npm run frontend:check.

### Task 4: Durable scheduling, task and chat integration

- [ ] Test tests/unit/research-coordinator.test.ts against real SQLite and the runtime host. Catch duplicate admission, pause, stop, recovery and budget overflow.
- [ ] Implement app/capabilities/research/index.ts, coordinator, contracts and repository. Register via app/composition.ts and attach shutdown at app/tasks/http.ts. Bind specific chat tasks to one-off investigations. Provide scoped HTTP views, controls and background scheduling. Use the assessment and library from tasks 1 and 2 with the dashboard contract for task 3.
- [ ] Verify with npm test -- tests/unit/research-coordinator.test.ts and exercise the HTTP boundary.

### Task 5: Release checks

- [ ] Run npm run typecheck, npm test, npm run frontend:check and npm run test:integration. Check the synthetic trace and prior workflows.
- [ ] Record phase 9 historical evidence, unresolved gates, implementation limits and measured results in docs/reports. Only proceed to phase 10 after verified historical evidence and human review.
