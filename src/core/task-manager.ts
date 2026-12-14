import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  DEFAULT_ASYNC_TIMEOUT_SECONDS,
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_REVIEW_MAX_OUTPUT_CHARS,
  DEFAULT_REVIEW_TIMEOUT_SECONDS,
  DEFAULT_SYNC_TIMEOUT_SECONDS,
  GRACEFUL_KILL_DELAY_MS,
  MAX_ASYNC_TIMEOUT_SECONDS,
  MAX_RECENT_EVENTS,
  MAX_STATUS_WAIT_SECONDS,
  MAX_STORED_TASKS,
  MAX_SYNC_TIMEOUT_SECONDS,
  MIN_TIMEOUT_SECONDS,
  STATUS_POLL_INTERVAL_MS,
  TASK_STATUS,
  TERMINAL_TASK_STATUSES,
} from '../constants/codex.js';
import type {
  BuiltCodexCommand,
  GetTaskResultParams,
  GetTaskStatusParams,
  ListTasksParams,
  ResolvedCodexBinary,
  ResumeTaskParams,
  ReviewTaskParams,
  RunTaskParams,
  TaskKind,
  TaskRecord,
  TaskResultPayload,
  TaskStatus,
} from '../types/codex.js';
import { resolveCodexBinary } from './binary-resolver.js';
import {
  assertValidDirectory,
  buildResumeCommand,
  buildReviewCommand,
  buildRunCommand,
} from './command-builder.js';
import { parseCodexJsonlLine } from './jsonl-parser.js';
import { BridgeOutputStore, clipOutputText } from './output-store.js';

/**
 * 单个运行中任务在内存里的句柄与实时状态。
 */
type ActiveTaskState = {
  // 对外可序列化的任务记录
  record: TaskRecord;
  // 子进程句柄；进程退出后置为 null
  child: ChildProcess | null;
  // 任务完成通知 Promise，用于同步调用和 status waitSeconds
  completionPromise: Promise<TaskRecord>;
  // 从 JSONL agent_message 捕获的兜底最终回答
  lastAgentMessage: string;
  // 人工取消标记
  cancelled: boolean;
  // 超时终止标记
  timedOut: boolean;
  // 超时定时器句柄
  timeoutHandle: NodeJS.Timeout | null;
};

/**
 * TaskManager 构造选项，允许测试时注入自定义状态目录与二进制解析器。
 */
type CodexTaskManagerOptions = {
  // 自定义任务落盘目录
  stateDir?: string;
  // 自定义二进制解析函数，便于单元测试注入 mock 进程
  binaryResolver?: () => ResolvedCodexBinary;
};

/**
 * 启动一次具体任务的内部参数对象，避免多参数位置传参。
 */
type LaunchTaskOptions = {
  // 任务类型
  kind: TaskKind;
  // 已校验的工作目录
  cwd: string;
  // 已构造好的命令对象
  command: BuiltCodexCommand;
  // 超时时间（秒）
  timeoutSeconds: number;
  // 已知的初始 sessionId（resume 场景提前回填）
  initialSessionId?: string | null;
};

/**
 * 生成短且按时间有序的任务 ID，便于日志检索与人工排查。
 */
const createTaskId = (): string => {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `codex-${stamp}-${rand}`;
};

/**
 * 将超时秒数钳制在允许区间内。
 */
const clampTimeoutSeconds = (
  value: number | undefined,
  defaultSeconds: number,
  maxSeconds: number,
): number => {
  const target = value ?? defaultSeconds;
  return Math.min(Math.max(Math.floor(target), MIN_TIMEOUT_SECONDS), maxSeconds);
};

/**
 * 彻底终止子进程及其派生的孙子进程。
 * Windows 下 node -> codex.exe -> 子命令形成进程树，普通 child.kill 无法清理孙进程，必须使用 taskkill /T /F。
 */
