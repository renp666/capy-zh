# Web 端（capy.ai）

`capy-zh.user.js`、`extension/` 与 `capy-zh-extension.zip` 由 `node tools/build.mjs` 从 `core/translator.js` + `dict/zh-CN.json` 生成，请勿手改。

## 用户脚本（Tampermonkey / Violentmonkey）

1. 安装 Tampermonkey 或 Violentmonkey。
2. 打开 `capy-zh.user.js` 并点击「安装」，或直接访问 <https://raw.githubusercontent.com/renp666/capy-zh/main/web/capy-zh.user.js>。
3. 访问 <https://capy.ai/>，界面即显示中文。

脚本通过 `@updateURL` / `@downloadURL` 自动更新。

## MV3 扩展（Chrome / Edge）

1. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
2. 「加载已解压的扩展程序」→ 选择 `extension/` 目录；或解压 `capy-zh-extension.zip` 后加载。
3. 访问 <https://capy.ai/>。

## 开关与调试

- `Alt+Shift+Z` 或 `localStorage['capy-zh'] = 'off'` / `'on'` 切换。
- `localStorage['capy-zh-collect'] = 'on'` 开启缺失串收集（只写本地）；控制台 `__capyZh.dump()` 查看。
- 控制台 API：`__capyZh.audit()`、`dump()`、`reload()`、`refresh()`、`setEnabled(bool)`、`setCollect(bool)`、`clearMissing()`。
