# 需求对齐（2026-11-27）

核对对象：`yurika0211/luckyagent-desktop` 的 #11、#10、#6、#1。代码在 worktree `scratch/2026-11-27/desktop-remote-bridge`，起点 `61e3a93`，已 `git merge origin/main`。

状态只写 `done` / `todo` / `blocked`。`done` 表示本仓有实现和自动化或可复现的手动步骤。Linux 真窗口没有在这台机器上打开过，所以 #10 的「最终功能对齐」仍不算完成。

## #10 与 #11 的冲突

#10「明确不做」禁止局域网或公网访问，地址只允许 `127.0.0.1`、`localhost`、`::1`。#11 要求桌面端连公网 lh（例如 `gf.shiokou.asia`）。

当前方案同时满足，不改两边原文：

- 页面的聊天套接字和接口请求只打 `127.0.0.1:19091`。页面地址栏、状态行和日志不出现密钥。
- 桌面壳读已保存的公网地址和密钥，由壳向上游加 `Authorization: Bearer` 或 `X-API-Key`。
- 回环地址不经过转发，直接连本机 `lh`。`lh` 的监听地址仍只允许回环（`validate_bind`）。
- 桌面壳里，页面不直连公网。独立浏览器的规则在 2026-11-28 改过，见下方「纯浏览器」。

## 纯浏览器（2026-11-28）

用户决定：没有桌面壳、没有 `window.luckyDesktop` 时，页面可以填写 lh 的 URL 和 token，直接连接，包括 `https://gf.shiokou.asia` 这类公网地址。有桌面壳时，页面仍只连 `127.0.0.1:19091`，密钥由壳添加并进安全存储。

2026-11-28 对 `https://gf.shiokou.asia` 做了 OPTIONS 预检。`Origin: http://localhost:5173` 与 `http://127.0.0.1:5173` 都返回 204，并回显该 Origin，允许 `Authorization` 和 `X-API-Key`。所以浏览器的 HTTP 请求直接发往填写的地址，不经 Vite 的 `/lh-api`。

浏览器 WebSocket 不能带上述请求头，lh 也不读 query 里的密钥，且套接字的 Origin 必须与目标主机相同。开发服务器因此增加 `/browser-ws`：token 放在 `lh_browser_auth` cookie，由 Vite 在转发时写成请求头。生产环境的静态页没有这个中间件；目标 lh 若不接受页面 Origin 的套接字升级，聊天通道连不上。HTTP 仍按上面的 CORS 结果直连。