const terminateProcessTree = (child: ChildProcess): void => {
  const pid = child.pid;
  if (!pid) {
    return;
  }

  if (process.platform === 'win32') {
    // 使用 shell: false 直接拉起 taskkill.exe，杜绝任何 shell 注入风险
    const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
    killer.on('error', error => {
      console.error('[agy-codex-bridge] taskkill failed, fallback to child.kill', pid, error);
      try {
        child.kill('SIGKILL');
      } catch {
        // 进程可能已退出，忽略二次终止异常
      }
    });
    return;
  }

  try {
    child.kill('SIGTERM');
  } catch {
    return;
  }

  const forceTimer = setTimeout(() => {
    if (child.exitCode === null && !child.killed) {
      try {
        child.kill('SIGKILL');
      } catch {
        // 进程可能已在宽限期内退出
      }
    }
  }, GRACEFUL_KILL_DELAY_MS);
  forceTimer.unref();
};

/**
 * 简单延时工具，用于 status 的短轮询等待。
 */
const delayMs = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * 统一管理 Codex CLI 的同步调用、异步任务生命周期、会话续聊与产物落盘。
 */
class CodexTaskManager {
  private readonly store: BridgeOutputStore;
  private readonly binaryResolver: () => ResolvedCodexBinary;
  private readonly tasks = new Map<string, ActiveTaskState>();

  constructor(options?: CodexTaskManagerOptions) {
    this.store = new BridgeOutputStore(options?.stateDir);
    this.binaryResolver = options?.binaryResolver ?? (() => resolveCodexBinary());
  }

  /**
   * 同步执行一次新任务，等待完成后返回裁剪摘要与落盘文件路径。
   * @example
   * const result = await manager.runSync({ prompt: '总结项目结构', cwd: 'D:\\repo' });
   */
  async runSync(params: RunTaskParams): Promise<TaskResultPayload> {
    const cwd = assertValidDirectory(params.cwd, 'cwd');
    const timeoutSeconds = clampTimeoutSeconds(
      params.timeoutSeconds,
      DEFAULT_SYNC_TIMEOUT_SECONDS,
      MAX_SYNC_TIMEOUT_SECONDS,
    );
    const taskId = createTaskId();
    const artifacts = this.store.createTaskArtifacts(taskId);
    const command = buildRunCommand(params, artifacts.outputFile);

    const state = this.launchTask(taskId, artifacts, {
      kind: 'run',
      cwd,
      command,
      timeoutSeconds,
    });
    await state.completionPromise;
    return this.buildResultPayload(state.record, state.lastAgentMessage, {
      maxOutputChars: params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
      offsetChars: 0,
      includeRecentEvents: false,
    });
  }

  /**
   * 异步启动一次耗时任务，立即返回运行中快照与产物路径。
   * @example
   * const record = manager.startAsync({ prompt: '全面审查仓库', cwd: 'D:\\repo' });
   */
  startAsync(params: RunTaskParams): TaskRecord {
    const cwd = assertValidDirectory(params.cwd, 'cwd');
    const timeoutSeconds = clampTimeoutSeconds(
      params.timeoutSeconds,
      DEFAULT_ASYNC_TIMEOUT_SECONDS,
      MAX_ASYNC_TIMEOUT_SECONDS,
    );
    const taskId = createTaskId();
    const artifacts = this.store.createTaskArtifacts(taskId);
    const command = buildRunCommand(params, artifacts.outputFile);

    const state = this.launchTask(taskId, artifacts, {
      kind: 'run',
      cwd,
      command,
      timeoutSeconds,
    });
    return this.snapshotRecord(state.record);
  }

