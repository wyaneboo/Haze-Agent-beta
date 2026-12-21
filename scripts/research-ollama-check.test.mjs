import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { installLocalCheck } from './research-ollama-check.mjs';

test('a cloud profile blocks legacy inference before it can replace fetch', (t) => {
  t.mock.property(process, 'env', { HAZE_RESEARCH_CLOUD_PROFILE: 'cloud' });
  const before = globalThis.fetch;
  assert.throws(() => installLocalCheck(), /HAZE_RESEARCH_CLOUD_PROFILE/);
  assert.equal(globalThis.fetch, before);
});

test('a project cloud profile still applies when a proof omits the environment', (t) => {
  t.mock.property(process, 'env', { HAZE_RESEARCH_CLOUD_PROFILE: '' });
  t.mock.method(fs, 'readFileSync', (file) => {
    assert.equal(file.href, new URL('../.env', import.meta.url).href);
    return 'HAZE_RESEARCH_CLOUD_PROFILE="cloud" # live research';
  });
  const before = globalThis.fetch;
  assert.throws(
    () => installLocalCheck({ publicLiterature: true, inference: true }),
    /HAZE_RESEARCH_CLOUD_PROFILE/,
  );
  assert.equal(globalThis.fetch, before);
});

test('unreadable research configuration fails closed while scripted checks stay available', (t) => {
  t.mock.property(process, 'env', {});
  t.mock.method(fs, 'readFileSync', () => {
    throw Object.assign(new Error('Configuration unavailable'), {
      code: 'EACCES',
    });
  });
  const before = globalThis.fetch;
  assert.throws(() => installLocalCheck(), /Configuration unavailable/);
  const scripted = installLocalCheck({ inference: false });
  try {
    assert.deepEqual(scripted.env, {});
  } finally {
    scripted.restore();
  }
  assert.equal(globalThis.fetch, before);
});
