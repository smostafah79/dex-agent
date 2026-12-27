export interface ProjectFile {
  path: string;
  folder: string;
  name: string;
  content: string;
  language: 'rust' | 'toml' | 'markdown';
  summary: string;
  lineCount: number;
  bytes: number;
}

const FILE_SUMMARIES: Record<string, string> = {
  'Cargo.toml': 'Crate manifest with rustls-tls reqwest, tokio, clap, rustyline, regex, and release profile.',
  'config.example.toml': 'Ready-to-use config with 4 Gemini entries plus commented DeepSeek, OpenRouter, and Ollama templates.',
  'README.md': 'Debian build, installation (~/.local/bin/dex-agent), and CLI usage instructions.',
  'src/main.rs': 'clap CLI parser, rustyline REPL with persistent history, slash commands, and /status table.',
  'src/types.rs': 'Provider-agnostic canonical protocol: Role, Message, ToolCall, ToolDefinition, LlmResponse.',
  'src/config.rs': 'TOML config loader, validator, unique-name enforcement, and env:VAR_NAME key expansion.',
  'src/router.rs': 'Dynamic priority & cooldown failover router with /switch pinning and /reload stat preservation.',
  'src/agent.rs': 'Debian system prompt builder and multi-step ReAct tool-calling loop.',
  'src/providers/mod.rs': 'LlmProvider async trait, typed ProviderError enum, HTTP classifier, and secret redactor.',
  'src/providers/gemini.rs': 'Google Gemini Native REST adapter with consecutive functionResponse merging & thoughtSignature support.',
  'src/providers/openai_compat.rs': 'OpenAI-compatible REST adapter for OpenAI, DeepSeek, OpenRouter, Groq, Ollama, and vLLM.',
  'src/tools/mod.rs': 'JSON Schema tool definitions and unified tool dispatcher.',
  'src/tools/safety.rs': 'SafetyMode (ask, auto-edit, auto), inline diff/write previews, [y/N] prompt, and catastrophic denylist.',
  'src/tools/fs.rs': 'read_file, write_file, edit_file, list_dir, and search_files with UTF-8-safe truncation.',
  'src/tools/bash.rs': 'run_bash via /bin/bash -c with kill-on-timeout and 16KB output capping.',
};

const FILE_ORDER = [
  'Cargo.toml',
  'config.example.toml',
  'README.md',
  'src/main.rs',
  'src/types.rs',
  'src/config.rs',
  'src/router.rs',
  'src/agent.rs',
  'src/providers/mod.rs',
  'src/providers/gemini.rs',
  'src/providers/openai_compat.rs',
  'src/tools/mod.rs',
  'src/tools/safety.rs',
  'src/tools/fs.rs',
  'src/tools/bash.rs',
];

const rawModules = import.meta.glob<string>('/dex-agent/**/*', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function detectLanguage(path: string): ProjectFile['language'] {
  if (path.endsWith('.rs')) return 'rust';
  if (path.endsWith('.toml')) return 'toml';
  return 'markdown';
}

export function loadProjectFiles(): ProjectFile[] {
  const encoder = new TextEncoder();
  const files: ProjectFile[] = [];

  for (const [fullPath, content] of Object.entries(rawModules)) {
    const relPath = fullPath.replace(/^\/dex-agent\//, '');
    const parts = relPath.split('/');
    const name = parts[parts.length - 1];
    const folder = parts.length > 1 ? parts.slice(0, -1).join('/') : 'root';

    files.push({
      path: relPath,
      folder,
      name,
      content,
      language: detectLanguage(relPath),
      summary: FILE_SUMMARIES[relPath] ?? 'Project source file.',
      lineCount: content.split('\n').length,
      bytes: encoder.encode(content).length,
    });
  }

  files.sort((a, b) => {
    const ia = FILE_ORDER.indexOf(a.path);
    const ib = FILE_ORDER.indexOf(b.path);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.path.localeCompare(b.path);
  });

  return files;
}

export const PROJECT_FILES: ProjectFile[] = loadProjectFiles();

export const DEBIAN_INSTALL_COMMANDS = `sudo apt update && sudo apt install -y build-essential pkg-config curl git

curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
source "$HOME/.cargo/env"

unzip dex-agent.zip -d dex-agent && cd dex-agent
cargo build --release

mkdir -p ~/.local/bin
install -m 755 target/release/dex-agent ~/.local/bin/dex-agent
grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' ~/.bashrc || \\
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc

mkdir -p ~/.config/dex-agent
cp config.example.toml ~/.config/dex-agent/config.toml
chmod 600 ~/.config/dex-agent/config.toml`;
