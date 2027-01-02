# ptask inbox — 老板指令读取与回执

`ptask inbox <动作>`

| 动作 | 用途 |
|---|---|
| `list` | 查看指令（读 `docs/ptask/BOSS-INBOX.md`） |
| `ack <编号|--all>` | 标记已读 |
| `done <编号> --task <T-xxxx>` | 标记完成并关联任务 |

- 开工先 `ptask inbox list` 看是否有未读指令；收到明确指令先回执再执行。
- 指令关联的任务完成/阻塞时同步 `inbox done`，保持未读计数为 0。
