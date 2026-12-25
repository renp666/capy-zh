use std::fs;
use std::path::{Path, PathBuf};

use crate::json::{self, Json};
use crate::util::{file_sig, hex, js_literal, sha1};

pub const EMBEDDED_ENGINE: &str = include_str!(concat!(env!("OUT_DIR"), "/engine.js"));
pub const EMBEDDED_DICT: &str = include_str!(concat!(env!("OUT_DIR"), "/dict.json"));
pub const EMBEDDED_RULES: &str = include_str!(concat!(env!("OUT_DIR"), "/rules.json"));
pub const PACK_KIND: &str = env!("CAPY_ZH_PACK_KIND");

#[derive(Debug, Clone)]
pub struct Pack {
    pub preload: String,
    pub reload_expr: String,
    pub dict_entries: usize,
    pub rules_count: usize,
    pub version: String,
    pub schema: &'static str,
    pub flat_dict_js: String,
    pub rules_js: String,
    pub full_js: Option<String>,
}

fn rules_from_json(value: &Json, out: &mut Vec<(String, String)>) -> Result<(), String> {
    let arr = value.as_arr().ok_or_else(|| "规则必须是 JSON 数组".to_string())?;
    for (i, item) in arr.iter().enumerate() {
        let pair = if let Some(a) = item.as_arr() {
            if a.len() < 2 {
                return Err(format!("规则 #{} 需要 [regex, template] 两项", i));
            }
            (a[0].as_str(), a[1].as_str())
        } else if let Some(o) = item.as_obj() {
            (o.iter().find(|(k, _)| k == "re").and_then(|(_, v)| v.as_str()), o.iter().find(|(k, _)| k == "to").and_then(|(_, v)| v.as_str()))
        } else {
            return Err(format!("规则 #{} 格式无效", i));
        };
        match pair {
            (Some(re), Some(to)) => out.push((re.to_string(), to.to_string())),
            _ => return Err(format!("规则 #{} 缺少字符串 re/to", i)),
        }
    }
    Ok(())
}

