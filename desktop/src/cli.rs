#[derive(Debug, PartialEq, Clone)]
pub enum Command {
    Run(RunOpts),
    Dump(DumpOpts),
    Verify(VerifyOpts),
    Stop(StopOpts),
    Install(InstallOpts),
    Uninstall,
    Shortcut(ShortcutOpts),
    Autostart(AutostartOpts),
    Version,
    Help,
}

#[derive(Debug, PartialEq, Clone)]
pub struct RunOpts {
    pub app: Option<String>,
    pub port: u16,
    pub force: bool,
    pub idle: u64,
    pub poll_ms: u64,
    pub dict: Option<String>,
    pub rules: Option<String>,
    pub engine: Option<String>,
    pub user_data_dir: Option<String>,
    pub hidden: bool,
    pub no_launch: bool,
    pub autostart: bool,
    pub extra_args: Vec<String>,
}

impl Default for RunOpts {
    fn default() -> Self {
        RunOpts {
            app: None,
            port: 9229,
            force: false,
            idle: 15,
            poll_ms: 1500,
            dict: None,
            rules: None,
            engine: None,
            user_data_dir: None,
            hidden: false,
            no_launch: false,
            autostart: false,
            extra_args: Vec::new(),
        }
    }
}

#[derive(Debug, PartialEq, Clone, Default)]
pub struct DumpOpts {
    pub port: Option<u16>,
    pub out: Option<String>,
}

#[derive(Debug, PartialEq, Clone, Default)]
pub struct VerifyOpts {
    pub port: Option<u16>,
}

#[derive(Debug, PartialEq, Clone, Default)]
pub struct StopOpts {
    pub port: Option<u16>,
}

#[derive(Debug, PartialEq, Clone, Default)]
pub struct InstallOpts {
    pub app: Option<String>,
}

