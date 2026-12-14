import fs from 'node:fs';
import path from 'node:path';
import { CODEX_NON_INTERACTIVE_CONFIG } from '../constants/codex.js';
import type {
  BuiltCodexCommand,
  ResumeTaskParams,
  ReviewTaskParams,
  RunTaskParams,
  SandboxMode,
} from '../types/codex.js';

/**
 * 校验工作目录必须为已存在的绝对目录，避免 Codex 在意外路径下读写文件。
 * @example
 * assertValidDirectory('/path/to/my-repo', 'cwd');
 */
const assertValidDirectory = (dirPath: string, fieldName: string): string => {
  const trimmed = dirPath.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} 不能为空`);
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`${fieldName} 必须为绝对路径，当前收到: ${trimmed}`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(trimmed);
  } catch {
    throw new Error(`${fieldName} 目录不存在: ${trimmed}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`${fieldName} 不是目录: ${trimmed}`);
  }
  return trimmed;
};

/**
 * 校验并解析生效的沙箱模式：默认 read-only；切到 workspace-write 必须显式传 allowWrite=true。
 * @example
 * const sandbox = resolveEffectiveSandbox('workspace-write', true);
 */
const resolveEffectiveSandbox = (
  requestedSandbox?: SandboxMode,
  allowWrite?: boolean,
): SandboxMode => {
  const sandbox: SandboxMode = requestedSandbox ?? 'read-only';
  if (sandbox === 'workspace-write' && allowWrite !== true) {
    throw new Error(
      '安全护栏拦截：sandbox="workspace-write" 必须同时显式传入 allowWrite=true 才允许修改工作区文件。',
    );
  }
  return sandbox;
};

/**
 * 为 `codex exec` 构造参数数组，统一采用 stdin (`-`) 传递提示词以避开命令行长度与转义问题。
 * @example
 * const cmd = buildRunCommand({ prompt: '分析架构', cwd: 'D:\\repo' }, 'D:\\tmp\\last.md');
 */
const buildRunCommand = (
  params: RunTaskParams,
  outputFile: string,
): BuiltCodexCommand => {
  const cwd = assertValidDirectory(params.cwd, 'cwd');
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('prompt 不能为空');
  }

  const effectiveSandbox = resolveEffectiveSandbox(params.sandbox, params.allowWrite);
  const args: string[] = [
    'exec',
    '-c',
    CODEX_NON_INTERACTIVE_CONFIG,
    '--sandbox',
    effectiveSandbox,
    '--cd',
    cwd,
    '--json',
    '--output-last-message',
    outputFile,
  ];

  if (params.skipGitRepoCheck ?? true) {
    args.push('--skip-git-repo-check');
  }
  if (params.ephemeral === true) {
    args.push('--ephemeral');
  }
  if (params.worktree === true) {
    args.push('--worktree');
  }
  if (params.model?.trim()) {
    args.push('--model', params.model.trim());
  }
  if (params.profile?.trim()) {
    args.push('--profile', params.profile.trim());
  }
  for (const extraDir of params.addDirs ?? []) {
    const validatedDir = assertValidDirectory(extraDir, 'addDirs');
    args.push('--add-dir', validatedDir);
  }

  // 使用 `-` 从 stdin 读取 prompt，避免多行中文/引号被转义或触发 Windows 命令行长度限制
  args.push('-');

  return {
    args,
    stdinPrompt: prompt,
    effectiveSandbox,
    subcommandLabel: 'codex exec',
  };
};

/**
 * 为 `codex exec resume` 构造参数数组；resume 不支持 -s/-C 参数，cwd 通过 spawn 的 cwd 传入。
 * @example
 * const cmd = buildResumeCommand({ sessionId: 'uuid', prompt: '继续排查' }, 'read-only', 'D:\\tmp\\last.md');
 */
const buildResumeCommand = (
  params: ResumeTaskParams,
  inheritedSandbox: SandboxMode,
  outputFile: string,
): BuiltCodexCommand => {
  const sessionId = params.sessionId.trim();
  if (!sessionId) {
    throw new Error('sessionId 不能为空');
  }
  const prompt = params.prompt.trim();
  if (!prompt) {
    throw new Error('prompt 不能为空');
  }

  const args: string[] = [
    'exec',
    'resume',
    '-c',
    CODEX_NON_INTERACTIVE_CONFIG,
    '--json',
    '--output-last-message',
    outputFile,
  ];

  if (params.skipGitRepoCheck ?? true) {
    args.push('--skip-git-repo-check');
  }
  if (params.model?.trim()) {
    args.push('--model', params.model.trim());
  }

  args.push(sessionId, '-');

  return {
    args,
    stdinPrompt: prompt,
    effectiveSandbox: inheritedSandbox,
    subcommandLabel: 'codex exec resume',
  };
};

