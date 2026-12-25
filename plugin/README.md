# capy-zh 插件（Capy 官方 Agent 插件）

让 Capy Agent 始终用简体中文回复，并统一 Capy 术语。插件由两部分组成：

- `hooks.ts`：在 `sessionStart` 和 `beforeCompact` 注入中文回复规则与术语表，压缩上下文后规则不丢失。
- `skills/capy-zh/SKILL.md`：Capy 术语中英对照与中文写作规则，Agent 需要细节时按需读取。

## 目录结构

```text
plugin/
├── plugin.json
├── hooks.ts
├── README.md
└── skills/
    └── capy-zh/
        └── SKILL.md
```

## 安装

1. 由 Captain 在 Capy 线程中保存本插件目录（`plugin/`），生成审核链接。
2. 打开审核链接，检查两个 hook（`zh-reply-rules`、`zh-rules-survive-compact`）和 `capy-zh` 技能。
3. 选择 **Access**（测试建议 **Only me**）和 **Project**，点击 **Add plugin**。
4. 新建线程即可生效；已有线程在下一次运行或压缩后生效。

### 设备端批准 hooks

云机器上的 hooks 自动运行；配对设备（桌面端 / Dock）上的 hooks 必须先批准：

1. 打开 **Settings → Devices**，选择对应设备。
2. 在 **Plugin hooks** 下展开 `capy-zh`，核对每个 hook 的触发时机与行为。
3. 打开开关批准。批准绑定整个插件版本的 SHA-256 摘要；插件任何文件更新后，需要在设备上重新批准。

## 行为说明

- `sessionStart`：每次运行开始（以及压缩后）注入一段不超过 500 字符的规则：始终用简体中文回复；代码、命令、文件路径、标识符、错误日志保持原文；面向用户的文字用中文；术语遵循术语表；PR、commit、CI、模型名保留英文。
- `beforeCompact`：压缩前返回同一段规则，确保压缩摘要保留中文要求。
- 不添加 `userPrompt` hook：`sessionStart` 已在每次运行开始时注入规则，避免重复消耗 token。
- 所有 hook 默认 `onFailure: "open"`，出错时只记录警告，不阻塞 Agent。
- 说明：Capy 文档说明插件技能在云机器线程中加载；配对设备线程在批准 hooks 后仍会执行上述 hook，核心规则与术语表已包含在 hook 注入的上下文中，不依赖技能文件。

## 更新

再次以同名 `capy-zh` 保存插件会生成新版本，等待审核后生效；设备端需重新批准新版本。
