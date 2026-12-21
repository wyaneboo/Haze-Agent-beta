// After npm run build and installing frontend dependencies, run
// npm exec --package=@playwright/cli -- node scripts/verify-research-browser.mjs
// Use an installed Playwright Chromium or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.
// Add --openai for a question-only 2015 @task with verified OpenAI receipts.
// With no flags the browser uses only deterministic software tests.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createServer as createVite } from 'vite';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';
import { createExecutionRegistry } from '../dist/composition.js';
import { fixtureDecision } from '../dist/agents/manager/fixture.js';
import { installResearchCheck } from './research-openai-check.mjs';

const interactive = !!parseArgs({
  options: { openai: { type: 'boolean' } },
}).values.openai;
if (interactive)
  assert.ok(
    process.env.HAZE_MY_2015_DIRECTORY?.trim(),
    'Set HAZE_MY_2015_DIRECTORY to run the OpenAI chat exercise.',
  );
const check = installResearchCheck({ openai: interactive });
const apiFetch = globalThis.fetch;
if (interactive) await mkdir('tmp', { recursive: true });

const require = createRequire(import.meta.url);
const { chromium } = require(
  require.resolve('playwright', {
    paths: [import.meta.dirname, ...process.env.PATH.split(delimiter)],
  }),
);
const temp = await mkdtemp(join(tmpdir(), 'haze-research-browser-'));
const errors = [];
const settings = [
  ['Shared objection deadline (minutes)', '45'],
  ['Objection rounds', '3'],
  ['Idle check (minutes)', '17'],
];
const button = (root, name) => root.getByRole('button', { name, exact: true });
const link = (root, name) => root.getByRole('link', { name, exact: true });
const workspace = (page) =>
  page.getByRole('region', { name: 'Research workspace' });

function backend({
  folder,
  queued,
  article = false,
  reopen = false,
  openai = false,
} = {}) {
  // A fixture can finish between two renders without making a model call.
  // Hold its first assignment at a cancellable boundary until the pause.
  const registry = queued
    ? createExecutionRegistry({ mode: 'fixture', env: {} })
    : undefined;
  if (registry) {
    const scope = registry.definitions.get('research.scope');
    assert.ok(scope);
    registry.definitions.set(scope.id, {
      ...scope,
      async execute({ context: { signal } }) {
        signal.throwIfAborted();
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          }),
        );
      },
    });
  }
  return createTaskHandler({
    mode: folder || article ? 'live' : 'fixture',
    stateDirectory: join(
      temp,
      reopen
        ? 'follow-up'
        : article
          ? 'article'
          : openai
            ? 'interactive'
            : folder
              ? 'originals'
              : queued
                ? 'budget'
                : 'state',
    ),
    ...(queued
      ? {
          dispatchTask(id, dispatch) {
            queued.push(id);
            dispatch();
          },
          registry,
        }
      : {}),
    env: {
      ...(openai ? check.env : {}),
      HAZE_TRACE_FILES: 'off',
      HAZE_TRACE_STDOUT: 'off',
      ...(folder || article
        ? {
            ...(folder ? { HAZE_MY_2015_DIRECTORY: folder } : {}),
            HAZEOPS_SCHEDULER: 'off',
            HAZE_RESEARCH_LITERATURE: 'europepmc',
          }
        : {}),
    },
    ...((folder || article) && !openai
      ? {
          model: {
            selection: { provider: 'scripted', model: 'browser-test-manager' },
            complete: async ({ context }) =>
              JSON.stringify(fixtureDecision(context)),
          },
        }
      : {}),
    trace: { directory: join(temp, 'logs') },
  });
}

// Fictional studies from the isolated episode handoff test. Only this
// workspace gets these responses. No request is forwarded to the internet.
function articleCatalog() {
  const root = 'https://www.ebi.ac.uk/europepmc/webservices/rest/';
  const studies = new Map([
    [
      'PMC9101',
      [
        'Mortality in Malaysia',
        'In Malaysia in 2015, the study estimated 54 haze deaths (95% CI 31–72) under usual management and 38 haze deaths (95% CI 25–50) with indoor air filtration.',
      ],
    ],
    [
      'PMC9102',
      [
        'Costs of restoring peatlands',
        'The 2015 fires caused economic losses associated with health impacts (US$2 billion), with US$0.8 billion for Malaysia and US$1.2 billion for Indonesia.</p><p>We estimated the impact of peatland restoration on fire losses.',
      ],
    ],
    [
      'PMC9103',
      [
        'Local haze precautions',
        'Researchers tested paid rest breaks to reduce haze exposure in Klang in 2017.',
      ],
    ],
    [
      'PMC9104',
      [
        'Haze mortality in Malaysia in 2015',
        'Researchers investigated haze mortality in Malaysia in 2015 but found no attributable baseline.',
      ],
    ],
    [
      'PMC9105',
      [
        'Peatland restoration and haze mortality in 2015',
        'A study of peatland restoration and haze in Malaysia in 2015 found no benefit in mortality.',
      ],
    ],
  ]);
  const queries = [];
  const reads = [];
  return {
    queries,
    reads,
    response(url) {
      if (url.href.startsWith(root + 'search?')) {
        const terms = url.searchParams.get('query');
        if (
          !terms?.startsWith('OPEN_ACCESS:Y AND IN_EPMC:Y AND ') ||
          url.searchParams.get('format') !== 'json' ||
          url.searchParams.get('resultType') !== 'core'
        )
          return;
        queries.push(terms);
        const ids =
          queries.length === 1
            ? ['PMC9101', 'PMC9102', 'PMC9103']
            : terms.includes('"peatland restoration"')
              ? ['PMC9105']
              : ['PMC9101', 'PMC9104'];
        const result = ids.map((pmcid) => ({
          id: pmcid.slice(3),
          pmcid,
          source: 'MED',
          title: studies.get(pmcid)[0],
          isOpenAccess: 'Y',
          inEPMC: 'Y',
          firstPublicationDate: '2021-04-18',
          abstractText: 'Malaysia haze mortality research.',
        }));
        return Response.json({
          hitCount: result.length,
          resultList: { result },
        });
      }
      const id = url.pathname.split('/').at(-2);
      if (!studies.has(id) || url.href !== root + id + '/fullTextXML') return;
      reads.push(id);
      return new Response(
        '<article><body><p>' + studies.get(id)[1] + '</p></body></article>',
        {
          headers: { 'content-type': 'application/xml' },
        },
      );
    },
  };
}

