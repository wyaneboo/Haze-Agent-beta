import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

interface Configuration {
  keys: string[];
  execute(tokens: string[]): Promise<string>;
  redact(value: string): string;
  launchEnvironment(): NodeJS.ProcessEnv;
}

const { createDevConfig } = (await import(
  new URL('../../scripts/dev-config.mjs', import.meta.url).href
)) as {
  createDevConfig: (options: {
    root: string;
    env?: NodeJS.ProcessEnv;
  }) => Configuration;
};
const directories: string[] = [];
const managerLimits = [
  ['HAZE_MANAGER_MAX_MODEL_CALLS', '6', 1, 64],
  ['HAZE_MANAGER_MAX_RETRIEVALS', '4', 0, 32],
  ['HAZE_MANAGER_TIMEOUT_MS', '120000', 1000, 1_800_000],
  ['HAZE_MANAGER_MAX_OUTPUT_TOKENS', '2400', 1, 32_768],
  ['HAZE_MANAGER_MAX_CORRECTIONS', '1', 0, 8],
] as const;

async function workspace(content = '', env: NodeJS.ProcessEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'haze-dev-config-'));
  directories.push(root);
  await writeFile(join(root, '.env'), content);
  return { root, configuration: createDevConfig({ root, env }) };
}

afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe('development console configuration', () => {
  it('launches Luna with a redacted OpenAI key independently of the generic provider key', async () => {
    const { configuration } = await workspace('', {
      HAZE_PROVIDER: 'openai-compatible',
      HAZE_MODEL: 'gpt-6-luna',
      HAZE_PROVIDER_BASE_URL: 'https://api.openai.com/v1',
      HAZE_PROVIDER_API_KEY: '',
      OPENAI_API_KEY: 'openai-key',
    });
    expect(configuration.launchEnvironment()).toMatchObject({
      OPENAI_API_KEY: 'openai-key',
      HAZE_PROVIDER_API_KEY: '',
    });
    expect(await configuration.execute(['config', 'validate'])).toContain(
      'Configuration syntax is valid',
    );
    expect(
      await configuration.execute(['config', 'get', 'OPENAI_API_KEY']),
    ).toBe('OPENAI_API_KEY = [redacted]  [environment]');
  });

  it('loads sample mode from .env and isolates its default state without changing model settings', async () => {
    const content = [
      'SAMPLE_MODE=true',
      'STATE_DIR=.state/general-v2',
      'HAZE_PROVIDER=nightshift',
      'HAZE_MODEL=sample-test-model',
      '',
    ].join('\n');
    const { root, configuration } = await workspace(content);
    expect(configuration.launchEnvironment()).toMatchObject({
      SAMPLE_MODE: 'true',
      HAZE_TASK_STATE_DIR: '.state/sample-mode',
      HAZE_PROVIDER: 'nightshift',
      HAZE_MODEL: 'sample-test-model',
    });
    expect(
      await configuration.execute(['config', 'get', 'HAZE_TASK_STATE_DIR']),
    ).toContain('sample mode default');
    expect(await readFile(join(root, '.env'), 'utf8')).toBe(content);
    expect(
      createDevConfig({
        root,
        env: { SAMPLE_MODE: 'false' },
      }).launchEnvironment().HAZE_TASK_STATE_DIR,
    ).toBeUndefined();
    expect(
      createDevConfig({
        root,
        env: { HAZE_TASK_STATE_DIR: '.state/custom-sample' },
      }).launchEnvironment().HAZE_TASK_STATE_DIR,
    ).toBe('.state/custom-sample');
  });
  it.each(managerLimits)(
    'shows the default %s and persists supported boundary values',
    async (key, defaultValue, minimum, maximum) => {
      const { root, configuration } = await workspace('KEEP=untouched\n');
      const defaultLine = `${key} = "${defaultValue}"  [default]`;
      expect(await configuration.execute(['config', 'show'])).toContain(
        defaultLine,
      );
      expect(await configuration.execute(['config', 'get', key])).toBe(
        defaultLine,
      );

      for (const value of [minimum, maximum]) {
        const saved = String(value);
        expect(
          await configuration.execute(['config', 'set', key, saved]),
        ).toContain('Restart the app');
        expect(parseEnv(await readFile(join(root, '.env'), 'utf8'))).toEqual({
          KEEP: 'untouched',
          [key]: saved,
        });
        const reloaded = createDevConfig({ root, env: {} });
        expect(await reloaded.execute(['config', 'get', key])).toBe(
          `${key} = "${saved}"  [.env]`,
        );
        expect(await reloaded.execute(['config', 'validate'])).toContain(
          'Configuration syntax is valid',
        );
      }
    },
  );

  it.each(managerLimits)(
    'rejects invalid %s without changing the saved configuration',
    async (key, _defaultValue, minimum, maximum) => {
      const initial = 'KEEP=untouched\n';
      const { root, configuration } = await workspace(initial);
      for (const invalid of [
        String(minimum - 1),
        String(maximum + 1),
        '1.5',
        'unlimited',
        '',
      ]) {
        await expect(
          configuration.execute(['config', 'set', key, invalid]),
        ).rejects.toThrow(`must be an integer from ${minimum} to ${maximum}`);
        expect(await readFile(join(root, '.env'), 'utf8')).toBe(initial);
      }
    },
  );

  it('reports invalid Manager limits already present in the environment', async () => {
    const { configuration } = await workspace('', {
      HAZE_MANAGER_MAX_MODEL_CALLS: '0',
      HAZE_MANAGER_TIMEOUT_MS: 'unlimited',
    });
    const result = await configuration.execute(['config', 'validate']);
    expect(result).toContain(
      'HAZE_MANAGER_MAX_MODEL_CALLS must be an integer from 1 to 64',
    );
    expect(result).toContain(
      'HAZE_MANAGER_TIMEOUT_MS must be an integer from 1000 to 1800000',
    );
  });

  it('redacts secrets before startup, including overridden credentials and URL userinfo', async () => {
    const { root } = await workspace('NVIDIA_API_KEY=root-secret-value\n');
    await writeFile(
      join(root, '.env.local'),
      'HAZE_PROVIDER_API_KEY=local-secret-value\n',
    );
    const configuration = createDevConfig({
      root,
      env: { NVIDIA_API_KEY: 'process-secret-value' },
    });
    const logs = configuration.redact(
      'root-secret-value local-secret-value process-secret-value https://user:password@example.com/path Authorization: Bearer token-value',
    );
    expect(logs).not.toMatch(
      /root-secret|local-secret|process-secret|user:password|token-value/,
    );
    const result = await configuration.execute(['config', 'show']);
    expect(result).toContain('NVIDIA_API_KEY = [redacted]  [environment]');
    expect(result).toContain(
      'HAZE_PROVIDER_API_KEY = [redacted]  [.env.local]',
    );
    expect(result).not.toContain('secret-value');
  });

  it('reports the same development file precedence as Vite, including explicit empties', async () => {
    const { root } = await workspace(
      'HAZE_MODEL=root-model\nZETARIS_API_KEY=\n',
    );
    const adapter = join(root, 'app', 'adapters', 'zetaris');
    await mkdir(adapter, { recursive: true });
    await writeFile(
      join(adapter, '.env.local'),
      'HAZE_MODEL=legacy-model\nZETARIS_API_KEY=legacy-secret\n',
    );
    await writeFile(join(root, '.env.local'), 'HAZE_MODEL=local-model\n');
    await writeFile(
      join(root, '.env.development'),
      'HAZE_MODEL=development-model\n',
    );
    await writeFile(
      join(root, '.env.development.local'),
      'HAZE_MODEL=development-local-model\n',
    );
    const configuration = createDevConfig({ root, env: {} });
    expect(
      await configuration.execute(['config', 'get', 'HAZE_MODEL']),
    ).toContain('"development-local-model"  [.env.development.local]');
    expect(
      await configuration.execute(['config', 'get', 'ZETARIS_API_KEY']),
    ).toContain('(empty)  [.env]');
  });

  it('updates duplicate assignments while preserving unrelated bytes and comments', async () => {
    const original =
      '# keep this comment\r\nUNRELATED="one\r\ntwo" # retain inline\r\nHAZE_MODEL=old # selected model\r\nexport HAZE_MODEL=shadowed\r\nTAIL=value\r\n';
    const { root, configuration } = await workspace(original);
    const message = await configuration.execute([
      'config',
      'set',
      'HAZE_MODEL',
      'new-model',
    ]);
    const result = await readFile(join(root, '.env'), 'utf8');
    expect(result).toContain(
      '# keep this comment\r\nUNRELATED="one\r\ntwo" # retain inline\r\n',
    );
    expect(result).toContain('HAZE_MODEL="new-model" # selected model\r\n');
    expect(result).toContain('TAIL=value\r\n');
    expect(parseEnv(result).HAZE_MODEL).toBe('new-model');
    expect(result).not.toMatch(/old|shadowed/);
    expect(message).toContain('Restart the app');
    expect(await readdir(root)).toEqual(['.env']);
  });

  it('does not change the running environment or expose a newly saved credential', async () => {
    const env = { NVIDIA_API_KEY: 'running-secret' };
    const { root, configuration } = await workspace('', env);
    const message = await configuration.execute([
      'config',
      'set',
      'NVIDIA_API_KEY',
      'new-secret-value',
    ]);
    expect(env.NVIDIA_API_KEY).toBe('running-secret');
    expect(
      parseEnv(await readFile(join(root, '.env'), 'utf8')).NVIDIA_API_KEY,
    ).toBe('new-secret-value');
    expect(message).toContain('overridden by environment');
    expect(message).not.toContain('new-secret-value');
    expect(configuration.redact('running-secret new-secret-value')).toBe(
      '[redacted] [redacted]',
    );
  });

  it('warns when a development-specific file overrides a saved setting', async () => {
    const { root, configuration } = await workspace('');
    await writeFile(
      join(root, '.env.development.local'),
      'HAZE_MODEL=override-model\n',
    );
    expect(
      await configuration.execute([
        'config',
        'set',
        'HAZE_MODEL',
        'saved-model',
      ]),
    ).toContain('overridden by .env.development.local');
    expect(
      await configuration.execute(['config', 'get', 'HAZE_MODEL']),
    ).toContain('override-model');
  });

  it('round-trips JSON and literal punctuation through Node dotenv without shell expansion', async () => {
    const { root, configuration } = await workspace('');
    const value = JSON.stringify({
      version: 1,
      profiles: { local: { provider: 'nightshift', model: 'model-name' } },
    });
    await configuration.execute([
      'config',
      'set',
      'HAZE_MODEL_ROUTES_JSON',
      value,
    ]);
    await configuration.execute([
      'config',
      'set',
      'NVIDIA_API_KEY',
      'literal $0 $(command) # apostrophe\' quote"',
    ]);
    const values = parseEnv(await readFile(join(root, '.env'), 'utf8'));
    expect(values.HAZE_MODEL_ROUTES_JSON).toBe(value);
    expect(values.NVIDIA_API_KEY).toBe(
      'literal $0 $(command) # apostrophe\' quote"',
    );
  });

  it.each([
    ['PATH', 'new-path', 'Unsupported setting'],
    ['HAZE_TASK_PORT', '0', 'integer from 1 to 65535'],
    ['HAZEOPS_COVERAGE', 'moon', 'must be one of'],
    ['HAZE_PROVIDER', 'unknown-provider', 'must be one of'],
    ['HAZE_MODEL', 'bad\nINJECTED=true', 'single line'],
    ['HAZE_MODEL', 'bad\u001b[2J', 'control characters'],
    ['NVIDIA_API_KEY', '$HOME', 'interpolation syntax'],
    [
      'HAZE_PROVIDER_BASE_URL',
      'https://user:password@example.com',
      'without credentials',
    ],
    ['HAZE_MODEL_ROUTES_JSON', '{"version":2,"profiles":{}}', 'version: 1'],
  ])(
    'rejects invalid %s before writing anything',
    async (key, value, expected) => {
      const initial = 'KEEP=untouched\n';
      const { root, configuration } = await workspace(initial);
      await expect(
        configuration.execute(['config', 'set', key, value]),
      ).rejects.toThrow(expected);
      expect(await readFile(join(root, '.env'), 'utf8')).toBe(initial);
    },
  );

  it('validates model-route references and supports credentials explicitly named by profiles', async () => {
    const profiles = JSON.stringify({
      version: 1,
      profiles: {
        specialist: {
          provider: 'openai-compatible',
          model: 'test-model',
          base_url: 'https://example.com/v1',
          credential_env: 'SPECIALIST_ACCESS',
        },
      },
    });
    const mappings = JSON.stringify({
      version: 1,
      routes: { Manager: 'missing' },
    });
    const { root, configuration } = await workspace(
      `HAZE_MODEL_ROUTES_JSON='${profiles}'\nHAZE_AGENT_ROUTES_JSON='${mappings}'\n`,
    );
    expect(configuration.keys).toContain('SPECIALIST_ACCESS');
    await configuration.execute([
      'config',
      'set',
      'SPECIALIST_ACCESS',
      'named-secret',
    ]);
    expect(
      await configuration.execute(['config', 'get', 'SPECIALIST_ACCESS']),
    ).toContain('[redacted]');
    expect(configuration.redact('named-secret')).toBe('[redacted]');
    expect(await configuration.execute(['config', 'validate'])).toContain(
      'Manager references a missing model profile',
    );
    expect(
      parseEnv(await readFile(join(root, '.env'), 'utf8')).SPECIALIST_ACCESS,
    ).toBe('named-secret');
  });

  it('safely replaces an existing multiline target value', async () => {
    const { root, configuration } = await workspace(
      'HAZE_MODEL="first\nsecond" # explanation\nKEEP=untouched\n',
    );
    await configuration.execute(['config', 'set', 'HAZE_MODEL', 'replacement']);
    expect(await readFile(join(root, '.env'), 'utf8')).toBe(
      'HAZE_MODEL="replacement" # explanation\nKEEP=untouched\n',
    );
  });

  it('does not discard following lines when the target has an unterminated quote', async () => {
    const initial = 'HAZE_MODEL="broken\nKEEP=untouched\n';
    const { root, configuration } = await workspace(initial);
    await expect(
      configuration.execute(['config', 'set', 'HAZE_MODEL', 'replacement']),
    ).rejects.toThrow('unterminated');
    expect(await readFile(join(root, '.env'), 'utf8')).toBe(initial);
  });

  it('provides a bounded offline validation result without claiming live readiness', async () => {
    const { configuration } = await workspace(
      'HAZE_PROVIDER=offline\nHAZE_NIGHTSHIFT_MAX_JOBS=128\n',
    );
    expect(await configuration.execute(['config', 'validate'])).toContain(
      'does not verify credentials, model readiness, or source access',
    );
    expect(await configuration.execute(['config'])).toContain(
      'config set KEY VALUE',
    );
  });
});
