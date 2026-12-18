import assert from 'node:assert/strict';

export function dayComplete(observation) {
  const { elapsedMs, completed, resets, maximumGapMs } = observation;
  assert.ok(
    observation.sinceCompletionMs < observation.allowedDelayMs,
    'Scheduled reassessment overdue',
  );
  if (elapsedMs < 86400000) return false;
  // At midnight or at the end of a run an investigation can still be
  // finishing. Wait for publication without extending its deadline.
  if (observation.active || observation.started > completed) return false;
  assert.ok(
    completed >= 24 && resets >= 2 && maximumGapMs < 150000,
    'Incomplete day or clock gap',
  );
  assert.equal(
    observation.verifiedCalls,
    observation.localCalls,
    'Each local chat call needs a fresh, accepted receipt.',
  );
  return true;
}
