use crate::applog;
use crate::deepseek::{DEFAULT_ANALYSIS_PROMPT, DEFAULT_BASE_URL, DEFAULT_MODEL, DEFAULT_SCORE_PROMPT};
use crate::fsutil;
use crate::secret_store;
use crate::stock_pick::DEFAULT_STOCK_PICK_PROMPT;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    /// 连涨刷新每次最多补齐的交易日。0 表示自动补齐最近约 30 个交易日。
    #[serde(default)]
    pub max_pages: u32,
    /// 快照 JSON 绝对路径；启动时填入 App 数据目录
    #[serde(default)]
    pub cache_path: String,
    #[serde(default)]
    pub deepseek_api_key: String,
    #[serde(default = "default_base_url")]
    pub deepseek_base_url: String,
    #[serde(default = "default_model")]
    pub deepseek_model: String,
    #[serde(default = "default_analysis_prompt")]
    pub analysis_prompt: String,
    #[serde(default = "default_score_prompt")]
    pub score_prompt: String,
    #[serde(default)]
    pub zt_analysis_prompt: Option<String>,
    #[serde(default)]
    pub zt_score_prompt: Option<String>,
    #[serde(default)]
    pub jjzt_analysis_prompt: Option<String>,
    #[serde(default)]
    pub jjzt_score_prompt: Option<String>,
    #[serde(default = "default_stock_pick_prompt")]
    pub stock_pick_prompt: String,
    /// 标记当前 API Key 是否仅来自环境变量，避免保存其他设置时落盘泄露。
    #[serde(skip)]
    pub deepseek_api_key_from_env: bool,
    /// 标记当前 API Key 已托管在系统密钥链中，保存其他配置时无需重复写入密钥链或意外降级为明文。
    #[serde(skip)]
    pub deepseek_api_key_in_keychain: bool,
}

fn default_base_url() -> String {
    DEFAULT_BASE_URL.into()
}
fn default_model() -> String {
    DEFAULT_MODEL.into()
}
fn default_analysis_prompt() -> String {
    DEFAULT_ANALYSIS_PROMPT.into()
}
fn default_score_prompt() -> String {
    DEFAULT_SCORE_PROMPT.into()
}
fn default_stock_pick_prompt() -> String {
    DEFAULT_STOCK_PICK_PROMPT.into()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            max_pages: 0,
            cache_path: String::new(),
            deepseek_api_key: String::new(),
            deepseek_base_url: default_base_url(),
            deepseek_model: default_model(),
            analysis_prompt: default_analysis_prompt(),
            score_prompt: default_score_prompt(),
            zt_analysis_prompt: None,
            zt_score_prompt: None,
            jjzt_analysis_prompt: None,
            jjzt_score_prompt: None,
            stock_pick_prompt: default_stock_pick_prompt(),
            deepseek_api_key_from_env: false,
            deepseek_api_key_in_keychain: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub found: bool,
    pub builtin: bool,
    pub max_pages: u32,
    pub cache_path: String,
    pub version: String,
    pub has_deepseek_key: bool,
    pub deepseek_api_key: String,
    pub deepseek_api_key_masked: String,
    pub deepseek_base_url: String,
    pub deepseek_model: String,
    pub analysis_prompt: String,
    pub score_prompt: String,
    pub zt_analysis_prompt: Option<String>,
    pub zt_score_prompt: Option<String>,
    pub jjzt_analysis_prompt: Option<String>,
    pub jjzt_score_prompt: Option<String>,
    pub stock_pick_prompt: String,
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub max_pages: Option<u32>,
    pub deepseek_api_key: Option<String>,
    pub deepseek_base_url: Option<String>,
    pub deepseek_model: Option<String>,
    pub analysis_prompt: Option<String>,
    pub score_prompt: Option<String>,
    pub zt_analysis_prompt: Option<String>,
    pub zt_score_prompt: Option<String>,
    pub jjzt_analysis_prompt: Option<String>,
    pub jjzt_score_prompt: Option<String>,
    pub stock_pick_prompt: Option<String>,
}

