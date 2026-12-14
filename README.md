# agy-codex-bridge

介于 **Antigravity（agy）** 与本地 **Codex CLI** 之间的 MCP 中间层，以 Antigravity Plugin 形态提供 **Stdio MCP Server + 配套 Skill**。

## 核心能力

- **默认只读安全护栏**：`codex_run` / `codex_start` 默认 `sandbox="read-only"`；写入必须显式传 `sandbox="workspace-write"` 且 `allowWrite=true`；刻意屏蔽 `danger-full-access` 与跳过沙箱参数；支持 `--worktree` 隔离改动。
- **同步 + 异步任务生命周期**：短任务走 `codex_run` 直接拿结果；大仓库扫描/深度审查走 `codex_start` + `codex_status`（支持 `waitSeconds` 短等待）+ `codex_result` + `codex_cancel`（Windows 下按进程树 `taskkill /T /F` 彻底清理）。
- **多轮会话续聊**：自动从 `codex --json` 事件流提取 `thread_id` 并持久化 `sessionId -> cwd/sandbox` 映射，支持通过 `codex_resume` 连续追问。
- **上下文保护（输出裁剪 + 完整落盘）**：完整回答、原始 JSONL、stderr、meta 统一落盘到 `~/.agy-codex-bridge/runs/<taskId>/`，回传给 agy 仅保留裁剪摘要与文件路径，并支持 `offsetChars` 分段续读。
- **原生代码审查适配**：`codex_review` 强制只读；当同时指定 diff 范围与自定义关注点时，自动规避 `codex exec review` 参数互斥并路由到只读聚焦审查。

## 暴露工具列表

| 工具名 | 作用 |
| --- | --- |
| `codex_run` | 同步执行新任务（默认只读） |
| `codex_start` | 异步启动耗时任务，立即返回 `taskId` |
| `codex_resume` | 按 `sessionId` 多轮续聊（支持同步/异步） |
| `codex_review` | 只读代码审查（`uncommitted` / `base` / `commit` / `custom`） |
| `codex_status` | 查询异步任务状态、耗时、`sessionId` 与最近事件 |
| `codex_result` | 分段读取任务结果切片与落盘文件路径 |
| `codex_cancel` | 取消运行中任务并清理子进程树 |
| `codex_list_tasks` | 查看当前服务内的历史与后台任务 |

## 常用命令

```bash
npm install
npm run typecheck
npm run build
npm test
```

## 安装为 Antigravity 全局插件

1. 克隆仓库并构建：
   ```bash
   git clone https://github.com/whitewz/agy-codex-bridge.git
   cd agy-codex-bridge
   npm install
   npm run build
   ```
2. 将 `plugin/` 目录复制到 `~/.gemini/config/plugins/agy-codex-bridge/`。
3. 将 `~/.gemini/config/plugins/agy-codex-bridge/mcp_config.json` 中的路径替换为你本机 `dist/index.js` 的绝对路径。
4. Antigravity 会自动发现并加载该插件（无需手动编辑 `config.json`）。

## 环境变量（均可选）

- `CODEX_BIN`：手动指定本机 `codex.js` / `codex.exe` / `codex` 路径（未设时自动定位 npm 全局 `@openai/codex/bin/codex.js` 或 `PATH`）。
- `AGY_CODEX_STATE_DIR`：自定义任务产物与会话索引落盘目录（默认 `~/.agy-codex-bridge`）。
