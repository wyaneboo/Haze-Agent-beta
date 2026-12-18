// Verify a real failed endurance run in a separate stopped copy. The command
// cannot target an operator store. Dispatch is intercepted before model execution.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { delimiter, join, resolve, sep } from 'node:path';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';

const name = process.argv[2];
assert.match(name ?? '', /^run-[A-Za-z0-9]{6}$/);
const root = resolve(import.meta.dirname, '..');
const original = join(root, '.state', 'research-endurance', name);
const info = JSON.parse(await readFile(join(original, 'run.json'), 'utf8'));
assert.equal(info.name, name);
assert.equal(info.manager, 'ollama');
const last = JSON.parse(
  (await readFile(join(original, 'events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .at(-1),
);
assert.equal(last.event, 'failed');
assert.equal(last.state, 'stopped');
assert.equal(last.active, 0);
const source = join(original, 'tasks');
const digest = async () =>
  createHash('sha256')
    .update(await readFile(join(source, 'tasks.sqlite')))
    .digest('hex');
const before = await digest();
const out = await mkdtemp(join(root, '.state', 'recovery-check-'));
console.log(out);
const copy = join(out, 'tasks');
await cp(source, copy, { recursive: true, errorOnExist: true, force: false });
const assets = join(root, 'frontend', 'dist');
const require = createRequire(import.meta.url);
const { chromium } = require(
  require.resolve('playwright', {
    paths: [import.meta.dirname, ...process.env.PATH.split(delimiter)],
  }),
);
const network = globalThis.fetch;
let outbound = 0;
globalThis.fetch = async () => {
  outbound++;
  throw new Error('Network disabled for the recovery check');
};
const dispatched = [];
const open = () =>
  createTaskHandler({
    stateDirectory: copy,
    mode: 'live',
    dispatchTask: (id) => dispatched.push(id),
    env: {
      HAZEOPS_SCHEDULER: 'off',
      HAZE_TRACE_FILES: 'off',
      HAZE_TRACE_STDOUT: 'off',
      HAZE_RESEARCH_LITERATURE: 'europepmc',
      HAZE_RESEARCH_OLLAMA_MODEL: info.model,
      HAZE_RESEARCH_OLLAMA_CPU_ONLY: String(info.cpuOnly === true),
      HAZE_MY_2015_DIRECTORY: process.env.HAZE_MY_2015_DIRECTORY,
    },
  });
function snapshot(handler) {
  const { runtime } = handler;
  const service = runtime.extension('research').service;
  const repo = service.repository(localTaskIdentity);
  const status = service.status(repo);
  assert.equal(status.state, 'stopped');
  assert.equal(status.active, 0);
  assert.equal(status.remote_attempts.length, 1);
  const remote = status.remote_attempts[0];
  const item = repo.byTask(remote.task_id);
  const attempts = runtime.store.attempts(item.task_id, localTaskIdentity);
  assert.equal(remote.state, 'unknown');
  assert.ok(item.finished_at && item.owned && item.remote_pending);
  return {
    remote,
    trigger: item.trigger_code,
    revision: status.revision,
    charges: item.charged,
    attempts: attempts.map((a) => ({
      id: a.id,
      kind: a.kind,
      status: a.status,
      accepted: a.accepted,
    })),
    count: repo.history(item.objective_id, { limit: 1, offset: 0 }).total,
  };
}
let handler = open();
let browser;
const server = createServer(handler);
const errors = [];
const posts = [];
try {
  const initial = snapshot(handler);
  assert.ok(initial.remote.replacement);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1'],
  });
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(45000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== base) return route.abort();
    if (req.method() === 'POST' && url.pathname === '/api/research/replace') {
      posts.push(req.postDataJSON());
      return route.continue();
    }
    if (req.method() !== 'GET') return route.abort();
    if (url.pathname.startsWith('/api/')) return route.continue();
    const path = resolve(
      assets,
      url.pathname === '/manager' ? 'index.html' : '.' + url.pathname,
    );
    if (!path.startsWith(assets + sep)) return route.abort();
    return route.fulfill({ path }).catch(() => route.abort());
  });
  await page.goto(base + '/manager');
  const panel = page.getByRole('region', { name: 'Research workspace' });
  const details = panel
    .locator('details')
    .filter({ hasText: 'Review replacement' });
  const button = details.getByRole('button', { name: 'Confirm replacement' });
  await details.locator('summary').click();
  await button.waitFor();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 980 });
    assert.match(await details.innerText(), /may be charged again/);
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
    );
    const alert = details.locator('../..');
    assert.ok(
      (await alert.innerText()).includes(initial.remote.replacement.question),
    );
    await alert.screenshot({ path: join(out, 'review-' + width + '.png') });
  }
  assert.deepEqual(posts, []);
  await button.click();
  const authorised = panel.getByText(/Replacement already authorised/);
  await authorised.waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].confirm, true);
  assert.deepEqual(
    posts[0].attempt_ids,
    initial.remote.replacement.attempt_ids,
  );
  assert.equal(posts[0].task_id, initial.remote.task_id);
  assert.equal(posts[0].question, undefined);
  await page.reload();
  await authorised.waitFor();
  assert.equal(await details.count(), 0);
  await browser.close();
  browser = undefined;
  await new Promise((done) => server.close(done));
  await handler.close();
  handler = open();
  const after = snapshot(handler);
  assert.equal(after.remote.task_id, initial.remote.task_id);
  assert.equal(after.remote.replacement_authorised, true);
  assert.equal(after.remote.replacement, undefined);
  assert.equal(after.revision, initial.revision + 1);
  assert.deepEqual(after.charges, initial.charges);
  assert.deepEqual(after.attempts, initial.attempts);
  assert.equal(after.count, initial.count);
  assert.deepEqual(dispatched, []);
  assert.equal(outbound, 0);
  assert.deepEqual(errors, []);
  const beforeStart = dispatched.length;
  const { runtime } = handler;
  const service = runtime.extension('research').service;
  const repo = service.repository(localTaskIdentity);
  const control = (action) =>
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, action),
    );
  control('start');
  service.tick(localTaskIdentity);
  const [child] = repo.open();
  assert.ok(child, repo.state().reason);
  assert.equal(child.predecessor, initial.remote.replacement.investigation_id);
  assert.equal(child.objective_id, initial.remote.replacement.objective_id);
  assert.equal(child.trigger_code, initial.trigger);
  assert.notEqual(child.task_id, initial.remote.task_id);
  assert.deepEqual(dispatched, [child.task_id]);
  control('stop');
  service.tick(localTaskIdentity);
  const stopped = snapshot(handler);
  assert.equal(stopped.count, initial.count + 1);
  assert.deepEqual(stopped.charges, initial.charges);
  assert.deepEqual(stopped.attempts, initial.attempts);
  assert.equal(
    runtime.store.attempts(child.task_id, localTaskIdentity).length,
    0,
  );
  assert.equal(outbound, 0);
  assert.equal(await digest(), before);
  await writeFile(
    join(out, 'result.json'),
    JSON.stringify(
      {
        scope:
          'Isolated stopped copy of a failed endurance run. Confirmation was simulated in a browser. No authorisation or replacement in the original store.',
        run: name,
        originalDatabaseSHA256: before,
        initial,
        after,
        confirmationCount: posts.length,
        dispatchedBeforeStart: beforeStart,
        simulatedStart: {
          intercepted: dispatched.length,
          predecessor: child.predecessor,
          task: child.task_id,
          activity: child.trigger_code,
          modelOrToolCalls: 0,
          stoppedAgain: true,
        },
        outbound,
        verifiedAt: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    'Verified confirmation, Stop, restart and one linked admission with execution intercepted in a separate copy.',
  );
} finally {
  globalThis.fetch = network;
  await browser?.close();
  if (server.listening) await new Promise((done) => server.close(done));
  await handler.close();
}
