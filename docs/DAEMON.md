# ptask 常驻守护进程

> **何时读**：排查常驻 worker、使用 `ptask daemon run` 批量调用、理解生命周期/退出/环境变量时读；日常单条 ptask 命令不必通读。
> **先读哪节**：普通用法与 N+1 约束 → §4；批量 `daemon run` → §5；管理与环境变量 → §6；首次启动/状态/升级 → §3；性能与限制 → §7–§8。
> **轻量入口**：日常写回与批量速查见 [使用帮助](HELP.md) 与 [ptask 独立使用](STANDALONE.md)。
>
> **0.5.0 现状**：`ptask daemon ...` 公开子命令已移除（调用会提示“已移除；常驻 worker 仍由内部自动管理”）；常驻 worker 仍透明复用、按 version/protocol 自动替换，`PTASK_DAEMON=0` 仍可绕过。§5 `daemon run` 与 §6 `daemon status/start/restart/stop` 命令为 0.4.x 历史用法，仅用于解释内部协议与性能实测；现行接入方式见 [使用帮助](HELP.md)。

> 适用版本 **0.1.0**（常驻守护由 4.5.0 引入；4.8.0 起 worker 固化 `lib/` 代码指纹，`daemon status`/`doctor` 与 launcher 会在代码已更新但 worker 仍是旧代码时提示 restart）。目标：第一次触发后常驻一个本机 worker，后续调用复用同一个进程，不再为每条命令重复启动整套 Node/CLI；需要真正消除逐条 launcher 时，用一条常驻连接执行批量命令。

## 1. 方案评估与结论

**结论：守护进程可行，已按守护方案实现，不采用 MCP 本地进程回退。**

评估依据：

1. **成本定位**：4.5.0 前每次 `ptask whoami --json` 都重新启动 Node、加载 ESM 模块图、打开 SQLite 并退出。实测直跑约 360～440ms/条，而裸 Node 启动仅约二十余毫秒，主要开销是重复加载应用而不是任务本身。
2. **同进程复用可行**：`lib/cli/main.mjs` 的 `main(argv)` 是异步函数，可在同一 Node 进程反复调用；唯一显式 `process.exit()` 在长驻 `detail serve`，由 launcher 排除。worker 捕获 `EarlyExit`/异常而不退出自身。
3. **结果可隔离**：worker 串行执行请求，每请求在 `try/finally` 中切换 `process.cwd()` 与完整环境快照，并捕获 `process.stdout/stderr.write` 及 `process.exitCode`。串行化避免并发请求互相覆盖全局 cwd/env；写命令也不会交叉。
4. **独立后台可行**：Node 支持 `spawn(...,{detached:true,stdio:'ignore',windowsHide:true}).unref()`；项目已有 detached 只读服务的先例。worker 不依赖父 shell、DSH 或 Electron，父进程退出后仍监听。
5. **本机认证可行**：只绑定 `127.0.0.1` 随机端口，每实例生成 256 位随机令牌；状态文件在当前用户目录并尽量限制为 0600。Windows/POSIX 都不需要管理员、防火墙规则或外部依赖。
6. **比 MCP 更普适**：MCP 本地进程只帮助支持 MCP 的宿主，且要额外配置工具发现/协议映射；ptask daemon 对任何能执行 CLI 的 shell、AI 工具、脚本都透明生效，也可被直接程序化连接。当前 0.5.0 已移除 MCP，CLI + shell 是唯一接入路径。

一个必须说清的边界：**普通 `ptask ...` 是操作系统的独立 CLI 调用，无法从新 shell 直接“跳进”已有进程而不启动任何客户端**。4.5.0 把每次调用的重型工作进程消除，只保留很小的 Node launcher；若要求连 launcher 也不逐条启动，使用 `ptask daemon run` 的单进程/单连接批处理，N 条命令只产生一个常驻 worker 和一个批量 client。

## 2. 架构

```text
普通单次 CLI                        常驻批量
ptask whoami --json ...            ptask daemon run < commands.jsonl
        │                                     │
        ▼                                     ▼
bin/ptask.mjs 极轻 launcher        一个批量 client 进程（stdin → stdout）
        │ 仅 Node 内置模块 + 认证令牌          │ 同一 TCP 连接，多条 JSONL
        └──────────────┬──────────────────────┘
                       ▼
             127.0.0.1 随机端口 + 每实例随机令牌
                       ▼
       ┌────────────────────────────────────────┐
       │ ptask-daemon（常驻 worker，同一 PID）  │
       │  · 已加载 main.mjs / 核心台账模块       │
       │  · 每请求串行：cwd/env → main(argv)     │
       │  · 捕获 stdout/stderr/exitCode/耗时     │
       │  · 同进程服务后续所有 CLI/批量请求       │
       └────────────────────────────────────────┘
```

