import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import zlib from "node:zlib";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDocument, createWindow, el } from "./dom-shim.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const dict = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/zh-CN.json"), "utf8"));
const userscript = fs.readFileSync(path.join(ROOT, "web/capy-zh.user.js"), "utf8");
const contentScript = fs.readFileSync(path.join(ROOT, "web/extension/content.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "web/extension/manifest.json"), "utf8"));
const zipBuf = fs.readFileSync(path.join(ROOT, "web/capy-zh-extension.zip"));

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, "zip EOCD not found");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = {};
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString("utf8");
    assert.equal(buf.readUInt32LE(localOff), 0x04034b50);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.slice(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(comp) : comp;
    assert.equal(data.length, uncompSize);
    entries[name] = data;
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

test("userscript metadata header", () => {
  assert.match(userscript, /^\/\/ ==UserScript==/);
  assert.match(userscript, /@name\s+Capy 简体中文补丁/);
  assert.match(userscript, new RegExp(`@version\\s+${pkg.version.replace(/\./g, "\\.")}`));
  assert.match(userscript, /@match\s+https:\/\/capy\.ai\/\*/);
  assert.match(userscript, /@run-at\s+document-start/);
  assert.match(userscript, /@grant\s+none/);
  assert.match(userscript, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/renp666\/capy-zh\/main\/web\/capy-zh\.user\.js/);
  assert.match(userscript, /@downloadURL\s+https:\/\/raw\.githubusercontent\.com\/renp666\/capy-zh\/main\/web\/capy-zh\.user\.js/);
  assert.match(userscript, /@license\s+MIT/);
  assert.match(userscript, /\/\/ ==\/UserScript==/);
});

test("inlined payload matches dict/zh-CN.json", () => {
  const m = /window\.__CAPY_ZH_PAYLOAD = (\{[\s\S]*?\});\n/.exec(userscript);
  assert.ok(m, "payload assignment not found");
  const payload = JSON.parse(m[1]);
  assert.equal(payload.version, dict.version);
  assert.equal(Object.keys(payload.exact).length, Object.keys(dict.exact).length);
  assert.equal(payload.patterns.length, dict.patterns.length);
  assert.deepEqual(payload.glossary, dict.glossary);
  assert.equal(payload.exact.Settings, "设置");
  assert.equal(payload.exact["New thread"], "新建线程");
  assert.ok(contentScript.includes("window.__CAPY_ZH_PAYLOAD = "));
  assert.ok(!contentScript.includes("==UserScript=="));
});

test("generated JS passes node --check", () => {
  for (const file of ["web/capy-zh.user.js", "web/extension/content.js", "core/translator.js"]) {
    const res = spawnSync(process.execPath, ["--check", path.join(ROOT, file)], { encoding: "utf8" });
    assert.equal(res.status, 0, `${file}: ${res.stderr}`);
  }
});

test("MV3 manifest and zip contents", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.name, "Capy 简体中文补丁");
  assert.equal(manifest.content_scripts.length, 1);
  const cs = manifest.content_scripts[0];
  assert.deepEqual(cs.matches, ["https://capy.ai/*"]);
  assert.deepEqual(cs.js, ["content.js"]);
  assert.equal(cs.run_at, "document_start");
  assert.equal(cs.all_frames, false);
  const entries = readZip(zipBuf);
  assert.deepEqual(Object.keys(entries).sort(), ["content.js", "manifest.json"]);
  assert.equal(entries["manifest.json"].toString("utf8"), fs.readFileSync(path.join(ROOT, "web/extension/manifest.json"), "utf8"));
  assert.equal(entries["content.js"].toString("utf8"), contentScript);
});

test("build --check reports artifacts up to date", () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, "tools/build.mjs"), "--check"], { cwd: ROOT, encoding: "utf8" });
  assert.match(out, /all web artifacts are up to date/);
});

function runBundle(source) {
  const doc = createDocument();
  doc.body.appendChild(el("div", {}, "Settings"));
  doc.body.appendChild(el("div", {}, "New thread"));
  doc.body.appendChild(el("div", { class: "prose" }, "Settings"));
  doc.body.appendChild(el("button", { "aria-label": "Open pull request" }, "Save"));
  doc.body.appendChild(el("div", {}, "12 threads"));
  const win = createWindow(doc, {});
  const ctx = vm.createContext({ window: win, document: doc, console, ...win });
  vm.runInContext(source, ctx, { filename: "bundle.js" });
  return { doc, win };
}

test("built userscript boots in a page and translates", () => {
  const { doc, win } = runBundle(userscript);
  assert.ok(win.__capyZh);
  assert.equal(win.__capyZh, win.__appZh);
  assert.equal(win.__capyZh.size, Object.keys(dict.exact).length);
  assert.equal(win.__capyZh.rules, dict.patterns.length);
  assert.equal(win.__capyZh.dictVersion, dict.version);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
  assert.equal(doc.body.childNodes[1].childNodes[0].nodeValue, "新建线程");
  assert.equal(doc.body.childNodes[2].childNodes[0].nodeValue, "Settings");
  assert.equal(doc.body.childNodes[3].getAttribute("aria-label"), "打开拉取请求");
  assert.equal(doc.body.childNodes[3].childNodes[0].nodeValue, "保存");
  assert.equal(doc.body.childNodes[4].childNodes[0].nodeValue, "12 个线程");
  assert.deepEqual(Array.from(win.__capyZh.errors()), []);
  const audit = win.__capyZh.audit();
  assert.ok(audit.translated.includes("Settings"));
  assert.ok(audit.used.includes("Settings"));
  const dump = win.__capyZh.dump();
  assert.equal(dump.dictVersion, dict.version);
  assert.equal(typeof dump.version, "string");
  win.__capyZh.setEnabled(false);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "Settings");
  win.__capyZh.setEnabled(true);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
});

test("built extension content script boots in a page and translates", () => {
  const { doc, win } = runBundle(contentScript);
  assert.ok(win.__capyZh);
  assert.equal(doc.body.childNodes[0].childNodes[0].nodeValue, "设置");
  assert.equal(doc.body.childNodes[1].childNodes[0].nodeValue, "新建线程");
  assert.equal(doc.body.childNodes[2].childNodes[0].nodeValue, "Settings");
  assert.deepEqual(Array.from(win.__capyZh.errors()), []);
});
