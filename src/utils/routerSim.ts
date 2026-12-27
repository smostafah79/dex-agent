import type { ProviderConfig } from './tomlBuilder';

export type SimulatedOutcome =
  | { type: 'ok'; tokens: number; preview: string }
  | { type: 'rate_limit'; retryAfterSecs?: number; message?: string }
  | { type: 'quota_exceeded'; message?: string }
  | { type: 'server_error'; status: 500 | 502 | 503 | 504; message?: string }
  | { type: 'network_timeout'; message?: string }
  | { type: 'fatal_auth'; status: 400 | 401 | 403; message?: string };

export interface ProviderRuntime {
  config: ProviderConfig;
  cooldownUntilMs: number | null;
  requestsOk: number;
  failures: number;
  lastError: string | null;
}

export interface RouterLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  text: string;
}

export interface RouterSimState {
  providers: ProviderRuntime[];
  pinnedName: string | null;
  logs: RouterLogEntry[];
  historyMessages: number;
}

function makeLog(
  id: string,
  level: RouterLogEntry['level'],
  text: string,
  nowMs: number
): RouterLogEntry {
  const date = new Date(nowMs);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return { id, timestamp: `${hh}:${mm}:${ss}`, level, text };
}

export function createRouterState(configs: ProviderConfig[]): RouterSimState {
  const sorted = [...configs].sort((a, b) => a.priority - b.priority);
  return {
    providers: sorted.map((config) => ({
      config,
      cooldownUntilMs: null,
      requestsOk: 0,
      failures: 0,
      lastError: null,
    })),
    pinnedName: null,
    logs: [],
    historyMessages: 2,
  };
}

export function remainingCooldownSecs(runtime: ProviderRuntime, nowMs: number): number {
  if (runtime.cooldownUntilMs === null || runtime.cooldownUntilMs <= nowMs) {
    return 0;
  }
  return Math.max(1, Math.ceil((runtime.cooldownUntilMs - nowMs) / 1000));
}

export function getOrderedEnabled(state: RouterSimState): ProviderRuntime[] {
  return [...state.providers]
    .filter((p) => p.config.enabled)
    .sort((a, b) => {
      const pinA = state.pinnedName === a.config.name ? 0 : 1;
      const pinB = state.pinnedName === b.config.name ? 0 : 1;
      if (pinA !== pinB) return pinA - pinB;
      return a.config.priority - b.config.priority;
    });
}

export function getActiveTarget(state: RouterSimState, nowMs: number): ProviderRuntime | null {
  const ordered = getOrderedEnabled(state);
  return ordered.find((p) => remainingCooldownSecs(p, nowMs) === 0) ?? null;
}

export function getShortestCooldown(
  state: RouterSimState,
  nowMs: number
): { name: string; seconds: number } | null {
  const ordered = getOrderedEnabled(state);
  let best: { name: string; seconds: number } | null = null;
  for (const p of ordered) {
    const secs = remainingCooldownSecs(p, nowMs);
    if (secs > 0 && (!best || secs < best.seconds)) {
      best = { name: p.config.name, seconds: secs };
    }
  }
  return best;
}

function outcomeShortLabel(outcome: SimulatedOutcome): string {
  switch (outcome.type) {
    case 'rate_limit':
      return 'rate-limited (429)';
    case 'quota_exceeded':
      return 'quota exceeded (402)';
    case 'server_error':
      return `server error (${outcome.status})`;
    case 'network_timeout':
      return 'network timeout';
    case 'fatal_auth':
      return `fatal auth/request error (${outcome.status})`;
    case 'ok':
      return 'ok';
  }
}

