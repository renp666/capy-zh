use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::app;
use crate::cdp::{self, CdpConn, Target};
use crate::json::{self, Json};
use crate::pack::{Pack, PackSource};
use crate::util::{ensure_parent, now_secs, sleep_ms, Logger};

pub struct InjectorConfig {
    pub port: u16,
    pub idle_secs: u64,
    pub poll_ms: u64,
    pub source: PackSource,
    pub log_path: Option<PathBuf>,
    pub state_path: Option<PathBuf>,
    pub app_pid: Option<u32>,
    pub max_iterations: Option<u64>,
    pub stop: Arc<AtomicBool>,
    pub echo: bool,
}

#[derive(Debug, Clone)]
pub struct InjectorOutcome {
    pub reason: String,
    pub iterations: u64,
    pub attached_total: usize,
    pub reloads: usize,
    pub last_pack_version: String,
}

struct Attached {
    url: String,
    conn: CdpConn,
    script_id: Option<String>,
    sessions: HashMap<String, Option<String>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StateInfo {
    pub pid: u32,
    pub port: u16,
    pub app_pid: Option<u32>,
}

pub fn write_state(path: &Path, port: u16, app_pid: Option<u32>) -> Result<(), String> {
    ensure_parent(path)?;
    let mut pairs = vec![
        ("pid".to_string(), Json::Num(std::process::id() as f64)),
        ("port".to_string(), Json::Num(port as f64)),
        ("started_at".to_string(), Json::Num(now_secs() as f64)),
    ];
    if let Some(p) = app_pid {
        pairs.push(("app_pid".to_string(), Json::Num(p as f64)));
    }
    fs::write(path, Json::Obj(pairs).stringify()).map_err(|e| format!("写入状态文件 {} 失败: {}", path.display(), e))
}

pub fn read_state(path: &Path) -> Option<StateInfo> {
    let text = fs::read_to_string(path).ok()?;
    let v = json::parse(&text).ok()?;
    let pid = v.get("pid")?.as_u64()? as u32;
    let port = v.get("port")?.as_u64()? as u16;
    let app_pid = v.get("app_pid").and_then(|x| x.as_u64()).map(|x| x as u32);
    Some(StateInfo { pid, port, app_pid })
}

pub fn remove_state_if_ours(path: &Path) {
    if let Some(st) = read_state(path) {
        if st.pid == std::process::id() {
            let _ = fs::remove_file(path);
        }
    }
}

fn add_script(conn: &mut CdpConn, session: Option<&str>, source: &str) -> Result<Option<String>, String> {
    let res = conn.call_session(
        session,
        "Page.addScriptToEvaluateOnNewDocument",
        json::obj(vec![("source", Json::Str(source.to_string()))]),
        Duration::from_secs(10),
    )?;
    Ok(res.get("identifier").and_then(|x| x.as_str()).map(|s| s.to_string()))
}

fn evaluate_preload(conn: &mut CdpConn, session: Option<&str>, source: &str) -> Result<(), String> {
    let res = conn.call_session(
        session,
        "Runtime.evaluate",
        json::obj(vec![
            ("expression", Json::Str(source.to_string())),
            ("returnByValue", Json::Bool(true)),
        ]),
        Duration::from_secs(20),
    )?;
    if let Some(ex) = res.get("exceptionDetails") {
        if !ex.is_null() {
            let text = ex.get("text").and_then(|x| x.as_str()).unwrap_or("exception");
            return Err(format!("页面脚本异常: {}", text));
        }
    }
    Ok(())
}

fn attach_target(t: &Target, pack: &Pack, logger: &Logger) -> Result<Attached, String> {
    let mut conn = CdpConn::connect(&t.ws_url, Duration::from_secs(5))?;
    conn.call("Page.enable", json::obj(vec![]), Duration::from_secs(10))?;
    conn.call("Runtime.enable", json::obj(vec![]), Duration::from_secs(10))?;
    let _ = conn.call(
        "Target.setDiscoverTargets",
        json::obj(vec![("discover", Json::Bool(true))]),
        Duration::from_secs(5),
    );
    let _ = conn.call(
        "Target.setAutoAttach",
        json::obj(vec![
            ("autoAttach", Json::Bool(true)),
            ("waitForDebuggerOnStart", Json::Bool(false)),
            ("flatten", Json::Bool(true)),
        ]),
        Duration::from_secs(5),
    );
    let script_id = add_script(&mut conn, None, &pack.preload)?;
    if let Err(e) = evaluate_preload(&mut conn, None, &pack.preload) {
        logger.log(&format!("WARN 注入脚本执行异常 {}: {}", t.url, e));
    }
    Ok(Attached {
        url: t.url.clone(),
        conn,
        script_id,
        sessions: HashMap::new(),
    })
}

fn handle_events(a: &mut Attached, pack: &Pack, logger: &Logger) {
    let events = a.conn.drain_events(Duration::from_millis(5));
    for ev in events {
        let method = ev.get("method").and_then(|x| x.as_str()).unwrap_or("");
        let params = ev.get("params");
        match method {
            "Target.attachedToTarget" => {
                let sid = params
                    .and_then(|p| p.get("sessionId"))
                    .and_then(|x| x.as_str())
                    .map(String::from);
                let ttype = params
                    .and_then(|p| p.get("targetInfo"))
                    .and_then(|p| p.get("type"))
                    .and_then(|x| x.as_str())
                    .unwrap_or("");
                if let Some(sid) = sid {
                    if matches!(ttype, "page" | "iframe" | "webview" | "other") {
                        let mut ok = true;
                        for m in ["Page.enable", "Runtime.enable"] {
                            if let Err(e) = a.conn.call_session(Some(&sid), m, json::obj(vec![]), Duration::from_secs(5)) {
                                logger.log(&format!("WARN 子目标 {} {} 失败: {}", ttype, m, e));
                                ok = false;
                            }
                        }
                        if ok {
                            match add_script(&mut a.conn, Some(&sid), &pack.preload) {
                                Ok(id) => {
                                    if let Err(e) = evaluate_preload(&mut a.conn, Some(&sid), &pack.preload) {
                                        logger.log(&format!("WARN 子目标注入异常 {}: {}", ttype, e));
                                    }
                                    a.sessions.insert(sid.clone(), id);
                                    logger.log(&format!("attached child {} session {}", ttype, sid));
                                }
                                Err(e) => logger.log(&format!("WARN 子目标注入失败 {}: {}", ttype, e)),
                            }
                        }
                    }
                }
            }
            "Target.detachedFromTarget" => {
                if let Some(sid) = params.and_then(|p| p.get("sessionId")).and_then(|x| x.as_str()) {
                    a.sessions.remove(sid);
                }
            }
            _ => {}
        }
    }
}

fn reload_all(attached: &mut HashMap<String, Attached>, pack: &Pack, logger: &Logger) {
    for (tid, a) in attached.iter_mut() {
        if a.conn.is_closed() {
            continue;
        }
        if let Some(old) = a.script_id.take() {
            let _ = a.conn.call(
                "Page.removeScriptToEvaluateOnNewDocument",
                json::obj(vec![("identifier", Json::Str(old))]),
                Duration::from_secs(5),
            );
        }
        match add_script(&mut a.conn, None, &pack.preload) {
            Ok(id) => a.script_id = id,
            Err(e) => logger.log(&format!("WARN 热重载 addScript 失败 {}: {}", tid, e)),
        }
        let res = a.conn.call(
            "Runtime.evaluate",
            json::obj(vec![
                ("expression", Json::Str(pack.reload_expr.clone())),
                ("returnByValue", Json::Bool(true)),
            ]),
            Duration::from_secs(10),
        );
        let val = res
            .ok()
            .and_then(|r| r.get("result").and_then(|x| x.get("value")).and_then(|v| v.as_str()).map(String::from));
        let need_preload = match val.as_deref() {
            Some("no-reload") => true,
            Some(v) if v.starts_with("reload-error") => {
                logger.log(&format!("WARN 热重载 reload 异常 {}: {}", tid, v));
                true
            }
            None => true,
            _ => false,
        };
        if need_preload {
            if let Err(e) = evaluate_preload(&mut a.conn, None, &pack.preload) {
                logger.log(&format!("WARN 热重载重新执行引擎失败 {}: {}", tid, e));
            }
        }
        let sids: Vec<String> = a.sessions.keys().cloned().collect();
        for sid in sids {
            if let Some(old) = a.sessions.get(&sid).cloned().flatten() {
                let _ = a.conn.call_session(
                    Some(&sid),
                    "Page.removeScriptToEvaluateOnNewDocument",
                    json::obj(vec![("identifier", Json::Str(old))]),
                    Duration::from_secs(5),
                );
            }
            if let Ok(id) = add_script(&mut a.conn, Some(&sid), &pack.preload) {
                a.sessions.insert(sid.clone(), id);
            }
            let _ = a.conn.call_session(
                Some(&sid),
                "Runtime.evaluate",
                json::obj(vec![
                    ("expression", Json::Str(pack.reload_expr.clone())),
                    ("returnByValue", Json::Bool(true)),
                ]),
                Duration::from_secs(10),
            );
        }
        logger.log(&format!("reloaded {} -> {}", tid, val.as_deref().unwrap_or("?")));
    }
}

pub fn run_injector(cfg: &InjectorConfig) -> Result<InjectorOutcome, String> {
    let logger = Logger::new(cfg.log_path.clone(), cfg.echo);
    let mut pack = cfg.source.load()?;
    let mut pack_sig = cfg.source.signature();
    logger.log(&format!(
        "injector started (pid {}, port {}, {} entries, {} rules, pack {}, source: {})",
        std::process::id(),
        cfg.port,
        pack.dict_entries,
        pack.rules_count,
        pack.version,
        cfg.source.describe()
    ));
    if let Some(sp) = &cfg.state_path {
        let _ = write_state(sp, cfg.port, cfg.app_pid);
    }
    let mut attached: HashMap<String, Attached> = HashMap::new();
    let mut last_ok = Instant::now();
    let mut ever_ok = false;
    let mut iterations = 0u64;
    let mut attached_total = 0usize;
    let mut reloads = 0usize;
    let reason: String;

    loop {
        if cfg.stop.load(Ordering::Relaxed) {
            reason = "stopped".to_string();
            break;
        }
        match cdp::list_targets(cfg.port, Duration::from_millis(2500)) {
            Ok(targets) => {
                last_ok = Instant::now();
                ever_ok = true;
                let pages = cdp::page_targets(&targets);
                let page_ids: HashSet<String> = pages.iter().map(|t| t.id.clone()).collect();
                let stale: Vec<String> = attached.keys().filter(|k| !page_ids.contains(*k)).cloned().collect();
                for k in stale {
                    if let Some(mut a) = attached.remove(&k) {
                        a.conn.close();
                        logger.log(&format!("detached {} {}", k, a.url));
                    }
                }
                for t in &pages {
                    if attached.contains_key(&t.id) {
                        continue;
                    }
                    match attach_target(t, &pack, &logger) {
                        Ok(a) => {
                            logger.log(&format!("attached {} {}", t.id, t.url));
                            attached.insert(t.id.clone(), a);
                            attached_total += 1;
                        }
                        Err(e) => logger.log(&format!("attach failed {} {}: {}", t.id, t.url, e)),
                    }
                }
                let keys: Vec<String> = attached.keys().cloned().collect();
                for k in keys {
                    let closed = if let Some(a) = attached.get_mut(&k) {
                        handle_events(a, &pack, &logger);
                        a.conn.is_closed()
                    } else {
                        false
                    };
                    if closed {
                        if let Some(a) = attached.remove(&k) {
                            logger.log(&format!("detached {} {} (closed)", k, a.url));
                        }
                    }
                }
            }
            Err(e) => {
                let elapsed = last_ok.elapsed().as_secs();
                if elapsed >= cfg.idle_secs {
                    reason = if ever_ok {
                        format!("app unreachable for {}s", elapsed)
                    } else {
                        format!("cdp unreachable for {}s ({})", elapsed, e)
                    };
                    break;
                }
            }
        }

        let sig = cfg.source.signature();
        if sig != pack_sig {
            pack_sig = sig;
            match cfg.source.load() {
                Ok(new_pack) => {
                    logger.log(&format!(
                        "pack changed -> {} entries, {} rules, version {}",
                        new_pack.dict_entries, new_pack.rules_count, new_pack.version
                    ));
                    pack = new_pack;
                    reload_all(&mut attached, &pack, &logger);
                    reloads += 1;
                }
                Err(e) => logger.log(&format!("pack reload failed, keeping previous pack: {}", e)),
            }
        }

        iterations += 1;
        if let Some(max) = cfg.max_iterations {
            if iterations >= max {
                reason = "max iterations".to_string();
                break;
            }
        }
        let mut slept = 0u64;
        while slept < cfg.poll_ms {
            if cfg.stop.load(Ordering::Relaxed) {
                break;
            }
            let step = 50.min(cfg.poll_ms - slept);
            sleep_ms(step);
            slept += step;
        }
    }

    for (_, mut a) in attached.drain() {
        a.conn.close();
    }
    if let Some(sp) = &cfg.state_path {
        remove_state_if_ours(sp);
    }
    logger.log(&format!(
        "injector exiting: {} (iterations {}, attached {}, reloads {})",
        reason, iterations, attached_total, reloads
    ));
    Ok(InjectorOutcome {
        reason,
        iterations,
        attached_total,
        reloads,
        last_pack_version: pack.version,
    })
}

#[derive(Debug, Clone)]
pub struct DumpResult {
    pub pages: usize,
    pub total: usize,
    pub rows: Vec<(String, u64)>,
    pub out_path: String,
}

fn dump_page(t: &Target) -> Result<Vec<(String, u64)>, String> {
    let mut conn = CdpConn::connect(&t.ws_url, Duration::from_secs(5))?;
    let _ = conn.call("Runtime.enable", json::obj(vec![]), Duration::from_secs(5));
    let val = cdp::evaluate_value(&mut conn, &cdp::dump_expr(), Duration::from_secs(10))?;
    conn.close();
    let text = val.as_str().ok_or_else(|| "dump 返回值不是字符串".to_string())?;
    let v = json::parse(text)?;
    let rows = v
        .get("rows")
        .and_then(|x| x.as_arr())
        .ok_or_else(|| "dump 结果缺少 rows".to_string())?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(a) = row.as_arr() {
            if let (Some(s), Some(c)) = (a.first().and_then(|x| x.as_str()), a.get(1).and_then(|x| x.as_u64())) {
                out.push((s.to_string(), c));
            }
        } else if let Some(s) = row.as_str() {
            out.push((s.to_string(), 1));
        }
    }
    Ok(out)
}