async function checkArticleReview(page, catalog) {
  const command = '@task Research haze deaths in Malaysia in 2015.';
  const draft = page.getByRole('textbox', {
    name: 'Your message to the Manager',
  });
  const download = async (label) => {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      link(page, label).click(),
    ]);
    return JSON.parse(await readFile(await file.path(), 'utf8'));
  };
  await page.goto('/dashboard');
  await draft.fill(command);
  await button(page, 'Send').click();
  await link(page, 'Open Manager workspace').first().click();
  await link(workspace(page), 'Damage Appraisal').click();
  const form = await download('Download blank response 1 (JSON)');
  const saved = await download('Download research JSON');
  assert.equal(saved.current, true);
  assert.equal(saved.id, new URL(page.url()).searchParams.get('investigation'));
  assert.deepEqual(form.subject, saved.article_review.subjects[0]);
  assert.equal(form.subject.investigationId, saved.id);
  assert.equal(form.subject.assessmentSha256, saved.assessment.sha256);
  assert.equal(form.subject.usual.value, 54);
  assert.equal(form.subject.intervention.value, 38);
  assert.equal(form.verdict, '');
  assert.equal(form.reviewer.independent, false);
  assert.ok(catalog.queries.length && catalog.reads.includes('PMC9101'));
  const before = structuredClone({
    queries: catalog.queries,
    reads: catalog.reads,
  });
  const posts = [];
  const track = (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === 'POST' &&
      ['/api/manager/chat', '/api/artifacts'].includes(path)
    )
      posts.push(path);
  };
  page.on('request', track);
  await link(page, 'Prepare article review in Manager').click();
  await page.getByText('Attach the completed article response').waitFor();
  assert.equal(await draft.inputValue(), command);
  assert.equal(await draft.isEditable(), false);
  assert.ok(await button(page, 'Send').isDisabled());
  assert.deepEqual(posts, []);
  const decision = {
    ...form,
    reviewer: {
      name: 'Fictional reviewer',
      qualification: 'Automated browser check only',
      disclosure: 'Fictional exercise',
      independent: true,
    },
    verdict: 'applicable',
    population: 'Residents of Malaysia',
    comparator: 'Usual management',
    attribution: '2015 haze',
    reason: 'The two counts describe the same simulated cohort.',
    limitations: ['No joint uncertainty'],
    decidedAt: saved.finished_at,
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const [upload] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/artifacts'),
    page.locator('#manager-task-source').setInputFiles({
      name: 'fictional-article-response.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(decision)),
    }),
  ]);
  const { id, version, sha256 } = await upload.json();
  await button(page, 'Remove').first().waitFor();
  assert.deepEqual(posts, ['/api/artifacts']);
  const [request] = await Promise.all([
    page.waitForRequest(
      (r) => new URL(r.url()).pathname === '/api/manager/chat',
    ),
    button(page, 'Send').click(),
  ]);
  assert.equal(request.postDataJSON().message, command);
  assert.deepEqual(request.postDataJSON().context_refs, [
    { id, version, sha256 },
  ]);
  // The dashboard can retain the earlier task card alongside the new one.
  await link(page, 'Open Manager workspace')
    .and(page.locator('a:not([href="/manager/' + saved.task_id + '"])'))
    .first()
    .click();
  await link(workspace(page), 'Damage reduction').click();
  const title = page.getByRole('heading', {
    name: 'Conditional article comparison',
  });
  await title.waitFor();
  const comparison = title.locator('..');
  await comparison.getByText('Reviewer opinion · applicable').waitFor();
  await comparison.getByText('16 fewer deaths', { exact: true }).waitFor();
  await comparison.getByText(/29\.63% lower/).waitFor();
  await comparison.getByText(/Reviewer identity remains unverified/).waitFor();
  assert.equal(
    await page.getByText(/Highest potential|Most robust/i).count(),
    0,
  );
  const reviewed = await download('Download research JSON');
  assert.notEqual(reviewed.task_id, saved.task_id);
  assert.equal(reviewed.predecessor, saved.id);
  assert.equal(reviewed.article_review, undefined);
  assert.equal(reviewed.assessment.status, 'gap');
  assert.equal(reviewed.assessment.coverage.articleComparison.reviewId, id);
  assert.equal(reviewed.assessment.coverage.articleComparison.avoided, 16);
  for (const key of ['candidates', 'highestPotential', 'mostRobust'])
    assert.deepEqual(reviewed.assessment[key], []);
  assert.deepEqual({ queries: catalog.queries, reads: catalog.reads }, before);
  assert.deepEqual(posts, ['/api/artifacts', '/api/manager/chat']);
  page.off('request', track);
  console.log(
    'Passed fictional article download, explicit Manager review and unranked comparison without a second search or download.',
  );
}

const malaysiaPrompt =
  '@task How could Malaysia have reduced health losses from haze in 2015 by at least 10%?';

async function sendOpenAITask(page) {
  const service = handler.runtime.extension('research').service;
  const status = service.status(service.repository(localTaskIdentity));
  assert.equal(status.state, 'stopped');
  for (const role of ['one_off', 'scheduled'])
    assert.deepEqual(status.manager_models[role], {
      provider: 'openai',
      model: check.model,
      connection: 'network',
    });
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === '/api/manager/chat',
    ),
    button(page, 'Send').click(),
  ]);
  assert.equal(response.status(), 200);
  const request = response.request().postDataJSON();
  assert.equal(request.message, malaysiaPrompt);
  assert.ok(!request.context_refs?.length && !request.nightshift_tools?.length);
  const last = JSON.parse((await response.text()).trim().split('\n').at(-1));
  const reply = last.type === 'result' ? last.response : last;
  assert.equal(reply.kind, 'task_admitted');
  return reply.task.task_id;
}

