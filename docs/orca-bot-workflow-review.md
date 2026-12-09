# Orca 与 DSH Bot 工作流对照

DSH Bot 可以沿用自己的 Agent 驱动、模型路由、资金账本和 Host 授权来实现 Orca 的工作流体验。优先把 Bot 入口、工作包、执行会话和回执连起来，确保用户能从待处理事项回到实际工作的位置。

| 产品环节 | Orca 的做法 | DSH Bot 的采用方式 |
| --- | --- | --- |
| Bot 创建与连接 | 创建时选运行电脑和 Agent。Bot 身份、项目和运行位置分别配置。[Bot 指南](https://orca.dev/docs/bots) | Bot 设置展示已保存与待保存的对话驱动。原生 Agent 可按名称搜索。首条问候在等待绑定时显示所需配置。 |
| 项目与权限 | Bot 可独立工作，代码 Worker 可以使用自己的工作树。[工作树](https://orca.dev/docs/model/worktrees) · [Bot 权限](https://orca.dev/docs/bots/security) | 工程执行由 Host 校验机器、根目录、工具、模式和资金。项目级预设和工作树审查入口适合作为独立能力验证。 |
| 拆分、派发与验收 | Run、Task、Dispatch 分别承载整轮工作、子任务和一次执行。[编排](https://orca.dev/docs/cli/orchestration) | 沿用 DSH 的计划、工作包、尝试与操作。将已提交的验收条件传给工作 Bot，并在任务详情展示前置包状态。 |
| 接手与恢复 | 从 Bot 打开执行会话或 Worker 工作区。[接手工作](https://orca.dev/docs/bots#step-in) | 任务详情按选中的尝试打开原执行会话，并由 Host 检查会话归属。前置重试或原回执核对成功后，满足依赖且尚未开始的下游沿用原编号恢复排队。 |
| 提醒与人工决策 | 待处理事项集中呈现，回复能回到原请求。[Bot 指南](https://orca.dev/docs/bots) · [决策关口](https://orca.dev/docs/cli/orchestration#decision-gates) | 待核对结果继续以待处理呈现。显式人工验收适合作为验收条件传递之后的一项扩展，尤其适用于写入和发布。 |
| 定时任务和桌面操作 | 同一个 Bot 可从计划或连接器事件接收工作。[计划与连接器](https://orca.dev/docs/cli/automations) | DSH 使用 Host 定时任务和已确认输入回放。例行任务支持选择目标电脑上的工作区。列表、运行记录及回执按当前 Host 和 Bot 隔离，迟到的读响应不能覆盖新选择。 |
| 身份、记忆及资料 | Bot 持有职责和记忆，维护结果可以复查。[Bot 指南](https://orca.dev/docs/bots#what-runs-without-you-asking) | 日常使用继续以 Bot 职责、历史、资料库和学习提议作为入口。巡检和记忆维护适合使用显式启用的只读检查、可审查改动和独立用量记录。 |
| 外部入口 | Slack、GitHub、Linear 等连接器保留原讨论串。[连接器](https://orca.dev/docs/bots/connectors) | 外部入口应同时记录发起方、入口线程、执行 Bot 与回执。验证重点是原线程回传、身份校验，以及连接撤销时的权限收回。 |

## 本轮验收重点

- 切换对话驱动后，已保存连接与界面草稿分别可见。仅查看设置与选择草稿不会发起模型调用。
- 工作包和执行者收到同一份验收条件。前置失败的阻塞沿工作包依赖传播，已成功的独立分支保留原执行记录。
- 当前和历史尝试分别定位自己的会话。连接切换、会话解绑或回执缺失时，界面仍依据 Host 已确认的数据。
- 例行任务面板切换 Bot 时保留新的结果，晚到的旧读取无法改写当前记录。
