# Web 端产物

本目录的 `capy-zh.user.js`、`extension/content.js`、`extension/manifest.json` 与 `capy-zh-extension.zip` 均由 `node tools/build.mjs` 从 `core/translator.js` + `dict/zh-CN.json` 生成，请勿手改；修改引擎或词典后重新构建。

## Tampermonkey / Violentmonkey

1. 安装 Tampermonkey 或 Violentmonkey。
2. 打开 `capy-zh.user.js` 并点击「安装」。
3. 访问 <https://capy.ai/>。

发布前把脚本头部的 `OWNER/REPO` 替换为实际仓库，`@updateURL` / `@downloadURL` 才能自动更新。

## Chrome / Edge MV3 扩展

1. 打开 `chrome://extensions` 或 `edge://extensions`，开启「开发者模式」。
2. 「加载已解压的扩展程序」→ 选择 `extension/` 目录；或解压 `capy-zh-extension.zip` 后加载。
3. 访问 <https://capy.ai/>。

## 开关与调试

- `localStorage['capy-zh'] = 'off'` 关闭，`'on'` 开启；或按 `Alt+Shift+Z`。
- `localStorage['capy-zh-collect'] = 'on'` 开启缺失串收集（只写本地）；控制台 `__capyZh.dump()` 查看。
- 控制台 API：`__capyZh.audit()`、`__capyZh.dump()`、`__capyZh.reload()`、`__capyZh.refresh()`、`__capyZh.setEnabled(bool)`、`__capyZh.setCollect(bool)`、`__capyZh.clearMissing()`。

## 验证

```bash
node tools/verify-browser.mjs --bundle userscript --capy
node tools/verify-browser.mjs --bundle extension
```

脚本会启动本机 Edge/Chrome 无头实例，通过 CDP 注入构建产物并验证翻译、跳过区域、属性、开关、缺失串收集与 reload。
