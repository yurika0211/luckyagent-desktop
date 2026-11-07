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

## 当前进度：M2

窗口加载 `web/` 里的网页 GUI。开发时地址是 `http://127.0.0.1:5173`，打包后读 `web/dist`。不打开 `http://127.0.0.1:9090/` 当页面。`lh` 仍只提供 API。

GUI 来自 lucky-agent `6eb1d4d` 的 `UI/GUI`。没有带回 TUI、Electron 壳，也没有 `ensure-server.mjs`（那个脚本会把服务绑到 `0.0.0.0`）。

页面默认 API 基址是 `http://127.0.0.1:9090`。窗口在页面开始加载时写入 `window.luckyDesktop.apiBase`，指向这次附着或拉起的回环地址。不注入 API key。Vite 把 `/api` 和 `/lh-api` 代理到 `http://127.0.0.1:9090`，WebSocket 走页面上的 API 基址。`server.host` 固定 `127.0.0.1`。

`setLhStatus` 在 GUI 页上不存在，壳上的 eval 先判断再调用，不会再画一层状态条。

本机没装 `libwebkit2gtk-4.1-dev`，也没有 sudo，所以窗口本身没有在这台机器上弹出来验证。

启动顺序：

1. 读配置。没有文件就用默认值，不崩溃。
2. 找 `lh` 可执行文件，先命中的为准：`lh_path`，环境变量 `LUCKYAGENT_LH`，`$HOME/.local/share/luckyagent/lh`，再是 `PATH` 上的 `lh`。
3. 从 `start_port` 起最多试 20 个端口。`GET /api/v1/health/live` 返回 200 且 `status=healthy` 就附着，不新开进程，退出时也不停它。连接被拒绝就执行 `<binary> serve --addr <bind>:<port>`。端口被别的程序占着就试下一个。
4. 自己拉起的子进程单独记日志。窗口退出时只向这个进程组发 SIGTERM，必要时 SIGKILL。附着上的已有 `lh` 不动。
5. 拉起后约每 200ms 查一次健康，大约 20 秒仍不健康就留在窗口里，显示错误和 `lh.log` 最后约 40 行。

配置文件：`$LUCKYAGENT_DESKTOP_CONFIG`，否则 `$XDG_CONFIG_HOME/luckyagent-desktop/config.toml`，再否则 `~/.config/luckyagent-desktop/config.toml`。

```toml
# 都可省略
lh_path = "/path/to/lh"
bind_addr = "127.0.0.1"   # 只允许回环。0.0.0.0、::、公网地址会被拒绝
start_port = 9090
```

不保存 API key，也不读 `~/.luckyagent/config.json`。

日志：

- 桌面壳：`$XDG_DATA_HOME/luckyagent-desktop/desktop.log`，否则 `~/.local/share/luckyagent-desktop/desktop.log`
- 子进程：同目录 `lh.log`。子进程的标准输出和标准错误只进这个文件

进程逻辑在 `lh-host/`，不依赖 GTK。本机没装 `libwebkit2gtk-4.1-dev`，也没有 sudo，所以窗口本身没有在这台机器上弹出来验证。

```sh
cargo test --locked --manifest-path lh-host/Cargo.toml
```

## 依赖

Linux 上 Tauri 2 用系统 WebView，需要 GTK 3 和 WebKitGTK 4.1：

```sh
sudo apt-get install -y libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

另外需要 Rust stable 和 Node。`npm run dev` 用 `@tauri-apps/cli`。CI 里 `src-tauri` 的 `cargo check` 需要上面的系统库；`lh-host` 的 `cargo test` 不需要 WebKit。本机没有 sudo，装不了 `libwebkit2gtk-4.1-dev`，所以不要在这台机器上跑 `npm run dev` 来验证窗口。

## 运行

```sh
npm ci --prefix web
npm run dev
```

`npm run dev` 会先起 Vite 再开窗口。这台机器没有 WebKit，不要用它验证窗口。

只检查网页：

```sh
npm ci --prefix web
npm run typecheck --prefix web
npm run build --prefix web
```

关掉窗口后，只有这次由窗口拉起的 `lh` 会被停掉。已经在跑、被附着上的 `lh` 会留着。

只跑不依赖 GTK 的进程测试：

```sh
cargo test --locked --manifest-path lh-host/Cargo.toml
```
