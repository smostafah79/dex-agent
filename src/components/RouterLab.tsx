import { useEffect, useState, type FormEvent } from 'react';
import { Play, RotateCcw, Send, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
import {
  applyProviderOutcome,
  clearCooldowns,
  getActiveTarget,
  getOrderedEnabled,
  getShortestCooldown,
  remainingCooldownSecs,
  switchPinnedProvider,
  type RouterSimState,
} from '../utils/routerSim';
import {
  evaluateToolSafety,
  type SafetyMode,
  type ToolName,
} from '../utils/safety';
import type { ProviderConfig } from '../utils/tomlBuilder';

interface RouterLabProps {
  simState: RouterSimState;
  onUpdateSimState: (next: RouterSimState) => void;
  onReloadFromConfig: () => void;
  currentProviders: ProviderConfig[];
}

const SAMPLE_COMMANDS = [
  'cargo test --release',
  'ls -la /etc/systemd/system',
  'rm -rf /tmp/dex-cache',
  'rm -rf /',
  'mkfs.ext4 /dev/sda1',
  'dd if=/dev/zero of=/dev/sda bs=1M',
];

export function RouterLab({
  simState,
  onUpdateSimState,
  onReloadFromConfig,
}: RouterLabProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [safetyMode, setSafetyMode] = useState<SafetyMode>('ask');
  const [cliInput, setCliInput] = useState('');
  const [selectedTool, setSelectedTool] = useState<ToolName>('run_bash');
  const [testCommand, setTestCommand] = useState('cargo test --release');

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  const orderedEnabled = getOrderedEnabled(simState);
  const activeTarget = getActiveTarget(simState, nowMs);
  const shortestCooldown = getShortestCooldown(simState, nowMs);
  const safetyResult = evaluateToolSafety(safetyMode, selectedTool, testCommand);

  const sendPrompt = (promptText: string) => {
    const target = getActiveTarget(simState, nowMs);
    if (!target) {
      const shortest = getShortestCooldown(simState, nowMs);
      onUpdateSimState({
        ...simState,
        logs: [
          ...simState.logs,
          {
            id: `log-${nowMs}-none`,
            timestamp: new Date(nowMs).toTimeString().slice(0, 8),
            level: 'warn',
            text: shortest
              ? `All providers in cooldown. Shortest wait: [${shortest.name}] (${shortest.seconds}s).`
              : 'No enabled providers available. Add or enable one in Config.',
          },
        ],
      });
      return;
    }

    const preview =
      promptText.length > 52 ? `${promptText.slice(0, 52)}...` : promptText;
    const { nextState } = applyProviderOutcome(
      simState,
      target.config.name,
      { type: 'ok', tokens: 184, preview: `Replied to "${preview}"` },
      nowMs
    );
    onUpdateSimState(nextState);
  };

  const handleInject = (
    name: string,
    kind: 'ok' | '429' | '402' | '503' | '400'
  ) => {
    const t = Date.now();
    setNowMs(t);
    if (kind === 'ok') {
      const res = applyProviderOutcome(
        simState,
        name,
        { type: 'ok', tokens: 142, preview: 'read_file -> edit_file completed' },
        t
      );
      onUpdateSimState(res.nextState);
      return;
    }
    if (kind === '429') {
      const res = applyProviderOutcome(
        simState,
        name,
        { type: 'rate_limit', message: 'Too many requests' },
        t
      );
      onUpdateSimState(res.nextState);
      return;
    }
    if (kind === '402') {
      const res = applyProviderOutcome(
        simState,
        name,
        { type: 'quota_exceeded', message: 'Quota exhausted' },
        t
      );
      onUpdateSimState(res.nextState);
      return;
    }
    if (kind === '503') {
      const res = applyProviderOutcome(
        simState,
        name,
        { type: 'server_error', status: 503, message: 'Service unavailable' },
        t
      );
      onUpdateSimState(res.nextState);
      return;
    }
    const res = applyProviderOutcome(
      simState,
      name,
      { type: 'fatal_auth', status: 400, message: 'Invalid JSON schema payload' },
      t
    );
    onUpdateSimState(res.nextState);
  };

  const handleCliSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = cliInput.trim();
    if (!trimmed) return;
    setCliInput('');
    const t = Date.now();
    setNowMs(t);

    if (trimmed === '/help') {
      onUpdateSimState({
        ...simState,
        logs: [
          ...simState.logs,
          {
            id: `log-${t}-help`,
            timestamp: new Date(t).toTimeString().slice(0, 8),
            level: 'info',
            text: 'Commands: /status · /switch <provider> · /mode <ask|auto-edit|auto> · /reload · /clear · /help',
          },
        ],
      });
      return;
    }

    if (trimmed === '/status') {
      const summary = simState.providers
        .map((p) => {
          const cd = remainingCooldownSecs(p, t);
          const status = !p.config.enabled ? 'DISABLED' : cd > 0 ? `COOLDOWN ${cd}s` : 'READY';
          return `${simState.pinnedName === p.config.name ? '* ' : ''}${p.config.name} (p${p.config.priority}) ${status} [ok=${p.requestsOk} err=${p.failures}]`;
        })
        .join(' | ');
      onUpdateSimState({
        ...simState,
        logs: [
          ...simState.logs,
          {
            id: `log-${t}-status`,
            timestamp: new Date(t).toTimeString().slice(0, 8),
            level: 'info',
            text: `/status -> ${summary}`,
          },
        ],
      });
      return;
    }

    if (trimmed.startsWith('/switch')) {
      const name = trimmed.split(/\s+/)[1];
      if (!name) {
        onUpdateSimState({
          ...simState,
          logs: [
            ...simState.logs,
            {
              id: `log-${t}-sw-usage`,
              timestamp: new Date(t).toTimeString().slice(0, 8),
              level: 'error',
              text: 'Usage: /switch <provider_name>',
            },
          ],
        });
        return;
      }
      const res = switchPinnedProvider(simState, name, t);
      onUpdateSimState(res.nextState);
      return;
    }

    if (trimmed.startsWith('/mode')) {
      const modeArg = trimmed.split(/\s+/)[1] as SafetyMode | undefined;
      if (modeArg === 'ask' || modeArg === 'auto-edit' || modeArg === 'auto') {
        setSafetyMode(modeArg);
        onUpdateSimState({
          ...simState,
          logs: [
            ...simState.logs,
            {
              id: `log-${t}-mode`,
              timestamp: new Date(t).toTimeString().slice(0, 8),
              level: 'info',
              text: `Safety mode switched to '${modeArg}'.`,
            },
          ],
        });
      } else {
        onUpdateSimState({
          ...simState,
          logs: [
            ...simState.logs,
            {
              id: `log-${t}-mode-err`,
              timestamp: new Date(t).toTimeString().slice(0, 8),
              level: 'error',
              text: 'Usage: /mode <ask|auto-edit|auto>',
            },
          ],
        });
      }
      return;
    }

    if (trimmed === '/reload') {
      onReloadFromConfig();
      return;
    }

    if (trimmed === '/clear') {
      onUpdateSimState({
        ...simState,
        historyMessages: 0,
        logs: [
          ...simState.logs,
          {
            id: `log-${t}-clear`,
            timestamp: new Date(t).toTimeString().slice(0, 8),
            level: 'info',
            text: 'Conversation history cleared.',
          },
        ],
      });
      return;
    }

    sendPrompt(trimmed);
  };

  return (
    <section aria-label="Failover router and safety simulator" className="space-y-6">
      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Failover Routing Table</h2>
            <p className="mt-0.5 text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>
                Active target:{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {activeTarget ? activeTarget.config.name : 'All cooling down'}
                </span>
                {!activeTarget && shortestCooldown && (
                  <span className="ml-1 text-amber-700 tabular-nums">
                    (next eligible: {shortestCooldown.name} in {shortestCooldown.seconds}s)
                  </span>
                )}
              </span>
              <span aria-hidden="true" className="text-slate-300 hidden sm:inline">·</span>
              <span className="tabular-nums">
                {orderedEnabled.length} enabled · {simState.historyMessages} canonical msgs kept
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onUpdateSimState(clearCooldowns(simState, Date.now()))}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear Cooldowns
            </button>
            <button
              type="button"
              onClick={() => sendPrompt('Inspect Cargo.toml and run cargo test')}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              Send Request
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-2.5 px-4">Provider</th>
                <th className="py-2.5 px-3 text-right">Priority</th>
                <th className="py-2.5 px-3">Model</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">OK</th>
                <th className="py-2.5 px-3 text-right">Err</th>
                <th className="py-2.5 px-4 text-right">Simulate Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {simState.providers.map((row) => {
                const cd = remainingCooldownSecs(row, nowMs);
                const isPinned = simState.pinnedName === row.config.name;
                const isActive = activeTarget?.config.name === row.config.name;

                let statusText = 'READY';
                let statusClass = 'text-emerald-700 font-medium';
                if (!row.config.enabled) {
                  statusText = 'DISABLED';
                  statusClass = 'text-slate-400 font-medium';
                } else if (cd > 0) {
                  statusText = `COOLDOWN ${cd}s`;
                  statusClass = 'text-amber-700 font-medium';
                }

                return (
                  <tr
                    key={row.config.name}
                    className={isActive ? 'bg-sky-50/50' : 'hover:bg-slate-50'}
                  >
                    <td className="py-3 px-4 font-mono text-slate-900 whitespace-nowrap">
                      <span className="font-semibold">
                        {isPinned ? `* ${row.config.name}` : row.config.name}
                      </span>
                      {isActive && (
                        <span className="ml-2 text-[11px] font-sans text-sky-700">next</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                      {row.config.priority}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-700 whitespace-nowrap">
                      {row.config.model}
                    </td>
                    <td className={`py-3 px-3 font-mono tabular-nums whitespace-nowrap ${statusClass}`}>
                      {statusText}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                      {row.requestsOk}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700">
                      {row.failures}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          disabled={!row.config.enabled}
                          onClick={() => handleInject(row.config.name, 'ok')}
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-emerald-700 hover:bg-emerald-50 disabled:opacity-35"
                        >
                          200
                        </button>
                        <button
                          type="button"
                          disabled={!row.config.enabled}
                          onClick={() => handleInject(row.config.name, '429')}
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-amber-700 hover:bg-amber-50 disabled:opacity-35"
                        >
                          429
                        </button>
                        <button
                          type="button"
                          disabled={!row.config.enabled}
                          onClick={() => handleInject(row.config.name, '402')}
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-amber-700 hover:bg-amber-50 disabled:opacity-35"
                        >
                          402
                        </button>
                        <button
                          type="button"
                          disabled={!row.config.enabled}
                          onClick={() => handleInject(row.config.name, '503')}
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-amber-700 hover:bg-amber-50 disabled:opacity-35"
                        >
                          503
                        </button>
                        <button
                          type="button"
                          disabled={!row.config.enabled}
                          onClick={() => handleInject(row.config.name, '400')}
                          className="rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-red-700 hover:bg-red-50 disabled:opacity-35"
                        >
                          400
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <div className="rounded-lg border border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2.5">
            <span className="inline-flex items-center gap-2 font-mono text-xs text-slate-200">
              <Terminal aria-hidden="true" className="h-3.5 w-3.5 text-sky-400" />
              Interactive REPL Preview
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              mode: {safetyMode}
            </span>
          </div>

          <div className="code-scroll h-64 overflow-y-auto p-4 font-mono text-xs space-y-2">
            {simState.logs.length === 0 ? (
              <p className="text-slate-400">
                Click any outcome button above (such as 429) or run a slash command like /status, /switch gemini-flash-1, /mode auto-edit, or /reload.
              </p>
            ) : (
              simState.logs.map((entry) => {
                const colorClass =
                  entry.level === 'warn'
                    ? 'text-amber-300'
                    : entry.level === 'error'
                      ? 'text-red-300'
                      : entry.level === 'success'
                        ? 'text-emerald-300'
                        : 'text-slate-200';
                return (
                  <div key={entry.id} className="flex gap-3">
                    <span className="shrink-0 text-slate-500 tabular-nums">{entry.timestamp}</span>
                    <span className={colorClass}>{entry.text}</span>
                  </div>
                );
              })
            )}
          </div>

          <form
            onSubmit={handleCliSubmit}
            className="flex items-center gap-2 border-t border-slate-800 bg-slate-900/70 px-3 py-2.5"
          >
            <label htmlFor="repl-command" className="sr-only">
              REPL command or prompt
            </label>
            <span className="font-mono text-xs text-sky-300 whitespace-nowrap shrink-0">
              dex [{safetyMode}]&gt;
            </span>
            <input
              id="repl-command"
              type="text"
              value={cliInput}
              onChange={(e) => setCliInput(e.target.value)}
              placeholder="/status or prompt text..."
              className="w-full bg-transparent font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 whitespace-nowrap shrink-0"
            >
              <Send className="h-3 w-3" />
              Run
            </button>
          </form>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Safety & Denylist Tester</h3>
            <p className="mt-0.5 text-xs text-slate-600">
              Verifies the exact approval rules from <code className="font-mono text-slate-800">src/tools/safety.rs</code>. Catastrophic patterns are blocked even in <code className="font-mono text-slate-800">auto</code> mode.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <fieldset>
              <legend className="text-[11px] font-medium text-slate-500 mb-1.5">Safety Mode</legend>
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
                {(['ask', 'auto-edit', 'auto'] as SafetyMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setSafetyMode(m)}
                    className={`rounded px-3 py-1.5 font-mono text-xs font-medium transition-colors whitespace-nowrap ${
                      safetyMode === m
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </fieldset>

            <div>
              <label htmlFor="safety-tool" className="block text-[11px] font-medium text-slate-500 mb-1.5">
                Tool Call
              </label>
              <select
                id="safety-tool"
                value={selectedTool}
                onChange={(e) => setSelectedTool(e.target.value as ToolName)}
                className="rounded-md border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-900"
              >
                <option value="read_file">read_file</option>
                <option value="list_dir">list_dir</option>
                <option value="search_files">search_files</option>
                <option value="write_file">write_file</option>
                <option value="edit_file">edit_file</option>
                <option value="run_bash">run_bash</option>
              </select>
            </div>
          </div>

          {selectedTool === 'run_bash' && (
            <div className="space-y-2">
              <label htmlFor="bash-sample" className="block text-[11px] font-medium text-slate-500">
                Shell Command
              </label>
              <input
                id="bash-sample"
                type="text"
                value={testCommand}
                onChange={(e) => setTestCommand(e.target.value)}
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {SAMPLE_COMMANDS.map((cmd) => (
                  <button
                    key={cmd}
                    type="button"
                    onClick={() => setTestCommand(cmd)}
                    className="rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
                  >
                    {cmd}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div
            role="status"
            className={`flex items-start gap-2.5 rounded-md border px-4 py-3 text-xs ${
              safetyResult.action === 'block'
                ? 'border-red-200 bg-red-50 text-red-900'
                : safetyResult.action === 'prompt'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            {safetyResult.action === 'block' ? (
              <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-red-600" />
            ) : (
              <ShieldCheck
                className={`h-4 w-4 shrink-0 mt-0.5 ${
                  safetyResult.action === 'prompt' ? 'text-amber-600' : 'text-emerald-600'
                }`}
              />
            )}
            <div>
              <p className="font-mono font-semibold uppercase">
                {safetyResult.action === 'block'
                  ? 'BLOCKED'
                  : safetyResult.action === 'prompt'
                    ? 'PROMPT [y/N]'
                    : 'AUTO-APPROVED'}
              </p>
              <p className="mt-0.5">{safetyResult.reason}</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
