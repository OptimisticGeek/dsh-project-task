# 4.5.0 迭代：ptask 常驻守护进程、透明复用与批量会话

> 对应里程碑 `M-0023`（4.5.0：ptask 常驻守护进程与批量调用复用）· 包版本 **4.5.0** · 2026-12-24
>
> 起点：4.4.0 / `1db4eb7`，全量 **135/135 通过**。用户要求：“为 ptask 建立常驻进程机制：一次触发后进程保持常驻，后续调用复用该进程，避免当前每次调用都启动新进程，也就是 N+1 进程启动。请先评估守护进程方案是否可行；如果可行，就按守护进程实现；如果不可行，就采用 MCP 本地进程方式。”

## 1. 结论

**守护进程方案可行，已采用并交付；不需要退到 MCP 本地进程。**

4.5.0 增加纯 Node、无第三方依赖的 `lib/daemon/`。第一次普通短命令自动启动一个 detached 常驻 worker；之后 `status/create/start/note/done/show/list/...` 由极轻 launcher 转交**同一 PID** 执行，不再重复起完整 CLI 进程、加载 ESM 模块图。对真正批量/循环调用，新增 `ptask daemon run`：**一个 batch client 进程 + 一条常驻连接 + 一个常驻 worker** 处理 N 条 JSONL 命令，逐条返回退出码/stdout/stderr/耗时，消除逐条 launcher 的 N+1。

真实项目实测摘要（完整方法/数据见 [DAEMON.md](DAEMON.md) §7）：

- 普通薄 CLI 单次：`whoami` 366.3→258.3ms（1.42×），`task list --limit 5` 439.0→322.2ms（1.36×），`show` 439.5→331.4ms（1.33×）。
- `daemon run` 批量120条 `whoami`：总墙钟21.35秒、平均177.9ms/条，120条响应的 PID 全部是同一个 worker；相对同命令逐次直跑约2.06×。
- 首次/重启成本只付一次，`daemon restart`（停旧+起新）实测约290ms。当前生产默认运行目录已有一个版本4.5.0的常驻 worker 在服务。

## 2. 可行性评估

| 评估项 | 结论与证据 |
|---|---|
| 当前痛点是否重复启动 | 是。4.4.0以前每条 `ptask whoami --json` 约377ms，而裸 Node 仅约22–27ms；应用模块加载/初始化是大头，N条命令就重复N次 |
| CLI 能否同进程执行 | `main(argv)` 异步可重复调用；只有 `detail serve` 显式 `process.exit`，launcher 强制直跑不代理。worker 还拦截命令内 `process.exit` 为本次退出码并恢复 |
| 全局状态能否按请求隔离 | worker 串行队列执行，每条切 cwd、应用完整调用者 env、捕获 stdout/stderr/exitCode，`finally` 恢复写函数与退出码；测试验证不串项目和工具身份 |
| 后台常驻是否可行 | Node `spawn(detached,stdio:'ignore',windowsHide).unref()`；已有项目 detached 详情服务先例，Windows 在本机实测父进程退出后 worker 存活并被后续调用复用 |
| 多调用同时首次启动 | 运行目录排他锁选举一个赢家，其他等待 state 发布；8个并发冷启动 `init` 实测全部到达同一 worker `requests=8` |
| 通信/安全 | `127.0.0.1` 临时端口 + 每实例256位随机令牌 + 定长时序安全比较；状态文件用户私有并原子写；请求/响应 NDJSON 有帧上限；错误令牌被拒且不执行 |
| 是否选 MCP | 不选。MCP 仅覆盖支持它的宿主且需要配置/映射；本地 daemon 对任意 shell、脚本、AI 工具透明，且提供直接批量协议，更通用、依赖更少 |

**必须透明的架构边界**：新 shell 每次执行 `ptask ...` 仍必然有一个小型 launcher 进程，无法在操作系统层「零进程」跳进已有 worker。我们消除的是每次重复的完整工作进程/模块加载，并严格用 `daemon run` 解决批量场景的逐条进程启动；不把单次薄 CLI 宣传为零进程。

## 3. 交付实现

### 3.1 轻量 launcher 与透明 CLI（`bin/ptask.mjs`、`lib/daemon/client.mjs`）

- `bin` 只用内置模块加载 `client.mjs`；短命令自动 `ensureDaemon()` 后发送 `{argv,cwd,env}`，把返回 stdout/stderr/exitCode 原样交付 shell。仅帮助/版本/schema/daemon管理/`detail serve`或禁用回退才动态加载完整 CLI。
- 首次启动：无状态→获取 `start.lock`→detached 启动 `worker.mjs`→轮询认证 info 就绪→执行首条请求；并行启动者等待同一赢家，不重复拉进程。已修的竞态：检查无状态时绝不删除 state，因为另一起动者可能刚原子发布它。
- 版本/协议不匹配自动认证 shutdown 旧 worker 并起新版；死亡 PID 的 stale state 自动清理重建。启动失败普通命令静默回退当前 launcher 本地直跑（`PTASK_DAEMON_DEBUG=1` 才输出诊断）；请求已发出后的断连不自动重试，避免重复写入。
- 管理命令：`ptask daemon status|start|restart|stop [--json]`、`ptask daemon run`、`ptask daemon --help`。JSON 状态含 running/pid/version/protocol/uptime/port/requests/completed/failed/active/queued/avgMs/lastMs/idleMs/runtimeDir/compatible；不输出令牌。

