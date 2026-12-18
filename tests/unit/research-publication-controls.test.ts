import { expect, it } from 'vitest';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { malaysia2015Question } from '../../app/capabilities/research/assessment/peatland.js';
import {
  objectiveFor,
  ordered,
} from '../../app/capabilities/research/scheduler.js';
import { setup } from './helpers/research-reuse.js';

const folder = process.env.HAZE_MY_2015_DIRECTORY;
async function start() {
  const ctx = await setup('live', 0, false, [], {
    HAZE_MY_2015_DIRECTORY: folder ?? 'configured',
  });
  const { service, repo, runtime } = ctx;
  const { settings } = repo.state();
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((row) => ({
        ...row,
        enabled: row.id === 'public_health',
      })),
      concurrency: 1,
      daily: { model_calls: 500, tool_calls: 500, searches: 150 },
    });
    service.control(repo, 2, 'start');
    for (const o of repo.ongoing()) {
      if (o.question === malaysia2015Question) continue;
      o.next_due = new Date(Date.now() + 3600000).toISOString();
      repo.saveObjective(o);
    }
  });
  const parent = repo
    .ongoing()
    .find((o) => o.question === malaysia2015Question)!;
  function revoke() {
    const task = runtime.store.read(
      repo.objective(parent.id).task_id!,
      identity,
    );
    runtime.control(
      task.id,
      {
        schema_version: 'haze.task.control.v3',
        action: 'revoke',
        expected_generation: task.generation,
        expected_run_id: task.current_run_id,
        expected_state_revision: task.state_revision,
        expected_objective_revision: task.objective_revision,
        revoked_tools: ['haze-web-search'],
      },
      'revoke-publication',
    );
  }
  const followUp = () =>
    repo.ongoing().find((o) => o.literatureFor === parent.id);
  async function waitForFollowUp() {
    await expect
      .poll(
        () => {
          service.tick(identity);
          return followUp()?.task_id;
        },
        { timeout: 30000, interval: 100 },
      )
      .toBeTruthy();
    return followUp()!;
  }
  return { ...ctx, parent, revoke, waitForFollowUp };
}

it('does not run a retained literature objective without a current published comparison', async () => {
  const { parent, repo } = await start();
  const child = objectiveFor(
    'Check independent evidence on uncertainty and feasibility for peatland restoration. ' +
      malaysia2015Question,
    'public_health',
    Date.now(),
    'autonomous',
  );
  child.literatureFor = parent.id;
  repo.saveObjective(child);
  expect(ordered(repo, repo.state().settings).map((o) => o.id)).not.toContain(
    child.id,
  );
});

it.runIf(folder)(
  'prevents a paused follow-up from resuming or refreshing after the parent permission is revoked',
  async () => {
    const { service, repo, runtime, revoke, waitForFollowUp } = await start();
    const child = await waitForFollowUp();
    runtime.store.transaction(() => service.control(repo, 3, 'pause'));
    expect(runtime.store.read(child.task_id!, identity).status).toBe('paused');
    revoke();
    expect(runtime.store.read(child.task_id!, identity).status).toBe(
      'cancelled',
    );
    runtime.store.transaction(() => service.control(repo, 4, 'resume'));
    expect(service.allowRefresh(identity, child.task_id!)).toBe(false);
    expect(runtime.store.read(child.task_id!, identity).status).toBe(
      'cancelled',
    );
    expect(repo.open()).toHaveLength(0);
  },
  45000,
);

it.runIf(folder)(
  'retains an earlier review across a new valid parent version but refuses to publish a later result after revocation',
  async () => {
    const { service, repo, runtime, parent, revoke, waitForFollowUp } =
      await start();
    const child = await waitForFollowUp();
    const firstParent = repo.currentForObjective(parent.id)[0]!;
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.currentForObjective(child.id).length;
        },
        { timeout: 20000 },
      )
      .toBe(1);
    const firstChild = repo.currentForObjective(child.id)[0]!;
    repo.saveObjective({
      ...repo.objective(parent.id),
      next_due: new Date(0).toISOString(),
    });
    await expect
      .poll(
        () => {
          service.tick(identity);
          return (
            repo.currentForObjective(parent.id)[0]?.id !== firstParent.id &&
            repo.currentForObjective(parent.id).length === 1
          );
        },
        { timeout: 30000 },
      )
      .toBe(true);
    repo.saveObjective({
      ...repo.objective(child.id),
      next_due: new Date(0).toISOString(),
    });
    service.tick(identity);
    const successor = repo.objective(child.id);
    expect(successor.investigation_id).not.toBe(firstChild.id);
    // Complete the task without letting the scheduler settle its publication yet.
    await expect
      .poll(() => runtime.store.read(successor.task_id!, identity).status, {
        timeout: 20000,
      })
      .toBe('completed');
    revoke();
    service.tick(identity);
    const late = repo.attempt(successor.investigation_id!);
    expect(late.status).toBe('superseded');
    expect(late.charged.searches).toBe(1);
    expect(service.library.isCurrent(repo.scope, late.id)).toBe(false);
    expect(repo.currentForObjective(child.id).map((r) => r.id)).toEqual([
      firstChild.id,
    ]);
  },
  100000,
);