async function waitForOpenAITask(taskId) {
  const { runtime } = handler;
  const service = runtime.extension('research').service;
  const repo = service.repository(localTaskIdentity);
  const deadline = Date.now() + 315000;
  while (Date.now() < deadline) {
    assert.equal(repo.state().state, 'stopped');
    const task = runtime.store.read(taskId, localTaskIdentity);
    assert.ok(
      ['queued', 'running', 'completed'].includes(task.status),
      'Interactive Manager stopped at ' +
        task.status +
        '. ' +
        (task.error?.message ?? task.questions.at(-1)?.question ?? ''),
    );
    const item = repo.byTask(taskId);
    assert.equal(item?.owned, false, 'Expected a one-off research task.');
    if (item.finished_at) {
      assert.equal(task.status, 'completed');
      assert.equal(item.status, 'gap');
      assert.ok(item.current && !item.remote_pending);
      assert.equal(item.charged.searches, 0);
      assert.equal(item.assessment.input.mode, 'live');
      assert.equal(item.assessment.peatland.avoidedUSD, 320000000);
      assert.equal(item.assessment.screening.votes.length, 4);
      return item;
    }
    await sleep(750);
  }
  throw new Error('The OpenAI chat exercise exceeded its deadline.');
}

function openAIProof(item, record) {
  assert.equal(record.task_id, item.task_id);
  assert.equal(record.id, item.id);
  assert.deepEqual(record.assessment.peatland, item.assessment.peatland);
  assert.deepEqual(record.assessment.mostRobust, []);
  const db = new DatabaseSync(join(temp, 'interactive', 'tasks.sqlite'), {
    readOnly: true,
  });
  try {
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM research_investigations').get().n,
      1,
    );
    const proof = check.verifyManager(db, item);
    const routes = handler.runtime.store.modelRoutes.snapshot(
      item.run_id,
    ).routes;
    assert.ok(
      proof.routeId &&
        Object.values(routes).every(
          (route) => route.route_id === proof.routeId,
        ),
      'Every admitted role must use the verified OpenAI route.',
    );
    assert.ok(proof.publishedAnswer.includes(item.assessment.gaps[0]));
    return {
      scope:
        'One operator request from the dashboard to both damage previews. No scheduled work, online retrieval, human approval or field action.',
      provider: 'openai',
      model: check.model,
      apiCalls: check.apiCalls,
      structuredCalls: check.structuredCalls,
      blockedRequests: check.externalAttempts,
      state: 'stopped',
      message: malaysiaPrompt,
      task: item.task_id,
      investigation: item.id,
      started: item.started_at,
      finished: item.finished_at,
      charged: item.charged,
      ...proof,
      comparison: record.assessment.peatland,
      gaps: record.assessment.gaps,
      qualified: record.assessment.scientificallyQualified,
    };
  } finally {
    db.close();
  }
}

