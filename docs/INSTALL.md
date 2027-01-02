# 安装与兼容性

> 目标：任何人按同一套步骤安装，出现问题时能在一分钟内定位到「环境不兼容 / 未重启 / 未安装」中的哪一类。

## 1. 环境矩阵

| 载体 | 只读进度/详情视图 | 数据操作（CLI） | 说明 |
|---|---|---|---|
| 桌面应用（`dsh-app://` 壳窗口） | ✅ | ✅ | 走共享 `/api` Fetch 通道 |
| `dsh web`（命令行启动 + 浏览器） | ✅ | ✅ | 走共享 `/api`；也兼容旧的 `webServer` 前缀路由 |
| 纯终端 profile（`tui` / `headless` / `acp`） | ❌ | ✅ | 没有 Web 载体，只读进度/详情视图不出现；用 `ptask` CLI 与技能 |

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

### 2.3 skill 安装

0.5.0 的旧 skills 保持退场；新方案只提供 1 个薄 skill `ptask-workflow`：

```bash
ptask-migrate skills install
```

默认以链接安装到当前项目 `.agents/skills/ptask-workflow`：优先目录符号链接；Windows 未开启开发者模式或非管理员时无法创建真正的符号链接（会报 EPERM），程序会先说明并回退为 NTFS 目录联接（junction）——两者都是指向插件源码的目录链接，不复制、不硬链接，改源码立即生效；幂等。已有同名副本、旧版本或指向其他位置的链接会覆盖更新为指向插件源码的链接。

也可在 DSH 插件设置页独立「技能」标签页点击「技能一键安装 / 更新」：按固定常用 agent 目录清单逐个检测（Claude Code、Codex、Cursor、Windsurf、Kiro、Junie、Qoder、Qoder CN、CodeBuddy、Kilo Code、OpenClaw、Pi、Factory、WorkBuddy、ZCode、Kimi Code、Trae、DSH、通用 agents 目录；不遍历用户目录，未安装的 agent 不显示），一键安装/更新到当前项目和全部已安装目标；当前项目目标仅在所选项目已初始化且 `.agents/skills` 存在时显示。每个目标显示状态：未安装、已安装（链接）、版本不一致（需更新/覆盖）、副本（非链接，需转换）、链接指向别处（需重链）。结果按「未安装 / 已安装」折叠分组：已安装且 `SKILL.md` 版本与当前 skill 版本一致、链接指向插件源码的项归入「已安装」，其余需要处理的项归入「未安装」；默认有未安装项时展开「未安装」、折叠「已安装」，全部已安装时反之。卡片中的「复制 Skill 命令」复制一句话提示词，让当前 agent 把插件 `skills/` 下每个 skill 子目录以目录软链接安装到其用户级 skills 目录，替换同名旧链接、跳过同名非目录文件，不改源目录、不删其他 skill，完成后确认各 `SKILL.md` 可读并告知安装路径。已有副本/旧版本/他处链接会被覆盖为指向插件源码的链接，同名非目录文件跳过不删除。

旧 `ptask skill` 与旧 `/skills` 接口仍保持移除；新设置页卡片使用 `/settings/skills` 路由。`ptask doctor --repair` 可安全清理仍指向旧技能目录的链接。MCP 已移除，无需 MCP 配置；外部 agent 需能执行 `ptask` CLI 并能发现该项目 skill（DSH 已确认扫描项目 `.agents/skills`；其他宿主按各自 skill/规则机制接入）。

### 2.4 让 skill 在任意会话自动触发（DSH）

DSH 的 skill 是**按需加载**的：会话开始只把 skill 目录（名称 + description）放进上下文，是否调用 `skill` 工具由模型判断；`/名字` 是用户显式调用。所以“装到任意项目”不等于“每个会话都会用”。要让 `ptask-workflow` 在任意项目、任意新会话稳定触发，分两层做：

1. **用户级安装 skill**（一次，所有项目可见）：`ptask-migrate skills install` / 设置页「技能」标签页会检测并链接到 `~/.dsh/skills/ptask-workflow` 与 `~/.agents/skills/ptask-workflow`（已安装的 DSH 目标会在列表里）；也可在任意项目安装到 `<项目>/.agents/skills` 随项目走。
2. **用户全局指令**（关键）：DSH 每个会话首请求都会自动加载 `$DSH_HOME/AGENTS.md`（本机 `C:\Users\<你>\.dsh\AGENTS.md`），其次 `<agentsHome>/AGENTS.md`（`~/.agents/AGENTS.md`），再加载项目 `AGENTS.md` 链。把下面的触发规则写进用户全局 `AGENTS.md`（一次），即可跨项目生效：

```markdown
- 只要会话涉及开发、改代码、修 bug、任务/待办管理、进度/版本/里程碑/验收：开始动手前先用 skill 工具加载 `ptask-workflow` 并按其规则执行。
- 按 `ptask-workflow`：先运行 `ptask status` 查台账；若当前目录还不是 ptask 项目，先询问用户是否初始化（`ptask-migrate init`）再创建/领取任务；未建任务不要直接开始开发。
- 仅在问答/闲聊/纯只读查看等不产生任务工作的场景不必加载。
```

也可在项目 `AGENTS.md` 写同样的 2–3 行（随仓库分享，团队/CI 一致）；单个会话里可输入 `/ptask-workflow` 显式注入。没有用户全局指令时，即使 skill 已全局安装，模型仍可能只根据目录摘要选择不加载，任务就可能没有创建——这不是安装失败，而是缺少触发规则。

验证方法：在任意**新**项目目录开一个新会话，问「帮我实现 X」；若会话先加载 `ptask-workflow` 并运行 `ptask status` / 询问是否 `ptask-migrate init`，说明全局指令已生效。

## 3. 自检

页面控制台（推荐，带浏览器会话）：

```js
fetch('/api/dsh-project-task/health').then(r => r.json()).then(console.log)
```

| 字段 | 含义 |
|---|---|
| `version` | 插件版本，用来确认装到的就是最新代码 |
| `services.agents` | `false` = 该宿主没有 agents 服务，只读进度/详情视图无法解析会话（阻断） |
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
| 空表格但无报错 | 新项目还没有任务 | 正常；`ptask task create --title "..."` 建单后用 `ptask task list --ready` 查看 |
| 中文乱码 | PowerShell/终端编码 | Windows：`chcp 65001`；macOS/Linux 终端默认 UTF-8 |
| macOS 上 `env: node\r: No such file or directory` | 检出文件是 CRLF，shebang 带了 `\r` | 仓库已用 `.gitattributes` 统一 LF：重新 clone 或 `git add --renormalize . && git checkout` |

## 7. 跨平台（Windows / macOS / Linux）

| 主题 | Windows | macOS / Linux |
|---|---|---|
| 技能链接 | 优先目录符号链接；无管理员/未开启开发者模式时回退 NTFS 目录 junction（指向插件源码，不复制、不硬链接） | 目录符号链接 `symlink`；创建失败报错，不回退复制 |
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
