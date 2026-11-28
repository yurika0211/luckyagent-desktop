# Issue #10 三端对照（2026-11-27）

实现完整度和验证证据分开。本机没有跑过图形窗口，所以下面没有一行计入最终功能对齐。

列按 #10 原文：安卓位置、接口、网页、桌面、缺失原因、目标仓库、验收条件。第一列 `#` 是编号，从 1 起。对齐表写「矩阵 #N」，不按文件行号。

假设，待用户确认：这些操作按安卓现有接口补齐，不新做协议。创建、暂停、删除、查看结果各自一行。

| # | 目的地 | 用户操作 | 安卓位置 | 接口 | 网页 | 桌面 | 缺失原因 | 目标仓库 | 验收条件 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 聊天 | 输入一句纯文字并发送 | `ChatScreen.kt` `sendComposer` | `GET /api/v1/ws` 后 `type=chat` | `App.tsx` `sendMessage` 走 `buildChatOutboundFrame`，带 `id`，`max_iterations` 为 0 | 壳不发送，只注入 `apiBase` | 无真窗口点击 | `luckyagent-desktop/web` | 网页单测 `plain text frame carries the input…`。真窗口：发出后活动里出现套接字帧 |
| 2 | 聊天 | 掉线后手动重试，不重发上一句 | `AppViewModel.kt` `enqueueOutboundMessage` | 无重放接口 | `onDisconnect` 留草稿，`decideRetry` 只探测 | 壳的 `stop` 只停自己拉起的进程 | 无真窗口点击 | `web` + `lh-host` | `retry does not resend a prior chat frame`。真窗口：重试后输入框原句仍在 |
| 3 | 聊天 | 新建会话 | `AppViewModel.kt` `createSession` | `POST /api/v1/sessions` | `App.tsx` `createSession` | 壳无会话逻辑 | 无真窗口点击 | `web` | 手动：右侧「新建会话」。断线时 `fetchRuntime rejects while lh is disabled…` |
| 4 | 聊天 | 打开历史 | `LuckyAgentApi.kt` 会话消息 GET | `GET /api/v1/sessions/{id}` | `App.tsx` `loadSessionHistory` | 壳无会话逻辑 | 无真窗口点击 | `web` | 手动：点会话行。更早消息的滚动位置保留 |
| 5 | 聊天 | 改名 | `AppViewModel.kt` `renameSession` | `PATCH /api/v1/sessions/{id}` | `App.tsx` `renameSession` | 壳无会话逻辑 | 无真窗口点击 | `web` | 手动：会话行铅笔按钮改名后列表更新 |
| 6 | 聊天 | 置顶 | `AppViewModel.kt` `setSessionPinned` | `PATCH /api/v1/sessions/{id}` `pinned` | `App.tsx` `pinSession` | 壳无会话逻辑 | 无真窗口点击 | `web` | 手动：图钉后该行排在前面 |
| 7 | 聊天 | 删除 | `AppViewModel.kt` `deleteSession` | `DELETE /api/v1/sessions/{id}` | `App.tsx` `deleteSession`，先确认 | 壳无会话逻辑 | 无真窗口点击 | `web` | 手动：垃圾桶后出现确认和取消 |
| 8 | 聊天 | 停止本轮 | `AppViewModel.kt` 取消当前轮 | 套接字 `type=cancel` | `App.tsx` `stopRun` | 壳不发套接字 | 无真窗口点击 | `web` | 手动：进行中点停止。无连接时只关本地一侧 |
| 9 | 聊天 | 斜杠命令 | `LuckyAgentApi.kt` `commands` | `POST /api/v1/commands` | `App.tsx` `runCommand` | 壳无命令逻辑 | 无真窗口点击 | `web` | 手动：输入 `/` 出命令面板，回车执行 |
| 10 | 聊天 | 引用发送 | `ChatMessageActions.kt` `buildOutboundMessage` | 套接字 `type=chat`，正文带引用块 | `surfaceOps.ts` `buildOutboundMessage`；`App.tsx` `quoteBubble` | 壳不组帧 | 无真窗口点击 | `web` | `a quote is prefixed and an empty quote is ignored` |
| 11 | 聊天 | 附件发送 | `LuckyAgentApi.kt` uploads | `POST /api/v1/uploads` 后随聊天帧 | `fileAccept.ts`；`App.tsx` `uploadAttachment` | 壳无上传逻辑 | 无真窗口点击 | `web` | `fileAccept.test.ts` |
| 12 | 聊天 | 批准或拒绝 | `AppViewModel.kt` `resolveApproval` | 套接字 `type=approval_response` | `surfaceOps.ts` `approvalFrame`；`App.tsx` `sendApproval` | 壳不发套接字 | 无真窗口点击 | `web` | `thinking effort cycles and approval needs an id` |
| 13 | 聊天 | Lucky 多段 | `ChatScreen.kt` `luckyComposerActions` | `POST /api/v1/commands`：`/lucky on\|status\|off\|cancel` | `surfaceOps.ts` `luckyComposerActions`；`App.tsx` `sendLucky` | 壳无命令逻辑 | 无真窗口点击 | `web` | `lucky commands keep the draft and only show while connected` |
| 14 | 聊天 | 思维强度 | `LuckyAgentApi.kt` `setModelEffort` | `PUT /api/v1/models/effort` | `surfaceOps.ts` `modelEffortRequest`；`App.tsx` 思维按钮 | 壳不发请求 | 无真窗口点击 | `web` | `thinking effort cycles and approval needs an id` |
| 15 | 聊天 | 语音输入 | `AppViewModel.kt` 按住说话 `HoldTalk` | 语音笔记作为聊天附件发出 | `surfaceOps.ts` `voiceInputAvailable` 固定 false，页面写「语音输入在桌面页不可用」 | 壳没有录音器 | 桌面页没有安卓录音器。解除条件是另开平台能力，不在本矩阵补网页操作 | `luckyagent-android`（录音） | `voice input stays unavailable on the desktop page`。真窗口见 `docs/manual-acceptance.md` |
| 16 | 基础设置 | 改外观 | `SettingsScreen.kt` `SettingsAppearanceCard` | 无，本地 | `App.tsx` 主题按钮，写入 `lh-gui-theme` | 不归 `lh` | 无真窗口点击 | 各端本地 | 手动：侧栏太阳或月亮图标切换 |
| 17 | 服务器配置 | 只保存回环地址 | `SettingsEndpointCard` | 客户端配置 | 桌面壳仍只让页面对回环地址带密钥，公网走壳转发。用户 2026-11-28 决定：没有壳时，连接弹层可填 http(s) URL 和 token，直接连公网 | `accept_client_address` 只收 `127.0.0.1`、`localhost`、`::1`。壳不因浏览器模式改监听 | 无真窗口点击。生产静态页的聊天套接字仍受 lh 的 Origin 同源限制，开发服务器用 `/browser-ws` 补头 | `lh-host` + `web` | `non-loopback addresses are rejected…`、`browser mode attaches the key on a public host…` |
| 18 | 任务 | 打开任务列表 | `TasksScreen.kt` | `GET /api/v1/tasks` | `components/Tasks.tsx` `loadTasks` | 壳无任务逻辑 | 无真窗口点击 | `web` | 手动：任务页能看到列表或空状态 |
| 19 | 任务 | 查看黑板 | `TasksScreen.kt` 黑板 | `GET /api/v1/agents/blackboard` | `components/Tasks.tsx` `loadBoard` | 壳无黑板逻辑 | 无真窗口点击 | `web` | 手动：任务页点「黑板」 |
| 20 | 后台黑板 | 打开黑板 | `BackgroundScreen.kt` | `GET /api/v1/autonomy/dashboard` | `components/Background.tsx` `loadDashboard` | 壳无黑板逻辑 | 无真窗口点击 | `web` | 手动：多 agent 画布页点刷新 |
| 21 | 定时 | 打开定时列表 | `CronScreen.kt` | `GET /api/v1/cron` | `components/Cron.tsx` `loadJobs` | 壳无定时逻辑 | 无真窗口点击 | `web` | 手动：定时页能看到列表或空状态 |
| 22 | 定时 | 创建 | `CronScreen.kt` 新建 | `POST /api/v1/cron` | `components/Cron.tsx` `createJob` | 壳无定时逻辑 | 无真窗口点击 | `web` | 手动：定时页新建后列表多一条 |
| 23 | 定时 | 暂停 | `CronScreen.kt` 暂停 | `POST /api/v1/cron/{id}/pause` | `components/Cron.tsx` `act` `pause` | 壳无定时逻辑 | 无真窗口点击 | `web` | 手动：暂停后该项标为暂停 |
| 24 | 定时 | 恢复 | `CronScreen.kt` 恢复 | `POST /api/v1/cron/{id}/resume` | `components/Cron.tsx` `act` `resume` | 壳无定时逻辑 | 无真窗口点击 | `web` | 手动：恢复后该项重新计时 |
| 25 | 定时 | 删除 | `CronScreen.kt` 删除 | `DELETE /api/v1/cron/{id}` | `components/Cron.tsx` `remove`，先确认 | 壳无定时逻辑 | 无真窗口点击 | `web` | 手动：删除前确认，确认后该项消失 |
| 26 | 执行轨迹 | 打开本轮轨迹 | `TrajectoryScreen.kt` | `GET /api/v1/sessions/{id}/tools` | `components/Trajectory.tsx` `loadTrace` | 壳无轨迹逻辑 | 无真窗口点击 | `web` | 手动：本轮轨迹页刷新能看到步骤或空状态 |
| 27 | 执行轨迹 | 导出 | `TrajectoryScreen.kt` 导出 | 同上，网页本地导出 | `components/Trajectory.tsx` `exportTrace` | 壳无轨迹逻辑 | 无真窗口点击 | `web` | 手动：点导出得到一份轨迹文件 |
| 28 | 渠道 | 打开渠道 | `GatewaysScreen.kt` | `GET /api/v1/gateways` | `components/Gateways.tsx` `loadGateways` | 壳无渠道逻辑 | 无真窗口点击 | `web` | 手动：渠道页能看到列表或空状态 |
| 29 | 渠道 | 启动 Telegram | `GatewaysScreen.kt` 启动 | `POST /api/v1/gateways/telegram/start` | `components/Gateways.tsx` `startTelegram` | 壳无渠道逻辑 | 无真窗口点击 | `web` | 手动：填写令牌后启动，状态变为运行 |
| 30 | 渠道 | 停止 | `GatewaysScreen.kt` 停止 | `POST /api/v1/gateways/{name}/stop` | `components/Gateways.tsx` `stopGateway` | 壳无渠道逻辑 | 无真窗口点击 | `web` | 手动：运行中才能停止，停止后不再运行 |
| 31 | 技能 | 打开技能列表 | `SkillsScreen.kt` | `GET /api/v1/skills` | `components/Skills.tsx` `loadSkills` | 壳无技能逻辑 | 无真窗口点击 | `web` | 手动：技能页能看到列表或「还没有」 |
| 32 | 技能 | 启用 | `SkillsScreen.kt` 启用 | `POST /api/v1/skills/{name}/enable` | `components/Skills.tsx` `act` `enable` | 壳无技能逻辑 | 无真窗口点击 | `web` | 手动：启用后该项标为启用 |
| 33 | 技能 | 停用 | `SkillsScreen.kt` 停用 | `POST /api/v1/skills/{name}/disable` | `components/Skills.tsx` `act` `disable` | 壳无技能逻辑 | 无真窗口点击 | `web` | 手动：停用后该项标为停用 |
| 34 | 技能 | 安装 | `SkillsScreen.kt` 安装 | `POST /api/v1/skills/install` | `components/Skills.tsx` `startInstall`，先确认 | 壳无技能逻辑 | 无真窗口点击 | `web` | 手动：安装前有确认 |
| 35 | 技能 | 卸载 | `SkillsScreen.kt` 卸载 | `POST /api/v1/skills/{name}/uninstall` | `components/Skills.tsx` `uninstall` | 壳无技能逻辑 | 无真窗口点击 | `web` | 手动：卸载后该项消失或标为未安装 |
| 36 | 技能 | 回滚 | `SkillsScreen.kt` 回滚 | `POST /api/v1/skills/{name}/rollback` | `components/Skills.tsx` `rollback` | 壳无技能逻辑 | 无真窗口点击 | `web` | 手动：有历史版本时回滚到上一份 |
| 37 | 插件 | 打开插件 | `PluginsScreen.kt` | `GET /api/v1/plugins` | `components/Plugins.tsx` `loadPlugins` | 壳无插件逻辑 | 无真窗口点击 | `web` | 手动：插件页能看到列表或空状态 |
| 38 | 插件 | 安装 | `PluginsScreen.kt` 安装 | `POST /api/v1/plugins` | `components/Plugins.tsx` `install` | 壳无插件逻辑 | 无真窗口点击 | `web` | 手动：安装后列表多一条 |
| 39 | 插件 | 启用 | `PluginsScreen.kt` 启用 | `POST /api/v1/plugins/{name}/enable` | `components/Plugins.tsx` `toggle` | 壳无插件逻辑 | 无真窗口点击 | `web` | 手动：启用后该项标为启用 |
| 40 | 插件 | 停用 | `PluginsScreen.kt` 停用 | `POST /api/v1/plugins/{name}/disable` | `components/Plugins.tsx` `toggle` | 壳无插件逻辑 | 无真窗口点击 | `web` | 手动：停用后该项标为停用 |
| 41 | 插件 | 更新 | `PluginsScreen.kt` 更新 | `POST /api/v1/plugins/{name}/update` | `components/Plugins.tsx` `update` | 壳无插件逻辑 | 无真窗口点击 | `web` | 手动：更新后出现结果。需重启时写「这些改动需要重启运行时」 |
| 42 | 插件 | 删除 | `PluginsScreen.kt` 删除 | `DELETE /api/v1/plugins/{name}` | `components/Plugins.tsx` `remove` | 壳无插件逻辑 | 无真窗口点击 | `web` | 手动：删除后该项消失 |
| 43 | 记忆 | 打开记忆图 | `MemoryScreen.kt` | `GET /api/v1/memory/graph` | `components/MemoryGraph.tsx` `loadGraph` | 壳无记忆逻辑 | 无真窗口点击 | `web` | 手动：记忆页能看到图或空状态 |
| 44 | 记忆 | 检索 | `MemoryScreen.kt` 检索 | `GET /api/v1/memory/recall/trace` | `components/MemoryGraph.tsx` `runTraceQuery` | 壳无记忆逻辑 | 无真窗口点击 | `web` | 手动：输入检索词后看到命中或空结果 |
| 45 | 记忆 | 选中节点 | `MemoryScreen.kt` 点节点 | 无额外写入 | `components/MemoryGraph.tsx` 选中节点 | 壳无记忆逻辑 | 无真窗口点击 | `web` | 手动：点一个节点后详情跟着变 |
| 46 | 基础设置 | 读取 | `LuckyAgentApi.kt` config GET | `GET /api/v1/config` | `components/Settings.tsx` `loadConfig` | 壳不读写 lh 配置正文 | 无真窗口点击 | `web` | 手动：基础设置页能看到当前配置 |
| 47 | 基础设置 | 暂存 | `SettingsScreen.kt` 未保存草稿 | 无 | `components/Settings.tsx` 本地草稿 | 壳不暂存 | 无真窗口点击 | `web` | 手动：改几项但未保存，刷新前提示还在 |
| 48 | 基础设置 | 保存；需重启项只提示 | `LuckyAgentApi.kt` config PUT | `PUT /api/v1/config` | `components/Settings.tsx` `saveConfig` | 壳不自动重启 | 无真窗口点击 | `web` | 手动：保存后活动记录写「即时项已经生效。需要重启的项只在这里提示，不会自动重启。」 |
| 49 | 连接 | 断线期间仍可改连接、外观，并查看活动记录 | 安卓断线仍留设置页 | 无 lh 请求 | 连接弹层和主题按钮不走 `fetchRuntime` | 壳保持窗口 | 无真窗口点击 | `web` | 手动：断开后仍能打开连接弹层和切换深浅色 |
| 50 | 连接 | 不引入离线队列、自动重放、离线同步 | 安卓有持久队列；桌面明确不做 | 无重放接口 | `decideRetry` 的 `replayChat` 固定 false | 壳不补发 | 按 #10 明确不做 | `web` | `retry does not resend a prior chat frame` |
| 51 | 进程 | 聊天进行中重启前明示中断风险 | 安卓不代重启桌面拉起的 lh | 无 | `surfaceOps.ts` `restartPrompt`；`App.tsx` `askRestart` / `confirmRestart` | `lh-host` `replace_owned`；`main.rs` `restart_desktop_lh` | 无真窗口点击。`src-tauri` 本机未编译 | `lh-host` + `web` | `restart warns while work is running…`；`replace_owned_timeout_stops_only_the_new_child`；`replace_owned_early_exit_keeps_the_original` |
| 52 | 进程 | 附着实例只提示用户自行重启 | 无桌面停止权 | 无 | `restartPrompt` 在 `attached` / `none` 时不给确认 | `restart_owned` 为 false 时 `replace_owned` 不碰进程 | 无真窗口点击 | `lh-host` + `web` | `second_launch_does_not_claim…` 断言附着不能重启。真窗口：没有「确认重启」 |

未决仍在：`lh` 健康正文没有产品名和协议版本。身份不匹配只在正文真的带了 `product` 且不是 `luckyagent` 时拒绝附着。没有新增协议字段。

Linux 真机：本轮没有打开窗口，没有发送真实聊天。
