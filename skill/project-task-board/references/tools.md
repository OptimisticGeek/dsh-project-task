# 外部工具安装、自检与执行

本文件是通用参考，不包含任何内部项目名称、私有路径或专属流程。

## 安装与检查

在项目根执行：

```bash
ptask skill install --targets all
ptask skill install --targets all --skills boss-communication
ptask skill status
ptask doctor
```

每个目标入口下分别创建 `project-task-board` 与 `boss-communication` 两条链接：

| 目标入口 | 安装位置（`<技能名>` 为二者之一） |
|---|---|
| `project` | `<项目根>/.agents/skills/<技能名>` |
| `agents` | `~/.agents/skills/<技能名>` |
| `dsh` | `~/.dsh/skills/<技能名>` |
| `zcode` | `~/.zcode/skills/<技能名>` |
| `workbuddy` | `~/.workbuddy/skills/<技能名>` |
| `claude` | `~/.claude/skills/<技能名>` |
| `codex` | `~/.codex/skills/<技能名>` |
| `trae` | `~/.trae/skills/<技能名>`（部分版本需在设置中导入） |

- `--targets` 用逗号选择入口或传 `all`；`--skills`（别名 `--skill`）用逗号选择技能或传 `all`。默认处理全部入口与两个技能；例如 `~/.dsh/skills/project-task-board` 与 `~/.dsh/skills/boss-communication`。
- 安装与重新同步由 `ptask skill` CLI 执行，只创建指向插件对应技能源码目录的软链接：`project-task-board` 指向 `skill/project-task-board/`，`boss-communication` 指向 `skill/boss-communication/`。Windows 使用目录 junction（无需管理员权限的软重解析点），其他系统使用目录符号链接。不提供硬链接、复制副本或 `--copy`；每个目标入口、每个技能逐个处理，单个失败不阻断其余项。
- `linked` 是正确状态，直接跟随对应技能的源稿；`copy`／`drift` 只可能来自该技能旧版遗留副本，下次 `ptask skill install` 会按技能自动替换成软链接；`missing` 未安装；`foreign` 是同名但非该技能所管内容（包括另一技能的旧副本），需明确确认后 `--force` 重建。任务页只读，不提供技能安装入口；安装和移除都通过 `ptask skill` CLI。
- `skill remove` 只移除解析到本插件对应技能源目录的 `linked` 链接，不删除 `copy`／`drift`／`foreign`、陌生同名目录、其他技能或项目任务数据。可用 `--skills boss-communication` 只移除一个技能而不影响同入口的 `project-task-board`。
- 仓库通用技能版本为 `project-task-board` `0.1.0`、`boss-communication` `0.1.0`（与插件代码版本 `0.1.0` 同步）；后者独立于 ptask，可单独加载。ptask 版本域默认命名 `v{x.y.z}`、基线版本 `v0.1.0`（项目可在 `docs/ptask/config.json` 的 `versioning` 配置），创建时写清预期目标（版本 `--description` 必填；里程碑 `--description` + `--deliverable` 必填、`--criteria` 建议填写），里程碑级版本文档与版本说明只对照预期目标写实际结果（含写作标准 9 条与提示词 v1.1）见仓库 `docs/VERSIONING.md` 与 `docs/templates/version-notes-prompt.md`。无版本归属的 `default` 里程碑显示名为「需求池」（内部编码 `default` 不变、`versionCode=null` 不归属任何版本、永远不可删除）：临时想法、临时需求或创意用 `ptask create --title "..."` 放入需求池（不指定里程碑），需求池条目不计入版本进度/版本清空；版本迭代时从需求池选择性认领——`ptask update T-xxxx --milestone <当前版本里程碑 M-xxxx>` 把它移入当前版本里程碑并推进；明确属于当前版本的新工作可直接挂当前版本里程碑。软链接共享同一份源稿，但已运行工具可能缓存旧技能内容，仍需开启新会话或刷新技能列表。

## 外部工具启动自检

在目标项目根执行：

```bash
ptask skill status
ptask whoami --by <工具>:<名字>
ptask doctor
ptask status
ptask ready --limit 3
```

- `skill status` 确认本工具对应入口下两个技能分别为 `linked`；若是旧版 `copy`／`drift`，运行 `ptask skill install` 按技能同步为指向源码的软链接；`copy` 不再是可接受安装态。
- `whoami` 确认解析到了正确项目根与身份；`--by` 记录工具身份，人员字段取 git 配置或显式人员参数。
- `doctor` 检查数据、组织、依赖环、版本与技能；警告按提示处理，不因旧历史数据盲目强改。标签命令已移除，`doctor` 不再报告标签库或草稿统计。
- `status` 只读查看项目摘要；纯询问状态时不要顺手认领任务。

## ptask 不在 PATH 时

按顺序尝试，任一可用即可：

