# ptask 独立使用与 DSH 任务模式解耦

> 适用版本 **0.1.0**（版本域基线 `v0.1.0`）。一句话：**ptask 是独立的项目任务台账 CLI；DSH 任务模式是消费这本台账的可选上层体验，不是 ptask 的运行前提。**

## 1. 分层边界

| 层 | 组件 | 是否需要 DSH | 说明 |
|---|---|---|---|
| **核心台账（独立）** | `bin/ptask.mjs`、`lib/daemon/` 本机常驻守护、`lib/cli/` 核心命令、`lib/service.js`、SQLite 存储、身份、依赖/版本/里程碑、备份导入导出、本机只读详情与进度网页 | 否 | 只需要 Node.js ≥ 24；不导入插件 Host/Client、不要求任何 DSH 环境变量或任务模式预设（仅在没有任何显式/git 身份时，才把 `DSH_SESSION_ID` 当可选兜底）。任何能执行 shell 的 AI 工具/终端都能用；首次常用命令自动启动纯 Node 本机守护进程，后续复用 |
| **普通只读网页** | `ptask detail link`、`ptask progress link`、本机 `127.0.0.1` 服务 | 否 | 返回普通 HTTP 地址，可用 Edge/Chrome/Firefox 等任何浏览器查看；不依赖 DSH 右侧栏 |
| **可选 DSH 呈现** | `index.js` Host 插件、`client.js` 任务页、Host `/progress-watch` 观察接口与右侧自动展示 | 是 | 在 DSH 中把同一台账显示为任务页/右侧项目进度（任务进入进行中时自动置前，尊重用户收起/关闭）；不改变其他环境的核心行为 |
| **可选 DSH 任务模式** | `presets/task-mode`、`cordis.patch.yml` 负责人提示词、授权档位 `ptask policy`、SuperAgent/worktree 登记 | 是 | 仅 DSH 使用。CLI 对其命令采用**按需动态加载**；执行 `status/create/start/note/done/archive/...` 时不会加载这些模块，更不会要求 DSH 运行 |

核心使用不需要理解或安装后半张表的任何能力。把 ptask 配成其他 AI 工具的 shell 命令，或在项目规则里告诉它运行 `ptask ...` 即可。

## 2. 在其他 AI 工具中安装与使用

环境要求：Node.js ≥ 24（内置 `node:sqlite`），无需任何 npm 依赖、无需 DSH、无需 MCP 或任务模式。

```powershell
# 在插件仓库根目录，安装/链接全局 ptask 命令（也可由各工具直接调用 bin/ptask.mjs）
npm install -g .
ptask --version

# 或完全不安装，用任意 Node 24 直接调用：
node C:\path\to\dsh-project-task\bin\ptask.mjs --help

# 在目标项目里初始化并开始使用（与具体 AI 工具无关）
ptask --root C:\work\my-project init
ptask --root C:\work\my-project version create v0.1.0 --name "首个版本" --description "目标/范围/验收口径" --activate
ptask --root C:\work\my-project milestone create "核心功能" --version v0.1.0 --description "预期结果与范围" --deliverable "可验收的预期交付物"
ptask --root C:\work\my-project create --title "实现导出分页" --priority P1 --milestone "核心功能"
# 需求池（default，不归属任何版本）：临时想法/需求/创意不指定里程碑即进需求池，不计入版本进度/版本清空
ptask --root C:\work\my-project create --title "压缩导出结果" --priority P2
# 版本迭代时从需求池选择性认领：移入当前版本里程碑并推进
ptask --root C:\work\my-project update T-0002 --milestone "核心功能"
ptask --root C:\work\my-project ready --limit 3
ptask --root C:\work\my-project start T-0001
ptask --root C:\work\my-project note progress T-0001 "已完成后端分页参数，正在验证边界用例"
ptask --root C:\work\my-project done T-0001 --version v0.1.0 --evidence "分页边界用例 18/18 通过；文档已更新。"
# 版本文档按里程碑编写：正文多行建议用草稿文件配合 --file <路径>；--text 需传入真实换行
ptask --root C:\work\my-project version note v0.1.0 --milestone M-0002 --title "导出分页" --text "## 关键变更
- 导出支持分页
## 验证
- 分页边界用例通过"
```

