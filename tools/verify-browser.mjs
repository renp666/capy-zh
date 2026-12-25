#!/usr/bin/env node
// Real-browser smoke test for the built Web bundles (zero dependencies).
//
//   node tools/verify-browser.mjs [--bundle userscript|extension] [--capy]
//
// Launches Edge/Chrome headless with a local DevTools port, injects the built
// userscript/content script via Page.addScriptToEvaluateOnNewDocument, loads a
// local fixture page and checks translation, toggle, reload and missing-string
// collection. With --capy it also opens https://capy.ai/ and reports whether
// the script boots without errors (login is not required).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const BUNDLE = arg("--bundle", "userscript");
const CHECK_CAPY = process.argv.includes("--capy");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const candidates = [
    process.env.CAPY_ZH_BROWSER,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForJson(url, timeoutMs = 15000) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) { lastErr = e; }
    await sleep(200);
  }
  throw new Error(`timeout waiting for ${url}: ${lastErr && lastErr.message}`);
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ws.addEventListener("message", (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
        else p.resolve(m.result);
      } else if (m.method) {
        this.events.push(m);
      }
    });
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (e) => reject(new Error("websocket error")));
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) throw new Error(`evaluate failed: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`);
    return res.result ? res.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

const FIXTURE_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Settings</title></head>
<body>
  <div id="a">Settings</div>
  <div id="b">New thread</div>
  <button id="c" aria-label="Open pull request">Save</button>
  <input id="d" placeholder="Search threads">
  <div id="e" class="prose">Settings</div>
  <div id="f">12 threads</div>
  <div id="g">Unknown string</div>
  <div id="h" title="Archive thread">Copy thread link</div>
