import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadEngine, engineSource } from "../tools/load-engine.mjs";
import { createDocument, createWindow, createStorage, el, text } from "./dom-shim.mjs";

const engine = loadEngine();

const DICT = {
  version: "test-1",
  exact: {
    Settings: "设置",
    Save: "保存",
    "New thread": "新建线程",
    "Desktop app": "桌面应用",
    Recommended: "推荐",
    "Archive thread": "归档线程",
    "Delete thread": "删除线程",
    "Copy thread link": "复制线程链接",
    "Unknown string": "未知字符串",
    "Wednesday": "周三",
    "Dec": "12 月",
    "Short": "短",
    "All repositories": "全部代码仓库"
  },
  patterns: [
    { re: "^(\\d+)\\s+threads?$", to: "$1 个线程" },
    { re: "^(\\d+)m ago$", to: "$1 分钟前" },
    { re: "^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), ([A-Za-z]{3}) (\\d{1,2}), (\\d{4}) \\(([^)]+)\\), (\\d+) touches?$", to: "$4 年 $2 $3 日，$1，$6 次活动（$5）" },
    { re: "^Edit shortcut for (.+)$", to: "编辑快捷键：$1" },
    { re: "^Actions for (.+)$", to: "$1 的操作" },
    { re: "^Threads from (.+)$", to: "来自 $1 的线程" }
  ],
  glossary: { Thread: "线程" }
};

function setup(opts = {}) {
  const doc = createDocument();
  const win = createWindow(doc, { full: opts.dict || DICT, localStorage: opts.localStorage, config: opts.config, immediateTimers: opts.immediateTimers });
  if (opts.title) doc.title = opts.title;
  const api = engine.createEngine(win, doc, opts.dict || DICT, opts.config || {});
  return { doc, win, api };
}

test("Node load exports the engine API without a document", () => {
  assert.equal(typeof engine.version, "string");
  assert.equal(typeof engine.createLookup, "function");
  assert.equal(typeof engine.createEngine, "function");
  assert.equal(typeof engine.boot, "function");
  const lookup = engine.createLookup(DICT);
  assert.equal(lookup.lookup("Settings"), "设置");
  assert.equal(lookup.lookup("Save?"), "保存？");
  assert.equal(lookup.lookup("Totally unknown"), null);
});

test("exact match, whitespace normalisation and case-insensitive fallback", () => {
  const { doc, api } = setup();
  doc.body.appendChild(el("div", {}, "Settings"));
  doc.body.appendChild(el("div", {}, "  Save  "));
  doc.body.appendChild(el("div", {}, "new thread"));
  api.refresh();
  const texts = doc.body.childNodes.map((n) => n.childNodes[0].nodeValue);
  assert.deepEqual(texts, ["设置", "  保存  ", "新建线程"]);
  assert.equal(api.lookup("  Settings  "), "设置");
  assert.equal(api.lookup("SETTINGS"), "设置");
  assert.equal(api.lookup("Unknown string"), "未知字符串");
  assert.equal(api.lookup("Totally unknown"), null);
});

test("ambiguous case-insensitive fallback is not used", () => {
  const dict = { version: "t", exact: { Save: "保存", save: "另存为" }, patterns: [], glossary: {} };
  const lookup = engine.createLookup(dict);
  assert.equal(lookup.lookup("Save"), "保存");
  assert.equal(lookup.lookup("save"), "另存为");
  assert.equal(lookup.lookup("SAVE"), null);
});

test("patterns, capture translation, punctuation, parentheses and composition", () => {
  const { api } = setup();
  assert.equal(api.lookup("12 threads"), "12 个线程");
  assert.equal(api.lookup("3m ago"), "3 分钟前");
  assert.equal(api.lookup("Edit shortcut for New thread"), "编辑快捷键：新建线程");
  assert.equal(api.lookup("Actions for Settings"), "设置的操作");
  assert.equal(api.lookup("Threads from Slack, Desktop app"), "来自Slack的线程，桌面应用");
  assert.equal(api.lookup("Wednesday, Dec 24, 2025 (Asia/Shanghai), 0 touches"), "2025 年 12 月 24 日，周三，0 次活动（Asia/Shanghai）");
  assert.equal(api.lookup("Save?"), "保存？");
  assert.equal(api.lookup("Save:"), "保存：");
  assert.equal(api.lookup("Save!"), "保存！");
  assert.equal(api.lookup("Save..."), "保存…");
  assert.equal(api.lookup("(Recommended)"), "（推荐）");
  assert.equal(api.lookup("All repositories"), "全部代码仓库");
});

