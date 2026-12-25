/**
 * 任务模式的插件入口（当前 dsh-project-task 包的子路径插件）。
 *
 * 与提示词专家预设相同的约定：工作区链接安装时裸包名不可解析，因此这里
 * 直接使用 Cordis 公共 Symbol 注册 agentPresets 声明，不依赖 DSH 私有模块。
 * 独立入口让插件管理页读取本目录 locale 的 meta.title，显示「任务模式」
 * 而不是通用的「Agent 预设定义」。
 */
const SERVICE_INIT = Symbol.for('cordis.init')
const ENTRY_GROUP = Symbol.for('cordis.group')

export default class TaskModePreset {
  static inject = ['agentPresets']
  static [ENTRY_GROUP] = true

  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config
  }

  async* [SERVICE_INIT]() {
    yield await this.ctx.agentPresets.register(this.config)
  }
}
