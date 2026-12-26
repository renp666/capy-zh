use std::io::{self, BufRead, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use capy_zh::cli::{self, AutostartAction, Command, RunOpts};
use capy_zh::injector::{self, InjectorConfig};
use capy_zh::pack::{self, PackSource};
use capy_zh::shortcuts::{self, PsShortcutOps};
use capy_zh::util::{data_dir, sleep_ms, Logger};
use capy_zh::{app, win};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cmd = match cli::parse(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("参数错误: {}\n\n{}", e, cli::help_text());
            return ExitCode::from(2);
        }
    };
    let hidden = args.iter().any(|a| a == "--hidden");
    match run_command(cmd) {
        Ok(code) => ExitCode::from(code),
        Err(e) => {
            eprintln!("错误: {}", e);
            if hidden {
                win::message_box("capy-zh", &format!("启动失败：{}", e));
            }
            ExitCode::from(1)
        }
    }
}

fn run_command(cmd: Command) -> Result<u8, String> {
    match cmd {
        Command::Version => {
            match pack::PackSource::Embedded.load() {
                Ok(p) => println!(
                    "capy-zh {} (pack {}，{} 条词条 / {} 条规则)",
                    VERSION, pack::PACK_KIND, p.dict_entries, p.rules_count
                ),
                Err(_) => println!("capy-zh {} (pack {})", VERSION, pack::PACK_KIND),
            }
            Ok(0)
        }
        Command::Help => {
            print!("{}", cli::help_text());
            Ok(0)
        }
        Command::Run(opts) => cmd_run(opts),
        Command::Dump(opts) => cmd_dump(opts),
        Command::Verify(opts) => cmd_verify(opts),
        Command::Stop(opts) => cmd_stop(opts),
        Command::Install(opts) => cmd_install(opts),
        Command::Uninstall => cmd_uninstall(),
        Command::Shortcut(opts) => cmd_shortcut(opts),
        Command::Autostart(opts) => cmd_autostart(opts),
    }
}

fn resolve_app(explicit: Option<&str>) -> Result<PathBuf, String> {
    match app::find_capy_app(explicit.map(Path::new)) {
        Some(p) => Ok(p),
        None => Err(match explicit {
            Some(e) => format!(
                "找不到指定的 Capy: {}。请确认路径指向 Capy.exe，或重新运行 install.ps1 -App \"D:\\路径\\Capy.exe\"",
                e
            ),
            None => "找不到 Capy 安装路径。请用 --app 指定 Capy.exe 的完整路径，或重新运行 install.ps1（可加 -App \"D:\\路径\\Capy.exe\"）指定路径".to_string(),
        }),
    }
}

fn resolve_port(opt: Option<u16>) -> u16 {
    if let Some(p) = opt {
        return p;
    }
    if let Some(st) = injector::read_state(&data_dir().join("state.json")) {
        return st.port;
    }
    9229
}

