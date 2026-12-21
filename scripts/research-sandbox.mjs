// One-off tracked research in a fresh local store. No dev server, operator
// settings or public searches. OpenAI inference only. --fixture is a test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs, parseEnv } from 'node:util';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity as identity } from '../dist/tasks/runtime.js';
import { fixtureDecision } from '../dist/agents/manager/fixture.js';
import { categoryFor } from '../dist/capabilities/research/policy.js';
import {
  constraintClarification,
  invalidComparisonConstraints,
} from '../dist/capabilities/research/assessment/constraints.js';
import { localQuestions } from '../dist/capabilities/research/publications.js';
import { peatlandQuestion } from '../dist/capabilities/research/assessment/peatland.js';
import {
  ambientEndpoint,
  phaseoutQuestion,
} from '../dist/capabilities/research/assessment/ambient-report.js';
import {
  peatlandDecisionSchema,
  peatlandPairsSchema,
} from '../dist/contracts/peatland-review.js';
import { installResearchCheck } from './research-openai-check.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: 'boolean' },
    fixture: { type: 'boolean' },
    evidence: { type: 'string', multiple: true },
    'update-pairs': { type: 'string' },
  },
});
const root = resolve(import.meta.dirname, '..');
const openai = !values.fixture;
const question =
  positionals
    .join(' ')
    .trim()
    .replace(/^@task\s+/i, '') || localQuestions[0].question;
const category = categoryFor(question);
const peat = peatlandQuestion(question, category);
const directory = peat
  ? 'HAZE_MY_2015_DIRECTORY'
  : phaseoutQuestion(question, category)
    ? 'HAZE_BMJ_2019_DIRECTORY'
    : ambientEndpoint(question, category)
      ? 'HAZE_CREA_2019_DIRECTORY'
      : undefined;

function localPath(path, base) {
  const full = resolve(base, path);
  if (/^[\\/]{2}/.test(path) || /^[\\/]{2}/.test(full))
    throw new Error('Use a local path for sandbox evidence.');
  return full;
}

async function publicationDirectory() {
  if (invalidComparisonConstraints(question))
    throw new Error(constraintClarification);
  if (!directory)
    throw new Error(
      'No matching local publication. Use --list for supported questions.',
    );
  // Read only the selected directory setting into the task environment.
  const configured =
    process.env[directory] ||
    parseEnv(
      await readFile(join(root, '.env'), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      }),
    )[directory];
  const path =
    configured ||
    {
      HAZE_CREA_2019_DIRECTORY: 'tmp/pdfs',
      HAZE_BMJ_2019_DIRECTORY: 'tmp/matched_exposure',
    }[directory];
  if (!path)
    throw new Error('Set ' + directory + ' to the local publication folder.');
  const folder = localPath(path, root);
  if (!(await stat(folder)).isDirectory())
    throw new Error('Select a local publication directory.');
  return folder;
}

