# capy-zh — Capy 简体中文补丁

让 Capy（capy.ai Web 端 + Electron 桌面端）界面显示简体中文的运行时补丁。

- **不改 Capy 任何文件**：不碰 `app.asar`、`resources/renderer`、安装目录。
- **按英文原文匹配**：不依赖选择器、文件 hash 或版本号；Capy 更新后旧词条失效也不会报错。
- **词典驱动 + fail-open**：词典没有的串保持英文；引擎所有入口 try/catch，异常时什么都不做。
- **一份词典、一个引擎、多种形态**：Web 用户脚本 / MV3 扩展 / 桌面 CDP 注入器 / Capy 官方 Agent 插件共用同一份 `core/translator.js` 与 `dict/zh-CN.json`。

> 本仓库由多个线程协作：本目录（`core/`、`dict/`、`tools/`、`web/`、`tests/` 与根文件）是核心 + Web 部分；`desktop/`（Rust 启动器 + CDP 注入器）与 `plugin/`（Capy 官方 hooks + skill）由其他线程维护。

## 目录结构

```text
capy-zh/
├─ core/
│  └─ translator.js         零依赖 DOM 翻译引擎（浏览器 IIFE / Node 可加载）
├─ dict/
│  ├─ zh-CN.json            合并词典：{ version, exact, patterns, glossary }
│  ├─ sources/              两份 MIT 词典的只读快照 + LICENSE
│  ├─ conflicts.json        662 条冲突的双方译文、最终选择与原因
│  ├─ rejected.json         62 条被剔除的机翻垃圾 / 模型名 / fixture
│  ├─ merge-report.json     合并统计与规则说明
│  ├─ LICENSE-NOTICE.md     来源、许可、合并规则与统计
│  ├─ candidates.json       从 Capy 0.13.2 renderer 提取的 9,220 条候选串
│  └─ missing-candidates.json 未命中清单（5,029 条，供后续翻译）
├─ tools/
│  ├─ merge-dicts.mjs       可重复生成 dict/zh-CN.json 与报告
│  ├─ lint-dict.mjs         词典 schema / 重复 key / 恒等条目 / 规则安全检查
│  ├─ build.mjs             生成 web 产物（--check 校验是否最新）
│  ├─ extract-strings.mjs   从 renderer bundle 提取候选串并计算覆盖率
│  ├─ load-engine.mjs       Node 下加载 core/translator.js 的小工具
│  └─ verify-browser.mjs    Edge/Chrome 无头真实浏览器冒烟测试
├─ web/
│  ├─ capy-zh.user.js       Tampermonkey / Violentmonkey 用户脚本（构建产物）
│  ├─ extension/            Chrome / Edge MV3 扩展（manifest + content.js）
│  └─ capy-zh-extension.zip 可直接分发的 MV3 扩展压缩包
├─ tests/                   node --test 测试（引擎 / 词典 / 构建 / 提取）
├─ desktop/                 桌面端 Rust 启动器 + CDP 注入器（其他线程）
├─ plugin/                  Capy 官方 Agent 插件（其他线程）
├─ LICENSE                  MIT（含词典来源声明）
└─ package.json             零依赖脚本入口
```

## 安装 Web 端

### 方式 A：Tampermonkey / Violentmonkey 用户脚本（推荐）

1. 浏览器安装 Tampermonkey 或 Violentmonkey。
2. 打开 `web/capy-zh.user.js`（或把文件拖进浏览器），点击「安装」。
3. 打开 <https://capy.ai/>，界面即显示中文。

脚本头部：

```js
// @match        https://capy.ai/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/OWNER/REPO/main/web/capy-zh.user.js
// @downloadURL  https://raw.githubusercontent.com/OWNER/REPO/main/web/capy-zh.user.js
```

`OWNER/REPO` 是发布前需要替换的占位符；替换后用户脚本可自动更新。不发布也可以本地安装，只是不会自动更新。

