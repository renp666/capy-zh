#!/usr/bin/env node
// Extract candidate English UI strings from the Capy renderer bundle and
// report how much of them the merged dictionary covers.
//
//   node tools/extract-strings.mjs [--renderer <dir>] [--dict <file>]
//                                  [--missing <file>] [--candidates <file>]
//                                  [--no-write]
//
// Default renderer: D:/02AgentSoft/Capy/resources/renderer (or $CAPY_RENDERER).
// Outputs: dict/candidates.json, dict/missing-candidates.json
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEngine } from "./load-engine.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const engine = loadEngine();

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const DEFAULT_RENDERER = process.env.CAPY_RENDERER || "D:/02AgentSoft/Capy/resources/renderer";

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const URL_RE = /^(?:https?:|wss?:|data:|blob:|mailto:|file:|\/\/)/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const NUMERIC_RE = /^[-\d\s.,%:/+]+$/;
const FILE_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|css|scss|less|json|jsonl|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|eot|mp3|mp4|wav|webm|pdf|zip|tar|gz|wasm|html?|md|txt|ya?ml|toml|lock|log|csv|xml|sh|ps1|bat|exe|dll|node)$/i;
const MIME_RE = /^(?:application|text|image|audio|video|font|multipart)\//i;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const CSS_FN_RE = /^(?:var|calc|rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix|url|translate[XYZ]?|scale[XYZ]?|rotate[XYZ]?|skew[XYZ]?|matrix3?d?|cubic-bezier|linear-gradient|radial-gradient|conic-gradient|repeating-linear-gradient|repeating-radial-gradient|drop-shadow|blur|brightness|contrast|grayscale|hue-rotate|invert|opacity|saturate|sepia|polygon|inset|minmax|repeat|clamp|env|attr|counter|format|local|steps|path|ray|light-dark)\(/i;
const CSS_UNIT_RE = /^[-\d.]+(?:px|rem|em|%|vh|vw|vmin|vmax|ms|s|deg|rad|grad|turn|fr|ch|ex|pt|cm|mm|in)$/i;
const DATE_FMT_RE = /^[YMDHmsSaAzZ0-9\s:/\-.,]+$/;
const PATH_RE = /^(?:\.{0,2}\/|~\/)|^[\w.-]+(?:\/[\w.-]+)+$/;
const CLASS_LIST_RE = /^[a-z0-9:_\-[\]/()#.%,!]+(?:\s+[a-z0-9:_\-[\]/()#.%,!]+)+$/;
const REGEX_LIKE_RE = /^[\^$].*[\^$]|\\[dDsSwWbB]|\[[^\]]*\]\{?\d*,?\d*\}?/;
const CODE_HINT_RE = /=>|\bfunction\s*\(|\bfunction\s+[A-Za-z_$]|\breturn\s|\bconst\s|\blet\s|\bvar\s|\bclass\s|\bimport\s|\bexport\s|\bnew\s|\bthis\.|\bwindow\.|\bdocument\.|\bReact\.|\bprototype\b|__proto__|\bundefined\b|\bNaN\b|\bInfinity\b|\bnull\b|\btrue\b|\bfalse\b|\btypeof\s|\binstanceof\s|\bconsole\.|\bprocess\.|\brequire\(|module\.exports|\$\{|\{\{|\}\}/;
const LIB_ERROR_RE = /Cannot read propert|is not a function|is not defined|Maximum call stack|Unexpected token|Failed to fetch dynamically imported module|Minified React error|Hydration failed|Objects are not valid as a React child|Each child in a list should have a unique|Invalid hook call|Rendered (?:more|fewer) hooks|Too many re-renders|Cannot update a component|Cannot update during an existing state transition|A component is changing an uncontrolled input|validateDOMNesting|^(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError):|^Warning: |^Error: /;
const TECH_NOISE_RE = /\bTHREE\.|ts\(\d+\)|WebCodecs|AudioSample|VideoFrame|WebVTT|ISO Duration|ES_Descriptor|esds|segmenter|granularity|Store client|Packet|codec|decoder|encoder|bitrate|sample rate|VideoDecoder|AudioDecoder|VideoEncoder|AudioEncoder|EncodedVideoChunk|EncodedAudioChunk|AudioData|VideoColorSpace|MediaStream|RTCPeerConnection|RTCDataChannel|AudioContext|OfflineAudioContext|AudioNode|AudioBuffer|OscillatorNode|GainNode|AnalyserNode|BiquadFilterNode|ConvolverNode|DelayNode|DynamicsCompressorNode|PannerNode|StereoPannerNode|WaveShaperNode|PeriodicWave|ImageData|ImageBitmap|OffscreenCanvas|CanvasRenderingContext2D|WebGL|WebGPU|GPUDevice|GPUAdapter|GPUCanvasContext|Path2D|DOMMatrix|DOMRect|DOMQuad|DOMPoint|DOMException|TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError|NotAllowedError|NotSupportedError|NotFoundError|InvalidStateError|InvalidAccessError|AbortError|TimeoutError|NetworkError|SecurityError|QuotaExceededError|DataCloneError|EncodingError|NotReadableError|UnknownError|OperationError|ConstraintError|TransactionInactiveError|DataError|VersionError|ReadOnlyError|NoModificationAllowedError|HierarchyRequestError|WrongDocumentError|InvalidCharacterError|InvalidNodeTypeError|NamespaceError|IndexSizeError|InUseAttributeError|InvalidModificationError|TypeMismatchError|URLMismatchError|Opus DTX|stereo tracks|character metrics|Workbook|Assertion failed|Invalid rotation|Invalid esds|No WebVTT|Unsupported ISO|No character metrics|must be an object|must have a granularity|was not created from this track|is closed\.|disposed|unavailable\.|changed\./;
const HTML_SNIPPET_RE = /class=|style=|xmlns|viewBox|d="M|fill=|stroke=|<path|<svg|<!DOCTYPE|&nbsp;|&#\d+;/;
const SQL_RE = /^(?:SELECT|INSERT|UPDATE|DELETE FROM|CREATE TABLE|ALTER TABLE|DROP TABLE|query \{|mutation \{|fragment |subscription |__typename|\.\.\. on )/;
const MODEL_NAME_RE = /^(?:Claude|GPT|Gemini|Grok|Kimi|MiniMax|Hy\d|DeepSeek|GLM|Qwen|Llama|Mistral|Particle|o\d)(?:[\s.\-]?[A-Za-z0-9]+)*$/;
const JS_KEYWORDS = new Set([
  "true", "false", "null", "undefined", "NaN", "Infinity", "function", "return", "const", "let", "var",
  "class", "extends", "import", "export", "default", "async", "await", "yield", "new", "delete", "typeof",
  "instanceof", "in", "of", "this", "super", "static", "get", "set", "if", "else", "for", "while", "do",
  "switch", "case", "break", "continue", "try", "catch", "finally", "throw", "with", "debugger", "void",
  "enum", "implements", "interface", "package", "private", "protected", "public", "arguments", "eval"
]);

// Common single-word UI labels. Everything else single-word must appear in a
// UI property context (children:, label:, title:, placeholder:, aria-label:...).
const UI_WORDS = new Set([
  "Settings", "Threads", "Thread", "Issues", "Issue", "Models", "Model", "Agents", "Agent", "Skills", "Skill",
  "Plugins", "Plugin", "Devices", "Device", "Machines", "Machine", "Projects", "Project", "Captains", "Captain",
  "Automations", "Automation", "Drive", "Review", "Search", "Save", "Cancel", "Delete", "Edit", "Copy", "Share",
  "Close", "Open", "Back", "Next", "Done", "Skip", "Retry", "Stop", "Run", "Add", "Remove", "Create", "Update",
  "Install", "Enable", "Disable", "Connect", "Disconnect", "Upgrade", "Continue", "Yes", "No", "OK", "All",
  "None", "Default", "Custom", "Advanced", "General", "Account", "Billing", "Usage", "Team", "Workspace",
  "Crew", "Branch", "Commit", "File", "Files", "Folder", "Folders", "Terminal", "Browser", "Preview", "Deploy",
  "Environment", "Secret", "Secrets", "Variable", "Variables", "Integration", "Integrations", "Notification",
  "Notifications", "Appearance", "Shortcuts", "Profile", "Security", "Referrals", "Experiments", "Import",
  "Export", "Instructions", "Cloud", "Local", "Remote", "Public", "Private", "Personal", "Organization",
  "Members", "Member", "Owner", "Admin", "Guest", "Viewer", "Editor", "Active", "Inactive", "Pending", "Failed",
  "Success", "Completed", "Running", "Queued", "Stopped", "Archived", "Draft", "Published", "Merged", "Closed",
  "Ready", "Blocked", "Waiting", "Idle", "Online", "Offline", "Connected", "Disconnected", "Enabled", "Disabled",
  "Required", "Optional", "Recommended", "Beta", "New", "Pro", "Free", "Plus", "Enterprise", "Monthly", "Yearly",
  "Daily", "Weekly", "Hourly", "Always", "Never", "Auto", "Manual", "Light", "Dark", "System", "English",
  "Chinese", "Japanese", "Korean", "French", "German", "Spanish", "Portuguese", "Russian", "Arabic", "Hindi",
  "Today", "Yesterday", "Tomorrow", "Now", "Later", "Soon", "Morning", "Afternoon", "Evening", "Night",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "January", "February", "March",
  "April", "May", "June", "July", "August", "September", "October", "November", "December", "Jan", "Feb", "Mar",
  "Apr", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Error", "Warning", "Info", "Loading", "Empty",
  "Filter", "Sort", "Refresh", "Reload", "Reset", "Apply", "Submit", "Confirm", "Approve", "Reject", "Decline",
  "Accept", "Invite", "Join", "Leave", "Sign", "Login", "Logout", "Register", "Verify", "Send", "Receive",
  "Upload", "Download", "Publish", "Unpublish", "Archive", "Restore", "Duplicate", "Rename", "Move", "Pin",
  "Unpin", "Star", "Unstar", "Favorite", "Bookmark", "Mute", "Unmute", "Block", "Unblock", "Report", "Help",
  "Support", "Feedback", "Docs", "Documentation", "Changelog", "Status", "Health", "Logs", "Console", "Network",
  "Storage", "Memory", "CPU", "GPU", "Disk", "Limits", "Quota", "Plan", "Plans", "Pricing", "Checkout", "Invoice",
  "Invoices", "Receipt", "Receipts", "Payment", "Payments", "Card", "Cards", "Credits", "Credit", "Balance",
  "Subscription", "Subscriptions", "Trial", "Downgrade", "Resume", "Pause", "Start", "Restart", "Reboot",
  "Shutdown", "Sleep", "Wake", "Reconnect", "Pair", "Unpair", "Sync", "Unsync", "Link", "Unlink", "Attach",
  "Detach", "Mount", "Unmount", "Clone", "Fork", "Merge", "Rebase", "Push", "Pull", "Fetch", "Stash", "Tag",
  "Tags", "Release", "Releases", "Version", "Versions", "History", "Activity", "Analytics", "Metrics",
  "Dashboard", "Overview", "Summary", "Details", "Detail", "About", "Terms", "Privacy", "Policy", "License",
  "Licenses", "Keybindings", "Theme", "Themes", "Colors", "Font", "Fonts", "Size", "Zoom", "Layout", "Sidebar",
  "Panel", "Pane", "Tab", "Tabs", "Window", "Windows", "Screen", "Screens", "Display", "Sound", "Sounds",
  "Volume", "Voice", "Language", "Languages", "Region", "Timezone", "Date", "Time", "Format", "Calendar",
  "Schedule", "Schedules", "Trigger", "Triggers", "Webhook", "Webhooks", "Event", "Events", "Action", "Actions",
  "Rule", "Rules", "Condition", "Conditions", "Filters", "Query", "Queries", "Result", "Results", "Output",
  "Input", "Inputs", "Outputs", "Parameter", "Parameters", "Argument", "Arguments", "Option", "Options", "Config",
  "Configuration", "Setup", "Initialize", "Initialization", "Migration", "Migrations", "Snapshot", "Snapshots",
  "Backup", "Backups", "Attachment", "Attachments", "Image", "Images", "Video", "Videos", "Audio", "Path", "Paths",
  "Directory", "Directories", "Repository", "Repositories", "Workspaces", "Organizations", "Teams", "Users",
  "Role", "Roles", "Permission", "Permissions", "Access", "Identity", "Identities", "Session", "Sessions",
  "Token", "Tokens", "Key", "Keys", "Credential", "Credentials", "Certificate", "Certificates", "Domain",
  "Domains", "DNS", "SSL", "TLS", "HTTPS", "HTTP", "URL", "URLs", "Endpoint", "Endpoints", "Route", "Routes",
  "Port", "Ports", "Host", "Hosts", "Server", "Servers", "Client", "Clients", "Service", "Services", "Worker",
  "Workers", "Job", "Jobs", "Task", "Tasks", "Queue", "Queues", "Runs", "Execution", "Executions", "Attempt",
  "Attempts", "Retries", "Timeout", "Timeouts", "Errors", "Failure", "Failures", "Warnings", "Notice", "Notices",
  "Alert", "Alerts", "Message", "Messages", "Comment", "Comments", "Reply", "Replies", "Mention", "Mentions",
  "Reaction", "Reactions", "Post", "Posts", "Article", "Articles", "Page", "Pages", "Document", "Documents",
  "Doc", "Note", "Notes", "Memories", "Tool", "Tools", "Command", "Commands", "Prompt", "Prompts", "Instruction",
  "Context", "Contexts", "Provider", "Providers", "Connection", "Connections", "App", "Apps", "Application",
  "Applications", "Extension", "Extensions", "Package", "Packages", "Library", "Libraries", "Module", "Modules",
  "Component", "Components", "Template", "Templates", "Preset", "Presets", "Defaults", "Customize", "Personalize",
  "Preferences", "Basic", "Accounts", "Rewards", "Features", "Flags", "Alpha", "Stable", "Latest", "Legacy",
  "Deprecated", "Deleted", "Trash", "Bin", "Recycle", "Purge", "Cleanup", "Prune", "Compact", "Compress",
  "Decompress", "Encrypt", "Decrypt", "Hash", "Validate", "Parse", "Serialize", "Deserialize", "Encode", "Decode",
  "Convert", "Transform", "Reduce", "Split", "Join", "Concat", "Slice", "Splice", "Reverse", "Shuffle", "Sample",
  "Pick", "Select", "Deselect", "Toggle", "Check", "Uncheck", "Activate", "Deactivate", "Suspend", "Abort",
  "Terminate", "Kill", "Modify", "Change", "Discard", "Revert", "Undo", "Redo", "Unshare", "Show", "Hide",
  "Expand", "Collapse", "Minimize", "Maximize", "Fullscreen", "Exit", "Quit", "Previous", "Finish", "Contact",
  "Debug", "Trace", "Benchmark", "Test", "Tests", "Coverage", "Lint", "Build", "Rollback", "Promote", "Stage",
  "Staging", "Production", "Development", "Hybrid", "On-Prem", "Self-Hosted", "Managed", "Hosted", "Serverless",
  "Container", "Containers", "Docker", "Kubernetes", "VM", "VMs", "Instance", "Instances", "Cluster", "Clusters",
  "Region", "Regions", "Zone", "Zones", "Availability", "Latency", "Throughput", "Bandwidth", "Traffic",
  "Requests", "Response", "Responses", "Headers", "Header", "Body", "Bodies", "Code", "Codes", "Method", "Methods",
  "CORS", "CSRF", "Auth", "Authentication", "Authorization", "Signin", "Signup", "Password", "Passkey", "Passkeys",
  "MFA", "2FA", "TOTP", "SSO", "SAML", "OAuth", "OIDC", "JWT", "JWKS", "Cookie", "Cookies", "SDK", "CLI", "GUI",
  "UI", "UX", "URI", "JSON", "YAML", "TOML", "XML", "CSV", "TSV", "HTML", "CSS", "SQL", "GraphQL", "gRPC", "REST",
  "RPC", "WebSocket", "WebRTC", "SSE", "PR", "CI", "CD", "Bitbucket", "Discord", "Teams", "Jira", "Paper", "Modal",
  "Tailscale", "Vercel", "Cloudflare", "Supabase", "Postgres", "Redis", "S3", "R2", "GCS", "AWS", "GCP", "Azure",
  "OpenAI", "Anthropic", "Google", "Microsoft", "Apple", "Meta", "NVIDIA", "Capy", "Explore", "Crews", "Subagent",
  "Subagents", "Worktree", "Worktrees", "Pulls", "Repo", "Repos", "Org", "Orgs", "Admins", "Owners", "Guests",
  "Viewers", "Editors", "Maintainer", "Maintainers"
]);

const BRAND_WORDS = new Set([
  "Capy", "Slack", "GitHub", "GitLab", "Bitbucket", "Linear", "Sentry", "Figma", "Notion", "Stripe", "Paper",
  "Modal", "Tailscale", "Vercel", "Cloudflare", "Supabase", "Postgres", "PostgreSQL", "Redis", "MongoDB", "AWS",
  "GCP", "Azure", "OpenAI", "Anthropic", "Google", "Microsoft", "Apple", "Meta", "NVIDIA", "Docker", "Kubernetes",
  "Git", "Discord", "Teams", "Jira", "Explore", "Slack", "HTML", "JSON", "YAML", "TOML", "XML", "CSV", "TSV",
  "CSS", "SQL", "GraphQL", "gRPC", "REST", "RPC", "WebSocket", "WebRTC", "SSE", "PR", "CI", "CD", "API", "MCP",
  "SDK", "CLI", "GUI", "UI", "UX", "URI", "URL", "URLs", "HTTP", "HTTPS", "DNS", "SSL", "TLS", "OAuth", "SAML",
  "SSO", "TOTP", "MFA", "2FA", "JWT", "JWKS", "OIDC", "CORS", "CSRF", "CPU", "GPU", "RAM", "OS", "OK", "FAQ",
  "SLA", "GDPR", "SOC", "HIPAA", "PCI", "E2E", "UTC", "GMT", "AM", "PM", "USD", "EUR", "CNY", "GB", "MB", "TB",
  "KB", "IDE", "VM", "VMs", "LLM", "GPT", "TUI", "DOM", "SVG", "PNG", "JPG", "JPEG", "GIF", "WebP", "MP4", "MP3",
  "WAV", "ZIP", "TAR", "GZ", "PDF", "DOCX", "XLSX", "PPTX", "MD", "TXT", "JSONL", "IPC", "TCP", "UDP", "FTP",
  "SFTP", "SSH", "VPN", "NAT", "IAM", "RBAC", "ABAC", "CRUD", "HOTP", "WebAuthn", "Passkey", "PEM", "DER", "CSR",
  "CA", "CRL", "OCSP", "HSTS", "CSP", "XSS", "SQLi", "RCE", "SSRF", "IDOR", "DDoS", "WAF", "DLP", "SIEM", "SOAR",
  "EDR", "XDR", "MDR", "PAM", "KMS", "HSM", "TPM", "TEE", "SGX", "SEV", "SNP", "FIPS", "NIST", "ISO", "SOC2",
  "CCPA", "DSS", "SLO", "SLI", "RTO", "RPO", "MTTR", "MTBF", "MTTA", "RCA", "PIR", "SRE", "DevOps", "DevSecOps",
  "MLOps", "LLMOps", "AIOps", "FinOps", "GitOps", "DataOps"
]);

const CONTEXT_RE = /(?:^|[^A-Za-z0-9_$])["']?(?:children|label|title|placeholder|description|tooltip|message|text|heading|subtitle|confirmText|cancelText|emptyText|helperText|errorMessage|successMessage|aria-label|ariaLabel|aria-description|aria-placeholder|alt|name|value|content|body|summary|detail|hint|helper|prompt|badge|status|action|cta|button|link|tab|menu|option|item|group|section|header|footer|eyebrow|caption|note|warning|error|success|info|toast|dialog|modal|sheet|drawer|popover)["']?\s*:\s*$/i;

function unescapeJs(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== "\\") { out += c; continue; }
    const n = raw[++i];
    if (n === undefined) break;
    if (n === "n") out += "\n";
    else if (n === "r") out += "\r";
    else if (n === "t") out += "\t";
    else if (n === "b") out += "\b";
    else if (n === "f") out += "\f";
    else if (n === "v") out += "\v";
    else if (n === "0") out += "\0";
    else if (n === "x") { const h = raw.slice(i + 1, i + 3); if (/^[0-9a-fA-F]{2}$/.test(h)) { out += String.fromCharCode(parseInt(h, 16)); i += 2; } else out += "x"; }
    else if (n === "u") {
      if (raw[i + 1] === "{") {
        const end = raw.indexOf("}", i + 2);
        if (end > 0) { const h = raw.slice(i + 2, end); if (/^[0-9a-fA-F]+$/.test(h)) { out += String.fromCodePoint(parseInt(h, 16)); i = end; } else out += "u"; }
        else out += "u";
      } else {
        const h = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(h)) { out += String.fromCharCode(parseInt(h, 16)); i += 4; } else out += "u";
      }
    }
    else if (n === "\n") { /* line continuation */ }
    else if (n === "\r") { if (raw[i + 1] === "\n") i++; }
    else out += n;
  }
  return out;
}

const REGEX_PREV = new Set(["(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "~", "^", "<", ">", "return", "typeof", "case", "in", "of", "new", "delete", "void", "throw", "else", "do", "yield", "await"]);

function extractLiterals(src) {
  const out = [];
  let i = 0;
  const n = src.length;
  let prev = "";
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") { i += 2; while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && src[i + 1] === "*") { i += 2; while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++; i += 2; continue; }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      const start = i;
      let j = i + 1;
      let raw = "";
      let dynamic = false;
      let closed = false;
      while (j < n) {
        const ch = src[j];
        if (ch === "\\") { raw += ch + (src[j + 1] || ""); j += 2; continue; }
        if (ch === quote) { closed = true; j++; break; }
        if (quote === "`" && ch === "$" && src[j + 1] === "{") {
          dynamic = true;
          j += 2;
          let depth = 1;
          while (j < n && depth > 0) {
            const c2 = src[j];
            if (c2 === "\\") { j += 2; continue; }
            if (c2 === '"' || c2 === "'" || c2 === "`") {
              const q2 = c2; j++;
              while (j < n) {
                if (src[j] === "\\") { j += 2; continue; }
                if (src[j] === q2) { j++; break; }
                j++;
              }
              continue;
            }
            if (c2 === "{") depth++;
            else if (c2 === "}") depth--;
            j++;
          }
          continue;
        }
        if (quote !== "`" && (ch === "\n" || ch === "\r")) break;
        raw += ch;
        j++;
      }
      if (closed && !dynamic) {
        out.push({ value: unescapeJs(raw), start, context: src.slice(Math.max(0, start - 120), start) });
      }
      i = j;
      prev = "str";
      continue;
    }
    if (c === "/") {
      if (REGEX_PREV.has(prev) || prev === "") {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n) {
          const ch = src[j];
          if (ch === "\\") { j += 2; continue; }
          if (ch === "[") inClass = true;
          else if (ch === "]") inClass = false;
          else if (ch === "/" && !inClass) { closed = true; j++; break; }
          else if (ch === "\n" || ch === "\r") break;
          j++;
        }
        if (closed) {
          while (j < n && /[a-z]/i.test(src[j])) j++;
          i = j;
          prev = "regex";
          continue;
        }
      }
      prev = "/";
      i++;
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const word = src.slice(i, j);
      prev = REGEX_PREV.has(word) ? word : "id";
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9a-fA-FxXoObBn._]/.test(src[j])) j++;
      prev = "num";
      i = j;
      continue;
    }
    prev = c;
    i++;
  }
  return out;
}

