# capy-zh 桌面端（Rust 启动器 + CDP 注入器）

给 Capy 桌面端（Electron）做的简体中文补丁：**不改 Capy 任何文件**，启动时带上本机调试端口，通过 Chrome DevTools Protocol（CDP）把翻译引擎和词典注入每个页面。Capy 更新覆盖文件不影响补丁；词典没有的文案自动回退英文（fail-open）。

- 单文件可执行程序 `capy-zh.exe`（约 0.9 MB），**零第三方依赖**（只用 Rust 标准库；HTTP、WebSocket、JSON、SHA-1/Base64 均为内置实现，可完全离线构建）。
- 翻译引擎与词典在编译时嵌入二进制；也支持外部文件热重载。
- 只监听 `127.0.0.1`，不修改 Capy 安装目录，不联网，不执行词典里的代码。

## 架构

```mermaid
flowchart LR
  L["capy-zh run"] --> P["探测 Capy.exe<br/>选空闲端口 9229+"]
  P --> C["启动 Capy.exe<br/>--remote-debugging-address=127.0.0.1<br/>--remote-debugging-port=N"]
  C --> W["等待 /json/version 就绪<br/>校验端口归属 Capy.exe"]
  W --> I["注入循环"]
  I --> H["HTTP GET /json/list"]
  I --> WS["WebSocket CDP"]
  WS --> A["Page.addScriptToEvaluateOnNewDocument<br/>（新文档 / 刷新自动生效）"]
  WS --> E["Runtime.evaluate<br/>（当前页面立即生效）"]
  WS --> T["Target.setDiscoverTargets / setAutoAttach<br/>（子目标 / 新窗口）"]
  I --> R["词典 / 引擎文件变化<br/>→ 热重载"]
  I --> X["Capy 退出（端口不可达）<br/>→ 自动退出"]
```

### 注入契约

注入器先设置全局变量，再执行翻译引擎源码（`core/translator.js` 或回退的 `assets/translator.js`）：

```js
window.__APP_ZH_DICT = { "Settings": "设置", ... };   // 扁平词典
window.__APP_ZH_RULES = [["^(\\d+) files?$", "$1 个文件"], ...];
window.__CAPY_ZH_DICT = window.__APP_ZH_DICT;
window.__CAPY_ZH_VER = "<版本哈希>";
window.__CAPY_ZH_FULL = { version, exact, patterns, glossary }; // 仅新 schema 词典
// 随后执行引擎源码
```

- 若 `dict/zh-CN.json` 是新 schema（含 `exact` / `patterns`），注入器自动把 `exact` 摊平到 `__APP_ZH_DICT`、`patterns` 转成 `__APP_ZH_RULES`，并额外挂 `window.__CAPY_ZH_FULL`。
- 引擎需暴露 `window.__appZh`（或 `window.__capyZh`）：`size`、`rules`、`stats`、`audit()`（返回 `{ remaining, translated, used }`）、`reload(dict, rules)` / `reload(fullPayload)`、`refresh()`。`--dump`、`--verify`、热重载依赖这些接口；引擎未注入时 `--dump` 会退回内置 DOM 扫描。
- 热重载时先 `Page.removeScriptToEvaluateOnNewDocument` 旧脚本、再注册新脚本，然后调用 `window.__appZh.reload(...)`；若引擎不支持 `reload`（返回 `no-reload`），则重新执行整段注入脚本。

## 目录结构

```
desktop/
  Cargo.toml / Cargo.lock
  build.rs              编译时选择并嵌入引擎 / 词典 / 规则
  assets/               回退资源（MIT，来自 electron-zh-runtime）+ NOTICE.md
  src/
    main.rs             命令行入口与子命令实现
    cli.rs              参数解析
    app.rs              探测 Capy、进程/端口归属、启动与关闭
    injector.rs         注入循环、热重载、--dump / --verify / --stop
    cdp.rs              CDP 目标发现、连接封装、页面表达式
    ws.rs               最小 RFC6455 WebSocket 客户端
    http.rs             最小 HTTP/1.1 客户端
    json.rs             最小 JSON 解析 / 序列化
    pack.rs             词典/规则打包、外部文件热重载源
    shortcuts.rs        .lnk 读写（PowerShell WScript.Shell）、重定向备份/还原、自启
    util.rs             SHA-1、Base64、日志、路径
    win.rs              控制台隐藏、Ctrl+C 处理、错误弹窗
  tests/e2e.rs          mock CDP 服务器端到端测试
```

