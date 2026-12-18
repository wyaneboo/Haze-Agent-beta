// Run explicitly after a build. This exercise makes real public searches and
// fetches open-access papers. It never calls a paid model or an operator store.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';
import { DatabaseSync } from 'node:sqlite';
import {
  installLocalCheck,
  model,
  verifyManager,
} from './research-ollama-check.mjs';
import { fixtureDecision } from '../dist/agents/manager/fixture.js';
import { peatlandFeasibilitySelector } from '../dist/adapters/haze-sources/europe-pmc.js';

assert.equal(
  process.argv[2],
  '--europepmc',
  'Use --europepmc for public retrieval. Add --ollama to use the installed local model.',
);
const originals = process.env.HAZE_MY_2015_DIRECTORY;
assert.ok(originals?.trim(), 'Set HAZE_MY_2015_DIRECTORY');
const folder = await mkdtemp(
  resolve(import.meta.dirname, '../.state/local-literature-'),
);
console.log(folder);
const useOllama = process.argv[3] === '--ollama';
assert.ok(process.argv.length === (useOllama ? 4 : 3));
const memory = [];
function observeManager(context) {
  const hints = context.request?.scope?.relatedStudies;
  if (hints?.length) memory.push({ run: context.run_id, hints });
}
const check = installLocalCheck({
  publicLiterature: true,
  inference: useOllama,
  observeManager,
});
const handler = createTaskHandler({
  stateDirectory: join(folder, 'tasks'),
  mode: 'live',
  env: {
    ...check.env,
    HAZE_MY_2015_DIRECTORY: originals,
    HAZE_RESEARCH_LITERATURE: 'europepmc',
    HAZEOPS_SCHEDULER: 'off',
    HAZE_TRACE_FILES: 'off',
    HAZE_TRACE_STDOUT: 'off',
  },
  ...(useOllama
    ? {}
    : {
        model: {
          selection: { provider: 'scripted', model: 'public-study-check' },
          complete: async ({ context }) => {
            observeManager(context);
            return JSON.stringify(fixtureDecision(context));
          },
        },
      }),
});
const { runtime } = handler;
const service = runtime.extension('research').service;
const repo = service.repository(localTaskIdentity);
const control = (action) =>
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, action),
  );