核心文件：

- `bin/ptask.mjs`：只动态加载轻量 `lib/daemon/client.mjs`；仅当绕过守护或启动/导入失败时再动态加载完整 CLI 本地执行。
- `lib/daemon/client.mjs`：launcher、自动启动/单实例选举、认证连接、透明转发、管理命令、常驻批量会话。
- `lib/daemon/worker.mjs`：常驻进程，负责认证、串行队列、cwd/env 切换、输出/退出码捕获、状态统计与退出清理。
- `lib/daemon/protocol.mjs`：共享的内置模块工具（运行目录、状态文件、锁、NDJSON 行读取、大小上限）。

worker 使用调用方同一个 `process.execPath`（Node ≥24）和同一份已安装源码；不联网、不启动新的工作子进程。命令自身需要的 git 等子进程行为与直跑一致，例如详情预热仍可按原逻辑拉起独立只读服务。

## 3. 生命周期与一致性

### 首次启动

- 默认运行目录 `~/.config/ptask/daemon`（Windows 对应当前用户主目录下的 `.config\ptask\daemon`，可用 `PTASK_DAEMON_DIR` 指定隔离目录）。
- 第一次普通短命令发现没有兼容 worker：在运行目录创建互斥 `start.lock`，detached 启动 `worker.mjs`，写只读/write-only 私有 `state.json`（原子 rename）；随后轮询就绪并执行首条请求。
- 同时多个首次调用竞争时只有一个赢家创建 worker；其他调用等待并探测已发布的端口/令牌。若锁持有者进程已不存在或锁超过 15 秒，可安全接管。
- 首次启动成本只支付一次；实测显式 `daemon restart`（优雅停旧+起新）总墙钟约 290ms，因机器/负载略有浮动。

### 状态与认证

- worker 监听 `127.0.0.1:0` 获取临时端口，令牌由 `crypto.randomBytes(32).toString('hex')` 生成；状态文件含 `pid/host/port/token/protocol/version/startedAt/runtimeDir/idleMs`。令牌只存在该用户状态文件与 worker 内存，不出现在 `status`、stdout/stderr、错误日志或仓库。
- 每条请求都在协议里携带令牌，worker 用定长 `timingSafeEqual` 校验；错误/缺失令牌返回 `UNAUTHORIZED` 并关闭该连接，不影响其它调用。无任何 TCP/TLS 外网暴露；认证与信任边界是本机同一 OS 用户。
- 请求携带调用者的环境快照（包含工具身份、HOME、端口等）用于透明执行。它在 loopback 内存中传输，不写入状态、daemon 错误日志或任务记录；如环境里有密钥，其保护级别与普通子进程继承环境一致。
- 状态/锁文件尽量 chmod 0600（Windows 由用户目录 ACL 约束）；异常只追加有界的 `daemon-error.log` 诊断，不记请求正文/环境。

### 版本升级、过期与退出

- `state.version` 或协议不匹配当前 CLI：客户端发认证 `shutdown` 停止旧 worker，等待其退出，再启动新版；不会继续使用旧代码的模块缓存。
- 状态里的 PID 已死/连接拒绝：普通调用清理 stale state 并自动重新启动。损坏的状态文件由新 worker 原子覆盖；若 PID 仍活着但拒绝认证，不凭猜测杀任意进程，只移除不可用状态并新起自有 worker。
- `ptask daemon stop --json`：认证发送 `shutdown`，worker 先完成已排队请求、回复并移除自己的 state、关闭监听和连接后退出；客户端等待 PID 真正退出。重复 stop 幂等。
- 默认一直常驻，不自动过期。`PTASK_DAEMON_IDLE_MS=<ms>` 可选空闲自动退出（测试/受限环境），计时只在无活动请求时触发。重启会换端口和令牌。
- 异常隔离：命令自身抛错走正常错误输出/退出码；命令调用 `process.exit` 被拦截为本次结果，不结束 worker；未捕获异常会记有界诊断并清理退出，下一次调用自动恢复。

## 4. 透明 CLI 行为

普通调用 `ptask <args>`：

