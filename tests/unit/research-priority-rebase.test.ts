import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  migrate,
  ResearchRepository,
  type Objective,
} from '../../app/capabilities/research/repository.js';
import {
  objectiveFor,
  ordered,
  zero,
} from '../../app/capabilities/research/scheduler.js';

const now = Date.parse('2026-12-01T02:00:00Z');
const scope = {
  principal: 'analyst',
  workspace: 'malaysia',
  mode: 'live',
} as const;
const mortality = objectiveFor('Avoid deaths', 'mortality', now, 'autonomous');
const health = objectiveFor(
  'Avoid illness',
  'public_health',
  now,
  'autonomous',
);
let directory: string;
let db: DatabaseSync;
let repo: ResearchRepository;

function open() {
  db = new DatabaseSync(join(directory, 'state.db'));
  migrate(db);
  repo = new ResearchRepository(db, scope);
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'research-priority-'));
  open();
  repo.saveObjective(mortality);
  repo.saveObjective(health);
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function configure(deaths: number, illness: number) {
  const state = repo.state();
  state.settings_revision++;
  state.settings.categories = state.settings.categories.map((row) => {
    const weight =
      row.id === 'mortality'
        ? deaths
        : row.id === 'public_health'
          ? illness
          : 0;
    return { ...row, weight, enabled: weight > 0 };
  });
  repo.saveState(state);
}

function record(objective: Objective, calls: number) {
  const id = randomUUID();
  repo.bind(
    {
      id,
      objective_id: objective.id,
      objective_revision: objective.revision,
      task_id: randomUUID(),
      run_id: randomUUID(),
      task_revision: 1,
      generation: 1,
      owned: true,
      category: objective.category,
      trigger: 'discovery',
      status: 'completed',
      started_at: new Date(now).toISOString(),
      finished_at: new Date(now).toISOString(),
      summary: 'Investigation',
      gaps: [],
      predecessor: null,
      settings_revision: repo.state().settings_revision,
      reserved: zero(),
      charged: { ...zero(), model_calls: calls },
      current: false,
      parked: false,
      remote_pending: false,
      sources: [],
      activities: [],
      assessment: null,
    },
    id,
  );
}

const next = () => ordered(repo, repo.state().settings)[0]!;

it('gives both ready categories their new shares after a priority reversal and restart, without refunding spend', () => {
  configure(9, 1);
  for (let i = 0; i < 9; i++) record(mortality, 10);
  record(health, 10);
  configure(1, 9);
  db.close();
  open();
  const turns = Array.from({ length: 10 }, () => {
    const objective = next();
    record(objective, 1);
    return objective.category;
  });
  expect(turns.filter((category) => category === 'mortality')).toHaveLength(1);
  expect(turns.filter((category) => category === 'public_health')).toHaveLength(
    9,
  );
  expect(repo.spend('2026-12-01').charged.model_calls).toBe(110);
  expect(repo.history(mortality.id, { offset: 0, limit: 20 }).total).toBe(10);
});

it('preserves usage through equivalent fractional weights and unrelated settings changes', () => {
  configure(1, 2);
  record(mortality, 4);
  configure(0.1, 0.2);
  const state = repo.state();
  state.settings_revision++;
  state.settings.cases = 50;
  state.settings.categories.find((c) => !c.enabled)!.weight = 4;
  repo.saveState(state);
  expect(next().category).toBe('public_health');
  expect(repo.fairness()).toEqual({ mortality: 4 });
});

it('shares new capacity when a category returns, even if its previous weight is restored', () => {
  configure(1, 1);
  record(mortality, 20);
  configure(0, 1);
  record(health, 5);
  configure(1, 1);
  const first = next();
  record(first, 1);
  expect(next().category).not.toBe(first.category);
  expect(repo.spend('2026-12-01').charged.model_calls).toBe(26);
});
