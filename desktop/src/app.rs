use std::fs;
use std::net::TcpListener;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use crate::http;
use crate::json::{self, Json};
use crate::util::{data_dir, ensure_parent, expand_env, sleep_ms};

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

pub fn parse_reg_sz_raw(output: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in output.lines() {
        if let Some(idx) = line.find("REG_SZ") {
            let val = line[idx + "REG_SZ".len()..].trim();
            if !val.is_empty() {
                out.push(val.to_string());
            }
        }
    }
    out
}

pub fn parse_protocol_command(cmd: &str) -> Option<PathBuf> {
    let cmd = cmd.trim();
    if cmd.is_empty() {
        return None;
    }
    let raw = if let Some(rest) = cmd.strip_prefix('"') {
        let end = rest.find('"')?;
        &rest[..end]
    } else {
        let lower = cmd.to_ascii_lowercase();
        match lower.find(".exe") {
            Some(idx) => &cmd[..idx + 4],
            None => cmd.split_whitespace().next()?,
        }
    };
    let expanded = expand_env(raw.trim());
    let p = PathBuf::from(expanded);
    if p.as_os_str().is_empty() {
        None
    } else {
        Some(p)
    }
}

fn parse_display_icon(val: &str) -> Option<PathBuf> {
    let v = val.trim();
    if v.is_empty() {
        return None;
    }
    let unquoted = if let Some(rest) = v.strip_prefix('"') {
        match rest.find('"') {
            Some(end) => &rest[..end],
            None => rest,
        }
    } else {
        v
    };
    let path_part = match unquoted.rsplit_once(',') {
        Some((p, idx)) if !idx.trim().is_empty() && idx.trim().chars().all(|c| c.is_ascii_digit() || c == '-') => p,
        _ => unquoted,
    };
    let expanded = expand_env(path_part.trim());
    let p = PathBuf::from(expanded);
    if p.as_os_str().is_empty() {
        None
    } else {
        Some(p)
    }
}

#[derive(Default)]
struct UninstallEntry {
    display_name: String,
    display_icon: String,
    uninstall_string: String,
}

pub fn parse_uninstall_entries(text: &str) -> Vec<PathBuf> {
    let mut entries: Vec<UninstallEntry> = Vec::new();
    let mut cur: Option<UninstallEntry> = None;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with("HKEY_") {
            if let Some(e) = cur.take() {
                entries.push(e);
            }
            cur = Some(UninstallEntry::default());
            continue;
        }
        let e = match cur.as_mut() {
            Some(e) => e,
            None => continue,
        };
        if let Some(idx) = trimmed.find("REG_SZ") {
            let name = trimmed[..idx].trim();
            let val = trimmed[idx + "REG_SZ".len()..].trim();
            match name {
                "DisplayName" => e.display_name = val.to_string(),
                "DisplayIcon" => e.display_icon = val.to_string(),
                "UninstallString" => e.uninstall_string = val.to_string(),
                _ => {}
            }
        }
    }
    if let Some(e) = cur.take() {
        entries.push(e);
    }
    let mut out = Vec::new();
    for e in entries {
        if !e.display_name.trim().to_ascii_lowercase().starts_with("capy") {
            continue;
        }
        if let Some(p) = parse_display_icon(&e.display_icon) {
            out.push(p);
        }
        if let Some(uninstaller) = parse_protocol_command(&e.uninstall_string) {
            if let Some(dir) = uninstaller.parent() {
                out.push(dir.join("Capy.exe"));
            }
        }
    }
    out
}

pub fn parse_shortcut_backup_targets(text: &str) -> Vec<PathBuf> {
    let v = match json::parse(text) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let arr = match v.as_arr() {
        Some(a) => a,
        None => return Vec::new(),
    };
    let mut out = Vec::new();
    for item in arr {
        if let Some(t) = item.get("target").and_then(|x| x.as_str()) {
            let t = expand_env(t.trim().trim_matches('"'));
            if !t.is_empty() {
                out.push(PathBuf::from(t));
            }
        }
    }
    out
}

pub fn canonicalize_path(p: &Path) -> PathBuf {
    match fs::canonicalize(p) {
        Ok(c) => {
            let s = c.to_string_lossy();
            if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
                PathBuf::from(format!(r"\\{}", rest))
            } else if let Some(rest) = s.strip_prefix(r"\\?\") {
                PathBuf::from(rest)
            } else {
                PathBuf::from(s.as_ref())
            }
        }
        Err(_) => p.to_path_buf(),
    }
}

pub fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

pub fn load_config_app(path: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(path).ok()?;
    let v = json::parse(&text).ok()?;
    let app = v.get("app")?.as_str()?.trim();
    if app.is_empty() {
        return None;
    }
    Some(PathBuf::from(expand_env(app)))
}