1. launcher 只解析是否绕过：`PTASK_DAEMON=0|false|off|no`、`help/--help`、`--version`、`schema`、`daemon ...`、`detail serve` 在本进程直接处理；其余自动 `ensureDaemon` 后发送 `exec`。
2. worker 收到 `{argv,cwd,env}`，串行执行并返回 `{exitCode,stdout,stderr,elapsedMs,pid}`；launcher 原样写回 stdout/stderr 并设置退出码。
3. 因此 `--json` stdout 仍恰好一个 JSON，诊断/错误保真到 stderr，退出码（如 NOT_FOUND=3）不变；相对路径参数、`--root`、`--config`、`PTASK_ROOT`、`PTASK_ACTOR`、工具相关环境按每条请求生效，不串到下一条。
4. `PTASK_DAEMON_DIR` 隔离整个运行目录，便于测试、CI、多份同版本源码并行开发；不同版本正常升级无需手工清目录。
5. 启动守护失败（权限、超时等）时普通命令**自动回退在当前 launcher 进程直跑**，控制台保持原行为；`PTASK_DAEMON_DEBUG=1` 可把守护诊断写到 stderr。请求已发出后若连接中断，不自动重试，避免重复写入；报告 `DAEMON_CLOSED/DAEMON_TIMEOUT` 等，下一次调用会恢复。

## 5. 常驻批量：`ptask daemon run`（0.4.x 历史用法，0.5.0 已移除该子命令）

这是严格消除逐条进程启动的推荐方式。一个 client 进程从 stdin 读取 JSONL，每条复用同一条到常驻 worker 的连接；每完成一条立即向 stdout 写一行 NDJSON。

输入每行二选一：

```jsonl
["task","list","--limit","5","--json"]
{"id":"make-task","argv":["create","--title","批量创建","--json"],"cwd":"subproject","env":{"PTASK_ACTOR":"codex:zhangsan","DSH_HOME":null}}
```

- 数组：直接是 argv；cwd 为批量 launcher 的当前目录；env 为 launcher 环境。
- 对象：`argv` 必需（非空字符串数组）；`cwd` 相对路径按 launcher cwd 解析；`env` 仅覆盖该行，值为字符串则设置，`null` 删除继承的键；`id` 可选并原样回显，否则为从 1 开始的输入行序号。
- 每个合法输入行对应一行输出：

```json
{"id":"make-task","ok":true,"exitCode":0,"stdout":"{\"ok\":true,...}\n","stderr":"","elapsedMs":176.2,"pid":20640}
```

- `stdout/stderr` 是字符串，保留被执行命令的原始输出与错误；`exitCode` 是该命令的结果，非零不会终止后续行。只要所有帧是合法协议输入，批量 client 总退出码为 **0**（即使其中某行命令返回 3）。
- 非法 JSON 返回 `code=INVALID_JSON`；空 argv/错误类型返回 `INVALID_REQUEST`，`ok:false,exitCode:2` 且不发送给 worker。出现无效帧时整批 client 最终退出码为 2，但已排队合法行仍完成并输出。
- 传输错误返回 `ok:false` 对应错误码并把整批退出码置 1。
- 命令仍在 worker 中按连接顺序串行执行，因此批量写入有序、无竞态；输出的 `pid` 恒为常驻 worker PID，`daemon status.requests` 增加量等于实际下发命令数。

PowerShell 示例：

