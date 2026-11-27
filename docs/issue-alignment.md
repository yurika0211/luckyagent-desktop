# 需求对齐（2026-11-27）

核对对象：`yurika0211/luckyagent-desktop` 的 #11、#10、#6、#1。代码在 worktree `scratch/2026-11-27/desktop-remote-bridge`，起点 `61e3a93`，已 `git merge origin/main`。

状态只写 `done` / `todo` / `blocked`。`done` 表示本仓有实现和自动化或可复现的手动步骤。Linux 真窗口没有在这台机器上打开过，所以 #10 的「最终功能对齐」仍不算完成。

## #10 与 #11 的冲突

#10「明确不做」禁止局域网或公网访问，地址只允许 `127.0.0.1`、`localhost`、`::1`。#11 要求桌面端连公网 lh（例如 `gf.shiokou.asia`）。

当前方案同时满足，不改两边原文：

- 页面的聊天套接字和接口请求只打 `127.0.0.1:19091`。页面地址栏、状态行和日志不出现密钥。
- 桌面壳读已保存的公网地址和密钥，由壳向上游加 `Authorization: Bearer` 或 `X-API-Key`。
- 回环地址不经过转发，直接连本机 `lh`。`lh` 的监听地址仍只允许回环（`validate_bind`）。
- 独立浏览器打开公网地址时不启转发，页面报「公网地址要在桌面窗口里连接」。

## #11 桌面端连接公网 lh

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 页面加载后壳读取已保存的服务地址和客户端密钥 | #11 做法 | `src-tauri/src/main.rs` `watch_remote_snapshot` / `REMOTE_SNAPSHOT_JS` | 手动：桌面窗口写入 `lh-gui-api-base` 后约 400ms 壳重读。无图形窗口，未在本机点过 | done |
| 非回环地址在 `127.0.0.1:19091` 开转发，壳向上游带密钥 | #11 做法 | `src-tauri/src/remote_bridge.rs` `start` / `auth_header` / `write_upgrade` | `loopback_stays_direct`、`auth_header_trims_and_picks_one` | done |
| 页面聊天套接字和接口请求走本机转发 | #11 做法 | `web/src/App.tsx` `connect` / `fetchRuntime`；`pageMayAttachKey` 让公网请求不自带密钥 | `non-loopback addresses are rejected and loopback with a port is kept` | done |
| 回环地址直接连接，不经过转发 | #11 做法 | `remote_bridge.rs` `needs_bridge`；`App.tsx` `connect` 的 else 分支 | 同上，以及 `needsRemoteBridge('http://127.0.0.1:9090') === false` | done |
| 密钥不进日志、状态行或页面地址栏 | #11 做法 | `remote_bridge.rs` `auth_header` 只放请求头；`App.tsx` `pushActivity` 的连接文案是套接字地址 | 手动：连接活动只含 `ws://127.0.0.1:19091/api/v1/ws?session=…`。密钥红线靠代码审计 | done |
| 按安卓同一套选头、推导地址并切换主机 | #11 后续提交 `61e3a93` | `connectionPolicy.ts` `authHeader` / `deriveWsUrl` / `connectionForHost`；Rust 侧同名函数。上游握手密钥由 `fresh_websocket_key` 现取，不用 RFC 示例 | `auth header trims…`、`ws url follows the android scheme map…`、`a host change drops a copied key…`；Rust `host_switch_drops_the_previous_key`、`a_fresh_key_is_16_bytes_and_not_the_rfc_sample` | done |
| 401/403 不自动重连，其他断线按安卓间隔重连 | `61e3a93` 对齐安卓 | `connectionPolicy.ts` `isAuthFailure` / `reconnectDelayMs`；`App.tsx` `connect` 的 `close` | `reconnect delay matches android…`；Rust `reconnect_delay_and_auth_status_match_android` | done |
| 连接过程偏慢 | #11 已知问题 | 未改 | — | blocked：#11 写明这一轮不处理。解除条件：另开问题要求做速度 |

