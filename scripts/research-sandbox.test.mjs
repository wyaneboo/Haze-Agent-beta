import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  readdir,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const script = join(import.meta.dirname, 'research-sandbox.mjs');
const fixture = [script, '--fixture'];

test('browser evaluation requires OpenAI credentials before it starts a server, with no local inference flag', async () => {
  const browser = join(import.meta.dirname, 'verify-research-browser.mjs');
  const env = {
    ...process.env,
    OPENAI_API_KEY: '',
    HAZE_MY_2015_DIRECTORY: tmpdir(),
  };
  await assert.rejects(
    run(process.execPath, [browser, '--openai'], { env }),
    /Set OPENAI_API_KEY/,
  );
  await assert.rejects(
    run(process.execPath, [browser, '--ollama'], { env }),
    /Unknown option|Use --openai/,
  );
});

test('rejects old local inference flags and fails closed without an OpenAI key', async () => {
  await assert.rejects(
    run(process.execPath, [script, '--ollama']),
    /Unknown option/,
  );
  await assert.rejects(
    run(process.execPath, [script], {
      env: {
        ...process.env,
        OPENAI_API_KEY: '',
        HAZE_MY_2015_DIRECTORY: tmpdir(),
      },
    }),
    /OPENAI_API_KEY/,
  );
});

test('reports unsupported research locally before creating any investigation', async () => {
  await assert.rejects(
    run(process.execPath, [
      script,
      'Search the web for the next fire forecast',
    ]),
    /No matching local publication/,
  );
});

test('points ambiguous targets to the same clarification as Manager', async () => {
  await assert.rejects(
    run(process.execPath, [
      script,
      'How could Malaysia have reduced health losses from haze in 2015 by 20% or 30%?',
    ]),
    /Specify one reduction target/,
  );
});

test('refuses network paths before reading a publication', async () => {
  await assert.rejects(
    run(process.execPath, [script], {
      env: {
        ...process.env,
        HAZE_MY_2015_DIRECTORY: '//offline.invalid/share',
      },
    }),
    /Use a local path/,
  );
});

test(
  'a gap caused by missing original publications is not a successful sandbox comparison',
  { timeout: 45000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'research-empty-'));
    t.after(() => rmdir(folder));
    await assert.rejects(
      run(process.execPath, fixture, {
        env: { ...process.env, HAZE_MY_2015_DIRECTORY: folder },
      }),
      /local publication|originals|original publication/i,
    );
  },
);

test(
  'a question alone runs in a fresh store, and an explicit revision stays linked and conditional',
  { skip: !process.env.HAZE_MY_2015_DIRECTORY, timeout: 100000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), 'research-sandbox-test-'));
    const file = join(folder, 'test-pairs.json');
    await writeFile(
      file,
      JSON.stringify({
        schema_version: 'haze.research.peatland-pairs.v1',
        case: 'MY-2015-haze-peat-restoration',
        study_sha256:
          '7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86',
        unit: '2015 USD',
        issued_at: '2025-01-01T00:00:00Z',
        pairing_basis: 'same-model-draw',
        source_locator: 'Fictional sandbox example',
        draws: [
          { id: 'A', baseline: 200, remaining: 210 },
          { id: 'B', baseline: 100, remaining: 70 },
        ],
      }),
    );
    t.after(async () => {
      await unlink(file);
      await rmdir(folder);
    });
    const question =
      'How could Malaysia have reduced health losses from haze in 2015 by over 20%?';
    const input = await readFile(file, 'utf8');
    await writeFile(file, Buffer.alloc(1048577));
    await assert.rejects(
      run(process.execPath, [...fixture, question, '--evidence', file]),
      /at most 1 MiB/,
    );
    await writeFile(
      file,
      JSON.stringify({ ...JSON.parse(input), study_sha256: '0'.repeat(64) }),
    );
    await assert.rejects(
      run(process.execPath, [...fixture, question, '--evidence', file]),
      /paired evidence was not accepted/,
    );
    await writeFile(file, input);
    const { stdout } = await run(
      process.execPath,
      [...fixture, question, '--update-pairs', file],
      {
        cwd: folder,
        env: { ...process.env, HAZE_TASK_STATE_DIR: join(folder, 'operator') },
      },
    );
    assert.deepEqual(await readdir(folder), ['test-pairs.json']);
    const filePath = stdout.trim().split('\n').at(-1);
    const report = JSON.parse(await readFile(filePath, 'utf8'));
    assert.equal(report.externalAttempts, 0);
    assert.equal(report.apiCalls, 0);
    assert.equal(report.state, 'stopped');
    assert.equal(report.model, 'scripted');
    const [first, latest] = report.investigations;
    assert.equal(first.current, false);
    assert.equal(first.assessment.peatland.paired, undefined);
    assert.equal(latest.current, true);
    assert.equal(latest.predecessor, first.id);
    assert.equal(latest.assessment.targetRelation, 'greater_than');
    assert.equal(latest.assessment.peatland.paired.minAvoidedUSD, -10);
    assert.equal(latest.assessment.peatland.avoidedUSD, 320000000);
    assert.equal(latest.assessment.scientificallyQualified, false);
    assert.deepEqual(latest.assessment.mostRobust, []);
  },
);
