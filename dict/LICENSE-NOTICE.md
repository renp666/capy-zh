# 词典来源与许可说明（LICENSE-NOTICE）

本目录的 `zh-CN.json` 由 `tools/merge-dicts.mjs` 从以下两份 MIT 许可的社区词典合并生成，
并补充了 Capy 0.13.2/0.13.3 界面高频词条、人工校对覆盖项，以及 `dict/extra.json` 中
根据真实路由审计与渲染器候选扫描人工整理的词条和规则。合并结果同样以 MIT 许可发布。

## 来源 1：electron-zh-runtime

- 仓库：https://github.com/momozhiren/electron-zh-runtime
- 提交：`9139797b231dfe45d9bc8416bccd05f98536818c`
- 许可：MIT（Copyright (c) 2026 momozhiren），全文见 `sources/electron-zh-runtime/LICENSE`
- 使用文件：`presets/capy/dict.json`（1981 条，去重/去恒等后 1970 条）、`presets/capy/rules.json`（30 条规则）
- 快照：`sources/electron-zh-runtime/dict.json`、`sources/electron-zh-runtime/rules.json`

## 来源 2：Capy-Hans

- 仓库：https://github.com/gesl990/Capy-Hans
- 提交：`3d643e564ef963c6f63e3d936eb3009400a3a7c4`
- 许可：MIT（Copyright (c) 2026 Capy-Hans contributors），全文见 `sources/Capy-Hans/LICENSE`
- 使用文件：`assets/dict-01.json` … `assets/dict-13.json`（合并为 `sources/Capy-Hans/dict.json`，4123 条，去重/去恒等后 4105 条）
- 规则：`assets/translate.js` 中可表达为纯正则模板的规则已转换为 `patterns`；依赖 JS 日期逻辑的规则未纳入（见 `merge-report.json` 的 `skippedHans`）

## 未使用的来源

未使用 `ThanatosXingYu/capy-desktop-chinese`、`Edgedona/Capy-Chinese` 等无 license 项目的内容。

## 合并规则

1. key 做空白归一（折叠连续空白、去首尾）；丢弃空值、非字符串值与恒等条目（key === value）。
2. 两份词典取并集；冲突时按术语表一致性 + 已知错误译法扣分 + 质量启发式打分，平分时优先 electron-zh-runtime（0.13.2 人工校对基线）。
3. 对系统性机翻错误做确定性归一（如 型号→模型、您→你、船员/剧组→团队、船长→队长、云端硬盘→云盘、子智能体→子代理、工作空间→工作区、存储库→代码仓库、标头→请求头、审查/审核→评审、对话→线程、问题→议题、代理→智能体 等，按 key 上下文触发）。
4. 高频界面文案与已知错误译文使用人工覆盖表（OVERRIDES）；两份来源都缺失的高频串补充到 EXTRA。
5. 仍含明显机翻垃圾、被翻译的模型名、fixture/示例数据的条目被剔除（英文原样保留），记录在 `rejected.json`。
6. 规则合并：electron-zh-runtime 的 30 条规则全部保留；Capy-Hans 中可模板化的规则追加，按 regex 源串去重。

## 统计（版本 2026.12.25）

- 来源条目：electron-zh-runtime 1981 + Capy-Hans 4123
- 重叠 key：1338；冲突：662（选 electron-zh-runtime 610，选 Capy-Hans 52）
- 归一化改写：788；人工覆盖：369 条生效 + 8 条新增；补充高频词条：177 条；`extra.json` 补充：744 条（覆盖 0 条，强制覆盖 16 条，移除 2 条）
- 剔除：62 条（见 `rejected.json`）
- 最终词条：5592 条；规则：176 条（electron-zh-runtime 30，Capy-Hans 42，extra.json 104）
- 冲突明细：`conflicts.json`；合并报告：`merge-report.json`

## 术语表

- Thread → 线程
- Captain → 队长
- Drive → 云盘
- Subagent → 子代理
- Automation → 自动化
- Worktree → 工作树
- Agent → 智能体
- Issue → 议题
- Pull request → 拉取请求
- Skill → 技能
- Plugin → 插件
- Device → 设备
- Machine → 机器
- Crew → 团队
- Session → 会话
- Token → 令牌
- Credit → 点数
- Review → 评审
- Repository → 代码仓库
- Project → 项目
- Workspace → 工作区
- Model → 模型
- Branch → 分支

PR / commit / CI / 模型名（如 Claude Opus 5.5、GPT-6 Cyber、Gemini 3.8 Flash）保留英文。

## 声明

Capy 的商标与界面文案版权归其各自所有者；本项目不包含、不重新分发 Capy 的任何文件，
仅提供社区维护的英文→简体中文对照表与运行时翻译引擎。词典译文由社区贡献，按 MIT 许可提供，
不附带任何明示或暗示的担保。
