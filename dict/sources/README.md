# 词典源快照

本目录保存两份 MIT 许可社区词典的只读快照，供 `tools/merge-dicts.mjs` 可重复生成 `dict/zh-CN.json`。

| 目录 | 上游仓库 | 提交 | 许可 | 文件 |
| --- | --- | --- | --- | --- |
| `electron-zh-runtime/` | https://github.com/momozhiren/electron-zh-runtime | `9139797b231dfe45d9bc8416bccd05f98536818c` | MIT | `dict.json`（1981 条）、`rules.json`（30 条）、`LICENSE` |
| `Capy-Hans/` | https://github.com/gesl990/Capy-Hans | `3d643e564ef963c6f63e3d936eb3009400a3a7c4` | MIT | `dict.json`（由 `assets/dict-01.json` … `dict-13.json` 合并，4123 条）、`LICENSE` |

- 快照日期：2026-12-25。
- 只保留合并所需的词典、规则与许可证；未复制上游引擎代码。
- 更新快照后运行 `node tools/merge-dicts.mjs` 重新生成合并词典、冲突清单与报告。
- 许可与合并规则详见 `../LICENSE-NOTICE.md`。
