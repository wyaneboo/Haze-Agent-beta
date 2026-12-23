# Run next investigation now

The Autonomous research dashboard should let an operator bring the next scheduled check forward while the scheduler is running and idle. The control applies to one check. The existing Manager wait control continues to handle a stalled investigation.

## Scheduler and HTTP contract

- [x] In `tests/unit/research-coordinator.test.ts`, exercise the status and mutation routes against the fixture scheduler. Verify chronological selection, one admission, preserved history and other due times, duplicate requests and stale selections.
- [x] In `app/contracts/research.ts` and `app/contracts/research-preview.ts`, describe the optional `run_next` target and the strict versioned request. Include the objective ID, revision and scheduled time so a stale page cannot advance another objective.
- [x] In `app/capabilities/research/coordinator.ts`, use the earliest future time with scheduler priority breaking ties. Withhold the action when work is open or due, during provider or admission delays and when the target lacks budget or permission. Verify these cases with fixture tests.
- [x] In `app/capabilities/research/index.ts`, route `POST /api/research/run-next` through the existing receipt transaction. Revalidate the target, move one check to now and wake the normal scheduler after commit.

## Dashboard and verification

- [x] In `frontend/src/features/manager/ResearchDashboard.test.tsx`, cover the idle control, hidden and busy states, and request payload. Implement the control in `ResearchDashboard.tsx` and the request in `research-api.ts` alongside the other research controls.
- [x] Document when to use the button in `docs/orchestration/research-agent-communication.md`. Verify both test suites and builds without starting live research.
