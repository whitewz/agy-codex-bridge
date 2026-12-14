#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CodexTaskManager } from './core/task-manager.js';
import { createCodexBridgeServer } from './server/mcp-server.js';

/**
 * 启动 Stdio MCP Server，并在父进程关闭 stdin 或发送终止信号时清理残留的 Codex 子进程。
 */
const main = async (): Promise<void> => {
  const manager = new CodexTaskManager();
  const server = createCodexBridgeServer(manager);
  const transport = new StdioServerTransport();

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    manager.shutdown();
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
  process.stdin.on('close', () => {
    cleanup();
  });

  await server.connect(transport);
};

main().catch(error => {
  // Stdio MCP 严禁向 stdout 打印日志，所有启动异常统一输出到 stderr
  console.error('[agy-codex-bridge] fatal startup error:', error);
  process.exit(1);
});