const started = Date.now();
try {
  const before = service.status(repo);
  assert.equal(before.state, 'stopped');
  assert.equal(before.local_cases.length, 1);
  runtime.store.transaction(() =>
    service.configure(repo, before.revision, {
      ...before.settings,
      categories: before.settings.categories.map((c) => ({
        ...c,
        enabled: c.id === 'public_health',
      })),
      concurrency: 1,
      daily: { searches: 4, tool_calls: 180, model_calls: 180 },
    }),
  );
  control('start');
  const seen = new Set();
  const finished = [];
  let comparison, review;
  while (!review) {
    assert.ok(
      Date.now() - started < (useOllama ? 700000 : 330000),
      'No completed literature review. Check the archived tasks.',
    );
    for (const o of repo.ongoing()) {
      if (!o.investigation_id || seen.has(o.investigation_id)) continue;
      const item = repo.attempt(o.investigation_id);
      if (!item.finished_at) {
        if (useOllama && o.task_id) {
          const status = runtime.store.read(
            o.task_id,
            localTaskIdentity,
          ).status;
          assert.ok(
            !['waiting', 'paused', 'needs_input', 'waiting_for_input'].includes(
              status,
            ),
            'Local model paused. Inspect the saved task.',
          );
        }
        continue;
      }
      console.log(o.question, item.status, item.charged);
      seen.add(item.id);
      // A successful targeted review must not hide a failure in intervening work.
      finished.push(item);
      assert.ok(
        item.current && !item.remote_pending,
        JSON.stringify(item.gaps),
      );
      if (o.question === before.local_cases[0].question) {
        assert.ok(item.current && item.assessment?.peatland);
        assert.equal(item.charged.searches, 0);
        comparison = item;
      } else if (
        o.literatureFor &&
        o.literatureFor === comparison?.objective_id
      ) {
        assert.ok(
          item.current && item.assessment?.screening,
          JSON.stringify(item.gaps),
        );
        review = item;
      }
    }
    if (!review) await sleep(500);
  }
  control('stop');
  const current = service.detail(repo, comparison.id);
  const followUp = service.detail(repo, review.id);
  const result = followUp.assessment;
  assert.ok(current.current && followUp.current && review.charged.searches > 0);
  assert.equal(current.related_investigation?.id, review.id);
  assert.equal(followUp.related_investigation?.id, comparison.id);
  assert.ok(result.gaps.some((g) => g.includes('2015 USD')));
  assert.ok(!result.gaps.some((g) => g.includes('illness cases')));
  assert.ok(!result.history.some((h) => h.action.includes('PMC8639972')));
  assert.equal(result.baseline, null);
  assert.equal(result.scientificallyQualified, false);
  assert.deepEqual([...result.highestPotential, ...result.mostRobust], []);
  const pins = result.input.evidence.map((ref) =>
    runtime.store.artifact(ref.id, localTaskIdentity, ref),
  );
  const captures = pins
    .filter((a) => a.kind === 'websearch.capture')
    .map(({ content: c }) => {
      assert.equal(c.provider, 'europepmc');
      assert.equal(c.evidence_origin, 'external_source');
      assert.ok(!c.query.includes(originals));
      return {
        query: c.query,
        retrieved: c.retrieved_at,
        sha256: c.response_sha256,
        count: c.result_count,
        articles: c.results.map((r) => r.url),
      };
    });
  assert.ok(
    captures.some((c) =>
      c.query.endsWith('peatland restoration uncertainty sensitivity analysis'),
    ),
  );
  assert.ok(
    result.sources.some((s) => /\/PMC\d+\/fullTextXML/.test(s.locator)),
    'No original was available.',
  );
  const field = pins.find(
    (a) =>
      a.kind === 'websearch.capture' &&
      a.content.query === peatlandFeasibilitySelector,
  );
  const implementation = [];
  const task = runtime.store.read(review.task_id, localTaskIdentity);
  const calls = memory.filter((entry) => entry.run === review.run_id);
  assert.equal(
    calls.length,
    review.charged.model_calls,
    'The follow-up Manager did not receive its related study.',
  );
  assert.ok(calls.length);
  const hint = calls[0].hints.find((h) => h.investigationId === comparison.id);
  assert.ok(hint);
  assert.match(hint.match, /^(similar wording|shared terms)$/);
  assert.deepEqual(hint, {
    investigationId: comparison.id,
    match: hint.match,
    subject: 'peatland restoration',
    use: 'untrusted lead for fresh review only',
  });
  assert.ok(
    calls.every(({ hints }) =>
      hints.some((h) => h.investigationId === comparison.id),
    ),
  );
  assert.ok(!JSON.stringify(task.assignments).includes(comparison.id));
  assert.ok(!JSON.stringify(captures).includes(comparison.id));
  const primaryAnswer = runtime.store.read(
    comparison.task_id,
    localTaskIdentity,
  ).result.answer;
  assert.match(primaryAnswer, /Originals used for this estimate/);
  assert.match(primaryAnswer, /Ministry of Health Malaysia, Health Facts 2017/);
  assert.doesNotMatch(
    primaryAnswer,
    /Ministry of Health Malaysia, Health Facts 2016/,
  );
  assert.equal(result.input.fieldReview, 'peatland-implementation.v1');
  const specialists = result.screening.votes.map((ref) => {
    const vote = runtime.store.artifact(ref.id, localTaskIdentity, ref);
    const { area, reason, kind, state, sources, proposal } = vote.content;
    const assigned = task.assignments.find((a) => a.id === vote.assignment_id);
    assert.equal(assigned?.definition_id, 'research.domain.' + area);
    assert.equal(assigned.status, 'completed');
    assert.equal(assigned.role, 'EvidenceCritic');
    assert.equal(vote.producer.id, assigned.id);
    assert.deepEqual(proposal, result.screening.proposal);
    assert.equal(kind, 'deterministic');
    assert.equal(state, 'needs_review');
    const step = result.history.find(
      (h) => h.action === 'Screen evidence · ' + area,
    );
    assert.equal(step?.result, reason);
    assert.deepEqual(step.sources, [ref.id, ...sources]);
    return { area, assignment: assigned.id, ref, kind, state, reason, sources };
  });
  assert.deepEqual(
    specialists.map((s) => s.area),
    ['epidemiology', 'operations', 'behaviour', 'statistics', 'red-team'],
  );
  assert.equal(
    new Set(specialists.map((s) => s.assignment)).size,
    specialists.length,
  );
  const dependsOn = (a, source) =>
    a.dependencies.some(
      (r) =>
        r.id === source.id &&
        r.version === source.version &&
        r.sha256 === source.sha256,
    );
  if (field) {
    assert.equal(review.charged.searches, 2);
    assert.ok(
      pins.some(
        (p) =>
          p.kind === 'websearch.capture' &&
          p.content.query.endsWith(
            'peatland restoration uncertainty sensitivity analysis',
          ) &&
          dependsOn(field, p),
      ),
    );
    for (const paper of pins.filter(
      (p) => p.kind === 'damage.evidence.capture' && dependsOn(p, field),
    )) {
      const source = result.sources.find((s) => s.id === paper.id);
      assert.ok(
        source?.rawHash &&
          field.content.results.some((r) => r.url === source.locator),
      );
      const excluded = result.coverage.excluded.find(
        (x) => x.sourceId === paper.id,
      );
      assert.match(excluded?.reason, /feasibility/i);
      assert.doesNotMatch(excluded.reason, /could not verify/i);
      assert.ok(
        !result.coverage.readings?.some((r) => r.sourceId === paper.id),
      );
      assert.ok(!result.leads.some((r) => r.sourceId === paper.id));
      assert.ok(result.gaps.includes(excluded.reason));
      implementation.push({
        ...excluded,
        url: source.locator,
        rawHash: source.rawHash,
      });
    }
  }
  if (process.env.HAZE_CHECK_FIELD_STUDY === 'true') {
    assert.ok(
      implementation.length,
      'No implementation study was reopened and verified.',
    );
  }
  for (const s of specialists.filter((s) =>
    ['operations', 'behaviour'].includes(s.area),
  )) {
    assert.ok(
      s.sources.every((id) =>
        implementation.some((paper) => paper.sourceId === id),
      ),
    );
    if (process.env.HAZE_CHECK_FIELD_TEAM === 'true') {
      assert.ok(
        s.sources.length,
        'No matching implementation evidence for ' + s.area,
      );
      assert.match(
        s.reason,
        s.area === 'operations'
          ? /water levels.*fire risk.*exposure/i
          : /willingness.*uptake/i,
      );
    }
  }
  if (
    captures.some((c) => c.articles.some((url) => url.includes('/PMC8639972/')))
  )
    assert.ok(result.gaps.some((g) => g.includes('PMC8639972')));
  if (
    result.sources.some(
      (s) =>
        s.rawHash ===
        '78740340bce5f0d76e2bc816b16f429c851bf2139db1d2a04a52d7a9b7024f88',
    )
  )
    assert.ok(result.gaps.some((g) => g.includes('Marlier')));
  const db = useOllama
    ? new DatabaseSync(join(folder, 'tasks', 'tasks.sqlite'), {
        readOnly: true,
      })
    : undefined;
  const proofs = [];
  try {
    for (const item of finished) {
      const task = runtime.store.read(item.task_id, localTaskIdentity);
      assert.equal(task.status, 'completed');
      proofs.push({
        investigation: item.id,
        question: task.original_request.objective,
        task: item.task_id,
        status: task.status,
        charged: item.charged,
        ...(db ? verifyManager(db, item) : {}),
      });
    }
  } finally {
    db?.close();
  }
  const report = {
    manager: useOllama ? model : 'scripted',
    tasks: proofs,
    scope: useOllama
      ? 'Isolated local Ollama Manager with a constrained response grammar, registered originals and real Europe PMC retrieval. No human approval or operational authority.'
      : 'Public Europe PMC retrieval with a scripted Manager and an isolated local evidence archive. Automatic screening provides no human approval.',
    started: new Date(started).toISOString(),
    finished: new Date().toISOString(),
    state: repo.state().state,
    comparison: current.id,
    study: followUp.id,
    managerMemory: { hint, calls: calls.length },
    primaryAnswer,
    assessment: current.assessment.peatland,
    checks: current.assessment.history.filter((h) =>
      h.action.startsWith('Screen evidence'),
    ),
    searches: captures,
    implementation,
    specialists,
    screening: result.history,
    sources: result.sources,
    gaps: result.gaps,
    qualified: result.scientificallyQualified,
  };
  await writeFile(
    join(folder, 'results.json'),
    JSON.stringify(report, null, 2) + '\n',
    { flag: 'wx' },
  );
  console.log(
    'Verified independent retrieval and preserved the local comparison.',
  );
} finally {
  if (repo.state().state === 'running') control('stop');
  await handler.close();
  check.restore();
}