```powershell
$cmds = @(
  '["whoami","--json"]'
  '["task","list","--limit","5","--json"]'
)
$cmds -join "`n" | ptask daemon run | ForEach-Object { $_ | ConvertFrom-Json }
```

Python/Node 等其他工具可通过子进程 stdin 写 JSONL、逐行读 NDJSON，或在自己的持久进程内直接使用同样的本地协议；不存在 MCP/DSH 依赖。

## 6. 管理与环境变量（0.4.x 历史用法，0.5.0 已移除 `daemon` 子命令）

```powershell
ptask daemon status --json    # running/pid/version/protocol/startedAt/uptimeMs/port/requests/completed/failed/active/queued/avgMs/lastMs/idleMs/runtimeDir/compatible
ptask daemon start --json     # started:true|false；已有兼容进程则复用
ptask daemon restart --json   # previousStopped + 新 PID/端口/令牌
ptask daemon stop --json      # stopped/running/pid/runtimeDir；幂等
ptask daemon --help
```

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `PTASK_DAEMON` | 启用 | `0/false/off/no/disabled` 禁用透明代理，当前调用直接本地执行 |
| `PTASK_DAEMON_DIR` | `~/.config/ptask/daemon` | 运行状态/锁/错误日志目录；测试与多安装隔离 |
| `PTASK_DAEMON_IDLE_MS` | `0` | 正数时空闲该毫秒后自动退出；默认永久常驻 |
| `PTASK_DAEMON_STARTUP_TIMEOUT_MS` | `10000` | 首次启动等待就绪上限 |
| `PTASK_DAEMON_REQUEST_TIMEOUT_MS` | `0` | 单请求超时（0=不限制；批量为每条请求计时） |
| `PTASK_DAEMON_DEBUG` | 未设置 | `1` 时 launcher 把守护回退/连接诊断写 stderr |

`daemon status/start` 等管理命令由轻薄 launcher 本地处理，不递归代理。`detail serve` 始终直接运行；DSH 只读详情服务与 CLI worker 是两个独立进程，升级只读网页仍需重启详情服务，与守护无关。

## 7. 实测性能（本机真实项目，4.5.0）

环境：Windows、自带 Node v24.22.3、真实 `dsh-project-task` 台账（约63任务，含历史）；同一时段先测直接 `PTASK_DAEMON=0`，再测已预热常驻 worker 的普通薄 CLI；每次用新子进程复现真实 shell 调用，计时包含客户端启动/等待/输出。

| 命令 | 直跑每条平均（范围） | 常驻薄 CLI 每条平均（范围） | 提升 |
|---|---|---|---|
| `whoami --json`（12次） | 366.3ms（357.0–398.2） | 258.3ms（246.9–290.6） | 1.42×，省约108ms/条 |
| `task list --limit 5 --json`（8次） | 439.0ms（426.9–473.8） | 322.2ms（316.6–327.2） | 1.36×，省约117ms/条 |
| `show T-0272 --json`（8次） | 439.5ms（429.9–464.4） | 331.4ms（320.3–365.2） | 1.33×，省约108ms/条 |

普通薄 CLI 仍包含一次轻量 Node launcher 启动与 IPC，但不再重复加载/初始化完整 CLI；收益来自消除每次的 Node 启动+模块加载，不会把原本的数据库/业务读取时间变成零。

**批量绑定同一条常驻连接**（`ptask daemon run`，120条 `whoami --json`）：

- 总墙钟 **21.35 秒**，平均 **177.9ms/条**；worker 自报平均 **177.1ms**、中位 **174.8ms**（171.1–203.3ms）。
- 120条响应全部 `ok=true, exitCode=0`，`distinctPids=[20640]`（当时的常驻 worker；最终验证时已重启为另一 PID）。
- 对照同批直跑 `366.3ms × 120 ≈ 43.96秒`，批量约 **2.06×**；比薄 CLI 的258.3ms/条又省掉逐条 launcher 启动（约80ms/条）。
- 由此 N 条独立命令的进程模型从“N 个完整工作进程”变为“1个常驻 worker + 1个批量 client”。单次交互式调用保留薄 launcher 是明确取舍，不把它宣传为“零进程”。

数值是这台机器、该数据集/负载下的实测，不是跨机器 SLA；CPU、磁盘、项目规模、是否首次加载模块都会影响绝对值。

## 8. 验证覆盖与限制

`test/daemon.test.mjs` 6个真实进程集成场景：

1. 首调自动启动且后续 11 条（含2个故意失败）都复用同一 PID；成功 stdout/stderr/退出码保真；环境 `tool=codex↔dsh` 不串；两个项目各自 cwd 列表不串；status 不泄漏令牌。
2. `start` 复用、`restart` 换 PID 旧进程退出、篡改 state 模拟旧版本后自动替换、死亡 PID stale state 恢复、`PTASK_DAEMON=0` 不计入 worker 请求、可选空闲退出清状态。
3. 12 个并发薄 CLI `create` 全部成功、ID 唯一、任务不丢不重、同一 worker `requests=14`。
4. 8 个同时冷启动 `init` 竞争，只选一个 worker，全部请求到达它（`requests=8`）。
5. `daemon run` 逐行返回、PID 全同、相对 cwd/env 覆盖仅本行有效、错误退出码3不终止后续、非法JSON/空argv被隔离；30条热 `whoami` 同连接全成功。
6. 错误令牌返回 `UNAUTHORIZED`，不执行任何工作且后续认证调用继续成功。

限制/注意：

- worker 串行处理请求（有意为 cwd/env/stdout 全局状态提供确定隔离）；一条特别慢的命令会排队后续调用。长驻服务 `detail serve` 不走代理。
- 输出在响应中作为 UTF-8 字符串整体返回（上限 64MiB/帧），适合 CLI 的 JSON/文本；不是为传输二进制大文件设计。`admin import/export` 操作文件自身仍由 worker 执行，路径按请求 cwd 解析。
- 普通启动失败会回退直跑；如果第一次守护进程启动成功后系统休眠/重启，状态变 stale，下次自动拉起。无跨机器/多用户调度，不是分布式队列。
- 同一用户同时安装两份**版本号相同但源码不同**的开发副本时，默认会共享同一运行目录；开发/CI 应各设不同 `PTASK_DAEMON_DIR` 或 `ptask daemon restart`。正式版本升级靠 version/protocol 自动替换。
- 环境快照只存在内存；不要依赖 daemon 进程初始环境，worker 每条请求都会切换为调用者环境。隐藏的调用者密钥不应写入命令行参数或日志，这一点与直跑相同。
- 可用 `PTASK_DAEMON=0` 或 `ptask daemon stop` 完全退出该机制；不修改用户全局 npm/node 安装，也不需要管理员权限。
