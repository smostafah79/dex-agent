import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Download, Plus, RefreshCw, Trash2 } from 'lucide-react';
import {
  PROVIDER_PRESETS,
  generateToml,
  validateDexConfig,
  type AgentSettings,
  type ProviderConfig,
  type ProviderKind,
} from '../utils/tomlBuilder';
import { triggerDownload } from '../utils/zipBuilder';
import { CodeBlock } from './CodeBlock';

interface ConfigStudioProps {
  providers: ProviderConfig[];
  settings: AgentSettings;
  includeTemplates: boolean;
  onChangeProviders: (next: ProviderConfig[]) => void;
  onChangeSettings: (next: AgentSettings) => void;
  onChangeIncludeTemplates: (next: boolean) => void;
  onSyncToRouter: () => void;
}

export function ConfigStudio({
  providers,
  settings,
  includeTemplates,
  onChangeProviders,
  onChangeSettings,
  onChangeIncludeTemplates,
  onSyncToRouter,
}: ConfigStudioProps) {
  const [selectedPresetIdx, setSelectedPresetIdx] = useState(2); // DeepSeek preset default
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const configObj = useMemo(
    () => ({ agent: settings, providers, includeTemplates }),
    [settings, providers, includeTemplates]
  );

  const validationErrors = useMemo(() => validateDexConfig(configObj), [configObj]);
  const tomlOutput = useMemo(() => generateToml(configObj), [configObj]);

  const updateProvider = (id: string, patch: Partial<ProviderConfig>) => {
    onChangeProviders(providers.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const removeProvider = (id: string) => {
    onChangeProviders(providers.filter((p) => p.id !== id));
  };

  const movePriority = (id: string, direction: 'up' | 'down') => {
    const sorted = [...providers].sort((a, b) => a.priority - b.priority);
    const idx = sorted.findIndex((p) => p.id === id);
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (idx === -1 || swapIdx < 0 || swapIdx >= sorted.length) return;
    const temp = sorted[idx];
    sorted[idx] = sorted[swapIdx];
    sorted[swapIdx] = temp;
    onChangeProviders(sorted.map((p, i) => ({ ...p, priority: (i + 1) * 10 })));
  };

  const addFromPreset = () => {
    const preset = PROVIDER_PRESETS[selectedPresetIdx] ?? PROVIDER_PRESETS[0];
    const maxPrio = providers.reduce((m, p) => Math.max(m, p.priority), 0);
    const suffix = providers.length + 1;
    const slug = preset.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const newEntry: ProviderConfig = {
      id: `p-${Date.now()}-${suffix}`,
      name: `${slug}-${suffix}`,
      kind: preset.kind,
      model: preset.model,
      apiKey: preset.apiKey,
      baseUrl: preset.baseUrl,
      priority: maxPrio + 10,
      cooldownSeconds: preset.cooldownSeconds,
      enabled: true,
    };
    onChangeProviders([...providers, newEntry]);
  };

  const handleDownloadToml = () => {
    triggerDownload('config.toml', tomlOutput, 'application/toml;charset=utf-8');
  };

  const handleSync = () => {
    if (validationErrors.length > 0) return;
    onSyncToRouter();
    setSyncNotice('Synced to Router Lab (existing request counters preserved).');
    setTimeout(() => setSyncNotice(null), 2600);
  };

  const sortedProviders = useMemo(
    () => [...providers].sort((a, b) => a.priority - b.priority),
    [providers]
  );

  return (
    <section aria-label="TOML configuration studio" className="grid gap-6 xl:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] items-start">
      <div className="space-y-6">
        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Provider Pool</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Unlimited entries sorted by ascending priority. Use <code className="font-mono text-slate-700">env:VAR_NAME</code> to read API keys from your Debian environment.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <label htmlFor="preset-select" className="sr-only">
                Provider preset
              </label>
              <select
                id="preset-select"
                value={selectedPresetIdx}
                onChange={(e) => setSelectedPresetIdx(Number(e.target.value))}
                className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs text-slate-800 focus:border-sky-600 focus:outline-none"
              >
                {PROVIDER_PRESETS.map((preset, idx) => (
                  <option key={preset.label} value={idx}>
                    {preset.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={addFromPreset}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Provider
              </button>
            </div>
          </div>

          {validationErrors.length > 0 && (
            <div role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 space-y-1">
              <p className="font-semibold">Fix config validation issues before saving:</p>
              <ul className="list-disc pl-4 space-y-0.5">
                {validationErrors.map((err) => (
                  <li key={err}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="divide-y divide-slate-200 mt-2">
            {sortedProviders.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-sm text-slate-500 mb-3">No providers configured yet.</p>
                <button
                  type="button"
                  onClick={addFromPreset}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add First Provider
                </button>
              </div>
            ) : (
              sortedProviders.map((provider, idx) => (
                <div key={provider.id} className="py-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={provider.enabled}
                          onChange={(e) => updateProvider(provider.id, { enabled: e.target.checked })}
                          className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-sky-600"
                        />
                        <span className="sr-only">Enable {provider.name}</span>
                      </label>
                      <span className="font-mono text-sm font-semibold text-slate-900 truncate">
                        {provider.name || 'unnamed'}
                      </span>
                      <span className="text-xs text-slate-500 tabular-nums">
                        prio {provider.priority} · {provider.enabled ? 'enabled' : 'disabled'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => movePriority(provider.id, 'up')}
                        disabled={idx === 0}
                        aria-label={`Move ${provider.name} higher priority`}
                        className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePriority(provider.id, 'down')}
                        disabled={idx === sortedProviders.length - 1}
                        aria-label={`Move ${provider.name} lower priority`}
                        className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeProvider(provider.id)}
                        aria-label={`Remove ${provider.name}`}
                        className="ml-1 rounded-md border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.55fr)_96px]">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Name
                      </label>
                      <input
                        type="text"
                        value={provider.name}
                        onChange={(e) => updateProvider(provider.id, { name: e.target.value })}
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Adapter Kind
                      </label>
                      <select
                        value={provider.kind}
                        onChange={(e) =>
                          updateProvider(provider.id, { kind: e.target.value as ProviderKind })
                        }
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
                      >
                        <option value="gemini">gemini</option>
                        <option value="openai_compatible">openai_compatible</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Model
                      </label>
                      <input
                        type="text"
                        value={provider.model}
                        onChange={(e) => updateProvider(provider.id, { model: e.target.value })}
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Cooldown (s)
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={provider.cooldownSeconds}
                        onChange={(e) =>
                          updateProvider(provider.id, {
                            cooldownSeconds: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-sky-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        API Key (literal or env:VAR_NAME)
                      </label>
                      <input
                        type="text"
                        value={provider.apiKey}
                        onChange={(e) => updateProvider(provider.id, { apiKey: e.target.value })}
                        placeholder="env:GEMINI_API_KEY_1"
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-500 mb-1">
                        Base URL {provider.kind === 'openai_compatible' ? '(required)' : '(optional override)'}
                      </label>
                      <input
                        type="text"
                        value={provider.baseUrl}
                        onChange={(e) => updateProvider(provider.id, { baseUrl: e.target.value })}
                        placeholder={
                          provider.kind === 'gemini'
                            ? 'https://generativelanguage.googleapis.com'
                            : 'https://api.deepseek.com/v1'
                        }
                        className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">Runtime Limits</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="cfg-max-steps" className="block text-[11px] font-medium text-slate-500 mb-1">
                Max ReAct Steps
              </label>
              <input
                id="cfg-max-steps"
                type="number"
                min={1}
                value={settings.maxSteps}
                onChange={(e) =>
                  onChangeSettings({ ...settings, maxSteps: Math.max(1, Number(e.target.value) || 1) })
                }
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="cfg-bash-timeout" className="block text-[11px] font-medium text-slate-500 mb-1">
                Bash Timeout (s)
              </label>
              <input
                id="cfg-bash-timeout"
                type="number"
                min={1}
                value={settings.bashTimeoutSeconds}
                onChange={(e) =>
                  onChangeSettings({
                    ...settings,
                    bashTimeoutSeconds: Math.max(1, Number(e.target.value) || 1),
                  })
                }
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="cfg-req-timeout" className="block text-[11px] font-medium text-slate-500 mb-1">
                HTTP Timeout (s)
              </label>
              <input
                id="cfg-req-timeout"
                type="number"
                min={5}
                value={settings.requestTimeoutSeconds}
                onChange={(e) =>
                  onChangeSettings({
                    ...settings,
                    requestTimeoutSeconds: Math.max(5, Number(e.target.value) || 5),
                  })
                }
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="cfg-wait" className="block text-[11px] font-medium text-slate-500 mb-1">
                Max Cooldown Wait (s)
              </label>
              <input
                id="cfg-wait"
                type="number"
                min={1}
                value={settings.maxCooldownWaitSeconds}
                onChange={(e) =>
                  onChangeSettings({
                    ...settings,
                    maxCooldownWaitSeconds: Math.max(1, Number(e.target.value) || 1),
                  })
                }
                className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 tabular-nums"
              />
            </div>
          </div>

          <label className="mt-4 inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={includeTemplates}
              onChange={(e) => onChangeIncludeTemplates(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-slate-900"
            />
            Include commented templates for DeepSeek, OpenRouter, and local Ollama
          </label>
        </div>
      </div>

      <div className="space-y-3 xl:sticky xl:top-20">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Generated TOML</h2>
            <p className="font-mono text-xs text-slate-500">~/.config/dex-agent/config.toml</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSync}
              disabled={validationErrors.length > 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-40 whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Hot-Reload in Lab
            </button>
            <button
              type="button"
              onClick={handleDownloadToml}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Download config.toml
            </button>
          </div>
        </div>

        {syncNotice && (
          <p className="text-xs font-medium text-emerald-700">{syncNotice}</p>
        )}

        <CodeBlock
          code={tomlOutput}
          language="toml"
          filename="~/.config/dex-agent/config.toml"
          maxHeightClass="max-h-[640px]"
        />
      </div>
    </section>
  );
}