pub struct SettingsState {
    inner: Mutex<std::sync::Arc<AppSettings>>,
    /// 串行化设置落盘与密钥链写入，使 `get()` 读路径永不被磁盘/Keychain I/O 阻塞。
    write_lock: Mutex<()>,
}

impl SettingsState {
    pub fn new(settings: AppSettings) -> Self {
        Self {
            inner: Mutex::new(std::sync::Arc::new(settings)),
            write_lock: Mutex::new(()),
        }
    }

    pub fn get(&self) -> Result<std::sync::Arc<AppSettings>, String> {
        Ok(std::sync::Arc::clone(
            &self.inner.lock().unwrap_or_else(|e| e.into_inner()),
        ))
    }

    pub fn update_and_save(
        &self,
        path: &Path,
        patch: SettingsPatch,
    ) -> Result<std::sync::Arc<AppSettings>, String> {
        validate_patch(&patch)?;
        let key_changed = patch.deepseek_api_key.is_some();
        let _write_guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let current = std::sync::Arc::clone(&self.inner.lock().unwrap_or_else(|e| e.into_inner()));
        let mut next = apply_patch(&current, patch);
        let base_changed = normalize_base_url(&next.deepseek_base_url)
            != normalize_base_url(&current.deepseek_base_url);
        if base_changed && !key_changed && !current.deepseek_api_key.trim().is_empty() {
            return Err(
                "修改 API 接口地址（Base URL）时，为防止已保存的 API Key 泄露，请同时填写新地址对应的 API Key（本机服务请勾选清除已保存 Key）"
                    .into(),
            );
        }
        save_to_file_inner(path, &mut next, key_changed)?;
        let arc = std::sync::Arc::new(next);
        *self.inner.lock().unwrap_or_else(|e| e.into_inner()) = std::sync::Arc::clone(&arc);
        Ok(arc)
    }
}

