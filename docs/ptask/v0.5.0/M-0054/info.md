---
schema: ptask/v1
kind: milestone
id: M-0054
name: 文档链路治理与任务模式退场
status: active
order: 44
versionSeq: 2
acceptMode: user
dependsOnMilestone: []
acceptanceCriteria:
  - ptask-workflow 含文档硬规则与 references。prompt/templates/CLI/VERSIONING 不再冲突。v0.5.0 两份在途文档重写为最终态并在篇幅内（A 150-300 字 B 300-600 字 硬上限 500/800）
  - 任务完成不再逐任务催更里程碑/版本文档。只在验收/发版/显式更新时提示。文档校验能拦截超长/缺固定二级标题/过程流水
  - progress 与 doneEvidence 不再自动重复。任务 md 省略空/退役字段并懒迁移。完成态清理 openLoops/旧正文。compile 输出明确为草稿
  - 任务模式预设/persona/注册与 /progress-watch 预设门禁清除。任务模式设置与负责人策略（policy/权限/limits）与 profile 默认选中与现行文档/测试引用全部清除。新会话默认 ptc。进度页自动打开按会话持有 doing 工作
  - 受影响与新增测试通过。真实 DSH 重载后无任务模式入口/ptask-workflow 可加载/进度页手动与自动打开正常。基线指标对比记录
deliverable: 最终态文档规则与 references；改造后的 docHint/台账字段/任务 md/compile/文档校验；任务模式彻底退场后的代码、配置、测试与文档；重写后的 v0.5.0 文档；验证记录。
reason: ""
doneEvidence: ""
signOff: ""
acceptedAt: null
acceptedBy: ""
createdAt: 2026-12-30T08:17:37.258Z
updatedAt: 2026-12-30T08:17:58.232Z
revision: 2
---
在 v0.5.0 内完成文档生成链路治理（写作规范可达、只写最终态、证据单源、无逐任务催更、文档校验）并彻底移除任务模式（预设/persona/进度页预设门禁/任务模式设置与负责人策略/默认选中/现行文档与测试引用），使后续文档与协作规则只保留一套。