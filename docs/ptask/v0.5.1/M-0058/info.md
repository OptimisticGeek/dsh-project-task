---
schema: ptask/v1
kind: milestone
id: M-0058
name: 测试与文档资产卫生
status: done
order: 48
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 全量测试后工作区无 PNG 脏文件
  - 显式覆盖路径仍可用且有验证
deliverable: main 分支提交：截图默认输出临时目录、显式覆盖保留、文档索引说明；受影响测试通过。
reason: ""
doneEvidence: 对照 2 条验收标准逐项核验：①全量测试后工作区无 PNG 脏文件——机制已验证：截图默认输出系统临时目录，运行后资产目录零脏；其余浏览器测试本就用临时目录（其中一处测试文件注释明确「frozen docs/assets tree」惯例，本修复正是对齐该既有惯例）；已无任何测试写入 docs/assets。②显式覆盖路径仍可用且有验证——PTASK_SCREENSHOT_DIR 指向自定义目录运行通过，11 个截图文件落入指定目录且资产目录保持干净。附加：文档索引注明历史证据属性与刷新命令；已弄脏的历史截图已恢复。验证命令与结果见任务证据。
signOff: ""
acceptedAt: 2026-12-30T17:57:15.335Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-30T17:56:57.043Z
updatedAt: 2026-12-30T17:57:15.335Z
revision: 1
---
需求池登记的测试基础设施卫生跟进：浏览器测试截图输出治理，避免全量测试弄脏工作区与覆盖历史文档证据。