import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { SERVER_NAME, SERVER_VERSION } from '../constants/codex.js';
import type { CodexTaskManager } from '../core/task-manager.js';
import {
  cancelToolInputShape,
  listTasksToolInputShape,
  resultToolInputShape,
  resumeToolInputShape,
  reviewToolInputShape,
  runToolInputShape,
  startToolInputShape,
  statusToolInputShape,
} from './tool-schemas.js';

/**
 * 将结构化结果包装为标准 MCP 文本响应。
 */
const formatSuccessResult = (payload: unknown): CallToolResult => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify(payload, null, 2),
    },
  ],
});

/**
 * 将参数校验或执行异常转为可读的 MCP 错误响应，避免单个调用异常导致整个 MCP Server 崩溃。
 */
const formatErrorResult = (toolName: string, error: unknown): CallToolResult => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[agy-codex-bridge] ${toolName} failed:`, error);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: false, tool: toolName, error: message }, null, 2),
      },
    ],
  };
};

/**
 * 创建并注册全部 Codex 桥接工具的 MCP Server 实例。
 * @example
 * const server = createCodexBridgeServer(taskManager);
 */
const createCodexBridgeServer = (manager: CodexTaskManager): McpServer => {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  server.registerTool(
    'codex_run',
    {
      title: '同步调用 Codex CLI',
      description:
        '同步执行一次 Codex CLI 任务并返回裁剪后的摘要、sessionId 与完整落盘文件路径。默认强制 read-only 只读模式；仅当明确传 sandbox="workspace-write" 且 allowWrite=true 时才允许改文件。适合中短耗时任务（大仓库全扫或长耗时任务请优先用 codex_start）。',
      inputSchema: runToolInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async args => {
      try {
        const result = await manager.runSync(args);
        return formatSuccessResult(result);
      } catch (error) {
        return formatErrorResult('codex_run', error);
      }
    },
  );

  server.registerTool(
    'codex_start',
    {
      title: '异步启动 Codex 任务',
      description:
        '立即在后台启动 Codex CLI 任务并返回 taskId，不会阻塞或触发同步超时。适合大仓库调研、长文档核对、深度审查等耗时操作；启动后配合 codex_status、codex_result 与 codex_cancel 管理生命周期。默认 read-only。',
      inputSchema: startToolInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async args => {
      try {
        const record = manager.startAsync(args);
        return formatSuccessResult(record);
      } catch (error) {
        return formatErrorResult('codex_start', error);
      }
    },
  );

  server.registerTool(
    'codex_resume',
    {
      title: '续聊已有 Codex 会话',
      description:
        '基于上次任务返回的 sessionId（Codex thread_id）继续多轮对话，自动沿用该会话记录的工作目录与上下文，支持同步等待或 async=true 异步启动。',
      inputSchema: resumeToolInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async args => {
      try {
        const result = await manager.resume(args);
        return formatSuccessResult(result);
      } catch (error) {
        return formatErrorResult('codex_resume', error);
      }
    },
  );

  server.registerTool(
    'codex_review',
    {
      title: '调用 Codex 做只读代码审查',
      description:
        '以强制只读方式对 Git 仓库执行代码审查，支持 uncommitted（未提交变更）、base（对比基线分支）、commit（指定提交）与 custom（自定义审查指令），支持同步或异步模式。',
      inputSchema: reviewToolInputShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    async args => {
      try {
        const result = await manager.review(args);
        return formatSuccessResult(result);
      } catch (error) {
        return formatErrorResult('codex_review', error);
      }
    },
  );

  server.registerTool(
    'codex_status',
    {
      title: '查询 Codex 异步任务状态',
      description:
        '查询异步任务的运行状态、已耗时、捕获的 sessionId、最近事件摘要及产物文件路径。可传 waitSeconds（0~30）做短等待，任务提前完成时立即返回。',
      inputSchema: statusToolInputShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async args => {
      try {
        const status = await manager.getStatus(args);
        return formatSuccessResult(status);
      } catch (error) {
        return formatErrorResult('codex_status', error);
      }
    },
  );

  server.registerTool(
    'codex_result',
    {
      title: '获取 Codex 任务输出切片',
      description:
        '读取任务最终回答的裁剪切片与完整落盘路径；若 truncated/hasMore 为 true，可传入 nextOffsetChars 作为 offsetChars 分段续读，或直接按 outputFile 查阅全文。',
      inputSchema: resultToolInputShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async args => {
      try {
        const result = manager.getResult(args);
        return formatSuccessResult(result);
      } catch (error) {
        return formatErrorResult('codex_result', error);
      }
    },
  );

  server.registerTool(
    'codex_cancel',
    {
      title: '取消运行中的 Codex 任务',
      description: '终止正在执行的异步 Codex 任务及其整个子进程树，释放本地资源。',
      inputSchema: cancelToolInputShape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async args => {
      try {
        const cancelled = manager.cancelTask(args.taskId);
        return formatSuccessResult(cancelled);
      } catch (error) {
        return formatErrorResult('codex_cancel', error);
      }
    },
  );

  server.registerTool(
    'codex_list_tasks',
    {
      title: '列出最近 Codex 任务',
      description: '列出当前桥接服务记录的最近任务、状态与 sessionId，便于查找历史会话或检查后台任务。',
      inputSchema: listTasksToolInputShape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async args => {
      try {
        const tasks = manager.listTasks(args);
        return formatSuccessResult({ total: tasks.length, tasks });
      } catch (error) {
        return formatErrorResult('codex_list_tasks', error);
      }
    },
  );

  return server;
};

export { createCodexBridgeServer };
