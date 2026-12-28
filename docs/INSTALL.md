# 安装与兼容性

> 目标：任何人按同一套步骤安装，出现问题时能在一分钟内定位到「环境不兼容 / 未重启 / 未安装」中的哪一类。

## 1. 环境矩阵

| 载体 | 只读任务视图 | 数据操作（CLI） | 说明 |
|---|---|---|---|
| 桌面应用（`dsh-app://` 壳窗口） | ✅ | ✅ | 走共享 `/api` Fetch 通道 |
| `dsh web`（命令行启动 + 浏览器） | ✅ | ✅ | 走共享 `/api`；也兼容旧的 `webServer` 前缀路由 |
| 纯终端 profile（`tui` / `headless` / `acp`） | ❌ | ✅ | 没有 Web 载体，只读任务视图不出现；用 `ptask` CLI 与技能 |

依赖的 DSH 能力（Host）：

- `connection`（共享 `/api` Fetch 通道，必需）
- `agents`（把 sessionId 解析成会话，必需）
- `workingDirectory`（会话目录，可缺；缺失时回退到会话头 `cwd`）
- `webServer`（仅浏览器 Web 载体；可选，旧路由才用）

## 2. 安装

### 2.1 DSH 页面（Host + Client）

```bash
# GitHub（推荐；DSH 会自动把 dsh.bundle 声明登记进 profile bundles）
dsh plugin --profile <profile> add github:OptimisticGeek/dsh-project-task

# 本地源码（开发期）
dsh plugin --profile <profile> add /absolute/path/to/dsh-project-task
```

不要手工编辑 `dsh.profile.bundles`：`dsh plugin add` 会在 pnpm 安装后按**真实包名**自动登记；
手工编辑正是「装了但没加载 / 名字对不上」这类问题的来源。

装完**完全退出 DSH 再启动**（不是刷新页面，也不是只开新会话）。

### 2.2 CLI

```bash
git clone https://github.com/OptimisticGeek/dsh-project-task.git dsh-project-task
cd dsh-project-task
npm link          # 或 npm i -g .
ptask doctor
```

### 2.3 跨工具技能（推荐）

**安装入口：** 重启并打开 DSH「插件 → 任务」配置区后，在「技能」段查看各目标入口的逐技能状态，对想安装到的项目或工具点「安装 / 同步」。插件安装本身只带来技能源文件，不会自动修改任何技能目录。任务只读页仍不提供安装按钮，也没有首次运行弹窗。面板遇到其他同名目录时不会自动覆盖；只有确认可替换后才点「强制替换」。也可以由 Agent 或终端使用下面的命令检查、安装与移除；两条路径共用相同的 `project-task-board` 与 `boss-communication` 安装逻辑。面板不提供移除，卸载用 CLI。

```bash
# 命令行安装、检查、移除（与配置区共用逻辑）
ptask skill install --targets all
ptask skill install --targets all --skills boss-communication
ptask skill status
ptask skill remove --targets all --skills boss-communication
```

| 目标入口 | 技能链接目录（每个技能各一条） |
|---|---|
| project | `<项目>/.agents/skills/project-task-board`、`<项目>/.agents/skills/boss-communication` |
| claude | `~/.claude/skills/project-task-board`、`~/.claude/skills/boss-communication` |
| codex | `~/.codex/skills/project-task-board`、`~/.codex/skills/boss-communication` |
| workbuddy | `~/.workbuddy/skills/project-task-board`、`~/.workbuddy/skills/boss-communication` |
| zcode | `~/.zcode/skills/project-task-board`、`~/.zcode/skills/boss-communication` |
| trae | `~/.trae/skills/project-task-board`、`~/.trae/skills/boss-communication`（部分版本需在 Settings → Rule & Skills 手动导入） |
| dsh | `~/.dsh/skills/project-task-board`、`~/.dsh/skills/boss-communication` |
| agents | `~/.agents/skills/project-task-board`、`~/.agents/skills/boss-communication` |