  /**
   * 基于已有 sessionId 进行多轮续聊，支持同步等待或异步启动。
   * @example
   * const result = await manager.resume({ sessionId: 'uuid', prompt: '展开第2点' });
   */
  async resume(params: ResumeTaskParams): Promise<TaskRecord | TaskResultPayload> {
    const sessionId = params.sessionId.trim();
    const storedSession = this.store.getSession(sessionId);
    const resolvedCwd = params.cwd?.trim() || storedSession?.cwd;
    if (!resolvedCwd) {
      throw new Error(
        `未找到 sessionId=${sessionId} 的历史工作目录记录，请显式传入 cwd 参数。`,
      );
    }

    const cwd = assertValidDirectory(resolvedCwd, 'cwd');
    const inheritedSandbox = storedSession?.sandbox ?? 'read-only';
    const isAsync = params.async === true;
    const timeoutSeconds = clampTimeoutSeconds(
      params.timeoutSeconds,
      isAsync ? DEFAULT_ASYNC_TIMEOUT_SECONDS : DEFAULT_SYNC_TIMEOUT_SECONDS,
      isAsync ? MAX_ASYNC_TIMEOUT_SECONDS : MAX_SYNC_TIMEOUT_SECONDS,
    );

    const taskId = createTaskId();
    const artifacts = this.store.createTaskArtifacts(taskId);
    const command = buildResumeCommand(params, inheritedSandbox, artifacts.outputFile);

    const state = this.launchTask(taskId, artifacts, {
      kind: 'resume',
      cwd,
      command,
      timeoutSeconds,
      initialSessionId: sessionId,
    });

    if (isAsync) {
      return this.snapshotRecord(state.record);
    }

    await state.completionPromise;
    return this.buildResultPayload(state.record, state.lastAgentMessage, {
      maxOutputChars: params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
      offsetChars: 0,
      includeRecentEvents: false,
    });
  }

  /**
   * 执行只读代码审查，支持 uncommitted / base / commit / custom 及同步/异步模式。
   * @example
   * const review = await manager.review({ cwd: 'D:\\repo', mode: 'uncommitted' });
   */
  async review(params: ReviewTaskParams): Promise<TaskRecord | TaskResultPayload> {
    const cwd = assertValidDirectory(params.cwd, 'cwd');
    const isAsync = params.async === true;
    const timeoutSeconds = clampTimeoutSeconds(
      params.timeoutSeconds,
      isAsync ? DEFAULT_ASYNC_TIMEOUT_SECONDS : DEFAULT_REVIEW_TIMEOUT_SECONDS,
      isAsync ? MAX_ASYNC_TIMEOUT_SECONDS : MAX_SYNC_TIMEOUT_SECONDS,
    );

    const taskId = createTaskId();
    const artifacts = this.store.createTaskArtifacts(taskId);
    const command = buildReviewCommand(params, artifacts.outputFile);

    const state = this.launchTask(taskId, artifacts, {
      kind: 'review',
      cwd,
      command,
      timeoutSeconds,
    });

    if (isAsync) {
      return this.snapshotRecord(state.record);
    }

    await state.completionPromise;
    return this.buildResultPayload(state.record, state.lastAgentMessage, {
      maxOutputChars: params.maxOutputChars ?? DEFAULT_REVIEW_MAX_OUTPUT_CHARS,
      offsetChars: 0,
      includeRecentEvents: false,
    });
  }

  /**
   * 查询任务当前状态；支持 waitSeconds 短轮询等待，任务提前完成时立即返回。
   * @example
   * const status = await manager.getStatus({ taskId: 'codex-...', waitSeconds: 10 });
   */
  async getStatus(params: GetTaskStatusParams): Promise<TaskRecord> {
    const taskId = params.taskId.trim();
    const active = this.tasks.get(taskId);
    if (!active) {
      const fromDisk = this.store.loadTaskMeta(taskId);
      if (!fromDisk) {
        throw new Error(`未找到任务: ${taskId}`);
      }
      return fromDisk;
    }

    const waitSeconds = Math.min(
      Math.max(Math.floor(params.waitSeconds ?? 0), 0),
      MAX_STATUS_WAIT_SECONDS,
    );
    // Windows 下 taskkill 异步退出：即使状态已标记为 cancelled，只要子进程句柄尚未关闭且调用方允许等待，也等至句柄释放完毕
    if (waitSeconds > 0 && (active.record.status === TASK_STATUS.RUNNING || active.child !== null)) {
      const deadline = Date.now() + waitSeconds * 1000;
      while (
        (active.record.status === TASK_STATUS.RUNNING || active.child !== null) &&
        Date.now() < deadline
      ) {
        const remaining = deadline - Date.now();
        await Promise.race([
          active.completionPromise,
          delayMs(Math.min(STATUS_POLL_INTERVAL_MS, remaining)),
        ]);
      }
    }

    return this.snapshotRecord(active.record);
  }