export function isCandidate(raw, context = "") {
  const t = String(raw).replace(/\s+/g, " ").trim();
  if (t.length < 2 || t.length > 200) return false;
  if (!/[A-Za-z]{2}/.test(t)) return false;
  if (CJK_RE.test(t)) return false;
  if (/[\u0000-\u001f\u007f]/.test(t)) return false;
  if (URL_RE.test(t) || EMAIL_RE.test(t) || NUMERIC_RE.test(t)) return false;
  if (t.startsWith("<") || t.includes("</") || (t.startsWith("&") && t.endsWith(";"))) return false;
  if (t.includes("://") || t.includes("www.")) return false;
  if (HEX_COLOR_RE.test(t) || CSS_FN_RE.test(t) || CSS_UNIT_RE.test(t)) return false;
  if (t.startsWith("--") || t.startsWith("@") || t.startsWith(".") || t.startsWith("/") || t.startsWith("~")) return false;
  if (FILE_EXT_RE.test(t) || MIME_RE.test(t) || PATH_RE.test(t)) return false;
  if (DATE_FMT_RE.test(t) && /[YMDHmsSaAzZ]{2,}/.test(t)) return false;
  if (CLASS_LIST_RE.test(t) && /[-:_/()[\]]/.test(t)) return false;
  if (REGEX_LIKE_RE.test(t)) return false;
  if (CODE_HINT_RE.test(t)) return false;
  if (LIB_ERROR_RE.test(t)) return false;
  if (TECH_NOISE_RE.test(t)) return false;
  if (HTML_SNIPPET_RE.test(t)) return false;
  if (SQL_RE.test(t)) return false;
  if (MODEL_NAME_RE.test(t)) return false;
  if (/[{};\\=]/.test(t)) return false;
  if (t.includes("=>") || t.includes("&&") || t.includes("||") || t.includes("?.") || t.includes("??") || t.includes("===") || t.includes("!==") || t.includes("==") || t.includes("!=")) return false;
  if (/^[A-Za-z_$][\w$]*\([^)]*\)$/.test(t)) return false;
  if (/^[A-Za-z0-9_-]{20,}$/.test(t)) return false;
  if (/^p\d+-\d+/.test(t)) return false;
  if (/^\([^)]*:[^)]*\)$/.test(t)) return false;
  if (t.includes("--")) return false;
  if (JS_KEYWORDS.has(t.toLowerCase())) return false;
  if (/^[a-z]/.test(t) && !CONTEXT_RE.test(context)) return false;
  const hasSpace = /\s/.test(t);
  if (!hasSpace) {
    if (/^[a-z][a-zA-Z0-9_$]*$/.test(t)) return false;
    if (/^[a-z0-9:_\-[\]/()#.%,!]+$/.test(t)) return false;
    if (BRAND_WORDS.has(t)) return false;
    if (CONTEXT_RE.test(context)) return true;
    return UI_WORDS.has(t);
  }
  if (/^[A-Za-z0-9_-]+(?:\s+[A-Za-z0-9_-]+){4,}$/.test(t) && !/[.,!?]/.test(t) && !CONTEXT_RE.test(context)) return false;
  return true;
}

export function extractFromSource(src) {
  const literals = extractLiterals(src);
  const counts = new Map();
  for (const lit of literals) {
    if (!isCandidate(lit.value, lit.context)) continue;
    const t = lit.value.replace(/\s+/g, " ").trim();
    counts.set(t, (counts.get(t) || 0) + 1);
  }
  return { literals: literals.length, counts };
}

function listJsFiles(dir) {
  const out = [];
  const skipDirs = new Set(["node_modules", "fixtures", "avatars", "badge", "icons", "social", "textures", "sounds", "slack"]);
  const skipFiles = /^(?:design-|-collection-preview-|preview-start-|shiki\.worker-|markdown-|chart-|diff-themes-|docx-preview-|model-view-|useLexicalEditable\.prod-|draco_|wasm-|langs-bundle-full-|src-|web-|math-|.*\.worker-|3MFLoader|GLTFLoader|FBXLoader|ColladaLoader|MTLLoader|OBJLoader|PLYLoader|STLLoader|KTX2Loader|DRACOLoader|BufferGeometryUtils|LineChart|ComposedChart|katex|mermaid|hljs|codemirror|monaco|xterm|lexical|prosemirror|tiptap|slate|quill|recharts|zod|date-fns|lodash|framer|motion|radix|floating-ui|tanstack|react|scheduler|zustand|jotai|redux|i18next|rolldown-runtime)/;
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue;
        walk(path.join(d, ent.name));
      } else if (ent.isFile() && ent.name.endsWith(".js")) {
        if (skipFiles.test(ent.name)) continue;
        out.push(path.join(d, ent.name));
      }
    }
  };
  walk(dir);
  return out.sort();
}

