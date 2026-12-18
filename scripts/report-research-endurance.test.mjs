import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarise } from './report-research-endurance.mjs';

const start = Date.parse('2026-12-17T18:00:00Z');
const minute = 60000;
const iso = (minutes) => new Date(start + minutes * minute).toISOString();

// One heartbeat a minute, two initial comparisons and then hourly reviews.
function fixture(native = false, minutes = 1440) {
  const info = {
    name: 'run-test01',
    started: iso(0),
    endsBy: iso(1440),
    mode: '--day',
    ...(native ? { manager: 'ollama', model: 'qwen2.5:1.5b' } : {}),
  };
  const rows = [];
  const reports = new Map();
  let completed = 0;
  for (let t = 0; t <= minutes; t++) {
    const comparison = t === 1 || t % 60 === 2;
    if (comparison) completed++;
    const id = '12345678-1234-4123-8123-' + String(completed).padStart(12, '0');
    const row = {
      event: t === 0 ? 'started' : comparison ? 'verified' : 'heartbeat',
      time: iso(t),
      elapsedMs: t * minute,
      completed,
      maximumGapMs: 15000,
      externalAttempts: 0,
      state: 'running',
      active: 0,
      next: iso(t + 1),
      reset: iso(t < 1320 ? 1320 : 2760),
      searches: { charged: 0, reserved: 0 },
      ...(comparison ? { investigation: id, toolCalls: 5 } : {}),
    };
    if (native) {
      row.manager = 'ollama';
      row.localCalls = row.verifiedCalls = completed * 2;
      if (comparison) {
        row.modelCalls = 2;
        row.report = id + '.json';
        reports.set(row.report, {
          manager: info.manager,
          model: info.model,
          investigation: id,
          charged: { model_calls: 2, searches: 0 },
          qualified: false,
          decisions: ['apply_plan', 'finalize'],
          receipts: [0, 1].map((index) => ({
            id: id + '-' + index,
            receipt: {
              response_model: info.model,
              response_status: 'stop',
              http_status: 200,
              input_tokens: 1500,
              output_tokens: 250,
            },
          })),
        });
      }
    }
    rows.push(row);
  }
  if (minutes === 1440)
    rows.push({
      ...rows.at(-1),
      event: 'day-passed',
      state: 'stopped',
      resetWindows: 2,
    });
  return {
    rows,
    info,
    reports,
    status: (suffix = '', now = minutes) =>
      summarise(
        info,
        rows.map((row) => JSON.stringify(row) + '\n').join('') + suffix,
        (name) => reports.get(name),
        start + now * minute,
      ),
  };
}

test('legacy scripted trials only prove scheduler progress', () => {
  const { status } = fixture();
  const result = status();
  assert.equal(result.manager, 'scripted');
  assert.equal(result.completed, 25);
  assert.equal(result.resetWindows, 2);
  assert.equal(result.dayProof, 'scripted');
  assert.equal(result.verifiedCalls, 0);
});

test('reports live progress, then marks a silent or incomplete run', () => {
  const { rows, status } = fixture(true, 3);
  assert.equal(status().status, 'running');
  assert.equal(status().lastHeartbeatUtc, iso(3));
  assert.equal(status().nextDueUtc, iso(4));
  assert.equal(status().dayProof, null);
  assert.equal(status('', 6).status, 'stale');
  assert.equal(status('{"event":').status, 'truncated');
  rows.push({ ...rows.at(-1), state: 'stopped', event: 'failed' });
  assert.equal(status('', 6).status, 'failed');
});

test('requires the final monitor event as well as a day of checks', () => {
  const { rows, status } = fixture();
  const end = rows.pop();
  assert.equal(status().dayProof, null);
  assert.equal(status('', 1450).status, 'stale');
  rows.push({ ...end, event: 'failed' });
  assert.equal(status().dayProof, null);
  rows.push(end);
  assert.equal(status().dayProof, null);
});

test('rejects a claimed day with bad progress or an incomplete tail', () => {
  const { rows, status } = fixture();
  assert.equal(status('{').dayProof, null);
  for (const change of [
    { maximumGapMs: 150000 },
    { externalAttempts: 1 },
    { resetWindows: 1 },
    { completed: 26 },
    { active: 1 },
    { elapsedMs: 86399999 },
  ]) {
    const end = rows.pop();
    rows.push({ ...end, ...change });
    const report = status();
    assert.equal(report.dayProof, null);
    assert.notEqual(report.status, 'day-passed');
    rows[rows.length - 1] = end;
  }
  rows.splice(20, 10);
  assert.equal(status().dayProof, null);
});

test('native proof counts distinct real receipts for every comparison', () => {
  const { status, rows, reports } = fixture(true);
  assert.equal(status().dayProof, 'ollama');
  assert.equal(status().verifiedCalls, 50);
  const [first, second] = reports.values();
  second.receipts[0].id = first.receipts[0].id;
  assert.equal(status().dayProof, null);
  second.receipts[0].id = 'distinct';
  first.receipts[1].receipt.synthetic = true;
  assert.equal(status().dayProof, null);
  delete first.receipts[1].receipt.synthetic;
  rows.at(-1).localCalls++;
  assert.equal(status().dayProof, null);
  rows.at(-1).localCalls--;
  reports.clear();
  assert.equal(status().dayProof, null);
});

test('relabeling a scripted trial cannot establish native proof', () => {
  const { info, status } = fixture();
  info.manager = 'ollama';
  info.model = 'qwen2.5:1.5b';
  assert.equal(status().dayProof, null);
  assert.notEqual(status().status, 'day-passed');
});

test('a fresh tail cannot conceal a missed hourly review or reversed counter', () => {
  const overdue = fixture();
  // The third comparison should have happened at t=62.
  const third = overdue.rows[62];
  overdue.rows[62] = {
    ...overdue.rows[61],
    time: third.time,
    elapsedMs: third.elapsedMs,
  };
  for (let t = 63; t < 70; t++) overdue.rows[t].completed--;
  overdue.rows[70] = { ...third, time: iso(70), elapsedMs: 70 * minute };
  assert.equal(overdue.status().dayProof, null);
  const native = fixture(true);
  native.rows[100].localCalls += 1;
  assert.equal(native.status().dayProof, null);
});
