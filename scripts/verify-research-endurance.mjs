// Use --smoke or --day. Append --ollama for the pinned loopback Manager.
// Other runs use scripted decisions. Both run in a fresh private task store.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { dayComplete } from './research-endurance.mjs';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';
import { fixtureDecision } from '../dist/agents/manager/fixture.js';
import { malaysia2015Question } from '../dist/capabilities/research/assessment/peatland.js';
import { settingsSchema } from '../dist/contracts/research.js';

const root = resolve(import.meta.dirname, '../.state/research-endurance');
const [mode, name, ...extra] = process.argv.slice(2);
if (mode === '--stop') {
  assert.match(name ?? '', /^run-[a-zA-Z0-9]{6}$/);
  const target = join(root, name);
  const info = JSON.parse(await readFile(join(target, 'run.json'), 'utf8'));
  assert.equal(info.name, name);
  await writeFile(join(target, 'STOP'), 'Stop this isolated exercise.\n', {
    flag: 'wx',
  });
  console.log('Requested stop for ' + name);
  process.exit(0);
}
const native = name === '--ollama';
assert.ok(
  ['--day', '--smoke'].includes(mode) && (!name || native) && !extra.length,
  'Use --smoke [--ollama], --day [--ollama], or --stop run-XXXXXX',
);
const archive = process.env.HAZE_MY_2015_DIRECTORY;
assert.ok(
  archive && existsSync(join(archive, 'case.json')),
  'Set HAZE_MY_2015_DIRECTORY to the local archive.',
);
const full = mode === '--day';
const ollama = native ? await import('./research-ollama-check.mjs') : undefined;
const started = Date.now();
const end = started + (full ? 86400000 : native ? 320000 : 90000);
await mkdir(root, { recursive: true });
const directory = await mkdtemp(join(root, 'run-'));
const info = {
  name: basename(directory),
  pid: process.pid,
  ...(native
    ? { cpuOnly: process.env.HAZE_RESEARCH_OLLAMA_CPU_ONLY?.trim() === 'true' }
    : {}),
  started: new Date(started).toISOString(),
  endsBy: new Date(end).toISOString(),
  mode,
  manager: native ? 'ollama' : 'scripted',
  ...(ollama ? { model: ollama.model } : {}),
  scope: native
    ? 'Isolated backend with the pinned local Ollama Manager, 2015 originals and no external retrieval. Verifies local scheduling and published comparisons only. No human approval or public search is exercised.'
    : 'Isolated backend with a scripted Manager, local 2015 originals and no network. No provider uptime or human approval inferred.',
};
await writeFile(join(directory, 'run.json'), JSON.stringify(info, null, 2));
console.log(JSON.stringify(info));
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'])
  process.once(signal, () => {
    stopping = true;
  });
let external = 0;
let localCalls = 0;
let verifiedCalls = 0;
const check = ollama?.installLocalCheck();
const transport = globalThis.fetch;
globalThis.fetch = async (request, init) => {
  const url = new URL(request instanceof Request ? request.url : request);
  if (
    !native ||
    (url.href !== 'http://127.0.0.1:11434/api/tags' &&
      url.href !== 'http://127.0.0.1:11434/api/chat')
  ) {
    external++;
    throw Error('External fetch blocked in endurance exercise');
  }
  if (url.pathname === '/api/chat') localCalls++;
  // The shared proof transport enforces methods, redirects and credentials.
  return transport(request, init);
};
const handler = createTaskHandler({
  stateDirectory: join(directory, 'tasks'),
  mode: 'live',
  env: {
    ...check?.env,
    HAZE_MY_2015_DIRECTORY: archive,
    HAZEOPS_SCHEDULER: 'off',
    HAZE_TRACE_FILES: 'off',
    HAZE_TRACE_STDOUT: 'off',
    HAZE_RESEARCH_LITERATURE: 'europepmc',
  },
  ...(native
    ? {}
    : {
        model: {
          selection: { provider: 'scripted', model: 'endurance-check' },
          complete: async ({ context }) =>
            JSON.stringify(fixtureDecision(context)),
        },
      }),
});
const rt = handler.runtime;
const service = rt.extension('research').service;
const repo = service.repository(localTaskIdentity);
const control = (action) =>
  rt.store.transaction(() =>
    service.control(repo, repo.state().revision, action),
  );
