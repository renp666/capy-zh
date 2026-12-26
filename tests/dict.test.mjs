import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { lintDict } from "../tools/lint-dict.mjs";
import { loadEngine } from "../tools/load-engine.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DICT_FILE = path.join(ROOT, "dict/zh-CN.json");
const dict = JSON.parse(fs.readFileSync(DICT_FILE, "utf8"));
const report = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/merge-report.json"), "utf8"));
const conflicts = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/conflicts.json"), "utf8"));
const rejected = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/rejected.json"), "utf8"));

test("dictionary schema and lint", () => {
  assert.equal(typeof dict.version, "string");
  assert.ok(dict.version.length > 0);
  assert.equal(typeof dict.exact, "object");
  assert.ok(Array.isArray(dict.patterns));
  assert.equal(typeof dict.glossary, "object");
  const res = lintDict(dict);
  assert.deepEqual(res.errors, []);
  assert.ok(res.warnings.length <= 10, `unexpected warnings: ${res.warnings.join("; ")}`);
  assert.equal(res.stats.entries, Object.keys(dict.exact).length);
  assert.equal(res.stats.patterns, dict.patterns.length);
});

test("no duplicate, identity or empty entries", () => {
  const seen = new Set();
  for (const [k, v] of Object.entries(dict.exact)) {
    assert.equal(typeof v, "string");
    assert.ok(v.trim().length > 0, `empty value for ${k}`);
    const n = k.replace(/\s+/g, " ").trim();
    assert.equal(n, k, `key not normalised: ${JSON.stringify(k)}`);
    assert.ok(!seen.has(n), `duplicate key: ${k}`);
    seen.add(n);
    assert.notEqual(n, v.replace(/\s+/g, " ").trim(), `identity entry: ${k}`);
  }
});

test("patterns compile, are anchored and reference valid groups", () => {
  const seen = new Set();
  for (const p of dict.patterns) {
    assert.equal(typeof p.re, "string");
    assert.equal(typeof p.to, "string");
    assert.ok(!seen.has(p.re), `duplicate regex: ${p.re}`);
    seen.add(p.re);
    assert.ok(p.re.startsWith("^") && p.re.endsWith("$"), `unanchored: ${p.re}`);
    const re = new RegExp(p.re);
    const groups = new RegExp(`${p.re}|`).exec("").length - 1;
    for (const m of p.to.matchAll(/\$(\d+)/g)) {
      const g = Number(m[1]);
      assert.ok(g >= 1 && g <= groups, `bad group $${g} in ${p.re}`);
    }
    assert.ok(!(re.test("a") && re.test("b") && re.test("")), `catch-all rule: ${p.re}`);
  }
});

test("glossary follows the approved plan", () => {
  assert.equal(dict.glossary.Thread, "线程");
  assert.equal(dict.glossary.Captain, "队长");
  assert.equal(dict.glossary.Drive, "云盘");
  assert.equal(dict.glossary.Subagent, "子代理");
  assert.equal(dict.glossary.Automation, "自动化");
  assert.equal(dict.glossary.Worktree, "工作树");
});

