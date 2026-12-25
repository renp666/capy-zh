use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::http;
use crate::json::{self, Json};
use crate::ws::WsClient;

#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub id: String,
    pub typ: String,
    pub title: String,
    pub url: String,
    pub ws_url: String,
}

pub fn parse_targets(text: &str) -> Result<Vec<Target>, String> {
    let v = json::parse(text).map_err(|e| format!("/json/list 解析失败: {}", e))?;
    let arr = v.as_arr().ok_or_else(|| "/json/list 返回的不是数组".to_string())?;
    let mut out = Vec::new();
    for item in arr {
        let id = item.get("id").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let typ = item.get("type").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let title = item.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let url = item.get("url").and_then(|x| x.as_str()).unwrap_or("").to_string();
        let ws_url = item
            .get("webSocketDebuggerUrl")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        if !id.is_empty() {
            out.push(Target {
                id,
                typ,
                title,
                url,
                ws_url,
            });
        }
    }
    Ok(out)
}

pub fn page_targets(targets: &[Target]) -> Vec<&Target> {
    targets
        .iter()
        .filter(|t| t.typ == "page" && !t.ws_url.is_empty())
        .collect()
}

pub fn list_targets(port: u16, timeout: Duration) -> Result<Vec<Target>, String> {
    let resp = http::http_get(port, "/json/list", timeout)?;
    if resp.status != 200 {
        return Err(format!("/json/list 返回 HTTP {}", resp.status));
    }
    parse_targets(&resp.body)
}

pub fn parse_ws_url(url: &str) -> Result<(u16, String), String> {
    let rest = url
        .strip_prefix("ws://")
        .ok_or_else(|| format!("不支持的 WebSocket 地址: {}", url))?;
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port_str) = hostport
        .rsplit_once(':')
        .ok_or_else(|| format!("WebSocket 地址缺少端口: {}", url))?;
    if host != "127.0.0.1" && host != "localhost" && host != "[::1]" {
        return Err(format!("拒绝连接非本机调试地址: {}", url));
    }
    let port: u16 = port_str.parse().map_err(|_| format!("WebSocket 端口无效: {}", url))?;
    Ok((port, path.to_string()))
}

pub struct CdpConn {
    ws: WsClient,
    next_id: u32,
    events: VecDeque<Json>,
    closed: bool,
}

impl CdpConn {
    pub fn connect(ws_url: &str, timeout: Duration) -> Result<CdpConn, String> {
        let (port, path) = parse_ws_url(ws_url)?;
        let ws = WsClient::connect(port, &path, timeout)?;
        Ok(CdpConn {
            ws,
            next_id: 0,
            events: VecDeque::new(),
            closed: false,
        })
    }

    pub fn call(&mut self, method: &str, params: Json, timeout: Duration) -> Result<Json, String> {
        self.call_session(None, method, params, timeout)
    }

    pub fn call_session(&mut self, session: Option<&str>, method: &str, params: Json, timeout: Duration) -> Result<Json, String> {
        if self.closed {
            return Err("connection closed".to_string());
        }
        self.next_id += 1;
        let id = self.next_id;
        let mut pairs = vec![
            ("id".to_string(), Json::Num(id as f64)),
            ("method".to_string(), Json::Str(method.to_string())),
            ("params".to_string(), params),
        ];
        if let Some(s) = session {
            pairs.push(("sessionId".to_string(), Json::Str(s.to_string())));
        }
        let msg = Json::Obj(pairs).stringify();
        if let Err(e) = self.ws.send_text(&msg) {
            self.closed = true;
            return Err(e);
        }
        let deadline = Instant::now() + timeout;
        loop {
            let now = Instant::now();
            if now >= deadline {
                return Err(format!("timeout {}", method));
            }
            match self.ws.read_message(deadline - now) {
                Ok(Some(text)) => {
                    let v = match json::parse(&text) {
                        Ok(v) => v,
                        Err(_) => continue,
                    };
                    if let Some(mid) = v.get("id").and_then(|x| x.as_u64()) {
                        if mid == id as u64 {
                            if let Some(err) = v.get("error") {
                                if !err.is_null() {
                                    let m = err
                                        .get("message")
                                        .and_then(|x| x.as_str())
                                        .unwrap_or("CDP error");
                                    return Err(format!("{}: {}", method, m));
                                }
                            }
                            return Ok(v.get("result").cloned().unwrap_or(Json::Null));
                        }
                    } else if v.get("method").is_some() && self.events.len() < 1024 {
                        self.events.push_back(v);
                    }
                }
                Ok(None) => {
                    self.closed = true;
                    return Err("connection closed".to_string());
                }
                Err(e) if e == "timeout" => return Err(format!("timeout {}", method)),
                Err(e) => {
                    self.closed = true;
                    return Err(e);
                }
            }
        }
    }