## #11 桌面端连接公网 lh

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 页面加载后壳读取已保存的服务地址和客户端密钥 | #11 做法 | `src-tauri/src/main.rs` `watch_remote_snapshot` / `REMOTE_SNAPSHOT_JS` | 手动：桌面窗口写入 `lh-gui-api-base` 后约 400ms 壳重读。无图形窗口，未在本机点过 | done |
| 非回环地址在 `127.0.0.1:19091` 开转发，壳向上游带密钥 | #11 做法 | `src-tauri/src/remote_bridge.rs` `start` / `auth_header` / `write_upgrade` | `loopback_stays_direct`、`auth_header_trims_and_picks_one` | done |
| 桌面壳里，页面聊天套接字和接口请求走本机转发，公网请求不自带密钥 | #11 做法 | `web/src/App.tsx` `connect` / `fetchRuntime`；`pageMayAttachKey(base, true)` | `browser mode attaches the key on a public host and the shell still bridges without it` | done |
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
| lh 是唯一来源；恢复后重取当前页，旧连接未完成请求失效 | #10 连接与进程 | `App.tsx` `connect` 的 `generation`（旧连接的 open/close 直接返回）；连上后由 `connected` effect 重取会话列表和运行面板 | `stale in-flight refresh is dropped and drafts stay` | done |
| 草稿、未提交表单和滚动位置不被刷新覆盖 | #10 连接与进程 | `connectionPolicy.ts` `applySnapshotRefresh` 规则；连上后的重取只写会话列表和运行面板，不碰输入框和滚动 | 同上 | done |
| 重试只重新探测，不重放聊天，且不并发拉起 | #10 连接与进程 | `decideRetry` / `beginRetry`；`lh-host` `guard_start` | `retry does not resend a prior chat frame`、`a second retry does not start while one is in flight`；`second_launch_does_not_claim_and_crash_rediscovery_has_no_stop` | done |
| 可达与鉴权分开；只有明确凭证错误才引导改 API key | #10 连接与进程 | `classifyFailure` | `the six failure classes stay distinct and HTTP 403 is not a bad key` | done |
| 失败分六类；HTTP 403 不是密钥错误 | #10 连接与进程 | `classifyFailure` | 同上 | done |
| 第二个启动聚焦已有实例；单实例只限制进程管理权 | #10 连接与进程 | `lh-host` `try_lock_instance`；`src-tauri/src/main.rs` `setup` | `second_launch_does_not_claim…`。聚焦窗口无图形验证 | done |
| 崩溃后重新发现，不继承停止权；健康且身份匹配的回环服务一律附着 | #10 连接与进程 | `lh-host` `rediscover` / `start` | `second_launch_does_not_claim…`、`health_200_attaches_without_spawn` | done |
| 发送密钥前确认身份；不匹配则不发密钥、不装网页、不停占用进程 | #10 连接与进程 | `lh-host` `decide_identity` / `gate_attach`；`start` 在 product 不匹配时返回 | `identity_mismatch_refuses_key_ui_and_stop` | done |
| 产品标识不是密码学认证；不新增协议字段 | #10 未决 | `identity_from_health_body` 只读已有 `product` | 同上。健康正文今天没有 product，未标记的健康服务仍附着 | done |
| 端口空闲才拉起；只能重启本次拉起的 lh | #10 连接与进程 | `start` / `restart_owned` / `stop` | `refused_spawns_with_addr_and_stop_kills`、`occupied_non_health_skips_to_next_port` | done |
| 桌面壳保存的客户端地址仍只允许三个回环名；壳自己的监听不变 | #10 配置与密钥 | `checkLoopbackAddress`；`lh-host` `accept_client_address` | `non-loopback addresses…`、`client_address_allows_only_three_names` | done |
| lh 监听不绑非回环 | #10 / #1 | `validate_bind` | `reject_non_loopback_bind` | done |
| 公网地址由壳代连，页面仍只连回环转发 | #11 做法，用来满足上一条与 #11 | 见 #11 表 | 见 #11 表 | done |
| 首次发现网页密钥时迁入系统安全存储，读回成功才删网页副本 | #10 配置与密钥 | `keyMigration.ts` `planKeyMigration` / `webCopyMayBeDeleted`；`App.tsx` `migrateDesktopKey`；`main.rs` `save_desktop_key` | `web key is deleted only after a matching read-back`、`equal copies drop the web copy…`。Secret Service 本身未在本机写入 | done |
| 两份密钥冲突时暂停，只能保留现有或改用旧网页密钥；未解决时只用安全存储 | #10 配置与密钥 | `planKeyMigration` / `keyInUse` / `chooseKeyConflict` | `a conflict uses only the stored key until the user chooses` | done |
| 选择只展示脱敏；日志不得出现密钥 | #10 配置与密钥 | `redactKey` | `redaction never returns the secret` | done |
| 纯浏览器可填写 http(s) 地址和 token 并直连，含公网 | 用户 2026-11-28 决定，替换「独立浏览器连公网会拒绝」 | 无 `window.luckyDesktop` 时 `pageMayAttachKey` 对公网为 true；`App.tsx` 连接弹层。token 在 localStorage。开发套接字经 Vite `/browser-ws`，cookie `lh_browser_auth` 只给开发服务器加头 | `browser mode attaches the key…`、`connection activity does not contain the token` | done |
| 11 个目的地拆到用户操作的对照矩阵 | #10 第一份交付物 | `docs/issue-10-matrix.md` 矩阵 #1–#52，同一张表，七列齐全 | 该表「验收条件」列 | done。假设，待用户确认：矩阵按这张表算拆完 |
| 只有 Linux 真机验收通过的操作计入最终对齐 | #10 验收 | 代码路径已有。真窗口步骤在 `docs/manual-acceptance.md` | 本机未跑 | blocked：本机没有 webkit。解除条件：装好 `libwebkit2gtk-4.1-0` 后按 `docs/manual-acceptance.md` 点完 |
| Linux 安全存储具体实现 | #10 未决 | `lh-host/src/secret_store.rs` `SessionSecret`，会话总线 Secret Service | `write_and_read_back_keeps_the_secret_only_when_it_matches` | done。假设，待用户确认：就用这一份，不再换实现 |
| 聊天进行中重启前明示中断风险；附着实例只提示用户自行重启 | #10 连接与进程 | 矩阵 #51 重启、#52 自行重启。`surfaceOps.ts` `restartPrompt`；`lh-host` `replace_owned` | `replace_owned_timeout_stops_only_the_new_child`；`replace_owned_early_exit_keeps_the_original` | done |
| 断线时依赖 lh 的请求直接拒绝 | #10 连接与进程 | `runtimeAuth.ts` `fetchRuntimeRequest`；`App.tsx` `fetchRuntime` | `fetchRuntime rejects while lh is disabled and does not call fetch` | done |
| 11 个目的地的用户操作 | #10 第一份交付物 | 矩阵 #1–#50 | 矩阵「验收条件」列 | done |
| 语音输入 | 矩阵 #15 语音输入 | `surfaceOps.ts` `voiceInputAvailable` 固定 false | `voice input stays unavailable on the desktop page` | blocked：桌面页没有安卓录音器。解除条件是另开平台能力。步骤在 `docs/manual-acceptance.md` |