test("key UI translations are consistent", () => {
  const e = dict.exact;
  assert.equal(e.Settings, "设置");
  assert.equal(e["New thread"], "新建线程");
  assert.equal(e.Threads, "线程");
  assert.equal(e.Captain, "队长");
  assert.equal(e.Captains, "队长");
  assert.equal(e["New Captain"], "新建队长");
  assert.equal(e["From Captains"], "来自队长");
  assert.equal(e["Captain created"], "队长已创建");
  assert.equal(e.Agent, "智能体");
  assert.equal(e["Agent config"], "智能体配置");
  assert.equal(e.Issues, "议题");
  assert.equal(e["Issue states"], "议题状态");
  assert.equal(e["Issues detected"], "检测到问题");
  assert.equal(e["Issue sync"], "议题同步");
  assert.equal(e.Drive, "云盘");
  assert.equal(e["Copy to Drive"], "复制到云盘");
  assert.equal(e["Open in Drive"], "在云盘中打开");
  assert.equal(e.Subagent, "子代理");
  assert.equal(e["Nested subagent depth"], "子代理嵌套深度");
  assert.equal(e.Review, "评审");
  assert.equal(e["Review actions"], "评审操作");
  assert.equal(e["Review submitted"], "评审已提交");
  assert.equal(e["Not reviewed yet"], "尚未评审");
  assert.equal(e.Repository, "代码仓库");
  assert.equal(e["All repositories"], "全部代码仓库");
  assert.equal(e["Repository settings"], "代码仓库设置");
  assert.equal(e.Credits, "点数");
  assert.equal(e["Apply credits"], "使用点数");
  assert.equal(e["Credit sources"], "点数来源");
  assert.equal(e["No credit limit on this organization"], "该组织没有点数上限");
  assert.equal(e["Credits on the way"], "点数即将到账");
  assert.equal(e["Daily allowance used"], "每日额度已用完");
  assert.equal(e.Memory, "记忆");
  assert.equal(e["Modal workspace"], "Modal 工作区");
  assert.equal(e["Modal token secret"], "Modal 令牌密钥");
  assert.equal(e["GitLab access token"], "GitLab 访问令牌");
  assert.equal(e["Personal Paper account"], "个人 Paper 账户");
  assert.equal(e["Open pull request"], "打开拉取请求");
  assert.equal(e["Ready for review"], "可评审");
  assert.equal(e["Open issue"], "打开议题");
  assert.equal(e["Previous match"], "上一个匹配项");
  assert.equal(e["Split down"], "向下拆分");
  assert.equal(e["Set up"], "开始设置");
  assert.equal(e["Setting up"], "正在设置");
  assert.equal(e["Key error"], "密钥错误");
  assert.equal(e["Shares primary machine"], "共享主机器");
  assert.equal(e["Ship your first PR"], "提交你的第一个 PR");
  assert.equal(e["Your offer is waiting"], "你的优惠正在等待");
  assert.equal(e["Open Machines M"], "打开机器 M");
  assert.equal(e["Base branch"], "基础分支");
  assert.equal(e["Branch pushed"], "分支已推送");
  assert.equal(e["Client secret"], "客户端密钥");
  assert.equal(e["Worktree base"], "工作树基准");
  assert.equal(e["Base URL and headers"], "基础 URL 和请求头");
  assert.equal(e["A token Capy sends as a header on every request"], "Capy 在每次请求中以请求头发送的令牌");
  assert.equal(e["Capy lists your repositories and opens pull requests as you"], "Capy 以你的身份列出代码仓库并创建拉取请求");
  assert.equal(e["Threads on cloud machines"], "云机器上的线程");
  assert.equal(e["Wake machine"], "唤醒机器");
  assert.equal(e["Waking machine"], "正在唤醒机器");
  assert.equal(e["Cloud machine couldn't start"], "云机器无法启动");
  assert.equal(e["Manage projects, setup, snapshots, and environment variables, or create new projects from repositories"], "管理项目、初始化、快照和环境变量，或从代码仓库创建新项目");
  assert.equal(e["Focus the existing tab of a thread, issue, or pull request when you open it again"], "再次打开线程、议题或拉取请求时，切换到已存在的标签页");
});

test("model names, fixtures and garbage are not translated", () => {
  const e = dict.exact;
  assert.equal(e["Claude Opus 5.5"], undefined);
  assert.equal(e["GPT-6 Cyber"], undefined);
  assert.equal(e["Gemini 3.8 Flash"], undefined);
  assert.equal(e["Hy4 Flash"], undefined);
  assert.equal(e["Prune dead stacking tokens"], undefined);
  assert.equal(e["p2-025 Momentic: Linear integration row titled by a UUID."], undefined);
  assert.equal(e["Olive Hay"], undefined);
  assert.equal(e["Matt Reed"], undefined);
  for (const v of Object.values(e)) {
    assert.ok(!/亚搏|克劳德|双子座|卡皮|卡比|橄榄干草|马特·里德/.test(v), `garbage translation: ${v}`);
  }
});

