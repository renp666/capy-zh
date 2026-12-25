use std::net::TcpListener;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::http;
use crate::util::{expand_env, sleep_ms};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

mod ffi {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        pub fn QueryFullProcessImageNameW(handle: *mut c_void, flags: u32, buf: *mut u16, size: *mut u32) -> i32;
        pub fn CloseHandle(handle: *mut c_void) -> i32;
    }
}

pub fn run_capture(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

pub fn process_image_path(pid: u32) -> Option<PathBuf> {
    unsafe {
        let h = ffi::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = ffi::QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut size);
        ffi::CloseHandle(h);
        if ok == 0 || size == 0 {
            return None;
        }
        Some(PathBuf::from(std::ffi::OsString::from_wide(&buf[..size as usize])))
    }
}

pub fn pid_alive(pid: u32) -> bool {
    unsafe {
        let h = ffi::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        ffi::CloseHandle(h);
        true
    }
}

fn split_csv_line(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if in_quotes {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cur.push('"');
                    chars.next();
                } else {
                    in_quotes = false;
                }
            } else {
                cur.push(c);
            }
        } else if c == '"' {
            in_quotes = true;
        } else if c == ',' {
            fields.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
    }
    fields.push(cur);
    fields
}

pub fn parse_tasklist_csv(text: &str) -> Vec<(u32, String)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with('"') {
            continue;
        }
        let fields = split_csv_line(line);
        if fields.len() >= 2 {
            if let Ok(pid) = fields[1].trim().parse::<u32>() {
                out.push((pid, fields[0].trim().to_string()));
            }
        }
    }
    out
}

pub fn list_processes() -> Vec<(u32, String)> {
    match run_capture("tasklist", &["/FO", "CSV", "/NH"]) {
        Some(text) => parse_tasklist_csv(&text),
        None => Vec::new(),
    }
}

pub fn running_pids_by_name(name: &str) -> Vec<u32> {
    list_processes()
        .into_iter()
        .filter(|(_, n)| n.eq_ignore_ascii_case(name))
        .map(|(pid, _)| pid)
        .collect()
}

pub fn parse_netstat(text: &str) -> Vec<(u16, u32)> {
    let mut out = Vec::new();
    for line in text.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        if !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        if !cols[3].eq_ignore_ascii_case("LISTENING") {
            continue;
        }
        let local = cols[1];
        let port = match local.rsplit_once(':') {
            Some((_, p)) => match p.parse::<u16>() {
                Ok(p) => p,
                Err(_) => continue,
            },
            None => continue,
        };
        let pid = match cols[4].parse::<u32>() {
            Ok(p) => p,
            Err(_) => continue,
        };
        out.push((port, pid));
    }
    out
}

pub fn netstat_listeners() -> Vec<(u16, u32)> {
    match run_capture("netstat", &["-ano", "-p", "tcp"]) {
        Some(text) => parse_netstat(&text),
        None => Vec::new(),
    }
}

pub fn port_owner(port: u16) -> Option<u32> {
    netstat_listeners()
        .into_iter()
        .find(|(p, _)| *p == port)
        .map(|(_, pid)| pid)
}

pub fn listening_ports_of(pid: u32) -> Vec<u16> {
    netstat_listeners()
        .into_iter()
        .filter(|(_, p)| *p == pid)
        .map(|(port, _)| port)
        .collect()
}

pub fn port_is_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

pub fn find_free_port(start: u16, span: u16) -> Option<u16> {
    let end = start.saturating_add(span);
    for p in start..end {
        if port_is_free(p) {
            return Some(p);
        }
    }
    None
}

pub fn is_cdp_port(port: u16) -> bool {
    if let Ok(resp) = http::http_get(port, "/json/version", Duration::from_millis(900)) {
        if resp.status == 200 && (resp.body.contains("webSocketDebuggerUrl") || resp.body.contains("\"Browser\"")) {
            return true;
        }
    }
    if let Ok(resp) = http::http_get(port, "/json/list", Duration::from_millis(900)) {
        if resp.status == 200 && resp.body.trim_start().starts_with('[') {
            return true;
        }
    }
    false
}

pub fn wait_cdp_ready(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if is_cdp_port(port) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        sleep_ms(250);
    }
}

pub fn detect_running_cdp_port(app_name: &str) -> Option<u16> {
    let pids = running_pids_by_name(app_name);
    if pids.is_empty() {
        return None;
    }
    let listeners = netstat_listeners();
    for (port, pid) in listeners {
        if pids.contains(&pid) && is_cdp_port(port) {
            return Some(port);
        }
    }
    None
}

pub fn parse_reg_sz(output: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in output.lines() {
        if let Some(idx) = line.find("REG_SZ") {
            let val = line[idx + "REG_SZ".len()..].trim().trim_matches('"').trim();
            if !val.is_empty() {
                out.push(val.to_string());
            }
        }
    }
    out
}

