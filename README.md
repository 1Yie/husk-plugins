# Husk 插件目录

本仓库维护 Husk 社区插件的静态目录，通过 GitHub Actions 自动校验并发布到 GitHub Pages：

- 线上目录地址：`https://1yie.github.io/husk-plugins/plugins.json`
- 适用客户端：Husk 桌面端 `插件 → 发现插件`

## 目录结构

```text
plugins/
└── <plugin-id>/
    ├── manifest.json             # schemaVersion: 2，不含内嵌 files 字段
    ├── skills/<skill-id>/SKILL.md # 可选
    └── agents/<agent-id>.md      # 可选
```

## 投稿流程

1. Fork 本仓库，在 `plugins/<plugin-id>/` 下新增或更新插件。
2. `manifest.json` 需满足以下约束（与 Husk 宿主校验一致）：
   - `id` 与目录名一致，长度 `1..=64`，仅允许 `a-z`、`0-9`、`_`、`-`（禁止大写）
   - `schemaVersion` 为 `2` 或 `3`，不得包含 `kind: "mcp"` 或非 `wasm` 的 `entry`
   - `schemaVersion: 3` 额外支持：
     - `artifacts.wasm`：可将单个 `*.wasm`（≤ 8 MiB）直接放在 `plugins/<id>/` 根目录（`build.mjs` 会自动计算 `sha256`、`size` 并发布至 `artifacts/<id>/<version>/<file>`），也可手动声明外部无凭据无查询 `https://` `url`、64 位小写 `sha256`、`size`
     - `wasmHooks`：最多 16 项，事件支持 `on_user_input`、`before_tool_execute`、`after_tool_execute`、`on_state_transition`、`on_response`（须配合 `kind: "wasm"`）
     - `mcpServers`：最多 8 项，仅支持公开 `http`（HTTPS 无凭据）或 `stdio`（禁内嵌 `env` 值，可声明 `requiredEnv`）连接模板，禁止内嵌 `headers` / `oauth` / `env`
   - 仅支持 `skills/<id>/SKILL.md` 与 `agents/<id>.md`（最多 32 个文件，不可在 `manifest.json` 内预嵌 `files`）
   - `settings` 最多 16 个纯文本键值对，值不超过 1024 字节，正文中 `{{settings.xxx}}` 必须存在
   - 显式命令名、技能名 `<id>` 和子代理名 `agent-<id>` 不可重名
   - 单插件打包后 JSON 不超过 64 KiB，模板展开总内容不超过 64 KiB
   - `icon`/`avatar`/`logo`/`homepage`/`website`/`image`/`preview`/`banner` 若填写，须为不含凭据的 `https://` URL（无头像时客户端默认显示插件图标）
   - 全量目录最多 100 个插件，生成后的 `plugins.json` 不超过 1 MiB
3. 本地执行校验与构建：

```bash
node scripts/validate.mjs
node scripts/build.mjs
```

4. 提交 PR。CI 通过并经人工审阅 prompt 内容后合并到 `main`，GitHub Actions 会自动重新发布 `plugins.json`。
