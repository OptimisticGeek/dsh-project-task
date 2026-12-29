---
schema: ptask/v1
kind: milestone
id: M-0049
name: 旧库迁移导出与版本号确认治理
status: done
order: 39
versionSeq: 3
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 迁移干跑逐实体对账一致并输出报告
  - 不传版本编码的 version create 被拒绝并提示先询问用户
  - 候选命令输出不少于 2 个带理由的候选
  - 技能与文档不再指引自动编号
deliverable: 一次性迁移导出/对账命令（dry-run + verify），version create 必须显式编码、version suggest 候选命令，以及技能/文档/帮助更新
reason: ""
doneEvidence: 对照验收标准：①迁移干跑逐实体对账一致并输出报告——test/index-migrate.test.mjs 通过（dry-run planned=6 roundtrip 6/6 不写盘；实际 written=6 verified=6 + backup + 索引 parsed=6；幂等 identical=6；冲突默认拒绝 --force 覆盖）；真实台账只读干跑 planned=337、roundtripChecked=337、failed=0、errors=0；②不传版本编码的 version create 被拒绝并提示先询问用户——lib/org.js createVersion 缺省 code 报 INVALID 且不落库，错误含候选与'先向用户提问'指引；test/version-domain.test.mjs、org-v2-core.test.mjs、versioning.test.mjs 均覆盖；③候选命令不少于 2 个带理由候选——ptask version suggest --json 实测输出 v0.5.0/v0.4.1/v1.0.0 及理由，空项目输出 v0.1.0/v1.0.0，custom pattern 空候选；④技能与文档不再指引自动编号——docs/VERSIONING.md、README.md、docs/HELP.md、docs/PM-OPERATIONS-HANDBOOK.md、docs/PROJECT-LEADER.md、docs/STANDALONE.md、skill 及 .agents 的 versioning/governance/protocol 参考、schema.mjs 帮助均已改为'先 suggest 取候选→提问用户→显式编码 create'；test/version-domain/versioning/org/org-v2-core/cli-command-contract/tokens-sync/milestone-cli 44 项全通过。
signOff: ""
acceptedAt: 2026-12-29T03:28:33.457Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T03:15:38.355Z
updatedAt: 2026-12-29T03:28:33.457Z
revision: 1
---
交付旧 SQLite 台账到 docs/ptask Markdown 的一次性导出与对账工具，并修改新建版本逻辑：版本号必须由用户确认，禁止自动编号，提供候选版本号供提问选择。预期结果：可安全迁移既有真实台账；版本号不再失控。