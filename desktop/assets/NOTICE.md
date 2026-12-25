# 第三方资源声明

`desktop/assets/` 下的以下文件来自 [momozhiren/electron-zh-runtime](https://github.com/momozhiren/electron-zh-runtime)（MIT License，Copyright (c) 2026 momozhiren，许可证全文见同目录 `LICENSE.electron-zh-runtime`）：

| 文件 | 来源 | 用途 |
| --- | --- | --- |
| `translator.js` | `runtime/translator.js` | 回退翻译引擎（当仓库根目录没有 `core/translator.js` 时嵌入） |
| `dict.json` | `presets/capy/dict.json` | 回退词典（当仓库根目录没有 `dict/zh-CN.json` 时嵌入） |
| `rules.json` | `presets/capy/rules.json` | 回退动态规则（与回退词典配套） |

构建时 `build.rs` 会优先读取仓库根目录的 `../core/translator.js` 与 `../dict/zh-CN.json`；只有它们不存在或词典不是合法 JSON 对象时才使用本目录的回退副本。`capy-zh --version` 会显示实际嵌入的组合（例如 `pack core+dict+empty` 或 `pack assets+assets+assets`）。

`capy-zh` 自身的 Rust 代码以 MIT License 发布（见 `desktop/LICENSE`）。