### 3.2 常驻 worker（`lib/daemon/worker.mjs`、`protocol.mjs`）

- 默认用户运行目录 `~/.config/ptask/daemon`；state 原子写、模式0600尽力 chmod；`PTASK_DAEMON_DIR` 隔离。监听127.0.0.1随机端口，token `randomBytes(32).hex` 仅在本实例内存/state。
- 请求顺序进入 promise 队列；每条请求：校验帧/令牌→记录请求数→切换 cwd/env→拦截 stdout/stderr/exitCode/process.exit→调用 `main(argv)`→恢复写函数与退出码→返回 `{type:'result',id,exitCode,stdout,stderr,elapsedMs,pid,daemonError?}`。
- 命令抛错由 `reportError` 生成正常 JSON/文本错误并设置退出码，worker 继续；未知内部异常封装为失败结果，不退出服务。空闲可配置 TTL（默认永久）。`shutdown` 先回复，待已排队工作结束，移除自己的 state 后退出；未认证的猜测 PID 不会被杀。
- `PTASK_DAEMON=0|false|off|no|disabled` 绕过；`PTASK_DAEMON_IDLE_MS`、`PTASK_DAEMON_STARTUP_TIMEOUT_MS`、`PTASK_DAEMON_REQUEST_TIMEOUT_MS` 可调。版本4.5.0已写入 package、npm files 包含 `lib/daemon/*.mjs`。

### 3.3 常驻批量会话（`ptask daemon run`）

- 一个 client 进程从 stdin 持续读 JSONL，通过单条连接把请求送入 worker；响应逐行 NDJSON 写 stdout。输入是 argv 数组或 `{id?,argv,cwd?,env?}`；env 的字符串覆盖/ null 删除仅对该行有效，相对 cwd 按 launcher 解析。
- 输出 `{id,ok,exitCode,stdout,stderr,elapsedMs,pid}`保留每条命令错误码；命令失败不终止后续。合法批处理整体退出0；非法 JSON 或错误形状返回 `INVALID_JSON/INVALID_REQUEST`、逐行失败且整体退出2，不把坏帧送 worker；传输错误整体退出1。
- 实测30条热 `whoami` 及120条生产基准全同 PID；批量写命令仍经同一串行队列与现有 SQLite/业务校验，不绕过任何台账规则。

### 3.4 帮助、技能、文档与测试隔离

- CLI schema/`help --all` 已收录 daemon 子命令；README/HELP/INSTALL/STANDALONE/技能 `project-task-board` 与任务模式提示词加入常驻说明、批量建议及禁逐任务 N+1 规则。
- 旧测试 helper默认 `PTASK_DAEMON=0`，防止普通单测在 `TEST_HOME` 遗留 detached worker；新增 `test/daemon.test.mjs` 显式启用隔离守护目录并在 finally `daemon stop`。修复了 `person.test.mjs` 一个不走 helper 的 spawn 未禁用 daemon 的遗漏，并清理了它产生的测试 worker；最终生产进程清单只保留默认运行目录下的真实 worker。

## 4. 真实性能对比

环境：Windows、bundled Node v24.22.3、真实 `dsh-project-task`（59～63任务/历史）、4.5.0；同机同时段，直接模式设 `PTASK_DAEMON=0`，常驻模式为预热后的薄 CLI；每条都用新子进程测端到端墙钟（含客户端启动、IPC、输出）。

| 命令 | 直跑平均（最小–最大） | 常驻薄 CLI 平均（最小–最大） | 平均节省/加速 |
|---|---|---|---|
| `whoami --json` ×12 | 366.3ms（357.0–398.2） | 258.3ms（246.9–290.6） | 108.0ms / 1.42× |
| `task list --limit 5 --json` ×8 | 439.0ms（426.9–473.8） | 322.2ms（316.6–327.2） | 116.8ms / 1.36× |
| `show T-0272 --json` ×8 | 439.5ms（429.9–464.4） | 331.4ms（320.3–365.2） | 108.1ms / 1.33× |

批量 `daemon run`：120条 `whoami --json` 单次启动一批，总墙钟21348.1ms（177.9ms/条），worker自报平均177.1ms、中位174.8ms、范围171.1–203.3ms；120条全部成功，PID集合只含20640。对照直跑约43.96秒（同命令均值×120），约2.06×；相对薄 CLI 258.3ms再省约80ms/条的逐条 launcher/IPC 成本。

