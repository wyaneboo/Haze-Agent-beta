// Read-only. Example: node scripts/report-research-endurance.mjs run-xnZItX run-BV59ih
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dayComplete } from './research-endurance.mjs';

const terminal = ['failed', 'stopped', 'day-passed', 'smoke-passed'];
const root = join(import.meta.dirname, '../.state/research-endurance');
const count = (value) => Number.isSafeInteger(value) && value >= 0;

function checkReceipts(info, row, readReport, seen) {
  assert.match(row.investigation, /^[a-f0-9-]{36}$/);
  assert.equal(row.report, row.investigation + '.json');
  const proof = readReport(row.report);
  assert.equal(proof.manager, 'ollama');
  assert.ok(info.model && proof.model === info.model);
  assert.equal(proof.investigation, row.investigation);
  assert.equal(proof.qualified, false);
  assert.equal(proof.charged.searches, 0);
  assert.ok(proof.decisions.includes('apply_plan'));
  assert.equal(proof.decisions.at(-1), 'finalize');
  assert.equal(proof.charged.model_calls, row.modelCalls);
  assert.ok(proof.receipts.length && proof.receipts.length === row.modelCalls);
  for (const { id, receipt } of proof.receipts) {
    assert.ok(typeof id === 'string' && id && !seen.has(id));
    assert.equal(receipt.response_model, info.model);
    assert.equal(receipt.http_status, 200);
    assert.equal(receipt.response_status, 'stop');
    assert.ok(!receipt.synthetic && !receipt.cache);
    assert.ok(count(receipt.input_tokens) && receipt.input_tokens > 0);
    assert.ok(count(receipt.output_tokens) && receipt.output_tokens > 0);
    seen.add(id);
  }
}

export function summarise(info, journal, readReport, now = Date.now()) {
  const manager = info.manager ?? 'scripted';
  const native = manager === 'ollama';
  // appendFile may still be writing. Count only newline-terminated records.
  const lines = journal.split('\n');
  const truncated = lines.pop() !== '' || !lines.length;
  const rows = lines.map((line) => JSON.parse(line));
  const last = rows.at(-1) ?? {};
  const resetWindows = new Set(rows.map((row) => Date.parse(row.reset))).size;
  const finished = terminal.includes(last.event);
  const lastTime = Date.parse(last.time);
  const stale = !finished && now - lastTime >= 150000;
  const investigations = new Set();
  const receipts = new Set();
  const started = Date.parse(info.started);
  let previous = started;
  let localCalls = 0;
  let lastCompletion = started;
  let dayChecksMet = false;
  let status = finished ? last.event : 'running';
  try {
    assert.ok(native || manager === 'scripted');
    assert.equal(rows[0].event, 'started');
    for (const row of rows) {
      const time = Date.parse(row.time);
      assert.ok(time >= previous && time - previous < 150000 && time <= now);
      assert.equal(row.elapsedMs, time - started);
      assert.ok(Number.isFinite(Date.parse(row.reset)));
      assert.ok(count(row.maximumGapMs) && row.maximumGapMs < 150000);
      assert.equal(row.externalAttempts, 0);
      assert.equal(row.searches.charged + row.searches.reserved, 0);
      assert.equal(row.manager, info.manager);
      if (row === last && finished) {
        assert.equal(row.state, 'stopped');
        assert.equal(row.active, 0);
        assert.equal(row.resetWindows, resetWindows);
      } else {
        assert.equal(row.state, 'running');
        assert.ok(
          ['started', 'verified', 'heartbeat', 'hourly'].includes(row.event),
        );
      }
      if (row.event === 'verified') {
        assert.ok(row.investigation && !investigations.has(row.investigation));
        investigations.add(row.investigation);
        if (native) checkReceipts(info, row, readReport, receipts);
        lastCompletion = time;
      }
      assert.equal(row.completed, investigations.size);
      assert.equal(row.verifiedCalls ?? 0, receipts.size);
      if (native) {
        assert.ok(count(row.localCalls) && row.localCalls >= localCalls);
        localCalls = row.localCalls;
        assert.ok(localCalls >= receipts.size);
      } else assert.equal(row.localCalls ?? 0, 0);
      // Match the monitor's initial, one-minute and hourly allowances.
      const completed = investigations.size;
      const allowedDelayMs = native
        ? 320000 + (completed === 0 ? 0 : completed === 1 ? 60000 : 3600000)
        : completed < 2
          ? 300000
          : 3900000;
      if (info.mode === '--day') {
        const met = dayComplete({
          ...row,
          started: completed,
          resets: resetWindows,
          sinceCompletionMs: time - lastCompletion,
          allowedDelayMs,
        });
        if (row === last) dayChecksMet = met;
      }
      previous = time;
    }
    assert.ok(!truncated && !stale);
    assert.ok(!['stopped', 'failed'].includes(last.event));
    if (last.event === 'day-passed') assert.ok(dayChecksMet);
    if (last.event === 'smoke-passed')
      assert.ok(info.mode === '--smoke' && investigations.size === 1);
  } catch {
    dayChecksMet = false;
    status = truncated ? 'truncated' : stale ? 'stale' : 'unverified';
    if (['failed', 'stopped'].includes(last.event)) status = last.event;
  }
  return {
    name: info.name,
    mode: info.mode,
    manager,
    model: info.model,
    cpuOnly: info.cpuOnly,
    startedUtc: info.started,
    endsByUtc: info.endsBy,
    elapsedMs: last.elapsedMs,
    lastEventUtc: last.time,
    lastHeartbeatUtc:
      rows.findLast((row) => row.event === 'heartbeat')?.time ?? null,
    nextDueUtc: last.next,
    state: last.state,
    status,
    active: last.active,
    completed: last.completed,
    localCalls: last.localCalls ?? 0,
    verifiedCalls: last.verifiedCalls ?? 0,
    maximumGapMs: last.maximumGapMs,
    externalAttempts: last.externalAttempts,
    resetWindows,
    dayChecksMet,
    dayProof: dayChecksMet && status === 'day-passed' ? manager : null,
  };
}

function status(name) {
  try {
    if (!/^run-[a-zA-Z0-9]{6}$/.test(name)) throw Error('Invalid run name');
    const text = (file) => readFileSync(join(root, name, file), 'utf8');
    const json = (file) => JSON.parse(text(file));
    const info = json('run.json');
    if (info.name !== name) throw Error('Run name mismatch');
    return summarise(info, text('events.jsonl'), json);
  } catch {
    return { name, status: 'unavailable', dayProof: null };
  }
}

if (import.meta.main) {
  const names = process.argv.slice(2);
  if (!names.length) {
    console.error(
      'Usage: node scripts/report-research-endurance.mjs run-XXXXXX [...]',
    );
    process.exitCode = 1;
  } else console.log(JSON.stringify(names.map(status), null, 2));
}