    pub fn drain_events(&mut self, wait: Duration) -> Vec<Json> {
        let mut out: Vec<Json> = self.events.drain(..).collect();
        if self.closed {
            return out;
        }
        let deadline = Instant::now() + wait;
        loop {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            match self.ws.read_message(deadline - now) {
                Ok(Some(text)) => {
                    if let Ok(v) = json::parse(&text) {
                        if v.get("id").is_none() && v.get("method").is_some() {
                            out.push(v);
                        }
                    }
                }
                Ok(None) => {
                    self.closed = true;
                    break;
                }
                Err(_) => break,
            }
        }
        out
    }

    pub fn close(&mut self) {
        self.ws.send_close();
        self.closed = true;
    }

    pub fn is_closed(&self) -> bool {
        self.closed || self.ws.is_closed()
    }
}

pub const FALLBACK_SCAN: &str = r#"(() => {
  const out = new Map();
  const add = (s) => {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 400) return;
    if (!/[A-Za-z]{2}/.test(t)) return;
    if (/[\u4e00-\u9fff]/.test(t)) return;
    if (/[\u3000-\u303f\uff00-\uffef]/.test(t)) return;
    if (/^[-\d\s.,%:/+]+$/.test(t)) return;
    out.set(t, (out.get(t) || 0) + 1);
  };
  const skipTags = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, KBD: 1, SAMP: 1, SVG: 1, CANVAS: 1, TEXTAREA: 1 };
  const skipClass = ["cm-editor", "monaco-editor", "xterm", "prose", "markdown", "hljs", "shiki", "katex", "mermaid"];
  const skips = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      if (skipTags[e.tagName]) return true;
      if (e.isContentEditable) return true;
      if (e.hasAttribute && e.hasAttribute("data-zh-skip")) return true;
      const cn = e.getAttribute && e.getAttribute("class");
      if (cn && skipClass.some((c) => cn.indexOf(c) >= 0)) return true;
    }
    return false;
  };
  const attrs = ["placeholder", "title", "aria-label", "aria-description", "aria-placeholder", "alt"];
  const root = document.body || document.documentElement;
  if (!root) return [];
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null);
  let n = w.nextNode();
  while (n) {
    if (n.nodeType === 3) {
      const p = n.parentElement;
      if (p && !skips(p)) add(n.nodeValue);
    } else if (n.nodeType === 1 && !skips(n)) {
      for (const a of attrs) {
        const v = n.getAttribute && n.getAttribute(a);
        if (v) add(v);
      }
    }
    n = w.nextNode();
  }
  return [...out.entries()].sort((a, b) => b[1] - a[1]);
})()"#;

pub fn dump_expr() -> String {
    format!(
        r#"(() => {{
  if (window.__appZh && typeof window.__appZh.audit === "function") {{
    try {{ return JSON.stringify({{ rows: window.__appZh.audit().remaining }}); }} catch (e) {{}}
  }}
  if (window.__capyZh && typeof window.__capyZh.audit === "function") {{
    try {{ return JSON.stringify({{ rows: window.__capyZh.audit().remaining }}); }} catch (e) {{}}
  }}
  return JSON.stringify({{ rows: {} }});
}})()"#,
        FALLBACK_SCAN
    )
}