pub fn build_pack(engine: &str, dict_text: &str, rules_text: &str) -> Result<Pack, String> {
    let dict = json::parse(dict_text).map_err(|e| format!("词典 JSON 解析失败: {}", e))?;
    let obj = dict.as_obj().ok_or_else(|| "词典必须是 JSON 对象".to_string())?;

    let exact = obj.iter().find(|(k, _)| k == "exact").and_then(|(_, v)| v.as_obj());
    let mut rules: Vec<(String, String)> = Vec::new();
    let (flat_pairs, full_js, schema): (Vec<(String, Json)>, Option<String>, &'static str) = if let Some(exact) = exact {
        if let Some((_, patterns)) = obj.iter().find(|(k, _)| k == "patterns") {
            if !patterns.is_null() {
                rules_from_json(patterns, &mut rules)?;
            }
        }
        (
            exact.clone(),
            Some(
                dict_text
                    .trim()
                    .replace('\u{2028}', "\\u2028")
                    .replace('\u{2029}', "\\u2029"),
            ),
            "full",
        )
    } else {
        (obj.clone(), None, "flat")
    };

    let rules_trim = rules_text.trim();
    if !rules_trim.is_empty() {
        let rv = json::parse(rules_trim).map_err(|e| format!("规则 JSON 解析失败: {}", e))?;
        if !rv.as_arr().map(|a| a.is_empty()).unwrap_or(false) {
            rules_from_json(&rv, &mut rules)?;
        }
    }

    for (k, v) in &flat_pairs {
        if !v.is_null() && v.as_str().is_none() {
            return Err(format!("词典条目 \"{}\" 的值必须是字符串", k));
        }
    }

    let flat_json = Json::Obj(flat_pairs.clone()).stringify();
    let rules_json = Json::Arr(
        rules
            .iter()
            .map(|(re, to)| Json::Arr(vec![Json::Str(re.clone()), Json::Str(to.clone())]))
            .collect(),
    )
    .stringify();

    let mut seed = String::new();
    seed.push_str(&flat_json);
    seed.push_str(&rules_json);
    seed.push_str(engine);
    let version = hex(&sha1(seed.as_bytes()))[..16].to_string();

    let mut preload = String::new();
    preload.push_str("window.__APP_ZH_DICT = ");
    preload.push_str(&flat_json);
    preload.push_str(";\nwindow.__APP_ZH_RULES = ");
    preload.push_str(&rules_json);
    preload.push_str(";\nwindow.__CAPY_ZH_DICT = window.__APP_ZH_DICT;\nwindow.__CAPY_ZH_VER = ");
    preload.push_str(&js_literal(&version));
    preload.push_str(";\n");
    if let Some(full) = &full_js {
        preload.push_str("window.__CAPY_ZH_FULL = ");
        preload.push_str(full);
        preload.push_str(";\n");
    }
    preload.push_str(engine);
    if !preload.ends_with('\n') {
        preload.push('\n');
    }

    let full_expr = full_js.clone().unwrap_or_else(|| "null".to_string());
    let reload_expr = format!(
        "(() => {{ const d = {flat}; const r = {rules}; const full = {full}; try {{ if (window.__appZh && typeof window.__appZh.reload === \"function\") {{ const res = full ? window.__appZh.reload(full) : window.__appZh.reload(d, r); return JSON.stringify(res === undefined ? {{ok:true}} : res); }} }} catch (e) {{ return \"reload-error:\" + e; }} return \"no-reload\"; }})()",
        flat = flat_json,
        rules = rules_json,
        full = full_expr
    );

    Ok(Pack {
        preload,
        reload_expr,
        dict_entries: flat_pairs.len(),
        rules_count: rules.len(),
        version,
        schema,
        flat_dict_js: flat_json,
        rules_js: rules_json,
        full_js,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub enum PackSource {
    Embedded,
    Files {
        engine: Option<PathBuf>,
        dict: Option<PathBuf>,
        rules: Option<PathBuf>,
    },
}

impl PackSource {
    pub fn resolve(engine: Option<&Path>, dict: Option<&Path>, rules: Option<&Path>) -> PackSource {
        if engine.is_some() || dict.is_some() || rules.is_some() {
            return PackSource::Files {
                engine: engine.map(|p| p.to_path_buf()),
                dict: dict.map(|p| p.to_path_buf()),
                rules: rules.map(|p| p.to_path_buf()),
            };
        }
        let mut roots: Vec<PathBuf> = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                roots.push(dir.to_path_buf());
                let mut cur = dir.parent();
                for _ in 0..3 {
                    if let Some(p) = cur {
                        roots.push(p.to_path_buf());
                        cur = p.parent();
                    }
                }
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            roots.push(cwd.clone());
            if let Some(p) = cwd.parent() {
                roots.push(p.to_path_buf());
            }
        }
        for root in roots {
            let e = root.join("core").join("translator.js");
            let d = root.join("dict").join("zh-CN.json");
            let r = root.join("dict").join("rules.json");
            if e.is_file() || d.is_file() {
                return PackSource::Files {
                    engine: if e.is_file() { Some(e) } else { None },
                    dict: if d.is_file() { Some(d) } else { None },
                    rules: if r.is_file() { Some(r) } else { None },
                };
            }
        }
        PackSource::Embedded
    }

    pub fn describe(&self) -> String {
        match self {
            PackSource::Embedded => format!("内嵌资源 ({})", PACK_KIND),
            PackSource::Files { engine, dict, rules } => {
                let mut parts = Vec::new();
                parts.push(match engine {
                    Some(p) => format!("引擎={}", p.display()),
                    None => "引擎=内嵌".to_string(),
                });
                parts.push(match dict {
                    Some(p) => format!("词典={}", p.display()),
                    None => "词典=内嵌".to_string(),
                });
                parts.push(match rules {
                    Some(p) => format!("规则={}", p.display()),
                    None => "规则=内嵌/空".to_string(),
                });
                format!("外部文件（热重载）: {}", parts.join("，"))
            }
        }
    }

    pub fn signature(&self) -> String {
        match self {
            PackSource::Embedded => "embedded".to_string(),
            PackSource::Files { engine, dict, rules } => {
                let sig = |p: &Option<PathBuf>| match p {
                    Some(p) => file_sig(p),
                    None => "embedded".to_string(),
                };
                format!("{}|{}|{}", sig(engine), sig(dict), sig(rules))
            }
        }
    }

    pub fn load(&self) -> Result<Pack, String> {
        match self {
            PackSource::Embedded => build_pack(EMBEDDED_ENGINE, EMBEDDED_DICT, EMBEDDED_RULES),
            PackSource::Files { engine, dict, rules } => {
                let engine_text = match engine {
                    Some(p) => fs::read_to_string(p).map_err(|e| format!("读取引擎 {} 失败: {}", p.display(), e))?,
                    None => EMBEDDED_ENGINE.to_string(),
                };
                let dict_text = match dict {
                    Some(p) => fs::read_to_string(p).map_err(|e| format!("读取词典 {} 失败: {}", p.display(), e))?,
                    None => EMBEDDED_DICT.to_string(),
                };
                let rules_text = match rules {
                    Some(p) => fs::read_to_string(p).map_err(|e| format!("读取规则 {} 失败: {}", p.display(), e))?,
                    None => {
                        if engine.is_some() {
                            "[]".to_string()
                        } else {
                            EMBEDDED_RULES.to_string()
                        }
                    }
                };
                build_pack(&engine_text, &dict_text, &rules_text)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGINE: &str = "window.__engineLoaded = true;";

    #[test]
    fn builds_flat_pack() {
        let p = build_pack(ENGINE, r#"{"Settings":"设置","Save":"保存"}"#, r#"[["^(\\d+) files?$","$1 个文件"]]"#).unwrap();
        assert_eq!(p.schema, "flat");
        assert_eq!(p.dict_entries, 2);
        assert_eq!(p.rules_count, 1);
        assert!(p.preload.contains("window.__APP_ZH_DICT = {\"Settings\":\"设置\",\"Save\":\"保存\"};"));
        assert!(p.preload.contains("window.__APP_ZH_RULES = [[\"^(\\\\d+) files?$\",\"$1 个文件\"]];"));
        assert!(p.preload.contains("window.__CAPY_ZH_DICT = window.__APP_ZH_DICT;"));
        assert!(p.preload.contains(ENGINE));
        assert!(p.preload.ends_with('\n'));
        assert!(!p.preload.contains("__CAPY_ZH_FULL"));
        assert!(p.reload_expr.contains("window.__appZh.reload(d, r)"));
        assert!(p.reload_expr.contains("const full = null"));
    }

    #[test]
    fn builds_full_schema_pack() {
        let dict = r#"{"version":"2026.12.25","exact":{"New thread":"新建线程"},"patterns":[{"re":"^(\\d+) threads?$","to":"$1 个线程"}],"glossary":{"Thread":"线程"}}"#;
        let p = build_pack(ENGINE, dict, "[]").unwrap();
        assert_eq!(p.schema, "full");
        assert_eq!(p.dict_entries, 1);
        assert_eq!(p.rules_count, 1);
        assert!(p.preload.contains("window.__APP_ZH_DICT = {\"New thread\":\"新建线程\"};"));
        assert!(p.preload.contains("window.__APP_ZH_RULES = [[\"^(\\\\d+) threads?$\",\"$1 个线程\"]];"));
        assert!(p.preload.contains("window.__CAPY_ZH_FULL = {"));
        assert!(p.preload.contains("\"glossary\":{\"Thread\":\"线程\"}"));
        assert!(p.reload_expr.contains("window.__appZh.reload(full)"));
    }

    #[test]
    fn rejects_bad_shapes() {
        assert!(build_pack(ENGINE, "[]", "[]").is_err());
        assert!(build_pack(ENGINE, "{not json", "[]").is_err());
        assert!(build_pack(ENGINE, r#"{"a":1}"#, "[]").is_err());
        assert!(build_pack(ENGINE, r#"{"a":"b"}"#, r#"{"x":1}"#).is_err());
        assert!(build_pack(ENGINE, r#"{"a":"b"}"#, r#"[["only-one"]]"#).is_err());
    }

    #[test]
    fn version_changes_with_content() {
        let a = build_pack(ENGINE, r#"{"a":"甲"}"#, "[]").unwrap();
        let b = build_pack(ENGINE, r#"{"a":"乙"}"#, "[]").unwrap();
        let c = build_pack(ENGINE, r#"{"a":"甲"}"#, "[]").unwrap();
        assert_ne!(a.version, b.version);
        assert_eq!(a.version, c.version);
    }

    #[test]
    fn files_source_loads_and_signature_changes() {
        let dir = std::env::temp_dir().join(format!("capy-zh-pack-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let engine = dir.join("engine.js");
        let dict = dir.join("dict.json");
        fs::write(&engine, ENGINE).unwrap();
        fs::write(&dict, r#"{"Settings":"设置"}"#).unwrap();
        let src = PackSource::resolve(Some(&engine), Some(&dict), None);
        let p1 = src.load().unwrap();
        assert_eq!(p1.dict_entries, 1);
        let sig1 = src.signature();
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(&dict, r#"{"Settings":"设置","Save":"保存"}"#).unwrap();
        let sig2 = src.signature();
        assert_ne!(sig1, sig2);
        let p2 = src.load().unwrap();
        assert_eq!(p2.dict_entries, 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn embedded_pack_is_valid() {
        let p = PackSource::Embedded.load().unwrap();
        assert!(p.dict_entries > 100, "embedded dict entries = {}", p.dict_entries);
        assert!(p.preload.contains("__APP_ZH_DICT"));
    }
}