pub fn dump_once(port: u16, out_path: &Path, logger: &Logger) -> Result<DumpResult, String> {
    let targets = cdp::list_targets(port, Duration::from_millis(2500))?;
    let pages = cdp::page_targets(&targets);
    if pages.is_empty() {
        return Err("没有可导出的页面（Capy 是否已启动并开启调试端口？）".to_string());
    }
    let mut collected: HashMap<String, u64> = HashMap::new();
    let mut ok_pages = 0usize;
    for t in &pages {
        match dump_page(t) {
            Ok(rows) => {
                ok_pages += 1;
                for (s, c) in rows {
                    *collected.entry(s).or_insert(0) += c;
                }
            }
            Err(e) => logger.log(&format!("dump failed {}: {}", t.id, e)),
        }
    }
    let mut rows: Vec<(String, u64)> = collected.into_iter().collect();
    rows.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    ensure_parent(out_path)?;
    let arr = Json::Arr(
        rows.iter()
            .map(|(s, c)| Json::Arr(vec![Json::Str(s.clone()), Json::Num(*c as f64)]))
            .collect(),
    );
    fs::write(out_path, arr.stringify()).map_err(|e| format!("写入 {} 失败: {}", out_path.display(), e))?;
    Ok(DumpResult {
        pages: ok_pages,
        total: rows.len(),
        rows,
        out_path: out_path.to_string_lossy().into_owned(),
    })
}