说明：原始测量产物是本次开发临时文件 `.tmp/daemon-bench-final.json`，不提交；可复现步骤/指标已固化到 [DAEMON.md](DAEMON.md) §7 与 `test/daemon.test.mjs` 的资源/统计断言（不把易波动的毫秒阈值当硬性单元测试，只设宽松上限与同PID/请求计数事实）。生产 worker 在基准后显式 restart：pid20640→22640，版本4.5.0；最终台账写回通过默认 daemon 执行，status 的 requests 会相应递增。

## 5. 验证矩阵

| 验证 | 结果 |
|---|---|
| 全量 `node --test` | **141 tests / 141 pass / 0 fail**（最终复跑约22.9秒；旧135+守护6） |
| 自动启动与透明复用 | `daemon.test` 场景1：首调启动；11条请求同一PID，成功stdout无泄漏、NOT_FOUND JSON/文本退出3 stderr保真、环境codex↔dsh不串、A/B项目列表隔离、token不在输出、failed=2仍常驻 |
| 控制/升级/恢复 | 场景2：start复用；restart换PID旧退出；state篡改旧version自动替换；死亡PID stale state自动恢复；`PTASK_DAEMON=0`不进入worker请求；320ms空闲TTL退出并清state |
| 并发写 | 场景3：12个独立薄CLI同时create全部成功、唯一ID、12条无丢失、同一PID requests=14 completed=14 failed=0 |
| 并发冷启动 | 场景4：8个同时`init`，全部到达唯一elected worker requests=8，无重复daemon |
| 常驻批量 | 场景5：8种输入同一PID；逐行env覆盖/恢复、cwd A/B隔离、NOT_FOUND退出3独立、非法JSON/空argv不送worker；30条热命令全成功 |
| 安全 | 场景6：错误token UNAUTHORIZED且requests仍0；随后正确token成功；status/响应无token；state仅用户私有 |
| 原有回归 | 旧 CLI/schema/standalone/retired/project-leader-mode/组织进度/浏览器详情等全部包含在141全量通过；普通测试默认直跑不依赖daemon |
| 真实生产 | `ptask daemon start --json`启动版本4.5.0；真实命令走同一worker150条请求 completed150 failed0；显式restart墙钟290ms，最终worker pid22640在默认用户运行目录常驻，state token长度64未输出 |
| 代码卫生 | `node --check` daemon/bin模块；`git diff --check` exit0 |

## 6. 缺陷与优化台账

| 编号 | 发现 | 处理/验证 |
|---|---|---|
| D-01 | 每条CLI重复启动完整Node/加载/关闭SQLite，循环N条即有N次冷启动 | 常驻worker复用已加载模块；薄CLI+批量模式；真实基准见§4 |
| D-02 | 并发首次调用若无互斥会各起worker/覆盖state | `start.lock`排他选举+等待者探测；8路冷启动测试 |
| D-03 | 初版在“读不到state”时清理state，可能删掉并发赢家刚发布的新state | 移除该清理；仅明确stale/不兼容时处理；冷启动竞争实测通过 |
| D-04 | 初版shutdown回复后立刻destroy所有socket可能丢最后一帧；排队的批量响应也可能被关掉 | 保留shutdown请求socket并`end()`优雅flush；队列排空延迟清理；stop/restart及批量响应测试通过 |
| D-05 | 测试helper若默认启用daemon会在临时HOME遗留detached worker，person.test自建spawn漏禁用 | testEnv/detail-helpers/standalone/person均隔离；守护测试finally stop；清理旧测试pid后核对仅生产worker存活 |
| D-06 | 简单逐任务`task get` N+1脚本审计很慢 | 既有单次timeline/SQL建议；现可`daemon run`一条常驻连接批量，单命令热任务约177ms、无逐条launcher |
| O-01 | 透明单次调用仍保留轻量launcher | 明确文档；无法从新shell零进程进入已有进程，严格批量场景用`daemon run`一个client进程 |
| O-02 | worker串行执行，长命令延迟后续 | 为保证全局cwd/env及stdout隔离确定性而选；`detail serve`等长驻直跑；后续如需要可评估worker_threads/只读并行池，不属于本版契约 |

## 7. 边界与使用建议

- 单条交互命令直接照常 `ptask ...`；首次慢一点启动worker，之后同版本自动复用，不需要agent每次手工start/stop。
- 批量/循环（尤其agent做历史审计、批量取任务）优先一次聚合查询；确需N条独立命令用 `ptask daemon run`。不要对N个任务逐条起 `ptask task get` 子进程。
- `ptask daemon status --json` 检查当前PID/版本/请求数/平均耗时；升级包版本后首次调用自动替换旧worker；开发同版本多副本请设不同 `PTASK_DAEMON_DIR`。
- `PTASK_DAEMON=0` 可随时直跑；`ptask daemon stop` 可停止。daemon 与只读详情服务独立，升级静态页面仍需重启详情服务。
- 完整契约、协议、安全、JSONL示例、性能与限制见 [常驻守护进程](DAEMON.md)。实现代码/守护集成测试提交 `0678201`；本迭代说明、版本和各类索引同步随交付文档提交。
