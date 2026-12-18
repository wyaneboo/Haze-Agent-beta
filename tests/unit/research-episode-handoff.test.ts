import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { researchInvestigationSchema } from '../../app/contracts/research-preview.js';
import { writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  mortalityCitation,
  referencedStudy,
} from '../../app/capabilities/research/assessment/citations.js';
import { verifyResearch } from '../../app/capabilities/research/assessment.js';
import {
  replayScreening,
  screeningDecision,
} from '../../app/capabilities/research/assessment/screening.js';
import { setup } from './helpers/research-reuse.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { original } from '../../app/capabilities/research/assessment/materials.js';
import { webSearchCaptureSchema } from '../../app/contracts/web-search.js';

const env = { HAZE_RESEARCH_LITERATURE: 'europepmc' };
const paper = (pmcid: string, title: string) => ({
  id: pmcid.slice(3),
  pmcid,
  source: 'MED',
  title,
  isOpenAccess: 'Y',
  inEPMC: 'Y',
  firstPublicationDate: '2021-04-18',
  abstractText: 'Malaysia haze mortality research.',
});

function controlledCatalog(pinned = false, paired = false) {
  const documents = new Map([
    [
      'PMC9101',
      'The 2015 haze episode was estimated to have resulted in an excess of 120 deaths in Malaysia [7], higher than the estimate for 2006.',
    ],
    [
      'PMC9102',
      'The 2015 fires caused economic losses associated with health impacts (US$2 billion), with US$0.8 billion for Malaysia and US$1.2 billion for Indonesia.</p><p>We estimated the impact of peatland restoration on fire losses.',
    ],
    [
      'PMC9103',
      'Researchers tested paid rest breaks to reduce haze exposure in Klang in 2017.',
    ],
    [
      'PMC9104',
      'Researchers investigated haze mortality in Malaysia in 2015 but found no attributable baseline.',
    ],
    [
      'PMC9105',
      'A study of peatland restoration and haze in Malaysia in 2015 found no benefit in mortality.',
    ],
    ['PMC9106', 'A second group reported haze exposure in Malaysia in 2015.'],
    ['PMC9107', 'Another investigation described haze in Malaysia in 2015.'],
    ['PMC9108', 'The authors describe haze in Malaysia in 2015.'],
  ]);
  if (paired)
    documents.set(
      'PMC9101',
      'In Malaysia in 2015, the study estimated 54 haze deaths (95% CI 31–72) under usual management and 38 haze deaths (95% CI 25–50) with indoor air filtration.',
    );
  const queries: string[] = [];
  const reads: string[] = [];
  vi.stubGlobal('fetch', (raw: string | URL) => {
    const url = new URL(String(raw));
    if (url.hostname !== 'www.ebi.ac.uk')
      throw new Error('Unexpected provider');
    if (url.pathname.endsWith('/search')) {
      const terms = url.searchParams.get('query')!;
      queries.push(terms);
      const results =
        queries.length === 1
          ? [
              paper(pinned ? 'PMC6417846' : 'PMC9101', 'Mortality in Malaysia'),
              paper(
                pinned ? 'PMC8639972' : 'PMC9102',
                'Costs of restoring peatlands',
              ),
              paper('PMC9103', 'Local haze precautions'),
            ]
          : terms.includes('"peatland restoration"')
            ? [
                paper(
                  'PMC9105',
                  'Peatland restoration and haze mortality in 2015',
                ),
              ]
            : [
                paper(
                  pinned ? 'PMC6417846' : 'PMC9101',
                  'Mortality in Malaysia',
                ),
                paper('PMC9104', 'Haze mortality in Malaysia in 2015'),
                ...(pinned
                  ? ['PMC9106', 'PMC9107', 'PMC9108'].map((id) =>
                      paper(id, 'Haze research in Malaysia in 2015'),
                    )
                  : []),
              ];
      return Promise.resolve(
        Response.json({
          hitCount: results.length,
          resultList: { result: results },
        }),
      );
    }
    const id = url.pathname.split('/').at(-2)!;
    if (pinned && (id === 'PMC6417846' || id === 'PMC8639972')) {
      reads.push(id);
      return Promise.resolve(
        new Response(
          readFileSync(
            join(
              process.env.HAZE_CHECK_JATS_DIRECTORY!,
              'my-literature-' + id + '.xml',
            ),
          ),
          { headers: { 'content-type': 'application/xml' } },
        ),
      );
    }
    if (!documents.has(id)) throw new Error('Unexpected document');
    reads.push(id);
    return Promise.resolve(
      new Response(
        '<article><body><p>' + documents.get(id) + '</p></body></article>',
        { headers: { 'content-type': 'application/xml' } },
      ),
    );
  });
  return { queries, reads };
}

