---
name: codex-delegate
description: >-
  Delegate context-heavy codebase research, cross-repo verification, code/design reviews,
  or isolated implementation subtasks to the local Codex CLI through the agy-codex-bridge
  MCP server. Trigger whenever the user explicitly mentions Codex (e.g. "让 codex 查/审/改")
  or when offloading large multi-file scans or second-opinion reviews saves Antigravity
  context window.
---

# Codex CLI 委派与协作指南（agy-codex-bridge）

通过 MCP 服务 `agy-codex-bridge` 调用本机 Codex CLI，统一使用结构化工具，**不要再用 `run_command` 手工拼命令行调 `codex`**。

## 何时调用 / 何时不调用

- **必须调用**：用户明确点名使用 Codex（如“让 codex 核查/二审/分析/实现”）。
- **推荐主动委派**：
  - 大范围跨目录/跨仓库核查（例如同时对比前后端或多个服务仓库的接口契约，通过 `addDirs` 授权附加只读目录）；
  - 技术方案、接口文档或大 diff 的独立二审（交叉视角）；
  - 扫描大量日志、配置或历史提交，避免把海量原始文本塞进主对话上下文。
- **不要调用**：1~2 次文件读取就能直接回答的简单问题、轻量单文件小改动，由 agy 直接处理，避免浪费耗时与 Codex 额度。

## 工具选型速查

| 场景 | 首选工具 | 关键参数 |
| --- | --- | --- |
| 中短耗时调研/核查（预计 < 2 分钟） | `codex_run` | `cwd`、`prompt`（默认 `sandbox="read-only"`） |
| 大仓库全扫/跨仓长任务 | `codex_start` → `codex_status` → `codex_result` | `waitSeconds: 15` 减少空轮询；不再需要时 `codex_cancel` |
| Git 代码审查（纯只读） | `codex_review` | `mode: "uncommitted" \| "base" \| "commit" \| "custom"`，大 diff 设 `async: true` |
| 同一主题继续追问 | `codex_resume` | 传上次返回的 `sessionId`，自动沿用历史上下文与目录 |
| 查看后台/历史任务与 `sessionId` | `codex_list_tasks` | 可按 `status` 过滤 |

## 安全与权限护栏

1. **默认只读**：绝大多数调研、核查、评审任务保持默认 `sandbox="read-only"`、`allowWrite=false`。
2. **写入双确认**：仅在用户明确授权让 Codex 修改文件时，才同时传入 `sandbox="workspace-write"` 与 `allowWrite=true`。
3. **写操作隔离**：让 Codex 写代码时优先开启 `worktree=true`（或在 prompt 中划清独立文件边界），防止与 agy 并发修改同一文件。Codex 写完后由 agy 复核 diff 再验收。
4. **敏感逻辑复核**：涉及资金、权限、数据删除的结论或代码，agy 必须独立核对源码并提醒用户逐行确认，不盲信外部模型输出。

## 上下文控制与高效 Prompt 写法

1. **派发给 Codex 的 prompt 必须自包含**：写清目标问题、核查范围、禁止项（如“只读核查，不改文件”）、证据格式（如“每条结论附 `文件:行号`”）、以及输出长度约束（如“控制在 1500 字以内，先给结论再列证据”）。
2. **结果裁剪与续读**：默认返回最多 8000 字符摘要，完整结果与原始 JSONL 已落盘至 `outputFile` / `jsonlFile`。当 `hasMore=true` 时，按需用 `codex_result(taskId, offsetChars: nextOffsetChars)` 分段续读，或直接局部查看 `outputFile`，不要一次性把整份大文件灌入上下文。
3. **优先续聊**：对同一调研主题继续深挖时，优先拿返回的 `sessionId` 调 `codex_resume`，避免重复扫描整个仓库。
4. **异常处理**：若返回 `status="failed"` 或 `status="timed_out"`，先检查 `errorMessage` 与 `stderrFile` 定位原因（如登录态过期、目录无权限、任务超时），如实向用户反馈，不猜测结果。
