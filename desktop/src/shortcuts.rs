use std::collections::HashSet;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::json::{self, Json};
use crate::util::ensure_parent;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, PartialEq)]
pub struct ShortcutInfo {
    pub target: String,
    pub args: String,
    pub icon: String,
    pub workdir: String,
    pub description: String,
    pub window_style: i32,
}

impl Default for ShortcutInfo {
    fn default() -> Self {
        ShortcutInfo {
            target: String::new(),
            args: String::new(),
            icon: String::new(),
            workdir: String::new(),
            description: String::new(),
            window_style: 1,
        }
    }
}

pub trait ShortcutOps {
    fn read(&self, path: &Path) -> Result<ShortcutInfo, String>;
    fn write(&self, path: &Path, info: &ShortcutInfo) -> Result<(), String>;
}

pub struct PsShortcutOps;

fn run_ps(script: &str, envs: &[(&str, String)]) -> Result<String, String> {
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW);
    for (k, v) in envs {
        cmd.env(k, v);
    }
    let out = cmd.output().map_err(|e| format!("无法运行 powershell.exe: {}", e))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("PowerShell 失败: {}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

impl ShortcutOps for PsShortcutOps {
    fn read(&self, path: &Path) -> Result<ShortcutInfo, String> {
        let script = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sh = New-Object -ComObject WScript.Shell
$l = $sh.CreateShortcut($env:CAPY_ZH_LNK)
@{target=[string]$l.TargetPath; args=[string]$l.Arguments; icon=[string]$l.IconLocation; workdir=[string]$l.WorkingDirectory; description=[string]$l.Description; style=[int]$l.WindowStyle} | ConvertTo-Json -Compress
"#;
        let out = run_ps(script, &[("CAPY_ZH_LNK", path.to_string_lossy().into_owned())])?;
        let v = json::parse(out.trim()).map_err(|e| format!("解析快捷方式 {} 失败: {}", path.display(), e))?;
        Ok(ShortcutInfo {
            target: v.get("target").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            args: v.get("args").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            icon: v.get("icon").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            workdir: v.get("workdir").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            description: v.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string(),
            window_style: v.get("style").and_then(|x| x.as_f64()).unwrap_or(1.0) as i32,
        })
    }

    fn write(&self, path: &Path, info: &ShortcutInfo) -> Result<(), String> {
        ensure_parent(path)?;
        let script = r#"
$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
$l = $sh.CreateShortcut($env:CAPY_ZH_LNK)
$l.TargetPath = $env:CAPY_ZH_TARGET
$l.Arguments = $env:CAPY_ZH_ARGS
if ($env:CAPY_ZH_ICON) { $l.IconLocation = $env:CAPY_ZH_ICON }
$l.WorkingDirectory = $env:CAPY_ZH_WORKDIR
$l.Description = $env:CAPY_ZH_DESC
$l.WindowStyle = [int]$env:CAPY_ZH_STYLE
$l.Save()
"#;
        run_ps(
            script,
            &[
                ("CAPY_ZH_LNK", path.to_string_lossy().into_owned()),
                ("CAPY_ZH_TARGET", info.target.clone()),
                ("CAPY_ZH_ARGS", info.args.clone()),
                ("CAPY_ZH_ICON", info.icon.clone()),
                ("CAPY_ZH_WORKDIR", info.workdir.clone()),
                ("CAPY_ZH_DESC", info.description.clone()),
                ("CAPY_ZH_STYLE", info.window_style.to_string()),
            ],
        )?;
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BackupEntry {
    pub path: String,
    pub info: ShortcutInfo,
}

fn info_to_json(info: &ShortcutInfo) -> Json {
    json::obj(vec![
        ("target", Json::Str(info.target.clone())),
        ("args", Json::Str(info.args.clone())),
        ("icon", Json::Str(info.icon.clone())),
        ("workdir", Json::Str(info.workdir.clone())),
        ("description", Json::Str(info.description.clone())),
        ("window_style", Json::Num(info.window_style as f64)),
    ])
}

fn info_from_json(v: &Json) -> ShortcutInfo {
    ShortcutInfo {
        target: v.get("target").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        args: v.get("args").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        icon: v.get("icon").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        workdir: v.get("workdir").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        description: v.get("description").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        window_style: v.get("window_style").and_then(|x| x.as_f64()).unwrap_or(1.0) as i32,
    }
}

pub fn backup_load(path: &Path) -> Vec<BackupEntry> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return Vec::new(),
    };
    let v = match json::parse(&text) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let arr = match v.as_arr() {
        Some(a) => a,
        None => return Vec::new(),
    };
    arr.iter()
        .filter_map(|item| {
            let p = item.get("path").and_then(|x| x.as_str())?.to_string();
            Some(BackupEntry {
                path: p,
                info: info_from_json(item),
            })
        })
        .collect()
}

pub fn backup_save(path: &Path, entries: &[BackupEntry]) -> Result<(), String> {
    ensure_parent(path)?;
    let arr = Json::Arr(
        entries
            .iter()
            .map(|e| {
                let mut pairs = vec![("path".to_string(), Json::Str(e.path.clone()))];
                if let Json::Obj(inner) = info_to_json(&e.info) {
                    pairs.extend(inner);
                }
                Json::Obj(pairs)
            })
            .collect(),
    );
    fs::write(path, arr.stringify()).map_err(|e| format!("写入备份 {} 失败: {}", path.display(), e))
}

pub fn norm_path(s: &str) -> String {
    s.trim()
        .trim_matches('"')
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

fn resolve_norm(s: &str) -> String {
    let raw = s.trim().trim_matches('"');
    if let Ok(p) = fs::canonicalize(raw) {
        let text = p.to_string_lossy();
        let text = text.strip_prefix(r"\\?\").unwrap_or(&text);
        return norm_path(text);
    }
    norm_path(s)
}

pub fn desktop_dir() -> PathBuf {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(&profile).join("Desktop");
        if p.is_dir() {
            return p;
        }
        let od = PathBuf::from(&profile).join("OneDrive").join("Desktop");
        if od.is_dir() {
            return od;
        }
        return p;
    }
    PathBuf::from(".")
}

pub fn start_menu_programs_dir() -> PathBuf {
    match std::env::var("APPDATA") {
        Ok(a) => PathBuf::from(a).join("Microsoft").join("Windows").join("Start Menu").join("Programs"),
        Err(_) => PathBuf::from("."),
    }
}

pub fn taskbar_pinned_dir() -> PathBuf {
    match std::env::var("APPDATA") {
        Ok(a) => PathBuf::from(a)
            .join("Microsoft")
            .join("Internet Explorer")
            .join("Quick Launch")
            .join("User Pinned")
            .join("TaskBar"),
        Err(_) => PathBuf::from("."),
    }
}

pub fn startup_dir() -> PathBuf {
    match std::env::var("APPDATA") {
        Ok(a) => PathBuf::from(a)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs")
            .join("Startup"),
        Err(_) => PathBuf::from("."),
    }
}

pub fn shortcut_dirs() -> Vec<PathBuf> {
    [desktop_dir(), start_menu_programs_dir(), taskbar_pinned_dir()]
        .into_iter()
        .filter(|d| d.is_dir())
        .collect()
}

fn walk_lnks(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_lnks(&path, depth + 1, out);
        } else if path
            .extension()
            .map(|e| e.to_string_lossy().eq_ignore_ascii_case("lnk"))
            .unwrap_or(false)
        {
            out.push(path);
        }
    }
}

