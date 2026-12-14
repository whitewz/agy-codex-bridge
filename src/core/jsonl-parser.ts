import type { CodexUsage, EventDigest } from '../types/codex.js';

/**
 * JSONL 单行解析后的结构化结果，用于驱动任务进度、sessionId 捕获与最终回答兜底。
 */
type ParsedJsonlUpdate = {
  // 从 thread.started 捕获到的会话 ID；本行不含时为 null
  sessionId: string | null;
  // 从 item.completed(agent_message) 捕获的回答文本；本行不含时为 null
  agentMessageText: string | null;
  // 从 turn.completed 捕获的 Token 用量；本行不含时为 null
  usage: CodexUsage | null;
  // 从 error / turn.failed 捕获的错误信息；本行不含时为 null
  errorMessage: string | null;
  // 本行对应的精简活动记录；无需记录时为 null
  digest: EventDigest | null;
};

/**
 * 判断未知值是否为普通对象记录，仅用于解析不可信的 JSONL 外部输入入口。
 */
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * 安全读取对象上的字符串字段。
 */
const readStringField = (
  record: Record<string, unknown>,
  key: string,
): string | null => {
  const value = record[key];
  return typeof value === 'string' ? value : null;
};

/**
 * 安全读取对象上的数字字段，非数字时回退 0。
 */
const readNumberField = (
  record: Record<string, unknown>,
  key: string,
): number => {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
};

/**
 * 将过长摘要裁成单行预览，便于放入异步任务进度列表。
 */
const toSingleLinePreview = (text: string, maxLength: number): string => {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLength) {
    return compact;
  }
  return `${compact.slice(0, maxLength)}...`;
};

/**
 * 解析 item.completed / item.started 等事件里的 item 载荷。
 */
const extractItemUpdate = (
  eventType: string,
  item: Record<string, unknown>,
  timestamp: string,
): Pick<ParsedJsonlUpdate, 'agentMessageText' | 'digest'> => {
  const itemType = readStringField(item, 'type') ?? 'unknown';

  if (itemType === 'agent_message') {
    const text = readStringField(item, 'text');
    const summary = text
      ? `agent_message: ${toSingleLinePreview(text, 120)}`
      : 'agent_message';
    return {
      agentMessageText: eventType === 'item.completed' ? text : null,
      digest: { timestamp, eventType, summary },
    };
  }

  if (itemType === 'command_execution') {
    const command = readStringField(item, 'command') ?? '';
    const status = readStringField(item, 'status') ?? '';
    const detail = [status, command].filter(part => part.length > 0).join(' ');
    return {
      agentMessageText: null,
      digest: {
        timestamp,
        eventType,
        summary: `command: ${toSingleLinePreview(detail || 'exec', 120)}`,
      },
    };
  }

  if (itemType === 'file_change') {
    const status = readStringField(item, 'status') ?? 'updated';
    return {
      agentMessageText: null,
      digest: { timestamp, eventType, summary: `file_change: ${status}` },
    };
  }

  if (itemType === 'reasoning') {
    const text = readStringField(item, 'text') ?? '';
    return {
      agentMessageText: null,
      digest: text
        ? { timestamp, eventType, summary: `reasoning: ${toSingleLinePreview(text, 100)}` }
        : null,
    };
  }

  return {
    agentMessageText: null,
    digest: { timestamp, eventType, summary: `item(${itemType})` },
  };
};

/**
 * 解析 `codex exec --json` 的单行 stdout 输出；遇到非 JSON 日志行时安全跳过不抛异常。
 * @example
 * const update = parseCodexJsonlLine('{"type":"thread.started","thread_id":"abc"}');
 */
const parseCodexJsonlLine = (rawLine: string): ParsedJsonlUpdate => {
  const emptyUpdate: ParsedJsonlUpdate = {
    sessionId: null,
    agentMessageText: null,
    usage: null,
    errorMessage: null,
    digest: null,
  };

  const trimmed = rawLine.trim();
  if (!trimmed || !trimmed.startsWith('{')) {
    return emptyUpdate;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return emptyUpdate;
  }

  if (!isPlainRecord(parsed)) {
    return emptyUpdate;
  }

  const eventType = readStringField(parsed, 'type');
  if (!eventType) {
    return emptyUpdate;
  }

  const timestamp = new Date().toISOString();

  if (eventType === 'thread.started') {
    const threadId = readStringField(parsed, 'thread_id');
    return {
      ...emptyUpdate,
      sessionId: threadId,
      digest: {
        timestamp,
        eventType,
        summary: threadId ? `thread started (${threadId})` : 'thread started',
      },
    };
  }

  if (eventType === 'turn.completed') {
    const usageRaw = parsed.usage;
    const usage: CodexUsage | null = isPlainRecord(usageRaw)
      ? {
          inputTokens: readNumberField(usageRaw, 'input_tokens'),
          cachedInputTokens: readNumberField(usageRaw, 'cached_input_tokens'),
          cacheWriteInputTokens: readNumberField(usageRaw, 'cache_write_input_tokens'),
          outputTokens: readNumberField(usageRaw, 'output_tokens'),
          reasoningOutputTokens: readNumberField(usageRaw, 'reasoning_output_tokens'),
        }
      : null;
    const usageSummary = usage
      ? `turn completed (in=${usage.inputTokens}, cached=${usage.cachedInputTokens}, out=${usage.outputTokens})`
      : 'turn completed';
    return {
      ...emptyUpdate,
      usage,
      digest: { timestamp, eventType, summary: usageSummary },
    };
  }

  if (eventType === 'error' || eventType === 'turn.failed') {
    const directMessage = readStringField(parsed, 'message');
    const nestedError = isPlainRecord(parsed.error)
      ? readStringField(parsed.error, 'message')
      : null;
    const errorMessage = directMessage ?? nestedError ?? `Codex 事件失败: ${eventType}`;
    return {
      ...emptyUpdate,
      errorMessage,
      digest: {
        timestamp,
        eventType,
        summary: `error: ${toSingleLinePreview(errorMessage, 140)}`,
      },
    };
  }

  if (
    (eventType === 'item.completed' || eventType === 'item.started') &&
    isPlainRecord(parsed.item)
  ) {
    const itemUpdate = extractItemUpdate(eventType, parsed.item, timestamp);
    return {
      ...emptyUpdate,
      ...itemUpdate,
    };
  }

  if (eventType === 'turn.started') {
    return {
      ...emptyUpdate,
      digest: { timestamp, eventType, summary: 'turn started' },
    };
  }

  return emptyUpdate;
};

export { parseCodexJsonlLine };
export type { ParsedJsonlUpdate };