test("skip regions stay English", () => {
  const { doc, api } = setup();
  const skipped = [
    el("script", {}, "Settings"),
    el("style", {}, "Settings"),
    el("noscript", {}, "Settings"),
    el("code", {}, "Settings"),
    el("pre", {}, "Settings"),
    el("textarea", {}, "Settings"),
    el("div", { contenteditable: "true" }, "Settings"),
    el("div", { class: "cm-editor" }, "Settings"),
    el("div", { class: "monaco-editor" }, "Settings"),
    el("div", { class: "xterm" }, "Settings"),
    el("div", { class: "prose" }, "Settings"),
    el("div", { class: "markdown-body" }, "Settings"),
    el("div", { class: "diff" }, "Settings"),
    el("div", { class: "terminal" }, "Settings"),
    el("div", { class: "hljs" }, "Settings"),
    el("div", { class: "shiki" }, "Settings"),
    el("div", { class: "katex" }, "Settings"),
    el("div", { class: "mermaid" }, "Settings"),
    el("div", { "data-zh-skip": "" }, "Settings"),
    el("div", { "data-capy-no-translate": "" }, "Settings"),
    el("div", { translate: "no" }, "Settings"),
    el("canvas", {}, "Settings"),
    el("svg", {}, "Settings"),
    el("div", { role: "textbox" }, "Settings"),
    el("div", { class: "message-body" }, "Settings"),
    el("div", { class: "message-content" }, "Settings"),
    el("div", { class: "chat-message" }, "Settings"),
    el("div", { class: "thread-message" }, "Settings"),
    el("div", { class: "code-block" }, "Settings"),
    el("div", { class: "diff-view" }, "Settings")
  ];
  for (const node of skipped) doc.body.appendChild(node);
  const editableFalse = el("div", { contenteditable: "false" }, "Settings");
  doc.body.appendChild(editableFalse);
  api.refresh();
  for (const node of skipped) {
    const t = node.childNodes[0];
    assert.equal(t.nodeValue, "Settings", `${node.tagName}.${node.getAttribute("class") || ""} should be skipped`);
  }
  assert.equal(editableFalse.childNodes[0].nodeValue, "设置");
});

test("attributes, input value and document.title are translated", () => {
  const { doc, api } = setup({ title: "Settings" });
  const div = el("div", {
    placeholder: "New thread",
    title: "Settings",
    "aria-label": "Save",
    "aria-description": "Archive thread",
    "aria-placeholder": "Delete thread",
    alt: "Copy thread link"
  });
  const submit = el("input", { type: "submit", value: "Save" });
  const textInput = el("input", { type: "text", value: "Save", placeholder: "New thread" });
  const textarea = el("textarea", { placeholder: "New thread" });
  doc.body.appendChild(div);
  doc.body.appendChild(submit);
  doc.body.appendChild(textInput);
  doc.body.appendChild(textarea);
  api.refresh();
  assert.equal(div.getAttribute("placeholder"), "新建线程");
  assert.equal(div.getAttribute("title"), "设置");
  assert.equal(div.getAttribute("aria-label"), "保存");
  assert.equal(div.getAttribute("aria-description"), "归档线程");
  assert.equal(div.getAttribute("aria-placeholder"), "删除线程");
  assert.equal(div.getAttribute("alt"), "复制线程链接");
  assert.equal(submit.value, "保存");
  assert.equal(textInput.value, "Save");
  assert.equal(textInput.getAttribute("placeholder"), "新建线程");
  assert.equal(textarea.getAttribute("placeholder"), "新建线程");
  assert.equal(doc.title, "设置");
});