`project-task-board` 链接指向插件 `skill/project-task-board/`，`boss-communication` 链接指向插件 `skill/boss-communication/`。安装与重新同步（配置区按钮或 CLI）只创建软链接：Windows 使用目录 junction，其他系统使用目录符号链接。**没有硬链接、复制副本或 `--copy` 回退**；无权限、冲突或单个技能创建失败时按技能明确报告，不阻断同一入口下的另一个技能。`--targets` 选择入口，`--skills`（别名 `--skill`）选择技能，默认处理全部入口与两个技能。`linked` 是正确状态；旧版本遗留的该技能 `copy`／`drift` 副本在下次同步时自动替换为软链接；`foreign` 是非本技能所管内容，在面板中普通「安装 / 同步」不会覆盖，需确认后点「强制替换」，CLI 等价于 `--force`。`skill remove` 只删除解析到本插件对应技能源码目录的 `linked` 链接，不删除 `copy`／`drift`／`foreign`、陌生目录或其他技能。

> 技能版本与包代码版本分别演进：`project-task-board` 当前为 **0.1.0**，`boss-communication` 当前为 **0.1.0**，包代码现为 **0.1.0**（ptask 版本域基线 `v0.1.0`；默认版本格式 `v{x.y.z}`，旧历史基线与旧两段式版本经 `ptask migrate version-v0.1.0` 并入唯一 `v0.1.0`，版本规则见 [VERSIONING.md](VERSIONING.md)）。历史沿革：4.1 详情导航；4.2 自动打开进度/全景层级/状态化结论；4.3 自动回收过期占用、3000/10000ms 无状态刷新、结构化交付要点、目标项目身份修复与 ptask/DSH 解耦；4.4 移除强制分支绑定、任务进入进行中才自动展示右侧实时看板并尊重收起/关闭、进度按状态排序且默认折叠历史已完成；4.5 首次调用自动启动常驻 ptask 守护进程、后续复用同一 PID，`ptask daemon run` 一条连接处理批量命令；4.6 会话标识；4.7 引导式跨会话接管；4.8 在场感知回收/纯读免清扫/daemon 代码指纹自检/进度页「正在做·接下来」与 holder@会话短码/宿主权威存活查询/历史清理与文档同步；4.9 老板指令通道与页面快捷下发/一键授权解除、handoff/create-batch/done 证据封装、阻塞结构化写回与分支审计；历史迭代记录见 [4.1](ITERATIONS.md)、[4.2](ITERATIONS-4.2.md)、[4.3](ITERATIONS-4.3.md)、[4.4](ITERATIONS-4.4.md)、[4.5](ITERATIONS-4.5.md)、[4.9](ITERATIONS-4.9.md) 与 [4.10](ITERATIONS-4.10.md)（历史档案），架构与独立使用见 [常驻守护进程](DAEMON.md) 与 [ptask 独立使用](STANDALONE.md)。当前 0.1.0 同步了版本号规则（`v{x.y.z}`、`v0.1.0` 基线、项目 `versioning` 配置）、创建时预期目标规则（版本创建 `--description` 必填（目标/范围/验收口径）；里程碑创建 `--description` 预期结果与范围 + `--deliverable` 可验收预期交付物必填、`--criteria` 验收标准建议填写；交付/发版只对照预期目标写实际结果，版本说明未写时页面与 CLI 先展示预期目标）、里程碑级版本文档与版本说明同步（写作标准 9 条与专用提示词 v1.1 见 [version-notes-prompt.md](templates/version-notes-prompt.md)）、发版定稿归档（不真实发布）以及阻塞时主动请示并给推荐方案与理由的技能规则。软链接立即指向源码，但已运行的工具可能缓存旧规则，需要开启新会话或刷新技能列表才会读取新内容。`project-task-board` 是 ptask 使用范式，`boss-communication` 独立负责结果先行汇报和用选项请示，可单独加载。技能规则只是行为指导；任务详情 URL 由 `ptask detail link` 提供，独立验收状态、权限控制等尚未实现的代码能力不能靠提示词产生。

## 3. 自检

页面控制台（推荐，带浏览器会话）：

```js
fetch('/api/dsh-project-task/health').then(r => r.json()).then(console.log)
```

| 字段 | 含义 |
|---|---|
| `version` | 插件版本，用来确认装到的就是最新代码 |
| `services.agents` | `false` = 该宿主没有 agents 服务，只读任务视图无法解析会话（阻断） |
| `services.workingDirectory` | `false` = 已回退到会话头记录的目录（可用，提示级） |
| `services.webServer` | 仅浏览器 Web 载体为 true |
| `hint` | 非空时就是当前环境的可读原因 |

也可以 `curl http://127.0.0.1:<port>/api/dsh-project-task/health`，但浏览器的 `/api` 通道需要会话 cookie，
命令行大概率返回 **401**——这不是故障，用页面控制台跑即可。

