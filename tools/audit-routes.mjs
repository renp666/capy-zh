#!/usr/bin/env node
// Real-route coverage audit for the running Capy desktop app.
//
//   node tools/audit-routes.mjs [--port 9229] [--routes tools/routes.json]
//                               [--out dict/route-audit.json] [--only /a,/b]
//                               [--wait 2200] [--raw] [--keep <file>]
//
// Connects to the app's CDP endpoint (started by `capy-zh.exe run --force`),
// visits each route with history.pushState + popstate, calls
// window.__capyZh.audit() (falling back to window.__appZh.audit()), and writes
// a per-route breakdown plus the remaining English strings.
//
// Zero dependencies: uses Node's built-in fetch + WebSocket (Node 22+).
// Route list adapted from electron-zh-runtime (MIT) presets/capy/routes.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const flag = (name) => process.argv.includes(name);

const PORT = Number(arg("--port", process.env.CAPY_ZH_PORT || 9229));
const ROUTES_FILE = path.resolve(arg("--routes", path.join(ROOT, "tools/routes.json")));
const OUT_FILE = path.resolve(arg("--out", path.join(ROOT, "dict/route-audit.json")));
const WAIT_MS = Number(arg("--wait", 2200));
const RAW = flag("--raw");
const ONLY = arg("--only", "");
const KEEP_FILE = arg("--keep", "");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const allRoutes = JSON.parse(fs.readFileSync(ROUTES_FILE, "utf8"));
const routes = ONLY ? ONLY.split(",").map((s) => s.trim()).filter(Boolean) : allRoutes;

