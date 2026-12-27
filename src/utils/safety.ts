export type SafetyMode = 'ask' | 'auto-edit' | 'auto';
export type ToolName =
  | 'read_file'
  | 'list_dir'
  | 'search_files'
  | 'write_file'
  | 'edit_file'
  | 'run_bash';

export type ToolRisk = 'read_only' | 'file_modify' | 'shell_exec';

export interface SafetyEvaluation {
  action: 'allow' | 'prompt' | 'block';
  reason: string;
}

export function classifyTool(tool: ToolName): ToolRisk {
  switch (tool) {
    case 'read_file':
    case 'list_dir':
    case 'search_files':
      return 'read_only';
    case 'write_file':
    case 'edit_file':
      return 'file_modify';
    case 'run_bash':
      return 'shell_exec';
  }
}

const CATASTROPHIC_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  {
    regex: /\brm\s+(-[a-z]*[rf][a-z]*\s+){1,3}(\/\s*$|\/\s*[;&|]|\/\*|~\/?\s*$|~\/?\s*[;&|]|\/boot\b|\/etc\b|\/usr\b|\/bin\b|\/lib\b|\/sbin\b|\/var\s*$|\/home\s*$)/i,
    reason: 'Recursive/forced deletion targeting root or critical system directory',
  },
  {
    regex: /\brm\b.*--no-preserve-root/i,
    reason: 'Deletion command using --no-preserve-root',
  },
  {
    regex: /\bmkfs(\.[a-z0-9]+)?\b/i,
    reason: 'Filesystem formatting command (mkfs)',
  },
  {
    regex: /\bdd\b.*\bof=\/dev\/(sd[a-z]|nvme\d+n\d+|vd[a-z]|hd[a-z]|mmcblk\d+)/i,
    reason: 'Raw disk write via dd targeting a block device',
  },
  {
    regex: />\s*\/dev\/(sd[a-z]|nvme\d+n\d+|vd[a-z]|hd[a-z])/i,
    reason: 'Direct write redirection to a raw block device',
  },
  {
    regex: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    reason: 'Detected fork bomb pattern',
  },
  {
    regex: /\bchmod\s+-R\s+777\s+\/(\s|$|;|&|\|)/i,
    reason: 'Recursive world-writable permission change on root filesystem',
  },
  {
    regex: /\bchown\s+-R\s+\S+\s+\/(\s|$|;|&|\|)/i,
    reason: 'Recursive ownership change on root filesystem',
  },
  {
    regex: /(^|[;&|\s])(shutdown|poweroff|halt|reboot)\b/i,
    reason: 'Host shutdown or reboot command',
  },
];

export function checkCatastrophicBash(command: string): string | null {
  const normalized = command.trim();
  for (const entry of CATASTROPHIC_PATTERNS) {
    if (entry.regex.test(normalized)) {
      return entry.reason;
    }
  }
  return null;
}

export function evaluateToolSafety(
  mode: SafetyMode,
  tool: ToolName,
  bashCommand?: string
): SafetyEvaluation {
  if (tool === 'run_bash' && bashCommand) {
    const blockedReason = checkCatastrophicBash(bashCommand);
    if (blockedReason) {
      return {
        action: 'block',
        reason: `Blocked by hardcoded denylist: ${blockedReason}.`,
      };
    }
  }

  const risk = classifyTool(tool);
  if (risk === 'read_only') {
    return { action: 'allow', reason: 'Read-only inspection tool is always auto-approved.' };
  }

  if (mode === 'ask') {
    return { action: 'prompt', reason: `Mode 'ask' prompts [y/N] before ${tool}.` };
  }

  if (mode === 'auto-edit') {
    if (risk === 'file_modify') {
      return { action: 'allow', reason: `Mode 'auto-edit' auto-approves ${tool}.` };
    }
    return { action: 'prompt', reason: `Mode 'auto-edit' prompts [y/N] before run_bash.` };
  }

  return {
    action: 'allow',
    reason: `Mode 'auto' auto-approves ${tool} (passed denylist check).`,
  };
}
