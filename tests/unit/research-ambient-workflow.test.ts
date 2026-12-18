import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { setup } from './helpers/research-reuse.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { ambientReportUrl } from '../../app/capabilities/research/assessment/ambient-report.js';
import { phaseoutSources } from '../../app/capabilities/research/assessment/phaseout-report.js';
import { matchesResearchInput } from '../../app/capabilities/research/specialists.js';

const question =
  'How could Malaysia have reduced deaths from ambient PM2.5 in 2019 by at least 10%?';

const phaseoutQuestion =
  'Compare deaths from ambient PM2.5 in Malaysia in 2019 under a global fossil fuel phaseout.';
async function exercise(
  bytes: Uint8Array | Map<string, Uint8Array>,
  message = question,
) {
  const { runtime, searches, service, repo, registry, directory } =
    await setup();
  const documents: string[] = [];
  const tool = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory,
    fetch: (url) => {
      const address = url instanceof Request ? url.url : String(url);
      documents.push(address);
      return Promise.resolve(
        new Response(
          new Uint8Array(
            bytes instanceof Map ? (bytes.get(address) ?? []) : bytes,
          ),
          {
            headers: {
              'content-type':
                bytes instanceof Map
                  ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                  : 'application/pdf',
            },
          },
        ),
      );
    },
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  registry.tools.set(tool.id, tool);
  const reply = (await runtime.managerChat(
    {
      schema_version: 'haze.manager.chat.request.v1',
      turn_id: randomUUID(),
      conversation_id: randomUUID(),
      message: '@task ' + message,
    },
    randomUUID(),
  )) as { kind: string; task?: { task_id: string } };
  expect(reply.kind).toBe('task_admitted');
  const { task_id } = reply.task!;
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(task_id)?.finished_at;
      },
      { timeout: 30000, interval: 100 },
    )
    .toBeTruthy()
    .catch((cause) => {
      const stuck = runtime.store.read(task_id, localTaskIdentity);
      throw new Error(
        JSON.stringify({
          documents,
          searches,
          status: stuck.status,
          error: stuck.error,
          assignments: stuck.assignments.map((a) => [
            a.definition_id,
            a.status,
            a.error,
          ]),
        }),
        { cause },
      );
    });
  const task = runtime.store.read(task_id, localTaskIdentity);
  expect(
    task.status,
    JSON.stringify(task.error ?? task.assignments.map((a) => a.error)),
  ).toBe('completed');
  expect(documents).toEqual(
    bytes instanceof Map
      ? phaseoutSources.map((s) => s.url)
      : [ambientReportUrl],
  );
  expect(searches).toHaveLength(0);
  const entry = repo.byTask(task_id)!;
  const scenarios = service.library.search(repo.scope, entry.id, {
    kind: 'simulation',
  }).items;
  const row = entry.assessment?.ambient?.row;
  expect(scenarios).toHaveLength(row?.scenarios.length ?? 0);
  for (const scenario of row?.scenarios ?? []) {
    const match = scenarios.find((hit) =>
      hit.projectedResult?.includes(String(scenario.avoided) + ' ' + row!.unit),
    );
    expect(match).toMatchObject({
      status: 'gap',
      kind: 'simulation',
      geography: 'Malaysia',
      verification: ['conditional'],
      episode: '2019',
    });
    expect(match!.summary).toMatch(/published|conditional/i);
    expect(match!.sources).toHaveLength('sourceId' in scenario ? 2 : 1);
    expect(match!.passCount).toBeUndefined();
  }
  expect(
    service.library.search(repo.scope, entry.id, { kind: 'plan' }).items,
  ).toEqual([]);
  return { task, answer: task.result?.answer, item: repo.byTask(task_id)! };
}
it('requires all four originals before comparing the three levels of global phaseout', async () => {
  const { answer, item } = await exercise(new Map(), phaseoutQuestion);
  expect(item.assessment?.ambient).toBeUndefined();
  expect(answer).not.toContain('8716.3');
}, 45000);