const KEEP = new Set();
if (KEEP_FILE && fs.existsSync(KEEP_FILE)) {
  for (const s of JSON.parse(fs.readFileSync(KEEP_FILE, "utf8"))) KEEP.add(String(s).replace(/\s+/g, " ").trim());
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
const URL_RE = /^(?:https?:|wss?:|data:|blob:|mailto:|file:|\/\/)/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DOMAIN_RE = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:\/\S*)?$/i;
const NUMERIC_RE = /^[-\d\s.,%:/+]+$/;
const FILE_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|css|scss|less|json|jsonl|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|mp3|mp4|wav|webm|pdf|zip|tar|gz|wasm|html?|md|txt|ya?ml|toml|lock|log|csv|xml|sh|ps1|bat|exe|dll|node|rs|go|py)$/i;
const PATH_RE = /^(?:~|\.{1,2})?\/|^[\w.-]+(?:\/[\w.-]+)+$|^[A-Za-z]:\\/;
const DATE_RE = /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}(?:,?\s+\d{4})?(?:,?\s+\d{1,2}:\d{2}(?:\s*[AP]M)?)?$/i;
const MODEL_NAME_RE = /^(?:Claude|GPT|Gemini|Grok|Kimi|MiniMax|Hy\d|DeepSeek|GLM|Qwen|Llama|Mistral|Particle|o\d)(?:[\s.\-]?[A-Za-z0-9]+)*$/;
const BRAND_RE = /^(?:Capy|GitHub|GitLab|Bitbucket|Slack|Linear|Modal|Paper|Sentry|Figma|Notion|Stripe|Tailscale|Vercel|Cloudflare|Supabase|Postgres|PostgreSQL|Redis|MongoDB|AWS|GCP|Azure|OpenAI|Anthropic|Google|Microsoft|Apple|Meta|NVIDIA|Docker|Kubernetes|Git|Discord|Teams|Jira|Baseten|DeepInfra|Fireworks|SuperGrok|Codex|PostHog|Runpod|Atlas|Vault|Bing|Astro|Revyl|Bash|Shell|Windows|macOS|Linux|Android|iOS|Chrome|Edge|Safari|Firefox|Electron|Node|React|Vite|Rust|Python|TypeScript|JavaScript|Markdown|Mermaid|JSON|YAML|TOML|XML|CSV|HTML|CSS|SQL|GraphQL|gRPC|REST|RPC|WebSocket|WebRTC|SSE|PR|CI|CD|API|MCP|SDK|CLI|GUI|UI|UX|URI|URL|URLs|HTTP|HTTPS|DNS|SSL|TLS|OAuth|SAML|SSO|TOTP|MFA|2FA|JWT|JWKS|OIDC|CORS|CSRF|CPU|GPU|RAM|OS|OK|FAQ|SLA|GDPR|SOC|HIPAA|PCI|E2E|UTC|GMT|AM|PM|USD|EUR|CNY|GB|MB|TB|KB|IDE|VM|VMs|LLM|GPT|TUI|DOM|SVG|PNG|JPG|JPEG|GIF|WebP|MP4|MP3|WAV|ZIP|TAR|GZ|PDF|DOCX|XLSX|PPTX|MD|TXT|JSONL|IPC|TCP|UDP|FTP|SFTP|SSH|VPN|NAT|IAM|RBAC|ABAC|CRUD|HOTP|WebAuthn|Passkey|PEM|DER|CSR|CA|CRL|OCSP|HSTS|CSP|XSS|SQLi|RCE|SSRF|IDOR|DDoS|WAF|DLP|SIEM|SOAR|Acme|Renp|Olive Hay|Matt Reed|Priya Natarajan|Anand Rao|Maya's MacBook Pro)$/;
const CODE_RE = /=>|\bfunction\s*\(|\breturn\s|\bconst\s|\blet\s|\bvar\s|\bclass\s|\bimport\s|\bexport\s|\bnew\s|\bthis\.|\bwindow\.|\bdocument\.|\bundefined\b|\bNaN\b|\bInfinity\b|\bnull\b|\btrue\b|\bfalse\b|\btypeof\s|\binstanceof\s|\bconsole\.|\bprocess\.|\$\{|\{\{|\}\}|__proto__|\.prototype\b/;
const LIB_ERROR_RE = /Cannot read propert|is not a function|is not defined|Maximum call stack|Unexpected token|Minified React error|Hydration failed|Objects are not valid as a React child|Each child in a list should have a unique|Invalid hook call|Rendered (?:more|fewer) hooks|Too many re-renders|Cannot update a component|validateDOMNesting|^(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError):|^Warning: |^Error: /;
const TECH_NOISE_RE = /\bTHREE\.|ts\(\d+\)|WebCodecs|AudioSample|VideoFrame|WebVTT|ISO Duration|ES_Descriptor|esds|segmenter|granularity|Store client|Packet|codec|decoder|encoder|bitrate|sample rate|VideoDecoder|AudioDecoder|VideoEncoder|AudioEncoder|EncodedVideoChunk|EncodedAudioChunk|AudioData|VideoColorSpace|MediaStream|RTCPeerConnection|RTCDataChannel|AudioContext|OfflineAudioContext|AudioNode|AudioBuffer|OscillatorNode|GainNode|AnalyserNode|BiquadFilterNode|ConvolverNode|DelayNode|DynamicsCompressorNode|PannerNode|StereoPannerNode|WaveShaperNode|PeriodicWave|ImageData|ImageBitmap|OffscreenCanvas|CanvasRenderingContext2D|WebGL|WebGPU|GPUDevice|GPUAdapter|GPUCanvasContext|Path2D|DOMMatrix|DOMRect|DOMQuad|DOMPoint|DOMException|NotAllowedError|NotSupportedError|NotFoundError|InvalidStateError|InvalidAccessError|AbortError|TimeoutError|NetworkError|SecurityError|QuotaExceededError|DataCloneError|EncodingError|NotReadableError|UnknownError|OperationError|ConstraintError|TransactionInactiveError|DataError|VersionError|ReadOnlyError|NoModificationAllowedError|HierarchyRequestError|WrongDocumentError|InvalidCharacterError|InvalidNodeTypeError|NamespaceError|IndexSizeError|InUseAttributeError|InvalidModificationError|TypeMismatchError|URLMismatchError|Opus DTX|stereo tracks|character metrics|Workbook|Assertion failed|Invalid rotation|Invalid esds|No WebVTT|Unsupported ISO|No character metrics|must be an object|must have a granularity|was not created from this track|is closed\.|disposed|unavailable\.|changed\./;
const HTML_SNIPPET_RE = /class=|style=|xmlns|viewBox|d="M|fill=|stroke=|<path|<svg|<!DOCTYPE|&nbsp;|&#\d+;/;
const SQL_RE = /^(?:SELECT|INSERT|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE|DROP TABLE|query \{|mutation \{|fragment |subscription |__typename|\.\.\. on )/;
const JS_KEYWORDS = new Set([
  "true", "false", "null", "undefined", "NaN", "Infinity", "function", "return", "const", "let", "var",
  "class", "extends", "import", "export", "default", "async", "await", "yield", "new", "delete", "typeof",
  "instanceof", "in", "of", "this", "super", "static", "get", "set", "if", "else", "for", "while", "do",
  "switch", "case", "break", "continue", "try", "catch", "finally", "throw", "with", "debugger", "void",
  "enum", "implements", "interface", "package", "private", "protected", "public", "arguments", "eval"
]);

// Strings that look like user content / sample data / identifiers rather than UI copy.
function isNoise(s) {
  if (KEEP.has(s)) return false;
  if (s.length > 160) return true;
  if (CJK_RE.test(s)) return true;
  if (URL_RE.test(s) || EMAIL_RE.test(s) || DOMAIN_RE.test(s)) return true;
  if (NUMERIC_RE.test(s)) return true;
  if (DATE_RE.test(s)) return true;
  if (PATH_RE.test(s) || FILE_EXT_RE.test(s)) return true;
  if (MODEL_NAME_RE.test(s)) return true;
  if (BRAND_RE.test(s)) return true;
  if (CODE_RE.test(s) || LIB_ERROR_RE.test(s) || TECH_NOISE_RE.test(s) || HTML_SNIPPET_RE.test(s) || SQL_RE.test(s)) return true;
  if (JS_KEYWORDS.has(s.toLowerCase())) return true;
  if (/^[a-z0-9_]+(?:[._-][a-z0-9_]+)+$/.test(s)) return true; // snake/kebab/dotted identifiers
  if (/^[A-Z0-9_]{2,}$/.test(s) && !/^[A-Z]{2,}$/.test(s)) return true;
  if (/^[a-z][a-zA-Z0-9]*$/.test(s)) return true; // camelCase identifiers
  if (/^[a-z]+(?:-[a-z]+)+$/.test(s)) return true; // kebab identifiers
  if (/^[\w.-]+@[\w.-]+$/.test(s)) return true;
  if (/^[#@][\w-]+$/.test(s)) return true;
  if (/^\d/.test(s) && !/^\d+\s+(?:running|hidden|more|minutes?|hours?|days?|seconds?|files?|folders?|threads?|members?|issues?|pulls?|pull requests?|results?|changes?|commits?|tokens?|credits?|models?|repositories|active members?|more to unlock)\b/i.test(s)) return true;
  return false;
}

const AUDIT_EXPR = `(() => {
  const api = window.__capyZh || window.__appZh;
  if (api && typeof api.audit === "function") {
    try {
      const a = api.audit();
      return JSON.stringify({ ok: true, remaining: a.remaining || [], translated: a.translated || [], used: a.used || [] });
    } catch (e) {
      return JSON.stringify({ ok: false, error: String(e && e.message || e) });
    }
  }
  return JSON.stringify({ ok: false, error: "translator not attached" });
})()`;

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const pages = list.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
const page = pages.find((t) => /^capy:\/\//.test(t.url)) || pages.find((t) => /capy\.ai/.test(t.url)) || pages[0];
if (!page) {
  console.error("no page target; is Capy running with the debug port?");
  process.exit(1);
}
console.log(`target: ${page.url}`);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  const p = m.id && pending.get(m.id);
  if (p) { pending.delete(m.id); p(m.result); }
});
const send = (method, params = {}) => new Promise((resolve) => {
  const i = ++id;
  pending.set(i, resolve);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r && r.exceptionDetails) return undefined;
  return r && r.result ? r.result.value : undefined;
};

await send("Runtime.enable");
const original = new URL(page.url).pathname;

const report = {};
const left = new Map();
const used = new Set();
let attached = false;

for (const route of routes) {
  await ev(`history.pushState({}, "", ${JSON.stringify(route)}); window.dispatchEvent(new PopStateEvent("popstate", { state: {} })); null`);
  await sleep(WAIT_MS);
  let res = { ok: false, remaining: [], used: [] };
  try { res = JSON.parse((await ev(AUDIT_EXPR)) || "{}"); } catch {}
  if (res.ok) attached = true;
  const rows = res.remaining || [];
  for (const k of res.used || []) used.add(k);
  const real = rows.filter((s) => !isNoise(s));
  report[route] = { total: rows.length, real: real.length, sample: real.slice(0, 20), raw: RAW ? rows : undefined };
  for (const s of real) left.set(s, (left.get(s) ?? 0) + 1);
  console.log(`${route} -> ${real.length}/${rows.length}${res.ok ? "" : ` (${res.error || "no audit"})`}`);
}

await ev(`history.pushState({}, "", ${JSON.stringify(original)}); window.dispatchEvent(new PopStateEvent("popstate", { state: {} })); null`);
await sleep(600);
ws.close();

const remaining = [...left.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"));
const out = {
  generatedBy: "tools/audit-routes.mjs",
  target: page.url,
  attached,
  routes: routes.length,
  remainingUnique: remaining.length,
  remaining: remaining.map(([text, count]) => ({ text, count })),
  report
};
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + "\n");
console.log(`\nremaining unique strings: ${remaining.length} -> ${path.relative(process.cwd(), OUT_FILE)}`);
if (!attached) {
  console.error("translator was not attached on any route; start Capy through capy-zh.exe run --force");
  process.exit(2);
}