fn cmd_run(opts: RunOpts) -> Result<u8, String> {
    if opts.hidden {
        win::hide_console();
    }
    win::install_ctrl_handler();
    let data = data_dir();
    let log_path = data.join("logs").join("capy-zh.log");
    let state_path = data.join("state.json");
    let logger = Logger::new(Some(log_path.clone()), !opts.hidden);

    let mut port = opts.port;
    let mut app_pid: Option<u32> = None;
    let mut launched_child: Option<std::process::Child> = None;

    if opts.no_launch {
        logger.log(&format!("capy-zh {} run --no-launch: port={}", VERSION, port));
        if !app::is_cdp_port(port) {
            return Err(format!("127.0.0.1:{} 上没有可用的 CDP 端点", port));
        }
    } else {
        let app_path = resolve_app(opts.app.as_deref())?;
        let app_name = app_path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "Capy.exe".to_string());
        logger.log(&format!(
            "capy-zh {} run: app={} port_start={}",
            VERSION,
            app_path.display(),
            opts.port
        ));

        if let Some(existing) = app::detect_running_cdp_port(&app_name) {
            logger.log(&format!(
                "检测到已运行的 {} 已开启调试端口 {}，直接接管",
                app_name, existing
            ));
            port = existing;
        } else {
            let pids = app::running_pids_by_name(&app_name);
            if !pids.is_empty() {
                let confirmed = if opts.force {
                    true
                } else if io::stdin().is_terminal() {
                    print!(
                        "{} 正在运行但未开启调试端口。需要关闭后重新以调试模式启动，是否继续？[y/N] ",
                        app_name
                    );
                    let _ = io::stdout().flush();
                    let mut line = String::new();
                    let _ = io::stdin().lock().read_line(&mut line);
                    matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes")
                } else {
                    false
                };
                if !confirmed {
                    return Err(format!(
                        "{} 正在运行但未开启调试端口；请先退出 Capy，或加 --force 自动关闭后重启",
                        app_name
                    ));
                }
                logger.log(&format!("正在关闭正在运行的 {} ...", app_name));
                app::close_capy(&app_name)?;
                sleep_ms(500);
            }
            let free = app::find_free_port(port, 50).ok_or_else(|| format!("从 {} 起找不到空闲调试端口", port))?;
            if free != port {
                logger.log(&format!("端口 {} 被占用，改用 {}", port, free));
            }
            port = free;
            let mut extra: Vec<String> = Vec::new();
            if let Some(ud) = &opts.user_data_dir {
                extra.push(format!("--user-data-dir={}", ud));
            }
            extra.extend(opts.extra_args.iter().cloned());
            logger.log(&format!("启动 {}（调试端口 {}，仅 127.0.0.1）", app_path.display(), port));
            let child = app::launch_capy(&app_path, port, &extra)?;
            app_pid = Some(child.id());
            launched_child = Some(child);
            if !app::wait_cdp_ready(port, Duration::from_secs(30)) {
                return Err(format!("等待调试端口 {} 超时；Capy 可能未启动或已退出", port));
            }
            if let Some(owner) = app::port_owner(port) {
                let owner_name = app::list_processes()
                    .into_iter()
                    .find(|(pid, _)| *pid == owner)
                    .map(|(_, n)| n)
                    .unwrap_or_default();
                if !owner_name.eq_ignore_ascii_case(&app_name) {
                    return Err(format!("端口 {} 被 {} (pid {}) 占用，拒绝注入", port, owner_name, owner));
                }
                logger.log(&format!("调试端口 {} 已就绪，归属 {} (pid {})", port, owner_name, owner));
            } else {
                logger.log(&format!("调试端口 {} 已就绪（未能读取端口归属，继续）", port));
            }
        }
    }

    let source = PackSource::resolve(
        opts.engine.as_deref().map(Path::new),
        opts.dict.as_deref().map(Path::new),
        opts.rules.as_deref().map(Path::new),
    );
    let stop = Arc::new(AtomicBool::new(false));
    let stop_watch = stop.clone();
    std::thread::spawn(move || {
        while !stop_watch.load(Ordering::Relaxed) {
            if win::STOP.load(Ordering::Relaxed) {
                stop_watch.store(true, Ordering::Relaxed);
                break;
            }
            sleep_ms(100);
        }
    });
    if let Some(mut child) = launched_child {
        let stop_child = stop.clone();
        std::thread::spawn(move || loop {
            match child.try_wait() {
                Ok(Some(_)) => {
                    sleep_ms(800);
                    if !app::is_cdp_port(port) {
                        stop_child.store(true, Ordering::Relaxed);
                    }
                    break;
                }
                Ok(None) => sleep_ms(300),
                Err(_) => break,
            }
        });
    }

    let cfg = InjectorConfig {
        port,
        idle_secs: opts.idle,
        poll_ms: opts.poll_ms,
        source,
        log_path: Some(log_path),
        state_path: Some(state_path),
        app_pid,
        max_iterations: None,
        stop,
        echo: !opts.hidden,
    };
    let outcome = injector::run_injector(&cfg)?;
    logger.log(&format!(
        "结束: {}（迭代 {}，累计注入 {} 个目标，热重载 {} 次）",
        outcome.reason, outcome.iterations, outcome.attached_total, outcome.reloads
    ));
    Ok(0)
}

fn cmd_dump(opts: cli::DumpOpts) -> Result<u8, String> {
    let port = resolve_port(opts.port);
    let out = opts
        .out
        .map(PathBuf::from)
        .unwrap_or_else(|| data_dir().join("dom-strings.json"));
    let logger = Logger::new(None, false);
    let res = injector::dump_once(port, &out, &logger)?;
    println!("已导出 {} 条未翻译英文串（{} 个页面）-> {}", res.total, res.pages, res.out_path);
    for (s, c) in res.rows.iter().take(20) {
        println!("  {:>4}  {}", c, s);
    }
    if res.total > 20 {
        println!("  ... 其余 {} 条见文件", res.total - 20);
    }
    Ok(0)
}

fn cmd_verify(opts: cli::VerifyOpts) -> Result<u8, String> {
    let port = resolve_port(opts.port);
    let rows = injector::verify_once(port)?;
    if rows.is_empty() {
        println!("没有找到页面（端口 {}）", port);
        return Ok(1);
    }
    let mut any_ok = false;
    for r in &rows {
        if r.ok {
            any_ok = true;
            println!(
                "[OK] {}  词典 {} 条 / 规则 {} 条 / 版本 {} / 统计 {}",
                r.url, r.dict, r.rules, r.version, r.stats
            );
            if !r.errors.is_empty() {
                println!("     引擎错误: {:?}", r.errors);
            }
            let sample: String = r.sample.chars().take(120).collect();
            println!("     页面文本: {}", sample.replace('\n', " "));
        } else {
            println!(
                "[--] {}  {}",
                r.url,
                r.error.clone().unwrap_or_else(|| "未检测到注入".to_string())
            );
        }
    }
    println!(
        "自检结果: {} 个页面，{} 个已注入（端口 {}）",
        rows.len(),
        rows.iter().filter(|r| r.ok).count(),
        port
    );
    Ok(if any_ok { 0 } else { 1 })
}

