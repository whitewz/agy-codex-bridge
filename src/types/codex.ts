import type { REVIEW_MODES, SANDBOX_MODES, TASK_STATUS } from '../constants/codex.js';

/**
 * 允许的沙箱模式：read-only 只读（默认）/ workspace-write 允许写入当前工作区。
 */
type SandboxMode = (typeof SANDBOX_MODES)[number];

/**
 * 代码审查模式：uncommitted 未提交变更 / base 对比基线分支 / commit 指定提交 / custom 自定义指令。
 */
type ReviewMode = (typeof REVIEW_MODES)[number];

/**
 * 任务状态：running 运行中 / succeeded 成功 / failed 失败 / cancelled 已取消 / timed_out 超时。
 */
type TaskStatus = (typeof TASK_STATUS)[keyof typeof TASK_STATUS];

/**
 * 任务类型：run 新建执行 / resume 会话续聊 / review 代码审查。
 */
type TaskKind = 'run' | 'resume' | 'review';

/**
 * Codex 单轮 Token 用量统计（来自 turn.completed 事件）。
 */
type CodexUsage = {
  // 输入 Token 总数
  inputTokens: number;
  // 命中缓存的输入 Token 数
  cachedInputTokens: number;
  // 写入缓存的输入 Token 数
  cacheWriteInputTokens: number;
  // 输出 Token 总数
  outputTokens: number;
  // 推理输出 Token 数
  reasoningOutputTokens: number;
};

/**
 * 解析后的 Codex 可执行入口描述，避免在 Windows 下依赖 shell 启动。
 */
type ResolvedCodexBinary = {
  // 实际交给 child_process.spawn 的可执行文件路径（如 node.exe 或 codex）
  command: string;
  // 固定前置参数（如通过 node 启动时为 [codexJsPath]）
  prefixArgs: string[];
  // 人类可读的来源说明，便于排查环境问题
  source: string;
};

/**
 * 构建完成、可直接执行的一条 Codex 命令描述。
 */
type BuiltCodexCommand = {
  // 传给 codex 的参数数组（不含 binary prefixArgs）
  args: string[];
  // 通过 stdin 传入的提示词；不需要 stdin 时为 null
  stdinPrompt: string | null;
  // 实际生效的沙箱模式，便于审计和状态展示
  effectiveSandbox: SandboxMode;
  // 实际执行路径说明（如 exec / exec resume / exec review）
  subcommandLabel: string;
};

/**
 * JSONL 事件流中的精简活动记录，用于异步任务进度展示。
 */
type EventDigest = {
  // 记录时间（ISO-8601 字符串）
  timestamp: string;
  // Codex 原始事件类型（如 thread.started / item.completed / turn.completed）
  eventType: string;
  // 提取后的简短进度摘要
  summary: string;
};

/**
 * 单次执行产出的落盘文件路径集合。
 */
type TaskArtifactPaths = {
  // 本次任务的专属目录
  taskDir: string;
  // 最终回答文本落盘路径
  outputFile: string;
  // 原始 JSONL 事件流落盘路径
  jsonlFile: string;
  // 标准错误日志落盘路径
  stderrFile: string;
  // 任务元数据 JSON 落盘路径
  metaFile: string;
};

/**
 * 输出裁剪后的返回切片，避免长回答撑爆 Antigravity 上下文。
 */
type ClippedOutput = {
  // 返回给调用方的文本片段
  text: string;
  // 原文总字符数
  totalChars: number;
  // 本次读取起始字符偏移量
  offsetChars: number;
  // 实际返回字符数
  returnedChars: number;
  // 是否因长度限制发生截断（或后面仍有未读内容）
  truncated: boolean;
  // 是否还有后续切片可通过 offsetChars 继续读取
  hasMore: boolean;
  // 下一段建议起始偏移；无更多内容时为 null
  nextOffsetChars: number | null;
};

/**
 * 持久化记录的 Codex 会话索引，支持重启后仅凭 sessionId 自动回填 cwd。
 */
type StoredSessionInfo = {
  // Codex 返回的 thread_id
  sessionId: string;
  // 该会话绑定的工作目录
  cwd: string;
  // 创建该会话时的沙箱模式
  sandbox: SandboxMode;
  // 最近一次关联的桥接任务 ID
  lastTaskId: string;
  // 最近更新时间（ISO-8601 字符串）
  updatedAt: string;
};

/**
 * 单个任务在内存与磁盘上的状态快照。
 */
type TaskRecord = {
  // 桥接层生成的唯一任务 ID
  taskId: string;
  // 任务类型：run / resume / review
  kind: TaskKind;
  // 任务状态：running / succeeded / failed / cancelled / timed_out
  status: TaskStatus;
  // 工作目录绝对路径
  cwd: string;
  // 实际生效的沙箱模式
  sandbox: SandboxMode;
  // 使用的 Codex 子命令说明
  subcommand: string;
  // Codex 线程 ID，收到 thread.started 事件前为 null
  sessionId: string | null;
  // 任务启动时间（ISO-8601 字符串）
  startedAt: string;
  // 任务结束时间（ISO-8601 字符串），运行中为 null
  endedAt: string | null;
  // 持续时长（毫秒）
  durationMs: number;
  // 进程退出码，运行中或被信号终止时为 null
  exitCode: number | null;
  // 终止信号名，正常退出或运行中为 null
  signal: string | null;
  // 失败或取消时的可读原因；正常时为 null
  errorMessage: string | null;
  // Token 用量统计；未完成或未返回时为 null
  usage: CodexUsage | null;
  // 落盘文件路径集合
  artifacts: TaskArtifactPaths;
  // 最近关键事件摘要（按时间正序）
  recentEvents: EventDigest[];
};

