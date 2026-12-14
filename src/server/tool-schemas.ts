import { z } from 'zod';
import {
  DEFAULT_ASYNC_TIMEOUT_SECONDS,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_REVIEW_MAX_OUTPUT_CHARS,
  DEFAULT_REVIEW_TIMEOUT_SECONDS,
  DEFAULT_SYNC_TIMEOUT_SECONDS,
  MAX_ASYNC_TIMEOUT_SECONDS,
  MAX_OUTPUT_CHARS_LIMIT,
  MAX_STATUS_WAIT_SECONDS,
  MAX_STORED_TASKS,
  MAX_SYNC_TIMEOUT_SECONDS,
  MIN_MAX_OUTPUT_CHARS,
  MIN_TIMEOUT_SECONDS,
  REVIEW_MODES,
  SANDBOX_MODES,
  TASK_STATUS,
} from '../constants/codex.js';

// 新建任务（codex_run / codex_start）的公共入参字段
const baseRunShape = {
  prompt: z.string().min(1).describe('发给 Codex CLI 的任务指令（通过 stdin 传入，支持多行中文与大段文本）'),
  cwd: z.string().min(1).describe('Codex 工作目录绝对路径，例如 /path/to/my-project 或 D:\\projects\\my-app'),
  sandbox: z
    .enum(SANDBOX_MODES)
    .optional()
    .default('read-only')
    .describe('沙箱权限：默认 read-only（只读）；需修改文件时改为 workspace-write 并同时传 allowWrite=true'),
  allowWrite: z
    .boolean()
    .optional()
    .default(false)
    .describe('写权限二次确认：仅在 sandbox="workspace-write" 且明确需要 Codex 改文件时设为 true'),
  worktree: z
    .boolean()
    .optional()
    .default(false)
    .describe('是否在隔离的 Git worktree 中运行，写代码任务建议开启以避免与主工作区冲突'),
  addDirs: z
    .array(z.string().min(1))
    .optional()
    .describe('额外允许访问的绝对目录列表（如跨仓库联查其他本地项目目录）'),
  model: z.string().min(1).optional().describe('可选模型覆盖；省略时沿用本机 Codex 默认配置'),
  profile: z.string().min(1).optional().describe('可选 Codex profile 名称'),
  ephemeral: z
    .boolean()
    .optional()
    .default(false)
    .describe('是否不持久化 Codex 会话；默认 false 以便后续调用 codex_resume 续聊'),
  skipGitRepoCheck: z
    .boolean()
    .optional()
    .default(true)
    .describe('是否允许在非 Git 仓库目录执行，默认 true'),
};

const runToolInputShape = {
  ...baseRunShape,
  timeoutSeconds: z
    .number()
    .int()
    .min(MIN_TIMEOUT_SECONDS)
    .max(MAX_SYNC_TIMEOUT_SECONDS)
    .optional()
    .default(DEFAULT_SYNC_TIMEOUT_SECONDS)
    .describe(`同步等待超时秒数（默认 ${DEFAULT_SYNC_TIMEOUT_SECONDS}，上限 ${MAX_SYNC_TIMEOUT_SECONDS}）`),
  maxOutputChars: z
    .number()
    .int()
    .min(MIN_MAX_OUTPUT_CHARS)
    .max(MAX_OUTPUT_CHARS_LIMIT)
    .optional()
    .default(DEFAULT_MAX_OUTPUT_CHARS)
    .describe(`返回摘要最大字符数（默认 ${DEFAULT_MAX_OUTPUT_CHARS}），超长内容自动裁剪并落盘`),
};

const startToolInputShape = {
  ...baseRunShape,
  timeoutSeconds: z
    .number()
    .int()
    .min(MIN_TIMEOUT_SECONDS)
    .max(MAX_ASYNC_TIMEOUT_SECONDS)
    .optional()
    .default(DEFAULT_ASYNC_TIMEOUT_SECONDS)
    .describe(`异步任务超时秒数（默认 ${DEFAULT_ASYNC_TIMEOUT_SECONDS}，上限 ${MAX_ASYNC_TIMEOUT_SECONDS}）`),
};

