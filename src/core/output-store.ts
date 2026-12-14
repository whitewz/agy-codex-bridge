import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_STATE_DIR,
  MAX_OUTPUT_CHARS_LIMIT,
  MAX_STDERR_PREVIEW_CHARS,
  MIN_MAX_OUTPUT_CHARS,
  RUNS_SUBDIR,
  SESSIONS_FILE_NAME,
  TASK_FILES,
} from '../constants/codex.js';
import type {
  ClippedOutput,
  StoredSessionInfo,
  TaskArtifactPaths,
  TaskRecord,
} from '../types/codex.js';

/**
 * 裁剪长文本输出并计算续读偏移，防止 Codex 长报告撑爆 Antigravity 对话上下文。
 * @example
 * const slice = clipOutputText('very long text', { maxOutputChars: 8000, offsetChars: 0 });
 */
const clipOutputText = (
  fullText: string,
  options?: { maxOutputChars?: number; offsetChars?: number },
): ClippedOutput => {
  const rawMax = options?.maxOutputChars ?? DEFAULT_MAX_OUTPUT_CHARS;
  const maxOutputChars = Math.min(
    Math.max(Math.floor(rawMax), MIN_MAX_OUTPUT_CHARS),
    MAX_OUTPUT_CHARS_LIMIT,
  );
  const rawOffset = options?.offsetChars ?? 0;
  const totalChars = fullText.length;
  const offsetChars = Math.min(Math.max(Math.floor(rawOffset), 0), totalChars);

  const endOffset = Math.min(offsetChars + maxOutputChars, totalChars);
  const text = fullText.slice(offsetChars, endOffset);
  const hasMore = endOffset < totalChars;
  const truncated = hasMore || offsetChars > 0;

  return {
    text,
    totalChars,
    offsetChars,
    returnedChars: text.length,
    truncated,
    hasMore,
    nextOffsetChars: hasMore ? endOffset : null,
  };
};

/**
 * 校验外部 JSON 是否为键值对象，用于读取本地持久化索引时防止损坏文件引发崩溃。
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * 原子写入 UTF-8 文件（先写临时文件再 rename），避免并发写入导致 JSON 半截损坏。
 */
const writeFileAtomicSync = (targetPath: string, content: string): void => {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, targetPath);
};

/**
 * 管理单个桥接实例的本地落盘目录：任务产物文件、元数据与 sessionId 索引。
 */
class BridgeOutputStore {
  private readonly stateDir: string;
  private readonly runsDir: string;
  private readonly sessionsFile: string;

  constructor(stateDir?: string) {
    this.stateDir = stateDir?.trim() || process.env.AGY_CODEX_STATE_DIR?.trim() || DEFAULT_STATE_DIR;
    this.runsDir = path.join(this.stateDir, RUNS_SUBDIR);
    this.sessionsFile = path.join(this.stateDir, SESSIONS_FILE_NAME);
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  /**
   * 获取当前落盘根目录路径。
   */
  getStateDir(): string {
    return this.stateDir;
  }

  /**
   * 为新任务创建独立目录并返回各产物文件的绝对路径。
   * @example
   * const paths = store.createTaskArtifacts('task-20261214-abc123');
   */
  createTaskArtifacts(taskId: string): TaskArtifactPaths {
    const taskDir = path.join(this.runsDir, taskId);
    fs.mkdirSync(taskDir, { recursive: true });
    return {
      taskDir,
      outputFile: path.join(taskDir, TASK_FILES.LAST_MESSAGE),
      jsonlFile: path.join(taskDir, TASK_FILES.EVENTS_JSONL),
      stderrFile: path.join(taskDir, TASK_FILES.STDERR_LOG),
      metaFile: path.join(taskDir, TASK_FILES.META_JSON),
    };
  }

  /**
   * 持久化任务元数据到 meta.json，便于重启后回查历史任务结果。
   */
  saveTaskMeta(record: TaskRecord): void {
    try {
      writeFileAtomicSync(record.artifacts.metaFile, `${JSON.stringify(record, null, 2)}\n`);
    } catch (error) {
      console.error('[agy-codex-bridge] saveTaskMeta failed', record.taskId, error);
    }
  }

  /**
   * 从磁盘恢复指定 taskId 的元数据；不存在或损坏时返回 null。
   */
  loadTaskMeta(taskId: string): TaskRecord | null {
    // 防路径穿越：只允许安全任务 ID 字符集
    if (!/^[a-zA-Z0-9_-]+$/.test(taskId)) {
      return null;
    }
    const metaFile = path.join(this.runsDir, taskId, TASK_FILES.META_JSON);
    if (!fs.existsSync(metaFile)) {
      return null;
    }
    try {
      const raw = fs.readFileSync(metaFile, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed) || typeof parsed.taskId !== 'string') {
        return null;
      }
      return parsed as TaskRecord;
    } catch (error) {
      console.error('[agy-codex-bridge] loadTaskMeta failed', taskId, error);
      return null;
    }
  }

