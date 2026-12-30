# 移除 MCP，只留 skill + CLI：极简方案 v4

> 状态：已按 v4 实施（2026-12-30）；v1/v2/v3 历史见提交 `bcbaf77` / `ffa725c` / `52c21bf`。实施结果与验证见 [v0.5.0 版本说明](versions/v0.5.0.md)；外部宿主真实模型验证仍待可用宿主/登录条件。
> 最新决定（老板 2026-12-30）：**彻底移除 MCP，只保留 skill + CLI**；接受“只给 MCP 工具的宿主无法使用”。此前“保留 MCP/CLI 作为能力层”的方向 A 作废；v3 的 skill + 最小安装部分保留并按 CLI-only 调整。
> 已确认约束：MCP 原本只负责版本/里程碑/任务创建与维护（现整体移除）；skills 一键安装（软连接）；首批实测 DSH + WorkBuddy + 一个已登录外部宿主；外部默认授权口径题被跳过，仍未确认。
> 版本处理（老板 2026-12-30）：移除 MCP 放在 **v0.5.0 内改写**（不新建版本）；M-0053 原地改写、旧 T-0491–T-0498 保留历史；老板确认“没有其他调整，按 v0.5.0 改写收敛”并授权开始实施。

## 0. 结论

- **删除 MCP 整条链路**：MCP 服务端、插件内 MCP 托管/注册、设置页 MCP 配置与同步、`ptask mcp serve`、`@modelcontextprotocol` 相关依赖、MCP 文档与测试全部退场；外部宿主不再需要配置 MCP，也不会被注入 6.4KB 工具 schema 与 549B instructions。
- **能力层只留 `ptask` CLI**：版本、里程碑、任务、指令、收口、运维（init/doctor 等）全部已由 CLI 提供；MCP 只是它的薄适配，删掉不损失硬校验。
- **提示词层只加 1 个薄 skill**：`skills/ptask-workflow/SKILL.md`，正文 1,199 字（≤1,200 字，frontmatter `version: 0.5.1`），description 41 字；实现时另加第 7 条文档写作规则与 `references/doc-writing.md`（写前读 references、只写最终态、整篇重写、禁用 `--append`、同一事实只写一次、按模板与篇幅；文档只在验收/发版/最终结果变化时重写、不逐任务追加）；无 MCP 专属规则、无第二技能、不扩写任何常驻提示词。
- **安装仍是一键软连接**：新增 `ptask skills install`；同时移除 `ptask mcp serve`，所以 CLI 公开面命令数不变（只换一条命令）；后续 0.5.0 内新增只读文档校验 `version lint`，最终为 **10 命令 / 36 动作**。
- **验证**：现有 CLI/核心硬门槛测试保留；新增 skill 预算/契约测试、安装测试、MCP 退场扫描；真实宿主只跑 DSH + 1 个有 shell 的外部宿主 × 3 个关键场景。

## 1. 为什么可以不要 MCP

- skills 是提示词约束，不能写台账、不能做校验；能力层可以是 CLI，不必是 MCP。
- 当前 MCP 是 CLI 的适配层（`lib/mcp/tools.mjs` 内部调用 `ptask` CLI 核心）；硬校验都在 CLI/核心，MCP 没有独有能力。
- MCP 的代价是实在的：连上就占约 6,397 B 工具 schema + 549 B instructions，还要维护配置同步、宿主注册、设置页和一批宿主兼容测试；而它对版本/里程碑/任务操作没有超出 CLI 的能力。
- 删掉后的成本：只支持 MCP、没有 shell 的外部宿主无法使用 ptask；这类宿主由用户另行选择工具，不再作为本方案支持范围。
- token 账：删除 MCP 后，外部宿主的 MCP 常驻成本为 0；skill 空闲仅 41 字 description，命中时加载 1,199 字正文（粗估 1k tokens 以内），`--help`/输出按需；比 skill + MCP 每会话少约 2k tokens 常驻。

## 2. 唯一的 skill：`ptask-workflow`（CLI-only；下方为当时草案，最终正文以 `skills/ptask-workflow/SKILL.md` 与 `references/doc-writing.md` 为准）