async function checkMalaysianOriginals(page) {
  await page.setViewportSize({ width: 1060, height: 1480 });
  await page.goto('/dashboard');
  await page
    .getByRole('textbox', { name: 'Your message to the Manager' })
    .fill(malaysiaPrompt);
  const taskId = interactive ? await sendOpenAITask(page) : undefined;
  if (!interactive) await button(page, 'Send').click();
  await link(page, 'Open Manager workspace').first().click();
  const panel = workspace(page);
  await panel
    .getByText(/Europe PMC searches academic literature only/)
    .waitFor();
  if (interactive) {
    const label = panel
      .locator('p')
      .filter({ hasText: 'One-off haze research' });
    const text = await label.innerText();
    assert.ok(text.includes('OpenAI') && text.includes(check.model));
  }
  const item = interactive ? await waitForOpenAITask(taskId) : undefined;
  await link(panel, 'Damage Appraisal').click();
  const title = page.getByRole('heading', {
    name: /2015 peatland restoration scenario/,
  });
  await title.waitFor();
  if (item)
    await page.waitForURL(
      '/damage-account/' + taskId + '?investigation=' + item.id,
    );
  await link(page.locator('article'), 'Damage reduction').click();
  await title.waitFor();
  if (item)
    await page.waitForURL(
      '/damage-reduction/tasks/' + taskId + '?investigation=' + item.id,
    );
  const valuation = page.getByRole('region', {
    name: 'Malaysian health valuation',
  });
  for (const quantity of [
    '1,300,000,000',
    '980,000,000',
    '320,000,000',
    '41.69',
    '31.42',
    '10.26',
  ])
    await valuation.getByText(quantity, { exact: true }).waitFor();
  await page.getByText('No independent expert approval for this use').waitFor();
  await page.getByText('How the target was checked').click();
  await page
    .getByText(/23\.2% to 26\.4%/)
    .first()
    .waitFor();
  await page.getByText('thesis, Figure 4.5', { exact: true }).waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    link(page, 'Download research JSON').click(),
  ]);
  const record = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(record.assessment.synthetic, false);
  assert.equal(record.assessment.scientificallyQualified, false);
  assert.deepEqual(record.assessment.highestPotential, []);
  assert.equal(record.assessment.peatland.edition, 2017);
  assert.equal(record.assessment.peatland.precision.rangeOverlap, true);
  assert.equal(record.assessment.peatland.precision.outcome, 'above');
  const regional = record.regional_model_check;
  assert.equal(regional.geography, 'Equatorial Asia');
  assert.equal(regional.ranking_eligible, false);
  assert.equal(regional.monthly.attributable, 44041);
  assert.equal(regional.fortnightly.attributable, 55819);
  assert.deepEqual(regional.restoration, { remaining: 43905, avoided: 11914 });
  assert.deepEqual(regional.approximation, {
    remaining: 43530,
    avoided: 12289,
  });
  const summary = page
    .locator('summary')
    .filter({ hasText: 'Regional mortality check' });
  const details = summary.locator('..');
  assert.equal(await details.getAttribute('open'), null);
  await summary.click();
  const text = await details.innerText();
  for (const value of [
    '44,041',
    '55,819',
    '11,914',
    '12,289',
    'excluded from action rankings',
  ])
    assert.ok(text.includes(value), value);
  const references = await details
    .getByRole('link')
    .evaluateAll((links) => links.map((a) => a.hash));
  assert.deepEqual(
    references,
    ['thesis', 'study', 'supplement'].map(
      (key) => '#source-' + record.assessment.peatland.sourceIds[key],
    ),
  );
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 1480 });
    await details.scrollIntoViewIfNeeded();
    assert.ok(
      await details
        .getByRole('region')
        .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
    );
    if (process.env.HAZE_EXPORT_REPLAY === 'true')
      await details.screenshot({
        path: 'tmp/regional-check-' + width + '.png',
      });
  }
  await page.setViewportSize({ width: 1060, height: 1480 });
  await summary.click();
  for (const id of Object.values(record.assessment.peatland.sourceIds)) {
    assert.ok(
      record.assessment.sources.some(
        (source) => source.id === id && source.rawHash?.length === 64,
      ),
    );
    assert.equal(await page.locator('[id="source-' + id + '"]').count(), 1);
  }
  if (process.env.HAZE_EXPORT_REPLAY === 'true') {
    await title.locator('..').scrollIntoViewIfNeeded();
    await title.locator('..').screenshot({
      path: interactive
        ? 'tmp/malaysia-2015-interactive-preview.png'
        : 'tmp/malaysia-2015-preview.png',
    });
  }
  const expected = page.url();
  await page.goto('/manager');
  const heading = workspace(page).getByText('Research library', {
    exact: true,
  });
  await heading.click();
  const library = heading.locator('..');
  const kind = library.getByRole('combobox', { name: 'Record type' });
  await button(library, 'Open investigation').first().waitFor();
  await library
    .getByRole('searchbox', { name: 'Search research library' })
    .fill('peatland restoration');
  await button(library, 'Search').click();
  for (const choice of ['plan', 'action', 'simulation']) {
    await kind.selectOption({ value: choice });
    if (choice === 'plan') {
      await library
        .getByText('No matching records.', { exact: true })
        .waitFor();
      continue;
    }
    await library.getByText(choice, { exact: true }).waitFor();
    await library
      .getByText(/Independent review pending.*24\.6%.*10\.26/)
      .waitFor();
    assert.equal(
      await library
        .getByText(/cases met the target|synthetic exercise/i)
        .count(),
      0,
    );
  }
  if (process.env.HAZE_EXPORT_REPLAY === 'true')
    await library.screenshot({
      path: interactive
        ? 'tmp/malaysia-2015-interactive-library.png'
        : 'tmp/malaysia-2015-library.png',
    });
  await button(library, 'Open investigation').click();
  await link(library, 'Damage reduction').click();
  await title.waitFor();
  assert.equal(page.url(), expected);
  await checkReviewDraft(page);
  if (item) return openAIProof(item, record);
  await checkPairedSubmission(page, record);
  console.log(
    'Passed Malaysia 2015 chat, both previews, original references, JSON download and conditional library reopen with a scripted Manager and the local evidence folder.',
  );
}