版本域默认命名 `v{x.y.z}`：**版本号必须由用户确认，禁止自动编号/自动创建版本**：先运行 `ptask version suggest` 获取带理由的候选，用提问工具让用户选择后再以显式编码执行 `version create <已确认的版本号>`（省略编码报 `INVALID`）；可在项目 `docs/ptask/config.json` 的 `versioning` 节点自定义格式。**创建即写清预期目标**：`version create` 的 `--description` 必填（目标（一句话价值）/ 范围 / 验收口径），作为版本说明的预期目标；`milestone create` 的 `--description`（预期结果与范围）+ `--deliverable`（可验收的预期交付物）必填，`--criteria`（验收标准）建议填写、缺失只软警告，三者是里程碑版本文档的预期目标。版本说明未写时 `ptask version notes` 先展示版本预期目标，并提示交付后对照预期目标写实际结果。版本文档按里程碑编写：`version note` 把版本文档写到 `docs/versions/${version}_M-xxxx.md`（里程碑须归属该版本；任务不再写版本说明）并默认同步刷新版本说明 `docs/versions/${version}.md`，`version notes/compile/release` 用于查看、汇总定稿与发版归档（归档里程碑文档到 `docs/versions/archive/${version}/`，不执行 npm publish）；里程碑文档与版本说明只对照预期目标写实际结果，不重新定义目标。无版本归属的 `default` 里程碑显示名为「需求池」（内部编码 `default` 不变、`versionCode=null` 不归属任何版本、永远不可删除）：临时想法、临时需求或创意用 `ptask create --title "..."` 放入需求池（不指定里程碑），需求池条目不纳入版本进度/版本清空；版本迭代时从需求池**选择性认领**——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作可直接挂当前版本里程碑。`done --version` 仍是任务完成证据的交付版本（或真实提交哈希），与版本域互相独立。详见 [版本规则与版本说明](VERSIONING.md) 与 [版本说明生成提示词](templates/version-notes-prompt.md)。

给其他 AI 工具的简短接入说明可以只有：

> 项目事实保存在全局 SQLite，用 `ptask` 命令读取和写回。`ptask status`、`ptask ready`、`ptask show <id>`、`ptask start <id>`、`ptask note progress <id> "..."`、`ptask done <id> --evidence "..." --version <版本>`。追踪范围用 `version`/`milestone` 可选命令；临时想法/需求/创意用 `ptask create --title "..."` 放需求池（`default`，不归属任何版本、不计入版本进度/版本清空），版本迭代时用 `ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 选择性认领进当前版本里程碑并推进；版本文档在里程碑交付/验收时用 `ptask version note <版本> --milestone <M-xxxx>` 写里程碑版本文档 `docs/versions/<版本>_M-xxxx.md`（任务不写版本说明，默认同步版本说明 `docs/versions/<版本>.md`）。任何命令均可加 `--root <项目目录>`；身份和归属按目标项目确定。

### 工具身份与调用目录

- **身份属于目标项目，不属于调用工具所在的仓库。** `--root <项目>` 在任何目录调用都读取目标项目的 git 配置/全局 git 配置；不会因为调用者正好在另一个仓库（例如另一个业务仓库）里而改变创建者/负责人。
- 优先级：`--by` 显式身份 > `PTASK_ACTOR`（推荐其他代理设为 `<工具>:<名称>`，如 `codex:zhangsan`）> 配置的用户名 > 目标 git `user.name` > `cli-<系统用户>`。`PTASK_ACTOR` 只作为身份文本，不需要 DSH。
- **全局 gitconfig 与提交作者只有大小写差异不会被拒。** 人员比较忽略大小写，显示保留项目的规范写法。
- **当前目标仓库或全局 git 配置里的 user.name 是合法执行者**，即使该名字还未出现在历史提交作者中（新贡献者第一次开工不必先提交代码）。历史作者、配置用户名、当前 git 身份都可被指派；完全陌生的 `--holder GhostPerson` 仍被拒绝。
- **建单只校验显式 `--holder`**，创建者记录当前身份，不要求创建者已经是 git 作者。

### 在其他工具中查看进度/详情

```powershell
ptask --root C:\work\my-project progress link --markdown
# [my-project · 项目进度](http://127.0.0.1:41739/progress?id=<项目标识>)