## #6 导航栏 / 会话栏 / 聊天（对齐安卓平板）

对照已有提交 `b24e8c8`、`b28ad24`、`71a1b2e`（#7）。

| 条目 | 来源 | 实现 | 验证 | 状态 |
| --- | --- | --- | --- | --- |
| 宽窗口（≥900px）同时看到左导航栏、会话栏、聊天。按安卓平板逻辑，会话栏在导航栏和聊天之间（原写「右会话」，2026-11-28 按用户要求改为对齐安卓） | #6 验收；安卓 `LuckyAgentAppRoot.kt` / `ChatScreen.kt` | `shellLayout.ts`；`styles.css` `.app.wide` / `.sessions-fixed` | `shellLayout.test.ts` `shellLayout(1440)` | done |
| 700–900px 只固定导航栏；会话整页盖住聊天区。窄于 700px 导航和会话都整页打开，聊天留在底下 | #6 验收；安卓 rail 700dp、会话栏 900dp | `shellLayout.ts`；`.app.compact.nav-open`、`.sessions-overlay` | `shellLayout(820)`、`shellLayout(390)` | done |
| 导航项为聊天、「这台电脑」（定时、渠道、插件、技能、服务器配置）、基础设置；基础设置在导航栏底部 | #6 导航内容；安卓 `computerNavItems` | `App.tsx` `.nav` / `.sidebar-foot` | 手动看 `App.tsx` 导航按钮顺序 | done |
| 多出来的 Tasks、Background、Trajectory、Memory 留在「更多」 | #6 导航内容 | `App.tsx` `.nav-group`「更多」 | 同上 | done |
| 服务器配置做成安卓 `RuntimeSettingsPanel` 同款页面（2026-11-28 用户要求「接口也要对齐」，取代原来的「只留入口」） | 用户 2026-11-28；安卓 `RuntimeSettingsPanel.kt` | `components/RuntimeConfig.tsx`；`runtimeConfigFields.ts` | `lhApi.test.ts` 分组与类型解析 | done |
| 思考和工具收成折叠；取消、失败保留结束文案 | #7 正文（#6 的实现说明） | `chatTimeline.ts` `buildChatTimeline` / `processFoldLabel` | `chatTimeline.test.ts` | done |
| 不改成手指滑动翻页；不改上传和会话协议 | #6 范围 | 窄窗口用整页覆盖代替安卓 pager，没有滑动手势 | 代码审计 | done |

## 接口与界面对齐安卓（2026-11-28）

用户要求「UI 还有各类接口也要对齐」。对照安卓 `LuckyAgentApi.kt` @1d3b991 的全部 49 个 `/api/v1` 路径。`web/src/apiCoverage.ts` 给每个路径写明桌面端在哪个文件调用；`web/src/lhApi.test.ts` 逐条检查调用真的存在，也检查 `lhApi.ts` 的每个函数接进了页面。