</body></html>`;

function startServer(html) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
    });
    srv.listen(0, "127.0.0.1", () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  const browser = findBrowser();
  if (!browser) {
    console.error("no Edge/Chrome found; set CAPY_ZH_BROWSER");
    process.exit(2);
  }
  const bundleFile = BUNDLE === "extension" ? "web/extension/content.js" : "web/capy-zh.user.js";
  const bundle = fs.readFileSync(path.join(ROOT, bundleFile), "utf8");
  const dict = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/zh-CN.json"), "utf8"));
  const port = await freePort();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "capy-zh-browser-"));
  const { srv, port: httpPort } = await startServer(FIXTURE_HTML);
  const proc = spawn(browser, [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    "about:blank"
  ], { stdio: "ignore" });

  let cdp = null;
  let failed = false;
  try {
    await waitForJson(`http://127.0.0.1:${port}/json/version`);
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`);
    const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!page) throw new Error("no page target");
    cdp = new CDP(page.webSocketDebuggerUrl);
    await cdp.open();
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: bundle });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${httpPort}/` });
    await sleep(1200);

    const state = await cdp.eval(`(() => {
      const api = window.__capyZh;
      const g = (id) => document.getElementById(id);
      return {
        hasApi: !!api,
        sameAlias: api === window.__appZh,
        size: api && api.size,
        rules: api && api.rules,
        dictVersion: api && api.dictVersion,
        version: api && api.version,
        errors: api ? api.errors() : null,
        a: g("a").textContent,
        b: g("b").textContent,
        cLabel: g("c").getAttribute("aria-label"),
        cText: g("c").textContent,
        dPlaceholder: g("d").getAttribute("placeholder"),
        e: g("e").textContent,
        f: g("f").textContent,
        g: g("g").textContent,
        hTitle: g("h").getAttribute("title"),
        hText: g("h").textContent,
        title: document.title,
        audit: api ? api.audit() : null,
        dump: api ? api.dump() : null
      };
    })()`);
    console.log("local page state:", JSON.stringify(state, null, 2));

    const checks = [
      ["api booted", state.hasApi === true],
      ["__appZh alias", state.sameAlias === true],
      ["dict size", state.size === Object.keys(dict.exact).length],
      ["rule count", state.rules === dict.patterns.length],
      ["dict version", state.dictVersion === dict.version],
      ["no errors", Array.isArray(state.errors) && state.errors.length === 0],
      ["text Settings", state.a === "设置"],
      ["text New thread", state.b === "新建线程"],
      ["aria-label", state.cLabel === "打开拉取请求"],
      ["button text", state.cText === "保存"],
      ["placeholder", state.dPlaceholder === "搜索线程"],
      ["prose skipped", state.e === "Settings"],
      ["rule 12 threads", state.f === "12 个线程"],
      ["unknown untouched", state.g === "Unknown string"],
      ["title attr", state.hTitle === "归档线程"],
      ["text Copy thread link", state.hText === "复制线程链接"],
      ["document.title", state.title === "设置"],
      ["audit translated", state.audit && state.audit.translated.includes("Settings")],
      ["audit remaining", state.audit && state.audit.remaining.includes("Unknown string")],
      ["dump missing array", state.dump && Array.isArray(state.dump.missing)]
    ];
    for (const [name, ok] of checks) {
      console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
      if (!ok) failed = true;
    }

    const toggle = await cdp.eval(`(async () => {
      const api = window.__capyZh;
      const wait = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60)));
      api.setEnabled(false);
      const off = document.getElementById("a").textContent;
      api.setEnabled(true);
      const on = document.getElementById("a").textContent;
      api.setCollect(true);
      const d = document.createElement("div");
      d.id = "new";
      d.textContent = "Brand new string";
      document.body.appendChild(d);
      api.refresh();
      await wait();
      const missing = Array.from(api.dump().missing);
      api.clearMissing();
      api.setCollect(false);
      api.reload({ version: "browser-test", exact: { Settings: "配置" }, patterns: [], glossary: {} });
      await wait();
      const reloaded = document.getElementById("a").textContent;
      return { off, on, missing, reloaded, errors: Array.from(api.errors()) };
    })()`);
    console.log("toggle/collect/reload:", JSON.stringify(toggle));
    const checks2 = [
      ["toggle off reverts", toggle.off === "Settings"],
      ["toggle on retranslates", toggle.on === "设置"],
      ["missing collected", toggle.missing.includes("Brand new string")],
      ["reload applies", toggle.reloaded === "配置"],
      ["no errors after actions", Array.isArray(toggle.errors) && toggle.errors.length === 0]
    ];
    for (const [name, ok] of checks2) {
      console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
      if (!ok) failed = true;
    }

    if (CHECK_CAPY) {
      try {
        await cdp.send("Page.navigate", { url: "https://capy.ai/" });
        for (let i = 0; i < 30; i++) {
          await sleep(500);
          const ready = await cdp.eval(`!!(document.body && document.body.innerText && document.body.innerText.length > 50)`);
          if (ready) break;
        }
        await sleep(1500);
        const capy = await cdp.eval(`(() => {
          const api = window.__capyZh;
          const text = document.body ? document.body.innerText : "";
          const cjk = (text.match(/[\\u4e00-\\u9fff]/g) || []).length;
          return {
            url: location.href,
            title: document.title,
            hasApi: !!api,
            size: api && api.size,
            errors: api ? api.errors() : null,
            cjkChars: cjk,
            remaining: api ? api.audit().remaining.slice(0, 80) : [],
            textSample: text.slice(0, 300)
          };
        })()`);
        console.log("capy.ai state:", JSON.stringify(capy, null, 2));
        if (!capy.hasApi || (capy.errors && capy.errors.length)) failed = true;
      } catch (e) {
        console.log("capy.ai check failed (network/navigation):", e.message);
      }
    }
  } catch (e) {
    console.error("browser verification error:", e.stack || e.message);
    failed = true;
  } finally {
    if (cdp) cdp.close();
    try { proc.kill(); } catch (e) {}
    try { srv.close(); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(userDir, { recursive: true, force: true }); } catch (e) {}
  }
  console.log(failed ? "\nBROWSER VERIFY FAILED" : "\nBROWSER VERIFY PASSED");
  process.exit(failed ? 1 : 0);
}

main();
