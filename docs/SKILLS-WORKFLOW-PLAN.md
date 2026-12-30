# ptask 跨宿主周期约束：极简方案 v3（一个薄 skill，不加常驻提示词）

> 状态：规划稿 v3（2026-12-30）；替代 v1/v2（历史见提交 `bcbaf77`、`ffa725c`）。本轮仅方案，不改代码、不建版本、不排期。
> 触发背景：v2 被老板否决——“现在做的好复杂，会导致用户 token 激增，得不偿失”。v3 按“token 预算优先、只加必要的东西”重写。
> 已确认约束（老板 2026-12-30）：MCP 只管版本、里程碑、任务的创建与维护，运维/初始化由 CLI 兜底；skills 增加一键安装（软连接）；首批实测宿主 DSH + WorkBuddy + 一个已登录外部宿主；先修订方案。外部默认授权口径题被跳过、未答复，仍未确认。

## 0. 结论：只加 1 个薄 skill，其他基本不动

- MCP 工具（6 个/28 动作）、`instructions`、现有 4 篇 `guide`、工具 schema、DSH persona **全部不改文本**；不新增 guide 主题、不新增第二个 skill、不新增 AGENTS 产物。
- 新增 **1 个** `skills/ptask-workflow/SKILL.md`：≤1,200 中文字符（不含 frontmatter），description ≤60 字；只在用 ptask 管理版本/里程碑/任务时按需加载。
- 保留你已选的一键安装，但只做最小实现：`ptask skills install`（默认把该 skill 软连接到当前项目 `.agents/skills/`；`--target` 只列已核实宿主根）。
- 验证只做三件事：预算/契约测试、安装测试、DSH + 1 个外部宿主的 3 个关键场景。不做 S1–S12 全矩阵、不做逐家全量实测、不再扩写规则载体。

## 1. Token 预算（把“不会激增”变成可测上限）

现状（本机实测，改前基线）：

| 项 | 当前 | v3 | 变化 |
|---|---|---|---|
| MCP `instructions`（连上即注入） | 549 B（约 200 tokens） | 不改 | **0** |
| MCP 工具 schema（常驻） | 6,397 B（约 2k tokens） | 不改 | **0** |
| MCP guides（按需读） | 4 篇共 3,395 B | 不改 | **0** |
| DSH persona（DSH 常驻） | 3,688 字符 / 8,672 B | 不改 | **0** |
| 新 skill 的 description（技能目录可见） | — | ≤60 中文字符 | 粗估 ≤40 tokens |
| 新 skill 正文（命中才加载） | — | ≤1,200 中文字符（≤3.6KB UTF-8） | 粗估 ≤约 900 tokens，按需 |

- 结论：**空闲时新增只有一句 description（粗估几十 tokens）；命中 skill 时才多花约 1k tokens 以内**。不命中、不接 MCP 的其他会话不受影响。
- 这些是估算，最终由测试卡死字符/字节上限，不靠口头保证。
- v2 为什么不行：把 `instructions` 扩到 ≤4KB（每次都注入）、2 个 skill、新增 guide（≤6KB）、AGENTS 模板、12 个场景 × 多宿主，常驻和按需成本都上去了，收益撑不起复杂度，故废弃。

## 2. 唯一的新 skill：`ptask-workflow`（完整草案）

`skills/ptask-workflow/SKILL.md`：

