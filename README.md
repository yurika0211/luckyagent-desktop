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

## 当前进度：M0

窗口能开能关，加载 `ui/index.html` 占位页。没有连接 Agent，没有拉起 `lh`。

核对过的外部事实，留给 M1 / M2，不在这一阶段使用：

- `lh serve` 默认听 `server.addr`，本机是 `127.0.0.1:9090`，只绑回环地址
- 健康检查是 `GET /api/v1/health/live`，不需要 API key
- 网页 GUI 不由 `lh` 提供。`lucky-agent` 已在 `3ffaec8` 把 `UI/GUI` 移出主仓，目前没有一个稳定的本机入口 URL

## 依赖

Linux 上 Tauri 2 用系统 WebView，需要 GTK 3 和 WebKitGTK 4.1：

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

另外需要 Rust stable 和 Node。`npm run dev` 用 `@tauri-apps/cli`，CI 只跑 `cargo check`，不需要 Node。

## 运行

```sh
npm install
npm run dev
```

只检查能不能编译：

```sh
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

关掉窗口后进程退出。M0 不启动、也不附着任何 `lh`。