pub fn load_from_file(path: &Path) -> AppSettings {
    let mut settings = AppSettings::default();
    match fs::read_to_string(path) {
        Ok(raw) => {
            if !raw.trim().is_empty() {
                match serde_json::from_str::<AppSettings>(&raw) {
                    Ok(file) => settings = file,
                    Err(err) => {
                        let bak = path.with_extension("json.bak");
                        let backed = fs::copy(path, &bak).is_ok();
                        applog::warn(
                            "settings",
                            if backed {
                                format!("配置文件解析失败，已备份到 settings.json.bak 并使用默认设置: {err}")
                            } else {
                                format!("配置文件解析失败，已使用默认设置: {err}")
                            },
                        );
                    }
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) if err.kind() == std::io::ErrorKind::InvalidData => {
            let bak = path.with_extension("json.bak");
            let _ = fs::copy(path, &bak);
            applog::warn("settings", format!("配置文件编码损坏，已使用默认设置: {err}"));
        }
        Err(err) => {
            applog::warn("settings", format!("读取配置文件失败: {err}"));
        }
    }
    migrate_legacy_prompts(&mut settings);
    if secret_store::is_enabled() {
        let file_key = settings.deepseek_api_key.trim().to_string();
        if !file_key.is_empty() {
            // 将旧版 settings.json 中的明文 Key 自动迁移进系统密钥链，并清除磁盘明文。
            match secret_store::store_api_key(&file_key) {
                Ok(()) => {
                    settings.deepseek_api_key_in_keychain = true;
                    let mut scrubbed = settings.clone();
                    scrubbed.deepseek_api_key.clear();
                    if let Ok(raw) = serde_json::to_string_pretty(&scrubbed) {
                        let _ = fsutil::write_atomic_mode(path, raw, Some(0o600));
                    }
                    applog::info("settings", "已将 DeepSeek API Key 迁移至系统密钥链保存");
                }
                Err(err) => {
                    applog::warn("settings", format!("{err}，继续使用本机受限配置文件"));
                }
            }
        } else {
            match secret_store::load_api_key() {
                Ok(Some(secret)) => {
                    settings.deepseek_api_key = secret;
                    settings.deepseek_api_key_in_keychain = true;
                }
                Ok(None) => {}
                Err(err) => applog::warn("settings", err),
            }
        }
    }
    apply_env(&mut settings);
    settings
}

fn migrate_legacy_prompts(settings: &mut AppSettings) {
    let analysis = settings.analysis_prompt.as_str();
    let old_analysis = analysis.contains("买入前关键信息检查清单")
        || analysis.contains("买入前要点")
        || analysis.contains("公司基本面与财务健康");
    if old_analysis && !analysis.contains("短线交易研究员") {
        settings.analysis_prompt = default_analysis_prompt();
    }
    let score = settings.score_prompt.as_str();
    let old_score = score.contains("买入前关键信息检查清单")
        || score.contains("先看合规雷点")
        || score.contains("相对稳健");
    if old_score && !score.contains("短线可操作性") {
        settings.score_prompt = default_score_prompt();
    }
}

pub fn load_from_env() -> AppSettings {
    let mut settings = AppSettings::default();
    apply_env(&mut settings);
    settings
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn save_to_file(path: &Path, settings: &AppSettings) -> Result<(), String> {
    let mut cloned = settings.clone();
    save_to_file_inner(path, &mut cloned, true)
}

fn save_to_file_inner(path: &Path, settings: &mut AppSettings, key_changed: bool) -> Result<(), String> {
    let mut to_save = settings.clone();
    if to_save.deepseek_api_key_from_env {
        to_save.deepseek_api_key.clear();
    } else if secret_store::is_enabled() {
        let key = to_save.deepseek_api_key.trim().to_string();
        if !key_changed && settings.deepseek_api_key_in_keychain && !key.is_empty() {
            // 未修改密钥且已托管在系统密钥链中，避免临时签名应用保存其他配置时反复触发密钥链弹窗或降级写明文。
            to_save.deepseek_api_key.clear();
        } else if key.is_empty() {
            if key_changed || settings.deepseek_api_key_in_keychain {
                if let Err(err) = secret_store::delete_api_key() {
                    applog::warn("settings", err);
                }
            }
            settings.deepseek_api_key_in_keychain = false;
        } else {
            match secret_store::store_api_key(&key) {
                Ok(()) => {
                    // 密钥已安全存入 OS Keychain，不再把明文落入 settings.json
                    settings.deepseek_api_key_in_keychain = true;
                    to_save.deepseek_api_key.clear();
                }
                Err(err) => {
                    settings.deepseek_api_key_in_keychain = false;
                    applog::warn("settings", format!("{err}，降级写入 0o600 受限配置文件"));
                }
            }
        }
    }
    let raw = serde_json::to_string_pretty(&to_save).map_err(|e| e.to_string())?;
    fsutil::write_atomic_mode(path, raw, Some(0o600)).map_err(|e| format!("写入设置失败: {e}"))
}

fn apply_env(settings: &mut AppSettings) {
    if let Ok(v) = std::env::var("GP_MAX_PAGES") {
        if let Ok(n) = v.trim().parse::<u32>() {
            settings.max_pages = n;
        }
    }
    if let Ok(v) = std::env::var("GP_CACHE_PATH") {
        if !v.trim().is_empty() {
            settings.cache_path = v.trim().to_string();
        }
    }
    if let Ok(v) = std::env::var("DEEPSEEK_API_KEY") {
        if !v.trim().is_empty() {
            settings.deepseek_api_key = v.trim().to_string();
            settings.deepseek_api_key_from_env = true;
        }
    }
    if let Ok(v) = std::env::var("DEEPSEEK_BASE_URL") {
        if !v.trim().is_empty() {
            settings.deepseek_base_url = v.trim().to_string();
        }
    }
    if let Ok(v) = std::env::var("DEEPSEEK_MODEL") {
        if !v.trim().is_empty() {
            settings.deepseek_model = v.trim().to_string();
        }
    }
}

#[cfg(feature = "desktop")]
pub fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法解析配置目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建配置目录: {e}"))?;
    Ok(dir.join("settings.json"))
}

#[cfg(feature = "desktop")]
pub fn load(app: &AppHandle) -> AppSettings {
    let mut settings = match config_path(app) {
        Ok(path) => load_from_file(&path),
        Err(_) => load_from_env(),
    };
    if settings.cache_path.trim().is_empty() {
        if let Ok(dir) = app.path().app_data_dir() {
            let _ = fs::create_dir_all(&dir);
            settings.cache_path = dir.join("snapshot.json").to_string_lossy().into_owned();
        }
    }
    settings
}

pub fn resolved_cache_path(settings: &AppSettings) -> PathBuf {
    resolved_cache_path_for(settings, crate::board::BoardKind::Lxsz)
}

pub fn resolved_cache_path_for(
    settings: &AppSettings,
    board: crate::board::BoardKind,
) -> PathBuf {
    let base = if !settings.cache_path.trim().is_empty() {
        PathBuf::from(settings.cache_path.trim())
    } else {
        crate::workspace::data_dir().join("snapshot.json")
    };
    match board {
        crate::board::BoardKind::Lxsz => base,
        crate::board::BoardKind::Zt => base
            .parent()
            .map(|dir| dir.join("zt-snapshot.json"))
            .unwrap_or_else(|| PathBuf::from("zt-snapshot.json")),
        crate::board::BoardKind::Jjzt => base
            .parent()
            .map(|dir| dir.join("jjzt-snapshot.json"))
            .unwrap_or_else(|| PathBuf::from("jjzt-snapshot.json")),
    }
}

/// 将 API Key 脱敏为 `sk-a***1234` 形式，避免明文密钥经由 IPC / HTTP 接口暴露。
pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "***".into();
    }
    let prefix: String = chars[..4].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}***{suffix}")
}