## #10 连接、进程、配置、密钥

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 掉线保留窗口、页面和未发送输入，显示断开并提供手动重试 | #10 连接与进程 | `connectionPolicy.ts` `onDisconnect`；`App.tsx` `connect` 的 `close` 与侧栏「重试」 | `unsent input survives disconnect and retry is offered` | done |
| 已加载内容标明不是最新；依赖 lh 的查询和写入禁用 | #10 连接与进程 | `App.tsx` `connect` 的 `close` 用 `lhWritesEnabled` 保持禁用；`fetchRuntime` 在 `lhDisabled` 时抛错；侧栏 `.stale-note` | `fetchRuntime stays off while lh is disabled` | done |
| lh 是唯一来源；恢复后重取当前页，旧连接未完成请求失效 | #10 连接与进程 | `App.tsx` `connect` 的 `generation` 与 `applySnapshotRefresh` | `stale in-flight refresh is dropped and drafts stay` | done |
| 草稿、未提交表单和滚动位置不被刷新覆盖 | #10 连接与进程 | `applySnapshotRefresh` | 同上 | done |
| 重试只重新探测，不重放聊天，且不并发拉起 | #10 连接与进程 | `decideRetry` / `beginRetry`；`lh-host` `guard_start` | `retry does not resend a prior chat frame`、`a second retry does not start while one is in flight`；`second_launch_does_not_claim_and_crash_rediscovery_has_no_stop` | done |
| 可达与鉴权分开；只有明确凭证错误才引导改 API key | #10 连接与进程 | `classifyFailure` | `the six failure classes stay distinct and HTTP 403 is not a bad key` | done |
| 失败分六类；HTTP 403 不是密钥错误 | #10 连接与进程 | `classifyFailure` | 同上 | done |
| 第二个启动聚焦已有实例；单实例只限制进程管理权 | #10 连接与进程 | `lh-host` `try_lock_instance`；`src-tauri/src/main.rs` `setup` | `second_launch_does_not_claim…`。聚焦窗口无图形验证 | done |
| 崩溃后重新发现，不继承停止权；健康且身份匹配的回环服务一律附着 | #10 连接与进程 | `lh-host` `rediscover` / `start` | `second_launch_does_not_claim…`、`health_200_attaches_without_spawn` | done |
| 发送密钥前确认身份；不匹配则不发密钥、不装网页、不停占用进程 | #10 连接与进程 | `lh-host` `decide_identity` / `gate_attach`；`start` 在 product 不匹配时返回 | `identity_mismatch_refuses_key_ui_and_stop` | done |
| 产品标识不是密码学认证；不新增协议字段 | #10 未决 | `identity_from_health_body` 只读已有 `product` | 同上。健康正文今天没有 product，未标记的健康服务仍附着 | done |
| 端口空闲才拉起；只能重启本次拉起的 lh | #10 连接与进程 | `start` / `restart_owned` / `stop` | `refused_spawns_with_addr_and_stop_kills`、`occupied_non_health_skips_to_next_port` | done |
| 地址只允许三个回环名（页面保存的客户端地址） | #10 配置与密钥 | `checkLoopbackAddress`；`lh-host` `accept_client_address` | `non-loopback addresses…`、`client_address_allows_only_three_names` | done |
| lh 监听不绑非回环 | #10 / #1 | `validate_bind` | `reject_non_loopback_bind` | done |
| 公网地址由壳代连，页面仍只连回环转发 | #11 做法，用来满足上一条与 #11 | 见 #11 表 | 见 #11 表 | done |
| 首次发现网页密钥时迁入系统安全存储，读回成功才删网页副本 | #10 配置与密钥 | `keyMigration.ts` `planKeyMigration` / `webCopyMayBeDeleted`；`App.tsx` `migrateDesktopKey`；`main.rs` `save_desktop_key` | `web key is deleted only after a matching read-back`、`equal copies drop the web copy…`。Secret Service 本身未在本机写入 | done |
| 两份密钥冲突时暂停，只能保留现有或改用旧网页密钥；未解决时只用安全存储 | #10 配置与密钥 | `planKeyMigration` / `keyInUse` / `chooseKeyConflict` | `a conflict uses only the stored key until the user chooses` | done |
| 选择只展示脱敏；日志不得出现密钥 | #10 配置与密钥 | `redactKey` | `redaction never returns the secret` | done |
| 独立浏览器保持原行为 | #10 配置与密钥 | `migrateDesktopKey` 在没有 `window.luckyDesktop` 时直接返回 | 手动：浏览器里没有 `luckyDesktop`，`lh-gui-api-key` 留在 localStorage | done |
| 11 个目的地拆到用户操作的对照矩阵 | #10 第一份交付物 | `docs/issue-10-matrix.md` 为第一份；其余操作在上一张「#10 其余用户操作」表 | 该表每一行的测试名或手动步骤 | done。假设，待用户确认：矩阵按这张表算拆完 |
| 只有 Linux 真机验收通过的操作计入最终对齐 | #10 验收 | 代码路径已有。真窗口步骤在 `docs/manual-acceptance.md` | 本机未跑 | blocked：本机没有 webkit。解除条件：装好 `libwebkit2gtk-4.1-0` 后按 `docs/manual-acceptance.md` 点完 |
| Linux 安全存储具体实现 | #10 未决 | `lh-host/src/secret_store.rs` `SessionSecret`，会话总线 Secret Service | `write_and_read_back_keeps_the_secret_only_when_it_matches` | done。假设，待用户确认：就用这一份，不再换实现 |
| 聊天进行中重启前明示中断风险；附着实例只提示用户自行重启 | #10 连接与进程 | `surfaceOps.ts` `restartPrompt`；`App.tsx` `askRestart` / `confirmRestart`；`lh-host` `replace_owned`；`main.rs` `restart_desktop_lh` | `restart warns while work is running…`；`replace_owned_keeps_the_child_when_the_binary_is_missing` | done |
| 11 个目的地的其余用户操作 | #10 第一份交付物；`issue-10-matrix.md` 聊天类其余操作名称 | 见下一张表 | 见下一张表 | done |