export function extractFromRenderer(rendererDir) {
  const files = listJsFiles(rendererDir);
  const counts = new Map();
  let literals = 0;
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const res = extractFromSource(src);
    literals += res.literals;
    for (const [k, v] of res.counts) counts.set(k, (counts.get(k) || 0) + v);
  }
  const candidates = [...counts.entries()].map(([text, count]) => ({ text, count })).sort((a, b) => b.count - a.count || a.text.localeCompare(b.text, "en"));
  return { files: files.length, literals, candidates };
}

export function computeCoverage(candidates, dict) {
  const lookup = engine.createLookup(dict);
  let exact = 0;
  let pattern = 0;
  const missing = [];
  for (const c of candidates) {
    if (lookup.exactLookup(c.text) !== null) exact++;
    else if (lookup.lookup(c.text) !== null) pattern++;
    else missing.push(c);
  }
  return { exact, pattern, miss: missing.length, missing };
}

function main() {
  const renderer = path.resolve(arg("--renderer", DEFAULT_RENDERER));
  const dictFile = path.resolve(arg("--dict", path.join(ROOT, "dict/zh-CN.json")));
  const missingFile = path.resolve(arg("--missing", path.join(ROOT, "dict/missing-candidates.json")));
  const candidatesFile = path.resolve(arg("--candidates", path.join(ROOT, "dict/candidates.json")));
  const noWrite = process.argv.includes("--no-write");

  if (!fs.existsSync(renderer)) {
    console.error(`renderer directory not found: ${renderer}`);
    console.error("pass --renderer <dir> or set CAPY_RENDERER");
    process.exit(1);
  }
  if (!fs.existsSync(dictFile)) {
    console.error(`dictionary not found: ${dictFile}`);
    process.exit(1);
  }
  const dict = JSON.parse(fs.readFileSync(dictFile, "utf8"));
  const extracted = extractFromRenderer(renderer);
  const coverage = computeCoverage(extracted.candidates, dict);
  const total = extracted.candidates.length;
  const hit = coverage.exact + coverage.pattern;
  const hitRate = total ? Math.round((hit / total) * 1000) / 10 : 0;

  const candidatesOut = {
    generatedBy: "tools/extract-strings.mjs",
    renderer: path.basename(renderer),
    filesScanned: extracted.files,
    literalsScanned: extracted.literals,
    total,
    candidates: extracted.candidates
  };
  const missingOut = {
    generatedBy: "tools/extract-strings.mjs",
    renderer: path.basename(renderer),
    filesScanned: extracted.files,
    dictVersion: dict.version || null,
    total,
    exact: coverage.exact,
    pattern: coverage.pattern,
    miss: coverage.miss,
    hitRate,
    missing: coverage.missing
  };

  if (!noWrite) {
    fs.writeFileSync(candidatesFile, JSON.stringify(candidatesOut, null, 2) + "\n");
    fs.writeFileSync(missingFile, JSON.stringify(missingOut, null, 2) + "\n");
  }

  console.log(`renderer: ${renderer}`);
  console.log(`scanned ${extracted.files} JS files, ${extracted.literals} string literals`);
  console.log(`candidates: ${total}`);
  console.log(`coverage: exact ${coverage.exact}, pattern/fallback ${coverage.pattern}, miss ${coverage.miss} (${hitRate}% hit)`);
  if (!noWrite) {
    console.log(`wrote ${path.relative(process.cwd(), candidatesFile)}`);
    console.log(`wrote ${path.relative(process.cwd(), missingFile)}`);
  }
  console.log("\ntop missing candidates:");
  for (const m of coverage.missing.slice(0, 30)) console.log(`  ${String(m.count).padStart(3)}  ${m.text}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
