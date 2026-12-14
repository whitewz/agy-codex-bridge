# Codex CLI Bridge Plugin

本插件将 `agy-codex-bridge` 本地 MCP Server 与 `codex-delegate` 技能打包在一起，供 Antigravity（agy）安全、可控地调用本机 Codex CLI。

- 源码仓库：`https://github.com/whitewz/agy-codex-bridge`
- 安装方式：构建项目后将本目录复制到 `~/.gemini/config/plugins/agy-codex-bridge/`，并把 `mcp_config.json` 中的路径改为本机 `dist/index.js` 的绝对路径
- MCP 服务名：`agy-codex-bridge`
- 默认权限：`read-only`（只读）；写代码需显式开启 `sandbox="workspace-write"` 且 `allowWrite=true`
- 落盘目录：默认 `~/.agy-codex-bridge/runs/<taskId>/`