pub fn find_lnks(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for d in dirs {
        walk_lnks(d, 0, &mut out);
    }
    out.sort();
    out
}

pub fn args_with_app(base: &str, app: &Path) -> String {
    let base = base.trim();
    if base.split_whitespace().any(|t| t == "--app") {
        return base.to_string();
    }
    let quoted = format!("--app \"{}\"", app.to_string_lossy());
    if base.is_empty() {
        quoted
    } else {
        format!("{} {}", base, quoted)
    }
}

pub fn redirected_info(app: &Path, launcher: &Path, launcher_args: &str) -> ShortcutInfo {
    ShortcutInfo {
        target: launcher.to_string_lossy().into_owned(),
        args: launcher_args.to_string(),
        icon: format!("{},0", app.to_string_lossy()),
        workdir: launcher
            .parent()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        description: "启动 Capy 中文版（capy-zh）".to_string(),
        window_style: 1,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct InstallReport {
    pub scanned: usize,
    pub redirected: Vec<String>,
    pub created: Option<String>,
    pub backup_path: String,
}

pub fn install_redirect(
    ops: &dyn ShortcutOps,
    dirs: &[PathBuf],
    app: &Path,
    launcher: &Path,
    backup_path: &Path,
    desktop_dir: &Path,
    launcher_args: &str,
) -> Result<InstallReport, String> {
    let app_norm = resolve_norm(&app.to_string_lossy());
    let launcher_norm = resolve_norm(&launcher.to_string_lossy());
    let mut entries = backup_load(backup_path);
    let mut known: HashSet<String> = entries.iter().map(|e| norm_path(&e.path)).collect();
    let lnks = find_lnks(dirs);
    let scanned = lnks.len();
    let mut redirected = Vec::new();
    let mut dirty = false;
    let new_info = redirected_info(app, launcher, launcher_args);
    for lnk in lnks {
        let info = match ops.read(&lnk) {
            Ok(i) => i,
            Err(_) => continue,
        };
        let target_norm = resolve_norm(&info.target);
        let is_app = target_norm == app_norm;
        let is_launcher = target_norm == launcher_norm;
        if !is_app && !is_launcher {
            continue;
        }
        let lnk_str = lnk.to_string_lossy().into_owned();
        if is_app {
            let key = norm_path(&lnk_str);
            if !known.contains(&key) {
                entries.push(BackupEntry {
                    path: lnk_str.clone(),
                    info,
                });
                known.insert(key);
                dirty = true;
            }
            ops.write(&lnk, &new_info)?;
            redirected.push(lnk_str);
        } else if info != new_info {
            ops.write(&lnk, &new_info)?;
            redirected.push(lnk_str);
        }
    }
    let mut created = None;
    if redirected.is_empty() {
        let fallback = desktop_dir.join("Capy 中文版.lnk");
        if !fallback.exists() {
            ops.write(&fallback, &new_info)?;
            created = Some(fallback.to_string_lossy().into_owned());
        }
    }
    if dirty {
        backup_save(backup_path, &entries)?;
    }
    Ok(InstallReport {
        scanned,
        redirected,
        created,
        backup_path: backup_path.to_string_lossy().into_owned(),
    })
}

pub fn uninstall_redirect(ops: &dyn ShortcutOps, backup_path: &Path) -> Result<Vec<String>, String> {
    let entries = backup_load(backup_path);
    let mut restored = Vec::new();
    for e in entries {
        ops.write(Path::new(&e.path), &e.info)?;
        restored.push(e.path);
    }
    if backup_path.exists() {
        fs::remove_file(backup_path).map_err(|e| format!("删除备份 {} 失败: {}", backup_path.display(), e))?;
    }
    Ok(restored)
}

pub fn create_shortcut(
    ops: &dyn ShortcutOps,
    lnk_path: &Path,
    app: &Path,
    launcher: &Path,
    args: &str,
    description: &str,
) -> Result<(), String> {
    let mut info = redirected_info(app, launcher, args);
    info.description = description.to_string();
    ops.write(lnk_path, &info)
}

pub fn autostart_lnk_path() -> PathBuf {
    startup_dir().join("capy-zh.lnk")
}

pub fn autostart_install(ops: &dyn ShortcutOps, lnk_path: &Path, app: &Path, launcher: &Path) -> Result<(), String> {
    let args = args_with_app("run --hidden --force --autostart", app);
    let mut info = redirected_info(app, launcher, &args);
    info.description = "登录时自动启动 Capy 中文版（capy-zh）".to_string();
    info.window_style = 7;
    ops.write(lnk_path, &info)
}

pub fn autostart_uninstall(lnk_path: &Path) -> Result<bool, String> {
    if lnk_path.exists() {
        fs::remove_file(lnk_path).map_err(|e| format!("删除自启快捷方式 {} 失败: {}", lnk_path.display(), e))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    struct MockOps {
        map: RefCell<HashMap<PathBuf, ShortcutInfo>>,
    }

    impl MockOps {
        fn new() -> MockOps {
            MockOps {
                map: RefCell::new(HashMap::new()),
            }
        }
        fn put(&self, path: &Path, target: &str) {
            self.map.borrow_mut().insert(
                path.to_path_buf(),
                ShortcutInfo {
                    target: target.to_string(),
                    args: "--old".to_string(),
                    icon: format!("{},0", target),
                    workdir: "C:\\old".to_string(),
                    description: "old".to_string(),
                    window_style: 1,
                },
            );
        }
        fn get(&self, path: &Path) -> Option<ShortcutInfo> {
            self.map.borrow().get(path).cloned()
        }
    }

    impl ShortcutOps for MockOps {
        fn read(&self, path: &Path) -> Result<ShortcutInfo, String> {
            self.map
                .borrow()
                .get(path)
                .cloned()
                .ok_or_else(|| format!("missing {}", path.display()))
        }
        fn write(&self, path: &Path, info: &ShortcutInfo) -> Result<(), String> {
            self.map.borrow_mut().insert(path.to_path_buf(), info.clone());
            Ok(())
        }
    }

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("capy-zh-sc-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn backup_roundtrip_with_unicode_paths() {
        let root = temp_root("backup");
        let backup = root.join("backup.json");
        let entries = vec![BackupEntry {
            path: "C:\\Users\\张三\\Desktop\\Capy 中文版.lnk".to_string(),
            info: ShortcutInfo {
                target: "D:\\Apps\\Capy\\Capy.exe".to_string(),
                args: "--foo \"bar\"".to_string(),
                icon: "D:\\Apps\\Capy\\Capy.exe,0".to_string(),
                workdir: "D:\\Apps\\Capy".to_string(),
                description: "描述".to_string(),
                window_style: 1,
            },
        }];
        backup_save(&backup, &entries).unwrap();
        let loaded = backup_load(&backup);
        assert_eq!(loaded, entries);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn install_redirects_and_uninstall_restores() {
        let root = temp_root("redirect");
        let desktop = root.join("Desktop");
        let programs = root.join("Programs");
        let taskbar = root.join("TaskBar");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(programs.join("Capy")).unwrap();
        fs::create_dir_all(&taskbar).unwrap();
        let app = PathBuf::from("D:\\Apps\\Capy\\Capy.exe");
        let launcher = PathBuf::from("D:\\Tools\\capy-zh\\capy-zh.exe");
        let backup = root.join("data").join("shortcut-backup.json");

        let d_lnk = desktop.join("Capy.lnk");
        let s_lnk = programs.join("Capy").join("Capy.lnk");
        let t_lnk = taskbar.join("Capy.lnk");
        let other_lnk = desktop.join("Other.lnk");
        for p in [&d_lnk, &s_lnk, &t_lnk, &other_lnk] {
            fs::write(p, b"").unwrap();
        }
        let ops = MockOps::new();
        ops.put(&d_lnk, "D:\\Apps\\Capy\\Capy.exe");
        ops.put(&s_lnk, "d:/apps/capy/capy.exe");
        ops.put(&t_lnk, "\"D:\\Apps\\Capy\\Capy.exe\"");
        ops.put(&other_lnk, "C:\\Windows\\notepad.exe");

        let dirs = vec![desktop.clone(), programs.clone(), taskbar.clone()];
        let report = install_redirect(&ops, &dirs, &app, &launcher, &backup, &desktop, "run --hidden").unwrap();
        assert_eq!(report.scanned, 4);
        assert_eq!(report.redirected.len(), 3);
        assert!(report.created.is_none());
        for p in [&d_lnk, &s_lnk, &t_lnk] {
            let info = ops.get(p).unwrap();
            assert_eq!(info.target, launcher.to_string_lossy());
            assert_eq!(info.args, "run --hidden");
            assert_eq!(info.icon, "D:\\Apps\\Capy\\Capy.exe,0");
        }
        assert_eq!(ops.get(&other_lnk).unwrap().target, "C:\\Windows\\notepad.exe");
        let saved = backup_load(&backup);
        assert_eq!(saved.len(), 3);
        assert_eq!(saved[0].info.args, "--old");

        // Second install must not duplicate backup entries or re-redirect.
        let report2 = install_redirect(&ops, &dirs, &app, &launcher, &backup, &desktop, "run --hidden").unwrap();
        assert_eq!(report2.redirected.len(), 0);
        assert_eq!(backup_load(&backup).len(), 3);

        let restored = uninstall_redirect(&ops, &backup).unwrap();
        assert_eq!(restored.len(), 3);
        assert!(!backup.exists());
        assert_eq!(ops.get(&d_lnk).unwrap().target, "D:\\Apps\\Capy\\Capy.exe");
        assert_eq!(ops.get(&d_lnk).unwrap().args, "--old");
        assert_eq!(ops.get(&s_lnk).unwrap().target, "d:/apps/capy/capy.exe");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn install_creates_fallback_shortcut_when_none_found() {
        let root = temp_root("fallback");
        let desktop = root.join("Desktop");
        fs::create_dir_all(&desktop).unwrap();
        let app = PathBuf::from("D:\\Apps\\Capy\\Capy.exe");
        let launcher = PathBuf::from("D:\\Tools\\capy-zh.exe");
        let backup = root.join("backup.json");
        let ops = MockOps::new();
        let report = install_redirect(&ops, &[desktop.clone()], &app, &launcher, &backup, &desktop, "run --hidden").unwrap();
        assert!(report.redirected.is_empty());
        let created = report.created.unwrap();
        assert!(created.ends_with("Capy 中文版.lnk"));
        assert_eq!(ops.get(Path::new(&created)).unwrap().target, launcher.to_string_lossy());
        assert!(!backup.exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn autostart_install_and_uninstall() {
        let root = temp_root("autostart");
        let lnk = root.join("Startup").join("capy-zh.lnk");
        let app = PathBuf::from("D:\\Apps\\Capy\\Capy.exe");
        let launcher = PathBuf::from("D:\\Tools\\capy-zh.exe");
        let ops = MockOps::new();
        autostart_install(&ops, &lnk, &app, &launcher).unwrap();
        let info = ops.get(&lnk).unwrap();
        assert_eq!(info.target, launcher.to_string_lossy());
        assert_eq!(info.args, "run --hidden --force --autostart --app \"D:\\Apps\\Capy\\Capy.exe\"");
        assert_eq!(info.window_style, 7);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn args_with_app_appends_once() {
        let app = Path::new("D:\\02AgentSoft\\Capy\\Capy.exe");
        assert_eq!(
            args_with_app("run --hidden --force", app),
            "run --hidden --force --app \"D:\\02AgentSoft\\Capy\\Capy.exe\""
        );
        assert_eq!(args_with_app("", app), "--app \"D:\\02AgentSoft\\Capy\\Capy.exe\"");
        let once = args_with_app("run --hidden --force", app);
        assert_eq!(args_with_app(&once, app), once);
    }

    #[test]
    fn reinstall_refreshes_already_redirected_shortcut_args() {
        let root = temp_root("refresh");
        let desktop = root.join("Desktop");
        fs::create_dir_all(&desktop).unwrap();
        let app = PathBuf::from("D:\\Apps\\Capy\\Capy.exe");
        let launcher = PathBuf::from("D:\\Tools\\capy-zh\\capy-zh.exe");
        let backup = root.join("backup.json");
        let lnk = desktop.join("Capy.lnk");
        fs::write(&lnk, b"").unwrap();
        let ops = MockOps::new();
        ops.put(&lnk, "D:\\Apps\\Capy\\Capy.exe");
        let dirs = vec![desktop.clone()];
        install_redirect(&ops, &dirs, &app, &launcher, &backup, &desktop, "run --hidden --force").unwrap();
        assert_eq!(backup_load(&backup).len(), 1);
        assert_eq!(ops.get(&lnk).unwrap().args, "run --hidden --force");

        let new_args = args_with_app("run --hidden --force", &app);
        let report = install_redirect(&ops, &dirs, &app, &launcher, &backup, &desktop, &new_args).unwrap();
        assert_eq!(report.redirected.len(), 1);
        assert_eq!(ops.get(&lnk).unwrap().args, new_args);
        assert_eq!(backup_load(&backup).len(), 1);
        assert_eq!(backup_load(&backup)[0].info.target, "D:\\Apps\\Capy\\Capy.exe");

        let report2 = install_redirect(&ops, &dirs, &app, &launcher, &backup, &desktop, &new_args).unwrap();
        assert_eq!(report2.redirected.len(), 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn norm_path_normalizes_quotes_and_slashes() {
        assert_eq!(norm_path(" \"D:/Apps/Capy/Capy.exe\" "), "d:\\apps\\capy\\capy.exe");
        assert_eq!(norm_path("D:\\Apps\\Capy\\"), "d:\\apps\\capy");
    }

    #[test]
    fn resolve_norm_handles_verbatim_and_case_on_existing_path() {
        let root = temp_root("resolve");
        let exe = root.join("Capy.exe");
        fs::write(&exe, b"").unwrap();
        let plain = exe.to_string_lossy().into_owned();
        let verbatim = format!(r"\\?\{}", plain);
        assert_eq!(resolve_norm(&plain), resolve_norm(&verbatim));
        assert_eq!(resolve_norm(&plain.to_uppercase()), resolve_norm(&plain));
        assert_eq!(resolve_norm(&format!("\"{}\"", plain)), resolve_norm(&plain));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ps_shortcut_ops_roundtrip_and_redirect() {
        let root = temp_root("ps");
        let desktop = root.join("Desktop");
        fs::create_dir_all(&desktop).unwrap();
        let lnk = desktop.join("Capy 中文测试.lnk");
        let ops = PsShortcutOps;
        let app = PathBuf::from("C:\\Windows\\notepad.exe");
        let launcher = root.join("capy-zh.exe");
        let info = ShortcutInfo {
            target: app.to_string_lossy().into_owned(),
            args: "--old \"x\"".to_string(),
            icon: "C:\\Windows\\notepad.exe,0".to_string(),
            workdir: "C:\\Windows".to_string(),
            description: "原始描述".to_string(),
            window_style: 1,
        };
        ops.write(&lnk, &info).unwrap();
        let read = ops.read(&lnk).unwrap();
        assert_eq!(read.target, info.target);
        assert_eq!(read.args, info.args);
        assert_eq!(read.icon, info.icon);
        assert_eq!(read.workdir, info.workdir);
        assert_eq!(read.description, info.description);
        assert_eq!(read.window_style, 1);

        let backup = root.join("backup.json");
        let report = install_redirect(&ops, &[desktop.clone()], &app, &launcher, &backup, &desktop, "run --hidden").unwrap();
        assert_eq!(report.redirected.len(), 1);
        let redirected = ops.read(&lnk).unwrap();
        assert_eq!(redirected.target, launcher.to_string_lossy());
        assert_eq!(redirected.args, "run --hidden");
        assert_eq!(redirected.icon, "C:\\Windows\\notepad.exe,0");

        let restored = uninstall_redirect(&ops, &backup).unwrap();
        assert_eq!(restored.len(), 1);
        let back = ops.read(&lnk).unwrap();
        assert_eq!(back.target, info.target);
        assert_eq!(back.args, info.args);
        assert_eq!(back.description, info.description);
        let _ = fs::remove_dir_all(&root);
    }
}
