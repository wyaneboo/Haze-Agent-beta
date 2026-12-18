import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';
import { malaysia2015Question } from '../../app/capabilities/research/assessment/peatland.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';

it.each([
  ['registered review', 0],
  ['mixed upload', 1],
  ['incorrect hash', 1],
  ['different question', 1],
] as const)(
  'checks the search minimum before dispatch with a %s',
  async (variant, minimum) => {
    const { service, repo, runtime, searches } = await setup('live');
    const { store } = runtime;
    const save = (content: unknown) =>
      exactEvidenceRef(
        store.importArtifact(
          {
            schema_version: 'haze.artifact.import.v3',
            filename: 'review.json',
            media_type: 'application/json',
            content_base64: Buffer.from(JSON.stringify(content)).toString(
              'base64',
            ),
          },
          identity,
          randomUUID(),
        ).artifact,
      );
    const objective = objectiveFor(
      variant === 'different question'
        ? 'Research Malaysia 2018 health losses due to haze.'
        : malaysia2015Question,
      'public_health',
      Date.now(),
    );
    objective.ongoing = true;
    // The envelope selects the registered workflow. A blank form is
    // deliberately insufficient for a scientific decision.
    const review = save({ schema_version: 'haze.research.peatland-review.v1' });
    objective.inputs = [review];
    if (variant === 'mixed upload')
      objective.inputs.push(save({ unrelated: true }));
    if (variant === 'incorrect hash') review.sha256 = 'f'.repeat(64);
    const settings = repo.state().settings;
    store.transaction(() => {
      service.configure(repo, 1, {
        ...settings,
        categories: settings.categories.map((c) => ({ ...c, enabled: false })),
        daily: { model_calls: 100, tool_calls: 100, searches: 0 },
      });
      repo.saveObjective(objective);
    });
    expect(service.status(repo).budget.minimum.max_searches).toBe(minimum);
    store.transaction(() => service.control(repo, 2, 'start'));
    service.tick(identity);
    if (minimum === 0) {
      expect(repo.open()).toHaveLength(1);
      const task = store.read(repo.open()[0]!.task_id, identity);
      expect(task.limits.per_tool?.['haze-web-search']).toBe(0);
      expect(task.original_request.scope).toMatchObject({
        peatlandInputs: true,
      });
    } else {
      expect(repo.open()).toEqual([]);
      expect(service.status(repo).next_due).toBeNull();
    }
    expect(searches).toEqual([]);
    store.transaction(() =>
      service.control(repo, repo.state().revision, 'stop'),
    );
  },
);
