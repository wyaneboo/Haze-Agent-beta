import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import { assessResearch } from '../../app/capabilities/research/assessment.js';
import { ResearchLibrary } from '../../app/capabilities/research/library.js';
import {
  migrate,
  ResearchRepository,
} from '../../app/capabilities/research/repository.js';
import {
  createAdmission,
  objectiveFor,
} from '../../app/capabilities/research/scheduler.js';
import {
  ExecutionRegistry,
  type TaskRuntimeExtensionHost,
} from '../../app/orchestration/ports.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';

const question =
  'How could Klang have reduced workdays lost to haze in September 2019 by at least 10%?';
const now = Date.parse('2026-01-01T00:00:00Z');
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup(mode: 'fixture' | 'live' = 'fixture') {
  const directory = await mkdtemp(join(tmpdir(), 'research-followup-'));
  const db = new DatabaseSync(':memory:');
  migrate(db);
  const library = new ResearchLibrary(db);
  const repo = new ResearchRepository(db, { ...localTaskIdentity, mode });
  let host!: TaskRuntimeExtensionHost;
  const runtime = new TaskRuntime({
    mode,
    stateDirectory: directory,
    dispatchTask() {},
    registry: new ExecutionRegistry().registerExtension((value) => {
      host = value;
      return { id: 'admission' };
    }),
  });
  cleanup.push(async () => {
    db.close();
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  });
  const state = repo.state();
  const objective = objectiveFor(question, 'productivity', now, 'autonomous');
  createAdmission(host, library, repo, state, objective, now, undefined);
  const prior = repo.attempt(objective.investigation_id!);
  prior.finished_at = new Date(now + 1000).toISOString();
  prior.current = true;
  prior.assessment = assessResearch({
    question,
    category: 'productivity',
    mode,
    now,
    deadline: now + 300000,
    targetPercent: 10,
    tolerancePercent: 10,
    caseCount: 100,
    maxIterations: 10,
    settingsRevision: 1,
    evidenceFingerprint: 'prior',
  });
  prior.status = prior.assessment.status;
  prior.gaps = prior.assessment.gaps;
  library.finalise(repo.scope, {
    investigationId: prior.id,
    objectiveId: objective.id,
    objectiveRevision: 1,
    synthetic: mode === 'fixture',
    status: prior.status,
    createdAt: prior.finished_at,
    summary: 'Klang haze prior private summary',
  });
  function next(trigger = 'Scheduled literature') {
    repo.saveAttempt(prior);
    objective.reason = trigger;
    const { task_id } = createAdmission(
      host,
      library,
      repo,
      state,
      objective,
      now + 2000,
      undefined,
    );
    const request = host.readTask(task_id, localTaskIdentity).original_request;
    expect(request.objective).toBe(question);
    expect(request.context_refs).toEqual([]);
    return z
      .object({
        research: z.object({ leads: z.array(z.string().max(450)).max(3) }),
        search: z.object({ query: z.string().max(400) }),
      })
      .parse(request.scope);
  }
  return { repo, prior, library, objective, settings: state.settings, next };
}

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
] as const)(
  'uses the uncertainty (%s) and leader (%s) settings independently at the next admission',
  async (uncertainty, leaders) => {
    const { settings, next } = await setup();
    settings.investigate_uncertainty = uncertainty;
    settings.retain_leaders = leaders;
    const { research, search } = next();
    expect(research.leads).toHaveLength(
      Number(uncertainty) + 2 * Number(leaders),
    );
    if (uncertainty) expect(research.leads[0]).toContain('Verify local uptake');
    if (leaders) {
      expect(research.leads.at(-2)).toContain('Offer home-based shifts');
      expect(research.leads.at(-1)).toContain(
        'Move shifts into filtered rooms',
      );
    }
    expect(search.query.includes('uncertainty')).toBe(uncertainty);
    expect(search.query).not.toMatch(/shifts|uptake|private/);
  },
);

it.each(['withdrawn', 'historical', 'revised', 'wrong mode'])(
  'does not reintroduce %s findings through library search',
  async (reason) => {
    const { repo, library, prior, objective, next } = await setup();
    if (reason === 'withdrawn') library.withdraw(repo.scope, prior.id, reason);
    if (reason === 'historical') prior.current = false;
    if (reason === 'revised') objective.revision++;
    if (reason === 'wrong mode')
      prior.assessment = assessResearch({
        ...prior.assessment!.input,
        mode: 'live',
      });
    expect(next().research.leads).toEqual([]);
  },
);

it('rejects a changed leader mechanism even if the investigation is still marked current', async () => {
  const { prior, settings, next } = await setup();
  settings.investigate_uncertainty = false;
  const altered = structuredClone(prior.assessment!);
  altered.candidates[0]!.action = 'Substituted proposal without review';
  prior.assessment = altered;
  expect(next().research.leads).toEqual([]);
});

it('investigates live gaps without publishing prior evidence or importing synthetic leaders', async () => {
  const { next } = await setup('live');
  const { research, search } = next('A private review comment');
  expect(research.leads).toHaveLength(1);
  expect(research.leads[0]).toContain('matched original publication');
  expect(search.query).toContain('uncertainty');
  expect(search.query).not.toMatch(/publication|private|shifts/);
});

it('does not carry a lead beyond the exact scientific review expiry', async () => {
  const { prior, next } = await setup('live');
  prior.assessment = {
    ...prior.assessment!,
    historical: {
      methodOutput: 'method',
      locator: 'original',
      expiresAt: new Date(now + 2000).toISOString(),
      uncertainty: 'unpublished',
    },
  };
  expect(next().research.leads).toEqual([]);
});