## #10 其余用户操作

假设，待用户确认：这些操作按安卓现有接口补齐，不新做协议。创建、暂停、删除、查看结果各自一行。

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 新建会话 | 矩阵聊天类 | `App.tsx` `createSession`，`POST /v1/sessions` | 手动：右侧「新建会话」。断线时 `fetchRuntime` 拒绝 | done |
| 打开历史 | 矩阵聊天类 | `App.tsx` `loadSessionHistory` | 手动：点会话行。`keepScrollRef` 保留更早消息的滚动位置 | done |
| 改名 | 矩阵聊天类 | `App.tsx` `renameSession` | 手动：会话行铅笔按钮 | done |
| 置顶 | 矩阵聊天类 | `App.tsx` `pinSession` | 手动：图钉按钮，置顶行排在前面 | done |
| 删除 | 矩阵聊天类 | `App.tsx` `deleteSession`，先确认 | 手动：垃圾桶后出现确认和取消 | done |
| 停止本轮 | 矩阵聊天类 | `App.tsx` `stopRun`，套接字 `type=cancel` | 手动：进行中点停止。无连接时只关本地一侧 | done |
| 斜杠命令 | 矩阵聊天类 | `App.tsx` `runCommand`，`POST /v1/commands` | 手动：输入 `/` 出命令面板，回车执行 | done |
| 引用发送 | 矩阵聊天类；安卓 `buildOutboundMessage` | `surfaceOps.ts` `buildOutboundMessage`；`App.tsx` `quoteBubble` | `a quote is prefixed and an empty quote is ignored` | done |
| 附件发送 | 矩阵聊天类；#4 | `fileAccept.ts`；`App.tsx` `uploadAttachment` | `fileAccept.test.ts` | done |
| 批准或拒绝 | 矩阵聊天类；安卓 `resolveApproval` | `surfaceOps.ts` `approvalFrame`；`App.tsx` `sendApproval` | `thinking effort cycles and approval needs an id` | done |
| Lucky 多段 | 矩阵聊天类；安卓 `luckyComposerActions` | `surfaceOps.ts` `luckyComposerActions`；`App.tsx` `sendLucky` | `lucky commands keep the draft and only show while connected` | done |
| 思维强度 | 矩阵聊天类；安卓 `PUT /api/v1/models/effort` | `surfaceOps.ts` `modelEffortRequest`；`App.tsx` 思维按钮 | `thinking effort cycles and approval needs an id` | done |
| 断线重试不重发上一句 | 矩阵聊天类 | `decideRetry` | `retry does not resend a prior chat frame` | done |
| 语音输入 | 矩阵聊天类；安卓按住说话 | `surfaceOps.ts` `voiceInputAvailable` 固定 false | `voice input stays unavailable on the desktop page` | blocked：桌面页没有安卓录音器。解除条件是另开平台能力，不在 #10 的网页操作里补 |
| 改外观 | #10 基础设置 | `App.tsx` 主题按钮，写入 `lh-gui-theme` | 手动：侧栏太阳或月亮图标 | done |
| 只保存回环地址；公网改走壳 | #10 服务器配置；#11 | `checkLoopbackAddress`；`needsRemoteBridge` | `non-loopback addresses are rejected…` | done |
| 打开任务并查看黑板 | #10 任务 | `components/Tasks.tsx` `loadTasks` / `loadBoard` | 手动：任务页点「黑板」 | done |
| 打开后台黑板 | #10 后台黑板 | `components/Background.tsx` `loadDashboard` | 手动：多 agent 画布页点刷新 | done |
| 定时的打开、创建、暂停、恢复、删除 | #10 定时；计划写明创建、暂停、删除单独验收 | `components/Cron.tsx` `loadJobs` / `createJob` / `act` / `remove` | 手动：定时页新建、暂停、删除前确认 | done |
| 打开本轮轨迹并导出 | #10 执行轨迹 | `components/Trajectory.tsx` `loadTrace` / `exportTrace` | 手动：本轮轨迹页刷新和导出 | done |
| 渠道的打开、启动 Telegram、停止 | #10 渠道 | `components/Gateways.tsx` `loadGateways` / `startTelegram` / `stopGateway` | 手动：渠道页填写令牌后启动，运行中才能停止 | done |
| 技能的打开、启用、停用、安装、卸载、回滚 | #10 技能 | `components/Skills.tsx` `loadSkills` / `act` / `startInstall` / `uninstall` / `rollback` | 手动：技能页对应按钮。安装前有确认 | done |
| 插件的打开、安装、启用、停用、更新、删除 | #10 插件 | `components/Plugins.tsx` `loadPlugins` / `install` / `toggle` / `update` / `remove` | 手动：插件页。需重启时出现「这些改动需要重启运行时」 | done |
| 记忆的打开、检索、选中节点 | #10 记忆 | `components/MemoryGraph.tsx` `loadGraph` / `runTraceQuery` | 手动：记忆页刷新和检索 | done |
| 基础设置读取、暂存、保存；需重启项只提示 | #10 配置与地址 | `components/Settings.tsx` `loadConfig` / `saveConfig` | 手动：保存后活动记录写「即时项已经生效。需要重启的项只在这里提示」 | done |
| 断线期间仍可改连接、外观，并查看活动记录 | #10 连接与进程 | 连接弹层和主题按钮不走 `fetchRuntime`；活动记录在侧栏 | 手动：断开后仍能打开连接弹层和切换深浅色 | done |
| 不引入离线队列、自动重放、离线同步 | #10 明确不做 | `decideRetry` 的 `replayChat` 固定 false | `retry does not resend a prior chat frame` | done |