  /**
   * 读取任务结果切片，支持 offsetChars 分段续读完整落盘输出。
   * @example
   * const res = manager.getResult({ taskId: 'codex-...', maxOutputChars: 8000, offsetChars: 0 });
   */
  getResult(params: GetTaskResultParams): TaskResultPayload {
    const taskId = params.taskId.trim();
    const active = this.tasks.get(taskId);
    const record = active ? this.snapshotRecord(active.record) : this.store.loadTaskMeta(taskId);
    if (!record) {
      throw new Error(`未找到任务: ${taskId}`);
    }

    return this.buildResultPayload(record, active?.lastAgentMessage ?? '', {
      maxOutputChars: params.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS,
      offsetChars: params.offsetChars ?? 0,
      includeRecentEvents: params.includeRecentEvents === true,
    });
  }

  /**
   * 取消正在运行的异步任务并清理整棵子进程树。
   * @example
   * const cancelled = manager.cancelTask('codex-20261214-abc123');
   */
  cancelTask(taskId: string): TaskRecord {
    const active = this.tasks.get(taskId.trim());
    if (!active) {
      const fromDisk = this.store.loadTaskMeta(taskId.trim());
      if (!fromDisk) {
        throw new Error(`未找到任务: ${taskId}`);
      }
      return fromDisk;
    }

    if (TERMINAL_TASK_STATUSES.has(active.record.status)) {
      return this.snapshotRecord(active.record);
    }

    active.cancelled = true;
    active.record.status = TASK_STATUS.CANCELLED;
    active.record.errorMessage = '任务已被调用方主动取消';
    active.record.endedAt = new Date().toISOString();
    active.record.durationMs = Date.now() - Date.parse(active.record.startedAt);
    if (active.timeoutHandle) {
      clearTimeout(active.timeoutHandle);
      active.timeoutHandle = null;
    }
    if (active.child) {
      terminateProcessTree(active.child);
    }
    this.store.saveTaskMeta(active.record);
    return this.snapshotRecord(active.record);
  }

  /**
   * 列出当前服务内最近的任务摘要（按启动时间倒序）。
   * @example
   * const tasks = manager.listTasks({ status: 'running', limit: 10 });
   */
  listTasks(params?: ListTasksParams): TaskRecord[] {
    const limit = Math.min(Math.max(Math.floor(params?.limit ?? 20), 1), MAX_STORED_TASKS);
    const items = Array.from(this.tasks.values())
      .map(state => this.snapshotRecord(state.record))
      .filter(record => (params?.status ? record.status === params.status : true))
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    return items.slice(0, limit);
  }

  /**
   * 关闭服务前终止全部仍在运行的子进程，防止孤儿进程残留。
   */
  shutdown(): void {
    for (const active of this.tasks.values()) {
      if (active.record.status === TASK_STATUS.RUNNING && active.child) {
        active.cancelled = true;
        terminateProcessTree(active.child);
      }
      if (active.timeoutHandle) {
        clearTimeout(active.timeoutHandle);
        active.timeoutHandle = null;
      }
    }
  }

