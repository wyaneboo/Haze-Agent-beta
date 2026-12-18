import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import {
  acquisitionRequestSchema,
  acquireDamageEvidence,
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
  DamageEvidenceArchive,
  damageEvidenceArchiveForIdentity,
  damageEvidenceSource,
} from '../../app/capabilities/damage-evidence/index.js';
import type { DamageEvidenceMaintenance } from '../../app/capabilities/damage-evidence-maintenance/index.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import {
  assessResearch,
  verifyResearch,
} from '../../app/capabilities/research/assessment.js';
import { matchesResearchInput } from '../../app/capabilities/research/specialists.js';
import { createExecutionRegistry } from '../../app/composition.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import type { ToolContext } from '../../app/orchestration/ports.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';

const roots: string[] = [];
async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'ambient-research-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const request = (source_id: string) =>
  acquisitionRequestSchema.parse({
    source_id,
    selection: { period: { start: '2019-01-01', end: '2019-12-31' } },
  });
const signal = new AbortController().signal;

it('refuses missing or corrupt local originals even with a source override and no network fallback', async () => {
  const root = await temporary();
  const archive = new DamageEvidenceArchive(join(root, 'archive'));
  const fetch = vi.fn(() => Promise.reject(new Error('network attempted')));
  const options = {
    signal,
    fetch,
    crea2019Directory: root,
    bmj2019Directory: root,
  };
  await writeFile(join(root, 'CREAMY.pdf'), Buffer.alloc(1888618));
  await writeFile(join(root, 'lelj077784.ww4.xlsx'), Buffer.alloc(2));
  for (const id of ['crea-malaysia-2019', 'bmj-2019-noFFH', 'bmj-2019-ref']) {
    await expect(
      acquireDamageEvidence(archive, request(id), {
        ...options,
        source: {
          ...damageEvidenceSource(id),
          endpoint: 'https://example.org/replacement',
        },
      }),
    ).rejects.toThrow(/SHA-256|size|missing/i);
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(archive.listCaptures()).toEqual([]);
});

it('keeps a configured live publication directory out of fixture and replay', async () => {
  const archiveRoot = await temporary();
  for (const mode of ['fixture', 'replay'] as const) {
    const tool = createDamageEvidenceTools({
      mode,
      archiveRoot,
      crea2019Directory: archiveRoot,
      bmj2019Directory: archiveRoot,
    }).find((entry) => entry.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
    await expect(
      tool.execute(request('crea-malaysia-2019'), { signal } as ToolContext),
    ).rejects.toThrow(/offline source resolver/);
  }
});

it('keeps the unconfigured publication on its existing HTTPS route', async () => {
  const root = await temporary();
  const archive = new DamageEvidenceArchive(join(root, 'archive'));
  const fetch = vi.fn(() => Promise.resolve(new Response('changed source')));
  const result = await acquireDamageEvidence(archive, request('bmj-2019-ref'), {
    signal,
    fetch,
    crea2019Directory: root,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(result.attempt.http_status).toBe(200);
  expect(result.capture.excerpt).toBeNull();
});

const env = {
  HAZE_CREA_2019_DIRECTORY: process.env.HAZE_CREA_2019_DIRECTORY,
  HAZE_BMJ_2019_DIRECTORY: process.env.HAZE_BMJ_2019_DIRECTORY,
};
it.skipIf(!env.HAZE_CREA_2019_DIRECTORY || !env.HAZE_BMJ_2019_DIRECTORY)(
  'replays both national comparisons through Manager and maintenance tools with all network traffic denied',
  async () => {
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('network attempted'));
    const runtime = new TaskRuntime({
      stateDirectory: await temporary(),
      mode: 'live',
      registry: createExecutionRegistry({ mode: 'live', env }),
      env,
      model: {
        selection: { provider: 'scripted', model: 'test-manager' },
        complete(input) {
          return Promise.resolve(
            JSON.stringify(fixtureDecision(input.context as ManagerContext)),
          );
        },
      },
    });
    try {
      const coordinator = runtime.extension('research')!
        .service as ResearchCoordinator;
      const repo = coordinator.repository(localTaskIdentity);
      for (const [question, baseline, avoided] of [
        [
          'How could Malaysia have reduced deaths from ambient PM2.5 in 2019 by at least 10%?',
          28707,
          [12236, 20427],
        ],
        [
          'Compare deaths from ambient PM2.5 in Malaysia in 2019 under a global fossil fuel phaseout.',
          20804.3,
          [2069.5, 4211.4, 8716.3],
        ],
      ] as const) {
        const reply = (await runtime.managerChat(
          {
            schema_version: 'haze.manager.chat.request.v1',
            turn_id: randomUUID(),
            conversation_id: randomUUID(),
            message: '@task ' + question,
          },
          randomUUID(),
        )) as { task: { task_id: string } };
        const id = reply.task.task_id;
        await expect
          .poll(
            () => {
              coordinator.tick(localTaskIdentity);
              return repo.byTask(id)?.finished_at;
            },
            { timeout: 30000, interval: 100 },
          )
          .toBeTruthy();
        const result = repo.byTask(id)!.assessment;
        expect(result?.ambient?.row.baseline.value).toBe(baseline);
        expect(result?.ambient?.row.scenarios.map((s) => s.avoided)).toEqual(
          avoided,
        );
        expect(result).toMatchObject({
          scientificallyQualified: false,
          highestPotential: [],
          mostRobust: [],
        });
        const task = runtime.store.read(id, localTaskIdentity);
        expect(result?.screening?.votes).toHaveLength(3);
        const screen = result!.screening!;
        const audit = [
          ...result!.input.evidence!,
          screen.calculation,
          screen.proposal,
          ...screen.votes,
        ].map((ref) => runtime.store.artifact(ref.id, localTaskIdentity, ref));
        const votes = audit.filter((a) => a.kind === 'research.domain-review');
        expect(votes.map((v) => v.content)).toMatchObject([
          { area: 'epidemiology', state: 'needs_review' },
          { area: 'statistics', state: 'needs_review' },
          { area: 'red-team', state: 'needs_review' },
        ]);
        const [population, statistics, challenge] = votes.map(
          (v) => result!.history.find((h) => h.sources.includes(v.id))?.result,
        );
        expect(population).toMatch(/25/);
        expect(statistics).toMatch(/paired uncertainty/i);
        expect(statistics).toContain(String(avoided.at(-1)));
        expect(challenge).toMatch(/global phaseout|guideline/i);
        const verify = (artifacts: typeof audit) =>
          verifyResearch(result!, result!.input.evidenceFingerprint, artifacts);
        expect(verify(audit)).toBe(true);
        expect(verify(audit.slice(0, -1))).toBe(false);
        expect(
          verify(
            audit.map((a) => (a === votes[1] ? { ...a, content: {} } : a)),
          ),
        ).toBe(false);
        expect(
          verifyResearch(
            assessResearch(result!.input, undefined, audit),
            result!.input.evidenceFingerprint,
            audit,
          ),
        ).toBe(false);
        expect(
          matchesResearchInput(
            {
              ...task,
              assignments: task.assignments.filter(
                (a) => a.definition_id !== 'research.domain.epidemiology',
              ),
            },
            result!,
          ),
        ).toBe(false);
      }
      const service = runtime.extension('damage-evidence-maintenance')!
        .service as DamageEvidenceMaintenance;
      const archive = damageEvidenceArchiveForIdentity(
        service.archive.root,
        localTaskIdentity,
      );
      const captures = archive.listCaptures();
      expect(captures.map((capture) => capture.source_id).sort()).toEqual([
        'bmj-2019-noFF',
        'bmj-2019-noFFH',
        'bmj-2019-noFFQ',
        'bmj-2019-ref',
        'crea-malaysia-2019',
      ]);
      for (const capture of captures) {
        expect(capture.stage).toBe('acquired');
        expect(capture.excerpt).not.toBeNull();
        expect(archive.readRaw(capture.raw_ref)).toHaveLength(
          capture.raw_bytes,
        );
        expect(
          archive.latestSuccessfulAttempt(capture.request)?.http_status,
        ).toBeNull();
      }
      expect(service.view(localTaskIdentity).subscriptions).toHaveLength(0);
      expect(network).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  },
  60000,
);