pub const VERIFY_EXPR: &str = r#"JSON.stringify({
  ok: !!(window.__appZh || window.__capyZh),
  dict: (window.__appZh && window.__appZh.size) || (window.__capyZh && window.__capyZh.size) || 0,
  rules: (window.__appZh && window.__appZh.rules) || (window.__capyZh && window.__capyZh.rules) || 0,
  stats: (window.__appZh && window.__appZh.stats) || (window.__capyZh && window.__capyZh.stats) || null,
  version: (window.__appZh && window.__appZh.version) || window.__CAPY_ZH_VER || "",
  url: location.href,
  sample: ((document.body && document.body.innerText) || "").slice(0, 400),
  errors: (window.__appZh && typeof window.__appZh.errors === "function" && window.__appZh.errors()) || []
})"#;

pub const RESTORE_EXPR: &str = r#"(() => {
  try {
    if (typeof window.__capyZhRestore === "function") return window.__capyZhRestore();
    if (window.__appZh && typeof window.__appZh.revert === "function") { window.__appZh.revert(); return "restored"; }
    if (window.__appZh && typeof window.__appZh.reload === "function") { window.__appZh.reload({}, []); return "restored"; }
  } catch (e) { return "error:" + e; }
  return "none";
})()"#;

pub fn evaluate_value(conn: &mut CdpConn, expression: &str, timeout: Duration) -> Result<Json, String> {
    let res = conn.call(
        "Runtime.evaluate",
        json::obj(vec![
            ("expression", Json::Str(expression.to_string())),
            ("returnByValue", Json::Bool(true)),
        ]),
        timeout,
    )?;
    if let Some(ex) = res.get("exceptionDetails") {
        if !ex.is_null() {
            let text = ex
                .get("text")
                .and_then(|x| x.as_str())
                .unwrap_or("exception");
            return Err(format!("页面脚本异常: {}", text));
        }
    }
    Ok(res
        .get("result")
        .and_then(|r| r.get("value"))
        .cloned()
        .unwrap_or(Json::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_targets_list() {
        let text = r#"[
          {"id":"P1","type":"page","title":"Capy","url":"capy://app/","webSocketDebuggerUrl":"ws://127.0.0.1:9229/devtools/page/P1"},
          {"id":"W1","type":"service_worker","title":"sw","url":"capy://sw.js"},
          {"id":"P2","type":"page","title":"Settings","url":"capy://app/settings","webSocketDebuggerUrl":"ws://127.0.0.1:9229/devtools/page/P2"}
        ]"#;
        let t = parse_targets(text).unwrap();
        assert_eq!(t.len(), 3);
        let pages = page_targets(&t);
        assert_eq!(pages.len(), 2);
        assert_eq!(pages[0].id, "P1");
        assert_eq!(pages[1].url, "capy://app/settings");
    }

    #[test]
    fn rejects_non_array_targets() {
        assert!(parse_targets("{}").is_err());
        assert!(parse_targets("not json").is_err());
    }

    #[test]
    fn parses_ws_urls_and_rejects_remote() {
        assert_eq!(
            parse_ws_url("ws://127.0.0.1:9229/devtools/page/ABC").unwrap(),
            (9229, "/devtools/page/ABC".to_string())
        );
        assert_eq!(parse_ws_url("ws://localhost:9230").unwrap(), (9230, "/".to_string()));
        assert!(parse_ws_url("ws://192.168.1.5:9229/x").is_err());
        assert!(parse_ws_url("http://127.0.0.1:9229/x").is_err());
        assert!(parse_ws_url("ws://127.0.0.1/x").is_err());
    }

    #[test]
    fn expressions_reference_expected_globals() {
        let d = dump_expr();
        assert!(d.contains("__appZh.audit"));
        assert!(d.contains("__capyZh.audit"));
        assert!(d.contains("createTreeWalker"));
        assert!(VERIFY_EXPR.contains("__appZh"));
        assert!(RESTORE_EXPR.contains("__capyZhRestore"));
    }
}
