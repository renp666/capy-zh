# 第三方许可与来源声明

本项目代码与合并词典以 MIT 许可发布（见 [LICENSE](LICENSE)）。以下第三方内容按各自的 MIT 许可使用，许可证全文与版权声明保留如下。

## 词典来源

`dict/zh-CN.json` 由 `tools/merge-dicts.mjs` 从以下两份 MIT 许可的社区词典合并生成，并补充了 Capy 界面高频词条、人工校对覆盖项与 `dict/extra.json` 中人工整理的词条和规则。合并规则、冲突明细与统计见 [dict/LICENSE-NOTICE.md](dict/LICENSE-NOTICE.md)、[dict/conflicts.json](dict/conflicts.json) 与 [dict/merge-report.json](dict/merge-report.json)。

### 1. electron-zh-runtime

- 仓库：<https://github.com/momozhiren/electron-zh-runtime>
- 提交：`9139797b231dfe45d9bc8416bccd05f98536818c`
- 许可：MIT（Copyright (c) 2026 momozhiren）
- 使用内容：`presets/capy/dict.json`（1,981 条）、`presets/capy/rules.json`（30 条规则）
- 快照：`dict/sources/electron-zh-runtime/`（含 `LICENSE` 全文）

```text
MIT License

Copyright (c) 2026 momozhiren

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 2. Capy-Hans

- 仓库：<https://github.com/gesl990/Capy-Hans>
- 提交：`3d643e564ef963c6f63e3d936eb3009400a3a7c4`
- 许可：MIT（Copyright (c) 2026 Capy-Hans contributors）
- 使用内容：`assets/dict-01.json` … `assets/dict-13.json`（合并 4,123 条）、`assets/translate.js` 中可模板化的规则
- 快照：`dict/sources/Capy-Hans/`（含 `LICENSE` 全文）

```text
MIT License

Copyright (c) 2026 Capy-Hans contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 桌面端回退资源

`desktop/assets/` 下的 `translator.js`、`dict.json`、`rules.json` 来自 [momozhiren/electron-zh-runtime](https://github.com/momozhiren/electron-zh-runtime)（MIT，Copyright (c) 2026 momozhiren），仅在构建时缺少仓库根目录 `core/` 或 `dict/` 时作为回退资源嵌入。许可证全文见 `desktop/assets/LICENSE.electron-zh-runtime` 与 `desktop/assets/NOTICE.md`。

## 其他说明

- 未使用无许可证项目的内容。
- Capy 的商标与界面文案版权归其各自所有者；本项目不包含、不重新分发 Capy 的任何文件，仅提供社区维护的英文→简体中文对照表、翻译引擎与注入工具。
- 词典译文由社区贡献，按 MIT 许可提供，不附带任何明示或暗示的担保。
