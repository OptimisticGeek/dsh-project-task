# ptask status — 只读项目总览

`ptask status [--closeout] [--sessions] [--links] [--markdown] [--json]`

输出：身份、当前版本、就绪任务、收口门禁、未读老板指令。

| 参数 | 说明 |
|---|---|
| `--closeout` | 输出收口门禁结果（open/doing/blocked、等待分类、verdict） |
| `--sessions` | 输出任务会话占用摘要（跨会话接管前核实） |
| `--links` | 生成进度/详情页链接 |
| `--markdown` | 与 `--links` 配合输出 Markdown 链接 |

- 只读命令，不加锁、不扫自动回收；看板/进度以本命令为准。
- 收口判据：无 open/doing/blocked 遗留才 `verdict` 通过；blocked 须有原因与等待对象。
- 结束一轮工作前先 `ptask status --closeout`，再决定 done/block/handoff。
