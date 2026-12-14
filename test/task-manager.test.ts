import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TASK_STATUS } from '../src/constants/codex.js';
import { CodexTaskManager } from '../src/core/task-manager.js';
import type { TaskResultPayload } from '../src/types/codex.js';

/**
 * 写入本地 Node 模拟脚本替代真实 codex 进程，以低成本确定性验证同步/异步/续聊/取消/落盘。
 */
const createMockCodexScript = (dir: string): string => {
  const scriptPath = path.join(dir, 'mock-codex.mjs');
  const script = `
import fs from 'node:fs';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--output-last-message');
const outFile = outIdx >= 0 ? args[outIdx + 1] : '';

let stdinData = '';
for await (const chunk of process.stdin) {
  stdinData += chunk.toString('utf8');
}

const isResume = args[1] === 'resume';
const sessionId = isResume ? args[args.length - 2] : 'mock-thread-12345';

console.log(JSON.stringify({ type: 'thread.started', thread_id: sessionId }));
console.log(JSON.stringify({ type: 'turn.started' }));

if (stdinData.includes('SLEEP_LONG')) {
  setTimeout(() => {
    console.log(JSON.stringify({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: 'Woke up' } }));
    process.exit(0);
  }, 15000);
} else {
  const replyText = stdinData.includes('LONG_OUTPUT')
    ? 'X'.repeat(1400)
    : (isResume ? 'RESUMED:' : 'RUN:') + stdinData.trim();
  if (outFile) {
    fs.writeFileSync(outFile, replyText, 'utf8');
  }
  console.log(JSON.stringify({ type: 'item.completed', item: { id: '1', type: 'agent_message', text: replyText } }));
  console.log(JSON.stringify({
    type: 'turn.completed',
    usage: { input_tokens: 100, cached_input_tokens: 20, cache_write_input_tokens: 0, output_tokens: 15, reasoning_output_tokens: 0 },
  }));
}
`;
  fs.writeFileSync(scriptPath, script, 'utf8');
  return scriptPath;
};

describe('CodexTaskManager 进程生命周期与续聊联调', () => {
  it('覆盖同步执行、超长结果分段续读、sessionId 自动回填 cwd 续聊与异步取消', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-mgr-'));
    try {
      const mockScript = createMockCodexScript(tempDir);
      const stateDir = path.join(tempDir, 'state');
      const manager = new CodexTaskManager({
        stateDir,
        binaryResolver: () => ({
          command: process.execPath,
          prefixArgs: [mockScript],
          source: 'mock',
        }),
      });

      // 1. 同步调用 + 超长输出裁剪 + offsetChars 分段续读
      const runResult = await manager.runSync({
        prompt: 'LONG_OUTPUT',
        cwd: tempDir,
        maxOutputChars: 600,
      });
      assert.equal(runResult.status, TASK_STATUS.SUCCEEDED);
      assert.equal(runResult.sessionId, 'mock-thread-12345');
      assert.equal(runResult.truncated, true);
      assert.equal(runResult.hasMore, true);
      assert.equal(runResult.summary.length, 600);
      assert.ok(fs.existsSync(runResult.outputFile));
      assert.ok(fs.existsSync(runResult.jsonlFile));

      const slice2 = manager.getResult({
        taskId: runResult.taskId,
        maxOutputChars: 600,
        offsetChars: runResult.nextOffsetChars ?? 0,
      });
      assert.equal(slice2.summary.length, 600);
      assert.equal(slice2.hasMore, true);

      // 2. 省略 cwd，通过持久化 sessions.json 自动恢复目录并完成 resume 续聊
      const resumed = (await manager.resume({
        sessionId: 'mock-thread-12345',
        prompt: '继续深挖细节',
      })) as TaskResultPayload;
      assert.equal(resumed.status, TASK_STATUS.SUCCEEDED);
      assert.equal(resumed.summary, 'RESUMED:继续深挖细节');
      assert.equal(resumed.cwd, tempDir);

      // 3. 异步启动 + 状态查询 + 取消任务清理进程
      const asyncTask = manager.startAsync({
        prompt: 'SLEEP_LONG',
        cwd: tempDir,
        timeoutSeconds: 60,
      });
      assert.equal(asyncTask.status, TASK_STATUS.RUNNING);
      const cancelled = manager.cancelTask(asyncTask.taskId);
      assert.equal(cancelled.status, TASK_STATUS.CANCELLED);

      const finalStatus = await manager.getStatus({ taskId: asyncTask.taskId, waitSeconds: 2 });
      assert.equal(finalStatus.status, TASK_STATUS.CANCELLED);

      const list = manager.listTasks({ limit: 10 });
      assert.ok(list.length >= 3);
      manager.shutdown();
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
