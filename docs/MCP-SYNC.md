# MCP 配置复制与同步

「插件 → 任务 → MCP 服务」里的**配置复制与同步**只做两件事：生成可粘贴的配置片段，或把 `ptask` 的 MCP 服务器条目合并进目标配置文件。**不连接测试、不启停 MCP 服务、不管理运行时状态**；已有的运行状态仍由 MCP 服务自己维护。

服务器名固定为 `ptask`，传输方式由「同步传输方式」选择 `stdio`（本地进程）或 `http`（Streamable HTTP），默认跟随 `mcp.json` 的 `dshTransport`。支持的目标写入路径可在设置页逐个修改，并保存在 `mcp.json` 的 `sync.targets` 中。

## 支持的目标

| 目标 / 复制格式 | 默认写入路径 | 容器与传输字段 |
|---|---|---|
| DSH agent | 当前 profile 的 `cordis.patch.yml`（经 DSH `configEditor` 写入） | `@deepseek-ai/dsh-mcp-manager/server` 配置行，`id: mcp-server-ptask`；`serverName: ptask`；`transport: stdio` 或 `streamable-http`；stdio 用 `command` / `args` / `env`，HTTP 用 `url` / `headers` |
| Codex | `$CODEX_HOME/config.toml`，否则 `~/.codex/config.toml` | TOML 表 `[mcp_servers.ptask]`；stdio 用 `command` / `args` / `env`，HTTP 用 `url` / `http_headers` |
| Claude Code | `$CLAUDE_CONFIG_DIR/.claude.json`，否则 `~/.claude.json`（用户作用域） | 顶层 `mcpServers.ptask`；`type: "stdio"` + `command` / `args` / `env`，或 `type: "http"` + `url` / `headers` |
| Cursor | `~/.cursor/mcp.json` | `mcpServers.ptask`；stdio 为 `type: "stdio"` + `command` / `args` / `env`，HTTP 为 `url` / `headers` |
| Kimi Code | `$KIMI_CODE_HOME/mcp.json`，否则 `~/.kimi-code/mcp.json` | `mcpServers.ptask`；stdio 用 `command` / `args` / `env`，HTTP 用 `url` / `headers`（官方按字段推断传输，不写 `transport`） |
| ZCode | `~/.zcode/cli/config.json` | `mcp.servers.ptask`；stdio 用 `command` / `args` / `env`，HTTP 用 `type: "http"` + `url` / `headers` |
| Antigravity | `~/.gemini/config/mcp_config.json` | `mcpServers.ptask`；stdio 用 `command` / `args` / `env`，HTTP 用 `serverUrl` / `headers` |
| WorkBuddy | `~/.workbuddy/mcp.json` | `mcpServers.ptask`；`type: "stdio"` + `command` / `args` / `env`，或 `type: "http"` + `url` / `headers` |

「复制配置」还提供通用 `JSON (mcpServers)` 格式，以及上面的 DSH、Codex 和各 agent 格式；每种格式都标明语言/格式名。若已设置 token，HTTP 片段会包含 `Authorization: Bearer …`，设置页会明确提示；只应粘贴到可信位置。

stdio 条目使用当前 DSH 运行时可执行文件启动插件内的 `bin/ptask.mjs mcp serve`，并在 `env` 中带 `ELECTRON_RUN_AS_NODE=1`、`PTASK_DAEMON=0`、`PTASK_DETAIL_AUTOSTART=0`；若当前使用 `PTASK_MCP_CONFIG` 指定了自定义 `mcp.json`，也会原样带上。HTTP 条目使用 `mcp.json` 中的监听地址、端口、路径和 token；通配监听地址 `0.0.0.0` / `::` 在本地同步时改写为 `127.0.0.1` / `[::1]`。

## 合并与失败语义

- JSON 目标先解析整个文件，要求 `mcpServers`（ZCode 为 `mcp.servers`）是对象；只替换 `ptask` 条目，其他服务器、顶层字段和未知键全部保留。
- Codex 先用 `smol-toml` 校验整个文件，再只移除并重写 `[mcp_servers.ptask]` 及其子表；其他表、键和注释保留。若 `mcp_servers.ptask` 使用了非独立表写法（例如在 `[mcp_servers]` 中写成内联表），会明确拒绝合并而不重写整份文件。
- DSH 目标通过 DSH 自己的 `configEditor.insert()` / `editRow()` 写入 `@deepseek-ai/dsh-mcp-manager/server` 配置行，由 DSH 校验并应用，保留 profile patch 的注释与 `!!js` 表达式。若本插件已经通过 `mcpManager.register('ptask', …)` 自动注册了同名服务，同步会报告「已自动注册」而不再添加重复行。
- 一次选择多个外部 agent 时，先解析并校验**所有**目标，再统一写入。任何目标格式错误都会返回包含 agent、路径和原因的明确报错，所有原文件保持不变。写入使用临时文件 + 原子重命名；后续目标写入失败时会回滚已写入的目标。
- 复制操作只读取当前配置并返回片段，不写任何配置文件；设置页视图和同步结果不回显 token。

## DSH 原生字段

DSH 目标使用当前 DSH 的 MCP 管理方式，而不是自造的 agent 配置格式：

```yaml
- insert:
    - id: mcp-server-ptask
      name: '@deepseek-ai/dsh-mcp-manager/server'
      config:
        serverName: ptask
        transport: streamable-http
        url: http://127.0.0.1:41740/mcp
        headers:
          Authorization: "Bearer …"
```

stdio 时把 `transport` 设为 `stdio`，并把 `url` / `headers` 换成 `command` / `args` / `env`（与 `@deepseek-ai/dsh-mcp-client` 的字段一致）。DSH 的 profile 路径可由 `DSH_PROFILE_DIR` 确定，默认是 `~/.dsh/profiles/<profile>/cordis.patch.yml`。

## 依赖

Codex 的 TOML 校验使用 `smol-toml`（见 `package.json` 的 `dependencies`）。其余 JSON/DSH 路径只使用 Node 内置模块。
