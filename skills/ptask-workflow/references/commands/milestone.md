# ptask milestone — 里程碑创建、查询、验收与链接

`ptask milestone <动作>`

| 动作 | 用途 |
|---|---|
| `create` | 创建里程碑（`--name`、`--description`/`--desc` 必填、`--deliverable`/`--deliv` 必填、`--version`、`--criteria`/`--crit`、`--accept-mode self|user|customer`、`--reason`） |
| `list` | 查看里程碑（`--version` / `--active`） |
| `update <M-xxxx>` | 更新目标/验收/依赖（`--status active|done`、`--evidence`、`--sign-off`、`--blocked-by`、`--criteria`、`--deliverable`、`--accept-mode` 等） |
| `link <M-xxxx>` | 生成里程碑详情页直达链接 |

## 约定

- 建里程碑先 `milestone list` 查重，能复用不新建；不为单任务建里程碑。
- 任务全完成不等于验收：`--status done` 必须带 `--evidence` 对照交付物与验收标准逐项核验；`--accept-mode user|customer` 另需 `--sign-off` 用户签收。
- 里程碑文档在验收时对照预期目标整篇重写（`ptask version note`），不逐任务追加。
- 验收标准变更用 `--criteria` 整篇覆盖，不删除历史记录。