// Exercise an ordinary attachment independently of the expert form. Keep the
// invented outcomes confined to the disposable scripted browser workspace.
async function checkPairedSubmission(page, previous) {
  const draft = page.getByRole('textbox', {
    name: 'Your message to the Manager',
  });
  await draft.fill(malaysiaPrompt);
  await page
    .getByText('Attach public evidence to @task', { exact: false })
    .click();
  const data = {
    schema_version: 'haze.research.peatland-pairs.v1',
    case: 'MY-2015-haze-peat-restoration',
    study_sha256:
      '7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86',
    unit: '2015 USD',
    source_locator: 'Fictional browser exercise only',
    issued_at: '2025-01-01T00:00:00Z',
    pairing_basis: 'same-model-draw',
    draws: [
      { id: 'A', baseline: 500, remaining: 550 },
      { id: 'B', baseline: 1000, remaining: 800 },
    ],
  };
  const [upload] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === '/api/artifacts'),
    page.locator('#manager-task-source').setInputFiles({
      name: 'fictional-pairs.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(data)),
    }),
  ]);
  const { id, version, sha256 } = await upload.json();
  await button(page, 'Remove').first().waitFor();
  const [request] = await Promise.all([
    page.waitForRequest(
      (r) => new URL(r.url()).pathname === '/api/manager/chat',
    ),
    button(page, 'Send').click(),
  ]);
  assert.deepEqual(request.postDataJSON().context_refs, [
    { id, version, sha256 },
  ]);
  await link(page, 'Open Manager workspace')
    .and(page.locator('a:not([href="/manager/' + previous.task_id + '"])'))
    .first()
    .click();
  await link(workspace(page), 'Damage reduction').click();
  await page
    .getByText(/2 paired draws issued 2025-01-01.*-10\.00% to 20\.00%/)
    .waitFor();
  await page
    .getByText(/source and pairing remain unverified. These ranges/)
    .waitFor();
  assert.equal(
    await link(page, 'Submitted draws 1').getAttribute('href'),
    '#source-' + id,
  );
  assert.equal(await page.locator('#source-' + id).count(), 1);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    link(page, 'Download research JSON').click(),
  ]);
  const first = JSON.parse(await readFile(await download.path(), 'utf8'));
  const { assessment } = first;
  assert.equal(first.paired_update, true);
  assert.equal(assessment.status, 'gap');
  assert.equal(assessment.scientificallyQualified, false);
  assert.deepEqual(assessment.highestPotential, []);
  assert.deepEqual(assessment.mostRobust, []);
  assert.equal(
    assessment.peatland.avoidedUSD,
    previous.assessment.peatland.avoidedUSD,
  );
  assert.deepEqual(assessment.peatland.paired.sourceIds, [id]);
  assert.equal(assessment.peatland.paired.minAvoidedUSD, -50);
  assert.equal(assessment.peatland.paired.maxAvoidedUSD, 200);
  console.log(
    'Passed fictional paired submission, conditional preview and source-linked export.',
  );
  const initialUrl = page.url();
  const route = '/api/research/objectives/' + first.objective_id + '/paired';
  const posts = [];
  const track = (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && ['/api/artifacts', route].includes(path))
      posts.push(path);
  };
  page.on('request', track);
  await page.getByText('Update paired evidence', { exact: true }).click();
  const uploadNext = page.getByLabel('Paired model results (JSON)');
  await uploadNext.setInputFiles({
    name: 'revised-pairs.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...data,
        issued_at: '2025-02-01T00:00:00Z',
        draws: [{ id: 'A', baseline: 500, remaining: 250 }, data.draws[1]],
      }),
    ),
  });
  assert.deepEqual(posts, []);
  const [admission] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === route),
    button(page, 'Start reassessment').click(),
  ]);
  assert.equal(admission.status(), 201);
  const { task_id } = await admission.json();
  assert.deepEqual(posts, ['/api/artifacts', route]);
  page.off('request', track);
  await link(page, 'Open reassessment in Manager').click();
  await page.waitForURL('/manager/' + task_id);
  await link(workspace(page), 'Damage reduction').click();
  await page.getByRole('heading', { name: 'What changed' }).waitFor();
  const row = page
    .getByRole('row')
    .filter({ hasText: 'Supplied paired range of avoided losses' });
  assert.deepEqual(await row.locator('td').allTextContents(), [
    '-50 to 200',
    '200 to 250',
  ]);
  const [newDownload] = await Promise.all([
    page.waitForEvent('download'),
    link(page, 'Download research JSON').click(),
  ]);
  const revised = JSON.parse(await readFile(await newDownload.path(), 'utf8'));
  assert.equal(revised.predecessor, first.id);
  assert.equal(revised.objective_id, first.objective_id);
  assert.equal(revised.objective_revision, first.objective_revision + 1);
  assert.equal(
    revised.assessment.peatland.avoidedUSD,
    assessment.peatland.avoidedUSD,
  );
  assert.equal(revised.assessment.scientificallyQualified, false);
  await page.goto(initialUrl);
  await page
    .getByText(/2 paired draws issued 2025-01-01.*-10\.00% to 20\.00%/)
    .waitFor();
  assert.equal(
    await page.getByText('Update paired evidence', { exact: true }).count(),
    0,
  );
  console.log(
    'Passed a linked paired release, comparison, fresh export and preserved prior URL.',
  );
}

async function checkReviewDraft(page) {
  const posts = [];
  const track = (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === 'POST' &&
      ['/api/manager/chat', '/api/artifacts'].includes(path)
    )
      posts.push(path);
  };
  page.on('request', track);
  await link(page, 'Prepare review in Manager').click();
  const draft = page.getByRole('textbox', {
    name: 'Your message to the Manager',
  });
  await page
    .getByText('Attach the completed decision · Health Facts 2017')
    .waitFor();
  assert.equal(
    await draft.inputValue(),
    '@task How could Malaysia have reduced health losses from haze in 2015 by at least 10%?',
  );
  assert.ok(await button(page, 'Send').isDisabled());
  assert.deepEqual(posts, []);
  const upload = page.locator('#manager-task-source');
  await upload.waitFor();
  assert.equal(await upload.getAttribute('accept'), '.json');
  await upload.setInputFiles(
    resolve(
      import.meta.dirname,
      '../output/research/Malaysia_Haze_2015/decision-template.json',
    ),
  );
  await page
    .getByText(/Remove this file and choose the completed decision JSON/)
    .waitFor();
  assert.ok(await button(page, 'Send').isDisabled());
  await button(page, 'Cancel review draft').click();
  assert.equal(await draft.inputValue(), '');
  assert.deepEqual(posts, ['/api/artifacts']);
  page.off('request', track);
  console.log(
    'Passed review draft, explicit import and blank decision rejection without sending a task.',
  );
}

async function investigate(page) {
  const prompt =
    '@task How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?';
  await page.goto('/dashboard');
  await page
    .getByRole('textbox', { name: 'Your message to the Manager' })
    .fill(prompt);
  await button(page, 'Send').click();
  await link(page, 'Open Manager workspace').first().click();
  const panel = workspace(page);
  await panel
    .getByText('Synthetic historical exercise', { exact: true })
    .waitFor();
  const task = new URL(page.url()).pathname.split('/').at(-1);
  await link(panel, 'Damage Appraisal').click();
  await page
    .getByRole('heading', { name: 'Damage Appraisal', exact: true })
    .waitFor();
  const appraisal = new URL(page.url());
  assert.equal(appraisal.pathname, '/damage-account/' + task);
  assert.ok(appraisal.searchParams.get('investigation'));
  await page.getByText('Reconstruct the estimate', { exact: true }).waitFor();
  await link(page.locator('article'), 'Damage reduction').click();
  await page
    .getByRole('heading', { name: 'Damage reduction', exact: true })
    .waitFor();
  const reduction = new URL(page.url());
  assert.equal(reduction.pathname, '/damage-reduction/tasks/' + task);
  assert.equal(reduction.search, appraisal.search);
  await page
    .getByText(/100 simulated cases/)
    .first()
    .waitFor();
  await page.getByText(/Highest potential.*provisional/i).waitFor();
  await page.getByText(/Most robust.*provisional/i).waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    link(page, 'Download research JSON').click(),
  ]);
  const record = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(record.id, reduction.searchParams.get('investigation'));
  assert.equal(record.task_id, task);
  assert.equal(record.assessment.synthetic, true);
  assert.equal(record.assessment.manifest.cases.length, 100);
  assert.ok(record.assessment.previousProposals.length);
  assert.ok(record.assessment.reviews.length);
  await page.getByText(/Earlier proposals/).click();
  await page.getByText(/These versions were replaced/).waitFor();
  console.log(
    'Passed chat, appraisal, simulation and provisional leaders on one investigation.',
  );
  await page
    .getByRole('link', { name: /Manager workspace/ })
    .first()
    .click();
  return reduction.href;
}