/**
 * 组合带自定义聚焦指令的只读审查提示词。
 * 原因：codex-cli 0.177.4 的 `codex exec review` 不允许同时传 --uncommitted/--base/--commit 与 [PROMPT]，
 * 当调用方既要限定 diff 范围又要附加审查侧重点时，自动路由到 `codex exec --sandbox read-only`。
 */
const composeFocusedReviewPrompt = (params: ReviewTaskParams): string => {
  const mode = params.mode ?? 'uncommitted';
  const scopeInstructionMap: Record<'uncommitted' | 'base' | 'commit', string> = {
    uncommitted:
      '请先运行 `git status -sb`、`git diff` 和 `git diff --cached` 检查当前工作区未提交的改动（含已暂存与未暂存）。',
    base: `请先运行 \`git diff ${params.baseBranch?.trim()}...HEAD\` 检查相对基线分支 \`${params.baseBranch?.trim()}\` 的全部改动。`,
    commit: `请先运行 \`git show ${params.commitSha?.trim()}\` 检查指定提交的改动。`,
  };
  const scopeText =
    mode === 'custom' ? '' : scopeInstructionMap[mode];
  const titleLine = params.title?.trim() ? `审查主题：${params.title.trim()}\n` : '';
  const customFocus = params.prompt?.trim() ?? '';

  return [
    '你正在执行只读代码审查任务，禁止修改任何文件。',
    titleLine + scopeText,
    `重点审查要求：${customFocus}`,
    '请按严重级别（P0/P1/P2）输出明确结论，每条发现注明 文件:行号、问题原因与修改建议；若无阻塞问题请直接说明。',
  ]
    .filter(line => line.trim().length > 0)
    .join('\n\n');
};

/**
 * 为代码审查任务构造参数数组，强制只读安全边界。
 * - 纯 scope 审查（uncommitted/base/commit 无自定义 prompt）走原生 `codex exec review`；
 * - custom 模式走原生 `codex exec review -`；
 * - scope + 自定义 prompt 组合走 `codex exec --sandbox read-only` 规避 CLI 参数互斥。
 * @example
 * const cmd = buildReviewCommand({ cwd: 'D:\\repo', mode: 'uncommitted' }, 'D:\\tmp\\last.md');
 */
const buildReviewCommand = (
  params: ReviewTaskParams,
  outputFile: string,
): BuiltCodexCommand => {
  const cwd = assertValidDirectory(params.cwd, 'cwd');
  const mode = params.mode ?? 'uncommitted';
  const customPrompt = params.prompt?.trim() ?? '';

  if (mode === 'base' && !params.baseBranch?.trim()) {
    throw new Error('mode="base" 时必须提供 baseBranch');
  }
  if (mode === 'commit' && !params.commitSha?.trim()) {
    throw new Error('mode="commit" 时必须提供 commitSha');
  }
  if (mode === 'custom' && !customPrompt) {
    throw new Error('mode="custom" 时必须提供 prompt');
  }

  // codex-cli 0.177.4 禁止 --uncommitted/--base/--commit 与 [PROMPT] 同传，此处自动改走只读 exec
  if (mode !== 'custom' && customPrompt.length > 0) {
    const focusedPrompt = composeFocusedReviewPrompt(params);
    return buildRunCommand(
      {
        prompt: focusedPrompt,
        cwd,
        sandbox: 'read-only',
        allowWrite: false,
        model: params.model,
        skipGitRepoCheck: false,
      },
      outputFile,
    );
  }

  const args: string[] = [
    'exec',
    'review',
    '-c',
    CODEX_NON_INTERACTIVE_CONFIG,
    '--json',
    '--output-last-message',
    outputFile,
  ];

  if (params.model?.trim()) {
    args.push('--model', params.model.trim());
  }
  if (params.title?.trim()) {
    args.push('--title', params.title.trim());
  }

  if (mode === 'uncommitted') {
    args.push('--uncommitted');
    return {
      args,
      stdinPrompt: null,
      effectiveSandbox: 'read-only',
      subcommandLabel: 'codex exec review --uncommitted',
    };
  }
  if (mode === 'base') {
    args.push('--base', params.baseBranch!.trim());
    return {
      args,
      stdinPrompt: null,
      effectiveSandbox: 'read-only',
      subcommandLabel: 'codex exec review --base',
    };
  }
  if (mode === 'commit') {
    args.push('--commit', params.commitSha!.trim());
    return {
      args,
      stdinPrompt: null,
      effectiveSandbox: 'read-only',
      subcommandLabel: 'codex exec review --commit',
    };
  }

  args.push('-');
  return {
    args,
    stdinPrompt: customPrompt,
    effectiveSandbox: 'read-only',
    subcommandLabel: 'codex exec review',
  };
};

export {
  assertValidDirectory,
  buildResumeCommand,
  buildReviewCommand,
  buildRunCommand,
  resolveEffectiveSandbox,
};