/**
 * 新建执行任务（同步或异步）的参数定义。
 */
type RunTaskParams = {
  // 发给 Codex 的任务指令
  prompt: string;
  // 目标工作目录绝对路径
  cwd: string;
  // 沙箱模式，默认 read-only
  sandbox?: SandboxMode;
  // 写权限二次确认开关，仅在 sandbox 为 workspace-write 且本值为 true 时允许写入
  allowWrite?: boolean;
  // 是否启用独立 git worktree 隔离修改，默认 false
  worktree?: boolean;
  // 额外允许读取/访问的目录列表（如跨仓库联查）
  addDirs?: string[];
  // 指定模型名，未传则沿用 Codex 默认配置
  model?: string;
  // 指定 Codex profile 名，未传则沿用默认配置
  profile?: string;
  // 是否启用无落盘临时会话，默认 false（以便后续 resume 续聊）
  ephemeral?: boolean;
  // 是否跳过 Git 仓库检查，默认 true
  skipGitRepoCheck?: boolean;
  // 超时时间（单位：秒）
  timeoutSeconds?: number;
  // 返回摘要最大字符数
  maxOutputChars?: number;
};

/**
 * 基于已有 sessionId 续聊的参数定义。
 */
type ResumeTaskParams = {
  // 上次任务返回的 Codex sessionId（thread_id）
  sessionId: string;
  // 追问或下一步指令
  prompt: string;
  // 工作目录；省略时从会话索引自动恢复
  cwd?: string;
  // 指定模型覆盖
  model?: string;
  // 是否以异步方式启动并立即返回 taskId，默认 false
  async?: boolean;
  // 是否跳过 Git 仓库检查，默认 true
  skipGitRepoCheck?: boolean;
  // 超时时间（单位：秒）
  timeoutSeconds?: number;
  // 同步返回摘要最大字符数
  maxOutputChars?: number;
};

/**
 * 代码审查任务的参数定义。
 */
type ReviewTaskParams = {
  // 目标 Git 仓库目录绝对路径
  cwd: string;
  // 审查模式：uncommitted / base / commit / custom，默认 uncommitted
  mode?: ReviewMode;
  // 基线分支名，mode 为 base 时必填
  baseBranch?: string;
  // 提交 SHA，mode 为 commit 时必填
  commitSha?: string;
  // 补充审查关注点或自定义审查指令
  prompt?: string;
  // 审查摘要标题
  title?: string;
  // 指定模型覆盖
  model?: string;
  // 是否异步启动，默认 false
  async?: boolean;
  // 超时时间（单位：秒）
  timeoutSeconds?: number;
  // 同步返回摘要最大字符数
  maxOutputChars?: number;
};

/**
 * 查询任务状态的参数定义。
 */
type GetTaskStatusParams = {
  // 桥接任务 ID
  taskId: string;
  // 可选短轮询等待秒数（0~30），提前完成时立即返回
  waitSeconds?: number;
};

/**
 * 获取任务结果切片的参数定义。
 */
type GetTaskResultParams = {
  // 桥接任务 ID
  taskId: string;
  // 本次返回的最大字符数
  maxOutputChars?: number;
  // 读取落盘全文的起始字符偏移量，默认 0
  offsetChars?: number;
  // 是否附带最近事件摘要，默认 false
  includeRecentEvents?: boolean;
};

/**
 * 列出任务的参数定义。
 */
type ListTasksParams = {
  // 按任务状态过滤；未传则返回全部状态
  status?: TaskStatus;
  // 返回条数上限，默认 20
  limit?: number;
};

/**
 * 同步执行或读取结果时返回给 Antigravity 的精简结构。
 */
type TaskResultPayload = {
  // 桥接任务 ID
  taskId: string;
  // 任务类型
  kind: TaskKind;
  // 任务状态
  status: TaskStatus;
  // Codex 会话 ID，可直接传给 codex_resume 续聊；未捕获时为 null
  sessionId: string | null;
  // 工作目录
  cwd: string;
  // 实际生效的沙箱模式
  sandbox: SandboxMode;
  // 执行耗时（毫秒）
  durationMs: number;
  // 进程退出码；信号终止或运行中为 null
  exitCode: number | null;
  // 裁剪后的回答摘要
  summary: string;
  // 全文总字符数
  totalChars: number;
  // 本次切片起始偏移
  offsetChars: number;
  // 是否发生截断
  truncated: boolean;
  // 是否还有更多内容可按 offsetChars 续读
  hasMore: boolean;
  // 下一段建议偏移；无更多内容时为 null
  nextOffsetChars: number | null;
  // 完整回答落盘路径
  outputFile: string;
  // 原始 JSONL 落盘路径
  jsonlFile: string;
  // 标准错误日志落盘路径
  stderrFile: string;
  // 失败/警告信息预览；无错误时为 null
  errorMessage: string | null;
  // Token 用量统计；无数据时为 null
  usage: CodexUsage | null;
  // 可选的最近事件摘要
  recentEvents?: EventDigest[];
};

export type {
  BuiltCodexCommand,
  ClippedOutput,
  CodexUsage,
  EventDigest,
  GetTaskResultParams,
  GetTaskStatusParams,
  ListTasksParams,
  ResolvedCodexBinary,
  ResumeTaskParams,
  ReviewMode,
  ReviewTaskParams,
  RunTaskParams,
  SandboxMode,
  StoredSessionInfo,
  TaskArtifactPaths,
  TaskKind,
  TaskRecord,
  TaskResultPayload,
  TaskStatus,
};