### 方式 B：Chrome / Edge MV3 扩展

1. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `web/extension/` 目录。
3. 或者解压 `web/capy-zh-extension.zip` 后加载解压目录。
4. 打开 <https://capy.ai/>。

扩展的 `manifest.json` 使用 `content_scripts`（`matches: ["https://capy.ai/*"]`、`run_at: "document_start"`、`all_frames: false`），与用户脚本共用同一份 `content.js` 打包产物。

### 开关与调试

- **关闭/开启**：`localStorage['capy-zh'] = 'off'`（或 `'on'`），或按 `Alt+Shift+Z`。关闭时引擎会回滚已写入的译文。
- **缺失串收集**（默认关闭，只写本地）：`localStorage['capy-zh-collect'] = 'on'`，或控制台执行 `__capyZh.setCollect(true)`；`__capyZh.dump()` 查看，`__capyZh.clearMissing()` 清空。
- **控制台 API**：`window.__capyZh`（与 `window.__appZh` 指向同一对象）：
  - `audit()` → `{ translated, remaining, used }`
  - `dump()` → `{ version, dictVersion, missing, translated, remaining, used }`
  - `reload(payloadOrFlatDict, rules?)` → 回滚旧译文、换词典、重译
  - `refresh()`、`flush()`、`lookup(text)`、`revert()`、`setEnabled(bool)`、`setCollect(bool)`、`clearMissing()`、`exportMissing()`、`errors()`
  - 属性：`version`、`dictVersion`、`size`、`rules`、`stats`
- **桌面端兼容**：引擎同时读取 `window.__CAPY_ZH_FULL` / `__CAPY_ZH_PAYLOAD`（完整 schema）、`window.__APP_ZH_DICT` / `__CAPY_ZH_DICT`（扁平表）、`window.__APP_ZH_RULES` / `__CAPY_ZH_RULES`（`[[regex, 模板], ...]`）、`window.__CAPY_ZH_VER`、`window.__CAPY_ZH_CONFIG`，并暴露 `window.__appZh` 别名与 `window.__appZhInjected` / `window.__capyZhInstalled` 标记，供 `desktop/` 的 `--dump` / `--verify` / 热重载使用。

## 引擎行为（core/translator.js）

- **处理对象**：文本节点 + `placeholder`、`title`、`aria-label`、`aria-description`、`aria-placeholder`、`alt` 属性 + `input[type=submit|button|reset]` 的 `value` + `document.title`。
- **匹配顺序**：精确匹配（空白归一）→ 大小写唯一回退 → 组合句式（`A, B` / `Threads from X, Y`）→ 正则规则（捕获组再用词典译一次）→ 结尾标点（`:`→`：`、`?`→`？`、`!`→`！`、`...`→`…`）→ 整串括号（`(Recommended)`→`（推荐）`）。
- **跳过区域**：`script/style/noscript/code/pre/kbd/samp/svg/canvas/textarea/input/template/iframe/object/embed/math/video/audio/head/title`、`contenteditable`、`[role="textbox"]`、`[role="code"]`、`[data-zh-skip]`、`[data-capy-no-translate]`、`[translate="no"]`，以及 `.cm-editor`、`.monaco-editor`、`.xterm`、`.prose`、`.markdown*`、`.hljs`、`.shiki`、`.katex`、`.mermaid`、`.diff*`、`.terminal`、`.code-block`、`.code-editor`、`.source-code`、`.message-body`、`.message-content`、`.chat-message`、`.thread-message` 等。`contenteditable="false"` 不跳过。
- **增量更新**：`MutationObserver`（childList + characterData + attributes）+ rAF 批处理；`WeakMap` 记录写入值，支持 `reload()` 回滚且不覆盖应用后来写入的内容；含中文的文本直接跳过，避免循环翻译。
- **性能**：`Map`/对象 O(1) 查表；文本上限 400 字符（规则上限 160）；无 ASCII 字母的节点直接跳过；未命中缓存避免重复跑规则；单次遍历上限 60,000 节点。
- **缺失串收集**：默认关闭；开启后只写 `localStorage['capy-zh-missing']`（最多 2,000 条），不读取、不上传任何页面数据。
- **与两个 MIT 引擎的差异**：
  - 取 `electron-zh-runtime` 的：规则捕获组再译、`audit()` 统一跳过规则、`reload()` 回滚、`refreshInputs()` 兜底、`missCache`、`__appZh` 兼容接口。
  - 取 `Capy-Hans` 的：大小写唯一回退、结尾标点/括号/组合句式、更完整的跳过区域（消息正文、diff、终端、`[data-capy-no-translate]`）、缺失串收集、开关与快捷键。
  - 新增：完整 schema 与扁平词典/规则数组双输入、`__CAPY_ZH_FULL` 优先合并、`dump()`、`setEnabled/setCollect/clearMissing`、`storage` 事件跨标签同步、`Alt+Shift+Z` 开关、CJK 幂等保护、规则输出中文空格清理、`errors()` 失败开放记录。

