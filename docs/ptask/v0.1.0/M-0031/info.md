---
schema: ptask/v1
kind: milestone
id: M-0031
name: 版本规范统一与进度页重设计（v0.1.0）
status: done
order: 23
versionSeq: 23
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 版本号统一 v0.1.0 且实现/文档/命令一致
  - "默认 V{x.y.z} 支持项目配置"
  - 小版本与版本说明同步及发版归档（可恢复副本）可用
  - 进度页六标签含版本页并覆盖默认/加载/空/异常状态
  - 全量 node --test 通过并附真实浏览器验证
  - 不执行 npm 发布
deliverable: v0.1.0 版本规范可用的 ptask 命令与迁移、docs/versions 规范与真实 v0.1.0 版本文档、重设计后的进度页（含版本标签页）、设计说明与验证证据
reason: ""
doneEvidence: 验收证据：版本号统一 v0.1.0（package.json 0.1.0、DEFAULT_VERSION v0.1.0、CLI/页面/提示词/skills/现行文档同步）；默认 v{x.y.z}+项目 versioning 配置与迁移命令（自测 6/6+25/25）；版本文档库/归档/CLI（19/19）与 docs/versions/v0.1.0.md 定稿+6 小版本；进度页六标签重设计+版本页（17 个真实浏览器测试通过、截图 14 张、真实项目页面复核通过、设计说明 docs/PROGRESS-REDESIGN-v0.1.0.md）；全量 node --test 398/398 通过；真实迁移已执行并留备份；未执行 npm 发布/真实 release。
signOff: ""
acceptedAt: 2026-12-28T02:44:11.505Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-28T02:08:18.594Z
updatedAt: 2026-12-28T07:26:25.560Z
revision: 2
---
目标：统一版本号为 v0.1.0，建立可配置版本命名与小版本/版本说明发版归档规范，重设计项目进度页并新增版本标签页。范围：核心版本域/配置/迁移/CLI、版本文档与归档、进度页后端投影与前端重设计、文档提示词技能同步。验收口径：全量 node --test 通过；真实浏览器验收进度页版本标签与重设计；迁移幂等可回退；不执行 npm 发布与真实发版。