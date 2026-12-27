import { useMemo, useState } from 'react';
import { Download, FileCode2, Folder, Search } from 'lucide-react';
import { PROJECT_FILES, type ProjectFile } from '../data/rustProject';
import { triggerDownload } from '../utils/zipBuilder';
import { CodeBlock } from './CodeBlock';

interface SourceExplorerProps {
  selectedPath: string;
  onSelectPath: (path: string) => void;
}

export function SourceExplorer({ selectedPath, onSelectPath }: SourceExplorerProps) {
  const [query, setQuery] = useState('');

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return PROJECT_FILES;
    return PROJECT_FILES.filter(
      (file) =>
        file.path.toLowerCase().includes(q) ||
        file.summary.toLowerCase().includes(q) ||
        file.content.toLowerCase().includes(q)
    );
  }, [query]);

  const grouped = useMemo(() => {
    const groups = new Map<string, ProjectFile[]>();
    for (const file of filteredFiles) {
      const existing = groups.get(file.folder) ?? [];
      existing.push(file);
      groups.set(file.folder, existing);
    }
    return Array.from(groups.entries());
  }, [filteredFiles]);

  const activeFile =
    PROJECT_FILES.find((f) => f.path === selectedPath) ?? PROJECT_FILES[0];

  const totalLines = useMemo(
    () => PROJECT_FILES.reduce((sum, file) => sum + file.lineCount, 0),
    []
  );

  const handleDownloadSingle = () => {
    triggerDownload(activeFile.name, activeFile.content, 'text/plain;charset=utf-8');
  };

  return (
    <section aria-label="Rust source explorer" className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] items-start">
      <aside className="rounded-lg border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold text-slate-900">Project Files</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {PROJECT_FILES.length} files · {totalLines} lines
            </span>
          </div>
          <label htmlFor="source-search" className="sr-only">
            Filter source files
          </label>
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            />
            <input
              id="source-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search files or symbols..."
              className="w-full rounded-md border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-600 focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600/20"
            />
          </div>
        </div>

        <nav aria-label="Repository tree" className="max-h-[560px] overflow-y-auto p-2">
          {grouped.length === 0 ? (
            <div className="px-3 py-8 text-center">
              <p className="text-xs text-slate-500 mb-2">No files match "{query}".</p>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-xs font-medium text-sky-700 hover:underline"
              >
                Clear search
              </button>
            </div>
          ) : (
            grouped.map(([folder, files]) => (
              <div key={folder} className="mb-3 last:mb-0">
                <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-500">
                  <Folder aria-hidden="true" className="h-3.5 w-3.5 text-slate-400" />
                  <span>{folder === 'root' ? 'dex-agent/' : `dex-agent/${folder}/`}</span>
                </div>
                <ul className="space-y-0.5">
                  {files.map((file) => {
                    const isActive = file.path === activeFile.path;
                    return (
                      <li key={file.path}>
                        <button
                          type="button"
                          onClick={() => onSelectPath(file.path)}
                          className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
                            isActive
                              ? 'bg-slate-900 font-medium text-white'
                              : 'text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <FileCode2
                              aria-hidden="true"
                              className={`h-3.5 w-3.5 shrink-0 ${
                                isActive ? 'text-sky-300' : 'text-slate-400'
                              }`}
                            />
                            <span className="truncate font-mono">{file.name}</span>
                          </span>
                          <span
                            className={`shrink-0 text-[11px] tabular-nums ${
                              isActive ? 'text-slate-300' : 'text-slate-400'
                            }`}
                          >
                            {file.lineCount}L
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </nav>
      </aside>

      <div className="min-w-0 space-y-4">
        <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="font-mono text-lg font-semibold text-slate-900 truncate">
              dex-agent/{activeFile.path}
            </h2>
            <p className="mt-1 text-sm text-slate-600">{activeFile.summary}</p>
            <p className="mt-1.5 text-xs text-slate-500 tabular-nums">
              {activeFile.language} · {activeFile.lineCount} lines · {(activeFile.bytes / 1024).toFixed(1)} KB
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadSingle}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            Download {activeFile.name}
          </button>
        </div>

        <CodeBlock
          code={activeFile.content}
          language={activeFile.language}
          filename={`dex-agent/${activeFile.path}`}
          maxHeightClass="max-h-[680px]"
        />
      </div>
    </section>
  );
}