if (process.env.HAZE_BMJ_2019_DIRECTORY) {
  it('reconstructs Malaysian 2019 mortality from four distinct original workbooks through Manager', async () => {
    const books = new Map<string, Uint8Array>();
    for (const source of phaseoutSources)
      books.set(
        source.url,
        await readFile(
          process.env.HAZE_BMJ_2019_DIRECTORY +
            '/' +
            source.url.split('/').at(-1),
        ),
      );
    const { answer, item, task } = await exercise(books, phaseoutQuestion);
    expect(item.assessment).toMatchObject({
      baseline: null,
      highestPotential: [],
      mostRobust: [],
      scientificallyQualified: false,
      operationalAuthority: false,
      ambient: {
        row: {
          baseline: { value: 20804.3 },
          scenarios: [
            { phaseoutExposureBenefitPercent: 25, avoided: 2069.5 },
            { phaseoutExposureBenefitPercent: 50, avoided: 4211.4 },
            { phaseoutExposureBenefitPercent: 100, avoided: 8716.3 },
          ],
        },
      },
    });
    expect(answer).toContain('8716.3');
    expect(answer).toMatch(/9\.95%.*below/i);
    expect(answer).not.toMatch(/highest potential|most robust|WHO guideline/i);
    expect(
      item.assessment?.sources.filter((s) => s.locator.includes('PMC10686100')),
    ).toHaveLength(4);
    const assignment = task.assignments.find(
      (a) => a.definition_id === 'research.ambient',
    )!;
    const documents = assignment.outputs.filter((ref) =>
      item.assessment?.sources.some(
        (source) =>
          source.id === ref.id && source.locator.includes('PMC10686100'),
      ),
    );
    expect(documents).toHaveLength(4);
    expect(matchesResearchInput(task, item.assessment!)).toBe(true);
    for (const omitted of documents) {
      const assignments = task.assignments.map((a) =>
        a === assignment
          ? { ...a, outputs: a.outputs.filter((r) => r.id !== omitted.id) }
          : a,
      );
      expect(
        matchesResearchInput({ ...task, assignments }, item.assessment!),
      ).toBe(false);
    }
  }, 45000);
  it('withholds the comparison if one workbook is replaced by another genuine scenario', async () => {
    const books = new Map<string, Uint8Array>();
    for (const source of phaseoutSources) {
      const url =
        source.scenario === 'noFFH' ? phaseoutSources[1]!.url : source.url;
      books.set(
        source.url,
        await readFile(
          process.env.HAZE_BMJ_2019_DIRECTORY + '/' + url.split('/').at(-1),
        ),
      );
    }
    const { answer, item } = await exercise(books, phaseoutQuestion);
    expect(item.assessment?.ambient).toBeUndefined();
    expect(answer).not.toContain('8716.3');
  }, 45000);
}
it('does not promote an altered or replaced report from its URL alone', async () => {
  const { answer, item } = await exercise(
    new TextEncoder().encode('%PDF-1.7 changed'),
  );
  expect(item.assessment?.baseline).toBeNull();
  expect(item.assessment?.highestPotential).toEqual([]);
  expect(answer).toMatch(/revision|version|original publication/i);
  expect(answer).not.toMatch(/28707/);
}, 45000);

if (process.env.HAZE_CHECK_ORIGINAL_REPORT === 'true') {
  it('uses a retained original for the annual national scenario comparison through the task runtime', async () => {
    const { answer, item } = await exercise(
      await readFile('tmp/pdfs/CREAMY.pdf'),
    );
    expect(item.assessment).toMatchObject({
      baseline: null,
      highestPotential: [],
      scientificallyQualified: false,
      ambient: {
        row: {
          endpoint: 'mortality',
          baseline: { value: 28707 },
          scenarios: [
            { year: 2005, avoided: 12236 },
            { year: 2021, avoided: 20427 },
          ],
        },
      },
    });
    expect(answer).toContain('28707');
    expect(answer).toContain('20427');
    expect(answer).toMatch(/conditional/i);
    expect(answer).not.toMatch(/highest potential|most robust/);
  }, 45000);
}
