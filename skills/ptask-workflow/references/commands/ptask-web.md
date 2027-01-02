# ptask-web — 只读进度/详情 HTTP 服务（内部入口）

`ptask-web --port <port>`（通常由 `ptask` 写命令或进度页链路自动拉起，不需要手工常驻）

- 绑定 `127.0.0.1`，只读页面与接口：
  - `/progress?id=<projectId>` 项目进度页（含 `view=overview|pool|branches|...`）
  - `/detail?id=<projectId>&task=<T-xxxx>|target=<M-xxxx|overview>` 详情页
  - `/api/health` 服务健康与代码指纹
  - `/api/progress`、`/api/detail`、`/api/structure`、`/api/branches`、`/api/projects`
  - 受限写接口：`/api/boss-instruction`、`/api/task-action`
  - 静态资源：`/assets/progress.js|css`、`/assets/detail.js|css`、`/assets/charts.shared.*`
- 常驻策略：首次写命令或进度页访问自动拉起并保持常驻；代码升级后服务指纹变化，下次访问/命令自动换新为新代码实例；端口持久化在 `~/.config/ptask/config.json`，被其他程序占用时才回退到下一可用端口。
- 排障：`curl http://127.0.0.1:<port>/api/health` 看 `pid`/`codeStamp`；`ptask doctor` 与进度页 `/progress-link` 会重新确保服务可用。