async function changePolicy(page) {
  const panel = workspace(page);
  await panel.getByText('Advanced settings', { exact: true }).click();
  for (const [name, value] of settings)
    await panel.getByRole('spinbutton', { name, exact: true }).fill(value);
  // No unattended tasks are needed to exercise the control transitions.
  const priorities = panel.getByRole('group', { name: 'Research priorities' });
  for (const box of await priorities.getByRole('checkbox').all())
    await box.uncheck();
  await priorities.getByText(/All categories disabled/).waitFor();
  await button(panel, 'Save settings').click();
  await panel.getByText('Settings saved.', { exact: true }).waitFor();
  for (const name of ['Start Research', 'Pause', 'Resume', 'Stop Research'])
    await button(panel, name).click();
  await button(panel, 'Start Research').waitFor();
  console.log('Passed settings, start, pause, resume and stop.');
}

async function checkBudgetRecovery(page, queued) {
  await page.goto('/manager');
  const panel = workspace(page);
  await button(panel, 'Start Research').waitFor();
  await panel.getByText('Advanced settings', { exact: true }).click();
  const priorities = panel.getByRole('group', { name: 'Research priorities' });
  for (const name of [
    'Mortality',
    'Financial losses',
    'Social welfare',
    'Productivity',
  ])
    await priorities.getByRole('checkbox', { name, exact: true }).uncheck();
  const daily = panel.getByRole('group', { name: 'Daily budget' });
  const model = daily.getByRole('spinbutton', { name: 'Model calls' });
  const searches = daily.getByRole('spinbutton', { name: 'Searches' });
  const draft = daily.getByRole('status');
  const effective = panel.getByRole('status').filter({
    hasText:
      /Daily limits too low.*Model calls \(limit 0, need [1-9]\d*\).*Advanced settings/i,
  });
  await searches.fill('0');
  await model.fill('0');
  await draft
    .filter({ hasText: /Model calls \(limit 0, need [1-9]\d*\)/ })
    .waitFor();
  await button(panel, 'Save settings').click();
  await effective.waitFor();
  assert.equal(await model.inputValue(), '0');
  await button(panel, 'Start Research').click();
  await button(panel, 'Pause').waitFor();
  assert.deepEqual(queued, []);

  // Restore the pooled model allowance, keeping searches explicitly disabled.
  await model.fill('');
  await draft.waitFor({ state: 'hidden' });
  await button(panel, 'Save settings').click();
  const work = panel.getByRole('list', { name: 'Background investigations' });
  const task = link(work, 'Public health task');
  await task.waitFor();
  await effective.waitFor({ state: 'hidden' });
  assert.equal(await searches.inputValue(), '0');
  assert.equal(queued.length, 1);
  const path = '/manager/' + encodeURIComponent(queued[0]);
  assert.equal(await task.getAttribute('href'), path);
  await button(panel, 'Pause').click();
  await work.getByText(/Paused by the researcher/).waitFor();
  await task.click();
  await page
    .getByRole('region', { name: 'Task controls and clarification' })
    .waitFor();
  assert.equal(new URL(page.url()).pathname, path);
  await button(panel, 'Stop Research').click();
  await button(panel, 'Start Research').waitFor();
  await work.waitFor({ state: 'hidden' });
  assert.equal(queued.length, 1);
  console.log(
    'Passed low daily cap, pooled recovery, zero searches, paused task link and Stop.',
  );
}

async function checkLibraryLayout(page, library) {
  const desktop = page.viewportSize();
  for (const [view, size] of [
    ['desktop', desktop],
    ['mobile', { width: 390, height: 844 }],
  ]) {
    await page.setViewportSize(size);
    const overflow = await library.evaluate((root) => {
      const width = document.documentElement.clientWidth;
      return [
        root,
        ...root.querySelectorAll('form, section, input, select, button'),
      ]
        .filter((element) => {
          const box = element.getBoundingClientRect();
          return (
            box.left < -1 ||
            box.right > width + 1 ||
            (element.matches('details, form, section') &&
              element.scrollWidth > element.clientWidth + 1)
          );
        })
        .map((element) => element.tagName);
    });
    assert.deepEqual(
      overflow,
      [],
      view + ' library must fit without horizontal scrolling',
    );
    if (process.env.HAZE_EXPORT_REPLAY === 'true')
      await library.screenshot({
        path: 'tmp/research-library-' + view + '.png',
      });
  }
  await page.setViewportSize(desktop);
}