afterEach(() => vi.unstubAllGlobals());

it('reopens an exact reviewed pair from a screened study and keeps the signed comparison conditional', async () => {
  const { queries, reads } = controlledCatalog(false, true);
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
  const question = 'Research haze deaths in Malaysia in 2015.';
  const imported = (content: unknown) => {
    const { id, version, sha256 } = runtime.importArtifact(
      {
        schema_version: 'haze.artifact.import.v3',
        filename: 'article-review.json',
        media_type: 'application/json',
        declared_origin: 'Fictional reviewer for isolated automated checks',
        content_base64: Buffer.from(JSON.stringify(content)).toString('base64'),
      },
      randomUUID(),
    );
    return { id, version, sha256 };
  };
  function admit(
    context_refs: ReturnType<typeof imported>[] = [],
    text = question,
  ) {
    return service.mutation(identity, randomUUID(), text, (store) =>
      service.investigate(store, text, 'mortality', undefined, {
        context_refs,
      }),
    );
  }
  async function wait(id: string) {
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(id)?.finished_at;
        },
        { timeout: 35000, interval: 200 },
      )
      .toBeTruthy();
    const task = runtime.store.read(id, identity);
    expect(task.status, JSON.stringify(task.error)).toBe('completed');
    const result = researchInvestigationSchema.parse(
      service.detail(repo, repo.byTask(id)!.id),
    );
    expect(result.current).toBe(true);
    return result;
  }
  const saved = await wait(admit().task_id);
  expect(saved.assessment?.coverage?.readings?.[0]?.value).toBe(54);
  const subject = saved.article_review?.subjects[0];
  expect(subject).toMatchObject({
    investigationId: saved.id,
    usual: { value: 54 },
    intervention: { value: 38 },
  });
  expect(saved.article_review?.question).toBe(question);
  const decision = {
    schema_version: 'haze.research.article-review.v1',
    subject,
    reviewer: {
      name: 'Test reviewer',
      qualification: 'Test only',
      disclosure: 'Fictional exercise',
      independent: true,
    },
    verdict: 'applicable',
    population: 'Residents of Malaysia',
    comparator: 'Usual management',
    attribution: '2015 haze',
    reason: 'The two counts describe the same simulated cohort.',
    limitations: ['No joint uncertainty'],
    unresolved: [],
    decidedAt: saved.finished_at!,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const requests = [queries.length, reads.length];
  const response = imported(decision);
  const altered = imported({
    ...decision,
    subject: { ...subject, usual: { ...subject!.usual, value: 99 } },
  });
  expect(() => admit([altered])).toThrow(/review/i);
  expect(() =>
    admit([
      imported({
        ...decision,
        decidedAt: new Date(
          Date.parse(saved.finished_at!) - 1000,
        ).toISOString(),
      }),
    ]),
  ).toThrow(/review/i);
  expect(() =>
    admit([imported({ ...decision, expiresAt: saved.finished_at })]),
  ).toThrow(/review/i);
  expect(() => admit([response, altered])).toThrow(/review/i);
  expect(() =>
    admit([response], 'Research haze deaths in Malaysia in 2016.'),
  ).toThrow(/review/i);
  const reply = (await runtime.managerChat(
    {
      schema_version: 'haze.manager.chat.request.v1',
      message: '@task ' + question,
      turn_id: randomUUID(),
      conversation_id: randomUUID(),
      context_refs: [response],
    },
    randomUUID(),
  )) as { kind: string; task?: { task_id: string } };
  expect(reply.kind).toBe('task_admitted');
  const next = await wait(reply.task!.task_id);
  expect(() =>
    runtime.admit(
      runtime.store.read(next.task_id, identity).original_request,
      randomUUID(),
    ),
  ).toThrow(/review/i);
  expect(next.assessment).toMatchObject({
    status: 'gap',
    baseline: null,
    candidates: [],
    highestPotential: [],
    mostRobust: [],
    coverage: {
      articleComparison: {
        verdict: 'applicable',
        usual: 54,
        remaining: 38,
        avoided: 16,
        reviewId: response.id,
      },
    },
  });
  expect(next.article_review).toBeUndefined();
  expect(
    service.library.search(repo.scope, next.id, { kind: 'simulation' })
      .items[0],
  ).toMatchObject({
    status: 'gap',
    verification: ['conditional'],
    caseCount: 0,
    unit: 'deaths',
    geography: 'Malaysia',
  });
  expect(
    service.library.search(repo.scope, next.id, { kind: 'plan' }).items,
  ).toHaveLength(0);
  expect(next.predecessor).toBe(saved.id);
  expect(repo.attempt(next.id).valid_until).toBe(decision.expiresAt);
  expect(runtime.store.read(next.task_id, identity).result?.answer).toMatch(
    /16 fewer deaths/i,
  );
  const refused = await wait(
    admit([imported({ ...decision, verdict: 'rejected' })]).task_id,
  );
  expect(refused.assessment?.coverage?.articleComparison?.verdict).toBe(
    'rejected',
  );
  expect(
    refused.assessment?.coverage?.articleComparison?.avoided,
  ).toBeUndefined();
  expect(
    service.library.search(repo.scope, refused.id, { kind: 'simulation' })
      .items,
  ).toHaveLength(0);
  const promoted = repo.objective(next.objective_id);
  runtime.store.transaction(() =>
    service.promote(repo, promoted.id, promoted.revision),
  );
  expect(repo.objective(promoted.id).inputs).toEqual([]);
  expect(
    repo.attempt(next.id).assessment?.coverage?.articleComparison?.reviewId,
  ).toBe(response.id);
  expect([queries.length, reads.length]).toEqual(requests);
}, 105000);

