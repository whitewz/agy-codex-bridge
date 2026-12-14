import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCodexJsonlLine } from '../src/core/jsonl-parser.js';

describe('jsonl-parser 解析 codex-cli 0.177.4 事件流', () => {
  it('提取 thread.started 中的 sessionId', () => {
    const res = parseCodexJsonlLine(
      '{"type":"thread.started","thread_id":"01a2728e-9458-7321-ac59-369ddb6cfe08"}',
    );
    assert.equal(res.sessionId, '01a2728e-9458-7321-ac59-369ddb6cfe08');
    assert.equal(res.digest?.eventType, 'thread.started');
  });

  it('提取 item.completed 中的 agent_message 文本与 turn.completed 用量', () => {
    const msgRes = parseCodexJsonlLine(
      '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"PONG","phase":"final_answer"}}',
    );
    assert.equal(msgRes.agentMessageText, 'PONG');

    const usageRes = parseCodexJsonlLine(
      '{"type":"turn.completed","usage":{"input_tokens":25655,"cached_input_tokens":12544,"cache_write_input_tokens":0,"output_tokens":6,"reasoning_output_tokens":0}}',
    );
    assert.deepEqual(usageRes.usage, {
      inputTokens: 25655,
      cachedInputTokens: 12544,
      cacheWriteInputTokens: 0,
      outputTokens: 6,
      reasoningOutputTokens: 0,
    });
  });

  it('解析 turn.failed 错误信息并安全忽略非 JSON 杂项日志行', () => {
    const errRes = parseCodexJsonlLine(
      '{"type":"turn.failed","error":{"message":"401 Unauthorized"}}',
    );
    assert.equal(errRes.errorMessage, '401 Unauthorized');

    const noiseRes = parseCodexJsonlLine('2026-12-14 WARN codex_mcp_startup: server unavailable');
    assert.equal(noiseRes.sessionId, null);
    assert.equal(noiseRes.digest, null);
    assert.equal(noiseRes.errorMessage, null);
  });
});