ptask --root C:\work\my-project detail link T-0001 --markdown
```

输出的是普通本机 HTTP 地址，复制到任何浏览器即可；进度页可见时每 3 秒、后台每 10 秒刷新。其他工具若支持内嵌浏览器/Markdown 链接，也可直接呈现该 URL。只有 DSH 的可选客户端才提供“任务模式推进时自动在右侧栏打开进度”的集成。

### 常驻守护进程：其他工具同样自动受益（4.5.0）

守护进程完全属于独立核心，不依赖 DSH、Electron 或任务模式。第一次调用普通短命令时，轻量 launcher 会按当前用户启动一个 detached Node worker；之后的 `status/create/note/done/show/list/...` 都转发到**同一个常驻 PID**，不再重新加载全部 CLI 模块。它监听 `127.0.0.1` 随机端口，只接受每实例随机令牌认证的本机请求；默认一直常驻。

```powershell
ptask daemon status --json      # PID/版本/端口/请求数/队列/平均耗时
ptask daemon restart --json     # 新版本或隔离调试时可显式重启
ptask daemon stop --json        # 清理常驻进程与运行状态

# 在一个 Python/Node/PowerShell 自动化里，循环不要再逐条启动 ptask CLI。
# 用一条常驻连接把 JSONL 命令送进去，逐行收 NDJSON 结果：
@'
["whoami","--json"]
["task","list","--limit","5","--json"]
{"id":"b-plan","argv":["create","--title","批量任务","--json"],"cwd":"C:\\work\\other-project","env":{"PTASK_ACTOR":"codex:zhangsan"}}
'@ | ptask daemon run
```

`daemon run` 只启动一个 client 进程、维持一条连接到常驻 worker，因此是真正的 **N 条命令 → 1 个常驻工作进程 + 1 个批量 client**，后续每条命令不再产生任何新进程。普通交互式 `ptask ...` 的单次调用仍会有很小的 Node launcher 进程，但重工作不再重复启动；两者取舍、协议、环境变量、安全与真实性能见 [常驻守护进程架构与使用](DAEMON.md)。也可用 `PTASK_DAEMON=0` 完全绕过守护直跑；若守护启动失败，普通命令自动回退本地直跑。升级时版本/协议不匹配会自动停止旧 worker 并启动新版。

## 3. DSH 专属能力（独立 ptask 不依赖）

| 能力 | 入口 | 在非 DSH 环境中的行为 |
|---|---|---|
| 任务模式预设、负责人提示词、档位运行限制 | DSH 新建会话选「任务模式」/ 插件设置 | 不可用也不必要；ptask 核心命令正常工作 |
| `ptask policy ...` | 仅需 DSH 任务模式授权管理时显式调用 | 模块按需加载，命令仍可读写策略文件；核心命令不加载它 |
| `ptask worktree ...`、`ptask superagent ...` | DSH Agent 执行真实 git 后登记事实 | 可选适配，不参与普通 ptask 生命周期；不执行任何 git |
| 任务开始时自动展示右侧「项目进度」/ 任务页 UI | DSH 插件 Client + Host | 不加载也不要求；改用 `progress link`/`detail link` 的普通浏览器页面 |

`ptask --help` 默认只列通用核心；`ptask help --all` 才列出可选 DSH 适配命令并明确标注，不会让非 DSH 用户误以为必须安装 DSH。

## 4. 实测

`test/standalone-cli.test.mjs` 使用**脱离 DSH 的最小环境**启动真实 CLI：只保留 Node 与操作系统必要变量，另加 `CODEX_HOME`、`CLAUDE_CODE_ENTRYPOINT` 模拟其他 AI 工具，显式断言环境中没有 `DSH_*`、`ELECTRON_RUN_AS_NODE`。该用例固定 `PTASK_DAEMON=0` 验证脱离守护时的本地直跑；守护路径由 `test/daemon.test.mjs` 在独立临时 HOME/运行目录中验证同样只依赖 Node 内置模块。最小环境中完整执行：

`init → whoami → create → start → note progress → note decision → done → ready → show --full → admin archive → 再建任务 → progress link → HTTP /api/health、/api/progress、/progress 页面`，全部成功；默认帮助不含 DSH/任务模式/SuperAgent/worktree 字样；可选 `policy show` 显式调用仍可用。详见[4.3.0 迭代说明](ITERATIONS-4.3.md)。
