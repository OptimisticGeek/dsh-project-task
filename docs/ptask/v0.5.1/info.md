---
schema: ptask/v1
kind: version
id: v0.5.1
name: CLI 可用性与写回治理
status: active
order: 8
activatedAt: 2026-12-30T15:55:05.809Z
releasedAt: null
createdAt: 2026-12-30T15:51:59.654Z
updatedAt: 2026-12-31T01:37:29.975Z
revision: 1
---
目标：修复 CLI 消息层、列表渲染、写回防护、状态机、帮助文档与健康检查的 11 项可用性与状态表达问题，并补齐多代理并行与验收纪律。范围：失效命令引用清零并加回归测试；任务列表活动任务可见且截断明示；写回超期提醒与 skill 决策点条款；block 幂等与定时子型；help 参数补全；状态收口与简报下一步呈现优化；doctor node 检查分级；迁移遗留与死代码清理；移除类错误文案修复；任务 ID 交叉引用治理；技能验收与并行参考、NOT_READY 补救指引。验收：全部任务完成并附证据，测试按分级通过，收口清零。