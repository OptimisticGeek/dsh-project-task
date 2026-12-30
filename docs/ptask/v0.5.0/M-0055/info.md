---
schema: ptask/v1
kind: milestone
id: M-0055
name: 项目进度入口可靠性与提示优化
status: done
order: 45
versionSeq: 3
acceptMode: user
dependsOnMilestone: []
acceptanceCriteria:
  - 点击项目进度按钮在服务健康时快速打开。不因 Host 与子进程 codeStamp 不一致而杀掉健康服务或长时间阻塞
  - 进度链接缓存合理复用
  - 失败可重试。错误提示用户可读且不暴露端口/内部命令
  - 相关测试通过。真实 DSH 重载后点击可正常打开
deliverable: 修复后的详情服务探测/重启逻辑；进度按钮快速打开与缓存；友好的错误提示与重试；对应测试与文档。
reason: ""
doneEvidence: 对照 M-0055 验收标准：详情服务指纹不一致不再杀健康服务/回退；进度链接5分钟缓存、启动失败快速返回（子进程退出即结束等待），错误提示改为用户可读并带重试；实机点击打开进度页成功、停服务出现错误卡、恢复服务点重试恢复数据，仅1个详情进程、端口42085；资源加mtime版本避免旧JS缓存。验证见 T-0536、T-0537 及提交4e17dbd、ee73bef、a8f9a73、7d46241。
signOff: 验收通过
acceptedAt: 2026-12-30T11:56:43.743Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-30T09:54:44.031Z
updatedAt: 2026-12-30T11:56:43.743Z
revision: 2
---
修复项目进度按钮点击长时间等待/打不开：Host 缓存的旧 codeStamp 与详情服务新代码指纹不一致导致重复重启与失败；优化进度链接缓存、加载反馈与用户可读错误提示，避免把内部端口/命令直接抛给用户。