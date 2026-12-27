import { DEBIAN_INSTALL_COMMANDS, PROJECT_FILES } from '../data/rustProject';
import { CodeBlock } from './CodeBlock';

const SAFETY_MATRIX = [
  { mode: 'ask (default)', read: 'Auto-approved', edit: 'Prompt [y/N] with diff', bash: 'Prompt [y/N] + denylist' },
  { mode: 'auto-edit', read: 'Auto-approved', edit: 'Auto-approved', bash: 'Prompt [y/N] + denylist' },
  { mode: 'auto', read: 'Auto-approved', edit: 'Auto-approved', bash: 'Auto-approved except denylist' },
];

export function InstallGuide() {
  const treeLines = PROJECT_FILES.map((f) => `dex-agent/${f.path}`).join('\n');

  return (
    <section aria-label="Debian installation guide" className="space-y-8">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] items-start">
        <div className="space-y-3">
          <h2 className="text-lg font-semibold text-slate-900">Debian Build & Install</h2>
          <p className="text-sm text-slate-600">
            Compiles cleanly with <code className="font-mono text-slate-800">rustls-tls</code>—no OpenSSL development headers (<code className="font-mono text-slate-800">libssl-dev</code>) required on Debian 11/12/13 or Ubuntu.
          </p>
          <CodeBlock
            code={DEBIAN_INSTALL_COMMANDS}
            language="bash"
            filename="debian-install.sh"
            maxHeightClass="max-h-[480px]"
          />
        </div>

        <div className="space-y-3">
          <h2 className="text-lg font-semibold text-slate-900">Project Layout</h2>
          <p className="text-sm text-slate-600">
            Modular Rust crate layout with clear separation between protocol, provider adapters, router, and local tools.
          </p>
          <CodeBlock
            code={treeLines}
            language="markdown"
            filename="directory-tree"
            showLineNumbers={false}
            maxHeightClass="max-h-[480px]"
          />
        </div>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Safety Mode Matrix</h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Switch at startup with <code className="font-mono">--mode &lt;ask|auto-edit|auto&gt;</code> or mid-session with <code className="font-mono">/mode</code>.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="py-3 px-5">Mode</th>
                <th className="py-3 px-5">read_file · list_dir · search_files</th>
                <th className="py-3 px-5">write_file · edit_file</th>
                <th className="py-3 px-5">run_bash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs text-slate-700">
              {SAFETY_MATRIX.map((row) => (
                <tr key={row.mode}>
                  <td className="py-3 px-5 font-mono font-semibold text-slate-900">{row.mode}</td>
                  <td className="py-3 px-5">{row.read}</td>
                  <td className="py-3 px-5">{row.edit}</td>
                  <td className="py-3 px-5">{row.bash}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">Quick Start Commands</h2>
        <CodeBlock
          code={`# Export API keys (add to ~/.bashrc or ~/.config/env as preferred)
export GEMINI_API_KEY_1="your-key-1"
export GEMINI_API_KEY_2="your-key-2"
export GEMINI_API_KEY_3="your-key-3"
export GEMINI_API_KEY_4="your-key-4"

# Launch interactive REPL
dex-agent

# Run with auto-edit mode inside a repository
dex-agent --mode auto-edit --workdir ~/projects/my-service

# One-shot prompt (non-interactive)
dex-agent -p "Check failed systemd units and summarize journal errors"`}
          language="bash"
          filename="usage.sh"
          maxHeightClass="max-h-[320px]"
        />
      </div>
    </section>
  );
}