test("merge report, conflicts and rejected lists are consistent", () => {
  assert.equal(report.stats.finalExact, Object.keys(dict.exact).length);
  assert.equal(report.stats.conflicts, conflicts.total);
  assert.equal(conflicts.conflicts.length, conflicts.total);
  assert.equal(report.stats.rejected, rejected.total);
  assert.equal(rejected.rejected.length, rejected.total);
  assert.equal(report.patterns.total, dict.patterns.length);
  assert.equal(report.stats.overlap, 1338);
  assert.equal(report.stats.conflicts, 662);
  assert.equal(report.stats.ezrEntries, 1981);
  assert.equal(report.stats.hansEntries, 4123);
  for (const c of conflicts.conflicts) {
    assert.equal(typeof c.key, "string");
    assert.equal(typeof c.ezr, "string");
    assert.equal(typeof c.hans, "string");
    assert.ok(c.chosen === null || typeof c.chosen === "string");
    assert.ok(["ezr", "hans", "override", "extra", "rejected"].includes(c.source), `unexpected source ${c.source}`);
    assert.equal(typeof c.reason, "string");
  }
  for (const r of rejected.rejected) {
    assert.equal(typeof r.key, "string");
    assert.equal(typeof r.value, "string");
    assert.equal(typeof r.reason, "string");
  }
});

test("merge is reproducible", () => {
  const files = ["dict/zh-CN.json", "dict/conflicts.json", "dict/rejected.json", "dict/merge-report.json", "dict/LICENSE-NOTICE.md"];
  const before = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]));
  execFileSync(process.execPath, [path.join(ROOT, "tools/merge-dicts.mjs")], { cwd: ROOT, stdio: "pipe" });
  for (const f of files) {
    assert.equal(fs.readFileSync(path.join(ROOT, f), "utf8"), before[f], `${f} changed after re-running merge`);
  }
});

test("source snapshots and license notices are present", () => {
  for (const dir of ["electron-zh-runtime", "Capy-Hans"]) {
    const base = path.join(ROOT, "dict/sources", dir);
    assert.ok(fs.existsSync(path.join(base, "dict.json")), `${dir} dict.json missing`);
    assert.ok(fs.existsSync(path.join(base, "LICENSE")), `${dir} LICENSE missing`);
    assert.match(fs.readFileSync(path.join(base, "LICENSE"), "utf8"), /MIT License/);
  }
  const notice = fs.readFileSync(path.join(ROOT, "dict/LICENSE-NOTICE.md"), "utf8");
  assert.match(notice, /electron-zh-runtime/);
  assert.match(notice, /Capy-Hans/);
  assert.match(notice, /MIT/);
  assert.match(notice, /9139797b231dfe45d9bc8416bccd05f98536818c/);
  assert.match(notice, /3d643e564ef963c6f63e3d936eb3009400a3a7c4/);
  assert.ok(fs.existsSync(path.join(ROOT, "dict/sources/README.md")));
});

test("extra.json entries and rules are merged", () => {
  const extra = JSON.parse(fs.readFileSync(path.join(ROOT, "dict/extra.json"), "utf8"));
  const extraKeys = Object.keys(extra.exact || {});
  assert.ok(extraKeys.length > 100, `expected curated extra entries, got ${extraKeys.length}`);
  for (const [k, v] of Object.entries(extra.exact)) {
    assert.equal(dict.exact[k], v, `extra entry not merged: ${k}`);
  }
  assert.ok(Array.isArray(extra.rules) && extra.rules.length > 10);
  const byRe = new Map(dict.patterns.map((p) => [p.re, p.to]));
  for (const r of extra.rules) {
    assert.equal(byRe.get(r.re), r.to, `extra rule not merged: ${r.re}`);
  }
});

test("real-route audit strings translate through exact entries and rules", () => {
  const engine = loadEngine();
  const lookup = engine.createLookup(dict);
  const cases = [
    ["2 running", "2 个运行中"],
    ["Show 2 more", "再显示 2 个"],
    ["5 hidden folders", "5 个隐藏文件夹"],
    ["Version, 1h ago", "版本，1 小时前"],
    ["Machine, Renp, current checkout", "机器：Renp，当前检出"],
    ["Settings → Devices → Plugin hooks", "设置 → 设备 → 插件钩子"],
    ["Every thread in capy-zh", "capy-zh 中的所有线程"],
    ["Your drive in capy-zh", "你在 capy-zh 中的云盘"],
    ["Your threads in capy-zh", "你在 capy-zh 中的线程"],
    ["You in capy-zh", "你在 capy-zh 中"],
    ["This PC, Renp on win32/x86_64", "这台电脑，Renp（win32/x86_64）"],
    ["Wednesday, Dec 23, 2026 (Asia/Shanghai), 1 touch", "2026 年 12月 23 日，周三，1 次活动（Asia/Shanghai）"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(lookup.lookup(input), expected, `unexpected translation for ${input}`);
  }
});
