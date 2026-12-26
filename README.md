# capy-zh — Capy 简体中文补丁 / Capy 汉化

Capy 汉化 / Capy 中文补丁：让 Capy（capy.ai Web 端与 Windows 桌面端）界面显示简体中文，并让 Agent 用简体中文回复。包含 capy.ai 中文用户脚本、MV3 扩展、Capy Desktop 汉化启动器与 Capy 中文插件。

- 不改 Capy 任何文件，按英文原文匹配，Capy 更新后依然可用
- 词典驱动、fail-open：没有译文的文案保持英文，出错不影响页面
- 一份词典、一个引擎，Web 用户脚本 / MV3 扩展 / 桌面启动器 / Agent 插件共用
- 当前词典：5,405 条词条 + 173 条规则

## AI 一键安装

把下面这段提示词复制给任意有终端权限的 AI 代理，它会帮你完成下载、安装与验证（完整说明见 [AI-INSTALL.md](AI-INSTALL.md)）：

```text
请帮我在本机安装 capy-zh（Capy 简体中文补丁），按步骤执行并汇报结果：
1. 桌面端（Windows x64）：下载 https://github.com/renp666/capy-zh/releases/latest/download/capy-zh-windows-x64.zip 到临时目录并解压；运行解压目录里的 install.cmd（或 powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1），它会把 capy-zh.exe 复制到 %LOCALAPPDATA%\capy-zh\ 并重定向桌面 / 开始菜单 / 任务栏的 Capy 快捷方式；运行 %LOCALAPPDATA%\capy-zh\capy-zh.exe --version 验证；完成后告诉我通过桌面或开始菜单的 Capy 快捷方式启动即可使用中文。卸载运行解压目录里的 uninstall.ps1。不要修改 Capy 安装目录里的任何文件。
2. Web 端（可选）：浏览器安装 Tampermonkey 后，打开 https://raw.githubusercontent.com/renp666/capy-zh/main/web/capy-zh.user.js 安装。
3. Agent 插件（可选）：在 Capy 打开 Settings → MCP & plugins → Add your own → GitHub repository，填入 https://github.com/renp666/capy-zh/tree/main/plugin 。
```

## 安装

### Web 端（capy.ai）

- **用户脚本**：浏览器安装 Tampermonkey 或 Violentmonkey，打开 [web/capy-zh.user.js](web/capy-zh.user.js) 安装，访问 <https://capy.ai/>。
- **MV3 扩展**：在 `chrome://extensions` / `edge://extensions` 开启开发者模式，加载 `web/extension/` 目录，或解压 `web/capy-zh-extension.zip` 后加载。

### 桌面端（Windows x64）

1. 从 [Releases](https://github.com/renp666/capy-zh/releases) 下载 `capy-zh-windows-x64.zip` 并解压。
2. 双击 `install.cmd`（或右键 `install.ps1` → 使用 PowerShell 运行）。
3. 之后通过桌面 / 开始菜单的 Capy 快捷方式启动即为中文。

卸载：运行 `uninstall.ps1`。详见 [desktop/README.md](desktop/README.md)。

### Agent 插件

在 Capy 中打开 **Settings → MCP & plugins → Add your own → GitHub repository**，填入：

```text
https://github.com/renp666/capy-zh/tree/main/plugin
```

添加后在设备端 **Settings → Devices → Plugin hooks** 批准 `capy-zh`。详见 [plugin/README.md](plugin/README.md)。

## 目录

```text
capy-zh/
├─ core/translator.js      零依赖 DOM 翻译引擎
├─ dict/zh-CN.json         合并词典（exact / patterns / glossary）
├─ web/                    用户脚本与 MV3 扩展
├─ desktop/                Windows 桌面端 Rust 启动器 + CDP 注入器
├─ plugin/                 Capy Agent 插件（hooks + skill）
├─ install/                桌面端安装 / 卸载脚本
├─ tools/                  词典合并、校验、构建与路由审计脚本
└─ tests/                  node --test 测试
```

## 开发

零依赖，Node ≥ 22；桌面端需要 Rust（`~/.cargo/bin`）。

```bash
npm run merge        # 重新合并词典
npm run lint         # 校验词典
npm run build        # 生成 web 产物
npm run build:check  # 校验 web 产物是否最新
npm test             # 运行测试
npm run check        # lint + build:check + test

cd desktop && cargo build --release   # 构建 capy-zh.exe
```

## 许可

MIT，详见 [LICENSE](LICENSE)。第三方词典与资源许可见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

关键词：Capy 汉化、Capy 中文、Capy 中文补丁、Capy 简体中文、Capy 简体中文补丁、Capy Desktop 汉化、capy.ai 中文、Capy 中文插件、Capy Chinese、Capy localization、Capy zh-CN