fn registry_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let keys = [
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\Capy.exe",
        r"HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\Capy.exe",
    ];
    for key in keys {
        if let Some(text) = run_capture("reg", &["query", key, "/ve"]) {
            for val in parse_reg_sz(&text) {
                let p = PathBuf::from(expand_env(&val));
                if p.is_file() {
                    out.push(p);
                }
            }
        }
    }
    out
}

pub fn find_capy_app(explicit: Option<&Path>) -> Option<PathBuf> {
    if let Some(p) = explicit {
        return if p.is_file() { Some(p.to_path_buf()) } else { None };
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&local).join("Programs").join("Capy").join("Capy.exe"));
        candidates.push(PathBuf::from(&local).join("Capy").join("Capy.exe"));
    }
    if let Ok(pf) = std::env::var("ProgramFiles") {
        candidates.push(PathBuf::from(&pf).join("Capy").join("Capy.exe"));
    }
    if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
        candidates.push(PathBuf::from(&pf86).join("Capy").join("Capy.exe"));
    }
    for pid in running_pids_by_name("Capy.exe") {
        if let Some(p) = process_image_path(pid) {
            if p.is_file() {
                candidates.push(p);
            }
        }
    }
    candidates.extend(registry_candidates());
    candidates.into_iter().find(|p| p.is_file())
}

pub fn launch_capy(app: &Path, port: u16, extra_args: &[String]) -> Result<Child, String> {
    let mut cmd = Command::new(app);
    cmd.arg("--remote-debugging-address=127.0.0.1")
        .arg(format!("--remote-debugging-port={}", port))
        .args(extra_args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(dir) = app.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn().map_err(|e| format!("启动 {} 失败: {}", app.display(), e))
}

pub fn close_capy(app_name: &str) -> Result<(), String> {
    let pids = running_pids_by_name(app_name);
    if pids.is_empty() {
        return Ok(());
    }
    let _ = run_capture("taskkill", &["/IM", app_name]);
    for _ in 0..24 {
        if running_pids_by_name(app_name).is_empty() {
            return Ok(());
        }
        sleep_ms(250);
    }
    let _ = run_capture("taskkill", &["/IM", app_name, "/F"]);
    for _ in 0..20 {
        if running_pids_by_name(app_name).is_empty() {
            return Ok(());
        }
        sleep_ms(250);
    }
    Err(format!("无法关闭正在运行的 {}", app_name))
}

pub fn kill_pid_tree(pid: u32) -> bool {
    let pid_s = pid.to_string();
    let out = Command::new("taskkill")
        .args(["/PID", &pid_s, "/T", "/F"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .status();
    match out {
        Ok(s) => s.success(),
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tasklist_csv() {
        let text = "\"Capy.exe\",\"3008\",\"Console\",\"1\",\"329,068 K\"\r\n\"Capy.exe\",\"2284\",\"Console\",\"1\",\"42,724 K\"\r\nINFO: No tasks are running which match the specified criteria.\r\n";
        let p = parse_tasklist_csv(text);
        assert_eq!(p, vec![(3008, "Capy.exe".to_string()), (2284, "Capy.exe".to_string())]);
    }

    #[test]
    fn parses_netstat_listeners() {
        let text = "Active Connections\r\n\r\n  Proto  Local Address          Foreign Address        State           PID\r\n  TCP    127.0.0.1:9229         0.0.0.0:0              LISTENING       1234\r\n  TCP    127.0.0.1:5000         127.0.0.1:6000         ESTABLISHED     4321\r\n  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       888\r\n  UDP    127.0.0.1:5353         *:*                                    999\r\n";
        let l = parse_netstat(text);
        assert_eq!(l, vec![(9229, 1234), (135, 888)]);
    }

    #[test]
    fn parses_reg_sz() {
        let text = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Capy.exe\r\n    (Default)    REG_SZ    \"D:\\Apps\\Capy\\Capy.exe\"\r\n";
        assert_eq!(parse_reg_sz(text), vec!["D:\\Apps\\Capy\\Capy.exe".to_string()]);
    }

    #[test]
    fn find_free_port_skips_busy_port() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let busy = listener.local_addr().unwrap().port();
        let found = find_free_port(busy, 20).unwrap();
        assert_ne!(found, busy);
        assert!(port_is_free(found));
    }

    #[test]
    fn explicit_missing_app_returns_none() {
        assert!(find_capy_app(Some(Path::new("Z:\\definitely\\missing\\Capy.exe"))).is_none());
    }

    #[test]
    fn pid_alive_self_and_bogus() {
        assert!(pid_alive(std::process::id()));
        assert!(!pid_alive(0xFFFF_FFF0));
    }
}
