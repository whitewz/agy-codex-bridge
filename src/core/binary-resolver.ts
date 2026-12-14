import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedCodexBinary } from '../types/codex.js';

/**
 * 根据目标文件路径构造无 shell 注入风险的启动描述：
 * .js / .mjs / .cjs 通过当前 Node 解释器直接拉起，其余可执行文件直接执行。
 * @example
 * const resolved = buildResolvedBinary('C:/Users/me/AppData/Roaming/npm/node_modules/@openai/codex/bin/codex.js', 'env');
 */
const buildResolvedBinary = (
  targetPath: string,
  source: string,
): ResolvedCodexBinary => {
  const ext = path.extname(targetPath).toLowerCase();
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    return {
      command: process.execPath,
      prefixArgs: [targetPath],
      source,
    };
  }
  return {
    command: targetPath,
    prefixArgs: [],
    source,
  };
};

/**
 * 收集 Windows 下 npm 全局安装目录中可能存在的 @openai/codex 入口脚本路径。
 * 直接通过 node 启动 codex.js 可避开 .cmd/.ps1 包装层与 cmd.exe 参数转义陷阱。
 */
const collectNpmCodexScriptCandidates = (env: NodeJS.ProcessEnv): string[] => {
  const candidates: string[] = [];
  const relativeEntry = path.join('node_modules', '@openai', 'codex', 'bin', 'codex.js');

  if (env.APPDATA) {
    candidates.push(path.join(env.APPDATA, 'npm', relativeEntry));
  }
  if (env.NPM_CONFIG_PREFIX) {
    candidates.push(path.join(env.NPM_CONFIG_PREFIX, relativeEntry));
    candidates.push(path.join(env.NPM_CONFIG_PREFIX, 'lib', relativeEntry));
  }
  const nodeDir = path.dirname(process.execPath);
  candidates.push(path.join(nodeDir, relativeEntry));
  candidates.push(path.join(nodeDir, '..', 'lib', relativeEntry));

  return candidates;
};

/**
 * 在 PATH 中查找 codex 可执行文件；Windows 上若命中 .cmd/.ps1 同目录则优先定位底层 codex.js。
 */
const findCodexInPath = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): ResolvedCodexBinary | null => {
  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue.split(path.delimiter).filter(dir => dir.trim().length > 0);
  const relativeEntry = path.join('node_modules', '@openai', 'codex', 'bin', 'codex.js');

  for (const dir of dirs) {
    const jsSibling = path.join(dir, relativeEntry);
    if (fs.existsSync(jsSibling)) {
      return buildResolvedBinary(jsSibling, `PATH sibling (${jsSibling})`);
    }

    const exeNames = platform === 'win32' ? ['codex.exe'] : ['codex'];
    for (const exeName of exeNames) {
      const candidate = path.join(dir, exeName);
      if (fs.existsSync(candidate)) {
        return buildResolvedBinary(candidate, `PATH (${candidate})`);
      }
    }
  }

  return null;
};

/**
 * 解析本机可用的 Codex CLI 启动方式。
 * 优先级：环境变量 CODEX_BIN > npm 全局 @openai/codex/bin/codex.js > PATH 中的可执行文件。
 * @example
 * const binary = resolveCodexBinary();
 */
const resolveCodexBinary = (
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ResolvedCodexBinary => {
  const explicitBin = env.CODEX_BIN?.trim();
  if (explicitBin) {
    if (!fs.existsSync(explicitBin)) {
      throw new Error(`CODEX_BIN 指向的路径不存在: ${explicitBin}`);
    }
    return buildResolvedBinary(explicitBin, `CODEX_BIN (${explicitBin})`);
  }

  for (const candidate of collectNpmCodexScriptCandidates(env)) {
    if (fs.existsSync(candidate)) {
      return buildResolvedBinary(candidate, `npm global (${candidate})`);
    }
  }

  const fromPath = findCodexInPath(env, platform);
  if (fromPath) {
    return fromPath;
  }

  throw new Error(
    '未找到本机 codex CLI，请确认已全局安装 @openai/codex，或通过环境变量 CODEX_BIN 指定路径。',
  );
};

export { resolveCodexBinary };