## 4. 升级

```bash
dsh plugin --profile <profile> add github:OptimisticGeek/dsh-project-task@latest
# 或本地目录：重新 git pull 后完全重启 DSH
```

- 桌面壳与浏览器页**都要完全重启**，只刷新页面会继续用旧的客户端 bundle；
- 升级后先看 `health.version` 是否变化，再排查业务问题。

## 5. 卸载

```bash
dsh plugin --profile <profile> remove dsh-project-task
```

数据仍在项目的 `docs/ptask/`，不会被删除。

## 6. 排障：症状 → 原因 → 处理

| 症状 | 原因 | 处理 |
|---|---|---|
| 标签页都没有 | 包没装进该 profile / 没重启 | `dsh plugin add` 后重新启动 |
| 打开标签页，接口 404 且响应为空 | Host 半边没注册接口（旧版本 / 未重启 / 名字不一致） | 跑 `health`；确认 `version` 与包名；重新启动 |
| `NO_PROJECT: workingDirectory 服务不可用` | 3.0.0 及以前对 `workingDirectory` 硬依赖 | 升级到 ≥3.0.1（已回退会话头 `cwd`） |
| 401 | 浏览器 `/api` 通道未带会话 cookie（命令行 curl 的常见情况） | 在页面控制台自检，不要用 curl 判断 |
| `not found` / `未知接口` | Host 与 Client 版本不一致（旧 Host 新 Client） | 统一升级后完全重启 |
| 空表格但无报错 | 新项目还没有任务 | 正常；`ptask create` 或 `task ready` |
| 中文乱码 | PowerShell/终端编码 | Windows：`chcp 65001`；macOS/Linux 终端默认 UTF-8 |
| macOS 上 `env: node\r: No such file or directory` | 检出文件是 CRLF，shebang 带了 `\r` | 仓库已用 `.gitattributes` 统一 LF：重新 clone 或 `git add --renormalize . && git checkout` |

## 7. 跨平台（Windows / macOS / Linux）

| 主题 | Windows | macOS / Linux |
|---|---|---|
| 技能链接 | 目录 junction（软重解析点，无需管理员） | 目录符号链接 `symlink`；创建失败报错，不回退复制 |
| 用户目录 | `%USERPROFILE%` | `$HOME`；代码统一用 `os.homedir()`，不写死盘符 |
| 行尾 | 仓库统一 LF（`.gitattributes`），Windows 检出也不破坏 shebang | 同上 |
| `ptask` 命令 | npm 生成 `.cmd`/`.ps1` shim | npm 生成可执行 shim；直接执行需 `chmod +x bin/ptask.mjs`（git 已记录 100755） |
| 大小写 | 不敏感 | macOS 默认不敏感、Linux 敏感；人员合并按大小写不敏感处理，跨平台一致 |
| 文件锁 | `open(..., 'wx')` + 超时清理 | 相同实现 |

**验证**：CI（`.github/workflows/ci.yml`）在 `ubuntu-latest` / `macos-latest` / `windows-latest` ×
Node 24 上跑 `node --test`（主库使用内置 `node:sqlite`），平台相关的破坏（symlink、路径大小写、行尾）会在 CI 失败，而不是在用户机器上。

## 8. 设计契约（本插件依赖的 DSH 接口）

| 契约 | 位置 | 本插件用法 |
|---|---|---|
| `package.json.dsh.bundle.patch` | `@deepseek-ai/dsh-package-manifest` | `cordis.patch.yml` 插入 Loader 条目，条目名 = 包名 |
| `package.json.dsh.client` | 同上 | `platform: web` + 客户端模块 id = 包名 |
| 客户端 bundle 按**已加载的 Loader 条目**组装 | `@deepseek-ai/dsh-client-modules` | Host 半边的 `apply` 必须成功，否则标签页不会出现 |
| 共享 `/api` Fetch 路由 | `@deepseek-ai/dsh-client-connection` | `ctx.connection.fetch.register({ path: '/api/dsh-project-task/*' })` |
| 可选 Host 服务按请求获取 | Cordis | `agents` / `workingDirectory` 都在请求时 `ctx.get`，缺失时给可读错误或回退 |

> 结论：DSH 的插件契约没有「能力协商」——包只能在运行时发现自己缺什么。因此本插件把所有
> 可选依赖都降级成可读错误/回退，并用 `/health` 暴露真实状态，而不是让用户面对一个裸 404。
