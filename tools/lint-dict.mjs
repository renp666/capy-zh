#!/usr/bin/env node
// Lint dict/zh-CN.json: schema, duplicate/identity entries, rule safety.
//
//   node tools/lint-dict.mjs [file] [--strict]
//
// Errors: bad schema, empty values, duplicate keys after whitespace
// normalisation, invalid/unanchored/catch-all/duplicate rules, template
// references to missing capture groups.
// Warnings: identity entries, unused capture groups, suspicious wording.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const norm = (s) => String(s).replace(/\s+/g, " ").trim();

const SUSPICIOUS = [
  "型号", "模特", "船员", "剧组", "船长", "云端硬盘", "子智能体", "工作空间", "存储库",
  "标头", "卡皮", "卡比", "亚搏", "克劳德", "双子座", "闪存", "您", "帐户", "审查",
  "积分", "信用", "快捷方式", "开放式", "开放问题", "客户秘密", "基地支部",
  "分支被推", "评论主题", "阅读和通知", "仪表板", "私人", "报价", "津贴", "按键错误",
  "码头", "档案馆", "驱动模式", "工作树基地", "破折号", "组密钥", "主体指针"
];

export function lintDict(dict, opts = {}) {
  const strict = !!opts.strict;
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);
  const warn = (m) => { if (strict) errors.push(m); else warnings.push(m); };

  if (!dict || typeof dict !== "object" || Array.isArray(dict)) {
    err("dictionary must be a JSON object");
    return { errors, warnings, stats: { entries: 0, patterns: 0, glossary: 0 } };
  }
  if (typeof dict.version !== "string" || !dict.version.trim()) err("version must be a non-empty string");
  if (!dict.exact || typeof dict.exact !== "object" || Array.isArray(dict.exact)) {
    err("exact must be an object of \"English\": \"中文\"");
  }
  if (!Array.isArray(dict.patterns)) err("patterns must be an array of {re, to}");
  if (!dict.glossary || typeof dict.glossary !== "object" || Array.isArray(dict.glossary)) {
    err("glossary must be an object");
  }

  let entries = 0;
  if (dict.exact && typeof dict.exact === "object" && !Array.isArray(dict.exact)) {
    const seen = new Map();
    for (const [k, v] of Object.entries(dict.exact)) {
      entries++;
      if (typeof v !== "string" || !v.trim()) { err(`exact[${JSON.stringify(k)}] has an empty or non-string value`); continue; }
      const n = norm(k);
      if (!n) { err(`exact key ${JSON.stringify(k)} is empty after trimming`); continue; }
      if (n !== k) warn(`exact key ${JSON.stringify(k)} is not whitespace-normalised (expected ${JSON.stringify(n)})`);
      if (seen.has(n)) err(`duplicate key after normalising whitespace: ${JSON.stringify(k)} and ${JSON.stringify(seen.get(n))}`);
      else seen.set(n, k);
      if (/[\u3400-\u9fff]/.test(k)) warn(`exact key ${JSON.stringify(k)} contains CJK characters`);
      if (n === norm(v)) warn(`identity entry (key === value): ${JSON.stringify(k)}`);
      if (/\s{2,}/.test(v)) warn(`exact[${JSON.stringify(k)}] value has repeated whitespace`);
      for (const bad of SUSPICIOUS) {
        if (v.includes(bad)) { warn(`exact[${JSON.stringify(k)}] contains suspicious wording ${JSON.stringify(bad)}: ${JSON.stringify(v)}`); break; }
      }
    }
  }

  let patterns = 0;
  if (Array.isArray(dict.patterns)) {
    const seenRe = new Set();
    dict.patterns.forEach((p, i) => {
      patterns++;
      const label = `patterns[${i}]`;
      if (!p || typeof p !== "object" || Array.isArray(p) || typeof p.re !== "string" || typeof p.to !== "string") {
        err(`${label} must be {re, to} with string fields`);
        return;
      }
      if (!p.re.trim() || !p.to.trim()) { err(`${label} has an empty re or to`); return; }
      if (seenRe.has(p.re)) err(`${label} duplicates regex source: ${p.re}`);
      seenRe.add(p.re);
      let re;
      try { re = new RegExp(p.re); } catch (e) { err(`${label} does not compile: ${e.message}`); return; }
      if (!(p.re.startsWith("^") && p.re.endsWith("$"))) err(`${label} is not anchored with ^...$: ${p.re}`);
      const groups = new RegExp(`${p.re}|`).exec("").length - 1;
      const used = new Set([...p.to.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
      for (const g of used) {
        if (g < 1 || g > groups) err(`${label} template uses $${g} but the pattern has ${groups} group(s)`);
      }
      for (let g = 1; g <= groups; g++) {
        if (!used.has(g)) warn(`${label} capture group $${g} is not used in the template: ${p.re}`);
      }
      if (/\$0/.test(p.to)) err(`${label} template uses $0 (not supported)`);
      if (re.test("a") && re.test("b") && re.test("")) err(`${label} matches everything: ${p.re}`);
      if (/^\^\(\.\+\)/.test(p.re)) warn(`${label} starts with an unconstrained (.+): ${p.re}`);
      if (groups > 0 && p.to === p.re) warn(`${label} template equals regex source`);
    });
  }

  let glossary = 0;
  if (dict.glossary && typeof dict.glossary === "object" && !Array.isArray(dict.glossary)) {
    for (const [k, v] of Object.entries(dict.glossary)) {
      glossary++;
      if (!k.trim()) err("glossary has an empty key");
      if (typeof v !== "string" || !v.trim()) err(`glossary[${JSON.stringify(k)}] has an empty or non-string value`);
    }
  }

  return { errors, warnings, stats: { entries, patterns, glossary } };
}

function main() {
  const args = process.argv.slice(2);
  const strict = args.includes("--strict");
  const fileArg = args.find((a) => !a.startsWith("--"));
  const file = path.resolve(fileArg || path.join(ROOT, "dict/zh-CN.json"));
  if (!fs.existsSync(file)) {
    console.error(`ERROR dictionary not found: ${file}`);
    process.exit(1);
  }
  let dict;
  try {
    dict = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    console.error(`ERROR dictionary is not valid JSON: ${e.message}`);
    process.exit(1);
  }
  const res = lintDict(dict, { strict });
  for (const e of res.errors) console.log(`ERROR ${e}`);
  for (const w of res.warnings) console.log(`WARN  ${w}`);
  console.log(`\n${path.relative(process.cwd(), file)}: ${res.stats.entries} entries, ${res.stats.patterns} patterns, ${res.stats.glossary} glossary terms, ${res.errors.length} error(s), ${res.warnings.length} warning(s)`);
  process.exit(res.errors.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
