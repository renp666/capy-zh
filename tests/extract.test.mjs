import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isCandidate, extractFromSource, extractFromRenderer, computeCoverage } from "../tools/extract-strings.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const FIXTURE = [
  "const a = { children: `Settings`, label: `New thread`, placeholder: `Search threads` };",
  'const b = { "aria-label": `Open pull request`, title: `Save` };',
  "const c = { className: `flex flex-col gap-1.5`, children: `flex flex-col gap-1.5` };",
  "const d = { children: `w-full`, label: `Success` };",
  "const e = { children: `https://example.com`, label: `/settings/general`, title: `file.png`, alt: `#ff00aa` };",
  "const f = { children: `var(--x)`, label: `(prefers-reduced-motion: reduce)`, title: `const x = 1` };",
  "const g = { children: `options must be an object.`, label: `Claude Opus 5.5`, title: `Capy` };",
  "const h = { children: `Hello ${name}`, label: `Save` };",
  "const r = /[\"']/; // \"Not a string\"",
  "/* \"Also not a string\" */",
  "const i = { children: `12 threads`, label: `Settings` };"
].join("\n");

test("isCandidate keeps UI copy and rejects CSS/code/URLs/brands/model names", () => {
  assert.equal(isCandidate("Settings", "children: "), true);
  assert.equal(isCandidate("New thread", "label: "), true);
  assert.equal(isCandidate("Search threads", "placeholder: "), true);
  assert.equal(isCandidate("Open pull request", '"aria-label": '), true);
  assert.equal(isCandidate("Success", "label: "), true);
  assert.equal(isCandidate("12 threads", "children: "), true);
  assert.equal(isCandidate("flex flex-col gap-1.5", "children: "), false);
  assert.equal(isCandidate("w-full", "children: "), false);
  assert.equal(isCandidate("https://example.com", "children: "), false);
  assert.equal(isCandidate("/settings/general", "label: "), false);
  assert.equal(isCandidate("file.png", "title: "), false);
  assert.equal(isCandidate("#ff00aa", "alt: "), false);
  assert.equal(isCandidate("var(--x)", "children: "), false);
  assert.equal(isCandidate("(prefers-reduced-motion: reduce)", "label: "), false);
  assert.equal(isCandidate("const x = 1", "title: "), false);
  assert.equal(isCandidate("options must be an object.", "children: "), false);
  assert.equal(isCandidate("Claude Opus 5.5", "label: "), false);
  assert.equal(isCandidate("Capy", "title: "), false);
  assert.equal(isCandidate("Primary", "className: "), false);
  assert.equal(isCandidate("Settings", "foo"), true);
});

test("extractFromSource scans literals, skips comments/regex/dynamic templates and counts duplicates", () => {
  const res = extractFromSource(FIXTURE);
  const map = Object.fromEntries(res.counts);
  assert.equal(map.Settings, 2);
  assert.equal(map.Save, 2);
  assert.equal(map["New thread"], 1);
  assert.equal(map["Search threads"], 1);
  assert.equal(map["Open pull request"], 1);
  assert.equal(map.Success, 1);
  assert.equal(map["12 threads"], 1);
  for (const bad of ["flex flex-col gap-1.5", "w-full", "https://example.com", "/settings/general", "file.png", "#ff00aa", "var(--x)", "(prefers-reduced-motion: reduce)", "const x = 1", "options must be an object.", "Claude Opus 5.5", "Capy", "Hello ${name}", "Not a string", "Also not a string"]) {
    assert.equal(map[bad], undefined, `should not extract ${JSON.stringify(bad)}`);
  }
});

test("computeCoverage separates exact, pattern and missing", () => {
  const dict = {
    version: "t",
    exact: { Settings: "设置", "New thread": "新建线程", Save: "保存", Success: "成功", "Open pull request": "打开拉取请求", "Search threads": "搜索线程" },
    patterns: [{ re: "^(\\d+)\\s+threads?$", to: "$1 个线程" }],
    glossary: {}
  };
  const candidates = [
    { text: "Settings", count: 2 },
    { text: "New thread", count: 1 },
    { text: "12 threads", count: 1 },
    { text: "Totally unknown", count: 1 }
  ];
  const cov = computeCoverage(candidates, dict);
  assert.equal(cov.exact, 2);
  assert.equal(cov.pattern, 1);
  assert.equal(cov.miss, 1);
  assert.deepEqual(cov.missing.map((x) => x.text), ["Totally unknown"]);
});

test("extractFromRenderer walks a directory and skips fixtures/vendor files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capy-zh-extract-"));
  try {
    fs.mkdirSync(path.join(dir, "assets"));
    fs.mkdirSync(path.join(dir, "fixtures"));
    fs.writeFileSync(path.join(dir, "assets/app-abc12345.js"), FIXTURE);
    fs.writeFileSync(path.join(dir, "assets/design-abc12345.js"), "const x = { children: `Design Only` };");
    fs.writeFileSync(path.join(dir, "fixtures/sample.js"), "const y = { children: `Fixture Only` };");
    const res = extractFromRenderer(dir);
    assert.equal(res.files, 1);
    const texts = res.candidates.map((c) => c.text);
    assert.ok(texts.includes("Settings"));
    assert.ok(!texts.includes("Design Only"));
    assert.ok(!texts.includes("Fixture Only"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI runs against a fixture renderer without writing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capy-zh-cli-"));
  try {
    fs.writeFileSync(path.join(dir, "app.js"), FIXTURE);
    const dictFile = path.join(dir, "dict.json");
    fs.writeFileSync(dictFile, JSON.stringify({ version: "t", exact: { Settings: "设置" }, patterns: [], glossary: {} }));
    const out = execFileSync(process.execPath, [
      path.join(ROOT, "tools/extract-strings.mjs"),
      "--renderer", dir,
      "--dict", dictFile,
      "--no-write"
    ], { cwd: ROOT, encoding: "utf8" });
    assert.match(out, /candidates: \d+/);
    assert.match(out, /coverage: exact \d+, pattern\/fallback \d+, miss \d+/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("committed candidate and missing reports are internally consistent", () => {
  const candidates = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/candidates.json"), "utf8"));
  const missing = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/missing-candidates.json"), "utf8"));
  assert.equal(candidates.total, candidates.candidates.length);
  assert.equal(missing.total, candidates.total);
  assert.equal(missing.exact + missing.pattern + missing.miss, missing.total);
  assert.equal(missing.missing.length, missing.miss);
  assert.equal(missing.dictVersion, JSON.parse(fs.readFileSync(path.join(ROOT, "dict/zh-CN.json"), "utf8")).version);
  assert.ok(missing.total > 1000);
  assert.ok(missing.exact > 1000);
});