  /**
   * 启动底层 Codex 子进程并绑定流式日志落盘、JSONL 解析、超时与退出处理。
   */
  private launchTask(
    taskId: string,
    artifacts: TaskRecord['artifacts'],
    options: LaunchTaskOptions,
  ): ActiveTaskState {
    const binary = this.binaryResolver();
    const startedAtMs = Date.now();
    const record: TaskRecord = {
      taskId,
      kind: options.kind,
      status: TASK_STATUS.RUNNING,
      cwd: options.cwd,
      sandbox: options.command.effectiveSandbox,
      subcommand: options.command.subcommandLabel,
      sessionId: options.initialSessionId ?? null,
      startedAt: new Date(startedAtMs).toISOString(),
      endedAt: null,
      durationMs: 0,
      exitCode: null,
      signal: null,
      errorMessage: null,
      usage: null,
      artifacts,
      recentEvents: [],
    };

    const jsonlStream = fs.createWriteStream(artifacts.jsonlFile, { flags: 'a', encoding: 'utf8' });
    const stderrStream = fs.createWriteStream(artifacts.stderrFile, {
      flags: 'a',
      encoding: 'utf8',
    });

    const spawnArgs = [...binary.prefixArgs, ...options.command.args];
    const child = spawn(binary.command, spawnArgs, {
      cwd: options.cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });

    let resolveCompletion: (finalRecord: TaskRecord) => void = () => {};
    const completionPromise = new Promise<TaskRecord>(resolve => {
      resolveCompletion = resolve;
    });

    const activeState: ActiveTaskState = {
      record,
      child,
      completionPromise,
      lastAgentMessage: '',
      cancelled: false,
      timedOut: false,
      timeoutHandle: null,
    };

    this.registerTask(activeState);
    this.store.saveTaskMeta(record);

    // 将 prompt 通过 stdin 投喂给 Codex，避免命令行长度上限和转义隐患
    if (options.command.stdinPrompt !== null) {
      child.stdin.write(options.command.stdinPrompt, 'utf8');
    }
    child.stdin.end();

    let stdoutBuffer = '';
    const consumeStdoutLine = (line: string): void => {
      const update = parseCodexJsonlLine(line);
      if (update.sessionId && !record.sessionId) {
        record.sessionId = update.sessionId;
        this.store.saveSession({
          sessionId: update.sessionId,
          cwd: record.cwd,
          sandbox: record.sandbox,
          lastTaskId: record.taskId,
          updatedAt: new Date().toISOString(),
        });
      }
      if (update.agentMessageText !== null) {
        activeState.lastAgentMessage = update.agentMessageText;
      }
      if (update.usage) {
        record.usage = update.usage;
      }
      if (update.errorMessage) {
        record.errorMessage = update.errorMessage;
      }
      if (update.digest) {
        record.recentEvents.push(update.digest);
        if (record.recentEvents.length > MAX_RECENT_EVENTS) {
          record.recentEvents.shift();
        }
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      jsonlStream.write(chunk);
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        consumeStdoutLine(line);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrStream.write(chunk);
    });

    let finalized = false;
    const closeStreamSafely = (stream: fs.WriteStream): Promise<void> =>
      new Promise(resolve => {
        if (stream.writableEnded && stream.closed) {
          resolve();
          return;
        }
        const done = () => {
          stream.off('close', done);
          stream.off('error', done);
          resolve();
        };
        stream.once('close', done);
        stream.once('error', done);
        stream.end();
      });

    const finalize = (finalStatus: TaskStatus, exitCode: number | null, signal: string | null) => {
      if (finalized) {
        return;
      }
      finalized = true;

      if (stdoutBuffer.trim().length > 0) {
        consumeStdoutLine(stdoutBuffer);
        stdoutBuffer = '';
      }

      if (activeState.timeoutHandle) {
        clearTimeout(activeState.timeoutHandle);
        activeState.timeoutHandle = null;
      }

      record.status = finalStatus;
      record.exitCode = exitCode;
      record.signal = signal;
      record.endedAt = new Date().toISOString();
      record.durationMs = Date.now() - startedAtMs;

      // Windows 下必须等写流完全 close 后再释放任务完成信号，避免调用方立即读/删文件时触发 EPERM
      Promise.all([closeStreamSafely(jsonlStream), closeStreamSafely(stderrStream)])
        .catch(() => {
          // 流关闭异常不影响任务终态落盘
        })
        .finally(() => {
          activeState.child = null;
          this.store.ensureOutputFile(artifacts.outputFile, activeState.lastAgentMessage);

          if (record.sessionId) {
            this.store.saveSession({
              sessionId: record.sessionId,
              cwd: record.cwd,
              sandbox: record.sandbox,
              lastTaskId: record.taskId,
              updatedAt: record.endedAt ?? new Date().toISOString(),
            });
          }

          if (finalStatus === TASK_STATUS.FAILED && !record.errorMessage) {
            const stderrPreview = this.store.readStderrPreview(artifacts.stderrFile);
            record.errorMessage =
              stderrPreview || `Codex 进程异常退出（exitCode=${String(exitCode)}）`;
          }

          this.store.saveTaskMeta(record);
          resolveCompletion(this.snapshotRecord(record));
        });
    };

    child.on('error', error => {
      record.errorMessage = `启动 Codex 进程失败: ${error.message}`;
      finalize(TASK_STATUS.FAILED, null, null);
    });

    child.on('close', (code, signal) => {
      if (activeState.cancelled) {
        record.errorMessage = record.errorMessage ?? '任务已被调用方主动取消';
        finalize(TASK_STATUS.CANCELLED, code, signal);
        return;
      }
      if (activeState.timedOut) {
        record.errorMessage = `任务执行超过 ${options.timeoutSeconds} 秒已被超时终止`;
        finalize(TASK_STATUS.TIMED_OUT, code, signal);
        return;
      }
      const isSuccess = code === 0;
      finalize(isSuccess ? TASK_STATUS.SUCCEEDED : TASK_STATUS.FAILED, code, signal);
    });

    activeState.timeoutHandle = setTimeout(() => {
      if (record.status === TASK_STATUS.RUNNING) {
        activeState.timedOut = true;
        record.errorMessage = `任务执行超过 ${options.timeoutSeconds} 秒已被超时终止`;
        terminateProcessTree(child);
      }
    }, options.timeoutSeconds * 1000);
    activeState.timeoutHandle.unref();

    return activeState;
  }

