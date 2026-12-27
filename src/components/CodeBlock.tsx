import { Fragment, useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CodeBlockProps {
  code: string;
  language: 'rust' | 'toml' | 'markdown' | 'bash';
  showLineNumbers?: boolean;
  filename?: string;
  maxHeightClass?: string;
}

const RUST_KEYWORDS = new Set([
  'pub', 'fn', 'struct', 'enum', 'impl', 'trait', 'for', 'in', 'if', 'else', 'match',
  'let', 'mut', 'const', 'use', 'mod', 'return', 'async', 'await', 'where', 'type',
  'as', 'ref', 'move', 'loop', 'while', 'break', 'continue', 'true', 'false', 'self',
  'Self', 'super', 'crate', 'extern',
]);

const RUST_TYPES = new Set([
  'Result', 'Option', 'Some', 'None', 'Ok', 'Err', 'String', 'Vec', 'HashMap',
  'HashSet', 'Path', 'PathBuf', 'Duration', 'Instant', 'Arc', 'Value', 'Map',
  'AtomicU64', 'Client', 'HeaderMap', 'Regex', 'u8', 'u16', 'u32', 'u64', 'i32',
  'usize', 'bool', 'str',
]);

function renderRustLine(line: string) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('//')) {
    return <span className="text-slate-400">{line}</span>;
  }

  const tokens = line.split(/(\"(?:\\.|[^\"\\])*\"|\/\/.*$|#\[[^\]]*\]|\b[A-Za-z_][A-Za-z0-9_]*\b)/g);
  return tokens.map((tok, i) => {
    if (!tok) return null;
    if (tok.startsWith('//')) {
      return (
        <span key={i} className="text-slate-400">
          {tok}
        </span>
      );
    }
    if (tok.startsWith('"') && tok.endsWith('"')) {
      return (
        <span key={i} className="text-emerald-300">
          {tok}
        </span>
      );
    }
    if (tok.startsWith('#[')) {
      return (
        <span key={i} className="text-amber-300">
          {tok}
        </span>
      );
    }
    if (RUST_KEYWORDS.has(tok)) {
      return (
        <span key={i} className="text-sky-300">
          {tok}
        </span>
      );
    }
    if (RUST_TYPES.has(tok)) {
      return (
        <span key={i} className="text-cyan-200">
          {tok}
        </span>
      );
    }
    return <Fragment key={i}>{tok}</Fragment>;
  });
}

function renderTomlLine(line: string) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return <span className="text-slate-400">{line}</span>;
  }
  if (trimmed.startsWith('[')) {
    return <span className="text-sky-300">{line}</span>;
  }
  const eqIdx = line.indexOf('=');
  if (eqIdx > 0) {
    const key = line.slice(0, eqIdx);
    const rest = line.slice(eqIdx);
    return (
      <>
        <span className="text-cyan-200">{key}</span>
        <span className="text-emerald-300">{rest}</span>
      </>
    );
  }
  return line;
}

function renderBashLine(line: string) {
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    return <span className="text-slate-400">{line}</span>;
  }
  return line;
}

export function CodeBlock({
  code,
  language,
  showLineNumbers = true,
  filename,
  maxHeightClass = 'max-h-[640px]',
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const lines = code.replace(/\n$/, '').split('\n');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
      {filename && (
        <div className="flex items-center justify-between gap-4 border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
          <span className="font-mono text-xs text-slate-300 truncate">{filename}</span>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 transition-colors hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}

      <div className={`code-scroll overflow-auto ${maxHeightClass}`}>
        <pre className="py-4 font-mono text-[13px] leading-6 text-slate-100">
          <code>
            {lines.map((line, index) => (
              <div key={index} className="flex px-4 hover:bg-slate-900/70">
                {showLineNumbers && (
                  <span
                    aria-hidden="true"
                    className="mr-5 w-8 shrink-0 select-none text-right text-xs leading-6 text-slate-500 tabular-nums"
                  >
                    {index + 1}
                  </span>
                )}
                <span className="whitespace-pre">
                  {language === 'rust' && renderRustLine(line)}
                  {language === 'toml' && renderTomlLine(line)}
                  {language === 'bash' && renderBashLine(line)}
                  {language === 'markdown' && line}
                </span>
              </div>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}