```bash
# 1. 已全局安装
ptask --version

# 2. 通过当前 Node 的全局模块目录定位
node "$(npm root -g)/dsh-project-task/bin/ptask.mjs" --version

# 3. 从源码运行（换成实际仓库绝对路径）
node "/path/to/dsh-project-task/bin/ptask.mjs" --version
```

PowerShell 可以使用 `& "<node 可执行文件>" "<ptask.mjs 绝对路径>" <命令>`；不要假设固定盘符或用户名。后续调用可把可用的启动方式记为命令前缀，参数不变。

## 各工具身份约定

- 工具身份用 `<工具>:<名字>` 记录在 act 字段，例如 `dsh:agent`、`codex:agent`、`workbuddy:agent`；不要用它替代真实负责人。
- 有 `PTASK_ACTOR` 或宿主自动注入时按其解析；没有时优先显式 `--by`。按需运行 `ptask whoami` 确认来源。
- 同一项目的 DSH、WorkBuddy、Codex 等只是不同入口，共享同一份 `docs/ptask/`；不另建第二份台账。
- 各工具没有统一技能目录时，可把 `SKILL.md` 作为项目规则引用，命令仍走 `ptask`。

## 外部工具会话身份接入（PTASK_SESSION）

会话标识（`holderSession`）是跨会话锁定的基础：同一人的两个会话占用同一任务时，后到的 `start/done/release` 会收到 `SESSION_HELD` 提醒，确认对方结束后才能 `takeover`。DSH 会自动注入 `DSH_SESSION_ID`（子代理另有独立 ID），**无需配置**；Codex、Claude Code 等外部工具不会注入任何会话 ID——不设置时 `ptask whoami` 的 `session` 为 `none`，`start/done/release/takeover` 会在 stderr 给出「无会话标识」警告，且任务占用不记录会话、锁定保护不生效（任务仍按人员正常跟踪，不阻断使用）。

接入方法（每个并发会话一个稳定且唯一的标签）：

```bash
# bash / zsh：在当前会话的 shell 初始化里执行一次
export PTASK_SESSION="codex-$(date +%Y%m%d%H%M%S)-$$"
```

```powershell
# PowerShell：当前会话执行一次
$env:PTASK_SESSION = "codex-$([guid]::NewGuid().ToString('N').Substring(0,8))"
```

- 标签建议带工具前缀（如 `codex-`、`claude-`、`shell-`），便于在 `ptask sessions` 里区分入口。
- 工具若每条命令新起 shell（shell 级 `export` 不会跨命令保留），改用工具自身的环境配置入口设置一次（多数 agent CLI 支持项目级或全局环境变量配置）；设置后以 `ptask whoami --json` 验证：`session` 为标签、`sessionSource` 为 `PTASK_SESSION`。
- 同一台机器上多个并发会话各用各的标签，`SESSION_HELD`/`takeover` 才能正确工作；`ptask session <短码>` 查看占用方活动证据，`ptask ping` 在长任务静默期为当前会话续租心跳。
- 纯终端手工操作可以不设：警告只是提醒，命令照常执行；但跨会话协作场景请设置。

## 输出、错误与编码

- 默认输出 UTF-8 中文；`--json` 给机器读，文本给人读，不要用正则强行解析人读输出。
- 常见退出码：`0` 成功；`3 NOT_FOUND`；`4 CONFLICT`；`5 INVALID`；`6 PARSE_ERROR/IO_ERROR`；`7 NO_PROJECT`；`8 DEPENDENCY_CYCLE`；`9 TAG_NOT_FOUND`；`10 NOT_READY`。完整表见 [CLI 参考](cli.md)。
- 出错先读错误代码与原因；不要默认 `--force`，不要靠反复重试制造重复任务。
- POSIX 通常默认 UTF-8；Windows 终端乱码时先 `chcp 65001` 或使用支持 UTF-8 的终端。

## 新项目或空台账

- 目录不在全局 SQLite 且没有 `docs/ptask/tasks.json` 旧快照时，只读状态可能显示暂无任务；实际工作可先 `ptask init`。初始化后主库是 `~/.config/ptask/ptask.sqlite`，`docs/ptask/*.json` 只是显式导出的快照，手改快照需用 `ptask admin backup-import <file>` 或设置页导入。
- 纯查询不需要为了“让状态正常”而新建任务；确实要推进实现、修复或交付时才创建。
- 简单任务允许先完成再补一条记录；复杂需求先方案确认，再建项认领。
- 切换项目后先确认 `whoami` 的 root；必要时 `--root "<项目根>"`，避免读到上层仓库的台账。

## 技能与私有内容

通用技能只描述任务协调、表达、证据和现有命令。特定组织的领域术语、需求注册表位置、审批口径、内部地址等由授权环境中的私有说明补充，不写进通用技能稿、示例或测试。若私有说明与通用规则冲突，先保证权限、事实准确与用户明确要求。
