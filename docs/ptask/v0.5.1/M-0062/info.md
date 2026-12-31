---
schema: ptask/v1
kind: milestone
id: M-0062
name: 测试分层与浏览器脚本精简
status: done
order: 52
versionSeq: 7
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1) 浏览器脚本盘点与精简落地
  - 2) 真实浏览器使用规则含触发条件
  - 边界与反例
  - 3) 按改动选测
  - 浏览器独立分层
  - 全量仅必要节点且耗时可控
  - 4) 相关测试通过。
deliverable: 浏览器测试盘点与合并/轻量化；测试选择与执行机制（test-scope/运行器/脚本）；项目与 skill 测试规则同步；验证证据。
reason: ""
doneEvidence: 对照验收标准核验：1) 浏览器脚本盘点与精简：30 文件→6 个组入口（53 个浏览器用例，场景在 test-support/browser-scenarios/），BOSS-INBOX 改非浏览器测试 progress-inbox-projection（1/1），删除 82 行分页浏览器用例并记录取舍（docs/BROWSER-TESTS.md）；2) 规则含触发条件、边界、反例（docs/TESTING.md §5、skills/ptask-workflow/references/testing.md §4、AGENTS.md）；3) 按改动选测（test-scope 拆分 tests/browserTests）、浏览器独立分层且不计入全量（run-full-tests 默认仅 108 个非浏览器文件；--browser 单独运行 6 组）、全量仅必要节点且约 2–3 分钟；4) 验证：npm run test:full = 448/448 pass、0 fail、150.8s（最终状态）；test-scope/skills-manifest/doc-rules/tokens-sync/progress-inbox-projection 17/17；6 个浏览器组导入冒烟 6/6；提交 2539f27。
signOff: ""
acceptedAt: 2026-12-31T03:18:45.059Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T02:56:49.805Z
updatedAt: 2026-12-31T03:18:45.059Z
revision: 1
---
真实浏览器测试过重、全量被反复触发；盘点并精简浏览器脚本，建立按改动范围选测、浏览器独立分层、全量只在发版/里程碑验收等必要节点执行的机制与规则，并在插件实际使用中遵循。