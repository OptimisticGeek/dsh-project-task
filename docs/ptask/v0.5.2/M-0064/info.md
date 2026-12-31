---
schema: ptask/v1
kind: milestone
id: M-0064
name: 定位与说明重构：项目级开发协调工具
status: done
order: 54
versionSeq: 2
acceptMode: self
dependsOnMilestone: []
acceptanceCriteria:
  - 1. README 以项目级开发协调工具为定位且开头可见四档工作方式
  - 2. SKILL 描述含生命周期触发词与非触发边界并指向 status/ready 入口
  - 3. INTRO/HELP/HANDBOOK/package.json 定位表述一致且过时数字修正
  - 4. 相关测试通过
deliverable: README 重构版（定位/解决什么问题/核心模型/四档工作方式/六个日常动作/生命周期/何时用）；SKILL 触发描述与路由提示；INTRO/HELP/HANDBOOK/package.json 定位对齐。
reason: ""
doneEvidence: 对照 4 条验收标准核验：①README 以项目级开发协调工具为定位，开头给出四档工作方式与生命周期表；②SKILL description 195 字，含生命周期触发词、status / task list --ready 入口与纯查询/一次性只读不加载边界，正文含路由提示；③INTRO.zh/INTRO.en、HELP、HANDBOOK、PROJECT-LEADER、package.json 定位一致，动作数修正为 10 命令 / 38 动作；④skills-manifest、skills-install、doc-rules 共 17/17 通过。提交 4a7c9d0。
signOff: ""
acceptedAt: 2026-12-31T06:58:05.991Z
acceptedBy: OptimisticGeek
createdAt: 2026-12-31T06:53:16.927Z
updatedAt: 2026-12-31T06:58:05.991Z
revision: 1
---
目标：把项目定位从「任务台账」重构为「项目级开发协调工具」，统一说明层的定位、核心模型（版本→里程碑→任务）、生命周期动作与四档工作方式，澄清「不是每个动作的入场券」。范围：README 结构重排与定位重写；SKILL 描述与路由提示；配套文档定位对齐与过时数字修正。判定：README 开头即给出项目级开发协调定位与四档工作方式；SKILL 描述覆盖生命周期触发词与非触发边界；相关文档与测试通过。