## 构建

环境：Rust 1.100.1（`x86_64-pc-windows-gnu` 目标），Windows x64。无需 Node、无需 crates.io 联网（`[dependencies]` 为空）。

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd desktop
cargo build --release
# 产物：desktop/target/release/capy-zh.exe
```

### 嵌入资源规则（`build.rs`）

1. 引擎：若仓库根目录存在 `../core/translator.js` 则嵌入它，否则嵌入 `assets/translator.js`。
2. 词典：若 `../dict/zh-CN.json` 存在且是合法 JSON 对象则嵌入它，否则嵌入 `assets/dict.json`。
3. 规则：若使用 `../dict/zh-CN.json`，优先 `../dict/rules.json`，不存在则用 `[]`（新 schema 的 `patterns` 已包含规则）；否则嵌入 `assets/rules.json`。
4. `cargo:rerun-if-changed` 已覆盖上述路径，`core/` 或 `dict/` 更新后重新 `cargo build --release` 即可。
5. `capy-zh --version` 会打印实际嵌入组合，例如 `capy-zh 0.1.0 (pack core+dict+empty)`。

### 运行时热重载

- 显式指定 `--engine <文件> --dict <文件> [--rules <文件>]` 时使用外部文件。
- 未显式指定时，如果可执行文件位于仓库内（`desktop/target/{debug,release}/capy-zh.exe`）或当前目录/上级目录存在 `core/translator.js` 或 `dict/zh-CN.json`，自动改用这些文件（方便开发时改词典即时生效）。
- 否则使用内嵌资源。
- 注入循环每轮检查文件 `mtime:size`，变化后重新加载；解析失败（例如词典写到一半）保留上一份可用词典并记录日志，修好后自动恢复。

## 使用

```text
capy-zh [run] [选项]            启动 Capy 并注入中文（默认命令）
capy-zh --dump [--out 文件]     导出当前页面未翻译的英文串（默认 %LOCALAPPDATA%\capy-zh\dom-strings.json）
capy-zh --verify                检查注入是否生效（有页面注入成功时退出码 0）
capy-zh --stop                  停止注入器并恢复英文界面
capy-zh install [--app 路径]    把桌面/开始菜单/任务栏的 Capy 快捷方式重定向到启动器（备份原目标）
capy-zh uninstall               还原快捷方式、移除自启并停止注入器
capy-zh shortcut [--name 名称]  另建“Capy 中文版”桌面快捷方式
capy-zh autostart [install|uninstall|status]  登录自启（启动文件夹快捷方式）
capy-zh --version | --help
```

`run` 选项：

| 选项 | 说明 |
| --- | --- |
| `--app <Capy.exe>` | 指定 Capy 路径；默认依次探测 `%LOCALAPPDATA%\Programs\Capy\Capy.exe`、运行中的 Capy 进程路径、注册表 App Paths、常见安装路径 |
| `--port <端口>` | 起始调试端口，默认 9229；自动从该端口起找空闲端口并校验端口归属 |
| `--force` | 已有 Capy 在运行且没有调试端口时直接关闭并重启（不加时交互终端会询问 `[y/N]`，非交互则报错退出） |
| `--idle <秒>` | Capy 不可达多少秒后自动退出，默认 15 |
| `--poll-ms <毫秒>` | 轮询间隔，默认 1500 |
| `--dict/--rules/--engine <文件>` | 外部词典/规则/引擎（热重载） |
| `--user-data-dir <目录>` | 透传给 Capy 的 `--user-data-dir`（测试用） |
| `--hidden` | 隐藏控制台窗口（快捷方式使用）；出错时弹窗提示 |
| `--no-launch` | 不启动 Capy，只接管已开启的调试端口 |
| `--autostart` | 登录自启模式（行为同 `run`） |
| `-- <参数...>` | 其余参数原样传给 Capy |

行为说明：

- 若检测到已运行的 Capy 已开启调试端口（端口归属 Capy 进程且 `/json/version` 可用），直接接管，不重启。
- 启动后等待 `/json/version` 就绪（最长 30 秒），并用 `netstat` + `tasklist` 校验端口确实属于 `Capy.exe`，否则拒绝注入。
- 注入循环每轮 `GET /json/list`：新页面立即注入；已关闭页面自动断开；WebSocket 断线后下一轮自动重连；同时通过 `Target.setDiscoverTargets` / `Target.setAutoAttach` 处理子目标（iframe / webview）。
- Capy 退出后端口不可达，超过 `--idle` 秒自动退出；由启动器拉起的 Capy 退出时通常 1 秒内退出。
- Ctrl+C 会清理状态文件并退出。

### 安装 / 卸载

```powershell
# 1) 重定向现有快捷方式（桌面、开始菜单、任务栏固定项里指向 Capy.exe 的 .lnk）
.\capy-zh.exe install
# 2) 或者只新建一个“Capy 中文版”桌面快捷方式
.\capy-zh.exe shortcut
# 3) 可选：登录自启
.\capy-zh.exe autostart install
# 还原
.\capy-zh.exe uninstall
```

- 重定向后的快捷方式目标为 `capy-zh.exe`，参数 `run --hidden --force`，图标仍用 `Capy.exe,0`，名称不变。
- 原目标（目标路径、参数、图标、工作目录、描述、窗口样式）备份在 `%LOCALAPPDATA%\capy-zh\shortcut-backup.json`；`uninstall` 按备份逐个还原并删除备份文件。
- 自启快捷方式位于 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\capy-zh.lnk`，参数 `run --hidden --force --autostart`，最小化启动。
- 日志：`%LOCALAPPDATA%\capy-zh\logs\capy-zh.log`；状态：`%LOCALAPPDATA%\capy-zh\state.json`（pid、端口、Capy pid）。`--stop` 只会终止镜像名为 `capy-zh.exe` 的进程，避免陈旧 pid 被系统复用时误杀其他程序。
- 卸载只需运行 `capy-zh uninstall` 后删除 `capy-zh.exe`；Capy 安装目录从未被修改，无需还原。