async function runChain(
  live = false,
  offlineStudies = false,
  continueEmpty = false,
) {
  const services = await setup('live', 0, false, [], env);
  const { runtime, repo, service, registry, directory } = services;
  const parks = vi.spyOn(runtime.store.graph, 'park');
  const [search] = createWebSearchTools({ mode: 'live', env });
  registry.tools.set(search!.id, search!);
  const reader = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory + '/damage-evidence',
    ...(offlineStudies
      ? { koplitz2016Directory: process.env.HAZE_KOPLITZ_2016_DIRECTORY! }
      : {}),
    resolveArtifact: (r, c) => runtime.store.artifact(r.id, c.identity, r),
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  registry.tools.set(reader.id, reader);
  const settings = repo.state().settings;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      daily: { model_calls: 200, tool_calls: 200, searches: 200 },
      categories: settings.categories.map((row) => ({
        ...row,
        enabled: row.id === 'mortality',
      })),
      concurrency: 1,
    });
    service.control(repo, 2, 'start');
  });
  const poll = { timeout: live ? 315000 : 32000, interval: 150 };
  service.tick(identity);
  const first = repo.ongoing()[0]!;
  await expect
    .poll(() => {
      service.tick(identity);
      return repo.byTask(first.task_id!)?.finished_at;
    }, poll)
    .toBeTruthy();
  const parent = repo.byTask(first.task_id!)!;
  const episode = repo
    .ongoing()
    .find((o) => o.discovery?.investigation_id === parent.id);
  expect(episode, JSON.stringify(parent.gaps)).toBeDefined();
  await expect
    .poll(() => {
      service.tick(identity);
      const task = repo.objective(episode!.id).task_id;
      return task && repo.byTask(task)?.finished_at;
    }, poll)
    .toBeTruthy();
  const child = repo.byTask(repo.objective(episode!.id).task_id!)!;
  let regional: typeof child | undefined;
  let scheduledFor: string | null = null;
  if (continueEmpty) {
    const pending = repo.objective(episode!.id);
    expect(
      pending.regionalRetry,
      JSON.stringify(child.assessment?.history),
    ).toBeTruthy();
    scheduledFor = pending.next_due;
    // Advance only the due time, retaining the chosen trigger, stored
    // permissions, scheduling state and evidence freshness checks.
    pending.next_due = new Date(0).toISOString();
    repo.saveObjective(pending);
    await expect
      .poll(() => {
        service.tick(identity);
        const task = repo.objective(pending.id).task_id;
        return task && task !== child.task_id && repo.byTask(task)?.finished_at;
      }, poll)
      .toBeTruthy();
    regional = repo.byTask(repo.objective(pending.id).task_id!)!;
    expect(regional.current, JSON.stringify(regional.gaps)).toBe(true);
    expect(regional.predecessor).toBe(child.id);
    expect(
      regional.assessment?.history.some((h) =>
        /regional full texts/i.test(h.action),
      ),
    ).toBe(true);
    expect(regional.assessment?.baseline).toBeNull();
    expect(regional.assessment?.highestPotential).toEqual([]);
    expect(regional.assessment?.scientificallyQualified).toBe(false);
  }
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
  const task = runtime.store.read(child.task_id, identity);
  expect(
    task.status,
    JSON.stringify([
      task.error,
      child.gaps,
      task.assignments.map((a) => [a.definition_id, a.status, a.error]),
    ]),
  ).toBe('completed');
  expect(child.current).toBe(true);
  expect(child.predecessor).toBe(parent.id);
  return {
    ...services,
    waits: parks.mock.calls
      .filter(
        ([job]) => job.kind === 'manager' && job.task_id === child.task_id,
      )
      .map(([job]) => job.event_types ?? []),
    parent,
    child,
    task,
    episode: episode!,
    regional,
    scheduledFor,
  };
}

