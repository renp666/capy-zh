# AI 一键安装

把下面这段提示词复制给任意有终端权限的 AI 代理（Claude Code、Codex、Cursor、Capy 等），它会帮你下载、安装并验证 capy-zh。

```text
请帮我在本机安装 capy-zh（Capy 简体中文补丁），按步骤执行并汇报结果：
1. 桌面端（Windows x64）：下载 https://github.com/renp666/capy-zh/releases/latest/download/capy-zh-windows-x64.zip 到临时目录并解压；运行解压目录里的 install.cmd（或 powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1），它会把 capy-zh.exe 复制到 %LOCALAPPDATA%\capy-zh\ 并重定向桌面 / 开始菜单 / 任务栏的 Capy 快捷方式；运行 %LOCALAPPDATA%\capy-zh\capy-zh.exe --version 验证；完成后告诉我通过桌面或开始菜单的 Capy 快捷方式启动即可使用中文。卸载运行解压目录里的 uninstall.ps1。不要修改 Capy 安装目录里的任何文件。
2. Web 端（可选）：浏览器安装 Tampermonkey 后，打开 https://raw.githubusercontent.com/renp666/capy-zh/main/web/capy-zh.user.js 安装。
3. Agent 插件（可选）：在 Capy 打开 Settings → MCP & plugins → Add your own → GitHub repository，填入 https://github.com/renp666/capy-zh/tree/main/plugin 。
```

## 说明

- 桌面端仅支持 Windows x64；安装脚本会把 `capy-zh.exe` 复制到 `%LOCALAPPDATA%\capy-zh\`，并重定向桌面 / 开始菜单 / 任务栏中的 Capy 快捷方式，不会修改 Capy 安装目录。
- 安装后通过桌面或开始菜单的 Capy 快捷方式启动即为中文；如 Capy 正在运行，重启一次后生效。
- 验证：`%LOCALAPPDATA%\capy-zh\capy-zh.exe --version` 查看版本与词典数量，`--verify` 检查注入是否生效。
- 卸载：运行解压目录里的 `uninstall.ps1`（或 `%LOCALAPPDATA%\capy-zh\capy-zh.exe uninstall`），会还原快捷方式并删除 `%LOCALAPPDATA%\capy-zh\`。
- 更多细节见 [README.md](README.md) 与 [desktop/README.md](desktop/README.md)。
