import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyProviderOutcome,
  clearCooldowns,
  createRouterState,
  getActiveTarget,
  getShortestCooldown,
  hotReloadConfig,
  remainingCooldownSecs,
  switchPinnedProvider,
} from './routerSim';
import { INITIAL_PROVIDERS, type ProviderConfig } from './tomlBuilder';

test('routes to lowest priority enabled provider first', () => {
  const state = createRouterState(INITIAL_PROVIDERS);
  const active = getActiveTarget(state, 1_000);
  assert.equal(active?.config.name, 'gemini-lite-1');
});

test('puts provider on cooldown on 429 and routes to next provider using Retry-After', () => {
  const state = createRouterState(INITIAL_PROVIDERS);
  const now = 10_000;
  const { nextState, routedTo, aborted } = applyProviderOutcome(
    state,
    'gemini-lite-1',
    { type: 'rate_limit', retryAfterSecs: 25 },
    now
  );

  assert.equal(aborted, false);
  assert.equal(routedTo, 'gemini-lite-2');
  assert.equal(remainingCooldownSecs(nextState.providers[0], now), 25);
  assert.equal(nextState.providers[0].failures, 1);
  assert.equal(getActiveTarget(nextState, now)?.config.name, 'gemini-lite-2');
  // Once Retry-After elapses, gemini-lite-1 becomes eligible again.
  assert.equal(getActiveTarget(nextState, now + 26_000)?.config.name, 'gemini-lite-1');
});

test('does not blindly failover on fatal 400/401 auth/request error', () => {
  const state = createRouterState(INITIAL_PROVIDERS);
  const { nextState, routedTo, aborted } = applyProviderOutcome(
    state,
    'gemini-lite-1',
    { type: 'fatal_auth', status: 400, message: 'Invalid schema' },
    5_000
  );

  assert.equal(aborted, true);
  assert.equal(routedTo, null);
  assert.equal(remainingCooldownSecs(nextState.providers[0], 5_000), 0);
  assert.equal(nextState.providers[0].failures, 1);
});

test('reports shortest remaining cooldown when all providers are cooling down', () => {
  const two: ProviderConfig[] = [
    { ...INITIAL_PROVIDERS[0], cooldownSeconds: 60 },
    { ...INITIAL_PROVIDERS[1], cooldownSeconds: 15 },
  ];
  let state = createRouterState(two);
  const now = 1_000;
  state = applyProviderOutcome(state, 'gemini-lite-1', { type: 'quota_exceeded' }, now).nextState;
  state = applyProviderOutcome(state, 'gemini-lite-2', { type: 'server_error', status: 503 }, now).nextState;

  assert.equal(getActiveTarget(state, now), null);
  const shortest = getShortestCooldown(state, now);
  assert.deepEqual(shortest, { name: 'gemini-lite-2', seconds: 15 });
});

test('switchPinnedProvider prioritizes pinned provider and hotReload preserves stats', () => {
  let state = createRouterState(INITIAL_PROVIDERS);
  const now = 2_000;

  state = applyProviderOutcome(
    state,
    'gemini-lite-1',
    { type: 'ok', tokens: 120, preview: 'Done' },
    now
  ).nextState;
  const switched = switchPinnedProvider(state, 'gemini-flash-2', now + 100);
  assert.equal(switched.ok, true);
  assert.equal(getActiveTarget(switched.nextState, now + 100)?.config.name, 'gemini-flash-2');

  const updatedList: ProviderConfig[] = [
    ...INITIAL_PROVIDERS,
    {
      id: 'p-5',
      name: 'deepseek-primary',
      kind: 'openai_compatible',
      model: 'deepseek-chat',
      apiKey: 'env:DEEPSEEK_API_KEY',
      baseUrl: 'https://api.deepseek.com/v1',
      priority: 50,
      cooldownSeconds: 60,
      enabled: true,
    },
  ];
  const reloaded = hotReloadConfig(switched.nextState, updatedList, now + 200);
  assert.equal(reloaded.providers.length, 5);
  assert.equal(reloaded.providers[0].requestsOk, 1);
  assert.equal(reloaded.pinnedName, 'gemini-flash-2');

  const cleared = clearCooldowns(reloaded, now + 300);
  assert.equal(remainingCooldownSecs(cleared.providers[0], now + 300), 0);
});
