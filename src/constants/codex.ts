import os from 'node:os';
import path from 'node:path';

// MCP 服务标识与版本，遵循插件命名空间前缀规范避免全局冲突
const SERVER_NAME = 'agy-codex-bridge';
const SERVER_VERSION = '1.0.0';

// 允许对外开放的沙箱模式白名单（刻意不包含 danger-full-access）
const SANDBOX_MODES = ['read-only', 'workspace-write'] as const;

// 任务生命周期状态枚举
const TASK_STATUS = {
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  TIMED_OUT: 'timed_out',
} as const;

// 终态集合，用于快速判断任务是否已结束
const TERMINAL_TASK_STATUSES = new Set<string>([
  TASK_STATUS.SUCCEEDED,
  TASK_STATUS.FAILED,
  TASK_STATUS.CANCELLED,
  TASK_STATUS.TIMED_OUT,
]);

// 代码审查范围模式
const REVIEW_MODES = ['uncommitted', 'base', 'commit', 'custom'] as const;

// 超时与等待限制（单位：秒）
const DEFAULT_SYNC_TIMEOUT_SECONDS = 180;
const DEFAULT_ASYNC_TIMEOUT_SECONDS = 600;
const DEFAULT_REVIEW_TIMEOUT_SECONDS = 300;
const MIN_TIMEOUT_SECONDS = 10;
const MAX_SYNC_TIMEOUT_SECONDS = 900;
const MAX_ASYNC_TIMEOUT_SECONDS = 1800;
const MAX_STATUS_WAIT_SECONDS = 30;

// 输出裁剪阈值（单位：字符数），保护 Antigravity 上下文窗口
const DEFAULT_MAX_OUTPUT_CHARS = 8000;
const DEFAULT_REVIEW_MAX_OUTPUT_CHARS = 10000;
const MIN_MAX_OUTPUT_CHARS = 500;
const MAX_OUTPUT_CHARS_LIMIT = 40000;

// 进程内存与事件保留上限
const MAX_RECENT_EVENTS = 25;
const MAX_STORED_TASKS = 100;
const MAX_STDERR_PREVIEW_CHARS = 2000;
const STATUS_POLL_INTERVAL_MS = 250;
const GRACEFUL_KILL_DELAY_MS = 1500;

// Codex 非交互模式审批配置，避免命中交互审批策略被直接拒绝
const CODEX_NON_INTERACTIVE_CONFIG = 'approval_policy="never"';

// 状态目录与子目录名
const DEFAULT_STATE_DIR = path.join(os.homedir(), '.agy-codex-bridge');
const RUNS_SUBDIR = 'runs';
const SESSIONS_FILE_NAME = 'sessions.json';

// 单任务落盘文件名
const TASK_FILES = {
  LAST_MESSAGE: 'last-message.md',
  EVENTS_JSONL: 'events.jsonl',
  STDERR_LOG: 'stderr.log',
  META_JSON: 'meta.json',
} as const;

export {
  CODEX_NON_INTERACTIVE_CONFIG,
  DEFAULT_ASYNC_TIMEOUT_SECONDS,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_REVIEW_MAX_OUTPUT_CHARS,
  DEFAULT_REVIEW_TIMEOUT_SECONDS,
  DEFAULT_STATE_DIR,
  DEFAULT_SYNC_TIMEOUT_SECONDS,
  GRACEFUL_KILL_DELAY_MS,
  MAX_ASYNC_TIMEOUT_SECONDS,
  MAX_OUTPUT_CHARS_LIMIT,
  MAX_RECENT_EVENTS,
  MAX_STATUS_WAIT_SECONDS,
  MAX_STDERR_PREVIEW_CHARS,
  MAX_STORED_TASKS,
  MAX_SYNC_TIMEOUT_SECONDS,
  MIN_MAX_OUTPUT_CHARS,
  MIN_TIMEOUT_SECONDS,
  REVIEW_MODES,
  RUNS_SUBDIR,
  SANDBOX_MODES,
  SERVER_NAME,
  SERVER_VERSION,
  SESSIONS_FILE_NAME,
  STATUS_POLL_INTERVAL_MS,
  TASK_FILES,
  TASK_STATUS,
  TERMINAL_TASK_STATUSES,
};
