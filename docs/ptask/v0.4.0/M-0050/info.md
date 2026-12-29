---
schema: ptask/v1
kind: milestone
id: M-0050
name: 读写路径切换到 Markdown 主源
status: done
order: 40
versionSeq: 4
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 现有 CLI/页面读写回归通过
  - 命令写文件后索引立即可查
  - 外部改文件或 git pull 后无需手动操作索引即最新
  - 旧库不再被写入
  - 迁移与回滚演练通过
deliverable: 切换后的 service/CLI 读写路径、守护进程同步集成、迁移与回滚演练记录、全量回归测试结果
reason: ""
doneEvidence: 对照验收标准逐项：①现有 CLI/页面读写回归通过——file-ledger e2e 覆盖 create/start/update/note/done/version create/milestone create/admin archive/list/show；核心回归 85 项（cli-v2、standalone-cli、sqlite-store、org/org-v2/org-progress、version-domain/version/versioning、progress-versions/progress-view、closeout、daemon、validation-atomicity、admin-export-formats、default-done-migration）全通过，索引/迁移/版本共 26 项通过，燃尽图真实浏览器 2 项通过；②命令写文件后索引立即可查——e2e 验证各命令后新文件/新状态立即可被 list/show 读取，旧 SQLite tasks 表无新行；③外部改文件或 git pull 后无需手动操作索引即最新——file-ledger e2e 外部直改 .md title 后下一条 show 即读到；守护实测仅 touch docs/ptask/v0.4.0/info.md 后 1.8s 内索引 files 行 mtime_ns/indexed_at 自动更新（sha 不变）；git 树差异增量由 index-sync 测试覆盖；④旧库不再被写入——文件模式 store/org/tag 分支不触旧表，e2e 断言新任务不在旧 SQLite、旧行未动；迁移只读旧库并做备份；⑤迁移与回滚演练通过——真实台账 migrate files 338 文档 verified=338（修复归档标志后 292 written/46 identical），索引 parsed=338 invalid=0；状态计数与旧库一致（done 242/archived 45/open 3）；隔离 world 删除实体文档后回到旧 SQLite 读取，迁移前数据完整，旧库只读备份可用。
signOff: ""
acceptedAt: 2026-12-29T03:38:38.572Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-29T03:15:38.985Z
updatedAt: 2026-12-29T03:38:38.572Z
revision: 1
---
交付服务层读写切换：ptask 命令以 docs/ptask 文件为主源写入、读取走增量索引，守护进程集成监听与 git 同步触发，旧 SQLite 台账转为只读备份。预期结果：日常使用无感切换到文件为源并满足验收要点。