---
schema: ptask/v1
kind: milestone
id: M-0067
name: README 开源化重写
status: done
order: 57
versionSeq: 5
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. README 采用开源插件范式结构：定位/特性/模型/安装/快速开始/文档/开发/许可
  - 2. 定位统一为项目级开发协调工具且保留分档工作方式
  - 3. 命令与事实和当前 CLI 一致
  - 4. 文内相对链接有效
deliverable: 重写后的 README.md（开源插件风格）与链接校验结果。
reason: ""
doneEvidence: 对照 4 条验收标准核验：①README 采用开源插件范式结构（定位/特性/模型/安装/快速开始/生命周期/文档/开发/许可）；②定位统一为项目级开发协调工具并保留四档工作方式；③命令与当前 CLI 一致（task list --ready、task start、task note、task complete、version create、milestone create/update 等）；④21 个相对链接全部有效，doc-rules 5/5 通过。提交 8486d6c。
signOff: ""
acceptedAt: 2026-12-31T07:12:56.436Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T07:11:48.246Z
updatedAt: 2026-12-31T07:12:56.436Z
revision: 1
---
目标：把 README 从「使用说明书」重写为专业、清晰的开源 DSH 插件 README，准确定位「项目级开发协调工具」，突出特性、核心模型、分档工作方式、安装与快速开始，并把长用法细节交给 docs。范围：README.md 全篇重写与链接校验。判定：结构符合开源插件范式、事实与当前 CLI 一致、定位准确、链接有效。