## #6 左导航 / 中聊天 / 右会话

对照已有提交 `b24e8c8`、`b28ad24`、`71a1b2e`（#7）。

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 宽窗口同时看到左导航、中聊天、右会话 | #6 验收 | `styles.css` `.sidebar` / `.main` / `.session-pane`；`initialRails` | `initialRails(1440)` | done |
| 窄窗口导航从左打开、会话从右打开，聊天留在中间 | #6 验收 | `.sidebar-hidden` 负左边距，`.session-pane` 负右边距；`initialRails` | `initialRails(820)` | done |
| 导航项为聊天、定时、渠道、插件、技能、服务器配置、基础设置 | #6 导航内容 | `App.tsx` `.nav` | 手动看 `App.tsx` 导航按钮顺序 | done |
| 多出来的 Tasks、Background、Trajectory、Memory 留在「更多」 | #6 导航内容 | `App.tsx` `.nav-group`「更多」 | 同上 | done |
| 服务器配置只留入口，不做配置页 | #6 导航内容 | 导航按钮 `disabled` | 同上 | done |
| 思考和工具收成折叠；取消、失败保留结束文案 | #7 正文（#6 的实现说明） | `chatTimeline.ts` `buildChatTimeline` / `processFoldLabel` | `chatTimeline.test.ts` | done |
| 不改成手指滑动翻页；不改上传和会话协议 | #6 范围 | 布局是栏位显隐，没有 pager | 代码审计 | done |