| 安卓功能 | 接口 | 桌面实现 | 验证 |
| --- | --- | --- | --- |
| 顶栏上下文圆环 + 「当前上下文」面板（组成、窗口配置、上次压缩、分段） | `GET /v1/context?inspect=1&include_messages=1` | `components/ContextPanel.tsx`；切换会话和每轮结束时刷新 | 真页面截图：20,181 / 190,000 |
| 压缩会话：进度气泡 → 「已压缩「标题」 · 前 → 后 · 去掉 N 条 · 来源」，然后重载历史和上下文 | `POST /v1/sessions/{id}/compact` | `App.tsx` `runCompact`；`chatExtras.ts` `compactResultLine` | `chatExtras.test.ts` |
| 选择功能模型（对话在前，其他类别折叠）+ 思维强度 | `GET /v1/models?refresh=1`、`POST /v1/models/switch`、`GET/PUT /v1/models/effort` | `components/ModelSwitch.tsx`；输入框里的模型名改成按钮，连接后显示当前对话模型 | 真页面截图 |
| 扩写草稿 | `POST /v1/chat/complete` `intent=expand` | 输入框「扩写」按钮 | 手动 |
| 批准卡片：每 1.5 秒轮询；本套接字来的批准走 WS，其余走 REST；点了就先移除 | `GET/POST /v1/approvals` | `App.tsx` `decideApproval`、`.approval-card` | 手动 |
| 人格名：输入框提示「问 {名字}」 | `GET /v1/soul` | `chatExtras.ts` `personaName` | `chatExtras.test.ts`；截图「问 柳濑小汐」 |
| 定时任务结果投递 | `POST /v1/cron/results/devices`、`GET /v1/cron/results/pending`、`POST …/deliveries/{id}/ack` | `App.tsx`：注册为 `desktop` 渠道，每 60 秒拉取，写活动记录（有通知权限时弹系统通知），然后确认 | 手动 |
| 定时任务执行记录 | `GET /v1/cron/results/tasks/{id}/executions` | `components/Cron.tsx`「执行记录」 | 手动 |
| 任务详情：结果、子任务树、事件、agent 消息、黑板、规划轨迹（404 视为没有）、取消；旧协作任务列表 | `/v1/tasks/{id}[/tree,/events,/result,/trace,/cancel]`、`/v1/agents/messages`、`/v1/agents/tasks`、`/v1/agents/task`、`/v1/agents/cancel` | `components/Tasks.tsx` | 真页面截图 |
| 后台任务详情 | `GET /v1/autonomy/tasks/{id}` | `components/Background.tsx` | 手动 |
| 记忆概览和回忆列表 | `GET /v1/memory`、`GET /v1/memory/recall` | `components/MemoryGraph.tsx` `MemoryOverview` | 手动 |
| 连接检查 | `GET /v1/health/detail`（含往返耗时）、`GET /v1/health/live` | `components/Settings.tsx` `HealthCheck` | 手动 |
| 服务器配置（按服务器分组、预览校验、If-Match、清空密钥、从文件重载） | `GET /v1/config/schema`、`GET/PATCH /v1/config`、`POST /v1/config/reload` | `components/RuntimeConfig.tsx` | `lhApi.test.ts`；真页面截图 |

不做的一条：`POST /v1/diagnostics/perf` 是安卓专用的帧率/卡顿上报，桌面网页没有对应的采样数据。

定时任务结果的渠道：lh 按任务的 `channels` 建投递记录，默认只有 `android`，取件和确认都要求设备渠道等于投递渠道。桌面注册成 `desktop`，不冒充 `android`，否则会把手机的投递标成已送达。所以只有 `channels` 含 `desktop` 的任务会送到桌面。

顺带修的一条：纯浏览器开发模式连回环地址且填了密钥时，聊天套接字以前直连 `ws://127.0.0.1:9090`，浏览器带不上密钥头，lh 回 401。现在也走 Vite 的 `/browser-ws`，由它补上头。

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
- `8222fe1` `feat(#10)` 其余用户操作与重启确认
- `c59a7c7` `docs(#10)` 对齐表与真窗口步骤
- `a6ffd03` `fix(#10)` 替换失败只停新进程
- `bb52c0a` `docs(#10)` 矩阵收成一张七列表
- 本轮待提交：矩阵引用改用 `#` 编号

## 检查（2026-11-28，接口对齐）

- `npm test --prefix web`：63 passed，0 failed。含 `each covered endpoint is really called from the named file`、`each lhApi call is wired into a page`
- `npm run typecheck --prefix web`、`npm run build --prefix web`：通过
- 纯浏览器连本机 lh（v0.24.0）截图：上下文面板、模型面板、服务器配置、任务详情、手机宽度顶栏

## 检查（2026-11-27）

- `npm test --prefix web`：49 passed，0 failed。含 `fetchRuntime rejects while lh is disabled and does not call fetch`
- `npm run typecheck --prefix web`：通过
- `npm run build --prefix web`：通过
- `cargo test --locked --manifest-path lh-host/Cargo.toml -- --test-threads=1`：19 passed，0 failed。含 `replace_owned_timeout_stops_only_the_new_child`、`replace_owned_early_exit_keeps_the_original`
- `cargo test` 单独编译 `remote_bridge.rs`（临时 crate，不带 GTK）：8 passed，0 failed
- `cargo check --locked --manifest-path src-tauri/Cargo.toml`：上次失败。本机没有 `gobject-2.0.pc`。`restart_desktop_lh` 没有在本机编译。
