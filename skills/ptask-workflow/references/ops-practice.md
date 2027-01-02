# 实战守则（从真实使用会话吸收，泛化措辞）

## 存储模式

接手/首次使用项目先判账本模式：`ptask doctor` 的 database 行、`docs/ptask` 有无实体文档（版本/里程碑 info.md）。文件账本（Markdown 事实源）与全局 SQLite（旧主库）在历史项目并存，二者不混写。

遗留全局 SQLite 项目迁到文件账本：先 `ptask-migrate files --dry-run` 逐实体对账，用户确认后 `ptask-migrate files`；旧库只读保留并自动备份。不得把全局 SQLite 表述为"当前设计"。文档布局升级用 `ptask-migrate upgrade [--dry-run]`。

## Shell 转义与入库对账

pwsh 传含空格/中文的文本入参一律单引号或先写 .ps1/.mjs 脚本文件；禁 bash 式 `\"`——PowerShell 中反斜杠是字面字符、双引号是定界符，值会带首尾反斜杠入库。CLI 已对 title/name/deliverable 做首尾清洗并 stderr 告警；看到告警要修输入方式，不是忽略。

批量 create 后与来源清单逐项核对：数量一致、无重复、无遗漏；并回读存储真值（list --json）校验名称/交付物未被污染。

## 交互与派发

向用户提问用提问工具并带推荐选项；skill 安装到项目 `.agents/skills/` 并装后验证可加载。蜂群/子代理派发先查并发预算；铁律写进每个 brief：禁发版（lead 集中）、不碰他人任务/资源/分支、证据只用本轮新结果、资源命名前缀、临时凭据用后清理。范围在立项时锁定；越界任务先回退再重排。

## 失败语义与重试（并发锁治理，v0.5.5 起）

CLI 错误（尤其 `--json` 的 stderr）现在带结构化字段：`retryable` / `retryAfterMs` / `holder` / `hint` / `terminal` / `commands` / `gate`。按字段处理，不解析文案：

- **`retryable: true`**（锁冲突 CONFLICT，带 `holder` 与 `retryAfterMs`）：CLI 已内置有界重试（最多 2 次，按 `retryAfterMs` 退避），**禁止再手写 sleep/重试循环/并发脚本绕过**；仍失败时按 `hint` 提示（如 `ptask doctor --lock-status`）上报或稍后重试。
- **`retryable: false` / `terminal: true`**：不要重试。版本收口门槛（`gate: "version-closure"`）等不可自行消失的错误，立即把原因与 `commands` 上报给负责人/用户请示；`commands` 里给出可执行逃生命令。
- **版本收口逃生门（需负责人/用户授权）**：`ptask version release <code> --force --reason "..."` 或 `ptask version archive <code> --force --reason "..."`。`--force` 必填 `--reason`，会把该版本下 blocked 叶子任务 park 到需求池（`default` 里程碑）、保留其真实状态，并把证据写入 `docs/ptask/_meta/force-closeouts.json`；不要用它伪造完成。
- **操作硬超时**：`PTASK_OP_TIMEOUT_MS`（默认 120000，0 禁用）超时会自动释放本进程持有的锁并返回 TIMEOUT；`ptask doctor --repair` 可回收 stale 锁、清理孤儿 worker 与超龄 CLI（`--lock-status`/`--lock-reset` 可单独查看/回收 stale 锁，活锁不会被回收）。
- **daemon 为可选加速层**：`PTASK_DAEMON=0` 可彻底绕过守护进程直接执行；daemon 默认空闲 30s 自动退出（`PTASK_DAEMON_IDLE_MS` 可调），异常时优先 `ptask doctor` 与 `--lock-status` 看锁状态/退出事件（`--repair` 清孤儿 worker）。

## 完成与收口（v0.5.5 补充）

- 新会话接手他人创建但**尚未开始（open）**的任务时，若被 `SESSION_HELD` 拦住，先看 `status --sessions`；确属我方推进可用 `--takeover --force` 并写回原因（执行前先核实对方会话确实不再推进）。

## 验收类任务契约

先定证据契约：每任务项 = 过程截图 + 完整流程记录 + 结果 JSON（schema 化判定、步级编号），目录约定统一；页面/报告只读契约，不自行拼资源路径（曾把站点原始文件当证据下载、子任务页串到别家流程）。收口前逐项与磁盘对账（引用缺失=0）。

判定四态；"验收时已修复"须复验翻判定，不记 fail/partial；双口径（登记口径与严格口径）并列呈报；签收制：沉默≠同意，节点与最终关闭须真实签收。