it('reopens the source and relevant action, still searches, and reads independent evidence in the dated investigation', async () => {
  const { queries, reads } = controlledCatalog();
  const { task, episode, parent, child, waits } = await runChain();
  expect(waits[0]).toContain('artifact_saved');
  const acquisitionWait = waits.find(
    (types) =>
      types.includes('assignment_completed') &&
      !types.includes('artifact_saved'),
  );
  expect(acquisitionWait).toEqual(
    expect.arrayContaining([
      'assignment_failed',
      'assignment_timed_out',
      'assignment_waiting',
      'specialist_escalated',
      'control_resume',
      'objective_revised',
    ]),
  );
  expect(episode.question).toContain('2015');
  expect(task.original_request.context_refs).toContainEqual(
    episode.discovery!.source,
  );
  expect(child.assessment?.coverage?.readings).toMatchObject([
    {
      sourceId: episode.discovery!.source.id,
      year: 2015,
      value: 120,
      state: 'needs_review',
    },
  ]);
  const intervention = parent.assessment?.leads?.find(
    (l) => l.mechanism === 'peatland restoration',
  );
  expect(child.assessment?.leads).toMatchObject([
    { mechanism: 'peatland restoration', sourceId: intervention!.sourceId },
  ]);
  expect(task.result?.answer).toMatch(/null or inconclusive/i);
  expect(queries).toHaveLength(3);
  expect(queries[1]).toContain('2015');
  expect(queries[2]).toContain('"peatland restoration"');
  expect(queries[2]).toContain('adverse');
  expect(queries.join(' ')).not.toMatch(/120|PMC910|Klang|2017|2006/);
  expect([...reads].sort()).toEqual([
    'PMC9101',
    'PMC9102',
    'PMC9103',
    'PMC9104',
    'PMC9105',
  ]);
  expect(child.assessment?.highestPotential).toEqual([]);
  expect(child.assessment?.baseline).toBeNull();
  expect(child.assessment?.scientificallyQualified).toBe(false);
  expect(
    task.assignments
      .filter(
        (a) =>
          a.definition_id.startsWith('research.domain.') &&
          a.status === 'completed',
      )
      .map((a) => a.definition_id)
      .sort(),
  ).toEqual([
    'research.domain.epidemiology',
    'research.domain.red-team',
    'research.domain.statistics',
  ]);
  expect(child.assessment?.screening?.votes).toHaveLength(3);
  expect(child.assessment?.panel).toBeUndefined();
  const reviews = new Map(
    child.assessment?.history.map((step) => [step.action, step.result]),
  );
  expect(reviews.get('Screen evidence · red-team')).toMatch(
    /null or inconclusive/i,
  );
  expect(reviews.get('Screen evidence · statistics')).toMatch(
    /paired uncertainty/i,
  );
  expect(child.assessment?.coverage?.discovered).toBe(3);
}, 60000);

