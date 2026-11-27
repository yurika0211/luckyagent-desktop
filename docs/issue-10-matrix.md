# Issue #10 三端对照（2026-11-27）

实现完整度和验证证据分开。本机没有跑过图形窗口，所以下面没有一行计入最终功能对齐。

| 目的地 | 用户操作 | 安卓 | 接口 | 网页 | 桌面 | 完整度 | 验证证据 | 目标 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 聊天 | 输入一句纯文字并发送 | `ChatScreen.kt` `sendComposer` | `GET /api/v1/ws` 后 `type=chat` | `sendMessage` 走 `buildChatOutboundFrame`，带 `id`，`max_iterations` 为 0 | 壳不发送，只注入 `apiBase` | 部分实现 | 网页单测。无真机 | `luckyagent-desktop/web` |
| 聊天 | 掉线后手动重试，不重发上一句 | `enqueueOutboundMessage` 持久队列 | 无重放接口 | `onDisconnect` 留草稿，`decideRetry` 只探测 | 壳的 `stop` 只停自己拉起的进程 | 部分实现 | 单测。无真机 | `web` + `lh-host` |
| 基础设置 | 改外观 | `SettingsScreen.kt` `SettingsAppearanceCard` | 无，本地 | 主题按钮在 `App.tsx` | 不归 `lh` | 部分实现 | 代码审计 | 各端本地 |
| 服务器配置 | 只保存回环地址 | `SettingsEndpointCard` | 客户端配置 | `checkLoopbackAddress` | `accept_client_address` 只收 `127.0.0.1`、`localhost`、`::1` | 部分实现 | 单测。无真机 | `lh-host` |
| 任务 | 打开任务列表 | `TasksScreen.kt` | 现有 `lh` 任务接口 | `components/Tasks.tsx` | 壳无任务逻辑 | 部分实现 | 代码审计 | `web` |
| 后台黑板 | 打开黑板 | `BackgroundScreen.kt` | 现有黑板接口 | `components/Background.tsx` | 壳无黑板逻辑 | 部分实现 | 代码审计 | `web` |
| 定时 | 打开定时列表 | `CronScreen.kt` | 现有 cron 接口 | `components/Cron.tsx` | 壳无定时逻辑 | 部分实现 | 代码审计 | `web` |
| 执行轨迹 | 打开本轮轨迹 | `TrajectoryScreen.kt` | 现有轨迹接口 | `components/Trajectory.tsx` | 壳无轨迹逻辑 | 部分实现 | 代码审计 | `web` |
| 渠道 | 打开渠道 | `GatewaysScreen.kt` | 现有渠道接口 | `components/Gateways.tsx` | 壳无渠道逻辑 | 部分实现 | 代码审计 | `web` |
| 技能 | 打开技能列表 | `SkillsScreen.kt` | 现有技能接口 | `components/Skills.tsx` | 壳无技能逻辑 | 部分实现 | 代码审计 | `web` |
| 插件 | 打开插件 | `PluginsScreen.kt` | 现有插件接口 | `components/Plugins.tsx` | 壳无插件逻辑 | 部分实现 | 代码审计 | `web` |
| 记忆 | 打开记忆图 | `MemoryScreen.kt` | 现有记忆接口 | `components/MemoryGraph.tsx` | 壳无记忆逻辑 | 部分实现 | 代码审计 | `web` |

聊天类其余操作名称：新建会话、打开历史、改名、置顶、删除、停止本轮、斜杠命令、引用发送、附件发送、批准或拒绝、Lucky 多段、思维强度、断线重试发送、语音输入。

未决仍在：`lh` 健康正文没有产品名和协议版本。身份不匹配只在正文真的带了 `product` 且不是 `luckyagent` 时拒绝附着。没有新增协议字段。

Linux 真机：本轮没有打开窗口，没有发送真实聊天。