pub fn save_config_app(path: &Path, app: &Path) -> Result<(), String> {
    ensure_parent(path)?;
    let obj = json::obj(vec![("app", Json::Str(app.to_string_lossy().into_owned()))]);
    fs::write(path, obj.stringify()).map_err(|e| format!("写入配置 {} 失败: {}", path.display(), e))
}

fn protocol_candidates() -> Vec<PathBuf> {
    let keys = [
        r"HKCU\Software\Classes\capy\shell\open\command",
        r"HKLM\Software\Classes\capy\shell\open\command",
        r"HKCR\capy\shell\open\command",
    ];
    let mut out = Vec::new();
    for key in keys {
        if let Some(text) = run_capture("reg", &["query", key, "/ve"]) {
            for val in parse_reg_sz_raw(&text) {
                if let Some(p) = parse_protocol_command(&val) {
                    out.push(p);
                }
            }
        }
    }
    out
}

fn uninstall_candidates() -> Vec<PathBuf> {
    let keys = [
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall",
        r"HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall",
        r"HKLM\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    ];
    let mut out = Vec::new();
    for key in keys {
        if let Some(text) = run_capture("reg", &["query", key, "/s", "/f", "Capy", "/d"]) {
            out.extend(parse_uninstall_entries(&text));
        }
    }
    out
}

fn app_paths_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let keys = [
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\Capy.exe",
        r"HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\Capy.exe",
    ];
    for key in keys {
        if let Some(text) = run_capture("reg", &["query", key, "/ve"]) {
            for val in parse_reg_sz(&text) {
                out.push(PathBuf::from(expand_env(&val)));
            }
        }
    }
    out
}

fn default_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        out.push(PathBuf::from(&local).join("Programs").join("Capy").join("Capy.exe"));
        out.push(PathBuf::from(&local).join("Capy").join("Capy.exe"));
    }
    if let Ok(pf) = std::env::var("ProgramFiles") {
        out.push(PathBuf::from(&pf).join("Capy").join("Capy.exe"));
    }
    if let Ok(pf86) = std::env::var("ProgramFiles(x86)") {
        out.push(PathBuf::from(&pf86).join("Capy").join("Capy.exe"));
    }
    out
}

fn first_existing(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|p| p.is_file())
}