#[derive(Debug, PartialEq, Clone, Default)]
pub struct ShortcutOpts {
    pub app: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum AutostartAction {
    Install,
    Uninstall,
    Status,
}

#[derive(Debug, PartialEq, Clone)]
pub struct AutostartOpts {
    pub action: AutostartAction,
    pub app: Option<String>,
}

#[derive(Debug, PartialEq, Clone, Copy)]
enum Mode {
    Run,
    Dump,
    Verify,
    Stop,
    Install,
    Uninstall,
    Shortcut,
    Autostart,
    Version,
    Help,
}

pub fn parse(args: &[String]) -> Result<Command, String> {
    let mut mode = Mode::Run;
    let mut mode_set = false;
    let mut autostart_action: Option<AutostartAction> = None;
    let mut run = RunOpts::default();
    let mut dump = DumpOpts::default();
    let mut verify = VerifyOpts::default();
    let mut stop = StopOpts::default();
    let mut install = InstallOpts::default();
    let mut shortcut = ShortcutOpts::default();
    let mut app: Option<String> = None;
    let mut i = 0;

    let set_mode = |mode: &mut Mode, mode_set: &mut bool, m: Mode| -> Result<(), String> {
        if *mode_set && *mode != m {
            return Err("只能指定一个子命令".to_string());
        }
        *mode = m;
        *mode_set = true;
        Ok(())
    };

    while i < args.len() {
        let arg = &args[i];
        if arg == "--" {
            run.extra_args.extend(args[i + 1..].iter().cloned());
            break;
        }
        if !arg.starts_with('-') {
            match arg.as_str() {
                "run" => set_mode(&mut mode, &mut mode_set, Mode::Run)?,
                "dump" => set_mode(&mut mode, &mut mode_set, Mode::Dump)?,
                "verify" => set_mode(&mut mode, &mut mode_set, Mode::Verify)?,
                "stop" => set_mode(&mut mode, &mut mode_set, Mode::Stop)?,
                "install" => set_mode(&mut mode, &mut mode_set, Mode::Install)?,
                "uninstall" => set_mode(&mut mode, &mut mode_set, Mode::Uninstall)?,
                "shortcut" => set_mode(&mut mode, &mut mode_set, Mode::Shortcut)?,
                "autostart" => {
                    set_mode(&mut mode, &mut mode_set, Mode::Autostart)?;
                    if let Some(next) = args.get(i + 1) {
                        if !next.starts_with('-') {
                            autostart_action = Some(match next.as_str() {
                                "install" => AutostartAction::Install,
                                "uninstall" => AutostartAction::Uninstall,
                                "status" => AutostartAction::Status,
                                other => return Err(format!("未知 autostart 操作: {}", other)),
                            });
                            i += 1;
                        }
                    }
                }
                "version" => set_mode(&mut mode, &mut mode_set, Mode::Version)?,
                "help" => set_mode(&mut mode, &mut mode_set, Mode::Help)?,
                other => return Err(format!("未知子命令: {}", other)),
            }
            i += 1;
            continue;
        }

        let (name, inline_val) = match arg.split_once('=') {
            Some((n, v)) => (n, Some(v.to_string())),
            None => (arg.as_str(), None),
        };
        let take_val = |i: &mut usize| -> Result<String, String> {
            if let Some(v) = inline_val.clone() {
                return Ok(v);
            }
            *i += 1;
            args.get(*i).cloned().ok_or_else(|| format!("{} 缺少参数值", name))
        };

        match name {
            "-h" | "--help" => set_mode(&mut mode, &mut mode_set, Mode::Help)?,
            "-V" | "--version" => set_mode(&mut mode, &mut mode_set, Mode::Version)?,
            "--dump" => set_mode(&mut mode, &mut mode_set, Mode::Dump)?,
            "--verify" => set_mode(&mut mode, &mut mode_set, Mode::Verify)?,
            "--stop" => set_mode(&mut mode, &mut mode_set, Mode::Stop)?,
            "--app" => app = Some(take_val(&mut i)?),
            "--port" => {
                let v = take_val(&mut i)?;
                let p: u16 = v.parse().map_err(|_| format!("端口无效: {}", v))?;
                if p == 0 {
                    return Err("端口不能为 0".to_string());
                }
                run.port = p;
                dump.port = Some(p);
                verify.port = Some(p);
                stop.port = Some(p);
            }
            "--idle" => {
                let v = take_val(&mut i)?;
                run.idle = v.parse().map_err(|_| format!("--idle 需要秒数: {}", v))?;
                if run.idle == 0 {
                    return Err("--idle 必须大于 0".to_string());
                }
            }
            "--poll-ms" => {
                let v = take_val(&mut i)?;
                run.poll_ms = v.parse().map_err(|_| format!("--poll-ms 需要毫秒数: {}", v))?;
                if run.poll_ms < 100 {
                    return Err("--poll-ms 不能小于 100".to_string());
                }
            }
            "--dict" => run.dict = Some(take_val(&mut i)?),
            "--rules" => run.rules = Some(take_val(&mut i)?),
            "--engine" => run.engine = Some(take_val(&mut i)?),
            "--user-data-dir" => run.user_data_dir = Some(take_val(&mut i)?),
            "--out" => dump.out = Some(take_val(&mut i)?),
            "--name" => shortcut.name = Some(take_val(&mut i)?),
            "--force" => run.force = true,
            "--hidden" => run.hidden = true,
            "--no-launch" => run.no_launch = true,
            "--autostart" => run.autostart = true,
            other => return Err(format!("未知参数: {}", other)),
        }
        i += 1;
    }

    Ok(match mode {
        Mode::Run => {
            run.app = app;
            Command::Run(run)
        }
        Mode::Dump => Command::Dump(dump),
        Mode::Verify => Command::Verify(verify),
        Mode::Stop => Command::Stop(stop),
        Mode::Install => {
            install.app = app;
            Command::Install(install)
        }
        Mode::Uninstall => Command::Uninstall,
        Mode::Shortcut => {
            shortcut.app = app;
            Command::Shortcut(shortcut)
        }
        Mode::Autostart => Command::Autostart(AutostartOpts {
            action: autostart_action.unwrap_or(AutostartAction::Install),
            app,
        }),
        Mode::Version => Command::Version,
        Mode::Help => Command::Help,
    })
}

pub fn help_text() -> &'static str {
    "capy-zh — Capy 桌面端简体中文补丁（启动器 + CDP 注入器，零第三方依赖）

用法:
  capy-zh [run] [选项]            启动 Capy 并注入中文（默认命令）
  capy-zh --dump [--out 文件]     导出当前页面未翻译的英文串
  capy-zh --verify                检查注入是否生效
  capy-zh --stop                  停止注入器并恢复英文界面
  capy-zh install [--app 路径]    把桌面/开始菜单/任务栏的 Capy 快捷方式重定向到启动器（备份原目标）
  capy-zh uninstall               还原快捷方式、移除自启并停止注入器
  capy-zh shortcut [--name 名称]  另建“Capy 中文版”桌面快捷方式
  capy-zh autostart [install|uninstall|status]  登录自启（启动文件夹快捷方式）
  capy-zh --version | --help

run 选项:
  --app <Capy.exe>        指定 Capy 安装路径（默认自动探测）
  --port <端口>           起始调试端口（默认 9229，自动找空闲端口）
  --force                 已有 Capy 在运行且无调试端口时直接关闭并重启
  --idle <秒>             Capy 不可达多少秒后退出（默认 15）
  --poll-ms <毫秒>        轮询间隔（默认 1500）
  --dict <文件>           外部词典 JSON（热重载）
  --rules <文件>          外部规则 JSON（热重载）
  --engine <文件>         外部翻译引擎 JS（热重载）
  --user-data-dir <目录>  传给 Capy 的 --user-data-dir（测试用）
  --hidden                隐藏控制台窗口（快捷方式使用）
  --no-launch             不启动 Capy，只接管已开启的调试端口
  --autostart             登录自启模式（与 run 相同）
  -- <参数...>            其余参数原样传给 Capy

安全: 调试端口只绑定 127.0.0.1，但 CDP 无认证，运行期间本机任意程序都可操作页面。
"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(args: &[&str]) -> Result<Command, String> {
        let v: Vec<String> = args.iter().map(|s| s.to_string()).collect();
        parse(&v)
    }

    #[test]
    fn empty_args_is_run_defaults() {
        assert_eq!(p(&[]).unwrap(), Command::Run(RunOpts::default()));
    }

    #[test]
    fn parses_run_options() {
        let c = p(&[
            "run",
            "--app",
            "D:\\Capy\\Capy.exe",
            "--port=9240",
            "--force",
            "--idle",
            "12",
            "--poll-ms",
            "500",
            "--dict",
            "d.json",
            "--rules",
            "r.json",
            "--engine",
            "e.js",
            "--user-data-dir",
            "C:\\tmp\\ud",
            "--hidden",
            "--",
            "--foo",
            "bar",
        ])
        .unwrap();
        match c {
            Command::Run(o) => {
                assert_eq!(o.app.as_deref(), Some("D:\\Capy\\Capy.exe"));
                assert_eq!(o.port, 9240);
                assert!(o.force);
                assert_eq!(o.idle, 12);
                assert_eq!(o.poll_ms, 500);
                assert_eq!(o.dict.as_deref(), Some("d.json"));
                assert_eq!(o.rules.as_deref(), Some("r.json"));
                assert_eq!(o.engine.as_deref(), Some("e.js"));
                assert_eq!(o.user_data_dir.as_deref(), Some("C:\\tmp\\ud"));
                assert!(o.hidden);
                assert_eq!(o.extra_args, vec!["--foo".to_string(), "bar".to_string()]);
            }
            other => panic!("unexpected {:?}", other),
        }
    }

    #[test]
    fn parses_flag_subcommands() {
        assert_eq!(p(&["--dump"]).unwrap(), Command::Dump(DumpOpts::default()));
        assert_eq!(
            p(&["--dump", "--out", "x.json", "--port", "9230"]).unwrap(),
            Command::Dump(DumpOpts {
                port: Some(9230),
                out: Some("x.json".to_string())
            })
        );
        assert_eq!(p(&["--verify", "--port=9231"]).unwrap(), Command::Verify(VerifyOpts { port: Some(9231) }));
        assert_eq!(p(&["--stop"]).unwrap(), Command::Stop(StopOpts::default()));
        assert_eq!(p(&["dump"]).unwrap(), Command::Dump(DumpOpts::default()));
    }

    #[test]
    fn parses_management_subcommands() {
        assert_eq!(
            p(&["install", "--app", "C:\\Capy.exe"]).unwrap(),
            Command::Install(InstallOpts {
                app: Some("C:\\Capy.exe".to_string())
            })
        );
        assert_eq!(p(&["uninstall"]).unwrap(), Command::Uninstall);
        assert_eq!(
            p(&["shortcut", "--name", "Capy 中文"]).unwrap(),
            Command::Shortcut(ShortcutOpts {
                app: None,
                name: Some("Capy 中文".to_string())
            })
        );
        assert_eq!(
            p(&["autostart"]).unwrap(),
            Command::Autostart(AutostartOpts {
                action: AutostartAction::Install,
                app: None
            })
        );
        assert_eq!(
            p(&["autostart", "uninstall"]).unwrap(),
            Command::Autostart(AutostartOpts {
                action: AutostartAction::Uninstall,
                app: None
            })
        );
        assert_eq!(
            p(&["autostart", "status"]).unwrap(),
            Command::Autostart(AutostartOpts {
                action: AutostartAction::Status,
                app: None
            })
        );
        assert_eq!(p(&["--version"]).unwrap(), Command::Version);
        assert_eq!(p(&["--help"]).unwrap(), Command::Help);
    }

    #[test]
    fn rejects_bad_args() {
        assert!(p(&["--port", "abc"]).is_err());
        assert!(p(&["--port", "0"]).is_err());
        assert!(p(&["--idle", "0"]).is_err());
        assert!(p(&["--poll-ms", "10"]).is_err());
        assert!(p(&["--nope"]).is_err());
        assert!(p(&["frobnicate"]).is_err());
        assert!(p(&["--dump", "--verify"]).is_err());
        assert!(p(&["autostart", "bogus"]).is_err());
        assert!(p(&["--app"]).is_err());
    }
}