async function readEvidence(file) {
  const handle = await open(localPath(file, process.cwd()), 'r');
  try {
    const info = await handle.stat();
    const limit = 1048576;
    if (!info.isFile() || info.size > limit)
      throw new Error('Evidence must be a file of at most 1 MiB.');
    const buffer = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size)
      throw new Error('Evidence size changed during import.');
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function run() {
  const local = await publicationDirectory();
  if (!peat && (values.evidence || values['update-pairs']))
    throw new Error(
      'Decisions and paired files require the Malaysian 2015 health comparison.',
    );
  const state = join(root, '.state');
  await mkdir(state, { recursive: true });
  const folder = await mkdtemp(join(state, 'research-sandbox-'));
  const check = installResearchCheck({ openai });
  let handler;
  let proof;
  try {
    handler = createTaskHandler({
      stateDirectory: folder,
      mode: 'live',
      env: {
        [directory]: local,
        HAZE_TRACE_FILES: 'off',
        HAZE_TRACE_STDOUT: 'off',
        HAZEOPS_SCHEDULER: 'off',
        HAZE_RESEARCH_LITERATURE: 'europepmc',
        ...check.env,
      },
      ...(openai
        ? {}
        : {
            model: {
              selection: { provider: 'scripted', model: 'sandbox-manager' },
              complete: ({ context }) =>
                Promise.resolve(JSON.stringify(fixtureDecision(context))),
            },
          }),
    });
    const { runtime } = handler;
    const extension = runtime.extension('research');
    const service = extension.service;
    const repo = service.repository(identity);
    assert.equal(repo.state().state, 'stopped');
    console.log(
      openai
        ? 'OpenAI API · ' + check.model
        : 'Scripted software test only · no model evaluation',
      folder,
    );
    if (openai)
      proof = new DatabaseSync(join(folder, 'tasks.sqlite'), {
        readOnly: true,
      });
    const submissions = new Map();
    async function upload(file, pairsOnly = false) {
      const bytes = await readEvidence(file);
      const data = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      );
      const paired = peatlandPairsSchema.safeParse(data).success;
      if (
        !paired &&
        (pairsOnly || !peatlandDecisionSchema.safeParse(data).success)
      )
        throw new Error(
          'Choose a valid paired loss file or completed decision for this case.',
        );
      const field = paired ? 'paired' : 'review';
      if (!pairsOnly && submissions.has(field))
        throw new Error(
          'Supply at most one decision and one paired file. Use --update-pairs for a revision.',
        );
      const { id, version, sha256 } = runtime.store.importArtifact(
        {
          schema_version: 'haze.artifact.import.v3',
          filename: basename(file),
          media_type: 'application/json',
          content_base64: bytes.toString('base64'),
        },
        identity,
        randomUUID(),
      ).artifact;
      submissions.set(field, id);
      return { id, version, sha256 };
    }
    const ids = [];
    const receipts = [];
    async function finish(taskId) {
      const limit = Date.now() + 320000;
      while (Date.now() < limit) {
        const item = repo.byTask(taskId);
        const task = runtime.store.read(taskId, identity);
        if (
          !item ||
          ['waiting', 'paused', 'failed', 'timed_out', 'cancelled'].includes(
            task.status,
          )
        ) {
          const prompt = task.questions.find(
            (q) => q.status === 'open',
          )?.question;
          throw new Error(
            task.error?.message ||
              (prompt
                ? 'Manager asked for clarification. ' + prompt
                : 'The local comparison did not complete (' +
                  task.status +
                  ').'),
          );
        }
        if (!item.finished_at) {
          await wait(250);
          continue;
        }
        assert.ok(
          item.current &&
            !item.owned &&
            !item.remote_pending &&
            item.assessment,
        );
        assert.equal(item.charged.searches, 0);
        assert.equal(item.assessment.scientificallyQualified, false);
        const comparison = peat
          ? item.assessment.peatland
          : item.assessment.ambient;
        if (!comparison)
          throw new Error(
            'No comparison was produced. Check the local publication originals in ' +
              directory +
              '.',
          );
        for (const [field, id] of submissions) {
          const result = comparison[field];
          if (
            result?.state !== (field === 'paired' ? 'reported' : 'recorded') ||
            result.sourceIds.length !== 1 ||
            result.sourceIds[0] !== id
          )
            throw new Error(
              'The submitted ' +
                field +
                ' evidence was not accepted (' +
                (result?.state ?? 'missing') +
                ').',
            );
        }
        if (openai) receipts.push(check.verifyManager(proof, item));
        ids.push(item.id);
        console.log(task.result.answer);
        return item;
      }
      throw new Error('The local comparison exceeded its deadline.');
    }
    const context_refs = [];
    for (const file of values.evidence ?? [])
      context_refs.push(await upload(file));
    const reply = await runtime.managerChat(
      {
        schema_version: 'haze.manager.chat.request.v1',
        turn_id: randomUUID(),
        conversation_id: randomUUID(),
        message: '@task ' + question,
        context_refs,
      },
      randomUUID(),
    );
    if (reply.kind !== 'task_admitted')
      throw new Error(
        reply.paragraphs?.join(' ') || 'Check the scope of this question.',
      );
    const original = await finish(reply.task.task_id);
    if (values['update-pairs']) {
      const result = extension.handleHttp({
        method: 'POST',
        pathname:
          '/api/research/objectives/' + original.objective_id + '/paired',
        query: new URLSearchParams(),
        identity,
        key: randomUUID(),
        body: {
          schema_version: 'haze.research.paired-update.v1',
          expected_revision: original.objective_revision,
          investigation_id: original.id,
          source: await upload(values['update-pairs'], true),
        },
      });
      const update = await finish(result.body.task_id);
      assert.equal(update.predecessor, original.id);
      assert.equal(update.objective_id, original.objective_id);
      assert.equal(update.objective_revision, original.objective_revision + 1);
      assert.equal(repo.attempt(original.id).current, false);
    }
    const investigations = ids.map((id) => service.detail(repo, id));
    const output = join(folder, 'results.json');
    assert.equal(repo.state().state, 'stopped');
    assert.equal(check.externalAttempts, 0);
    assert.equal(
      check.apiCalls,
      receipts.reduce((n, r) => n + r.tokens.length, 0),
    );
    await writeFile(
      output,
      JSON.stringify(
        {
          question,
          state: repo.state().state,
          model: check.model,
          apiCalls: check.apiCalls,
          structuredCalls: check.structuredCalls,
          externalAttempts: check.externalAttempts,
          receipts,
          investigations,
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx' },
    );
    console.log(output);
  } finally {
    proof?.close();
    await handler?.close();
    check.restore();
  }
}

if (values.list) {
  for (const entry of localQuestions) console.log(entry.question);
} else {
  await run();
}
