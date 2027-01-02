---
schema: ptask/v1
kind: milestone
id: M-0078
name: ptask-migrate upgrade 迁移脚本
status: done
order: 68
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - upgrade 可识别项目当前版本/布局并输出升级步骤
  - "true"
  - 对旧版本缺 index.md
  - 遗留文件命名等场景能安全补齐或提示
  - 专项测试通过
deliverable: ptask-migrate upgrade 子命令（--dry-run / 幂等 / 步骤输出）与专项测试
reason: ""
doneEvidence: lib/upgrade.js + ptask-migrate upgrade 落地：①输出布局/版本/分步结果；②--dry-run 不写盘，重复执行输出无需变更（幂等）；③缺 index.md 自动生成（仅版本级资源指针），缺 info.md 跳过并列出；指针失效/superseded、proposals 命名与 frontmatter 警告；④test/upgrade.test.mjs 7/7；仓库实跑生成 13 个版本 index.md 且二次运行幂等。
signOff: ""
acceptedAt: 2027-01-01T21:48:13.278Z
acceptedBy: OptimisticGeek
createdAt: 2027-01-01T21:12:48.204Z
updatedAt: 2027-01-01T21:48:13.278Z
revision: 1
---
目标：提供可重复执行、可预览、按版本分步的台账与文档升级脚本，供旧版本项目升级到当前文档/台账布局。