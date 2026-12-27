import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { ConfigStudio } from './components/ConfigStudio';
import { InstallGuide } from './components/InstallGuide';
import { RouterLab } from './components/RouterLab';
import { SourceExplorer } from './components/SourceExplorer';
import { PROJECT_FILES } from './data/rustProject';
import {
  createRouterState,
  hotReloadConfig,
  type RouterSimState,
} from './utils/routerSim';
import {
  DEFAULT_AGENT_SETTINGS,
  INITIAL_PROVIDERS,
  generateToml,
  type AgentSettings,
  type ProviderConfig,
} from './utils/tomlBuilder';
import { buildZipArchive, triggerDownload } from './utils/zipBuilder';

type WorkspaceTab = 'source' | 'config' | 'router' | 'install';

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'source', label: 'Source' },
  { id: 'config', label: 'Config' },
  { id: 'router', label: 'Router Lab' },
  { id: 'install', label: 'Install' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('source');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('src/router.rs');
  const [providers, setProviders] = useState<ProviderConfig[]>(INITIAL_PROVIDERS);
  const [settings, setSettings] = useState<AgentSettings>(DEFAULT_AGENT_SETTINGS);
  const [includeTemplates, setIncludeTemplates] = useState<boolean>(true);
  const [simState, setSimState] = useState<RouterSimState>(() =>
    createRouterState(INITIAL_PROVIDERS)
  );

  const totalLines = useMemo(
    () => PROJECT_FILES.reduce((sum, f) => sum + f.lineCount, 0),
    []
  );

  const handleDownloadZip = () => {
    const customToml = generateToml({
      agent: settings,
      providers,
      includeTemplates,
    });
    const entries = PROJECT_FILES.map((file) => ({
      path: `dex-agent/${file.path}`,
      content: file.path === 'config.example.toml' ? customToml : file.content,
    }));
    const zipBytes = buildZipArchive(entries);
    triggerDownload('dex-agent.zip', zipBytes, 'application/zip');
  };

  const handleReloadFromConfig = () => {
    setSimState((prev) => hotReloadConfig(prev, providers, Date.now()));
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex h-14 max-w-[1320px] items-center justify-between gap-4 px-4 sm:h-16 sm:gap-8 sm:px-6 lg:px-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('source');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            dex-agent
          </a>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-7">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`relative py-2 text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-sky-600 ${
                    active
                      ? 'text-slate-900 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-slate-900'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleDownloadZip}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 sm:px-4"
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Download ZIP</span>
            <span className="sm:hidden">Download</span>
          </button>
        </div>
      </header>

      <main id="top" className="mx-auto w-full max-w-[1320px] flex-1 px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <nav
          aria-label="Mobile navigation"
          className="mb-5 flex md:hidden items-center justify-between gap-2 border-b border-slate-200"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`relative flex-1 py-2.5 text-center text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'text-slate-900 after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-slate-900'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="mb-8 flex flex-col gap-4 border-b border-slate-200 pb-6 md:flex-row md:items-end md:justify-between">
          <div className="max-w-2xl">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
              Debian Linux Rust CLI AI Agent
            </h1>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Complete, modular Rust crate with unlimited provider failover, automatic cooldown routing, Gemini and OpenAI-compatible adapters, and guarded Bash and filesystem tools.
            </p>
          </div>
          <p className="text-xs text-slate-500 tabular-nums shrink-0">
            {PROJECT_FILES.length} source files · {totalLines} lines · rustls-tls · Debian target
          </p>
        </div>

        {activeTab === 'source' && (
          <SourceExplorer
            selectedPath={selectedFilePath}
            onSelectPath={setSelectedFilePath}
          />
        )}

        {activeTab === 'config' && (
          <ConfigStudio
            providers={providers}
            settings={settings}
            includeTemplates={includeTemplates}
            onChangeProviders={setProviders}
            onChangeSettings={setSettings}
            onChangeIncludeTemplates={setIncludeTemplates}
            onSyncToRouter={handleReloadFromConfig}
          />
        )}

        {activeTab === 'router' && (
          <RouterLab
            simState={simState}
            onUpdateSimState={setSimState}
            onReloadFromConfig={handleReloadFromConfig}
            currentProviders={providers}
          />
        )}

        {activeTab === 'install' && <InstallGuide />}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1320px] flex-col gap-2 px-4 py-5 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <span>dex-agent · MIT License · Written in Rust for Debian Linux</span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setSelectedFilePath('Cargo.toml');
                setActiveTab('source');
              }}
              className="hover:text-slate-900"
            >
              Cargo.toml
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedFilePath('config.example.toml');
                setActiveTab('source');
              }}
              className="hover:text-slate-900"
            >
              config.example.toml
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('install')}
              className="hover:text-slate-900"
            >
              Build Instructions
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