async function checkLibrary(page, panel, expected) {
  const heading = panel.getByText('Research library', { exact: true });
  await heading.click();
  const library = heading.locator('..');
  const kind = library.getByRole('combobox', { name: 'Record type' });
  const query = library.getByRole('searchbox', {
    name: 'Search research library',
  });
  const open = button(library, 'Open investigation');
  await open.first().waitFor();
  assert.equal(await kind.inputValue(), '');
  await query.fill('Klang');
  const id = new URL(expected).searchParams.get('investigation');
  for (const filter of [
    null,
    'investigation',
    'action',
    'plan',
    'simulation',
    '',
  ]) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/research/library',
      ),
      filter === null
        ? button(library, 'Search').click()
        : kind.selectOption({ value: filter }),
    ]);
    assert.equal(
      new URL(response.url()).search,
      '?q=Klang&limit=10&offset=0' + (filter ? '&kind=' + filter : ''),
    );
    const { items } = await response.json();
    assert.equal(await query.inputValue(), 'Klang');
    if (filter === 'action') assert.ok(items.length > 1);
    else assert.equal(items.length, 1);
    for (const row of items) {
      assert.equal(row.investigation_id, id);
      if (filter) assert.equal(row.kind, filter);
    }
    await open.nth(items.length - 1).waitFor();
    assert.equal(await open.count(), items.length);
    assert.equal(
      await library.getByText('Synthetic exercise', { exact: true }).count(),
      items.length,
    );
    if (filter)
      assert.equal(
        await library.getByText(filter, { exact: true }).count(),
        items.length,
      );
    if (filter === 'action') {
      await library
        .getByText(/Projected .*\/100 cases met the target/)
        .first()
        .waitFor();
      await library
        .getByText('Current record', { exact: true })
        .first()
        .waitFor();
      await checkLibraryLayout(page, library);
    }
    if (filter === 'plan')
      await library
        .getByText(/Highest potential/i)
        .first()
        .waitFor();
    if (filter === 'simulation')
      await library
        .getByText(/Stress tests allow/i)
        .first()
        .waitFor();
  }
  console.log(
    'Passed library filters, grouped results and desktop and mobile layout.',
  );
  await open.click();
}

async function reopen(page, expected) {
  await page.goto('/manager');
  const panel = workspace(page);
  await button(panel, 'Start Research').waitFor();
  await panel.getByText('Advanced settings', { exact: true }).click();
  for (const [name, value] of settings)
    assert.equal(
      await panel.getByRole('spinbutton', { name, exact: true }).inputValue(),
      value,
    );
  await panel.getByText('Advanced settings', { exact: true }).click();
  await panel.getByText('Research objectives', { exact: true }).click();
  await panel.getByText('Investigation history', { exact: true }).click();
  const history = link(panel, 'Damage reduction');
  await history.waitFor();
  assert.equal(
    new URL(await history.getAttribute('href'), page.url()).href,
    expected,
  );
  await panel.getByText('Research objectives', { exact: true }).click();
  await checkLibrary(page, panel, expected);
  await link(panel, 'Damage reduction').click();
  await page
    .getByRole('heading', { name: 'Damage reduction', exact: true })
    .waitFor();
  assert.equal(page.url(), expected);
  await page
    .getByText('Synthetic historical exercise', { exact: true })
    .waitFor();
  console.log(
    'Passed durable stop, settings, history and library reopen after runtime restart in a clean browser context.',
  );
}

async function checkSpecialists(page, detail, expected, width, tag) {
  const region = page.getByRole('region', {
    name: 'Automated specialist checks',
  });
  await region.waitFor();
  assert.deepEqual(
    await region.getByRole('heading', { level: 3 }).allTextContents(),
    expected,
  );
  const links = await region
    .getByRole('link')
    .evaluateAll((items) => items.map((item) => item.getAttribute('href')));
  for (const vote of detail.assessment.screening.votes) {
    const anchor = '#source-' + vote.id;
    assert.ok(links.includes(anchor));
    const target = page.locator(anchor);
    assert.equal(await target.count(), 1);
    assert.ok((await target.innerText()).includes(vote.sha256));
  }
  for (const href of links) {
    assert.match(href, /^#source-[0-9a-f-]{36}$/);
    assert.equal(await page.locator(href).count(), 1);
  }
  assert.ok(!(await region.innerText()).includes('Source unavailable'));
  assert.ok(
    await region.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
  );
  if (process.env.HAZE_EXPORT_REPLAY === 'true')
    await region.screenshot({
      path: 'tmp/malaysia-2015-specialists-' + tag + '-' + width + '.png',
    });
}

// Reopen an isolated, stopped public run without making a new web request.
async function checkFollowUp(page, report) {
  const service = handler.runtime.extension('research').service;
  const repo = service.repository(localTaskIdentity);
  assert.equal(service.status(repo).state, 'stopped');
  if (report.manager && report.manager !== 'scripted') {
    // Historical receipts stay on the earlier investigation. Reopening them
    // must never activate the archived inference provider.
    const active = service.status(repo).manager_models.scheduled;
    assert.equal(active.provider, 'injected');
    await page.goto('/manager');
    const panel = workspace(page);
    await button(panel, 'Start Research').waitFor();
    await panel.getByText('Scheduled Manager', { exact: true }).waitFor();
    const label = panel.locator('p').filter({ hasText: 'Scheduled Manager' });
    assert.ok((await label.innerText()).includes('Injected test model'));
    for (const width of [1280, 390]) {
      await page.setViewportSize({
        width,
        height: width === 390 ? 1580 : 1100,
      });
      assert.ok(
        await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      );
      if (process.env.HAZE_EXPORT_REPLAY === 'true')
        await panel.screenshot({
          path: 'tmp/malaysia-2015-scheduled-model-' + width + '.png',
        });
    }
    console.log(
      'Verified an isolated, stopped workspace after reopening the saved run.',
    );
  }
  const prior = service.detail(repo, report.comparison);
  const search = service.detail(repo, report.study);
  assert.equal(prior.related_investigation?.id, search.id);
  assert.equal(search.related_investigation?.id, prior.id);
  for (const [width, prefix] of [
    [1280, 'damage-reduction/tasks'],
    [390, 'damage-account'],
  ]) {
    await page.setViewportSize({ width, height: 1000 });
    const route = (i) =>
      '/' + prefix + '/' + i.task_id + '?investigation=' + i.id;
    await page.goto(route(prior));
    if (report.specialists)
      await checkSpecialists(
        page,
        prior,
        ['Epidemiology', 'Economics', 'Statistics', 'Red team'],
        width,
        'comparison',
      );
    await link(page, 'Open uncertainty review').click();
    await link(page, 'Open conditional preview').waitFor();
    await page
      .getByText('Connecting…', { exact: true })
      .waitFor({ state: 'hidden' });
    assert.ok(page.url().endsWith(route(search)));
    if (report.specialists) {
      await checkSpecialists(
        page,
        search,
        ['Epidemiology', 'Operations', 'Behaviour', 'Statistics', 'Red team'],
        width,
        'field',
      );
      const panel = page.getByRole('region', {
        name: 'Automated specialist checks',
      });
      for (const reviewer of report.specialists) {
        assert.ok((await panel.innerText()).includes(reviewer.reason));
        for (const id of reviewer.sources)
          assert.ok(
            await panel.locator('a[href="#source-' + id + '"]').count(),
          );
      }
    }
    const text = await page.locator('body').innerText();
    assert.ok(text.includes('2015 USD'));
    assert.ok(!text.includes('illness cases'));
    for (const study of report.implementation ?? [])
      assert.ok(
        text.includes(study.reason),
        'The public review should show why this study cannot change the estimate.',
      );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    );
    if (process.env.HAZE_EXPORT_REPLAY === 'true')
      await page.screenshot({
        path: 'tmp/malaysia-2015-uncertainty-' + width + '.png',
      });
    await link(page, 'Open conditional preview').click();
    await link(page, 'Open uncertainty review').waitFor();
    assert.ok(page.url().endsWith(route(prior)));
  }
  assert.equal(service.status(repo).state, 'stopped');
  console.log(
    'Passed round trips between public follow-up and conditional calculation on desktop and phone.',
  );
}