## #1 规划核对（不扩展）

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 仓库只做窗口和进程管理 | #1 验收 | Tauri 壳 + `lh-host`；页面在 `web/` | 代码审计 | done |
| 不监听非回环地址 | #1 验收 | `validate_bind`；转发只绑 `127.0.0.1:19091` | `reject_non_loopback_bind`、`loopback_stays_direct` | done |
| 自行拉起的 lh 随窗口退出 | #1 验收 / M1 评论 | `stop` 只杀 `owns_stop` 的进程组 | `refused_spawns_with_addr_and_stop_kills` | done |
| 外部已有 lh 不被杀掉 | #1 验收 | `stop` 对附着直接返回 | `attach_exit_leaves_server_running` | done |
| 失败时窗口里有错误，不是白屏 | #1 验收 | `push_status` / `setLhStatus`；页面活动记录 | 占位页路径有；真窗口未开 | done |
| 四个现有 GUI 页面在窗口内可用 | #1 验收 / M2 | `web/` 已装入聊天、技能、记忆、渠道 | 本机未跑 | blocked：本机没有 webkit。解除条件：按 `docs/manual-acceptance.md` 的「#1 四个页面」点完 |

## 本轮提交

- `24bb39b` 合并 `origin/main`（#8 的三笔中文文案）
- `8e16272` `fix(#10)` 断线后停用依赖 lh 的查询
- `994ed3e` `feat(#10)` 网页密钥写入安全存储后才删除副本
- `39de623` `fix(#11)` 公网握手使用新的 WebSocket 密钥
- 本轮待提交：#10 其余用户操作与重启确认；对齐表与真窗口步骤

## 检查（2026-11-27）

- `npm test --prefix web`：48 passed，0 failed
- `npm run typecheck --prefix web`：通过
- `npm run build --prefix web`：通过
- `cargo test --locked --manifest-path lh-host/Cargo.toml -- --test-threads=1`：本轮补 `replace_owned` 后重跑
- `cargo test` 单独编译 `remote_bridge.rs`（临时 crate，不带 GTK）：8 passed，0 failed
- `cargo check --locked --manifest-path src-tauri/Cargo.toml`：失败。本机没有 `gobject-2.0.pc`，也没有 sudo，装不了 `libglib2.0-dev` / `libwebkit2gtk-4.1-dev`。`src-tauri` 整包因此没有编过。CI 的 `cargo-check` job 会装这些库。`restart_desktop_lh` 没有在本机编译。