#[derive(Debug, Clone)]
pub struct VerifyRow {
    pub url: String,
    pub ok: bool,
    pub dict: u64,
    pub rules: u64,
    pub version: String,
    pub stats: String,
    pub sample: String,
    pub errors: Vec<String>,
    pub error: Option<String>,
}

fn verify_page(t: &Target) -> Result<VerifyRow, String> {
    let mut conn = CdpConn::connect(&t.ws_url, Duration::from_secs(5))?;
    let _ = conn.call("Runtime.enable", json::obj(vec![]), Duration::from_secs(5));
    let val = cdp::evaluate_value(&mut conn, cdp::VERIFY_EXPR, Duration::from_secs(10))?;
    conn.close();
    let text = val.as_str().ok_or_else(|| "verify 返回值不是字符串".to_string())?;
    let v = json::parse(text)?;
    Ok(VerifyRow {
        url: v.get("url").and_then(|x| x.as_str()).unwrap_or(&t.url).to_string(),
        ok: v.get("ok").and_then(|x| x.as_bool()).unwrap_or(false),
        dict: v.get("dict").and_then(|x| x.as_u64()).unwrap_or(0),
        rules: v.get("rules").and_then(|x| x.as_u64()).unwrap_or(0),
        version: v.get("version").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        stats: v.get("stats").map(|x| x.stringify()).unwrap_or_default(),
        sample: v.get("sample").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        errors: v
            .get("errors")
            .and_then(|x| x.as_arr())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
            .unwrap_or_default(),
        error: None,
    })
}