pub fn view(settings: &AppSettings) -> SettingsView {
    let has_key = !settings.deepseek_api_key.trim().is_empty();
    SettingsView {
        found: true,
        builtin: true,
        max_pages: settings.max_pages,
        cache_path: resolved_cache_path(settings).to_string_lossy().into_owned(),
        version: env!("CARGO_PKG_VERSION").into(),
        has_deepseek_key: has_key,
        deepseek_api_key: String::new(),
        deepseek_api_key_masked: mask_api_key(&settings.deepseek_api_key),
        deepseek_base_url: if settings.deepseek_base_url.trim().is_empty() {
            default_base_url()
        } else {
            settings.deepseek_base_url.clone()
        },
        deepseek_model: if settings.deepseek_model.trim().is_empty() {
            default_model()
        } else {
            settings.deepseek_model.clone()
        },
        analysis_prompt: if settings.analysis_prompt.trim().is_empty() {
            default_analysis_prompt()
        } else {
            settings.analysis_prompt.clone()
        },
        score_prompt: if settings.score_prompt.trim().is_empty() {
            default_score_prompt()
        } else {
            settings.score_prompt.clone()
        },
        zt_analysis_prompt: settings.zt_analysis_prompt.clone(),
        zt_score_prompt: settings.zt_score_prompt.clone(),
        jjzt_analysis_prompt: settings.jjzt_analysis_prompt.clone(),
        jjzt_score_prompt: settings.jjzt_score_prompt.clone(),
        stock_pick_prompt: if settings.stock_pick_prompt.trim().is_empty() {
            default_stock_pick_prompt()
        } else {
            settings.stock_pick_prompt.clone()
        },
    }
}

const MAX_PROMPT_BYTES: usize = 24_000;

pub fn validate_patch(patch: &SettingsPatch) -> Result<(), String> {
    if let Some(key) = &patch.deepseek_api_key {
        if key.trim().chars().any(|ch| ch.is_control()) {
            return Err("DeepSeek API Key 包含非法控制字符".into());
        }
    }
    if let Some(model) = &patch.deepseek_model {
        let trimmed = model.trim();
        if trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
            return Err("模型名称包含非法字符".into());
        }
    }
    if let Some(url) = &patch.deepseek_base_url {
        let trimmed = url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            crate::deepseek::validate_base_url(trimmed)?;
        }
    }
    for prompt in [
        patch.analysis_prompt.as_deref(),
        patch.score_prompt.as_deref(),
        patch.zt_analysis_prompt.as_deref(),
        patch.zt_score_prompt.as_deref(),
        patch.jjzt_analysis_prompt.as_deref(),
        patch.jjzt_score_prompt.as_deref(),
        patch.stock_pick_prompt.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        if prompt.len() > MAX_PROMPT_BYTES {
            return Err(format!("提示词长度超过上限（{MAX_PROMPT_BYTES} 字节），请精简后保存"));
        }
    }
    Ok(())
}