fn find_capy_app_with_paths(explicit: Option<&Path>, config: &Path, backup: &Path) -> Option<PathBuf> {
    if let Some(p) = explicit {
        return if p.is_file() { Some(p.to_path_buf()) } else { None };
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(p) = load_config_app(config) {
        candidates.push(p);
    }
    for pid in running_pids_by_name("Capy.exe") {
        if let Some(p) = process_image_path(pid) {
            candidates.push(p);
        }
    }
    candidates.extend(protocol_candidates());
    candidates.extend(uninstall_candidates());
    if let Ok(text) = fs::read_to_string(backup) {
        candidates.extend(parse_shortcut_backup_targets(&text).into_iter().map(|p| canonicalize_path(&p)));
    }
    candidates.extend(app_paths_candidates());
    candidates.extend(default_candidates());
    first_existing(candidates)
}

pub fn find_capy_app(explicit: Option<&Path>) -> Option<PathBuf> {
    let backup = data_dir().join("shortcut-backup.json");
    find_capy_app_with_paths(explicit, &config_path(), &backup)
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

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("capy-zh-app-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_protocol_handler_command() {
        assert_eq!(
            parse_protocol_command("\"D:\\02AgentSoft\\Capy\\Capy.exe\" \"%1\""),
            Some(PathBuf::from("D:\\02AgentSoft\\Capy\\Capy.exe"))
        );
        assert_eq!(
            parse_protocol_command("\"C:\\Program Files\\Capy\\Capy.exe\" --flag"),
            Some(PathBuf::from("C:\\Program Files\\Capy\\Capy.exe"))
        );
        assert_eq!(
            parse_protocol_command("D:\\Apps\\Capy\\Capy.exe \"%1\""),
            Some(PathBuf::from("D:\\Apps\\Capy\\Capy.exe"))
        );
        assert_eq!(
            parse_protocol_command("D:\\My Apps\\Capy\\Capy.exe --flag"),
            Some(PathBuf::from("D:\\My Apps\\Capy\\Capy.exe"))
        );
        assert_eq!(parse_protocol_command(""), None);
        assert_eq!(parse_protocol_command("\"unterminated"), None);
    }

    #[test]
    fn parses_uninstall_registry_entries() {
        let text = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\d89e4b24-4483-56ca-99a8-66fce4abd5aa\r\n    DisplayName    REG_SZ    Capy 0.14.0\r\n    UninstallString    REG_SZ    \"D:\\02AgentSoft\\Capy\\Uninstall Capy.exe\" /currentuser\r\n    DisplayIcon    REG_SZ    D:\\02AgentSoft\\Capy\\Capy.exe,0\r\n\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\other\r\n    DisplayName    REG_SZ    Other App\r\n    DisplayIcon    REG_SZ    C:\\Other\\Other.exe,0\r\n\r\nHKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\capy2\r\n    DisplayName    REG_SZ    Capy Beta\r\n    UninstallString    REG_SZ    \"C:\\Program Files\\Capy Beta\\Uninstall Capy.exe\" /S\r\n";
        let got = parse_uninstall_entries(text);
        assert_eq!(
            got,
            vec![
                PathBuf::from("D:\\02AgentSoft\\Capy\\Capy.exe"),
                PathBuf::from("D:\\02AgentSoft\\Capy\\Capy.exe"),
                PathBuf::from("C:\\Program Files\\Capy Beta\\Capy.exe"),
            ]
        );
    }

    #[test]
    fn parses_uninstall_display_icon_variants() {
        assert_eq!(
            parse_display_icon("\"D:\\Apps\\Capy\\Capy.exe\",0"),
            Some(PathBuf::from("D:\\Apps\\Capy\\Capy.exe"))
        );
        assert_eq!(
            parse_display_icon("D:\\Apps\\Capy\\Capy.exe"),
            Some(PathBuf::from("D:\\Apps\\Capy\\Capy.exe"))
        );
        assert_eq!(
            parse_display_icon("D:\\a,b\\Capy.exe,12"),
            Some(PathBuf::from("D:\\a,b\\Capy.exe"))
        );
        assert_eq!(parse_display_icon(""), None);
    }

    #[test]
    fn parses_shortcut_backup_targets() {
        let text = r#"[{"path":"C:\\Users\\u\\Desktop\\Capy.lnk","target":"D:\\02AGEN~1\\Capy\\Capy.exe","args":"","icon":",0","workdir":"D:\\02AGEN~1\\Capy","description":"Capy","window_style":1},{"path":"C:\\Users\\u\\Desktop\\Other.lnk","target":"C:\\Windows\\notepad.exe"}]"#;
        assert_eq!(
            parse_shortcut_backup_targets(text),
            vec![
                PathBuf::from("D:\\02AGEN~1\\Capy\\Capy.exe"),
                PathBuf::from("C:\\Windows\\notepad.exe"),
            ]
        );
        assert!(parse_shortcut_backup_targets("not json").is_empty());
        assert!(parse_shortcut_backup_targets("{}").is_empty());
    }

    #[test]
    fn canonicalize_strips_verbatim_prefix() {
        let root = temp_root("canon");
        let exe = root.join("Capy.exe");
        fs::write(&exe, b"").unwrap();
        let got = canonicalize_path(&exe);
        assert!(got.is_file());
        assert!(!got.to_string_lossy().starts_with(r"\\?\"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn config_roundtrip_and_invalid() {
        let root = temp_root("config");
        let cfg = root.join("config.json");
        assert_eq!(load_config_app(&cfg), None);
        let app = PathBuf::from("D:\\02AgentSoft\\Capy\\Capy.exe");
        save_config_app(&cfg, &app).unwrap();
        assert_eq!(load_config_app(&cfg), Some(app.clone()));
        let text = fs::read_to_string(&cfg).unwrap();
        assert!(text.contains("\"app\""));
        fs::write(&cfg, "{bad").unwrap();
        assert_eq!(load_config_app(&cfg), None);
        fs::write(&cfg, "{\"app\":\"  \"}").unwrap();
        assert_eq!(load_config_app(&cfg), None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn install_persists_config_and_find_prefers_it() {
        let root = temp_root("install");
        let exe = root.join("Capy.exe");
        fs::write(&exe, b"").unwrap();
        let cfg = root.join("config.json");
        let backup = root.join("shortcut-backup.json");
        save_config_app(&cfg, &exe).unwrap();
        let found = find_capy_app_with_paths(None, &cfg, &backup);
        assert_eq!(found, Some(exe.clone()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_config_falls_back_to_backup_target() {
        let root = temp_root("stale");
        let cfg = root.join("config.json");
        let backup = root.join("shortcut-backup.json");
        save_config_app(&cfg, Path::new("Z:\\definitely\\missing\\Capy.exe")).unwrap();
        let exe = root.join("Capy.exe");
        fs::write(&exe, b"").unwrap();
        let backup_text = format!(
            r#"[{{"path":"C:\\x.lnk","target":"{}"}}]"#,
            exe.to_string_lossy().replace('\\', "\\\\")
        );
        fs::write(&backup, backup_text).unwrap();
        let mut candidates = Vec::new();
        if let Some(p) = load_config_app(&cfg) {
            candidates.push(p);
        }
        candidates.extend(
            parse_shortcut_backup_targets(&fs::read_to_string(&backup).unwrap())
                .into_iter()
                .map(|p| canonicalize_path(&p)),
        );
        assert_eq!(first_existing(candidates), Some(canonicalize_path(&exe)));
        let _ = fs::remove_dir_all(&root);
    }
}
