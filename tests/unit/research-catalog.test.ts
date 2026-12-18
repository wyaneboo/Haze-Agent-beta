import { expect, it, vi, afterEach } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { original } from '../../app/capabilities/research/assessment/materials.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import { webSearchCaptureSchema } from '../../app/contracts/web-search.js';
import { setup } from './helpers/research-reuse.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';

afterEach(() => {
  vi.unstubAllGlobals();
});
const env = { HAZE_RESEARCH_LITERATURE: 'europepmc' };

it('routes public autonomous work to the configured catalog, stores source provenance and avoids news polling', async () => {
  const { runtime, repo, service, registry, directory } = await setup(
    'live',
    0,
    false,
    [],
    env,
  );
  const [search] = createWebSearchTools({ mode: 'live', env });
  registry.tools.set(search!.id, search!);
  const reader = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory + '/damage-evidence',
    resolveArtifact: (r, c) => runtime.store.artifact(r.id, c.identity, r),
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  registry.tools.set(reader.id, reader);
  const calls: string[] = [];
  const live = process.env.HAZE_CHECK_EUROPEPMC === 'true';
  if (!live)
    vi.stubGlobal('fetch', (raw: string | URL) => {
      const url = new URL(String(raw));
      calls.push(url.pathname);
      if (url.hostname === 'pmc-oa-opendata.s3.amazonaws.com') {
        expect(url.searchParams.get('prefix')).toBe('PMC123455.');
        return Promise.resolve(
          new Response('Archive unavailable', { status: 503 }),
        );
      }
      if (url.hostname !== 'www.ebi.ac.uk')
        throw new Error('Unexpected request.');
      if (url.pathname.endsWith('/search'))
        return Promise.resolve(
          Response.json({
            hitCount: 2,
            resultList: {
              result: [
                {
                  id: '122',
                  source: 'MED',
                  pmcid: 'PMC123455',
                  isOpenAccess: 'Y',
                  inEPMC: 'Y',
                  title: 'Haze and deaths in Malaysia',
                  abstractText: 'Mortality data.',
                  firstPublicationDate: '2020-12-02',
                },
                {
                  id: '123',
                  source: 'MED',
                  pmcid: 'PMC123456',
                  isOpenAccess: 'Y',
                  inEPMC: 'Y',
                  title: 'Mortality and haze in Malaysia',
                  abstractText: 'Study of mortality during haze.',
                  firstPublicationDate: '2020-12-03',
                },
              ],
            },
          }),
        );
      if (url.pathname.endsWith('/PMC123455/fullTextXML'))
        throw new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError',
        );
      if (!url.pathname.endsWith('/PMC123456/fullTextXML'))
        throw new Error('Unexpected source.');
      return Promise.resolve(
        new Response(
          '<article><front><article-meta><title-group><article-title>Mortality and haze in Malaysia</article-title></title-group><abstract><p>Mortality associated with haze was evaluated in Malaysia.</p></abstract></article-meta></front><body><sec><title>Results</title><p>The 2015 haze episode was estimated to have resulted in an excess of 120 deaths in Malaysia [7], higher than the estimate for 2006.</p></sec></body></article>',
          { headers: { 'content-type': 'application/xml' } },
        ),
      );
    });
  const settings = repo.state().settings;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((r) => ({
        ...r,
        enabled: r.id === 'mortality',
      })),
      concurrency: 1,
    });
    service.control(repo, 2, 'start');
  });
  expect(service.status(repo)).toMatchObject({
    discovery_provider: 'europepmc',
  });
  service.tick(identity);
  const [objective] = repo.ongoing();
  const taskId = objective!.task_id!;
  await expect
    .poll(
      () => {
        service.tick(identity);
        return repo.byTask(taskId)?.finished_at;
      },
      // The live assignment has five minutes including the catalogue
      // retries and up to five separately bounded article downloads.
      { timeout: live ? 310000 : 25000, interval: 250 },
    )
    .toBeTruthy();
  const item = repo.byTask(taskId)!;
  const task = runtime.store.read(taskId, identity);
  expect(task.status, JSON.stringify(task.error ?? item.gaps)).toBe(
    'completed',
  );
  const artifacts = item.sources.map((ref) =>
    runtime.store.artifact(ref.id, identity, ref),
  );
  expect(
    artifacts.map((a) => a.kind),
    JSON.stringify([
      calls,
      item.gaps,
      task.assignments.map((a) => [a.definition_id, a.status, a.error]),
    ]),
  ).toContain('websearch.capture');
  const capture = webSearchCaptureSchema.parse(
    artifacts.find((a) => a.kind === 'websearch.capture')?.content,
  );
  expect(capture.provider).toBe('europepmc');
  expect(capture.result_count).toBeGreaterThan(0);
  expect(capture.raw_response_base64).toBeTruthy();
  expect(capture.request?.query).toContain(
    'Malaysia deaths attributable to haze',
  );
  expect(
    item.assessment,
    JSON.stringify([
      item.gaps,
      task.assignments.map((a) => [a.definition_id, a.status, a.error]),
    ]),
  ).toMatchObject({
    scientificallyQualified: false,
    highestPotential: [],
    baseline: null,
  });
  expect(repo.objective(objective!.id).schedule.news).toBeUndefined();
  if (!live) {
    expect(calls).toEqual([
      '/europepmc/webservices/rest/search',
      '/europepmc/webservices/rest/PMC123455/fullTextXML',
      '/',
      '/europepmc/webservices/rest/PMC123456/fullTextXML',
    ]);
    expect(
      item.assessment?.coverage?.documents,
      JSON.stringify([
        item.assessment?.history,
        item.gaps,
        artifacts.map((a) => [a.kind, original(a)?.excerpt?.locator]),
      ]),
    ).toBe(1);
    expect(item.assessment?.coverage?.readings).toMatchObject([
      {
        year: 2015,
        value: 120,
        excess: true,
        citation: '[7]',
        state: 'needs_review',
      },
    ]);
    expect(task.result?.answer).toMatch(/unverified.*120 excess deaths/i);
    expect(task.result?.answer).not.toMatch(/highest potential|most robust/i);
    expect(repo.ongoing().some((o) => o.question.includes('2006'))).toBe(false);
    expect(item.assessment?.history[0]?.result).toMatch(/unavailable/i);
    expect(item.assessment?.history[0]?.action).toContain('PMC123455');
    expect(item.assessment?.history[1]?.action).toContain('PMC123456');
    expect(repo.ongoing().some((o) => o.question.includes('2020'))).toBe(false);
    expect(
      repo
        .ongoing()
        .some(
          (o) =>
            o.question.includes('2015') &&
            o.discovery?.objective_id === objective!.id,
        ),
    ).toBe(true);
  } else {
    expect(item.assessment?.coverage?.documents).toBeGreaterThan(0);
    await writeFile(
      'tmp/malaysia-catalog-check.json',
      JSON.stringify(
        {
          purpose:
            'Public literature discovery check with a scripted Manager in a temporary workspace. No scientific approval.',
          provider: capture.provider,
          searchArtifact: artifacts.find((a) => a.kind === 'websearch.capture')!
            .id,
          traceArtifact: artifacts.find(
            (a) => a.kind === 'research.acquisition',
          )?.id,
          retrieved: capture.retrieved_at,
          request: capture.request,
          responseSha256: capture.response_sha256,
          hits: capture.results.map(({ title, url, published_date }) => ({
            title,
            url,
            published_date,
          })),
          originals: artifacts.flatMap((a) => {
            const doc = original(a);
            return doc
              ? [
                  {
                    artifact: a.id,
                    artifactVersion: a.version,
                    artifactSha256: a.sha256,
                    url: doc.source_url,
                    sha256: doc.raw_sha256,
                    locator: doc.excerpt?.locator,
                    archive: doc.source_version?.pmc_archive,
                  },
                ]
              : [];
          }),
          coverage: item.assessment?.coverage,
          answer: task.result?.answer,
          next: repo
            .ongoing()
            .filter((o) => o.discovery?.objective_id === objective!.id)
            .map((o) => o.question),
          checks: item.assessment?.history,
          gaps: item.assessment?.gaps,
          baseline: item.assessment?.baseline,
          scientificallyQualified: item.assessment?.scientificallyQualified,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(
      'Public catalog replay',
      capture.result_count,
      capture.response_sha256,
      item.assessment?.coverage,
    );
  }
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
}, 325000);
