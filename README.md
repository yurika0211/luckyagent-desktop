# luckyagent-desktop

LuckyAgent 的桌面窗口壳。

不做第二套前端。现有网页 GUI 继续当界面；这个仓库只负责把它装进一个本机窗口，并在本机拉起 `lh serve`。

核心 Agent、HTTP API、网页界面都不在这里改。对应仓库：

- `yurika0211/lucky-agent`：Agent 核心与 `lh` 入口
- `yurika0211/luckyagent-app`：CLI、HTTP、频道组装
- `yurika0211/luckyagent-api`：HTTP / WebSocket / gRPC 合同

## 目标

- 双击打开一个桌面窗口，里面就是现有网页 GUI
- 窗口起来之前，本机自动启动 `lh serve`，只绑 `127.0.0.1`
- 关掉窗口时，把这次拉起的 `lh` 一并停掉
- 不重写聊天、记忆图、技能、网关这些页面

## 不做

- 不把 Go 核心搬进前端
- 不用 Electron
- 不暴露到局域网
- 不在这个仓库里改 Agent 行为

## 形态

Tauri 2。Rust 侧管进程和窗口，WebView 加载本机 GUI。

规划与分期见 Issues。