## 词典

`dict/zh-CN.json` 的 schema：

```json
{
  "version": "2026.12.25",
  "exact": { "New thread": "新建线程", "Settings": "设置" },
  "patterns": [{ "re": "^(\\d+)\\s+threads?$", "to": "$1 个线程" }],
  "glossary": { "Thread": "线程", "Captain": "队长", "Drive": "云盘" }
}
```

### 来源与许可

- [momozhiren/electron-zh-runtime](https://github.com/momozhiren/electron-zh-runtime)（MIT，提交 `9139797b`）：`presets/capy/dict.json` 1,981 条 + `rules.json` 30 条。
- [gesl990/Capy-Hans](https://github.com/gesl990/Capy-Hans)（MIT，提交 `3d643e56`）：`assets/dict-01..13.json` 合并 4,123 条。
- 未使用 `ThanatosXingYu/capy-desktop-chinese`、`Edgedona/Capy-Chinese` 等无 license 项目的内容。
- 来源快照在 `dict/sources/`，许可与合并规则详见 [dict/LICENSE-NOTICE.md](dict/LICENSE-NOTICE.md)。

### 合并统计（2026.12.25）

| 项目 | 数量 |
| --- | ---: |
| electron-zh-runtime 条目 | 1,981（去恒等后 1,970） |
| Capy-Hans 条目 | 4,123（去恒等后 4,105） |
| 重叠 key | 1,338 |
| 冲突 | 662（选 electron-zh-runtime 610，选 Capy-Hans 52） |
| 归一化改写 | 788 |
| 人工覆盖 | 369 条生效 + 8 条新增 |
| 补充高频词条 | 177 |
| 剔除（机翻垃圾 / 模型名 / fixture） | 62 |
| **最终 exact 词条** | **4,849** |
| 规则 | 72（electron-zh-runtime 30 + Capy-Hans 42） |
| 术语表 | 23 |

合并规则：key 空白归一；并集去重；冲突按术语表一致性 + 已知错误译法扣分 + 质量启发式打分，平分优先 electron-zh-runtime；对系统性机翻错误做确定性归一（如 型号→模型、您→你、船员/剧组→团队、船长→队长、云端硬盘→云盘、子智能体→子代理、工作空间→工作区、存储库→代码仓库、标头→请求头、审查/审核→评审、对话→线程、问题→议题、代理→智能体，按 key 上下文触发）；高频文案人工覆盖；明显垃圾/模型名/fixture 剔除并记录在 `dict/rejected.json`。全部冲突明细在 `dict/conflicts.json`。

术语表：Thread→线程、Captain→队长、Drive→云盘、Subagent→子代理、Automation→自动化、Worktree→工作树、Agent→智能体、Issue→议题、Pull request→拉取请求、Skill→技能、Plugin→插件、Device→设备、Machine→机器、Crew→团队、Session→会话、Token→令牌、Credit→点数、Review→评审、Repository→代码仓库、Project→项目、Workspace→工作区、Model→模型、Branch→分支。PR / commit / CI / 模型名（Claude Opus 5.5、GPT-6 Cyber、Gemini 3.8 Flash 等）保留英文。

### 覆盖率（Capy 0.13.2 renderer）

`node tools/extract-strings.mjs` 扫描 `D:/02AgentSoft/Capy/resources/renderer` 的 1,057 个 JS 文件、163,988 个字符串字面量，提取 **9,220** 条候选串：

- 精确命中：**4,127**
- 规则/回退命中：**64**
- 未命中：**5,029**
- 命中率：**45.5%**

候选串包含大量长尾设置说明、工具展示文案、错误提示与库字符串；主界面高频标签已基本覆盖（`Success`、`App`、`Suspend`、`Credits`、`Plugin`、`Review`、`Issue`、`Repository` 等已补入）。未命中清单在 `dict/missing-candidates.json`（按出现频次排序），供后续翻译线程补词。注意：候选提取是启发式的，包含少量库错误/示例数据/品牌名，补词前请先判断是否属于界面文案。

## 开发命令

零依赖，Node ≥ 22：

```bash
npm run merge        # 从 dict/sources/ 重新合并词典、冲突清单、报告与 LICENSE-NOTICE
npm run lint         # 校验词典 schema / 重复 key / 恒等条目 / 规则安全
npm run build        # 生成 web/capy-zh.user.js、web/extension/*、web/capy-zh-extension.zip
npm run build:check  # 校验 web 产物是否最新
npm run extract      # 扫描 Capy renderer，更新 dict/candidates.json 与 missing-candidates.json
npm test             # node --test tests/（引擎 / 词典 / 构建 / 提取）
npm run check        # lint + build:check + test
node tools/verify-browser.mjs --bundle userscript --capy   # Edge/Chrome 无头真实浏览器验证
```

`tools/verify-browser.mjs` 会启动本机 Edge/Chrome 无头实例，通过 CDP 注入构建产物，在本地 fixture 页验证翻译、跳过区域、属性、开关、缺失串收集与 reload；`--capy` 还会打开 <https://capy.ai/> 确认脚本注入不报错（无需登录）。

## 已知限制

- 桌面端原生托盘菜单、系统菜单不在 DOM 内，v1 不翻译（由 `desktop/` 的后续方案处理）。
- 代码块、终端、diff、Markdown 正文、聊天消息正文、canvas/svg 按设计不翻译。
- 动态日期规则（如 `Dec 23, 10:27 PM`、`Nov 24 – Dec 23`）依赖 JS 日期逻辑，未纳入纯正则 `patterns`；`Wednesday, Dec 24, 2025 (...), 0 touches` 等已覆盖。
- 词典长尾仍需补：当前候选命中率 45.5%，未命中清单见 `dict/missing-candidates.json`。
- 若用户内容（如线程标题）与词典 key 完全相同，可能被当作界面文案翻译；消息正文/代码区域已跳过。
- React 重渲染可能有极短暂英文闪烁（`document-start` 注入 + rAF 批处理缓解）。
- Web 端需要 Tampermonkey/Violentmonkey 或 MV3 扩展；`@updateURL`/`@downloadURL` 的 `OWNER/REPO` 需发布前替换。
- 模型名、品牌名、PR/commit/CI 等按术语表保留英文。

## 许可

本项目代码与合并词典以 MIT 许可发布，详见 [LICENSE](LICENSE) 与 [dict/LICENSE-NOTICE.md](dict/LICENSE-NOTICE.md)。Capy 的商标与界面文案版权归其各自所有者；本项目不包含、不重新分发 Capy 的任何文件。