let handler, vite, server, browser, page, catalog, report;
let allowInference = false;
try {
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method =
      init?.method ?? (input instanceof Request ? input.method : 'GET');
    const fixture = method === 'GET' && catalog?.response(url);
    if (fixture) return fixture;
    if (allowInference) return apiFetch(input, init);
    const { origin } = url;
    const caller = new Error().stack.split('\n').slice(2, 6).join(' ');
    errors.push(
      'Unexpected fetch from the isolated server to ' +
        origin +
        ' via ' +
        caller,
    );
    throw new Error(errors.at(-1));
  };
  if (!interactive) handler = backend();
  // Exclude the normal dev plugins, dotenv files and external proxies.
  vite = await createVite({
    root: resolve(import.meta.dirname, '../frontend'),
    configFile: false,
    envDir: false,
    cacheDir: join(temp, 'vite'),
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  server = createServer((request, response) =>
    request.url.startsWith('/api/')
      ? handler(request, response)
      : vite.middlewares(request, response),
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseURL = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1'],
  });
  const freshPage = async () => {
    const next = await browser.newPage({ baseURL, serviceWorkers: 'block' });
    next.setDefaultTimeout(30000);
    await next.route('**/*', (route) =>
      new URL(route.request().url()).origin === baseURL
        ? route.continue()
        : route.abort(),
    );
    next.on('pageerror', (error) => errors.push(error.message));
    next.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (response.status() >= 400 && pathname.startsWith('/api/'))
        errors.push(response.status() + ' ' + pathname);
    });
    return next;
  };
  if (!interactive) {
    page = await freshPage();
    const expected = await investigate(page);
    await changePolicy(page);
    await page.close();
    await handler.close();
    handler = backend();
    page = await freshPage();
    await reopen(page, expected);
    await page.close();
    await handler.close();
    const queued = [];
    handler = backend({ queued });
    page = await freshPage();
    await checkBudgetRecovery(page, queued);
    await page.close();
    await handler.close();
    catalog = articleCatalog();
    handler = backend({ article: true });
    page = await freshPage();
    await checkArticleReview(page, catalog);
    catalog = undefined;
    await page.close();
    await handler.close();
    handler = undefined;
  }
  if (process.env.HAZE_MY_2015_DIRECTORY) {
    handler = backend({
      folder: process.env.HAZE_MY_2015_DIRECTORY,
      openai: interactive,
    });
    page = await freshPage();
    try {
      allowInference = interactive;
      report = await checkMalaysianOriginals(page);
    } finally {
      allowInference = false;
    }
    if (interactive) {
      const service = handler.runtime.extension('research').service;
      assert.equal(
        service.repository(localTaskIdentity).state().state,
        'stopped',
      );
      assert.equal(check.apiCalls, report.charged.model_calls);
      assert.equal(check.apiCalls, report.tokens.length);
      assert.ok(
        check.structuredCalls > 0,
        'Expected the OpenAI API to receive a strict final answer schema.',
      );
      assert.equal(check.externalAttempts, 0);
    }
    const followUp = !interactive && process.env.HAZE_CHECK_FOLLOWUP;
    if (followUp) {
      assert.match(followUp, /^local-literature-[a-zA-Z0-9]{6}$/);
      const run = resolve(import.meta.dirname, '../.state', followUp);
      const report = JSON.parse(
        await readFile(join(run, 'results.json'), 'utf8'),
      );
      assert.equal(report.state, 'stopped');
      await page.close();
      await handler.close();
      await cp(join(run, 'tasks'), join(temp, 'follow-up'), {
        recursive: true,
      });
      handler = backend({
        folder: process.env.HAZE_MY_2015_DIRECTORY,
        reopen: true,
      });
      page = await freshPage();
      await checkFollowUp(page, report);
    }
  }
  assert.deepEqual(errors, []);
  if (interactive) {
    const path = 'tmp/malaysia-2015-openai-manager.json';
    await writeFile(path, JSON.stringify(report, null, 2) + '\n');
    console.log(
      'Verified the OpenAI Manager from @task through appraisal, reduction, JSON download and library reopen.',
      path,
    );
  }
} catch (error) {
  if (page && !page.isClosed())
    console.error(
      page.url(),
      (await page.locator('body').innerText()).slice(0, 1800),
    );
  if (errors.length) console.error(errors);
  throw error;
} finally {
  await browser?.close();
  server?.close();
  server?.closeAllConnections();
  await handler?.close();
  await vite?.close();
  globalThis.fetch = apiFetch;
  check.restore();
  await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
