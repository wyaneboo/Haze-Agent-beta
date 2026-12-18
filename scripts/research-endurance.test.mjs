import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayComplete } from './research-endurance.mjs';

const observed = {
  elapsedMs: 86400000,
  completed: 24,
  started: 24,
  resets: 2,
  maximumGapMs: 11000,
  active: 0,
  localCalls: 72,
  verifiedCalls: 72,
  sinceCompletionMs: 200000,
  allowedDelayMs: 3920000,
};
test('requires a full day and the daily reset', () => {
  assert.equal(dayComplete(observed), true);
  assert.equal(dayComplete({ ...observed, elapsedMs: 86399999 }), false);
  for (const change of [
    { resets: 1 },
    { maximumGapMs: 150000 },
    { completed: 23, started: 23 },
  ])
    assert.throws(() => dayComplete({ ...observed, ...change }), /Incomplete/);
});
test('allows the last scheduled job to finish within its original deadline', () => {
  const working = { ...observed, started: 25, active: 1, localCalls: 73 };
  assert.equal(dayComplete(working), false);
  assert.equal(dayComplete({ ...working, active: 0 }), false);
  for (const state of [working, observed])
    assert.throws(
      () => dayComplete({ ...state, sinceCompletionMs: state.allowedDelayMs }),
      /overdue/,
    );
  assert.equal(
    dayComplete({
      ...working,
      active: 0,
      completed: 25,
      verifiedCalls: 73,
      elapsedMs: 86490000,
    }),
    true,
  );
});
test('requires all local requests to have accepted receipts at the finish', () => {
  assert.throws(() => dayComplete({ ...observed, localCalls: 73 }), /receipt/);
});