test("idempotence: repeated refresh does not re-translate or loop", () => {
  const dict = { version: "t", exact: { Short: "短" }, patterns: [{ re: "^(.+)$", to: "规则命中" }], glossary: {} };
  const { doc, api } = setup({ dict });
  const a = el("div", {}, "Short");
  const b = el("div", {}, "Other");
  doc.body.appendChild(a);
  doc.body.appendChild(b);
  api.refresh();
  assert.equal(a.childNodes[0].nodeValue, "短");
  assert.equal(b.childNodes[0].nodeValue, "规则命中");
  const before = api.stats.text;
  api.refresh();
  api.refresh();
  assert.equal(a.childNodes[0].nodeValue, "短");
  assert.equal(b.childNodes[0].nodeValue, "规则命中");
  assert.equal(api.stats.text, before);
});

test("long strings: exact dictionary hits work, rules are capped", () => {
  const longKey = "A".repeat(200) + " tail";
  const dict = { version: "t", exact: { [longKey]: "超长词条已翻译" }, patterns: [{ re: "^(.+)$", to: "规则命中" }], glossary: {} };
  const { doc, api } = setup({ dict });
  doc.body.appendChild(el("div", {}, longKey));
  doc.body.appendChild(el("div", {}, "x".repeat(200)));
  api.refresh();
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "超长词条已翻译");
  assert.equal(doc.body.childNodes[1].childNodes[0].nodeValue, "x".repeat(200));
});

test("toggle: localStorage capy-zh=off disables, setEnabled and storage event work", () => {
  const storage = createStorage({ "capy-zh": "off" });
  const { doc, api } = setup({ localStorage: storage });
  const div = el("div", {}, "Settings");
  doc.body.appendChild(div);
  api.refresh();
  assert.equal(div.childNodes[0].nodeValue, "Settings");
  assert.equal(api.isEnabled(), false);
  api.setEnabled(true);
  assert.equal(div.childNodes[0].nodeValue, "设置");
  assert.equal(storage.getItem("capy-zh"), "on");
  api.setEnabled(false);
  assert.equal(div.childNodes[0].nodeValue, "Settings");
  assert.equal(storage.getItem("capy-zh"), "off");
  storage.setItem("capy-zh", "on");
  api.refresh();
  assert.equal(div.childNodes[0].nodeValue, "设置");
});

