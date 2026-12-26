/* Capy 简体中文运行时翻译引擎（零依赖，浏览器 / Node 均可加载）
 *
 * 设计目标：
 *   - 不改 Capy 任何文件；按英文原文匹配；词典没有的串保持英文（fail-open）。
 *   - 处理文本节点 + placeholder/title/aria-label/aria-description/aria-placeholder/alt
 *     以及 input[type=submit|button|reset] 的 value。
 *   - 精确匹配 -> 大小写唯一回退 -> 正则规则（捕获组再用词典译一次）-> 标点/括号/组合句式。
 *   - 跳过代码、终端、编辑器、diff、Markdown 正文、消息正文、输入区、contenteditable、
 *     [data-zh-skip]、canvas/svg 等。
 *   - MutationObserver 增量重译；WeakMap 记录写入值，支持 reload 回滚与幂等。
 *   - 开关：localStorage['capy-zh'] === 'off'（或 Alt+Shift+Z）。
 *   - 缺失串收集默认关闭；开启后只写本地 localStorage['capy-zh-missing']。
 *
 * 输入全局变量（全部可选，按优先级读取）：
 *   window.__CAPY_ZH_FULL / window.__CAPY_ZH_PAYLOAD  {version, exact, patterns, glossary}
 *   window.__APP_ZH_DICT / window.__CAPY_ZH_DICT      扁平 {英文: 中文}
 *   window.__APP_ZH_RULES / window.__CAPY_ZH_RULES    [[regex, 模板], ...] 或 [{re, to}, ...]
 *   window.__CAPY_ZH_VER                              版本串
 *   window.__CAPY_ZH_CONFIG                           {collect, skipSelectors, interval, shortcut, ...}
 *
 * 输出：
 *   window.__capyZh（与 window.__appZh 指向同一对象）
 *     { version, dictVersion, size, rules, stats, lookup, audit, dump, reload, refresh,
 *       setEnabled, setCollect, clearMissing, exportMissing, revert, flush, errors }
 */