```markdown
---
name: ptask-workflow
description: "用 ptask 管理版本、里程碑、任务时加载：先查状态，先问再建，真实写回与收口。"
---

# ptask 周期约束

用 `ptask` CLI 管理版本/里程碑/任务；参数以 `--help` 与返回为准。

1. **定位与启动**：在项目根执行（或 `ptask --root <项目根>` / `PTASK_ROOT`）；先 `ptask status`（含 closeout/未读）、`ptask inbox list`、`ptask task list --ready`。无项目先问用户；运维用 `ptask init`/`doctor`。
2. **先问再建**：新版本号先 `ptask version suggest` 给候选，用户选定后才 `ptask version create <版本号> --name ... --description ...`（可加 `--activate`）；复杂需求先给方案、批准后再建项/开工；发版/部署/对外/付费/不可逆、用户验收签收须有用户真实答复。无提问机制就停下交回；沉默、空白、跳过、超时不是同意。
3. **版本与里程碑**：版本写明目标/范围/验收。建里程碑前先 `ptask milestone list` 查重，能复用/调整就不新建；新建须说清交付物、为何既有不够、如何判定，并填 `description`/`deliverable`。不为单个任务/反馈建里程碑；用户验收用 `--accept-mode user`（或 `customer`）；任务全完成≠验收，关闭需 `--evidence`，用户验收另需签收原文 `--sign-off`。
4. **任务与写回**：只有真做才 `ptask task start <id>`；按检查点 `ptask task note <id> --kind progress "..."` 写状态/结果/下一步/卡点；被卡 `ptask task block <id> --reason "..." --waiting-on ... --owner ...` 并请示用户；否则 `ptask task handoff`（`--note/--next`）或 `ptask task release`；不抢持有、不留无进展 doing。
5. **完成**：只从 doing 完成；`ptask task complete <id> --evidence "..." --version <真实发布标签或提交哈希>`；证据先写交付摘要，再写可复核的验证/文件/命令/提交；不编造、不绕过硬校验。
6. **收口**：结束前用 `ptask status --closeout` 核对 open/doing；逐项 done/block/handoff；blocked 逐条给原因、等待对象和推荐并请示；汇报分“本轮完成/待外部阻塞/遗留待办”，未验证或未完成明说。
```

边界：
- 不写 MCP 工具名、不引用 MCP `guide`；CLI 细节用 `--help`，长规则留在仓库 `docs/` 供人看。
- 不把 DSH 的子代理/goal/进度页规则、Git 或发版模板写入 skill；DSH 侧由会话上下文与协作规则承载。任务模式 persona、授权档位/负责人策略与 limits 随后在 0.5.0 内移除。
- 只有这一个 skill；请示/收口合并在第 2、6 条，不再单列第二个技能。

## 3. 一键安装（保留老板已选方式）

- 新命令：`ptask skills install`（仅一个动作；不复用旧 `ptask skill`，旧命令仍报已移除）。
- 默认把本插件 `skills/ptask-workflow` 以指向插件源码的目录链接装到当前项目 `.agents/skills/ptask-workflow`（DSH 已确认扫描）：优先目录符号链接，Windows 无管理员/未开启开发者模式时先说明并回退 NTFS 目录联接 junction；不复制、不硬链接，改源码立即生效。`--target` 只列已核实宿主根（WorkBuddy 等历史根先核实再支持）。
- 幂等；已有同名副本、版本不一致或指向其他位置的链接会显示状态并覆盖更新为指向本插件 `skills/` 的链接（供更新/覆盖安装）；同名非目录文件跳过不删除；不后台自动同步、不写其他规则文件。（2026-12-30 T-0506 按老板新要求更新：原“用户副本跳过不覆盖”已废止。）
- 命令数：删 `ptask mcp serve`（-1）、加 `ptask skills install`（+1），总数不变；后续 0.5.0 内新增只读 `version lint` 后为 **10 命令 / 36 动作**；同步契约测试。
- 仓库自用：实现时运行一次安装命令，把 `.agents/skills` 的旧悬空链接重指向新 `skills/`。

## 4. 外部 agent 接入（只走 CLI + skill）

1. 确保能执行 `ptask`（PATH 中有 `ptask`，或 `node <插件路径>/bin/ptask.mjs`）；在项目根运行，或显式 `--root`/`PTASK_ROOT`。无 shell 的宿主不支持。
2. 运行一次 `ptask skills install` 安装 skill；宿主能扫描项目 `.agents/skills` 即生效，只认自有目录的宿主用 `--target`（核实后）。
3. 没有 skills 能力的外部宿主，可在项目规则文件（如 AGENTS.md）放一行“用 ptask 管理版本/里程碑/任务前加载项目 `skills/ptask-workflow`”；不加任何常驻 MCP/instructions。
4. 一次流程：`status/inbox/ready` → 分档/先问 → `version`/`milestone` → `task start/note/block/handoff/complete` → 验收/收口。
5. 首批：DSH（CLI 可用）+ 一个已登录且有 shell 的外部宿主；WorkBuddy 需先确认其 agent 能跑 shell/CLI，否则仅作人工使用，不列入自动流程验证。

## 5. MCP 退场清单（确认后实施）

- **删除实现**：`lib/mcp/*`；插件 Host 内 MCP 托管/注册；设置页 MCP 配置/状态/复制同步及对应 HTTP 路由；`lib/cli` 的 `mcp` 命令与 schema/help；客户端 MCP 设置 UI 与 locale 文案；相关测试（`test/mcp-*.test.mjs`、MCP 设置/同步测试等）。
- **依赖与包**：移除仅 MCP 使用的依赖（如 `smol-toml`）；`package.json` 增加 `skills/`、移除 MCP 测试入口；`cordis.patch.yml` 移除 MCP 注册行；index/client 清理 MCP 引用。
- **文档**：删除/改写 `docs/MCP-SYNC.md`、README/HELP/INSTALL/INTRO 中现行 MCP 安装与配置说明（历史版本记录保留作史实）；新增/保留 skill 安装与 CLI 用法说明。
- **用户环境**：外部宿主里已有的 `ptask` MCP 条目不会被自动删除；文档给出手动清理提示（插件不再监听、连不上属预期）。
- **保留**：CLI 其余 9 条命令与全部业务/运维动作、进度页/详情页、台账核心与存储、旧 skill 链接清理语义（任务模式 persona/policy 与任务页随后在 0.5.0 内移除）。
- **验收扫描**：当前代码/文档/发布包中无 MCP 服务端、`mcp serve`、MCP 设置/同步入口（历史版本记录除外）；相应测试全绿。