it.runIf(
  process.env.HAZE_CHECK_JATS_DIRECTORY &&
    process.env.HAZE_KOPLITZ_2016_DIRECTORY,
)(
  'checks a dated citation against both retained originals while keeping the effect unknown',
  async () => {
    const { reads } = controlledCatalog(true);
    const { parent, child, task, episode, runtime } = await runChain(
      false,
      true,
    );
    const captures = (child.assessment?.input.evidence ?? []).map((r) =>
      runtime.store.artifact(r.id, identity, r),
    );
    expect(parent.assessment?.coverage?.primaryStudy).toBeUndefined();
    expect(
      child.assessment?.coverage?.primaryStudy,
      JSON.stringify(child.assessment?.history),
    ).toMatchObject({
      state: 'needs_review',
      citationSourceId: episode.discovery!.source.id,
      year: 2015,
      value: 6500,
      lower: 1700,
      upper: 11300,
    });
    expect(child.assessment?.coverage?.readings).toHaveLength(1);
    expect(child.assessment?.coverage?.readings?.[0]?.interval).toBeUndefined();
    const scope = child.assessment!.input;
    const assessment = child.assessment!;
    expect(assessment.screening?.votes).toHaveLength(3);
    const screen = assessment.screening!;
    const audit = [
      ...captures,
      ...[screen.calculation, screen.proposal, ...screen.votes].map((ref) =>
        runtime.store.artifact(ref.id, identity, ref),
      ),
    ];
    const review = child.sources
      .map((r) => runtime.store.artifact(r.id, identity, r))
      .find((a) => a.kind === 'research.assessment')!;
    const replay = (list: typeof audit) =>
      replayScreening(assessment, list, task, review);
    expect(replay(audit)).toBe(true);
    for (const altered of [
      audit.map((a) =>
        a.id === screen.proposal.id ? { ...a, dependencies: [] } : a,
      ),
      audit.map((a) =>
        a.id === screen.votes[0]!.id
          ? { ...a, assignment_id: screen.proposal.id }
          : a,
      ),
    ])
      expect(replay(altered)).toBe(false);
    expect(replay(audit.slice(0, -1))).toBe(false);
    expect(replay([...audit, audit.at(-1)!])).toBe(false);
    expect(
      replay(
        audit.map((a) =>
          a.id === screen.votes[1]!.id ? { ...a, dependencies: [] } : a,
        ),
      ),
    ).toBe(false);
    expect(
      replay(
        audit.map((a) =>
          a.id === screen.votes[2]!.id
            ? { ...a, assignment_id: audit.at(-2)!.assignment_id }
            : a,
        ),
      ),
    ).toBe(false);
    expect(
      assessment.history.find(
        (step) => step.action === 'Screen evidence · epidemiology',
      )?.result,
    ).toMatch(/over 25/i);
    expect(
      verifyResearch(assessment, scope.evidenceFingerprint, captures),
    ).toBe(false);
    const cited = child.assessment!.coverage!.readings![0]!;
    const usual = {
      ...cited,
      scenario: 'usual' as const,
      mentionedMonth: 'July' as const,
    };
    const changed = { ...usual, scenario: 'intervention' as const };
    const reasonFor = (candidate: typeof cited) =>
      screeningDecision(
        'statistics',
        {
          ...assessment,
          coverage: { ...assessment.coverage!, readings: [usual, candidate] },
        },
        audit.find((a) => a.id === screen.proposal.id)!,
      ).reason;
    expect(reasonFor(changed)).toMatch(/Reported arms/);
    expect(reasonFor({ ...changed, mentionedMonth: 'September' })).toMatch(
      /No matching pair/,
    );
    expect(reasonFor({ ...changed, locator: 'other sentence' })).toMatch(
      /No matching pair/,
    );
    for (const change of [
      { citation: '[22]' },
      { rawSha256: 'a'.repeat(64) },
      { value: 6400 },
      { year: 2014 },
    ]) {
      expect(
        mortalityCitation(scope, [{ ...cited, ...change }], captures),
      ).toBeUndefined();
    }
    for (const question of [
      'Malaysia haze in September 2015',
      'Klang haze in 2015',
      'Malaysia haze in 2016',
    ]) {
      expect(
        mortalityCitation({ ...scope, question }, [cited], captures),
      ).toBeUndefined();
    }
    const linked = child.assessment!.coverage!.primaryStudy!;
    expect(
      referencedStudy(
        scope,
        [cited],
        captures.filter((a) => a.id !== linked.supplementId),
      ),
    ).toBeUndefined();
    expect(
      referencedStudy(
        scope,
        [cited],
        captures.map((a) =>
          a.id === linked.sourceId ? { ...a, dependencies: [] } : a,
        ),
      ),
    ).toBeUndefined();
    expect(task.result?.answer).toMatch(/1,700.*11,300/);
    expect(task.result?.answer).not.toMatch(/highest potential|most robust/);
    expect(reads.filter((id) => id === 'PMC6417846')).toHaveLength(1);
    expect(child.assessment?.baseline).toBeNull();
    expect(child.assessment?.scientificallyQualified).toBe(false);
  },
  60000,
);