## 测试

```bash
cd desktop
cargo test
```

- **单元测试（48 个）**：参数解析、端口选择与占用跳过、WebSocket 帧编解码（掩码 / 126 / 127 / 分片 / 超长拒绝 / RFC6455 accept key）、JSON 解析与转义、HTTP 响应解析（Content-Length / chunked / EOF）、目标发现与 `ws://` 地址校验、词典打包（扁平 schema 与新 schema）、快捷方式备份/还原（Mock 与真实 PowerShell `.lnk` 往返）、进程/端口解析、状态文件。
- **mock CDP 端到端测试（8 个，`tests/e2e.rs`）**：内置最小 HTTP + WebSocket 模拟 CDP 服务器，真实走完注入、热重载、新目标发现、断线重连、词典损坏回退与恢复、不可达自动退出、`--dump` / `--verify` / `--stop`（含真实 `capy-zh.exe` 注入进程被 `--stop` 终止、以及不误杀非 `capy-zh.exe` 的陈旧 pid）、以及直接运行编译出的 `capy-zh.exe` 子命令。
- **真实 Capy 0.13.2 验证**：见下方“验证记录”。

### 验证记录

2026-12-25 在本机 Capy 桌面端（安装目录 `D:\02AgentSoft\Capy`，实际运行版本 0.13.3 / Electron 45.3.3）做了真机端到端验证：

1. `capy-zh.exe run --force --idle 10 -- --no-sandbox`：自动关闭正在运行的 Capy（无调试端口），从 9229 起选端口，以 `--remote-debugging-address=127.0.0.1 --remote-debugging-port=9229` 启动，校验端口归属 `Capy.exe`，注入循环启动并附着到页面 `capy://app/captain/...`。
2. `capy-zh.exe --verify`：
   ```text
   [OK] capy://app/captain/jam_01MANBQS0YK6RCG6QA0SDNA5YB  词典 4808 条 / 规则 72 条 / 版本 0.1.0 / 统计 {"text":66,"attr":95,"title":0,"ruleChecks":6265}
        页面文本: 通知 capy内部中文补丁 队长 capy内部中文补丁 CAPY-3 的 Rust 桌面端已通过 48 个单测 + 7 个 mock CDP 端到端测试（零依赖单文件 capy-zh.exe，约 0.9 MB，已内嵌 4,677 条词条 + ...
   自检结果: 1 个页面，1 个已注入（端口 9229）
   ```