const resumeToolInputShape = {
  sessionId: z.string().min(1).describe('上次任务返回的 sessionId（Codex thread_id）'),
  prompt: z.string().min(1).describe('本轮追问或补充指令'),
  cwd: z.string().min(1).optional().describe('可选工作目录；省略时自动复用该 sessionId 记录的历史目录'),
  model: z.string().min(1).optional().describe('可选模型覆盖'),
  async: z
    .boolean()
    .optional()
    .default(false)
    .describe('是否异步启动并立即返回 taskId；耗时的深度追问建议设为 true'),
  skipGitRepoCheck: z.boolean().optional().default(true).describe('是否跳过 Git 仓库检查，默认 true'),
  timeoutSeconds: z
    .number()
    .int()
    .min(MIN_TIMEOUT_SECONDS)
    .max(MAX_ASYNC_TIMEOUT_SECONDS)
    .optional()
    .describe('可选超时秒数（同步默认 180 秒，异步默认 600 秒）'),
  maxOutputChars: z
    .number()
    .int()
    .min(MIN_MAX_OUTPUT_CHARS)
    .max(MAX_OUTPUT_CHARS_LIMIT)
    .optional()
    .default(DEFAULT_MAX_OUTPUT_CHARS)
    .describe(`同步返回摘要最大字符数（默认 ${DEFAULT_MAX_OUTPUT_CHARS}）`),
};

const reviewToolInputShape = {
  cwd: z.string().min(1).describe('目标 Git 仓库绝对路径'),
  mode: z
    .enum(REVIEW_MODES)
    .optional()
    .default('uncommitted')
    .describe('审查范围：uncommitted（未提交变更，默认）/ base（对比分支）/ commit（指定提交）/ custom（纯自定义指令）'),
  baseBranch: z.string().min(1).optional().describe('mode="base" 时的基线分支名，例如 main 或 release/1.0'),
  commitSha: z.string().min(1).optional().describe('mode="commit" 时的提交 SHA'),
  prompt: z
    .string()
    .min(1)
    .optional()
    .describe('可选审查关注点（例如“重点检查 P0/P1 并发与权限漏洞”）；与 scope 同传时自动走只读聚焦审查'),
  title: z.string().min(1).optional().describe('可选审查标题'),
  model: z.string().min(1).optional().describe('可选模型覆盖'),
  async: z.boolean().optional().default(false).describe('大范围 diff 审查可设为 true 走异步'),
  timeoutSeconds: z
    .number()
    .int()
    .min(MIN_TIMEOUT_SECONDS)
    .max(MAX_ASYNC_TIMEOUT_SECONDS)
    .optional()
    .default(DEFAULT_REVIEW_TIMEOUT_SECONDS)
    .describe(`超时秒数（默认 ${DEFAULT_REVIEW_TIMEOUT_SECONDS}）`),
  maxOutputChars: z
    .number()
    .int()
    .min(MIN_MAX_OUTPUT_CHARS)
    .max(MAX_OUTPUT_CHARS_LIMIT)
    .optional()
    .default(DEFAULT_REVIEW_MAX_OUTPUT_CHARS)
    .describe(`同步返回摘要最大字符数（默认 ${DEFAULT_REVIEW_MAX_OUTPUT_CHARS}）`),
};

const statusToolInputShape = {
  taskId: z.string().min(1).describe('codex_start / 异步调用返回的 taskId'),
  waitSeconds: z
    .number()
    .int()
    .min(0)
    .max(MAX_STATUS_WAIT_SECONDS)
    .optional()
    .default(0)
    .describe(`可选短等待秒数（0~${MAX_STATUS_WAIT_SECONDS}），任务提前结束时立即返回，减少空轮询`),
};

const resultToolInputShape = {
  taskId: z.string().min(1).describe('任务 ID'),
  maxOutputChars: z
    .number()
    .int()
    .min(MIN_MAX_OUTPUT_CHARS)
    .max(MAX_OUTPUT_CHARS_LIMIT)
    .optional()
    .default(DEFAULT_MAX_OUTPUT_CHARS)
    .describe(`本次返回的字符上限（默认 ${DEFAULT_MAX_OUTPUT_CHARS}）`),
  offsetChars: z
    .number()
    .int()
    .min(0)
    .optional()
    .default(0)
    .describe('读取完整落盘回答的起始字符偏移，用于分段续读'),
  includeRecentEvents: z
    .boolean()
    .optional()
    .default(false)
    .describe('是否附带最近执行事件摘要，默认 false 保持返回紧凑'),
};

const cancelToolInputShape = {
  taskId: z.string().min(1).describe('待取消的运行中任务 ID'),
};

const listTasksToolInputShape = {
  status: z
    .enum([
      TASK_STATUS.RUNNING,
      TASK_STATUS.SUCCEEDED,
      TASK_STATUS.FAILED,
      TASK_STATUS.CANCELLED,
      TASK_STATUS.TIMED_OUT,
    ])
    .optional()
    .describe('可选按任务状态筛选'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_STORED_TASKS)
    .optional()
    .default(20)
    .describe('返回条数上限，默认 20'),
};

export {
  cancelToolInputShape,
  listTasksToolInputShape,
  resultToolInputShape,
  resumeToolInputShape,
  reviewToolInputShape,
  runToolInputShape,
  startToolInputShape,
  statusToolInputShape,
};