(function () {
  "use strict";

  var ENGINE_VERSION = "0.1.2";
  var G = typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this;

  var MAX_TEXT_LEN = 400;
  var MAX_RULE_LEN = 160;
  var AUDIT_MAX_LEN = 400;
  var MAX_MISSING = 2000;
  var MAX_ERRORS = 50;
  var MAX_WALK_NODES = 60000;

  var ATTRS = ["placeholder", "title", "aria-label", "aria-description", "aria-placeholder", "alt"];
  var SKIP_TAGS_TEXT = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, SVG: 1, CANVAS: 1,
    TEXTAREA: 1, INPUT: 1, TEMPLATE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, MATH: 1, VIDEO: 1, AUDIO: 1,
    HEAD: 1, TITLE: 1
  };
  var SKIP_TAGS_ATTR = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, SVG: 1, CANVAS: 1,
    TEMPLATE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, MATH: 1, VIDEO: 1, AUDIO: 1, HEAD: 1, TITLE: 1
  };
  var SKIP_ROLES = { textbox: 1, code: 1 };
  var SKIP_CLASSES = [
    "cm-editor", "monaco-editor", "xterm", "prose", "markdown", "hljs", "shiki", "katex", "mermaid",
    "diff", "terminal", "code-block", "code-editor", "source-code", "message-body", "message-content",
    "chat-message", "thread-message", "diff-view"
  ];
  var RICH_BLOCK_TAGS = {
    P: 1, LI: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, TD: 1, TH: 1, BLOCKQUOTE: 1,
    DIV: 1, SPAN: 1, LABEL: 1, FIGCAPTION: 1, DT: 1, DD: 1
  };
  var RICH_MARKERS = {
    STRONG: { type: "strong", open: "**", close: "**" },
    B: { type: "strong", open: "**", close: "**" },
    EM: { type: "em", open: "*", close: "*" },
    I: { type: "em", open: "*", close: "*" },
    CODE: { type: "code", open: "`", close: "`" },
    A: { type: "link", open: "[", close: "]" }
  };
  var CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
  var CJK_PUNCT_RE = /[\u3000-\u303f\uff00-\uffef]/;
  var ASCII_LETTER_RE = /[A-Za-z]/;
  var EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  var URL_RE = /^(?:https?:|wss?:|data:|blob:|mailto:|file:|\/\/)/i;
  var NUMERIC_RE = /^[-\d\s.,%:/+]+$/;
  var SUFFIX_RE = /^(.*?)([:：?？!！.。…]+)$/;
  var PAREN_RE = /^\((.*)\)$/;
  var COMPOSE_PREFIX_RE = /^(Threads|Issues|Pull requests|Automations) from (.+)$/i;
  var COMPOSE_TYPES = { threads: "线程", issues: "议题", "pull requests": "拉取请求", automations: "自动化" };

  function norm(s) {
    return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  }

  function isCjk(s) {
    return CJK_RE.test(s);
  }

  function hasAsciiLetter(s) {
    return ASCII_LETTER_RE.test(s);
  }

  function cleanSpaces(s) {
    return String(s)
      .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1")
      .replace(/([\u4e00-\u9fff])\s+(?=[，。！？：；、）】」》])/g, "$1")
      .replace(/([（【「《])\s+(?=[\u4e00-\u9fff])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  function mapPunct(p) {
    if (p === "..." || p === "…") return "…";
    return String(p).replace(/:/g, "：").replace(/\?/g, "？").replace(/!/g, "！").replace(/…/g, "…");
  }

  function normalizePatterns(raw) {
    var out = [];
    if (!raw) return out;
    if (!Array.isArray(raw)) raw = [raw];
    for (var i = 0; i < raw.length; i++) {
      var item = raw[i];
      var re = null;
      var to = null;
      if (Array.isArray(item) && item.length >= 2) { re = item[0]; to = item[1]; }
      else if (item && typeof item === "object") { re = item.re; to = item.to; }
      if (typeof re !== "string" || typeof to !== "string") continue;
      out.push({ re: re, to: to });
    }
    return out;
  }

  /* 把完整 schema、扁平词典、规则数组合并成统一结构。 */
  function normalizePayload(payload, extraRules) {
    var exact = {};
    var patterns = [];
    var glossary = {};
    var version = null;
    if (payload && typeof payload === "object") {
      if (payload.exact && typeof payload.exact === "object" && !Array.isArray(payload.exact)) {
        exact = payload.exact;
        patterns = normalizePatterns(payload.patterns);
        glossary = payload.glossary && typeof payload.glossary === "object" ? payload.glossary : {};
        version = payload.version || null;
      } else if (payload.dict && typeof payload.dict === "object") {
        exact = payload.dict;
        patterns = normalizePatterns(payload.patterns || payload.rules);
        glossary = payload.glossary || {};
        version = payload.version || null;
      } else {
        exact = payload;
      }
    }
    if (extraRules) patterns = patterns.concat(normalizePatterns(extraRules));
    return { exact: exact, patterns: patterns, glossary: glossary, version: version };
  }

  function createLookup(payload, extraRules) {
    var data = normalizePayload(payload, extraRules);
    var exactMap = Object.create(null);
    var lowerMap = Object.create(null);
    var rules = [];
    var seenRules = Object.create(null);
    var stats = { ruleChecks: 0 };
    var usedKeys = Object.create(null);
    var missCache = Object.create(null);
    var dictVersion = data.version || null;

    function buildExact(src) {
      exactMap = Object.create(null);
      lowerMap = Object.create(null);
      if (!src || typeof src !== "object") return;
      for (var k in src) {
        if (!Object.prototype.hasOwnProperty.call(src, k)) continue;
        var v = src[k];
        if (typeof v !== "string" || !v) continue;
        var key = norm(k);
        if (!key) continue;
        exactMap[key] = v;
        var low = key.toLowerCase();
        if (!(low in lowerMap)) lowerMap[low] = { value: v, key: key };
        else if (lowerMap[low] && lowerMap[low].value !== v) lowerMap[low] = null;
      }
    }

    function buildRules(src) {
      rules = [];
      seenRules = Object.create(null);
      for (var i = 0; i < src.length; i++) {
        var r = src[i];
        if (!r || typeof r.re !== "string" || typeof r.to !== "string") continue;
        if (seenRules[r.re]) continue;
        try {
          var compiled = new RegExp(r.re);
          seenRules[r.re] = 1;
          rules.push({ re: compiled, source: r.re, to: r.to });
        } catch (e) { /* 坏规则跳过，fail-open */ }
      }
    }

    buildExact(data.exact);
    buildRules(data.patterns);

    function exactLookup(t) {
      var hit = exactMap[t];
      if (hit !== undefined) { usedKeys[t] = 1; return hit; }
      var low = t.toLowerCase();
      var lowHit = lowerMap[low];
      if (lowHit) { usedKeys[lowHit.key] = 1; return lowHit.value; }
      return null;
    }

    function translateGroup(g) {
      if (g == null) return "";
      var n = norm(g);
      if (!n) return String(g);
      var hit = exactLookup(n);
      return hit !== null ? hit : String(g);
    }

    function applyRules(t) {
      for (var i = 0; i < rules.length; i++) {
        stats.ruleChecks++;
        var r = rules[i];
        var m = r.re.exec(t);
        if (!m) continue;
        var out = r.to;
        for (var g = m.length - 1; g >= 1; g--) {
          out = out.split("$" + g).join(translateGroup(m[g]));
        }
        out = cleanSpaces(out);
        if (out && out !== t) return out;
      }
      return null;
    }

    function compose(t) {
      var parts = t.split(", ");
      if (parts.length < 2 || parts.length > 3) return null;
      var out = [];
      for (var i = 0; i < parts.length; i++) {
        var seg = parts[i].trim();
        if (!seg) return null;
        var direct = exactLookup(seg);
        if (direct !== null) { out.push(direct); continue; }
        var pref = COMPOSE_PREFIX_RE.exec(seg);
        if (pref) {
          var kind = pref[1].toLowerCase();
          var innerRaw = pref[2].trim();
          var inner = exactLookup(innerRaw);
          if (inner === null) inner = innerRaw;
          out.push("来自" + inner + "的" + (COMPOSE_TYPES[kind] || "线程"));
          continue;
        }
        return null;
      }
      return out.join("，");
    }

    function lookup(raw) {
      try {
        if (raw == null) return null;
        var t = norm(raw);
        if (!t) return null;
        if (t.length > MAX_TEXT_LEN) return null;
        if (!hasAsciiLetter(t)) return null;
        if (isCjk(t)) return null;

        var hit = exactLookup(t);
        if (hit !== null) return hit;

        if (missCache[t]) return null;

        var res = compose(t);
        if (!res && t.length <= MAX_RULE_LEN) res = applyRules(t);

        if (!res) {
          var sm = SUFFIX_RE.exec(t);
          if (sm) {
            var baseKey = sm[1].trim();
            if (baseKey) {
              var base = exactLookup(baseKey);
              if (base !== null) res = base + mapPunct(sm[2]);
            }
          }
        }
        if (!res) {
          var pm = PAREN_RE.exec(t);
          if (pm) {
            var inner = exactLookup(pm[1].trim());
            if (inner !== null) res = "（" + inner + "）";
          }
        }

        if (!res || res === t) {
          missCache[t] = 1;
          return null;
        }
        return res;
      } catch (e) {
        return null;
      }
    }

    return {
      lookup: lookup,
      exactLookup: function (raw) {
        var t = norm(raw);
        if (!t || isCjk(t)) return null;
        return exactLookup(t);
      },
      size: function () { return Object.keys(exactMap).length; },
      ruleCount: function () { return rules.length; },
      dictVersion: function () { return dictVersion; },
      glossary: data.glossary,
      stats: stats,
      usedKeys: usedKeys,
      resetUsed: function () { usedKeys = Object.create(null); },
      clearMissCache: function () { missCache = Object.create(null); },
      reload: function (nextPayload, nextRules) {
        var next = normalizePayload(nextPayload, nextRules);
        buildExact(next.exact);
        buildRules(next.patterns);
        dictVersion = next.version || null;
        missCache = Object.create(null);
        usedKeys = Object.create(null);
        stats.ruleChecks = 0;
        return { size: Object.keys(exactMap).length, rules: rules.length };
      },
      setDict: function (flat) {
        if (!flat || typeof flat !== "object") return;
        for (var k in flat) {
          if (!Object.prototype.hasOwnProperty.call(flat, k)) continue;
          var v = flat[k];
          if (typeof v !== "string" || !v) continue;
          var key = norm(k);
          if (!key) continue;
          exactMap[key] = v;
          var low = key.toLowerCase();
          if (!(low in lowerMap)) lowerMap[low] = { value: v, key: key };
          else if (lowerMap[low] && lowerMap[low].value !== v) lowerMap[low] = null;
        }
        missCache = Object.create(null);
      }
    };
  }

  function readGlobals(win) {
    var full = win.__CAPY_ZH_FULL || win.__CAPY_ZH_PAYLOAD || null;
    var flat = win.__APP_ZH_DICT || win.__CAPY_ZH_DICT || null;
    var rules = win.__APP_ZH_RULES || win.__CAPY_ZH_RULES || null;
    var payload = null;
    if (full && typeof full === "object" && (full.exact || full.dict || full.patterns)) {
      payload = {
        version: full.version || win.__CAPY_ZH_VER || null,
        exact: full.exact || full.dict || {},
        patterns: full.patterns || full.rules || [],
        glossary: full.glossary || {}
      };
      if (flat && typeof flat === "object") {
        for (var k in flat) {
          if (Object.prototype.hasOwnProperty.call(flat, k) && typeof flat[k] === "string") payload.exact[k] = flat[k];
        }
      }
      if (rules) payload.patterns = normalizePatterns(payload.patterns).concat(normalizePatterns(rules));
    } else if (flat && typeof flat === "object") {
      payload = { version: win.__CAPY_ZH_VER || null, exact: flat, patterns: normalizePatterns(rules), glossary: {} };
    } else if (full && typeof full === "object") {
      payload = { version: win.__CAPY_ZH_VER || null, exact: full, patterns: normalizePatterns(rules), glossary: {} };
    } else {
      payload = { version: win.__CAPY_ZH_VER || null, exact: {}, patterns: normalizePatterns(rules), glossary: {} };
    }
    return payload;
  }

  function createEngine(win, doc, payload, config) {
    win = win || {};
    doc = doc || win.document || null;
    var cfg = {
      collect: false,
      skipSelectors: [],
      interval: 4000,
      refreshInterval: 2000,
      shortcut: true,
      maxTextLen: MAX_TEXT_LEN,
      maxRuleLen: MAX_RULE_LEN
    };
    var userCfg = config || win.__CAPY_ZH_CONFIG || {};
    for (var ck in userCfg) if (Object.prototype.hasOwnProperty.call(userCfg, ck)) cfg[ck] = userCfg[ck];

    var lookupApi = createLookup(payload || readGlobals(win));
    var stats = { text: 0, attr: 0, title: 0 };
    Object.defineProperty(stats, "ruleChecks", {
      enumerable: true,
      get: function () { return lookupApi.stats.ruleChecks; }
    });
    var errors = [];
    var wroteText = new WeakMap();
    var wroteAttrs = new WeakMap();
    var richBlocks = new WeakMap();
    var wroteTitle = null;
    var missingSet = Object.create(null);
    var missingList = [];
    var observer = null;
    var started = false;
    var flushing = false;
    var pending = [];
    var pendingSet = new Set();
    var flushScheduled = false;
    var flushTimer = null;
    var flushRaf = null;
    var intervals = [];
    var rootEl = null;

    function noteError(e) {
      try {
        if (errors.length < MAX_ERRORS) errors.push(String((e && e.message) || e));
        win.__capyZhErrors = errors;
        win.__appZhErrors = errors;
      } catch (e2) {}
    }

    function storage() {
      try { return win.localStorage || null; } catch (e) { return null; }
    }
    function getItem(key) {
      try { var s = storage(); return s ? s.getItem(key) : null; } catch (e) { return null; }
    }
    function setItem(key, val) {
      try { var s = storage(); if (s) s.setItem(key, val); } catch (e) {}
    }
    function removeItem(key) {
      try { var s = storage(); if (s) s.removeItem(key); } catch (e) {}
    }

    function isEnabled() {
      return getItem("capy-zh") !== "off";
    }
    function isCollectEnabled() {
      return cfg.collect === true || getItem("capy-zh-collect") === "on";
    }

    function loadMissing() {
      try {
        var raw = getItem("capy-zh-missing");
        if (!raw) return;
        var arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return;
        for (var i = 0; i < arr.length && missingList.length < MAX_MISSING; i++) {
          var t = norm(arr[i]);
          if (t && !missingSet[t]) { missingSet[t] = 1; missingList.push(t); }
        }
      } catch (e) {}
    }
    function persistMissing() {
      try { setItem("capy-zh-missing", JSON.stringify(missingList)); } catch (e) {}
    }
    function collectMissing(raw) {
      try {
        if (!isCollectEnabled()) return;
        var t = norm(raw);
        if (!t || t.length > 200) return;
        if (!hasAsciiLetter(t) || isCjk(t)) return;
        if (NUMERIC_RE.test(t) || URL_RE.test(t) || EMAIL_RE.test(t)) return;
        if (missingSet[t]) return;
        if (missingList.length >= MAX_MISSING) return;
        missingSet[t] = 1;
        missingList.push(t);
        persistMissing();
      } catch (e) { noteError(e); }
    }

    function getParent(el) {
      if (!el) return null;
      if (el.parentElement) return el.parentElement;
      var p = el.parentNode;
      return p && p.nodeType === 1 ? p : null;
    }

    function hasSkipClass(cls) {
      var tokens = String(cls).split(/\s+/);
      for (var i = 0; i < tokens.length; i++) {
        var tok = tokens[i];
        if (!tok) continue;
        for (var j = 0; j < SKIP_CLASSES.length; j++) {
          var c = SKIP_CLASSES[j];
          if (tok === c || tok.indexOf(c + "-") === 0 || tok.indexOf(c + "_") === 0 ||
              tok.indexOf(":" + c) >= 0 || tok.indexOf(":" + c + "-") >= 0) return true;
        }
      }
      return false;
    }

    function isSkipped(el, mode) {
      var cur = el;
      var tags = mode === "attr" ? SKIP_TAGS_ATTR : SKIP_TAGS_TEXT;
      while (cur && cur.nodeType === 1) {
        var tag = String(cur.tagName || "").toUpperCase();
        if (tags[tag]) return true;
        if (cur.isContentEditable) return true;
        var ce = cur.getAttribute && cur.getAttribute("contenteditable");
        if (ce !== null && ce !== undefined && String(ce).toLowerCase() !== "false") return true;
        if (cur.hasAttribute && (cur.hasAttribute("data-zh-skip") || cur.hasAttribute("data-capy-no-translate"))) return true;
        var tr = cur.getAttribute && cur.getAttribute("translate");
        if (tr && String(tr).toLowerCase() === "no") return true;
        var role = cur.getAttribute && cur.getAttribute("role");
        if (role && SKIP_ROLES[String(role).toLowerCase()]) return true;
        var cls = cur.getAttribute && cur.getAttribute("class");
        if (cls && hasSkipClass(cls)) return true;
        if (cfg.skipSelectors && cfg.skipSelectors.length && cur.matches) {
          for (var s = 0; s < cfg.skipSelectors.length; s++) {
            try { if (cur.matches(cfg.skipSelectors[s])) return true; } catch (e) {}
          }
        }
        cur = getParent(cur);
      }
      return false;
    }

    function translateTextNode(node) {
      try {
        var raw = node.nodeValue;
        if (!raw || !raw.trim()) return;
        if (raw.length > cfg.maxTextLen) return;
        if (!hasAsciiLetter(raw) || isCjk(raw)) return;
        var parent = getParent(node);
        if (parent && isSkipped(parent, "text")) return;
        var rec = wroteText.get(node);
        if (rec && node.nodeValue === rec.to) return;
        var v = lookupApi.lookup(raw);
        if (v === null) { collectMissing(raw); return; }
        var lead = /^\s*/.exec(raw)[0];
        var tail = /\s*$/.exec(raw)[0];
        var next = lead + v + tail;
        if (next === raw) return;
        wroteText.set(node, { from: raw, to: next });
        node.nodeValue = next;
        stats.text++;
      } catch (e) { noteError(e); }
    }

    function firstTextNode(el) {
      if (!el) return null;
      var kids = el.childNodes || [];
      for (var i = 0; i < kids.length; i++) {
        if (kids[i].nodeType === 3) return kids[i];
        if (kids[i].nodeType === 1) {
          var inner = firstTextNode(kids[i]);
          if (inner) return inner;
        }
      }
      return null;
    }

    function isRichBlock(el) {
      if (!el || el.nodeType !== 1) return false;
      var tag = String(el.tagName || "").toUpperCase();
      if (!RICH_BLOCK_TAGS[tag]) return false;
      var kids = el.childNodes || [];
      var hasMarker = false;
      var hasText = false;
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (c.nodeType === 3) {
          if (c.nodeValue && c.nodeValue.trim()) hasText = true;
          continue;
        }
        if (c.nodeType !== 1) return false;
        var ctag = String(c.tagName || "").toUpperCase();
        if (!RICH_MARKERS[ctag]) return false;
        var ck = c.childNodes || [];
        for (var j = 0; j < ck.length; j++) {
          if (ck[j].nodeType !== 3) return false;
        }
        hasMarker = true;
      }
      return hasMarker && hasText;
    }

    function buildRichMarkdown(el) {
      var kids = el.childNodes || [];
      var parts = [];
      var slots = [];
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (c.nodeType === 3) {
          parts.push(c.nodeValue);
          slots.push({ type: "text", node: c });
        } else if (c.nodeType === 1) {
          var tag = String(c.tagName || "").toUpperCase();
          var marker = RICH_MARKERS[tag];
          if (!marker) return null;
          var inner = "";
          var ck = c.childNodes || [];
          for (var j = 0; j < ck.length; j++) {
            if (ck[j].nodeType !== 3) return null;
            inner += ck[j].nodeValue;
          }
          if (marker.type === "link") {
            var href = c.getAttribute ? (c.getAttribute("href") || "") : "";
            parts.push("[" + inner + "](" + href + ")");
          } else {
            parts.push(marker.open + inner + marker.close);
          }
          slots.push({ type: marker.type, el: c });
        } else {
          return null;
        }
      }
      return { markdown: parts.join(""), slots: slots };
    }

    function parseRichMarkdown(s) {
      var segs = [];
      var buf = "";
      var i = 0;
      function flushBuf() {
        if (buf) { segs.push({ type: "text", text: buf }); buf = ""; }
      }
      while (i < s.length) {
        if (s.charAt(i) === "*" && s.charAt(i + 1) === "*") {
          var endStrong = s.indexOf("**", i + 2);
          if (endStrong < 0) { buf += s.slice(i); break; }
          flushBuf();
          segs.push({ type: "strong", text: s.slice(i + 2, endStrong) });
          i = endStrong + 2;
        } else if (s.charAt(i) === "`") {
          var endCode = s.indexOf("`", i + 1);
          if (endCode < 0) { buf += s.slice(i); break; }
          flushBuf();
          segs.push({ type: "code", text: s.slice(i + 1, endCode) });
          i = endCode + 1;
        } else if (s.charAt(i) === "*") {
          var endEm = s.indexOf("*", i + 1);
          if (endEm < 0) { buf += s.slice(i); break; }
          flushBuf();
          segs.push({ type: "em", text: s.slice(i + 1, endEm) });
          i = endEm + 1;
        } else if (s.charAt(i) === "[") {
          var close = s.indexOf("](", i + 1);
          var endParen = close >= 0 ? s.indexOf(")", close + 2) : -1;
          if (close < 0 || endParen < 0) { buf += s.charAt(i); i++; continue; }
          flushBuf();
          segs.push({ type: "link", text: s.slice(i + 1, close), href: s.slice(close + 2, endParen) });
          i = endParen + 1;
        } else {
          buf += s.charAt(i);
          i++;
        }
      }
      flushBuf();
      return segs;
    }

    function translateRichBlock(el) {
      try {
        var built = buildRichMarkdown(el);
        if (!built) return false;
        var md = norm(built.markdown);
        if (!md || md.length > cfg.maxTextLen) return false;
        var prev = richBlocks.get(el);
        if (prev && prev.to === md) return true;
        var translated = lookupApi.lookup(md);
        if (translated === null) return false;
        translated = cleanSpaces(translated);
        var segs = parseRichMarkdown(translated);
        var slots = built.slots;
        var slotTypes = [];
        var slotMap = [];
        for (var i = 0; i < slots.length; i++) {
          if (slots[i].type === "text" && slots[i].node.nodeValue === "") continue;
          slotTypes.push(slots[i].type);
          slotMap.push(slots[i]);
        }
        if (slotTypes.length !== segs.length) return false;
        for (var k = 0; k < slotTypes.length; k++) {
          if (slotTypes[k] !== segs[k].type) return false;
        }
        var targets = [];
        for (var m = 0; m < slotMap.length; m++) {
          var slot = slotMap[m];
          var seg = segs[m];
          var node = slot.type === "text" ? slot.node : firstTextNode(slot.el);
          if (!node) return false;
          targets.push({ node: node, text: seg.text });
        }
        for (var t = 0; t < targets.length; t++) {
          var tn = targets[t].node;
          var next = targets[t].text;
          if (tn.nodeValue === next) continue;
          var rec = wroteText.get(tn);
          if (rec && tn.nodeValue === rec.to) wroteText.set(tn, { from: rec.from, to: next });
          else wroteText.set(tn, { from: tn.nodeValue, to: next });
          tn.nodeValue = next;
          stats.text++;
        }
        richBlocks.set(el, { from: md, to: translated });
        return true;
      } catch (e) { noteError(e); return false; }
    }

    function isTranslatedRichNode(node) {
      var block = findRichBlockAncestor(node);
      if (!block) return false;
      var rec = richBlocks.get(block);
      if (!rec) return false;
      var built = buildRichMarkdown(block);
      return !!built && norm(built.markdown) === rec.to;
    }

    function findRichBlockAncestor(node) {
      var cur = getParent(node);
      while (cur && cur.nodeType === 1) {
        if (isRichBlock(cur)) return cur;
        cur = getParent(cur);
      }
      return null;
    }

    function translateAttrValue(el, attr, val) {
      try {
        if (!val || val.length > cfg.maxTextLen) return;
        if (!hasAsciiLetter(val) || isCjk(val)) return;
        var v = lookupApi.lookup(val);
        if (v === null) { collectMissing(val); return; }
        if (v === val) return;
        var rec = wroteAttrs.get(el);
        if (!rec) { rec = {}; wroteAttrs.set(el, rec); }
        var prev = rec[attr];
        if (prev && prev.to === val) return;
        rec[attr] = { from: val, to: v };
        if (attr === "value") el.value = v;
        else el.setAttribute(attr, v);
        stats.attr++;
      } catch (e) { noteError(e); }
    }

    function translateAttrs(el) {
      try {
        if (!el || el.nodeType !== 1) return;
        if (isSkipped(el, "attr")) return;
        for (var i = 0; i < ATTRS.length; i++) {
          var attr = ATTRS[i];
          var val = el.getAttribute && el.getAttribute(attr);
          if (val) translateAttrValue(el, attr, val);
        }
        if (String(el.tagName || "").toUpperCase() === "INPUT") {
          var type = String((el.getAttribute && el.getAttribute("type")) || "").toLowerCase();
          if (type === "submit" || type === "button" || type === "reset") {
            var v = el.value;
            if (v) translateAttrValue(el, "value", v);
          }
        }
      } catch (e) { noteError(e); }
    }

    function translateTitle() {
      try {
        if (!doc || typeof doc.title !== "string") return;
        var raw = doc.title;
        if (!raw || raw.length > cfg.maxTextLen || !hasAsciiLetter(raw) || isCjk(raw)) return;
        if (wroteTitle && doc.title === wroteTitle.to) return;
        var v = lookupApi.lookup(raw);
        if (v === null) { collectMissing(raw); return; }
        if (v === raw) return;
        wroteTitle = { from: raw, to: v };
        doc.title = v;
        stats.title++;
      } catch (e) { noteError(e); }
    }

    function eachNode(root, visit) {
      if (!root) return;
      if (root.nodeType === 3) { visit(root); return; }
      if (root.nodeType !== 1 && root.nodeType !== 9) return;
      if (doc && typeof doc.createTreeWalker === "function") {
        var walker = doc.createTreeWalker(root, 1 | 4, null);
        var n = walker.nextNode();
        var count = 0;
        while (n && count < MAX_WALK_NODES) {
          count++;
          visit(n);
          n = walker.nextNode();
        }
        return;
      }
      var stack = [];
      var first = root.childNodes || root.children || [];
      for (var i = first.length - 1; i >= 0; i--) stack.push(first[i]);
      var c = 0;
      while (stack.length && c < MAX_WALK_NODES) {
        var cur = stack.pop();
        c++;
        visit(cur);
        if (cur.nodeType === 1) {
          var kids = cur.childNodes || cur.children || [];
          for (var j = kids.length - 1; j >= 0; j--) stack.push(kids[j]);
        }
      }
    }

    function walkNodes(root, visit) {
      var stack = [];
      if (root.nodeType === 1 || root.nodeType === 9) {
        var kids = root.childNodes || [];
        for (var i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else {
        stack.push(root);
      }
      var count = 0;
      while (stack.length && count < MAX_WALK_NODES) {
        var n = stack.pop();
        count++;
        var skipChildren = visit(n);
        if (!skipChildren && n.nodeType === 1) {
          var ch = n.childNodes || [];
          for (var j = ch.length - 1; j >= 0; j--) stack.push(ch[j]);
        }
      }
    }

    function walk(root) {
      if (!root) return;
      try {
        if (root.nodeType === 3) {
          var richParent = findRichBlockAncestor(root);
          if (richParent && translateRichBlock(richParent)) return;
          translateTextNode(root);
          return;
        }
        if (root.nodeType !== 1 && root.nodeType !== 9) return;
        if (root.nodeType === 1) {
          if (isSkipped(root, "attr")) return;
          translateAttrs(root);
          if (isSkipped(root, "text")) return;
          if (isRichBlock(root) && translateRichBlock(root)) return;
        }
        walkNodes(root, function (n) {
          if (n.nodeType === 3) { translateTextNode(n); return false; }
          if (n.nodeType === 1) {
            if (isSkipped(n, "attr")) return true;
            translateAttrs(n);
            if (isSkipped(n, "text")) return true;
            if (isRichBlock(n) && translateRichBlock(n)) return true;
            return false;
          }
          return false;
        });
      } catch (e) { noteError(e); }
    }

    function refreshInputs() {
      try {
        if (!doc || !doc.querySelectorAll) return 0;
        var list = doc.querySelectorAll('input[type="submit"],input[type="button"],input[type="reset"]');
        var n = 0;
        for (var i = 0; i < list.length; i++) {
          try {
            if (isSkipped(list[i], "attr")) continue;
            var v = list[i].value;
            if (v) translateAttrValue(list[i], "value", v);
            n++;
          } catch (e) { noteError(e); }
        }
        return n;
      } catch (e) { noteError(e); return 0; }
    }

    function getRoot() {
      return (doc && (doc.body || doc.documentElement)) || null;
    }

    function clearFlushHandles() {
      flushScheduled = false;
      if (flushTimer !== null) {
        try {
          var ct = win.clearTimeout || (typeof clearTimeout === "function" ? clearTimeout : null);
          if (ct) ct(flushTimer);
        } catch (e) {}
        flushTimer = null;
      }
      if (flushRaf !== null) {
        try {
          var ca = win.cancelAnimationFrame || (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : null);
          if (ca) ca(flushRaf);
        } catch (e) {}
        flushRaf = null;
      }
    }

    function flush() {
      if (flushing) return;
      if (!isEnabled()) {
        pending = [];
        pendingSet = new Set();
        clearFlushHandles();
        return;
      }
      flushing = true;
      clearFlushHandles();
      try {
        var roots = pending;
        pending = [];
        pendingSet = new Set();
        for (var i = 0; i < roots.length; i++) {
          var r = roots[i];
          try {
            if (r && r.nodeType === 1 && r.isConnected === false) continue;
            walk(r);
          } catch (e) { noteError(e); }
        }
        translateTitle();
      } catch (e) { noteError(e); }
      flushing = false;
      if (pending.length) schedule(null);
    }

    function schedule(root) {
      if (!isEnabled()) return;
      try {
        if (!root) root = getRoot();
        if (!root) return;
        if (!pendingSet.has(root)) {
          pendingSet.add(root);
          pending.push(root);
        }
        if (flushing || flushScheduled) return;
        flushScheduled = true;
        var run = function () { try { flush(); } catch (e) { noteError(e); } };
        var raf = win.requestAnimationFrame || (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
        if (raf) {
          try { flushRaf = raf(run); } catch (e) { flushRaf = null; }
          if (!flushScheduled) flushRaf = null;
        }
        if (flushScheduled) {
          var st = win.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
          if (st) {
            flushTimer = st(function () {
              flushTimer = null;
              if (flushScheduled) run();
            }, 120);
          } else if (!raf) {
            run();
          }
        }
      } catch (e) { noteError(e); }
    }

    function revertAll() {
      var n = 0;
      try {
        var root = getRoot();
        eachNode(root, function (node) {
          if (node.nodeType === 3) {
            var rec = wroteText.get(node);
            if (rec && node.nodeValue === rec.to) { node.nodeValue = rec.from; n++; }
          } else if (node.nodeType === 1) {
            var arec = wroteAttrs.get(node);
            if (arec) {
              for (var a in arec) {
                if (!Object.prototype.hasOwnProperty.call(arec, a)) continue;
                var cur = a === "value" ? node.value : node.getAttribute(a);
                if (cur === arec[a].to) {
                  if (a === "value") node.value = arec[a].from;
                  else node.setAttribute(a, arec[a].from);
                  n++;
                }
              }
            }
          }
        });
        if (wroteTitle && doc && doc.title === wroteTitle.to) { doc.title = wroteTitle.from; n++; }
      } catch (e) { noteError(e); }
      wroteText = new WeakMap();
      wroteAttrs = new WeakMap();
      richBlocks = new WeakMap();
      wroteTitle = null;
      return n;
    }

    function audit() {
      var translated = Object.create(null);
      var remaining = Object.create(null);
      function consider(raw) {
        var t = norm(raw);
        if (!t || t.length > AUDIT_MAX_LEN) return;
        if (!/[A-Za-z]{2}/.test(t)) return;
        if (isCjk(t)) return;
        if (CJK_PUNCT_RE.test(t)) return;
        if (NUMERIC_RE.test(t)) return;
        if (lookupApi.lookup(t) !== null) translated[t] = 1;
        else remaining[t] = 1;
      }
      try {
        var root = getRoot();
        eachNode(root, function (n) {
          if (n.nodeType === 3) {
            var p = getParent(n);
            if (!p || !isSkipped(p, "text")) {
              if (isTranslatedRichNode(n)) return;
              var rec = wroteText.get(n);
              consider(rec && n.nodeValue === rec.to ? rec.from : n.nodeValue);
            }
          } else if (n.nodeType === 1 && !isSkipped(n, "attr")) {
            for (var i = 0; i < ATTRS.length; i++) {
              var v = n.getAttribute && n.getAttribute(ATTRS[i]);
              if (!v) continue;
              var arec = wroteAttrs.get(n);
              var ra = arec && arec[ATTRS[i]];
              consider(ra && ra.to === v ? ra.from : v);
            }
            if (String(n.tagName || "").toUpperCase() === "INPUT") {
              var ty = String((n.getAttribute && n.getAttribute("type")) || "").toLowerCase();
              if (ty === "submit" || ty === "button" || ty === "reset") {
                var vrec = wroteAttrs.get(n);
                var rv = vrec && vrec.value;
                consider(rv && rv.to === n.value ? rv.from : n.value);
              }
            }
          }
        });
      } catch (e) { noteError(e); }
      return {
        translated: Object.keys(translated),
        remaining: Object.keys(remaining),
        used: Object.keys(lookupApi.usedKeys)
      };
    }

    function dump() {
      var a = audit();
      return {
        version: ENGINE_VERSION,
        dictVersion: lookupApi.dictVersion(),
        missing: missingList.slice(),
        translated: a.translated,
        remaining: a.remaining,
        used: a.used
      };
    }

    function onMutations(records) {
      try {
        if (!isEnabled()) return;
        for (var i = 0; i < records.length; i++) {
          var r = records[i];
          if (r.type === "characterData") {
            var val = r.target && r.target.nodeValue;
            if (val && hasAsciiLetter(val) && !isCjk(val)) {
              var p = getParent(r.target);
              if (!p || !isSkipped(p, "text")) schedule(r.target);
            }
          } else if (r.type === "attributes") {
            if (r.target) schedule(r.target);
          } else {
            for (var j = 0; j < r.addedNodes.length; j++) {
              var node = r.addedNodes[j];
              if (node.nodeType === 1 || node.nodeType === 3) schedule(node);
            }
          }
        }
      } catch (e) { noteError(e); }
    }

    function begin() {
      if (started || !isEnabled()) return;
      started = true;
      try {
        var root = getRoot();
        if (!root) return;
        rootEl = doc.documentElement || root;
        walk(root);
        translateTitle();
        schedule(root);
        var MO = win.MutationObserver || (typeof MutationObserver !== "undefined" ? MutationObserver : null);
        if (MO && rootEl) {
          observer = new MO(onMutations);
          observer.observe(rootEl, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ATTRS.concat(["value"])
          });
        }
        var si = win.setInterval || (typeof setInterval !== "function" ? null : setInterval);
        if (si) {
          intervals.push(si(function () { try { if (isEnabled()) refreshInputs(); } catch (e) { noteError(e); } }, cfg.refreshInterval));
          intervals.push(si(function () { try { if (isEnabled()) schedule(getRoot()); } catch (e) { noteError(e); } }, cfg.interval));
        }
        if (win.addEventListener) {
          win.addEventListener("visibilitychange", function () {
            try {
              if (isEnabled() && doc.visibilityState !== "hidden") {
                if (pending.length) flush();
                schedule(getRoot());
              }
            } catch (e) { noteError(e); }
          });
        }
        var st = win.setTimeout || (typeof setTimeout === "function" ? setTimeout : null);
        if (st) {
          st(function () { try { if (isEnabled()) schedule(getRoot()); } catch (e) { noteError(e); } }, 800);
          st(function () { try { if (isEnabled()) schedule(getRoot()); } catch (e) { noteError(e); } }, 2500);
        }
      } catch (e) { noteError(e); }
    }

    function stop() {
      started = false;
      try { if (observer) observer.disconnect(); } catch (e) {}
      observer = null;
      clearFlushHandles();
      pending = [];
      pendingSet = new Set();
      for (var i = 0; i < intervals.length; i++) {
        try {
          var ci = win.clearInterval || (typeof clearInterval === "function" ? clearInterval : null);
          if (ci) ci(intervals[i]);
        } catch (e) {}
      }
      intervals = [];
    }

    function start() {
      if (!isEnabled()) return;
      if (doc && doc.readyState === "loading" && !getRoot()) {
        if (win.addEventListener) {
          win.addEventListener("DOMContentLoaded", function onReady() {
            try { win.removeEventListener("DOMContentLoaded", onReady); } catch (e) {}
            begin();
          }, { once: true });
        }
        return;
      }
      begin();
    }

    function setEnabled(on) {
      try {
        setItem("capy-zh", on ? "on" : "off");
        if (on) { start(); schedule(getRoot()); }
        else { stop(); revertAll(); }
        return !!on;
      } catch (e) { noteError(e); return false; }
    }

    function setCollect(on) {
      try {
        setItem("capy-zh-collect", on ? "on" : "off");
        cfg.collect = !!on;
        if (on) schedule(getRoot());
        return !!on;
      } catch (e) { noteError(e); return false; }
    }

    function clearMissing() {
      missingSet = Object.create(null);
      missingList = [];
      removeItem("capy-zh-missing");
    }

    function reload(nextPayload, nextRules) {
      try {
        var reverted = revertAll();
        var res;
        if (nextPayload === undefined && nextRules === undefined) {
          res = lookupApi.reload(readGlobals(win));
        } else if (nextPayload && typeof nextPayload === "object" && (nextPayload.exact || nextPayload.dict)) {
          res = lookupApi.reload(nextPayload, nextRules);
        } else if (nextPayload && typeof nextPayload === "object") {
          res = lookupApi.reload({ exact: nextPayload, patterns: normalizePatterns(nextRules), glossary: {} });
        } else {
          res = lookupApi.reload(readGlobals(win));
        }
        stats.text = 0;
        stats.attr = 0;
        stats.title = 0;
        if (isEnabled()) { start(); schedule(getRoot()); }
        return { size: res.size, rules: res.rules, reverted: true };
      } catch (e) { noteError(e); return { size: 0, rules: 0, reverted: false }; }
    }

    function refresh() {
      try { if (isEnabled()) { start(); schedule(getRoot()); } } catch (e) { noteError(e); }
      return api;
    }

    function setDict(flat) {
      try {
        lookupApi.setDict(flat);
        if (isEnabled()) schedule(getRoot());
      } catch (e) { noteError(e); }
      return api;
    }

    var api = {
      __capyZhEngine: true,
      version: ENGINE_VERSION,
      get dictVersion() { return lookupApi.dictVersion(); },
      get size() { return lookupApi.size(); },
      get rules() { return lookupApi.ruleCount(); },
      stats: stats,
      lookup: function (raw) { return lookupApi.lookup(raw); },
      audit: audit,
      dump: dump,
      reload: reload,
      refresh: refresh,
      flush: flush,
      setDict: setDict,
      setEnabled: setEnabled,
      isEnabled: isEnabled,
      setCollect: setCollect,
      isCollectEnabled: isCollectEnabled,
      clearMissing: clearMissing,
      exportMissing: function () { return missingList.slice(); },
      revert: revertAll,
      errors: function () { return errors.slice(); }
    };

    loadMissing();

    if (win.addEventListener) {
      win.addEventListener("storage", function (e) {
        try {
          if (!e) return;
          if (e.key === "capy-zh") {
            if (isEnabled()) { start(); schedule(getRoot()); }
            else { stop(); revertAll(); }
          } else if (e.key === "capy-zh-collect") {
            if (isCollectEnabled()) schedule(getRoot());
          }
        } catch (err) { noteError(err); }
      });
      if (cfg.shortcut !== false) {
        win.addEventListener("keydown", function (e) {
          try {
            if (e && e.altKey && e.shiftKey && (e.key === "Z" || e.key === "z" || e.code === "KeyZ")) {
              if (e.preventDefault) e.preventDefault();
              setEnabled(!isEnabled());
            }
          } catch (err) { noteError(err); }
        });
      }
    }

    start();
    return api;
  }

  function boot(win) {
    win = win || G;
    if (!win || !win.document) return null;
    try {
      if (win.__capyZh && win.__capyZh.__capyZhEngine) {
        try { win.__capyZh.reload(); } catch (e) {}
        return win.__capyZh;
      }
      var payload = readGlobals(win);
      var api = createEngine(win, win.document, payload, win.__CAPY_ZH_CONFIG || {});
      win.__capyZh = api;
      win.__appZh = api;
      win.__appZhInjected = true;
      win.__capyZhInstalled = {
        ver: win.__CAPY_ZH_VER || payload.version || ENGINE_VERSION,
        dictSize: api.size,
        at: Date.now()
      };
      return api;
    } catch (e) {
      try {
        win.__capyZhErrors = [String((e && e.message) || e)];
        win.__appZhErrors = win.__capyZhErrors;
      } catch (e2) {}
      return null;
    }
  }

  var exported = {
    version: ENGINE_VERSION,
    normalize: norm,
    createLookup: createLookup,
    createEngine: createEngine,
    boot: boot,
    readGlobals: readGlobals
  };

  if (typeof module === "object" && module && module.exports) module.exports = exported;
  if (G) {
    G.CapyZhEngine = exported;
    if (G.document) boot(G);
  }
})();