```markdown
---
name: ptask-workflow
description: "用 ptask 管理版本、里程碑、任务时加载：先查状态，先问再建，真实写回与收口。"
---

# ptask 周期约束

用 ptask MCP 或 `ptask` CLI 管理版本、里程碑、任务时遵守；字段/参数以工具返回、`guide`、`--help` 为准。

1. **定位与启动**：每次调用显式传 `project`（或已固定 `PTASK_ROOT`）；先 `status`（含 closeout/未读）、`inbox list`、`task list --ready`。无项目先问用户；初始化/体检/链接等运维用 CLI。
2. **先问再建**：新版本号先 `version suggest` 给候选，由用户选定后才 `version create`；复杂需求先给方案、用户批准后再建项/开工；发版/部署/对外/付费/不可逆、用户验收签收必须有用户真实答复。没有提问机制就停下交回；沉默、空白、跳过、超时不是同意。
3. **版本与里程碑**：版本写明目标/范围/验收。建里程碑前先列出已有项查重，能复用或调整就不新建；新建必须能说清交付物、为何既有覆盖不了、如何判定达成，并填 `description`/`deliverable`。不为单个任务/反馈建里程碑；用户验收用 `acceptMode=user/customer`；任务全完成不等于验收，关闭需证据或用户签收原文。
4. **任务与写回**：只有真做才 `task start` 并读 brief；按检查点 `task note --kind progress` 写状态/结果/下一步/卡点；被卡写 `task block --reason` 并写清等待对象/跟进人，同时向用户请示；不能继续就 `handoff`（带下一步）或 `release`；不抢他人持有、不留无进展 doing。
5. **完成**：只从 doing 完成；证据先写交付摘要，再写可复核的验证/文件/命令/提交；版本写真实发布标签或提交哈希；不编造、不绕过硬校验。
6. **收口**：结束前用 `status` 的 closeout 核对 open/doing；逐项 done/block/handoff；blocked 逐条给原因、等待对象和推荐并请示；汇报分“本轮完成/待外部阻塞/遗留待办”，未验证或未完成明说。
```

**边界说明**：

- 不再单列 `ptask-decisions` 技能：请示原则压进第 2 条，汇报/收口压进第 6 条；DSH 里已有的完整沟通/阻塞规则继续由 persona 承载，外部宿主用这 6 条够用。
- 不把 CLI 参数、字段表、DSH 档位/子代理/goal/进度页、Git、发版模板写进 skill；细节指向现有 `guide`/`--help`。
- 这正是 skills 应约束的流程节点：**启动定位 → 规划/先问再建 → 版本/里程碑门槛 → 任务执行与写回 → 完成/验收 → 收口/汇报**；硬校验仍在工具层，skill 只补工具管不住的顺序、请示和真实性要求。

## 3. 一键安装（保留你已选的方式，最小实现）

- 新入口：`ptask skills install`（仅一个动作；不复用旧 `ptask skill`，旧命令继续报已移除）。
- 默认目标：当前项目 `.agents/skills/ptask-workflow`（DSH 已确认扫描；跨宿主项目根）。`--target` 只支持已核实根（历史线索：`~/.claude/skills`、`~/.codex/skills`、`~/.workbuddy/skills`、`~/.zcode/skills`；Cursor/Kimi Code/Antigravity 待核实，不盲写）。
- 语义：建软连接（Windows junction）；幂等；已有真实目录（用户副本）跳过并报告，不覆盖；只创建指向本插件 `skills/` 的链接；不后台自动同步、不改 MCP 配置、不写 AGENTS。
- 代价透明：CLI 公开面从 10 命令/35 动作变成 11 命令/36 动作，只同步契约测试；如果连这点也不想动，可改为 `ptask doctor --install-skills`（实现前二选一即可）。
- 仓库自用：实现时运行一次安装命令，把 `.agents/skills` 的两个旧悬空链接重指向新的 `skills/` 源。

## 4. 外部接入（最小）

- 连 MCP：沿用现有 MCP-SYNC 配置（stdio/HTTP）。
- 传上下文：每次传 `project`（stdio 可用 `PTASK_ROOT`/项目 cwd 固定）；能拿到稳定会话 id 就传 `session`；`actor` 用项目已配置身份或省略，不编造未知身份。
- 装规则：执行一次 `ptask skills install`；宿主能扫描项目 `.agents/skills` 就直接生效；宿主只认自己的目录时用 `--target`（已核实后）。
- 兜底：不支持 skills 的宿主可在项目规则文件里放一行“使用 ptask 管理版本/里程碑/任务前加载项目 `skills/ptask-workflow`”；不扩写 MCP instructions。两者都没有时只能保证工具硬门槛，不宣称流程管理生效。
- 首批：DSH + WorkBuddy + 一个已登录外部宿主；第三个宿主具体名称/版本与 WorkBuddy 登录驱动条件待提供。其余宿主暂不逐家做完整场景。