## 6. 验证（最小但能判定）

1. **静态/契约**：skill 存在、frontmatter 合法、description ≤60 字、正文 ≤1,200 字；无 MCP 引用、无旧 `ptask skill`；CLI 最终 10 命令/36 动作（只换 `mcp`→`skills install`，后新增只读 `version lint`）；MCP 退场扫描通过；skill 不改变其余提示词载体（MCP 删除后没有 instructions/guides/schema 开销）。
2. **安装/硬门槛**：安装测试（默认项目链接、幂等、旧副本/版本不一致/他处链接更新为链接、改源码立即生效、旧 `ptask skill` 仍拒绝）；现有 CLI 硬门槛测试照跑（版本/里程碑/证据/签收等），不重写。
3. **真实宿主**：DSH + 1 个有 shell 的外部宿主，跑 3 个场景并留对话/台账记录：建版本先问用户；缺证据不伪造；收口不留 open/doing。均通过才算生效；无 shell 宿主不纳入。
4. **不做**：MCP 验证矩阵、逐家宿主完整实测、12 场景矩阵。

## 7. 影响与实施前事项

**影响（请知悉）**：
- 这推翻了 `v0.5.0` 的 MCP 方向：T-0491–T-0498 的 MCP 服务端/配置同步/WorkBuddy 验证等已完成工作将随 MCP 退场作废（代码/文档可留历史记录）；`v0.5.0` 仍 active、M-0053 待验收，需决定如何处理。
- 只用 MCP 的宿主（无 shell）不再可用；WorkBuddy 若不能在 agent 内执行 CLI，也会失去自动流程能力。
- MCP `guide` 里的长规则随 MCP 删除；要点已在 skill（1,199 字）中，长文仍在 docs/help；如需要可另把 guide 内容落到 `docs/`（非必须）。

**已确认（v4 收敛口径）**：
1. 方向：彻底移除 MCP，只留 skill + CLI；无 shell 宿主的损失接受。
2. 版本：在 v0.5.0 内改写，不新建版本；M-0053 原地改名/改验收，旧 MCP 任务保留历史 done，新增退场任务；重写 v0.5.0 版本说明。
3. skill / 安装 / 验证：按 v4 内容收敛（1 个 CLI-only 薄 skill、`ptask skills install` 10/36（含 version lint）、预算/契约+安装+2 宿主×3 场景）。
4. 外部默认授权口径：按 v4 skill 草案的“必须真实确认”集合执行，不再单列。

**实施前仍需你提供/确认**：
1. 首个有 shell 的外部宿主名称/版本；WorkBuddy agent 是否能跑 shell/CLI（验证阶段需要）。
2. 是否现在开始实施：需要你一句“开始实施”，我才会认领任务/改代码/改 v0.5.0 与 M-0053 记录（计划确认不等于自动开工）。
3. v0.5.0 验收/发版时点：仍 active、未发版；不自动 release。

## 8. v0.5.0 内改写（已确认：M-0053 原地改写，旧任务留历史）

`v0.5.0` 当前 active、未发版（`releasedAt=null`），M-0053 待验收。老板选择不新建版本、在 v0.5.0 内改写，并确认 M-0053 原地改名/改验收、旧任务保留历史。实施时的改写路径：

- 版本号保持 `v0.5.0`；用 `version update` 改写名称/说明（如“CLI 精简与 skill 约束（MCP 退场）”，描述改为 CLI 10 命令/36 动作（含 `version lint`）、1 个薄 skill（含文档规则与 references）、MCP 全面退场与验证），不伪造发版。
- `M-0053` 改写为新目标（如“MCP 退场与 CLI/skill 收尾”）：更新 description/deliverable/acceptance（原 MCP 验收项替换为：MCP 代码/配置/页面/文档/测试清零、skill + 安装 + CLI 契约通过、宿主场景验证）。
- 已完成的 T-0491–T-0498 保留为历史记录（不篡改证据、不重新打开）；另加退场/技能/安装/测试/文档任务。旧 MCP 交付在版本说明中如实标注“已由老板决定退场”。
- 改写 `docs/versions/v0.5.0.md`（及里程碑文档）为最终交付口径；`v0.5.0-beta` 等历史文档保留作史实。
- 已确认：M-0053 原地改名/改验收，不新建替代里程碑；旧 MCP 任务不改写历史证据，仅在版本说明/里程碑备注标注“已被老板决定退场”；v0.5.0 验收/发版时点待实施后决定。
