export type ProviderKind = 'gemini' | 'openai_compatible';

export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  model: string;
  apiKey: string;
  baseUrl: string;
  priority: number;
  cooldownSeconds: number;
  enabled: boolean;
}

export interface AgentSettings {
  maxSteps: number;
  bashTimeoutSeconds: number;
  requestTimeoutSeconds: number;
  maxCooldownWaitSeconds: number;
}

export interface DexConfig {
  agent: AgentSettings;
  providers: ProviderConfig[];
  includeTemplates: boolean;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  maxSteps: 25,
  bashTimeoutSeconds: 60,
  requestTimeoutSeconds: 90,
  maxCooldownWaitSeconds: 30,
};

export const INITIAL_PROVIDERS: ProviderConfig[] = [
  {
    id: 'p-1',
    name: 'gemini-lite-1',
    kind: 'gemini',
    model: 'gemini-3.5-flash-lite',
    apiKey: 'env:GEMINI_API_KEY_1',
    baseUrl: '',
    priority: 10,
    cooldownSeconds: 60,
    enabled: true,
  },
  {
    id: 'p-2',
    name: 'gemini-lite-2',
    kind: 'gemini',
    model: 'gemini-3.5-flash-lite',
    apiKey: 'env:GEMINI_API_KEY_2',
    baseUrl: '',
    priority: 20,
    cooldownSeconds: 60,
    enabled: true,
  },
  {
    id: 'p-3',
    name: 'gemini-flash-1',
    kind: 'gemini',
    model: 'gemini-3.8-flash',
    apiKey: 'env:GEMINI_API_KEY_3',
    baseUrl: '',
    priority: 30,
    cooldownSeconds: 60,
    enabled: true,
  },
  {
    id: 'p-4',
    name: 'gemini-flash-2',
    kind: 'gemini',
    model: 'gemini-3.8-flash',
    apiKey: 'env:GEMINI_API_KEY_4',
    baseUrl: '',
    priority: 40,
    cooldownSeconds: 60,
    enabled: true,
  },
];

export const PROVIDER_PRESETS: Array<{
  label: string;
  kind: ProviderKind;
  model: string;
  apiKey: string;
  baseUrl: string;
  cooldownSeconds: number;
}> = [
  {
    label: 'Gemini 3.5 Flash Lite',
    kind: 'gemini',
    model: 'gemini-3.5-flash-lite',
    apiKey: 'env:GEMINI_API_KEY_5',
    baseUrl: '',
    cooldownSeconds: 60,
  },
  {
    label: 'Gemini 3.8 Flash',
    kind: 'gemini',
    model: 'gemini-3.8-flash',
    apiKey: 'env:GEMINI_API_KEY_6',
    baseUrl: '',
    cooldownSeconds: 60,
  },
  {
    label: 'DeepSeek Chat',
    kind: 'openai_compatible',
    model: 'deepseek-chat',
    apiKey: 'env:DEEPSEEK_API_KEY',
    baseUrl: 'https://api.deepseek.com/v1',
    cooldownSeconds: 60,
  },
  {
    label: 'OpenRouter',
    kind: 'openai_compatible',
    model: 'google/gemini-2.5-flash',
    apiKey: 'env:OPENROUTER_API_KEY',
    baseUrl: 'https://openrouter.ai/api/v1',
    cooldownSeconds: 90,
  },
  {
    label: 'Local Ollama',
    kind: 'openai_compatible',
    model: 'qwen2.5-coder:14b',
    apiKey: '',
    baseUrl: 'http://127.0.0.1:11434/v1',
    cooldownSeconds: 15,
  },
  {
    label: 'Groq',
    kind: 'openai_compatible',
    model: 'llama-3.3-70b-versatile',
    apiKey: 'env:GROQ_API_KEY',
    baseUrl: 'https://api.groq.com/openai/v1',
    cooldownSeconds: 45,
  },
];

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export function validateDexConfig(config: DexConfig): string[] {
  const errors: string[] = [];
  if (config.providers.length === 0) {
    errors.push('Define at least one provider entry.');
  }
  if (config.agent.maxSteps < 1) {
    errors.push('agent.max_steps must be at least 1.');
  }

  const seen = new Set<string>();
  let enabledCount = 0;

  for (const p of config.providers) {
    const name = p.name.trim();
    if (!name) {
      errors.push('Every provider must have a non-empty name.');
    } else if (seen.has(name)) {
      errors.push(`Duplicate provider name "${name}".`);
    } else {
      seen.add(name);
    }

    if (!p.model.trim()) {
      errors.push(`Provider "${name || 'unnamed'}" must specify a model.`);
    }

    if (p.kind === 'openai_compatible') {
      const url = p.baseUrl.trim();
      if (!url) {
        errors.push(`Provider "${name || 'unnamed'}" (openai_compatible) requires a base_url.`);
      } else if (!url.startsWith('http://') && !url.startsWith('https://')) {
        errors.push(`Provider "${name || 'unnamed'}" base_url must start with http:// or https://.`);
      }
    }

    if (p.cooldownSeconds < 1 || !Number.isFinite(p.cooldownSeconds)) {
      errors.push(`Provider "${name || 'unnamed'}" cooldown_seconds must be >= 1.`);
    }

    if (p.enabled) {
      enabledCount += 1;
    }
  }

  if (config.providers.length > 0 && enabledCount === 0) {
    errors.push('At least one provider must be enabled.');
  }

  return errors;
}

