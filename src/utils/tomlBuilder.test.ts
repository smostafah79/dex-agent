import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AGENT_SETTINGS,
  INITIAL_PROVIDERS,
  generateToml,
  validateDexConfig,
} from './tomlBuilder';

test('default config validates cleanly and renders 4 Gemini entries plus templates', () => {
  const cfg = {
    agent: DEFAULT_AGENT_SETTINGS,
    providers: INITIAL_PROVIDERS,
    includeTemplates: true,
  };
  assert.deepEqual(validateDexConfig(cfg), []);

  const toml = generateToml(cfg);
  assert.match(toml, /gemini-3\.5-flash-lite/);
  assert.match(toml, /gemini-3\.8-flash/);
  assert.match(toml, /env:GEMINI_API_KEY_1/);
  assert.match(toml, /# name = "deepseek-primary"/);
  assert.match(toml, /# name = "openrouter-backup"/);
  assert.match(toml, /# name = "ollama-local"/);
});

test('validator catches duplicate names, missing base_url, and all-disabled pools', () => {
  const errors = validateDexConfig({
    agent: DEFAULT_AGENT_SETTINGS,
    providers: [
      { ...INITIAL_PROVIDERS[0], enabled: false },
      {
        ...INITIAL_PROVIDERS[1],
        name: INITIAL_PROVIDERS[0].name,
        kind: 'openai_compatible',
        baseUrl: '',
        enabled: false,
      },
    ],
    includeTemplates: false,
  });

  assert.equal(errors.some((e) => e.includes('Duplicate provider name')), true);
  assert.equal(errors.some((e) => e.includes('requires a base_url')), true);
  assert.equal(errors.some((e) => e.includes('At least one provider must be enabled')), true);
});
