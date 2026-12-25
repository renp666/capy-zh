use std::collections::HashMap;
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use capy_zh::injector::{self, InjectorConfig};
use capy_zh::json::{self, Json};
use capy_zh::pack::PackSource;
use capy_zh::util::Logger;
use capy_zh::ws::{self, OP_CLOSE, OP_PING, OP_TEXT};

#[derive(Clone)]
struct MockTarget {
    id: String,
    typ: String,
    url: String,
    title: String,
}

#[derive(Default)]
struct MockState {
    targets: Vec<MockTarget>,
    received: Vec<(String, String, Json)>,
    connections: usize,
    closed_connections: usize,
    script_seq: usize,
}

struct MockServer {
    port: u16,
    state: Arc<Mutex<MockState>>,
    stop: Arc<AtomicBool>,
    conns: Arc<Mutex<Vec<TcpStream>>>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MockServer {
    fn start() -> MockServer {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        let state = Arc::new(Mutex::new(MockState::default()));
        let stop = Arc::new(AtomicBool::new(false));
        let conns: Arc<Mutex<Vec<TcpStream>>> = Arc::new(Mutex::new(Vec::new()));
        let st = state.clone();
        let sp = stop.clone();
        let cs = conns.clone();
        let handle = thread::spawn(move || {
            while !sp.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_nodelay(true);
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                        if let Ok(clone) = stream.try_clone() {
                            cs.lock().unwrap().push(clone);
                        }
                        let st2 = st.clone();
                        thread::spawn(move || handle_conn(stream, port, st2));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(5)),
                    Err(_) => break,
                }
            }
        });
        MockServer {
            port,
            state,
            stop,
            conns,
            handle: Some(handle),
        }
    }

    fn add_target(&self, id: &str, url: &str) {
        self.state.lock().unwrap().targets.push(MockTarget {
            id: id.to_string(),
            typ: "page".to_string(),
            url: url.to_string(),
            title: "Mock".to_string(),
        });
    }

    fn drop_connections(&self) {
        for s in self.conns.lock().unwrap().drain(..) {
            let _ = s.shutdown(Shutdown::Both);
        }
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.drop_connections();
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for MockServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn handle_conn(mut stream: TcpStream, port: u16, state: Arc<Mutex<MockState>>) {
    let mut raw = Vec::new();
    let mut tmp = [0u8; 4096];
    let head_end = loop {
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        match stream.read(&mut tmp) {
            Ok(0) => return,
            Ok(n) => raw.extend_from_slice(&tmp[..n]),
            Err(_) => return,
        }
        if raw.len() > 65536 {
            return;
        }
    };
    let head = String::from_utf8_lossy(&raw[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let _method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("/").to_string();
    let mut headers: HashMap<String, String> = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let leftover = raw[head_end + 4..].to_vec();
    if headers
        .get("upgrade")
        .map(|v| v.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false)
    {
        let key = headers.get("sec-websocket-key").cloned().unwrap_or_default();
        let accept = ws::ws_accept_key(&key);
        let resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
            accept
        );
        if stream.write_all(resp.as_bytes()).is_err() {
            return;
        }
        let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
        state.lock().unwrap().connections += 1;
        ws_loop(stream, leftover, &path, &state);
        state.lock().unwrap().closed_connections += 1;
        return;
    }
    let body = match path.as_str() {
        "/json/list" => {
            let st = state.lock().unwrap();
            let arr = Json::Arr(
                st.targets
                    .iter()
                    .map(|t| {
                        json::obj(vec![
                            ("id", Json::Str(t.id.clone())),
                            ("type", Json::Str(t.typ.clone())),
                            ("title", Json::Str(t.title.clone())),
                            ("url", Json::Str(t.url.clone())),
                            (
                                "webSocketDebuggerUrl",
                                Json::Str(format!("ws://127.0.0.1:{}/devtools/page/{}", port, t.id)),
                            ),
                        ])
                    })
                    .collect(),
            );
            arr.stringify()
        }
        "/json/version" => format!(
            "{{\"Browser\":\"MockCDP/1.0\",\"webSocketDebuggerUrl\":\"ws://127.0.0.1:{}/devtools/browser/1\"}}",
            port
        ),
        _ => String::new(),
    };
    let status = if path == "/json/list" || path == "/json/version" {
        "200 OK"
    } else {
        "404 Not Found"
    };
    let resp = format!(
        "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        status,
        body.len(),
        body
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Both);
}

fn ws_loop(mut stream: TcpStream, mut buf: Vec<u8>, path: &str, state: &Arc<Mutex<MockState>>) {
    let target_id = path.rsplit('/').next().unwrap_or("").to_string();
    let mut tmp = [0u8; 16384];
    loop {
        loop {
            match ws::try_decode_frame(&buf) {
                Ok(Some(frame)) => {
                    buf.drain(..frame.consumed);
                    match frame.opcode {
                        OP_CLOSE => {
                            let _ = stream.write_all(&ws::encode_frame(OP_CLOSE, &[], None));
                            return;
                        }
                        OP_PING => {
                            let _ = stream.write_all(&ws::encode_frame(0xA, &frame.payload, None));
                        }
                        OP_TEXT => {
                            let text = String::from_utf8_lossy(&frame.payload).into_owned();
                            if let Ok(msg) = json::parse(&text) {
                                if let Some(resp) = handle_cdp(&msg, &target_id, state) {
                                    let _ = stream.write_all(&ws::encode_frame(OP_TEXT, resp.as_bytes(), None));
                                }
                            }
                        }
                        _ => {}
                    }
                }
                Ok(None) => break,
                Err(_) => return,
            }
        }
        match stream.read(&mut tmp) {
            Ok(0) => return,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => continue,
            Err(_) => return,
        }
    }
}

fn handle_cdp(msg: &Json, target_id: &str, state: &Arc<Mutex<MockState>>) -> Option<String> {
    let id = msg.get("id").and_then(|x| x.as_u64())?;
    let method = msg.get("method").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let params = msg.get("params").cloned().unwrap_or(Json::Null);
    let mut st = state.lock().unwrap();
    st.received.push((target_id.to_string(), method.clone(), params.clone()));
    let result = match method.as_str() {
        "Page.addScriptToEvaluateOnNewDocument" => {
            st.script_seq += 1;
            json::obj(vec![("identifier", Json::Str(format!("S{}", st.script_seq)))])
        }
        "Runtime.evaluate" => {
            let expr = params.get("expression").and_then(|x| x.as_str()).unwrap_or("");
            let value = if expr.contains("__appZh.audit") || expr.contains("__capyZh.audit") {
                json::obj(vec![(
                    "rows",
                    Json::Arr(vec![
                        Json::Arr(vec![Json::Str("Settings".into()), Json::Num(2.0)]),
                        Json::Arr(vec![Json::Str("Save".into()), Json::Num(1.0)]),
                    ]),
                )])
                .stringify()
            } else if expr.contains("location.href") {
                json::obj(vec![
                    ("ok", Json::Bool(true)),
                    ("dict", Json::Num(2.0)),
                    ("rules", Json::Num(1.0)),
                    (
                        "stats",
                        json::obj(vec![
                            ("text", Json::Num(5.0)),
                            ("attr", Json::Num(1.0)),
                            ("ruleChecks", Json::Num(0.0)),
                        ]),
                    ),
                    ("version", Json::Str("mock-v1".into())),
                    ("url", Json::Str("capy://app/".into())),
                    ("sample", Json::Str("设置 保存".into())),
                    ("errors", Json::Arr(vec![])),
                ])
                .stringify()
            } else if expr.contains("__capyZhRestore") {
                "restored".to_string()
            } else if expr.contains("window.__appZh.reload") {
                json::obj(vec![
                    ("size", Json::Num(2.0)),
                    ("rules", Json::Num(1.0)),
                    ("reverted", Json::Bool(true)),
                ])
                .stringify()
            } else {
                return Some(
                    json::obj(vec![
                        ("id", Json::Num(id as f64)),
                        (
                            "result",
                            json::obj(vec![(
                                "result",
                                json::obj(vec![("type", Json::Str("undefined".into()))]),
                            )]),
                        ),
                    ])
                    .stringify(),
                );
            };
            json::obj(vec![(
                "result",
                json::obj(vec![
                    ("type", Json::Str("string".into())),
                    ("value", Json::Str(value)),
                ]),
            )])
        }
        _ => json::obj(vec![]),
    };
    Some(json::obj(vec![("id", Json::Num(id as f64)), ("result", result)]).stringify())
}

fn temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("capy-zh-e2e-{}-{}", tag, std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn wait_until<F: FnMut() -> bool>(mut f: F, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if f() {
            return true;
        }
        thread::sleep(Duration::from_millis(30));
    }
    f()
}

fn write_pack_files(dir: &Path, dict: &str) -> (PathBuf, PathBuf, PathBuf) {
    let engine = dir.join("engine.js");
    let dict_path = dir.join("dict.json");
    let rules = dir.join("rules.json");
    fs::write(&engine, "window.__testEngine = \"v1\";\n").unwrap();
    fs::write(&dict_path, dict).unwrap();
    fs::write(&rules, "[]").unwrap();
    (engine, dict_path, rules)
}

fn has_add_script(state: &Arc<Mutex<MockState>>, target: &str, needle: &str) -> bool {
    let st = state.lock().unwrap();
    st.received.iter().any(|(t, m, p)| {
        t == target
            && m == "Page.addScriptToEvaluateOnNewDocument"
            && p.get("source").and_then(|x| x.as_str()).map(|s| s.contains(needle)).unwrap_or(false)
    })
}

fn has_eval(state: &Arc<Mutex<MockState>>, target: &str, needle: &str) -> bool {
    let st = state.lock().unwrap();
    st.received.iter().any(|(t, m, p)| {
        t == target
            && m == "Runtime.evaluate"
            && p.get("expression").and_then(|x| x.as_str()).map(|s| s.contains(needle)).unwrap_or(false)
    })
}

fn count_method(state: &Arc<Mutex<MockState>>, target: &str, method: &str) -> usize {
    let st = state.lock().unwrap();
    st.received.iter().filter(|(t, m, _)| t == target && m == method).count()
}

#[test]
fn injector_attaches_and_hot_reloads() {
    let dir = temp_dir("hot");
    let (engine, dict, rules) = write_pack_files(&dir, r#"{"Settings":"设置"}"#);
    let server = MockServer::start();
    server.add_target("P1", "capy://app/");
    let source = PackSource::resolve(Some(&engine), Some(&dict), Some(&rules));
    let stop = Arc::new(AtomicBool::new(false));
    let state_path = dir.join("state.json");
    let cfg = InjectorConfig {
        port: server.port,
        idle_secs: 3,
        poll_ms: 120,
        source,
        log_path: Some(dir.join("logs").join("inject.log")),
        state_path: Some(state_path.clone()),
        app_pid: Some(1234),
        max_iterations: None,
        stop: stop.clone(),
        echo: false,
    };
    let handle = thread::spawn(move || injector::run_injector(&cfg));

    assert!(
        wait_until(
            || has_add_script(&server.state, "P1", "\"Settings\":\"设置\"")
                && has_add_script(&server.state, "P1", "window.__testEngine = \"v1\"")
                && has_eval(&server.state, "P1", "__testEngine"),
            Duration::from_secs(5)
        ),
        "injector did not attach and inject"
    );
    let st = injector::read_state(&state_path).expect("state file written");
    assert_eq!(st.port, server.port);
    assert_eq!(st.app_pid, Some(1234));
    assert_eq!(st.pid, std::process::id());

    thread::sleep(Duration::from_millis(30));
    fs::write(&dict, r#"{"Settings":"设置","Save":"保存"}"#).unwrap();
    assert!(
        wait_until(
            || has_add_script(&server.state, "P1", "\"Save\":\"保存\"")
                && has_eval(&server.state, "P1", "window.__appZh.reload"),
            Duration::from_secs(5)
        ),
        "hot reload did not push the new dictionary"
    );
    assert!(count_method(&server.state, "P1", "Page.removeScriptToEvaluateOnNewDocument") >= 1);

    stop.store(true, Ordering::Relaxed);
    let outcome = handle.join().unwrap().unwrap();
    assert_eq!(outcome.reason, "stopped");
    assert!(outcome.reloads >= 1);
    assert!(outcome.attached_total >= 1);
    assert!(!state_path.exists(), "state file should be removed on exit");
    let log = fs::read_to_string(dir.join("logs").join("inject.log")).unwrap();
    assert!(log.contains("injector started"));
    assert!(log.contains("pack changed"));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn injector_attaches_new_target_and_reconnects() {
    let dir = temp_dir("reconnect");
    let (engine, dict, rules) = write_pack_files(&dir, r#"{"Settings":"设置"}"#);
    let server = MockServer::start();
    let source = PackSource::resolve(Some(&engine), Some(&dict), Some(&rules));
    let stop = Arc::new(AtomicBool::new(false));
    let cfg = InjectorConfig {
        port: server.port,
        idle_secs: 3,
        poll_ms: 100,
        source,
        log_path: None,
        state_path: None,
        app_pid: None,
        max_iterations: None,
        stop: stop.clone(),
        echo: false,
    };
    let handle = thread::spawn(move || injector::run_injector(&cfg));

    thread::sleep(Duration::from_millis(250));
    server.add_target("P2", "capy://app/settings");
    assert!(
        wait_until(|| has_add_script(&server.state, "P2", "\"Settings\":\"设置\""), Duration::from_secs(5)),
        "new target was not attached"
    );
    assert!(has_eval(&server.state, "P2", "__testEngine"));

    server.drop_connections();
    assert!(
        wait_until(
            || count_method(&server.state, "P2", "Page.addScriptToEvaluateOnNewDocument") >= 2,
            Duration::from_secs(5)
        ),
        "injector did not reconnect after the socket dropped"
    );

    stop.store(true, Ordering::Relaxed);
    let outcome = handle.join().unwrap().unwrap();
    assert_eq!(outcome.reason, "stopped");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn injector_exits_when_app_becomes_unreachable() {
    let dir = temp_dir("idle");
    let (engine, dict, rules) = write_pack_files(&dir, r#"{"Settings":"设置"}"#);
    let mut server = MockServer::start();
    server.add_target("P1", "capy://app/");
    let source = PackSource::resolve(Some(&engine), Some(&dict), Some(&rules));
    let stop = Arc::new(AtomicBool::new(false));
    let cfg = InjectorConfig {
        port: server.port,
        idle_secs: 1,
        poll_ms: 100,
        source,
        log_path: None,
        state_path: None,
        app_pid: None,
        max_iterations: None,
        stop: stop.clone(),
        echo: false,
    };
    let handle = thread::spawn(move || injector::run_injector(&cfg));
    assert!(
        wait_until(|| has_add_script(&server.state, "P1", "Settings"), Duration::from_secs(5)),
        "initial attach failed"
    );
    server.shutdown();
    let deadline = Instant::now() + Duration::from_secs(6);
    while !handle.is_finished() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
    }
    assert!(handle.is_finished(), "injector did not exit after the app went away");
    let outcome = handle.join().unwrap().unwrap();
    assert!(outcome.reason.contains("unreachable"), "reason = {}", outcome.reason);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn broken_dict_keeps_previous_pack_and_recovers() {
    let dir = temp_dir("broken");
    let (engine, dict, rules) = write_pack_files(&dir, r#"{"Settings":"设置"}"#);
    let server = MockServer::start();
    server.add_target("P1", "capy://app/");
    let source = PackSource::resolve(Some(&engine), Some(&dict), Some(&rules));
    let stop = Arc::new(AtomicBool::new(false));
    let cfg = InjectorConfig {
        port: server.port,
        idle_secs: 3,
        poll_ms: 100,
        source,
        log_path: Some(dir.join("logs").join("inject.log")),
        state_path: None,
        app_pid: None,
        max_iterations: None,
        stop: stop.clone(),
        echo: false,
    };
    let handle = thread::spawn(move || injector::run_injector(&cfg));
    assert!(wait_until(
        || has_add_script(&server.state, "P1", "\"Settings\":\"设置\""),
        Duration::from_secs(5)
    ));

    thread::sleep(Duration::from_millis(30));
    fs::write(&dict, "{ not json").unwrap();
    thread::sleep(Duration::from_millis(450));
    assert!(!handle.is_finished(), "injector died on a broken dictionary");
    assert!(!has_add_script(&server.state, "P1", "not json"));

    thread::sleep(Duration::from_millis(30));
    fs::write(&dict, r#"{"Settings":"设置","Delete":"删除"}"#).unwrap();
    assert!(
        wait_until(
            || has_add_script(&server.state, "P1", "\"Delete\":\"删除\""),
            Duration::from_secs(5)
        ),
        "injector did not recover after the dictionary was fixed"
    );
    stop.store(true, Ordering::Relaxed);
    let outcome = handle.join().unwrap().unwrap();
    assert_eq!(outcome.reason, "stopped");
    let log = fs::read_to_string(dir.join("logs").join("inject.log")).unwrap();
    assert!(log.contains("keeping previous pack"), "log: {}", log);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn dump_verify_and_restore_against_mock() {
    let dir = temp_dir("dumpverify");
    let server = MockServer::start();
    server.add_target("P1", "capy://app/");
    let logger = Logger::new(None, false);

    let out = dir.join("dom-strings.json");
    let dump = injector::dump_once(server.port, &out, &logger).unwrap();
    assert_eq!(dump.pages, 1);
    assert_eq!(dump.total, 2);
    assert_eq!(dump.rows[0], ("Settings".to_string(), 2));
    let saved = fs::read_to_string(&out).unwrap();
    assert!(saved.contains("Settings"));
    assert!(saved.contains("Save"));

    let rows = injector::verify_once(server.port).unwrap();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].ok);
    assert_eq!(rows[0].dict, 2);
    assert_eq!(rows[0].rules, 1);
    assert_eq!(rows[0].version, "mock-v1");
    assert_eq!(rows[0].url, "capy://app/");
    assert!(rows[0].error.is_none());

    let state_path = dir.join("state.json");
    let res = injector::stop_running(&state_path, Some(server.port), &logger);
    assert!(!res.injector_stopped);
    assert_eq!(res.restored_pages, 1);
    assert_eq!(res.port, Some(server.port));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn stop_kills_injector_process() {
    let dir = temp_dir("stop");
    let server = MockServer::start();
    server.add_target("P1", "capy://app/");
    let bin = env!("CARGO_BIN_EXE_capy-zh");
    let mut child = Command::new(bin)
        .args(["run", "--no-launch", "--port", &server.port.to_string(), "--idle", "30"])
        .env("LOCALAPPDATA", &dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let state_path = dir.join("capy-zh").join("state.json");
    assert!(
        wait_until(|| state_path.exists(), Duration::from_secs(5)),
        "injector did not write its state file"
    );
    let st = injector::read_state(&state_path).unwrap();
    assert_eq!(st.pid, child.id());
    assert_eq!(st.port, server.port);
    let logger = Logger::new(None, false);
    let res = injector::stop_running(&state_path, None, &logger);
    assert!(res.injector_stopped);
    assert!(!state_path.exists());
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut exited = false;
    while Instant::now() < deadline {
        if let Ok(Some(_)) = child.try_wait() {
            exited = true;
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    if !exited {
        let _ = child.kill();
    }
    assert!(exited, "injector process was not killed by --stop");
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn stop_ignores_stale_state_with_foreign_pid() {
    let dir = temp_dir("stalepid");
    let server = MockServer::start();
    let mut child = Command::new("cmd")
        .args(["/C", "ping", "-n", "30", "127.0.0.1"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let state_path = dir.join("state.json");
    let state = json::obj(vec![
        ("pid", Json::Num(child.id() as f64)),
        ("port", Json::Num(server.port as f64)),
    ]);
    fs::write(&state_path, state.stringify()).unwrap();
    let logger = Logger::new(None, false);
    let res = injector::stop_running(&state_path, None, &logger);
    assert!(!res.injector_stopped, "must not kill a process that is not capy-zh.exe");
    assert!(!state_path.exists());
    let _ = child.kill();
    let _ = child.wait();
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn cli_binary_verify_dump_stop() {
    let dir = temp_dir("cli");
    let server = MockServer::start();
    server.add_target("P1", "capy://app/");
    let bin = env!("CARGO_BIN_EXE_capy-zh");
    let run = |args: &[&str]| -> std::process::Output {
        Command::new(bin)
            .args(args)
            .env("LOCALAPPDATA", &dir)
            .stdin(Stdio::null())
            .output()
            .unwrap()
    };

    let v = run(&["--verify", "--port", &server.port.to_string()]);
    let out = String::from_utf8_lossy(&v.stdout);
    assert!(v.status.success(), "verify failed: {} {}", out, String::from_utf8_lossy(&v.stderr));
    assert!(out.contains("[OK]") && out.contains("capy://app/"), "verify output: {}", out);

    let dump_file = dir.join("dump.json");
    let d = run(&[
        "--dump",
        "--port",
        &server.port.to_string(),
        "--out",
        dump_file.to_str().unwrap(),
    ]);
    let out = String::from_utf8_lossy(&d.stdout);
    assert!(d.status.success(), "dump failed: {} {}", out, String::from_utf8_lossy(&d.stderr));
    assert!(out.contains("已导出 2 条"), "dump output: {}", out);
    assert!(fs::read_to_string(&dump_file).unwrap().contains("Settings"));

    let s = run(&["--stop", "--port", &server.port.to_string()]);
    let out = String::from_utf8_lossy(&s.stdout);
    assert!(s.status.success(), "stop failed: {}", String::from_utf8_lossy(&s.stderr));
    assert!(out.contains("已恢复 1 个页面"), "stop output: {}", out);

    let ver = run(&["--version"]);
    assert!(String::from_utf8_lossy(&ver.stdout).contains("capy-zh"));

    let help = run(&["--help"]);
    assert!(String::from_utf8_lossy(&help.stdout).contains("用法"));

    let bad = run(&["--port", "abc"]);
    assert_eq!(bad.status.code(), Some(2));
    let _ = fs::remove_dir_all(&dir);
}
