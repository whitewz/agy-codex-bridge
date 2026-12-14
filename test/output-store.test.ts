import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { BridgeOutputStore, clipOutputText } from '../src/core/output-store.js';

describe('output-store 输出裁剪与会话持久化', () => {
  it('按 maxOutputChars 与 offsetChars 正确分段裁剪超长输出', () => {
    const full = 'A'.repeat(600) + 'B'.repeat(600);
    const first = clipOutputText(full, { maxOutputChars: 600, offsetChars: 0 });
    assert.equal(first.totalChars, 1200);
    assert.equal(first.returnedChars, 600);
    assert.equal(first.truncated, true);
    assert.equal(first.hasMore, true);
    assert.equal(first.nextOffsetChars, 600);
    assert.equal(first.text, 'A'.repeat(600));

    const second = clipOutputText(full, {
      maxOutputChars: 600,
      offsetChars: first.nextOffsetChars ?? 0,
    });
    assert.equal(second.returnedChars, 600);
    assert.equal(second.hasMore, false);
    assert.equal(second.nextOffsetChars, null);
    assert.equal(second.text, 'B'.repeat(600));
  });

  it('持久化并恢复 sessionId 映射，且拒绝非法 taskId 路径穿越', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-codex-store-'));
    try {
      const store = new BridgeOutputStore(tempDir);
      store.saveSession({
        sessionId: 'sess-001',
        cwd: tempDir,
        sandbox: 'read-only',
        lastTaskId: 'codex-1',
        updatedAt: new Date().toISOString(),
      });

      const reloadedStore = new BridgeOutputStore(tempDir);
      const loaded = reloadedStore.getSession('sess-001');
      assert.equal(loaded?.cwd, tempDir);
      assert.equal(loaded?.sandbox, 'read-only');
      assert.equal(reloadedStore.loadTaskMeta('../escape'), null);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
