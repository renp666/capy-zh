use std::env;
use std::fs;
use std::path::PathBuf;

#[path = "src/json.rs"]
#[allow(dead_code)]
mod json;

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let repo = manifest
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| manifest.clone());
    let assets = manifest.join("assets");

    let core_engine = repo.join("core").join("translator.js");
    let core_dict = repo.join("dict").join("zh-CN.json");
    let core_rules = repo.join("dict").join("rules.json");

    let (engine_path, engine_kind) = if core_engine.is_file() {
        (core_engine.clone(), "core")
    } else {
        (assets.join("translator.js"), "assets")
    };

    let mut dict_path = assets.join("dict.json");
    let mut dict_kind = "assets";
    if core_dict.is_file() {
        match fs::read_to_string(&core_dict) {
            Ok(text) => match json::parse(&text) {
                Ok(json::Json::Obj(_)) => {
                    dict_path = core_dict.clone();
                    dict_kind = "dict";
                }
                Ok(_) => println!(
                    "cargo:warning={} is not a JSON object, falling back to assets/dict.json",
                    core_dict.display()
                ),
                Err(e) => println!(
                    "cargo:warning={} is not valid JSON ({}), falling back to assets/dict.json",
                    core_dict.display(),
                    e
                ),
            },
            Err(e) => println!(
                "cargo:warning=cannot read {} ({}), falling back to assets/dict.json",
                core_dict.display(),
                e
            ),
        }
    }

    let mut rules_path = assets.join("rules.json");
    let mut rules_kind = "assets";
    if dict_kind == "dict" {
        if core_rules.is_file() {
            rules_path = core_rules.clone();
            rules_kind = "dict";
        } else {
            rules_path = out.join("rules.json");
            fs::write(&rules_path, "[]").expect("write empty rules.json");
            rules_kind = "empty";
        }
    }

    fs::copy(&engine_path, out.join("engine.js")).expect("copy engine");
    fs::copy(&dict_path, out.join("dict.json")).expect("copy dict");
    if rules_path != out.join("rules.json") {
        fs::copy(&rules_path, out.join("rules.json")).expect("copy rules");
    }

    println!("cargo:rerun-if-changed={}", engine_path.display());
    println!("cargo:rerun-if-changed={}", dict_path.display());
    println!("cargo:rerun-if-changed={}", rules_path.display());
    println!("cargo:rerun-if-changed={}", assets.display());
    println!("cargo:rerun-if-changed={}", core_engine.display());
    println!("cargo:rerun-if-changed={}", core_dict.display());
    println!("cargo:rerun-if-changed={}", core_rules.display());
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rustc-env=CAPY_ZH_PACK_KIND={engine_kind}+{dict_kind}+{rules_kind}");
}