fn normalize_base_url(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        default_base_url().trim_end_matches('/').to_ascii_lowercase()
    } else {
        trimmed.to_ascii_lowercase()
    }
}

pub fn apply_patch(current: &AppSettings, patch: SettingsPatch) -> AppSettings {
    let mut next = current.clone();
    if let Some(pages) = patch.max_pages {
        next.max_pages = pages;
    }
    if let Some(key) = patch.deepseek_api_key {
        next.deepseek_api_key = key.trim().to_string();
        next.deepseek_api_key_from_env = false;
    }
    if let Some(url) = patch.deepseek_base_url {
        let url = url.trim().trim_end_matches('/').to_string();
        next.deepseek_base_url = if url.is_empty() { default_base_url() } else { url };
    }
    if let Some(model) = patch.deepseek_model {
        let model = model.trim().to_string();
        next.deepseek_model = if model.is_empty() { default_model() } else { model };
    }
    if let Some(prompt) = patch.analysis_prompt {
        next.analysis_prompt = if prompt.trim().is_empty() {
            default_analysis_prompt()
        } else {
            prompt
        };
    }
    if let Some(prompt) = patch.score_prompt {
        next.score_prompt = if prompt.trim().is_empty() {
            default_score_prompt()
        } else {
            prompt
        };
    }
    if let Some(prompt) = patch.zt_analysis_prompt {
        next.zt_analysis_prompt = if prompt.trim().is_empty() { None } else { Some(prompt) };
    }
    if let Some(prompt) = patch.zt_score_prompt {
        next.zt_score_prompt = if prompt.trim().is_empty() { None } else { Some(prompt) };
    }
    if let Some(prompt) = patch.jjzt_analysis_prompt {
        next.jjzt_analysis_prompt = if prompt.trim().is_empty() { None } else { Some(prompt) };
    }
    if let Some(prompt) = patch.stock_pick_prompt {
        next.stock_pick_prompt = if prompt.trim().is_empty() {
            default_stock_pick_prompt()
        } else {
            prompt
        };
    }
    if let Some(prompt) = patch.jjzt_score_prompt {
        next.jjzt_score_prompt = if prompt.trim().is_empty() { None } else { Some(prompt) };
    }
    next
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_only_changes_pages() {
        let cur = AppSettings {
            max_pages: 0,
            cache_path: "/tmp/snap.json".into(),
            ..AppSettings::default()
        };
        let next = apply_patch(
            &cur,
            SettingsPatch {
                max_pages: Some(2),
                deepseek_api_key: Some(" sk-test ".into()),
                ..Default::default()
            },
        );
        assert_eq!(next.max_pages, 2);
        assert_eq!(next.cache_path, "/tmp/snap.json");
        assert_eq!(next.deepseek_api_key, "sk-test");
    }

    #[test]
    fn settings_view_masks_api_key_and_never_exposes_plaintext() {
        let cur = AppSettings {
            deepseek_api_key: "sk-abcdef1234567890".into(),
            deepseek_api_key_from_env: true,
            ..AppSettings::default()
        };
        let v = view(&cur);
        assert!(v.has_deepseek_key);
        assert!(v.deepseek_api_key.is_empty());
        assert_eq!(v.deepseek_api_key_masked, "sk-a***7890");
        assert_eq!(mask_api_key("short"), "***");
        assert_eq!(mask_api_key(""), "");
    }

    #[test]
    fn empty_prompt_patch_restores_default() {
        let cur = AppSettings {
            analysis_prompt: "custom".into(),
            ..Default::default()
        };
        let next = apply_patch(
            &cur,
            SettingsPatch {
                analysis_prompt: Some("  ".into()),
                ..Default::default()
            },
        );
        assert!(next.analysis_prompt.contains("短线交易研究员"));
    }

    #[test]
    fn patch_scene_prompts() {
        let cur = AppSettings::default();
        let next = apply_patch(
            &cur,
            SettingsPatch {
                zt_analysis_prompt: Some("custom zt".into()),
                jjzt_score_prompt: Some("custom jjzt score".into()),
                ..Default::default()
            },
        );
        assert_eq!(next.zt_analysis_prompt.as_deref(), Some("custom zt"));
        assert_eq!(next.jjzt_score_prompt.as_deref(), Some("custom jjzt score"));
    }

    #[test]
    fn legacy_settings_gain_pick_prompt_without_replacing_custom_analysis() {
        let settings: AppSettings = serde_json::from_str(r#"{"analysisPrompt":"自定义分析"}"#).unwrap();
        assert_eq!(settings.stock_pick_prompt, DEFAULT_STOCK_PICK_PROMPT);
        assert_eq!(settings.analysis_prompt, "自定义分析");
    }

    #[test]
    fn pick_prompt_is_independent_and_can_be_restored() {
        let original = AppSettings { analysis_prompt: "原有个股提示词".into(), ..Default::default() };
        let patch: SettingsPatch = serde_json::from_str(r#"{"stockPickPrompt":"优先低位放量 {stocks}"}"#).unwrap();
        let changed = apply_patch(&original, patch);
        assert_eq!(view(&changed).stock_pick_prompt, "优先低位放量 {stocks}");
        assert_eq!(changed.analysis_prompt, original.analysis_prompt);
        let restored = apply_patch(&changed, SettingsPatch { stock_pick_prompt: Some("  ".into()), ..Default::default() });
        assert_eq!(restored.stock_pick_prompt, DEFAULT_STOCK_PICK_PROMPT);
        assert_eq!(restored.analysis_prompt, original.analysis_prompt);
    }

    #[test]
    fn save_and_load_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "gp-settings-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let settings = AppSettings {
            max_pages: 3,
            stock_pick_prompt: "持久化选股偏好 {stocks}".into(),
            ..Default::default()
        };
        save_to_file(&path, &settings).unwrap();
        let loaded = load_from_file(&path);
        assert_eq!(loaded.max_pages, 3);
        assert_eq!(loaded.stock_pick_prompt, settings.stock_pick_prompt);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn validate_patch_rejects_control_chars_bad_url_and_oversized_prompt() {
        assert!(validate_patch(&SettingsPatch {
            deepseek_api_key: Some("sk-bad\nkey".into()),
            ..Default::default()
        })
        .is_err());
        assert!(validate_patch(&SettingsPatch {
            deepseek_model: Some("deepseek\rchat".into()),
            ..Default::default()
        })
        .is_err());
        assert!(validate_patch(&SettingsPatch {
            deepseek_base_url: Some("ftp://bad.invalid".into()),
            ..Default::default()
        })
        .is_err());
        assert!(validate_patch(&SettingsPatch {
            analysis_prompt: Some("a".repeat(25 * 1024)),
            ..Default::default()
        })
        .is_err());
        assert!(validate_patch(&SettingsPatch {
            deepseek_base_url: Some("https://api.deepseek.com".into()),
            deepseek_model: Some("deepseek-chat".into()),
            ..Default::default()
        })
        .is_ok());
    }

    #[test]
    fn update_and_save_blocks_base_url_change_without_explicit_key() {
        let dir = std::env::temp_dir().join(format!(
            "gp-settings-exfil-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let state = SettingsState::new(AppSettings {
            deepseek_api_key: "sk-env-secret".into(),
            deepseek_api_key_from_env: true,
            deepseek_base_url: "https://api.deepseek.com".into(),
            ..Default::default()
        });
        let err = state
            .update_and_save(
                &path,
                SettingsPatch {
                    deepseek_base_url: Some("https://attacker.example/v1".into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(err.contains("API Key"));

        // 显式提供新 Key 时允许修改 Base URL，并自动清除 env 来源标记
        let updated = state
            .update_and_save(
                &path,
                SettingsPatch {
                    deepseek_base_url: Some("https://other.example/v1".into()),
                    deepseek_api_key: Some("sk-user-new".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(updated.deepseek_base_url, "https://other.example/v1");
        assert!(!updated.deepseek_api_key_from_env);
        let _ = fs::remove_dir_all(&dir);
    }
}
