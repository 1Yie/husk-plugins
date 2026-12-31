# sandbox-demo（复合能力示例）

本插件演示 Husk `schemaVersion: 3` 的完整能力组合：

- **WASM 工具**（`plugin.wasm`）：在 WASI-P1 沙箱中执行 `sandbox_ping`，无宿主文件与网络权限。
- **WASM Hook**（`on_user_input`）：复用同一个 `plugin.wasm`，读取 stdin JSON；当检测到 `"hook"` 字段时返回 `{"action":"inject","note":"..."}`，不会阻断对话。
- **内嵌技能**（`skills/checklist/SKILL.md`）：自动注册为 `/sandbox-demo:checklist`。
- **声明式 MCP**（`mcpServers`）：`demo-mcp` 仅作 UI 与安装确认流程演示，默认不勾选；`https://mcp.example.org/v1` 为占位地址，连接前请替换为真实服务。