export function generateToml(config: DexConfig): string {
  const lines: string[] = [
    '# dex-agent config (~/.config/dex-agent/config.toml)',
    '# Override path via: dex-agent --config <PATH>',
    '',
    '[agent]',
    `max_steps = ${Math.max(1, Math.floor(config.agent.maxSteps))}`,
    `bash_timeout_seconds = ${Math.max(1, Math.floor(config.agent.bashTimeoutSeconds))}`,
    `request_timeout_seconds = ${Math.max(5, Math.floor(config.agent.requestTimeoutSeconds))}`,
    `max_cooldown_wait_seconds = ${Math.max(1, Math.floor(config.agent.maxCooldownWaitSeconds))}`,
    '',
  ];

  const sorted = [...config.providers].sort((a, b) => a.priority - b.priority);

  for (const p of sorted) {
    lines.push('[[providers]]');
    lines.push(`name = "${escapeTomlString(p.name.trim())}"`);
    lines.push(`kind = "${p.kind}"`);
    lines.push(`model = "${escapeTomlString(p.model.trim())}"`);
    lines.push(`api_key = "${escapeTomlString(p.apiKey.trim())}"`);
    if (p.baseUrl.trim()) {
      lines.push(`base_url = "${escapeTomlString(p.baseUrl.trim())}"`);
    }
    lines.push(`priority = ${Math.max(0, Math.floor(p.priority))}`);
    lines.push(`cooldown_seconds = ${Math.max(1, Math.floor(p.cooldownSeconds))}`);
    lines.push(`enabled = ${p.enabled ? 'true' : 'false'}`);
    lines.push('');
  }

  if (config.includeTemplates) {
    lines.push('# --- Commented Templates (DeepSeek, OpenRouter, Ollama) ---');
    lines.push('');
    lines.push('# [[providers]]');
    lines.push('# name = "deepseek-primary"');
    lines.push('# kind = "openai_compatible"');
    lines.push('# model = "deepseek-chat"');
    lines.push('# api_key = "env:DEEPSEEK_API_KEY"');
    lines.push('# base_url = "https://api.deepseek.com/v1"');
    lines.push('# priority = 50');
    lines.push('# cooldown_seconds = 60');
    lines.push('# enabled = true');
    lines.push('');
    lines.push('# [[providers]]');
    lines.push('# name = "openrouter-backup"');
    lines.push('# kind = "openai_compatible"');
    lines.push('# model = "google/gemini-2.5-flash"');
    lines.push('# api_key = "env:OPENROUTER_API_KEY"');
    lines.push('# base_url = "https://openrouter.ai/api/v1"');
    lines.push('# priority = 60');
    lines.push('# cooldown_seconds = 90');
    lines.push('# enabled = true');
    lines.push('');
    lines.push('# [[providers]]');
    lines.push('# name = "ollama-local"');
    lines.push('# kind = "openai_compatible"');
    lines.push('# model = "qwen2.5-coder:14b"');
    lines.push('# api_key = ""');
    lines.push('# base_url = "http://127.0.0.1:11434/v1"');
    lines.push('# priority = 100');
    lines.push('# cooldown_seconds = 15');
    lines.push('# enabled = true');
    lines.push('');
  }

  return lines.join('\n');
}
