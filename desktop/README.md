# capy-zh 桌面端（Windows x64）

给 Capy 桌面端（Electron）做的简体中文补丁：**不改 Capy 任何文件**，启动时带上本机调试端口，通过 Chrome DevTools Protocol（CDP）把翻译引擎和词典注入每个页面。Capy 更新覆盖文件不影响补丁；词典没有的文案自动回退英文。

- 单文件可执行程序 `capy-zh.exe`（约 0.9 MB），零第三方依赖，可完全离线构建。
- 翻译引擎与词典在编译时嵌入二进制；也支持外部文件热重载。
- 只监听 `127.0.0.1`，不修改 Capy 安装目录，不联网，不执行词典里的代码。

## 安装

从 [Releases](https://github.com/renp666/capy-zh/releases) 下载 `capy-zh-windows-x64.zip` 并解压，然后：

1. 双击 `install.cmd`（或右键 `install.ps1` → 使用 PowerShell 运行）。
2. 脚本会自动探测 Capy 安装路径（运行中进程、`capy://` 协议、卸载注册表、快捷方式备份、App Paths、默认路径）；找不到时会提示输入或拖入 `Capy.exe`，也可用 `-App "D:\路径\Capy.exe"` 指定。
3. 脚本会把 `capy-zh.exe` 复制到 `%LOCALAPPDATA%\capy-zh\`，把探测到的 Capy 路径保存到 `%LOCALAPPDATA%\capy-zh\config.json`，并运行 `capy-zh.exe install --app <路径>` 把桌面 / 开始菜单 / 任务栏中指向 `Capy.exe` 的快捷方式重定向到启动器（原目标自动备份，快捷方式参数带 `--app`）。
4. 之后双击这些快捷方式，Capy 即以中文界面启动。

可选参数：

```powershell
.\install.ps1 -Autostart   # 同时安装登录自启
.\install.ps1 -App "D:\02AgentSoft\Capy\Capy.exe"   # 手动指定 Capy 路径
```

也可以手动安装：

```powershell
.\capy-zh.exe install          # 重定向现有快捷方式
.\capy-zh.exe shortcut         # 另建“Capy 中文版”桌面快捷方式
.\capy-zh.exe autostart install  # 登录自启
```

## 卸载

运行 `uninstall.ps1`（或 `capy-zh.exe uninstall`）：还原快捷方式、移除登录自启、停止注入器，并删除 `%LOCALAPPDATA%\capy-zh\`。Capy 安装目录从未被修改，无需还原。

## 命令

```text
capy-zh [run] [选项]            启动 Capy 并注入中文（默认命令）
capy-zh --dump [--out 文件]     导出当前页面未翻译的英文串
capy-zh --verify                检查注入是否生效（有页面注入成功时退出码 0）
capy-zh --stop                  停止注入器并恢复英文界面
capy-zh install [--app 路径]    重定向 Capy 快捷方式到启动器（备份原目标）
capy-zh uninstall               还原快捷方式、移除自启并停止注入器
capy-zh shortcut [--name 名称]  另建“Capy 中文版”桌面快捷方式
capy-zh autostart [install|uninstall|status]  登录自启
capy-zh --version | --help
```

`run` 常用选项：

| 选项 | 说明 |
| --- | --- |
| `--app <Capy.exe>` | 指定 Capy 路径；默认自动探测 |
| `--port <端口>` | 起始调试端口，默认 9229；自动找空闲端口并校验归属 |
| `--force` | 已有 Capy 在运行且没有调试端口时直接关闭并重启 |
| `--idle <秒>` | Capy 不可达多少秒后自动退出，默认 15 |
| `--dict/--rules/--engine <文件>` | 使用外部词典 / 规则 / 引擎（热重载） |
| `--hidden` | 隐藏控制台窗口（快捷方式使用） |
| `--no-launch` | 不启动 Capy，只接管已开启的调试端口 |

日志：`%LOCALAPPDATA%\capy-zh\logs\capy-zh.log`；状态：`%LOCALAPPDATA%\capy-zh\state.json`；配置：`%LOCALAPPDATA%\capy-zh\config.json`（`install` 写入，`uninstall` 清理）。

## 安全说明

- 启动器只传 `--remote-debugging-address=127.0.0.1 --remote-debugging-port=<端口>`，只绑本机回环地址；注入器拒绝连接非 `127.0.0.1` / `localhost` 的 WebSocket 地址。
- **调试端口没有认证**：Capy 运行期间，本机任何进程都可以访问该端口并读取页面内容或执行 JavaScript。请勿在运行期间运行来历不明的程序，不要把端口转发到外部，用完彻底退出 Capy。
- 不修改 Capy 安装目录、`app.asar`、`resources/renderer` 或签名；不写注册表；不需要管理员权限。
- 不发起任何外部网络请求；只访问 `127.0.0.1` 上的调试端口。
- 不执行词典里的代码：词典是 `{"英文": "中文"}` JSON，规则是正则 + 替换模板。

## 从源码构建

环境：Rust（`x86_64-pc-windows-gnu` 目标），Windows x64，无需联网。

```bash
export PATH="$HOME/.cargo/bin:$PATH"
cd desktop
cargo build --release
# 产物：desktop/target/release/capy-zh.exe
```

构建时优先嵌入仓库根目录的 `core/translator.js` 与 `dict/zh-CN.json`；`capy-zh --version` 会显示实际嵌入的组合与词条 / 规则数量。

## 已知限制

- 托盘菜单 / 原生菜单在主进程，不在 DOM 内，不翻译。
- 必须经 `capy-zh` 启动（或重定向快捷方式 / 登录自启）才会注入；直接双击原版 `Capy.exe` 是英文。
- 首次打开新页面可能有短暂英文闪烁。
- 代码块、终端、diff、Markdown 正文、消息正文、输入框按引擎规则跳过，不翻译。
- 仅支持 Windows x64；未做代码签名，SmartScreen 可能提示。

## 许可

MIT，详见 [LICENSE](LICENSE) 与 [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md)。