export function applyProviderOutcome(
  state: RouterSimState,
  targetName: string,
  outcome: SimulatedOutcome,
  nowMs: number
): { nextState: RouterSimState; routedTo: string | null; aborted: boolean } {
  const providers = state.providers.map((p) => ({ ...p }));
  const targetIdx = providers.findIndex((p) => p.config.name === targetName);
  if (targetIdx === -1) {
    return {
      nextState: {
        ...state,
        logs: [
          ...state.logs,
          makeLog(`log-${nowMs}-missing`, 'error', `Unknown provider '${targetName}'.`, nowMs),
        ],
      },
      routedTo: null,
      aborted: true,
    };
  }

  const target = providers[targetIdx];
  const newLogs: RouterLogEntry[] = [];

  if (outcome.type === 'ok') {
    target.requestsOk += 1;
    target.cooldownUntilMs = null;
    target.lastError = null;
    newLogs.push(
      makeLog(
        `log-${nowMs}-${targetName}-ok`,
        'success',
        `[${target.config.name}/${target.config.model}] 200 OK · ${outcome.tokens} tokens · ${outcome.preview}`,
        nowMs
      )
    );
    return {
      nextState: {
        ...state,
        providers,
        historyMessages: state.historyMessages + 2,
        logs: [...state.logs, ...newLogs],
      },
      routedTo: target.config.name,
      aborted: false,
    };
  }

  target.failures += 1;
  const label = outcomeShortLabel(outcome);
  target.lastError = outcome.message ? `${label}: ${outcome.message}` : label;

  if (outcome.type === 'fatal_auth') {
    newLogs.push(
      makeLog(
        `log-${nowMs}-${targetName}-fatal`,
        'error',
        `[${target.config.name}] ${label}. Aborted without blind failover.`,
        nowMs
      )
    );
    return {
      nextState: { ...state, providers, logs: [...state.logs, ...newLogs] },
      routedTo: null,
      aborted: true,
    };
  }

  const cooldownSecs =
    outcome.type === 'rate_limit' && outcome.retryAfterSecs
      ? Math.max(1, outcome.retryAfterSecs)
      : Math.max(1, target.config.cooldownSeconds);
  target.cooldownUntilMs = nowMs + cooldownSecs * 1000;

  const tempState: RouterSimState = { ...state, providers };
  const nextReady = getActiveTarget(tempState, nowMs);

  if (nextReady) {
    newLogs.push(
      makeLog(
        `log-${nowMs}-${targetName}-fail`,
        'warn',
        `[${target.config.name}] ${label}. Cooldown ${cooldownSecs}s -> switching to [${nextReady.config.name}] (${nextReady.config.model}) with full context.`,
        nowMs
      )
    );
    return {
      nextState: { ...state, providers, logs: [...state.logs, ...newLogs] },
      routedTo: nextReady.config.name,
      aborted: false,
    };
  }

  const shortest = getShortestCooldown(tempState, nowMs);
  newLogs.push(
    makeLog(
      `log-${nowMs}-${targetName}-all`,
      'warn',
      `[${target.config.name}] ${label}. Cooldown ${cooldownSecs}s. All providers cooling down${
        shortest ? ` (shortest: [${shortest.name}] in ${shortest.seconds}s)` : ''
      }.`,
      nowMs
    )
  );
  return {
    nextState: { ...state, providers, logs: [...state.logs, ...newLogs] },
    routedTo: null,
    aborted: false,
  };
}

export function switchPinnedProvider(
  state: RouterSimState,
  name: string,
  nowMs: number
): { nextState: RouterSimState; ok: boolean; message: string } {
  const found = state.providers.find((p) => p.config.name === name);
  if (!found) {
    const msg = `Unknown provider '${name}'. Run /status to list providers.`;
    return {
      nextState: { ...state, logs: [...state.logs, makeLog(`log-${nowMs}-sw`, 'error', msg, nowMs)] },
      ok: false,
      message: msg,
    };
  }
  if (!found.config.enabled) {
    const msg = `Provider '${name}' is disabled in config.toml.`;
    return {
      nextState: { ...state, logs: [...state.logs, makeLog(`log-${nowMs}-sw`, 'error', msg, nowMs)] },
      ok: false,
      message: msg,
    };
  }
  const msg = `Pinned active priority to [${name}].`;
  return {
    nextState: {
      ...state,
      pinnedName: name,
      logs: [...state.logs, makeLog(`log-${nowMs}-sw`, 'info', msg, nowMs)],
    },
    ok: true,
    message: msg,
  };
}

export function hotReloadConfig(
  state: RouterSimState,
  newConfigs: ProviderConfig[],
  nowMs: number
): RouterSimState {
  const prevByName = new Map(state.providers.map((p) => [p.config.name, p]));
  const sorted = [...newConfigs].sort((a, b) => a.priority - b.priority);

  const providers: ProviderRuntime[] = sorted.map((config) => {
    const prev = prevByName.get(config.name);
    if (prev) {
      return {
        ...prev,
        config,
      };
    }
    return {
      config,
      cooldownUntilMs: null,
      requestsOk: 0,
      failures: 0,
      lastError: null,
    };
  });

  const pinnedStillValid =
    state.pinnedName !== null &&
    providers.some((p) => p.config.name === state.pinnedName && p.config.enabled);

  const activeCount = providers.filter((p) => p.config.enabled).length;
  return {
    ...state,
    providers,
    pinnedName: pinnedStillValid ? state.pinnedName : null,
    logs: [
      ...state.logs,
      makeLog(
        `log-${nowMs}-reload`,
        'info',
        `Reloaded config.toml (${activeCount} enabled providers, ${state.historyMessages} messages preserved).`,
        nowMs
      ),
    ],
  };
}

export function clearCooldowns(state: RouterSimState, nowMs: number): RouterSimState {
  return {
    ...state,
    providers: state.providers.map((p) => ({ ...p, cooldownUntilMs: null })),
    logs: [
      ...state.logs,
      makeLog(`log-${nowMs}-reset`, 'info', 'Cleared all active cooldown timers.', nowMs),
    ],
  };
}