3. 页面截图确认界面已中文化（侧栏“队长 / 线程 / 1 小时前 / 查看最新”、底部“40.2M 令牌 / 高”、输入框占位等），页面正文 3101 个汉字、596 个英文 token（主要是用户内容、模型名、广告与代码）。截图见 Captain artifacts `renders/CAPY-3/capy-zh-verify.png`。
4. `capy-zh.exe --dump --out ...`：导出 39 条未翻译英文串（如 `2 running`、`Close pane`、`Copy message`、`Hide crew threads`、`Expand pane`、`Collapse activity details`、`Message` 占位等），已交给 Captain artifacts `handoffs/CAPY-3/dom-strings.json` 供词典补词。
5. 运行期间 CAPY-2 更新了 `dict/zh-CN.json`，日志显示热重载生效：`pack changed -> 4808 entries, 72 rules` → `reloaded ... -> {"size":4808,"rules":72,"reverted":true}`。
6. 验证后已执行 `--stop` 清理状态文件；测试实例关闭后 Capy 已恢复正常运行（主进程 `"D:\02AgentSoft\Capy\Capy.exe"`，无调试端口监听，无 `capy-zh.exe` 残留）。

## 已知限制

- **托盘菜单 / 原生菜单**在主进程，不在 DOM 内，v1 不翻译。
- 必须经 `capy-zh` 启动（或重定向快捷方式 / 登录自启）才会注入；直接双击原版 `Capy.exe` 是英文。
- 首次打开新页面可能有短暂英文闪烁（注入在页面加载后执行）。
- 代码块、终端、diff、Markdown 正文、消息正文、输入框按引擎规则跳过，不翻译。
- Capy 使用 `requestSingleInstanceLock()` 且把 `userData` 固定为 `%APPDATA%\Capy`，因此**无法用 `--user-data-dir` 并行启动第二个实例**；测试/验证时需要先退出正在运行的 Capy（`capy-zh run --force` 会自动处理）。
- 调试端口随 Capy 进程存在而开放；关闭窗口但托盘常驻时端口仍开放，彻底退出 Capy 才关闭。
- 快捷方式重定向依赖 PowerShell 的 `WScript.Shell` COM（Windows 自带）；`install` / `uninstall` / `shortcut` / `autostart` 需要能运行 `powershell.exe`。
- 仅支持 Windows x64（`x86_64-pc-windows-gnu`）；未做代码签名，SmartScreen 可能提示。

## 安全说明

- 启动器只传 `--remote-debugging-address=127.0.0.1 --remote-debugging-port=<端口>`，**只绑本机回环地址**；注入器拒绝连接非 `127.0.0.1` / `localhost` 的 WebSocket 地址。
- **调试端口没有认证**：Capy 运行期间，本机任何进程都可以访问 `http://127.0.0.1:<端口>/json/list`、连接页面 WebSocket、读取页面 DOM / localStorage / 对话内容，并通过 `Runtime.evaluate` 执行任意 JavaScript。请勿在运行期间运行来历不明的程序；不要把端口改成 `0.0.0.0` 或做端口转发；用完彻底退出 Capy。
- 不修改 Capy 安装目录、`app.asar`、`resources/renderer` 或签名；不写注册表；不需要管理员权限。
- 不发起任何外部网络请求；只访问 `127.0.0.1` 上的调试端口。
- 不执行词典里的代码：词典是 `{"英文": "中文"}` JSON，规则是正则 + 替换模板；模板里的 `$1` 只会再查一次词典。
- 日志、状态、备份只写在 `%LOCALAPPDATA%\capy-zh\`。

## 许可

- `desktop/` 下 Rust 代码：MIT（见 `desktop/LICENSE`）。
- `desktop/assets/` 回退资源来自 [momozhiren/electron-zh-runtime](https://github.com/momozhiren/electron-zh-runtime)（MIT），详见 `desktop/assets/NOTICE.md` 与 `desktop/assets/LICENSE.electron-zh-runtime`。
- 仓库根目录 `core/`、`dict/` 的许可与归属见仓库根目录说明。
