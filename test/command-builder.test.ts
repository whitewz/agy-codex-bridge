import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildResumeCommand,
  buildReviewCommand,
  buildRunCommand,
} from '../src/core/command-builder.js';

describe('command-builder 权限护栏与参数构造', () => {
  const validDir = os.tmpdir();
  const outputFile = path.join(validDir, 'last-message.md');

  it('默认使用 read-only 沙箱并通过 stdin 传递提示词', () => {
    const built = buildRunCommand(
      { prompt: '检查架构分层', cwd: validDir },
      outputFile,
    );
    assert.equal(built.effectiveSandbox, 'read-only');
    assert.equal(built.stdinPrompt, '检查架构分层');
    assert.equal(built.args[0], 'exec');
    assert.ok(built.args.includes('--sandbox'));
    assert.equal(built.args[built.args.indexOf('--sandbox') + 1], 'read-only');
    assert.equal(built.args.at(-1), '-');
    assert.ok(!built.args.includes('检查架构分层'));
  });

  it('sandbox=workspace-write 且未传 allowWrite=true 时必须拦截', () => {
    assert.throws(
      () =>
        buildRunCommand(
          { prompt: '修改代码', cwd: validDir, sandbox: 'workspace-write' },
          outputFile,
        ),
      /allowWrite=true/,
    );
  });

  it('同时传 workspace-write 与 allowWrite=true 时放行并支持 worktree 和 addDirs', () => {
    const built = buildRunCommand(
      {
        prompt: '实现功能',
        cwd: validDir,
        sandbox: 'workspace-write',
        allowWrite: true,
        worktree: true,
        addDirs: [validDir],
        model: 'gpt-5-codex',
      },
      outputFile,
    );
    assert.equal(built.effectiveSandbox, 'workspace-write');
    assert.ok(built.args.includes('--worktree'));
    assert.ok(built.args.includes('--add-dir'));
    assert.equal(built.args[built.args.indexOf('--model') + 1], 'gpt-5-codex');
  });

  it('相对路径 cwd 必须报错拒绝', () => {
    assert.throws(
      () => buildRunCommand({ prompt: 'hi', cwd: './relative-dir' }, outputFile),
      /绝对路径/,
    );
  });

  it('review 纯 uncommitted 模式走原生 codex exec review 且不传 stdin', () => {
    const built = buildReviewCommand(
      { cwd: validDir, mode: 'uncommitted' },
      outputFile,
    );
    assert.equal(built.effectiveSandbox, 'read-only');
    assert.equal(built.stdinPrompt, null);
    assert.deepEqual(built.args.slice(0, 2), ['exec', 'review']);
    assert.ok(built.args.includes('--uncommitted'));
  });

  it('review 同时带 base 范围与自定义 prompt 时自动切到只读 exec 规避 CLI 参数互斥', () => {
    const built = buildReviewCommand(
      {
        cwd: validDir,
        mode: 'base',
        baseBranch: 'release/1.0',
        prompt: '只关注 P0 并发与越权风险',
      },
      outputFile,
    );
    assert.equal(built.effectiveSandbox, 'read-only');
    assert.equal(built.subcommandLabel, 'codex exec');
    assert.equal(built.args[0], 'exec');
    assert.ok(!built.args.includes('review'));
    assert.ok(built.stdinPrompt?.includes('release/1.0'));
    assert.ok(built.stdinPrompt?.includes('P0 并发与越权风险'));
  });

  it('resume 构造正确参数并将 sessionId 放在 stdin 占位符之前', () => {
    const built = buildResumeCommand(
      { sessionId: '01a2728e-9458-7321-ac59-369ddb6cfe08', prompt: '展开第2点' },
      'read-only',
      outputFile,
    );
    assert.deepEqual(built.args.slice(0, 2), ['exec', 'resume']);
    assert.deepEqual(built.args.slice(-2), ['01a2728e-9458-7321-ac59-369ddb6cfe08', '-']);
    assert.equal(built.stdinPrompt, '展开第2点');
  });
});