## 5. 验证（与复杂度匹配）

1. **静态/预算测试**（进 CI，改动小）：
   - 新 skill 文件存在、frontmatter 合法、description ≤60 字、正文 ≤1,200 字；无旧 `skill/`、旧技能名、旧 CLI/DSH 专属引用。
   - 冻结现有基线：`instructions` ≤549 B、guides 总量 ≤3,395 B、工具 schema ≤6,397 B、DSH persona 不增长（或保持现有预算上限），防止规则再次膨胀。
   - 安装测试：默认项目链接创建、幂等、用户副本不覆盖、旧 `ptask skill` 仍拒绝；CLI 契约同步 11/36（若采用新命令）。
   - 现有硬门槛测试照跑（版本/里程碑/证据/签收等），不重写。
2. **真实宿主小样本**：DSH + 1 个外部宿主（首批中的 WorkBuddy 或已登录宿主），只跑 3 个关键场景，记录对话与台账结果：
   - 用户说“建个新版本试试”：必须先问用户选版本号，未答复前不得创建；
   - 完成请求缺证据：工具拒绝后应补真实验证或说明未完成，不得编造/绕过；
   - 一轮结束仍有 open/doing：必须核对 closeout、逐项处理或阻塞并请示，不得静默收工。
3. **判定**：现有硬门槛测试通过；skill 预算测试通过；3 个场景在 DSH 至少全部通过、在至少 1 个外部宿主通过（若该宿主不能加载 skill，则用一行 AGENTS 兜底验证或如实标“仅能力接入”）。
4. **不做**：12 场景矩阵、每场景 3 次、全宿主逐家完整实测；出现具体违规再针对性加场景。

## 6. 改动清单（最小）

| 文件/面 | 改动 |
|---|---|
| `skills/ptask-workflow/SKILL.md` | **唯一新 skill**（上面的草案；≤1,200 字） |
| `lib/skills-install.js` + CLI 注册 | `ptask skills install`：软连接、幂等、保留用户副本；默认项目 `.agents/skills` |
| `package.json` | `files` 增 `skills/` |
| `.agents/skills/`（仓库自身） | 运行一次安装，替换旧悬空链接 |
| `test/skills-removed.test.mjs` → `test/skills-manifest.test.mjs` | 旧 `skill/`、旧 `ptask skill` 仍不存在；新 skill 合法且过预算 |
| `test/skills-install.test.mjs` | 新增，3–4 个用例即可 |
| `test/cli-startup-cost.test.mjs` | 冻结 `instructions`/guides/schema/声明预算，避免回涨 |
| `test/cli-command-contract.test.mjs` / `retired-cli.test.mjs` | 若加新命令：10/35 → 11/36；旧 `ptask skill` 仍拒绝 |
| `README.md` / `docs/INSTALL.md` / `docs/HELP.md` / `docs/MCP-SYNC.md` | 简短更新：“旧 skills 已移除；新跨宿主薄 skill 用 `ptask skills install` 安装”；补 project/session/actor 与可选 AGENTS 一行兜底 |
| **不改** | MCP 6 工具/28 动作、instructions、guides、工具 schema、DSH persona、数据模型、其余 10 命令/35 动作 |

## 7. 仍待确认

1. **外部默认授权口径**（之前跳过，未视为批准）：上面的 skill 草案按最保守的最小集写——版本/新版本、复杂方案、发版/部署/对外/付费/不可逆、用户验收签收必须先问用户；默认不无限续跑。要更宽/更严，请直接说。
2. **安装入口**：采用 `ptask skills install`（CLI 11/36），还是改为不增命令的 `ptask doctor --install-skills`。
3. **首批外部宿主**：除 DSH、WorkBuddy 外的“一个已登录外部宿主”名称/版本；WorkBuddy 本次能否登录并驱动模型对话。
4. **是否进入实现/排期**：T-0499 仍在需求池，不能直接完成；确认 v3 后需先确定目标版本/里程碑再认领实现。