test("storage event and keyboard shortcut toggle", () => {
  const storage = createStorage();
  const { doc, win, api } = setup({ localStorage: storage });
  const div = el("div", {}, "Settings");
  doc.body.appendChild(div);
  api.refresh();
  assert.equal(div.childNodes[0].nodeValue, "设置");
  storage.setItem("capy-zh", "off");
  win.dispatch("storage", { key: "capy-zh" });
  assert.equal(div.childNodes[0].nodeValue, "Settings");
  storage.setItem("capy-zh", "on");
  win.dispatch("storage", { key: "capy-zh" });
  assert.equal(div.childNodes[0].nodeValue, "设置");
  let prevented = false;
  win.dispatch("keydown", { altKey: true, shiftKey: true, key: "Z", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(div.childNodes[0].nodeValue, "Settings");
  win.dispatch("keydown", { altKey: true, shiftKey: true, key: "z", preventDefault() {} });
  assert.equal(div.childNodes[0].nodeValue, "设置");
});

test("missing string collector is off by default and only writes localStorage when enabled", () => {
  const storage = createStorage();
  const { doc, api } = setup({ localStorage: storage });
  doc.body.appendChild(el("div", {}, "Totally new string"));
  api.refresh();
  assert.equal(api.dump().missing.length, 0);
  assert.equal(storage.getItem("capy-zh-missing"), null);
  api.setCollect(true);
  assert.equal(storage.getItem("capy-zh-collect"), "on");
  api.refresh();
  assert.deepEqual(Array.from(api.dump().missing), ["Totally new string"]);
  assert.deepEqual(JSON.parse(storage.getItem("capy-zh-missing")), ["Totally new string"]);
  api.clearMissing();
  assert.equal(api.dump().missing.length, 0);
  assert.equal(storage.getItem("capy-zh-missing"), null);
  api.setCollect(false);
  doc.body.appendChild(el("div", {}, "Another new string"));
  api.refresh();
  assert.equal(api.dump().missing.length, 0);
});

test("reload reverts old translations, applies new dictionary and leaves app-written nodes alone", () => {
  const { doc, api } = setup();
  const a = el("div", {}, "Settings");
  const b = el("div", {}, "Save");
  doc.body.appendChild(a);
  doc.body.appendChild(b);
  api.refresh();
  assert.equal(a.childNodes[0].nodeValue, "设置");
  assert.equal(b.childNodes[0].nodeValue, "保存");
  const res = api.reload({ version: "test-2", exact: { Settings: "设置项", Delete: "删除" }, patterns: [], glossary: {} });
  assert.equal(res.reverted, true);
  assert.equal(res.size, 2);
  assert.equal(a.childNodes[0].nodeValue, "设置项");
  assert.equal(b.childNodes[0].nodeValue, "Save");
  assert.equal(api.dictVersion, "test-2");
  b.childNodes[0].nodeValue = "Renamed";
  api.reload({ version: "test-3", exact: { Settings: "设置项" }, patterns: [], glossary: {} });
  assert.equal(b.childNodes[0].nodeValue, "Renamed");
});

test("reload accepts flat dict + rules array and no-arg reload re-reads globals", () => {
  const { doc, win, api } = setup();
  const a = el("div", {}, "Settings");
  doc.body.appendChild(a);
  api.refresh();
  assert.equal(a.childNodes[0].nodeValue, "设置");
  api.reload({ Settings: "配置" }, [["^(\\d+) items$", "$1 项"]]);
  assert.equal(a.childNodes[0].nodeValue, "配置");
  assert.equal(api.lookup("3 items"), "3 项");
  win.__CAPY_ZH_FULL = { version: "global-2", exact: { Settings: "全局设置" }, patterns: [], glossary: {} };
  api.reload();
  assert.equal(a.childNodes[0].nodeValue, "全局设置");
  assert.equal(api.dictVersion, "global-2");
});

test("audit reports translated, remaining and used; skipped subtrees are excluded", () => {
  const { doc, api } = setup();
  doc.body.appendChild(el("div", {}, "Settings"));
  doc.body.appendChild(el("div", {}, "Unknown string"));
  doc.body.appendChild(el("div", {}, "Totally unknown"));
  doc.body.appendChild(el("code", {}, "Save"));
  doc.body.appendChild(el("div", { class: "prose" }, "Settings"));
  doc.body.appendChild(el("div", { "aria-label": "Save", title: "Unknown string" }));
  const a = api.audit();
  assert.ok(a.translated.includes("Settings"));
  assert.ok(a.translated.includes("Unknown string"));
  assert.ok(a.remaining.includes("Totally unknown"));
  assert.ok(!a.remaining.includes("Save"));
  assert.ok(!a.remaining.includes("Settings"));
  assert.ok(a.used.includes("Settings"));
  assert.ok(a.used.includes("Save"));
});

test("fail-open: invalid rules and malformed payloads do not throw", () => {
  const dict = {
    version: "bad",
    exact: { Settings: "设置", Empty: "", Bad: 123 },
    patterns: [{ re: "([", to: "x" }, { re: "^(\\d+)$", to: "$2" }, null, { re: "^ok$", to: "好" }],
    glossary: {}
  };
  const { doc, api } = setup({ dict });
  doc.body.appendChild(el("div", {}, "Settings"));
  doc.body.appendChild(el("div", {}, "ok"));
  api.refresh();
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
  assert.equal(doc.body.childNodes[1].childNodes[0].nodeValue, "好");
  assert.equal(api.lookup("123"), null);
  assert.doesNotThrow(() => api.reload(null, null));
  assert.doesNotThrow(() => api.lookup(null));
  assert.doesNotThrow(() => api.audit());
});

test("MutationObserver incremental updates: childList, characterData and attributes", () => {
  const { doc, win, api } = setup();
  const observer = win._observers[0];
  assert.ok(observer, "observer should be installed");
  const added = el("div", {}, "Settings");
  doc.body.appendChild(added);
  observer.trigger([{ type: "childList", addedNodes: [added] }]);
  assert.equal(added.childNodes[0].nodeValue, "设置");
  const t = added.childNodes[0];
  t.nodeValue = "Save";
  observer.trigger([{ type: "characterData", target: t }]);
  assert.equal(t.nodeValue, "保存");
  const attrEl = el("div", { title: "Settings" });
  doc.body.appendChild(attrEl);
  observer.trigger([{ type: "childList", addedNodes: [attrEl] }]);
  assert.equal(attrEl.getAttribute("title"), "设置");
  attrEl.setAttribute("title", "Save");
  observer.trigger([{ type: "attributes", target: attrEl }]);
  assert.equal(attrEl.getAttribute("title"), "保存");
});

test("API surface: window.__capyZh and window.__appZh are the same object with required methods", () => {
  const doc = createDocument();
  doc.body.appendChild(el("div", {}, "Settings"));
  const win = createWindow(doc, { full: DICT, ver: "api-ver" });
  const booted = engine.boot(win);
  assert.ok(booted);
  assert.equal(win.__capyZh, booted);
  assert.equal(win.__appZh, booted);
  assert.equal(win.__appZhInjected, true);
  assert.equal(typeof booted.audit, "function");
  assert.equal(typeof booted.dump, "function");
  assert.equal(typeof booted.reload, "function");
  assert.equal(typeof booted.refresh, "function");
  assert.equal(typeof booted.version, "string");
  assert.equal(typeof booted.size, "number");
  assert.equal(typeof booted.rules, "number");
  assert.equal(typeof booted.stats.text, "number");
  assert.equal(typeof booted.stats.attr, "number");
  assert.equal(typeof booted.stats.ruleChecks, "number");
  assert.equal(typeof booted.errors, "function");
  assert.equal(typeof win.__capyZhInstalled.ver, "string");
  assert.equal(win.__capyZhInstalled.dictSize, booted.size);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
});

test("vm auto-boot reads __APP_ZH_DICT + __APP_ZH_RULES and exposes __appZh compatibility", () => {
  const doc = createDocument();
  doc.body.appendChild(el("div", {}, "Settings"));
  doc.body.appendChild(el("div", {}, "3 items"));
  const win = createWindow(doc, {
    dict: { Settings: "设置" },
    rules: [["^(\\d+) items$", "$1 项"]],
    ver: "legacy-ver"
  });
  const ctx = vm.createContext({ window: win, document: doc, console, ...win });
  vm.runInContext(engineSource(), ctx);
  assert.ok(win.__capyZh);
  assert.equal(win.__capyZh, win.__appZh);
  assert.equal(win.__capyZh.size, 1);
  assert.equal(win.__capyZh.rules, 1);
  assert.equal(win.__capyZhInstalled.ver, "legacy-ver");
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
  assert.equal(doc.body.childNodes[1].childNodes[0].nodeValue, "3 项");
  const a = win.__capyZh.audit();
  assert.ok(a.translated.includes("Settings"));
  assert.ok(a.used.includes("Settings"));
});

test("vm auto-boot prefers __CAPY_ZH_FULL and merges __APP_ZH_DICT", () => {
  const doc = createDocument();
  doc.body.appendChild(el("div", {}, "Settings"));
  doc.body.appendChild(el("div", {}, "Save"));
  const win = createWindow(doc, {
    full: { version: "full-1", exact: { Settings: "设置" }, patterns: [{ re: "^Save$", to: "保存" }], glossary: {} },
    dict: { Save: "另存为" },
    ver: "full-ver"
  });
  const ctx = vm.createContext({ window: win, document: doc, console, ...win });
  vm.runInContext(engineSource(), ctx);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
  assert.equal(doc.body.childNodes[1].childNodes[0].nodeValue, "另存为");
  assert.equal(win.__capyZh.dictVersion, "full-1");
});

test("rich text blocks translate inline bold and code as a whole", () => {
  const dict = {
    version: "rich-1",
    exact: {
      "Use **Find** with **Match case** in chat": "在聊天中使用 **查找** 并开启 **区分大小写** 搜索",
      "Type `/swarm` or `/goal` and go": "输入 `/swarm` 或 `/goal` 并开始",
      "A **bold** word": "一个 **粗体** 词"
    },
    patterns: [],
    glossary: {}
  };
  const { doc, api } = setup({ dict });
  const p1 = el("p", {}, "Use ", el("strong", {}, "Find"), " with ", el("strong", {}, "Match case"), " in chat");
  const p2 = el("p", {}, "Type ", el("code", {}, "/swarm"), " or ", el("code", {}, "/goal"), " and go");
  const p3 = el("p", {}, "A ", el("strong", {}, "bold"), " word");
  doc.body.appendChild(p1);
  doc.body.appendChild(p2);
  doc.body.appendChild(p3);
  api.refresh();
  assert.deepEqual(p1.childNodes.map((n) => n.nodeValue ?? n.childNodes[0].nodeValue), ["在聊天中使用 ", "查找", " 并开启 ", "区分大小写", " 搜索"]);
  assert.deepEqual(p2.childNodes.map((n) => n.nodeValue ?? n.childNodes[0].nodeValue), ["输入 ", "/swarm", " 或 ", "/goal", " 并开始"]);
  assert.deepEqual(p3.childNodes.map((n) => n.nodeValue ?? n.childNodes[0].nodeValue), ["一个 ", "粗体", " 词"]);
  const before = api.stats.text;
  api.refresh();
  assert.equal(api.stats.text, before);
  api.revert();
  assert.deepEqual(p1.childNodes.map((n) => n.nodeValue ?? n.childNodes[0].nodeValue), ["Use ", "Find", " with ", "Match case", " in chat"]);
  assert.deepEqual(p2.childNodes.map((n) => n.nodeValue ?? n.childNodes[0].nodeValue), ["Type ", "/swarm", " or ", "/goal", " and go"]);
});

test("rich text falls back to per-node translation when markers do not match", () => {
  const dict = {
    version: "rich-2",
    exact: { "A **bold** word": "一个粗体词", bold: "粗体" },
    patterns: [],
    glossary: {}
  };
  const { doc, api } = setup({ dict });
  const p = el("p", {}, "A ", el("strong", {}, "bold"), " word");
  doc.body.appendChild(p);
  api.refresh();
  assert.deepEqual(p.childNodes.map((n) => n.nodeValue ?? n.childNodes[0].nodeValue), ["A ", "粗体", " word"]);
});

test("paused rAF does not stall pending translations", () => {
  const { doc, win, api } = setup({ config: { interval: 60000 }, immediateTimers: false });
  win.requestAnimationFrame = () => 0;
  const observer = win._observers[0];
  const added = el("div", {}, "Settings");
  doc.body.appendChild(added);
  observer.trigger([{ type: "childList", addedNodes: [added] }]);
  assert.equal(added.childNodes[0].nodeValue, "Settings");
  const fallback = win._timers.find((t) => t.ms === 120);
  assert.ok(fallback, "a setTimeout fallback should be scheduled");
  fallback.fn();
  assert.equal(added.childNodes[0].nodeValue, "设置");
});

test("visibilitychange flushes pending work immediately", () => {
  const { doc, win, api } = setup({ config: { interval: 60000 }, immediateTimers: false });
  win.requestAnimationFrame = () => 0;
  const observer = win._observers[0];
  const added = el("div", {}, "Settings");
  doc.body.appendChild(added);
  observer.trigger([{ type: "childList", addedNodes: [added] }]);
  assert.equal(added.childNodes[0].nodeValue, "Settings");
  doc.visibilityState = "visible";
  win.dispatch("visibilitychange", {});
  assert.equal(added.childNodes[0].nodeValue, "设置");
});

test("double injection reloads instead of installing a second observer", () => {
  const doc = createDocument();
  doc.body.appendChild(el("div", {}, "Settings"));
  const win = createWindow(doc, { full: { version: "v1", exact: { Settings: "设置" }, patterns: [], glossary: {} } });
  const ctx = vm.createContext({ window: win, document: doc, console, ...win });
  vm.runInContext(engineSource(), ctx);
  const first = win.__capyZh;
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
  win.__CAPY_ZH_FULL = { version: "v2", exact: { Settings: "设置项" }, patterns: [], glossary: {} };
  vm.runInContext(engineSource(), ctx);
  assert.equal(win.__capyZh, first);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置项");
  assert.equal(win.__capyZh.dictVersion, "v2");
});