  /**
   * 登记任务并在达到内存上限时淘汰最旧的已结束任务（落盘文件仍保留）。
   */
  private registerTask(state: ActiveTaskState): void {
    this.tasks.set(state.record.taskId, state);
    if (this.tasks.size <= MAX_STORED_TASKS) {
      return;
    }
    for (const [id, existing] of this.tasks.entries()) {
      if (TERMINAL_TASK_STATUSES.has(existing.record.status)) {
        this.tasks.delete(id);
        if (this.tasks.size <= MAX_STORED_TASKS) {
          break;
        }
      }
    }
  }

  /**
   * 返回刷新耗时后的任务浅拷贝快照，防止外部修改内部状态。
   */
  private snapshotRecord(record: TaskRecord): TaskRecord {
    const durationMs =
      record.status === TASK_STATUS.RUNNING
        ? Date.now() - Date.parse(record.startedAt)
        : record.durationMs;
    return {
      ...record,
      durationMs,
      artifacts: { ...record.artifacts },
      recentEvents: record.recentEvents.map(event => ({ ...event })),
      usage: record.usage ? { ...record.usage } : null,
    };
  }

  /**
   * 组装返回给 MCP 客户端的精简结果载荷。
   */
  private buildResultPayload(
    record: TaskRecord,
    fallbackText: string,
    options: { maxOutputChars: number; offsetChars: number; includeRecentEvents: boolean },
  ): TaskResultPayload {
    const fullOutput = this.store.readTaskOutput(record.artifacts.outputFile, fallbackText);
    const clipped = clipOutputText(fullOutput, {
      maxOutputChars: options.maxOutputChars,
      offsetChars: options.offsetChars,
    });

    const payload: TaskResultPayload = {
      taskId: record.taskId,
      kind: record.kind,
      status: record.status,
      sessionId: record.sessionId,
      cwd: record.cwd,
      sandbox: record.sandbox,
      durationMs: record.durationMs,
      exitCode: record.exitCode,
      summary: clipped.text,
      totalChars: clipped.totalChars,
      offsetChars: clipped.offsetChars,
      truncated: clipped.truncated,
      hasMore: clipped.hasMore,
      nextOffsetChars: clipped.nextOffsetChars,
      outputFile: record.artifacts.outputFile,
      jsonlFile: record.artifacts.jsonlFile,
      stderrFile: record.artifacts.stderrFile,
      errorMessage: record.errorMessage,
      usage: record.usage,
    };

    if (options.includeRecentEvents) {
      payload.recentEvents = record.recentEvents;
    }

    return payload;
  }
}

export { CodexTaskManager };
export type { CodexTaskManagerOptions };
