#!/usr/bin/env node
// Build the Web artifacts from core/translator.js + dict/zh-CN.json.
//
//   node tools/build.mjs [--check]
//
// Outputs:
//   web/capy-zh.user.js            Tampermonkey / Violentmonkey userscript
//   web/extension/manifest.json    Chrome / Edge MV3 manifest
//   web/extension/content.js       MV3 content script (same bundle as userscript)
//   web/capy-zh-extension.zip      zipped MV3 extension (manifest + content.js)
//
// --check verifies the files on disk are up to date without writing.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CHECK = process.argv.includes("--check");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = PKG.version || "0.1.0";
const ENGINE = fs.readFileSync(path.join(ROOT, "core/translator.js"), "utf8");
const DICT = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/zh-CN.json"), "utf8"));
const DICT_VERSION = DICT.version || "0";
const ENTRY_COUNT = Object.keys(DICT.exact || {}).length;
const PATTERN_COUNT = (DICT.patterns || []).length;

const OWNER_REPO = "renp666/capy-zh";
const UPDATE_URL = `https://raw.githubusercontent.com/${OWNER_REPO}/main/web/capy-zh.user.js`;
const HOME_URL = `https://github.com/${OWNER_REPO}`;

function safeJson(obj) {
  return JSON.stringify(obj)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const PAYLOAD = safeJson(DICT);

const BANNER = `// Capy 简体中文补丁 — 由 tools/build.mjs 从 core/translator.js + dict/zh-CN.json 生成，请勿手改。
// engine ${VERSION} · dict ${DICT_VERSION} · ${ENTRY_COUNT} 条词条 · ${PATTERN_COUNT} 条规则 · MIT`;

const USERSCRIPT_HEADER = `// ==UserScript==
// @name         Capy 简体中文补丁
// @namespace    ${HOME_URL}
// @version      ${VERSION}
// @description  Capy 简体中文补丁 / Capy 汉化：让 capy.ai 界面显示简体中文（词典驱动、fail-open、不改 Capy 文件）
// @match        https://capy.ai/*
// @run-at       document-start
// @grant        none
// @noframes
// @updateURL    ${UPDATE_URL}
// @downloadURL  ${UPDATE_URL}
// @supportURL   ${HOME_URL}/issues
// @homepageURL  ${HOME_URL}
// @license      MIT
// ==/UserScript==`;

const BUNDLE = `${BANNER}
(function () {
  "use strict";
  window.__CAPY_ZH_PAYLOAD = ${PAYLOAD};
})();
${ENGINE}
`;

const USERSCRIPT = `${USERSCRIPT_HEADER}\n${BUNDLE}`;
const CONTENT_SCRIPT = `${BANNER}\n${BUNDLE}`;

const MANIFEST = {
  manifest_version: 3,
  name: "Capy 简体中文补丁",
  version: VERSION,
  description: "Capy 简体中文补丁 / Capy 汉化：让 capy.ai 界面显示简体中文（词典驱动、fail-open、不改 Capy 文件）",
  homepage_url: HOME_URL,
  content_scripts: [
    {
      matches: ["https://capy.ai/*"],
      js: ["content.js"],
      run_at: "document_start",
      all_frames: false
    }
  ]
};
const MANIFEST_TEXT = JSON.stringify(MANIFEST, null, 2) + "\n";

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, "utf8");
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, compressed);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, end]);
}

const ZIP = makeZip([
  { name: "manifest.json", data: MANIFEST_TEXT },
  { name: "content.js", data: CONTENT_SCRIPT }
]);

const outputs = [
  { file: "web/capy-zh.user.js", data: USERSCRIPT },
  { file: "web/extension/manifest.json", data: MANIFEST_TEXT },
  { file: "web/extension/content.js", data: CONTENT_SCRIPT },
  { file: "web/capy-zh-extension.zip", data: ZIP }
];

let stale = 0;
for (const out of outputs) {
  const abs = path.join(ROOT, out.file);
  const next = Buffer.isBuffer(out.data) ? out.data : Buffer.from(out.data, "utf8");
  if (CHECK) {
    const cur = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
    if (!cur || !cur.equals(next)) {
      console.log(`STALE ${out.file}`);
      stale++;
    } else {
      console.log(`OK    ${out.file}`);
    }
  } else {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, next);
    console.log(`wrote ${out.file} (${next.length} bytes)`);
  }
}

if (CHECK) {
  if (stale) {
    console.log(`\n${stale} file(s) out of date; run node tools/build.mjs`);
    process.exit(1);
  }
  console.log("\nall web artifacts are up to date");
} else {
  console.log(`\nbuilt engine ${VERSION}, dict ${DICT_VERSION}, ${ENTRY_COUNT} entries, ${PATTERN_COUNT} patterns`);
}