fn cmd_stop(opts: cli::StopOpts) -> Result<u8, String> {
    let state_path = data_dir().join("state.json");
    let logger = Logger::new(None, true);
    let res = injector::stop_running(&state_path, opts.port, &logger);
    if res.injector_stopped {
        println!("已停止注入器");
    } else {
        println!("没有正在运行的注入器");
    }
    if res.restored_pages > 0 {
        println!("已恢复 {} 个页面的英文界面", res.restored_pages);
    } else if let Some(p) = res.port {
        println!("未能恢复页面（端口 {} 不可达或页面未注入）", p);
    }
    Ok(0)
}

fn cmd_install(opts: cli::InstallOpts) -> Result<u8, String> {
    let app = resolve_app(opts.app.as_deref())?;
    let cfg = app::config_path();
    app::save_config_app(&cfg, &app)?;
    println!("已保存 Capy 路径到：{}", cfg.display());
    let launcher = std::env::current_exe().map_err(|e| format!("无法获取启动器路径: {}", e))?;
    let backup = data_dir().join("shortcut-backup.json");
    let dirs = shortcuts::shortcut_dirs();
    let ops = PsShortcutOps;
    let args = shortcuts::args_with_app("run --hidden --force", &app);
    let report = shortcuts::install_redirect(
        &ops,
        &dirs,
        &app,
        &launcher,
        &backup,
        &shortcuts::desktop_dir(),
        &args,
    )?;
    println!("扫描 {} 个快捷方式，重定向 {} 个：", report.scanned, report.redirected.len());
    for p in &report.redirected {
        println!("  {}", p);
    }
    if let Some(c) = &report.created {
        println!("未找到指向 Capy 的快捷方式，已新建：{}", c);
    }
    if !report.redirected.is_empty() {
        println!("原目标已备份到：{}", report.backup_path);
    }
    println!("以后双击这些快捷方式会经 capy-zh 启动 Capy 并注入中文；运行 capy-zh uninstall 可还原。");
    Ok(0)
}

fn cmd_uninstall() -> Result<u8, String> {
    let backup = data_dir().join("shortcut-backup.json");
    let ops = PsShortcutOps;
    let restored = shortcuts::uninstall_redirect(&ops, &backup)?;
    println!("已还原 {} 个快捷方式", restored.len());
    for p in &restored {
        println!("  {}", p);
    }
    let removed = shortcuts::autostart_uninstall(&shortcuts::autostart_lnk_path())?;
    if removed {
        println!("已移除登录自启");
    }
    let cfg = app::config_path();
    if cfg.exists() {
        std::fs::remove_file(&cfg).map_err(|e| format!("删除配置 {} 失败: {}", cfg.display(), e))?;
        println!("已删除配置：{}", cfg.display());
    }
    let state_path = data_dir().join("state.json");
    let logger = Logger::new(None, false);
    let res = injector::stop_running(&state_path, None, &logger);
    if res.injector_stopped {
        println!("已停止注入器");
    }
    if res.restored_pages > 0 {
        println!("已恢复 {} 个页面的英文界面", res.restored_pages);
    }
    Ok(0)
}

fn cmd_shortcut(opts: cli::ShortcutOpts) -> Result<u8, String> {
    let app = resolve_app(opts.app.as_deref())?;
    let launcher = std::env::current_exe().map_err(|e| format!("无法获取启动器路径: {}", e))?;
    let name = opts.name.unwrap_or_else(|| "Capy 中文版".to_string());
    let lnk = shortcuts::desktop_dir().join(format!("{}.lnk", name));
    let ops = PsShortcutOps;
    let args = shortcuts::args_with_app("run --hidden --force", &app);
    shortcuts::create_shortcut(&ops, &lnk, &app, &launcher, &args, "启动 Capy 中文版（capy-zh）")?;
    println!("已创建快捷方式：{}", lnk.display());
    println!("双击即可经 capy-zh 启动 Capy 并注入中文。");
    Ok(0)
}

fn cmd_autostart(opts: cli::AutostartOpts) -> Result<u8, String> {
    let lnk = shortcuts::autostart_lnk_path();
    match opts.action {
        AutostartAction::Install => {
            let app = resolve_app(opts.app.as_deref())?;
            let launcher = std::env::current_exe().map_err(|e| format!("无法获取启动器路径: {}", e))?;
            let ops = PsShortcutOps;
            shortcuts::autostart_install(&ops, &lnk, &app, &launcher)?;
            println!("已安装登录自启：{}", lnk.display());
            println!("下次登录 Windows 时会自动启动 Capy 中文版；运行 capy-zh autostart uninstall 可移除。");
            Ok(0)
        }
        AutostartAction::Uninstall => {
            let removed = shortcuts::autostart_uninstall(&lnk)?;
            if removed {
                println!("已移除登录自启：{}", lnk.display());
            } else {
                println!("未安装登录自启");
            }
            Ok(0)
        }
        AutostartAction::Status => {
            if lnk.exists() {
                println!("已安装登录自启：{}", lnk.display());
            } else {
                println!("未安装登录自启");
            }
            Ok(0)
        }
    }
}
