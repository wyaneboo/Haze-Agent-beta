import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';

async function episode() {
  const { runtime, service, repo, registry, directory, searches } = await setup(
    'live',
    0,
    true,
  );
  let reported = 120;
  let reads = 0;
  const reader = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: join(directory, 'damage-evidence'),
    resolveArtifact: (r, c) => runtime.store.artifact(r.id, c.identity, r),
    fetch: () => {
      reads++;
      return Promise.resolve(
        new Response(
          '<html><body><p>The 2015 haze episode was estimated to have resulted in an excess of ' +
            reported +
            ' deaths in Malaysia [7].</p></body></html>',
          { headers: { 'content-type': 'text/html' } },
        ),
      );
    },
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  registry.tools.set(reader.id, reader);
  runtime.store.transaction(() => {
    const { settings } = repo.state();
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((row) => ({
        ...row,
        enabled: row.id === 'mortality',
      })),
      daily: { model_calls: 500, tool_calls: 500, searches: 20 },
      concurrency: 1,
    });
    service.control(repo, 2, 'start');
  });
  const parentId = repo.ongoing()[0]!.id;
  async function finish(taskId: string) {
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(taskId)?.finished_at;
        },
        { timeout: 25000, interval: 100 },
      )
      .toBeTruthy();
    const item = repo.byTask(taskId)!;
    expect(item.current, JSON.stringify(item.gaps)).toBe(true);
    return item;
  }
  async function publish(count: number) {
    reported = count;
    const parent = repo.objective(parentId);
    parent.next_due = new Date(0).toISOString();
    parent.trigger_code = 'discovery';
    runtime.store.transaction(() => repo.saveObjective(parent));
    service.tick(identity);
    return finish(repo.objective(parentId).task_id!);
  }
  await publish(120);
  const child = () => repo.ongoing().find((o) => o.discovery)!;
  const first = await finish(child().task_id!);
  expect(first.assessment?.coverage?.readings).toMatchObject([
    { year: 2015, value: 120, state: 'needs_review' },
  ]);
  return {
    child,
    first,
    publish,
    finish,
    repo,
    service,
    runtime,
    searches,
    reads: () => reads,
    changeDocument: (count: number) => {
      reported = count;
    },
  };
}

it('rechecks an existing episode only for new original bytes and preserves both assessments', async () => {
  const {
    child,
    first,
    publish,
    finish,
    service,
    repo,
    runtime,
    searches,
    reads,
  } = await episode();
  const before = child();
  const identical = await publish(120);
  expect(child().task_id).toBe(first.task_id);
  expect(child().next_due).toBe(before.next_due);
  // The old broad search is now historical, so future checks must be
  // able to reopen the same bytes from the current search.
  expect(child().discovery?.investigation_id).toBe(identical.id);
  const secondParent = await publish(135);
  expect(child().task_id).not.toBe(first.task_id);
  expect(child().id).toBe(before.id);
  expect(child().discovery?.investigation_id).toBe(secondParent.id);
  expect(repo.ongoing()).toHaveLength(2);
  const next = await finish(child().task_id!);
  expect(next.predecessor).toBe(first.id);
  expect(
    runtime.store.read(next.task_id, identity).original_request.context_refs,
  ).toContainEqual(child().discovery!.source);
  expect(next.assessment?.coverage?.readings).toMatchObject([
    { year: 2015, value: 135, state: 'needs_review' },
  ]);
  const previous = repo.attempt(first.id);
  expect(previous.current).toBe(false);
  expect(previous.assessment).toEqual(first.assessment);
  await publish(120);
  expect(child().discovery?.investigation_id).toBe(secondParent.id);
  const latest = await publish(135);
  expect(child().discovery?.investigation_id).toBe(latest.id);
  expect(child().task_id).toBe(next.task_id);
  const due = child();
  due.trigger_code = 'literature';
  due.next_due = new Date(0).toISOString();
  runtime.store.transaction(() => repo.saveObjective(due));
  service.tick(identity);
  const scheduled = await finish(child().task_id!);
  expect(
    runtime.store.read(scheduled.task_id, identity).original_request
      .context_refs,
  ).toContainEqual(child().discovery!.source);
  expect(reads()).toBe(5);
  expect(searches).toHaveLength(8);
}, 70000);

it('respects disabled automatic reassessment and pending source changes', async () => {
  const { child, publish, repo, service, runtime } = await episode();
  const configure = (auto_reassess: boolean) =>
    runtime.store.transaction(() => {
      const { settings, revision } = repo.state();
      service.configure(repo, revision, { ...settings, auto_reassess });
    });
  configure(false);
  const before = child();
  await publish(140);
  expect(child()).toEqual(before);
  configure(true);
  const priority = {
    ...child(),
    trigger_code: 'evidence' as const,
    reason: 'Evidence changed',
  };
  runtime.store.transaction(() => repo.saveObjective(priority));
  await publish(145);
  expect(child()).toEqual(priority);
}, 60000);

it('binds a new paper to an already due literature check without superseding that check', async () => {
  const { child, first, publish, finish, runtime, repo, reads } =
    await episode();
  const due = child();
  due.trigger_code = 'literature';
  due.reason = 'Scheduled literature';
  due.schedule.literature = due.next_due = new Date(1).toISOString();
  runtime.store.transaction(() => repo.saveObjective(due));
  const parent = await publish(135);
  const next = await finish(child().task_id!);
  expect(next.trigger).toBe(due.reason);
  expect(next.predecessor).toBe(first.id);
  expect(child().discovery?.investigation_id).toBe(parent.id);
  expect(
    runtime.store.read(next.task_id, identity).original_request.context_refs,
  ).toContainEqual(child().discovery!.source);
  expect(next.assessment?.coverage?.readings).toMatchObject([
    { year: 2015, value: 135, state: 'needs_review' },
  ]);
  expect(reads()).toBe(2);
  expect(repo.ongoing()).toHaveLength(2);
}, 60000);

it('keeps a pending paper through a budget wait and retries it if dispatch cannot review it', async () => {
  const {
    child,
    first,
    publish,
    finish,
    runtime,
    repo,
    service,
    changeDocument,
  } = await episode();
  const setBudget = (searches: number) =>
    runtime.store.transaction(() => {
      const { settings, revision } = repo.state();
      service.configure(repo, revision, {
        ...settings,
        daily: { ...settings.daily, searches },
      });
    });
  setBudget(3);
  const pending = await publish(135);
  expect(child().task_id).toBe(first.task_id);
  expect(child().discovery?.investigation_id).toBe(pending.id);
  const due = child().next_due;
  setBudget(4);
  await publish(145);
  expect(child().task_id).toBe(first.task_id);
  expect(child().next_due).toBe(due);
  expect(child().discovery?.investigation_id).toBe(pending.id);
  // The parent was retired and the settings changed during the wait.
  // A fresh lookup returns only the earlier paper.
  changeDocument(120);
  setBudget(20);
  service.tick(identity);
  const delayed = await finish(child().task_id!);
  expect(
    runtime.store.read(delayed.task_id, identity).original_request.context_refs,
  ).toEqual([]);
  expect(delayed.assessment?.coverage?.readings ?? []).not.toContainEqual(
    expect.objectContaining({ value: 135 }),
  );
  const fresh = await publish(135);
  expect(child().task_id).not.toBe(delayed.task_id);
  const reviewed = await finish(child().task_id!);
  expect(child().discovery?.investigation_id).toBe(fresh.id);
  expect(reviewed.assessment?.coverage?.readings).toMatchObject([
    { year: 2015, value: 135, state: 'needs_review' },
  ]);
}, 80000);