pub fn verify_once(port: u16) -> Result<Vec<VerifyRow>, String> {
    let targets = cdp::list_targets(port, Duration::from_millis(2500))?;
    let pages = cdp::page_targets(&targets);
    let mut rows = Vec::new();
    for t in &pages {
        match verify_page(t) {
            Ok(r) => rows.push(r),
            Err(e) => rows.push(VerifyRow {
                url: t.url.clone(),
                ok: false,
                dict: 0,
                rules: 0,
                version: String::new(),
                stats: String::new(),
                sample: String::new(),
                errors: Vec::new(),
                error: Some(e),
            }),
        }
    }
    Ok(rows)
}

#[derive(Debug, Clone)]
pub struct StopResult {
    pub injector_stopped: bool,
    pub restored_pages: usize,
    pub port: Option<u16>,
}

fn is_capy_zh_process(pid: u32) -> bool {
    app::process_image_path(pid)
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().eq_ignore_ascii_case("capy-zh.exe")))
        .unwrap_or(false)
}

pub fn stop_running(state_path: &Path, port_override: Option<u16>, logger: &Logger) -> StopResult {
    let state = read_state(state_path);
    let mut injector_stopped = false;
    if let Some(st) = &state {
        if st.pid != std::process::id() && is_capy_zh_process(st.pid) && app::pid_alive(st.pid) {
            app::kill_pid_tree(st.pid);
            injector_stopped = true;
            logger.log(&format!("stopped injector pid {}", st.pid));
        }
        let _ = fs::remove_file(state_path);
    }
    let port = port_override.or_else(|| state.as_ref().map(|s| s.port));
    let mut restored = 0usize;
    if let Some(p) = port {
        if let Ok(targets) = cdp::list_targets(p, Duration::from_millis(1500)) {
            for t in cdp::page_targets(&targets) {
                if let Ok(mut conn) = CdpConn::connect(&t.ws_url, Duration::from_secs(3)) {
                    if let Ok(val) = cdp::evaluate_value(&mut conn, cdp::RESTORE_EXPR, Duration::from_secs(5)) {
                        if val.as_str() == Some("restored") {
                            restored += 1;
                        }
                    }
                    conn.close();
                }
            }
        }
    }
    StopResult {
        injector_stopped,
        restored_pages: restored,
        port,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_file_roundtrip() {
        let dir = std::env::temp_dir().join(format!("capy-zh-state-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("state.json");
        write_state(&path, 9231, Some(4242)).unwrap();
        let st = read_state(&path).unwrap();
        assert_eq!(st.pid, std::process::id());
        assert_eq!(st.port, 9231);
        assert_eq!(st.app_pid, Some(4242));
        remove_state_if_ours(&path);
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn state_file_ignores_foreign_pid() {
        let dir = std::env::temp_dir().join(format!("capy-zh-state-foreign-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        fs::write(&path, r#"{"pid":999999,"port":9229}"#).unwrap();
        remove_state_if_ours(&path);
        assert!(path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn read_state_tolerates_garbage() {
        let dir = std::env::temp_dir().join(format!("capy-zh-state-bad-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        fs::write(&path, "not json").unwrap();
        assert!(read_state(&path).is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