  /**
   * 读取任务最终回答全文；若 outputFile 尚未落盘则回退到内存捕获的 fallbackText。
   */
  readTaskOutput(outputFile: string, fallbackText = ''): string {
    try {
      if (fs.existsSync(outputFile)) {
        const text = fs.readFileSync(outputFile, 'utf8');
        if (text.trim().length > 0) {
          return text;
        }
      }
    } catch (error) {
      console.error('[agy-codex-bridge] readTaskOutput failed', outputFile, error);
    }
    return fallbackText;
  }

  /**
   * 当 Codex 未写入 -o 文件但 JSONL 中已解析到 agent_message 时，主动补写 outputFile 保持产物一致。
   */
  ensureOutputFile(outputFile: string, fallbackText: string): void {
    try {
      const hasExisting =
        fs.existsSync(outputFile) && fs.readFileSync(outputFile, 'utf8').trim().length > 0;
      if (!hasExisting && fallbackText.trim().length > 0) {
        fs.writeFileSync(outputFile, fallbackText, 'utf8');
      }
    } catch (error) {
      console.error('[agy-codex-bridge] ensureOutputFile failed', outputFile, error);
    }
  }

  /**
   * 读取 stderr 尾部预览，帮助定位失败原因而不引入海量日志。
   */
  readStderrPreview(stderrFile: string): string {
    try {
      if (!fs.existsSync(stderrFile)) {
        return '';
      }
      const raw = fs.readFileSync(stderrFile, 'utf8').trim();
      if (raw.length <= MAX_STDERR_PREVIEW_CHARS) {
        return raw;
      }
      return `...${raw.slice(-MAX_STDERR_PREVIEW_CHARS)}`;
    } catch {
      return '';
    }
  }

  /**
   * 记录或更新 sessionId -> 工作目录/沙箱 映射，支持跨重启的 codex_resume。
   */
  saveSession(info: StoredSessionInfo): void {
    try {
      const map = this.loadAllSessions();
      map[info.sessionId] = info;
      writeFileAtomicSync(this.sessionsFile, `${JSON.stringify(map, null, 2)}\n`);
    } catch (error) {
      console.error('[agy-codex-bridge] saveSession failed', info.sessionId, error);
    }
  }

  /**
   * 按 sessionId 查询历史会话元信息；未找到时返回 null。
   */
  getSession(sessionId: string): StoredSessionInfo | null {
    const map = this.loadAllSessions();
    return map[sessionId] ?? null;
  }

  /**
   * 读取全部已持久化会话映射，文件不存在或损坏时安全回退为空对象。
   */
  private loadAllSessions(): Record<string, StoredSessionInfo> {
    if (!fs.existsSync(this.sessionsFile)) {
      return {};
    }
    try {
      const raw = fs.readFileSync(this.sessionsFile, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isRecord(parsed)) {
        return {};
      }
      const result: Record<string, StoredSessionInfo> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (
          isRecord(value) &&
          typeof value.sessionId === 'string' &&
          typeof value.cwd === 'string' &&
          (value.sandbox === 'read-only' || value.sandbox === 'workspace-write')
        ) {
          result[key] = {
            sessionId: value.sessionId,
            cwd: value.cwd,
            sandbox: value.sandbox,
            lastTaskId: typeof value.lastTaskId === 'string' ? value.lastTaskId : '',
            updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : '',
          };
        }
      }
      return result;
    } catch (error) {
      console.error('[agy-codex-bridge] loadAllSessions failed', error);
      return {};
    }
  }
}

export { BridgeOutputStore, clipOutputText };
