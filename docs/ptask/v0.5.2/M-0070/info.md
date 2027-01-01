---
schema: ptask/v1
kind: milestone
id: M-0070
name: CLI --params-file JSON 参数入参
status: done
order: 60
versionSeq: 8
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 文件参数与命令行合并规则明确且命令行优先
  - 缺文件/非法 JSON/未知字段/类型不符报错含文件名与字段或行列且无部分执行
  - 含空格 Windows 路径可用
  - 测试覆盖正常+全部异常场景
  - 映射测试通过
deliverable: lib/cli/params-file.mjs + main/new-help 接线；test/cli-params-file.test.mjs 入 npm test；长 JSON 文件执行验收。
reason: ""
doneEvidence: T-0576/T-0577 完成：--params-file 入参、校验、合并、help、测试与验收全部落地；映射测试 33/34（唯一失败为既有 plugin.test zh intro 超长，worktree 在 HEAD 复现）。提交 b723dc3。
signOff: ""
acceptedAt: 2027-01-01T10:06:51.809Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T09:58:02.997Z
updatedAt: 2027-01-01T10:06:51.809Z
revision: 1
---
从 JSON 文件读取本次调用参数（--params-file），与命令行同套校验/合并（命令行优先），异常报文件名与字段/行列，help 补用法，测试覆盖正常与异常场景。