it.runIf(process.env.HAZE_CHECK_EPISODE === 'true')(
  'follows a real catalog discovery into a separate historical investigation',
  async () => {
    const offline = !!process.env.HAZE_KOPLITZ_2016_DIRECTORY;
    const { runtime, parent, child, task, episode, regional, scheduledFor } =
      await runChain(
        true,
        offline,
        process.env.HAZE_CHECK_REGIONAL_CHAIN === 'true',
      );
    const describeRun = (item: typeof child) => ({
      investigation: item.id,
      task: item.task_id,
      question: item.assessment?.input.question,
      sources: item.sources.flatMap((ref) => {
        const a = runtime.store.artifact(ref.id, identity, ref);
        const doc = original(a);
        if (doc)
          return [
            {
              ...ref,
              source: doc.source_url,
              hash: doc.raw_sha256,
              archive: doc.source_version?.pmc_archive,
            },
          ];
        const search = webSearchCaptureSchema.safeParse(a.content).data;
        if (search)
          return [
            {
              ...ref,
              source: search.query,
              hash: search.response_sha256,
              archive: undefined,
            },
          ];
        return [];
      }),
      coverage: item.assessment?.coverage,
      checks: item.assessment?.history,
      screening: item.assessment?.screening,
      questions: item.assessment?.leads?.map((l) => l.question),
      baseline: item.assessment?.baseline,
      qualified: item.assessment?.scientificallyQualified,
      gaps: item.assessment?.gaps,
    });
    await writeFile(
      regional
        ? 'tmp/malaysia-regional-chain.json'
        : 'tmp/malaysia-episode-chain.json',
      JSON.stringify(
        {
          purpose: regional
            ? 'Three investigations with public catalogue searches, isolated state and a scripted Manager. The final scheduled check was brought forward. No scientific approval.'
            : 'Two research investigations with public online sources, isolated state and a scripted Manager. No scientific approval.',
          primarySourceTransport: offline
            ? 'Locally retained Columbia repository PDFs with exact SHA-256 checks.'
            : 'Live download attempt.',
          discovery: describeRun(parent),
          link: episode.discovery,
          reopened: task.original_request.context_refs,
          followUp: describeRun(child),
          ...(regional
            ? {
                scheduledFor,
                trigger: regional.trigger_code,
                regional: describeRun(regional),
                regionalAnswer: runtime.store.read(regional.task_id, identity)
                  .result?.answer,
              }
            : {}),
          answer: task.result?.answer,
        },
        null,
        2,
      ) + '\n',
    );
    expect(task.original_request.context_refs).toContainEqual(
      episode.discovery!.source,
    );
    expect(child.assessment?.scientificallyQualified).toBe(false);
  },
  975000,
);
