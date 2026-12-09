# DS-Bot 0.4.9 与 DSH Bot 工作台对照

对照基线为 DSH Bot 0.85.0 和 DS-Bot 0.4.9。我们的集成版使用固定的 DS-Bot 0.2.7 运行时及产品补丁。下表记录了两套产品的功能取舍和本次落地范围。[上游版本](https://github.com/Fei-Craft/DS-Bot/tree/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70) · [本项目运行时来源](../modules/bot-runtime/SOURCE.json)

| 环节 | 上游做法 | 本项目的选择 |
| --- | --- | --- |
| 设置与新 Bot | 总览将缺模型、缺密钥和受阻 Bot 列在前方，并提供修复入口。 | 工作台首屏展示宿主确认尚未具备首条问候条件的 Bot，直接打开该 Bot 的绑定设置。入口使用已有模型、权限和资金校验。[设置总览源码](https://github.com/Fei-Craft/DS-Bot/blob/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70/ds-bot/src/client/settings-overview.js) |
| 查找与跳转 | 可从设置搜索 Bot、群聊、模型及设置项，也有历史消息搜索。 | 将已有工作台搜索延伸到原生聊天和侧栏，并加入线程、固定网页和 Bot 设置。以宿主提供的目录字段匹配，精确定位记录。搜索结果使用当前宿主的 Bot 和线程身份。[上游说明](https://github.com/Fei-Craft/DS-Bot/tree/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70#setup) |
| 聊天与上下文 | Bot 延续对话，上下文可分段。群聊分别记录各 Bot 的会话，新群聊首轮可能带入私聊摘要。 | 继续使用每个 Bot 的多条独立线程。搜到线程先定位目录行，用户打开时再由宿主确认会话归属。已归档线程仍按只读记录呈现。[上游群聊上下文](https://github.com/Fei-Craft/DS-Bot/tree/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70#group-and-private-chat-context) |
| 分工与任务 | 群聊支持明确委派、共享任务板和按证据验收的 Goal。 | 本项目用已有工作包、依赖、验收标准和执行回执衔接任务。搜索通过 Bot 与任务编号打开原工作包，结果不明时继续使用核对流程。[上游群聊功能](https://github.com/Fei-Craft/DS-Bot/tree/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70#group-chats) |
| 模型与 Agent | 本地 Agent 沿用自己的登录、模型和工具。 | 保留按 Bot 配置驱动、模型、预算和工作区的入口。搜索可以直接进入具体 Bot 的绑定页，仍由宿主决定实际执行权限。[上游本地 Agent](https://github.com/Fei-Craft/DS-Bot/tree/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70#local-agents) |
| 持久状态与回放 | 持续对话和定时任务要求状态跨重启保留。 | 线程目录、Bot 运行时切换和例行任务共用原子写入。遇短暂文件占用时只重试替换已写好的本地文件，远程输入照原回执处理。损坏的例行任务目录和执行日志会保留原文件。[上游数据说明](https://github.com/Fei-Craft/DS-Bot/tree/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70#data--privacy) |
| 外部入口与隐私 | 上游支持本地 API、MCP 和配对浏览器，并按入口设置授权。 | 这批接入工作限于工作台和已认证宿主通道。面向外部的接入需逐项确认身份、权限撤销及运维方式。本地事件、历史消息、凭据和固定网页的 URL 均不进入本次搜索索引。[上游安全模型](https://github.com/Fei-Craft/DS-Bot/blob/26ea17e6f12b216b5e9c3ddc1e78042bd3cc3a70/SECURITY_MODEL.md) |

线程归属、Bot 授权和远程回执由现有宿主接口确认。这一版沿用现有数据格式和路由包结构，可以在 0.85.0 的配置与既有记录上验证。
