# ptask doctor — 体检与修复

`ptask doctor [--repair] [--lock-status] [--lock-reset] [--json]`

| 参数 | 说明 |
|---|---|
| `--lock-status` | 仅查看锁状态（索引 / 台账写 / 全局配置 / daemon 启动锁），输出持有者、年龄与是否 stale |
| `--lock-reset` | 回收 stale 锁（仅 PID 死亡 / 心跳超时 / 超龄；不碰活锁） |
| `--repair` | 安全修复：stale 锁回收、孤儿 worker/失效登记清理、旧技能链接清理、索引修复 |
| （无参数） | 检查项目、索引、配置、锁与进程并报告问题 |

- 只读体检不会写台账；`--repair` 只做可逆/安全修复。
- 写命令报 CONFLICT 且提示锁占用时，先 `--lock-status` 看持有者；确认持有者已死或超时再 `--lock-reset`（活锁不要强删）。
- 进度页/详情服务不可用时先看 `doctor` 输出与服务端口探测。