function schedule(minutes) {
  const state = repo.state();
  const base = state.settings;
  const settings = settingsSchema.parse({
    ...base,
    categories: base.categories.map((c) => ({
      ...c,
      enabled: c.id === 'public_health',
    })),
    concurrency: 1,
    idleMinutes: 1,
    retain_leaders: false,
    daily: { model_calls: 1600, tool_calls: 1600, searches: 0 },
    cadence: {
      ...base.cadence,
      reassessment: { min: minutes, normal: minutes, max: minutes },
    },
  });
  rt.store.transaction(() => service.configure(repo, state.revision, settings));
}
let previous = started;
let maximumGap = 0;
let lastLog = 0;
let lastCompletion = started;
let result = 'failed';
const seen = new Set();
const resets = new Set();
async function verifyPublication(item) {
  const task = rt.store.read(item.task_id, localTaskIdentity);
  assert.equal(task.status, 'completed');
  assert.equal(task.current_run_id, item.run_id);
  const proof = ollama?.verifyManager(rt.store.db, item);
  const publishedAnswer = task.result?.answer;
  assert.ok(publishedAnswer, 'Missing saved task response');
  assert.match(publishedAnswer, /modeled health losses in 2015 USD/);
  assert.match(publishedAnswer, /USD 1\.3 billion in losses/);
  assert.match(publishedAnswer, /USD 980 million would remain/);
  assert.match(publishedAnswer, /USD 320 million avoided/);
  assert.match(
    publishedAnswer,
    /24\.6% reduction meets the 10% numerical target on the central estimate alone/,
  );
  assert.match(publishedAnswer, /USD 10\.26 avoided/);
  assert.match(publishedAnswer, /No operational recommendation is issued/);
  const calls = rt.store
    .attempts(item.task_id, localTaskIdentity)
    .filter((a) => a.kind === 'model');
  assert.equal(calls.length, item.charged.model_calls);
  assert.ok(
    calls.length &&
      calls.every(
        (a) =>
          a.run_id === item.run_id && a.status === 'completed' && a.accepted,
      ),
  );
  if (proof) {
    assert.equal(proof.publishedAnswer, publishedAnswer);
    assert.ok(proof.tokens.every((t) => t.input > 0 && t.output > 0));
    verifiedCalls += calls.length;
    assert.equal(
      localCalls,
      verifiedCalls,
      'Each local chat call needs a fresh, accepted receipt.',
    );
  }
  const report = item.id + '.json';
  await writeFile(
    join(directory, report),
    JSON.stringify(
      {
        manager: info.manager,
        model: info.model,
        scope: info.scope,
        task: item.task_id,
        run: item.run_id,
        investigation: item.id,
        charged: item.charged,
        qualified: item.assessment.scientificallyQualified,
        publishedAnswer,
        ...proof,
        ...(proof
          ? { receipts: calls.map(({ id, receipt }) => ({ id, receipt })) }
          : {}),
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
  return report;
}
async function record(event, detail = {}) {
  const now = Date.now();
  const status = service.status(repo);
  const row = {
    event,
    time: new Date(now).toISOString(),
    elapsedMs: now - started,
    completed: seen.size,
    manager: info.manager,
    localCalls,
    verifiedCalls,
    maximumGapMs: maximumGap,
    externalAttempts: external,
    state: status.state,
    active: status.active,
    next: status.next_due,
    reset: status.budget.reset_at,
    searches: status.budget.searches,
    ...detail,
  };
  await appendFile(join(directory, 'events.jsonl'), JSON.stringify(row) + '\n');
  lastLog = now;
  if (event !== 'heartbeat') console.log(JSON.stringify(row));
}
try {
  assert.equal(service.status(repo).state, 'stopped');
  schedule(1);
  control('start');
  await record('started');
  // Observe the real scheduler. The monitor never invokes tick or overrides
  // a due date. The first normal repeat proves a timer can wake the process.
  for (;;) {
    const now = Date.now();
    maximumGap = Math.max(maximumGap, now - previous);
    previous = now;
    if (stopping || existsSync(join(directory, 'STOP'))) {
      result = 'stopped';
      break;
    }
    const state = service.status(repo);
    assert.equal(state.state, 'running');
    assert.equal(external, 0);
    assert.equal(
      state.budget.searches.charged + state.budget.searches.reserved,
      0,
    );
    resets.add(state.budget.reset_at);
    const objective = repo
      .ongoing()
      .find((o) => o.question === malaysia2015Question);
    assert.ok(objective);
    const recent = repo.history(objective.id, { limit: 4, offset: 0 });
    for (const entry of recent.items.reverse()) {
      if (!entry.finished_at || seen.has(entry.id)) continue;
      const item = repo.attempt(entry.id);
      const assessment = item.assessment;
      assert.ok(item.current && item.owned && !item.remote_pending);
      assert.equal(item.status, 'gap');
      assert.equal(assessment?.input.mode, 'live');
      assert.equal(assessment?.synthetic, false);
      assert.equal(assessment.scientificallyQualified, false);
      assert.deepEqual(assessment.highestPotential, []);
      assert.deepEqual(assessment.mostRobust, []);
      assert.equal(assessment.screening?.votes.length, 4);
      assert.equal(assessment.peatland?.baselineUSD, 1300000000);
      assert.equal(assessment.peatland?.remainingUSD, 980000000);
      assert.equal(assessment.peatland?.edition, 2017);
      assert.equal(assessment.peatland?.perResidentUSD.avoided, '10.26');
      assert.equal(assessment.peatland?.avoidedUSD, 320000000);
      assert.equal(item.charged.searches, 0);
      assert.equal(Object.keys(assessment.peatland.sourceIds).length, 5);
      assert.equal(
        service.library.search(repo.scope, item.id, { kind: 'simulation' })
          .items[0]?.investigationId,
        item.id,
      );
      const report = await verifyPublication(item);
      seen.add(item.id);
      lastCompletion = Date.parse(item.finished_at);
      await record('verified', {
        investigation: item.id,
        report,
        modelCalls: item.charged.model_calls,
        trigger: item.trigger_code,
        toolCalls: item.charged.tool_calls,
      });
      if (full && seen.size === 2) {
        schedule(60);
        await record('hourly');
      }
    }
    assert.ok(recent.total <= seen.size + 1, 'Missed an investigation');
    if (!full && seen.size === 1) {
      result = 'smoke-passed';
      break;
    }
    if (!full) assert.ok(now < end, 'Smoke test overdue');
    const allowedDelay = native
      ? 320000 + (seen.size === 0 ? 0 : seen.size === 1 ? 60000 : 3600000)
      : seen.size < 2
        ? 300000
        : 3900000;
    if (
      full &&
      dayComplete({
        elapsedMs: now - started,
        completed: seen.size,
        started: recent.total,
        resets: resets.size,
        maximumGapMs: maximumGap,
        active: now >= end ? service.status(repo).active : state.active,
        localCalls,
        verifiedCalls,
        sinceCompletionMs: now - lastCompletion,
        allowedDelayMs: allowedDelay,
      })
    ) {
      result = 'day-passed';
      break;
    }
    if (now - lastLog >= 60000) await record('heartbeat');
    await sleep(seen.size < 2 || (native && state.active) ? 500 : 15000);
  }
} finally {
  try {
    if (repo.state().state !== 'stopped') control('stop');
    assert.equal(service.status(repo).active, 0);
    await record(result, { resetWindows: resets.size });
  } finally {
    try {
      await handler.close();
    } finally {
      globalThis.fetch = transport;
      check?.restore();
    }
  }
}
