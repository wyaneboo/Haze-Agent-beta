import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { normalizeEuropePmc } from '../../app/capabilities/damage-evidence/europe-pmc.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { setup } from './helpers/research-reuse.js';
import { artifactSchema } from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';
import { inspectCoverage } from '../../app/capabilities/research/assessment/coverage.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';

const valuation =
  'The 2015 fires caused economic losses associated with health impacts, with US$850 million for Malaysia.';
const question =
  'How could Malaysia have reduced deaths attributable to haze in 2015?';

function inspect(...paragraphs: string[]) {
  const evidence = paragraphs.map((paragraph, index) => {
    const content = {
      schema_version: 'haze.damage.evidence.capture.v1',
      evidence_origin: 'external_source',
      stage: 'acquired',
      source_id: 'discovered-document',
      raw_sha256: contractHash(paragraph),
      source_url:
        'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC' +
        (8639972 + index) +
        '/fullTextXML',
      parser_version: 'europe-pmc-jats.v2',
      retrieved_at: new Date().toISOString(),
      document_published_at: null,
      normalized_values: [],
      excerpt: { text: paragraph, locator: 'Article' },
    };
    const assignment = randomUUID();
    return artifactSchema.parse({
      schema_version: 'haze.artifact.v3',
      id: randomUUID(),
      version: 1,
      sha256: contractHash(content),
      identity,
      kind: 'damage.evidence.capture',
      content,
      producer: { kind: 'assignment', id: assignment },
      assignment_id: assignment,
      dependencies: [],
      evidence_origin: 'external_source',
      created_at: new Date().toISOString(),
    });
  });
  return inspectCoverage(
    {
      question,
      category: 'mortality',
      evidence: evidence.map(exactEvidenceRef),
    },
    evidence,
  );
}

it.each([
  'Researchers tested paid rest breaks to reduce haze exposure in Klang in 2017.',
  'Researchers tested paid rest breaks to reduce haze exposure in Klang in 2015.',
  'Researchers tested paid rest breaks to reduce haze exposure in Malaysia in 2017.',
  'Researchers tested paid rest breaks to reduce haze exposure in Singapore.',
  'Singapore employers tested paid rest breaks to reduce haze exposure.',
  'Researchers tested paid rest breaks to reduce Singapore haze exposure.',
  'Researchers tested paid rest breaks to reduce fatigue.',
  'We estimated the impact of peatland restoration on fire losses in 2011 and 2012.',
])(
  'does not link an unrelated intervention to a separate national valuation (%s)',
  (text) => {
    expect(
      inspect(valuation + '\n' + text).leads.filter(
        (l) => l.searchTopic || l.design,
      ),
    ).toEqual([]);
  },
);

it('keeps a compatible fire intervention as a search topic even after an incompatible mention', () => {
  const report = inspect(
    valuation +
      '\nWe estimated the impact of peatland restoration on fires in Klang in 2017.',
    valuation +
      '\nWe estimated the impact of peatland restoration on fire losses.',
  );
  expect(report.leads).toMatchObject([
    {
      searchTopic: 'peatland restoration',
      sourceId: report.sources[1]!.id,
      stage: 'exploratory',
    },
  ]);
  expect(report.leads[0]?.design).toBeUndefined();
  expect(report.coverage.readings).toBeUndefined();
});

it.runIf(process.env.HAZE_CHECK_JATS_DIRECTORY)(
  'retains a search topic without converting the original health valuation into mortality evidence',
  async () => {
    const raw = await readFile(
      join(
        process.env.HAZE_CHECK_JATS_DIRECTORY!,
        'my-literature-PMC8639972.xml',
      ),
    );
    const report = inspect(normalizeEuropePmc('PMC8639972', raw).excerpt!.text);
    expect(report.leads).toMatchObject([
      { searchTopic: 'peatland restoration', stage: 'exploratory' },
    ]);
    expect(report.leads[0]?.design).toBeUndefined();
    expect(report.coverage.readings).toBeUndefined();
  },
);

it('reopens the exact publication when an earlier episode on the same page was already queued', async () => {
  const { runtime, repo, service, registry, directory, searches } = await setup(
    'live',
    0,
    true,
  );
  const text = [
    'The 2015 haze episode was estimated to have resulted in an excess of 120 deaths in Malaysia [7].',
    'The 2018 haze episode was estimated to have resulted in an excess of 81 deaths in Malaysia [9].',
  ].join(' ');
  let reads = 0;
  const reader = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: join(directory, 'damage-evidence'),
    resolveArtifact: (r, c) => runtime.store.artifact(r.id, c.identity, r),
    fetch: () => {
      reads++;
      return Promise.resolve(
        new Response('<html><body><p>' + text + '</p></body></html>', {
          headers: { 'content-type': 'text/html' },
        }),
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
      daily: { model_calls: 150, tool_calls: 150, searches: 150 },
      concurrency: 1,
    });
    service.control(repo, 2, 'start');
    repo.saveObjective(
      objectiveFor(
        question +
          ' Verify the historical episode and assess feasible interventions.',
        'mortality',
        Date.now() + 3600000,
        'autonomous',
      ),
    );
  });
  const child = () => repo.ongoing().find((o) => o.discovery);
  await expect
    .poll(
      () => {
        service.tick(identity);
        const id = child()?.task_id;
        return id && repo.byTask(id)?.finished_at;
      },
      { timeout: 25000, interval: 125 },
    )
    .toBeTruthy();
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
  const episode = child()!;
  expect(episode.question).toContain('2018');
  const task = runtime.store.read(episode.task_id!, identity);
  expect(task.original_request.context_refs).toContainEqual(
    episode.discovery!.source,
  );
  expect(searches).toHaveLength(2);
  expect(reads).toBe(1);
  expect(repo.byTask(task.id)?.assessment?.coverage?.readings).toMatchObject([
    { year: 2018, value: 81, state: 'needs_review' },
  ]);
}, 45000);
