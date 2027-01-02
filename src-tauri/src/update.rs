//! 从 GitHub Releases 检查新版本，并下载当前平台安装包。

use crate::http;
use serde::{Deserialize, Serialize};
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
use std::fs::{self, OpenOptions};
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
use std::io::Read;
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
use std::path::PathBuf;
use std::path::Path;
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const DEFAULT_REPO: &str = "uasier/gp-ladder";
const UPDATE_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const FORCE_COOLDOWN: Duration = Duration::from_secs(30);
const HISTORY_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
const MAX_INSTALLER_BYTES: u64 = 512 * 1024 * 1024;

static LATEST_CACHE: Mutex<Option<(Instant, String, UpdateCheck)>> = Mutex::new(None);
static HISTORY_CACHE: Mutex<Option<(Instant, String, Vec<ReleaseInfo>)>> = Mutex::new(None);
static LATEST_FETCH_LOCK: Mutex<()> = Mutex::new(());
static HISTORY_FETCH_LOCK: Mutex<()> = Mutex::new(());
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
static DOWNLOAD_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current_version: String,
    pub latest_version: String,
    pub available: bool,
    pub name: String,
    pub notes: String,
    pub html_url: String,
    pub asset_name: String,
    pub asset_url: String,
    #[serde(default)]
    pub asset_digest: String,
    pub repo: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub version: String,
    pub name: String,
    pub notes: String,
    pub published_at: String,
    pub html_url: String,
    pub prerelease: bool,
    pub current: bool,
    pub latest: bool,
}

#[derive(Debug, Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

pub fn current_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn github_repo() -> String {
    std::env::var("GP_GITHUB_REPO")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| is_valid_repo_slug(s))
        .unwrap_or_else(|| DEFAULT_REPO.into())
}

fn is_valid_repo_slug(slug: &str) -> bool {
    let Some((owner, repo)) = slug.split_once('/') else {
        return false;
    };
    !owner.is_empty()
        && !repo.is_empty()
        && !repo.contains('/')
        && !matches!(owner, "." | "..")
        && !matches!(repo, "." | "..")
        && !owner.contains("..")
        && !repo.contains("..")
        && !owner.starts_with('.')
        && !owner.ends_with('.')
        && owner
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && repo
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

pub fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            "macos-arm64"
        } else {
            "macos-x64"
        }
    } else if cfg!(target_os = "windows") {
        if cfg!(target_arch = "aarch64") {
            "windows-arm64"
        } else {
            "windows-x64"
        }
    } else if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else if cfg!(target_arch = "aarch64") {
        "linux-arm64"
    } else {
        "linux"
    }
}

/// 去掉可选的 `v` 前缀，严格解析成 (major, minor, patch)。
pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    let core = s.split(['-', '+']).next().unwrap_or(s);
    if core.is_empty() {
        return None;
    }
    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let major = parts[0].parse().ok()?;
    let minor = match parts.get(1) {
        Some(v) => v.parse().ok()?,
        None => 0,
    };
    let patch = match parts.get(2) {
        Some(v) => v.parse().ok()?,
        None => 0,
    };
    Some((major, minor, patch))
}

fn prerelease_tag(raw: &str) -> Option<&str> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    let before_build = s.split('+').next().unwrap_or(s);
    before_build.split_once('-').map(|(_, pre)| pre).filter(|p| !p.is_empty())
}

pub fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_semver(latest), parse_semver(current)) {
        (Some(a), Some(b)) if a != b => a > b,
        // 同主次修订号时，正式版高于预发布版（如 0.2.12 > 0.2.12-rc.1）。
        (Some(_), Some(_)) => prerelease_tag(latest).is_none() && prerelease_tag(current).is_some(),
        _ => false,
    }
}

pub fn asset_matches(name: &str, platform: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let is_arm = n.contains("aarch64") || n.contains("arm64");
    match platform {
        "macos-arm64" => n.ends_with(".dmg") && is_arm,
        "macos-x64" => {
            n.ends_with(".dmg")
                && (n.contains("_x64")
                    || n.contains("-x64")
                    || n.contains("x86_64")
                    || n.contains("intel"))
                && !is_arm
        }
        "windows-arm64" => n.ends_with(".exe") && (n.contains("setup") || n.contains("nsis")) && is_arm,
        "windows-x64" => {
            n.ends_with(".exe") && (n.contains("setup") || n.contains("nsis")) && !is_arm
        }
        "linux-arm64" => (n.ends_with(".appimage") || n.ends_with(".deb")) && is_arm,
        "linux" => (n.ends_with(".appimage") || n.ends_with(".deb")) && !is_arm,
        "android" => n.ends_with(".apk"),
        _ => false,
    }
}

fn pick_asset<'a>(assets: &'a [GithubAsset], platform: &str) -> Option<&'a GithubAsset> {
    if platform == "android" {
        let matched: Vec<_> = assets
            .iter()
            .filter(|a| asset_matches(&a.name, platform))
            .collect();
        return matched
            .iter()
            .copied()
            .find(|a| a.name.to_ascii_lowercase().contains("universal"))
            .or_else(|| {
                matched.iter().copied().find(|a| {
                    let n = a.name.to_ascii_lowercase();
                    n.contains("aarch64") || n.contains("arm64")
                })
            })
            .or_else(|| matched.first().copied());
    }
    assets.iter().find(|a| asset_matches(&a.name, platform))
}

fn empty_check() -> UpdateCheck {
    UpdateCheck {
        current_version: current_version().into(),
        latest_version: current_version().into(),
        available: false,
        name: String::new(),
        notes: String::new(),
        html_url: format!("https://github.com/{}/releases", github_repo()),
        asset_name: String::new(),
        asset_url: String::new(),
        asset_digest: String::new(),
        repo: github_repo(),
    }
}

fn normalize_sha256_digest(raw: Option<&str>) -> String {
    let Some(s) = raw.map(str::trim) else {
        return String::new();
    };
    let Some(hex) = s.strip_prefix("sha256:") else {
        return String::new();
    };
    if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        format!("sha256:{}", hex.to_ascii_lowercase())
    } else {
        String::new()
    }
}

fn from_release(rel: &GithubRelease, platform: &str) -> UpdateCheck {
    let latest = rel.tag_name.trim().trim_start_matches(['v', 'V']).to_string();
    let current = current_version().to_string();
    let asset = pick_asset(&rel.assets, platform);
    UpdateCheck {
        current_version: current.clone(),
        latest_version: latest.clone(),
        available: is_newer(&latest, &current) && !rel.draft && !rel.prerelease,
        name: if rel.name.trim().is_empty() {
            format!("v{latest}")
        } else {
            rel.name.clone()
        },
        notes: rel.body.trim().to_string(),
        html_url: release_html_url(rel),
        asset_name: asset.map(|a| a.name.clone()).unwrap_or_default(),
        asset_url: asset.map(|a| a.browser_download_url.clone()).unwrap_or_default(),
        asset_digest: asset
            .map(|a| normalize_sha256_digest(a.digest.as_deref()))
            .unwrap_or_default(),
        repo: github_repo(),
    }
}

fn github_get(url: &str) -> Result<(u16, Vec<u8>), String> {
    let repo = github_repo();
    let ua = format!(
        "gp-ladder/{ver} (+https://github.com/{repo})",
        ver = current_version()
    );
    let token = std::env::var("GITHUB_TOKEN")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut last_err = String::new();
    for &trust_env in http::trust_env_candidates() {
        let client = match http::client(trust_env) {
            Ok(c) => c,
            Err(err) => {
                last_err = err;
                continue;
            }
        };
        let mut request = client
            .get(url)
            .timeout(Duration::from_secs(20))
            .header("User-Agent", &ua)
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28");
        if let Some(ref t) = token {
            request = request.header("Authorization", format!("Bearer {t}"));
        }
        match request.send() {
            Ok(response) => {
                let status = response.status().as_u16();
                match http::read_bounded(response) {
                    Ok(bytes) => return Ok((status, bytes)),
                    Err(err) => last_err = err,
                }
            }
            Err(e) => {
                last_err = format!("请求 GitHub Releases 失败: {}", e.without_url());
            }
        }
    }
    Err(if last_err.is_empty() {
        "请求 GitHub Releases 失败".into()
    } else {
        last_err
    })
}

fn encode_tag_segment(tag: &str) -> String {
    let mut out = String::with_capacity(tag.len());
    for byte in tag.trim().bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn fetch_latest_release() -> Result<Option<GithubRelease>, String> {
    let repo = github_repo();
    let url = format!("https://api.github.com/repos/{repo}/releases/latest");
    let (status, bytes) = github_get(&url)?;
    if status == 404 {
        return Ok(None);
    }
    if !(200..300).contains(&status) {
        let text = String::from_utf8_lossy(&bytes);
        return Err(format!(
            "GitHub API HTTP {status}: {}",
            text.chars().take(180).collect::<String>()
        ));
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|e| format!("解析 GitHub Release JSON 失败: {e}"))
}

fn release_html_url(rel: &GithubRelease) -> String {
    if rel.html_url.trim().is_empty() {
        format!(
            "https://github.com/{}/releases/tag/{}",
            github_repo(),
            encode_tag_segment(&rel.tag_name)
        )
    } else {
        rel.html_url.clone()
    }
}

fn release_version(rel: &GithubRelease) -> String {
    rel.tag_name
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string()
}

/// 去掉草稿，按 GitHub 返回顺序（新→旧）标记当前版与最新正式版。
fn collect_releases(rels: Vec<GithubRelease>, current: &str) -> Vec<ReleaseInfo> {
    let visible: Vec<GithubRelease> = rels.into_iter().filter(|rel| !rel.draft).collect();
    let latest_idx = visible.iter().position(|rel| !rel.prerelease);
    let current_ver = parse_semver(current);
    let current_pre = prerelease_tag(current);
    visible
        .into_iter()
        .enumerate()
        .map(|(idx, rel)| {
            let version = release_version(&rel);
            let name = if rel.name.trim().is_empty() {
                format!("v{version}")
            } else {
                rel.name.clone()
            };
            let is_current = current_ver.is_some()
                && parse_semver(&version) == current_ver
                && prerelease_tag(&version) == current_pre;
            ReleaseInfo {
                current: is_current,
                latest: latest_idx == Some(idx),
                version,
                name,
                notes: rel.body.trim().to_string(),
                published_at: rel
                    .published_at
                    .as_deref()
                    .unwrap_or("")
                    .trim()
                    .to_string(),
                html_url: release_html_url(&rel),
                prerelease: rel.prerelease,
            }
        })
        .collect()
}

pub fn list_releases() -> Result<Vec<ReleaseInfo>, String> {
    let repo = github_repo();
    if let Some(rows) = cached_history(&repo) {
        return Ok(rows);
    }
    let _fetch_guard = HISTORY_FETCH_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(rows) = cached_history(&repo) {
        return Ok(rows);
    }
    let url = format!("https://api.github.com/repos/{repo}/releases?per_page=30");
    let (status, bytes) = github_get(&url)?;
    if status == 404 {
        return Ok(vec![]);
    }
    if !(200..300).contains(&status) {
        let text = String::from_utf8_lossy(&bytes);
        return Err(format!(
            "GitHub API HTTP {status}: {}",
            text.chars().take(180).collect::<String>()
        ));
    }
    let rels: Vec<GithubRelease> =
        serde_json::from_slice(&bytes).map_err(|e| format!("解析 GitHub Release JSON 失败: {e}"))?;
    let out = collect_releases(rels, current_version());
    *HISTORY_CACHE.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((Instant::now(), repo, out.clone()));
    Ok(out)
}

fn cached_history(repo: &str) -> Option<Vec<ReleaseInfo>> {
    let guard = HISTORY_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    guard.as_ref().and_then(|(at, cached_repo, rows)| {
        (cached_repo == repo && at.elapsed() < HISTORY_CACHE_TTL).then(|| rows.clone())
    })
}

fn cached_latest(repo: &str, ttl: Duration) -> Option<UpdateCheck> {
    let guard = LATEST_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    guard.as_ref().and_then(|(at, cached_repo, cached)| {
        (cached_repo == repo && at.elapsed() < ttl).then(|| cached.clone())
    })
}

/// `force = false` 时 10 分钟内复用内存缓存；即使 `force = true` 也保留 30 秒冷却防止打爆 GitHub 限流。
pub fn check_update(force: bool) -> Result<UpdateCheck, String> {
    let repo = github_repo();
    let ttl = if force { FORCE_COOLDOWN } else { UPDATE_CACHE_TTL };
    if let Some(cached) = cached_latest(&repo, ttl) {
        return Ok(cached);
    }
    let _fetch_guard = LATEST_FETCH_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(cached) = cached_latest(&repo, ttl) {
        return Ok(cached);
    }
    let info = match fetch_latest_release()? {
        None => empty_check(),
        Some(rel) => from_release(&rel, current_platform()),
    };
    *LATEST_CACHE.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((Instant::now(), repo, info.clone()));
    Ok(info)
}

fn github_path_matches_repo(path: &str) -> bool {
    let repo = github_repo().to_ascii_lowercase();
    let path_lower = path.to_ascii_lowercase();
    let prefix = format!("/{repo}");
    path_lower == prefix || path_lower.starts_with(&format!("{prefix}/"))
}

#[cfg_attr(
    any(not(feature = "desktop"), target_os = "android", target_os = "ios"),
    allow(dead_code)
)]
fn is_allowed_download_redirect_url(url: &reqwest::Url) -> bool {
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("github.com") {
        return github_path_matches_repo(url.path());
    }
    matches!(
        host.to_ascii_lowercase().as_str(),
        "objects.githubusercontent.com"
            | "release-assets.githubusercontent.com"
            | "github-releases.githubusercontent.com"
    )
}

pub fn validate_release_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err("链接格式不合法".into());
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "链接格式不合法".to_string())?;
    if parsed.scheme() != "https" {
        return Err("发布页链接必须使用 HTTPS".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("链接格式不合法".into());
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "链接缺少主机名".to_string())?;
    if host.eq_ignore_ascii_case("github.com") {
        if !github_path_matches_repo(parsed.path()) {
            return Err("仅允许打开本项目官方仓库的发布页与安装包链接".into());
        }
        return Ok(trimmed.to_string());
    }
    if host.eq_ignore_ascii_case("uasier.github.io") {
        let path_lower = parsed.path().to_ascii_lowercase();
        if path_lower == "/gp-ladder" || path_lower.starts_with("/gp-ladder/") {
            return Ok(trimmed.to_string());
        }
        return Err("仅允许打开本项目官方发布页链接".into());
    }
    Err("仅允许打开官方 GitHub 或官网发布页链接".into())
}

#[cfg_attr(
    any(not(feature = "desktop"), target_os = "android", target_os = "ios"),
    allow(dead_code)
)]
fn safe_file_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 140
        || trimmed.contains("..")
        || trimmed.starts_with('.')
        || trimmed.ends_with('.')
        || trimmed.chars().any(|ch| {
            ch.is_control()
                || ch.is_whitespace()
                || matches!(
                    ch,
                    '/' | '\\' | ':' | '&' | '|' | ';' | '^' | '%' | '$' | '`' | '<' | '>' | '"' | '\'' | '(' | ')' | '*' | '?' | '!'
                )
        })
    {
        return Err("安装包文件名不合法".into());
    }
    let base = Path::new(trimmed)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    if base.is_empty() || base != trimmed {
        return Err("安装包文件名不合法".into());
    }
    Ok(base.to_string())
}

#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
pub enum UpdateDownload {
    LocalFile(PathBuf),
    ReleaseUrl(String),
}

/// 零依赖 FIPS 180-4 SHA-256 流式校验器，用于核验下载的安装包完整性。
#[cfg_attr(
    any(not(feature = "desktop"), target_os = "android", target_os = "ios"),
    allow(dead_code)
)]
struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

#[cfg_attr(
    any(not(feature = "desktop"), target_os = "android", target_os = "ios"),
    allow(dead_code)
)]
impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for (i, &wi) in w.iter().enumerate() {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(wi);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64) * 8);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finish_hex(mut self) -> String {
        let total_bits = self.total_bits;
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&total_bits.to_be_bytes());
        let block = self.buf;
        self.compress(&block);
        let mut out = String::with_capacity(64);
        for word in self.state {
            use std::fmt::Write;
            let _ = write!(&mut out, "{word:08x}");
        }
        out
    }
}

#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
static DOWNLOAD_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
fn prune_old_installers(dir: &Path, keep: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let is_part = path
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.ends_with(".part"));
        if path != keep && path.is_file() && !is_part {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
fn download_file(url: &str, dest: &Path, expected_digest: Option<&str>) -> Result<(), String> {
    let url = validate_release_url(url)?;
    let ua = format!(
        "gp-ladder/{ver} (+https://github.com/{repo})",
        ver = current_version(),
        repo = github_repo()
    );
    let policy = reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 10 {
            return attempt.error("下载重定向次数过多");
        }
        if !is_allowed_download_redirect_url(attempt.url()) {
            return attempt.error("下载重定向到非受信地址");
        }
        attempt.follow()
    });
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(180))
        .no_gzip()
        .no_deflate()
        .redirect(policy)
        .user_agent(&ua)
        .build()
        .map_err(|e| format!("创建下载客户端失败: {e}"))?;
    let response = client
        .get(&url)
        .send()
        .map_err(|e| format!("下载安装包失败: {}", e.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("下载安装包 HTTP {status}"));
    }
    let expected_len = response.content_length();
    if let Some(len) = expected_len {
        if len == 0 || len > MAX_INSTALLER_BYTES {
            return Err("安装包体积异常".into());
        }
    }
    if let Some(dir) = dest.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("无法创建下载目录: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
        }
    }
    let seq = DOWNLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let part = dest.with_file_name(format!(".pkg.{}.{seq}.part", std::process::id()));
    let copy_result = (|| -> Result<(), String> {
        use std::io::Write;
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)
            .map_err(|e| format!("写入安装包失败: {e}"))?;
        let mut writer = std::io::BufWriter::with_capacity(256 * 1024, file);
        let mut limited = response.take(MAX_INSTALLER_BYTES + 1);
        let mut hasher = Sha256::new();
        let mut chunk = [0u8; 64 * 1024];
        let mut written = 0u64;
        loop {
            let n = limited
                .read(&mut chunk)
                .map_err(|e| format!("下载安装包中断: {e}"))?;
            if n == 0 {
                break;
            }
            written += n as u64;
            if written > MAX_INSTALLER_BYTES {
                return Err("安装包体积超过安全上限".into());
            }
            hasher.update(&chunk[..n]);
            writer
                .write_all(&chunk[..n])
                .map_err(|e| format!("写入安装包失败: {e}"))?;
        }
        writer.flush().map_err(|e| format!("写入安装包失败: {e}"))?;
        let file = writer
            .into_inner()
            .map_err(|e| format!("写入安装包失败: {}", e.error()))?;
        if written == 0 {
            return Err("下载的安装包为空".into());
        }
        if let Some(exp) = expected_len {
            if written != exp {
                return Err(format!("安装包下载不完整（预期 {exp} 字节，实际 {written} 字节）"));
            }
        }
        let actual_digest = format!("sha256:{}", hasher.finish_hex());
        if let Some(expected) = expected_digest.filter(|s| !s.is_empty()) {
            if actual_digest != expected {
                return Err(format!(
                    "安装包 SHA-256 校验失败，已中止安装（预期 {expected}，实际 {actual_digest}）"
                ));
            }
        }
        file.sync_data().map_err(|e| format!("写入安装包失败: {e}"))
    })();
    if let Err(err) = copy_result {
        let _ = fs::remove_file(&part);
        return Err(err);
    }
    if let Err(err) = crate::fsutil::replace_file(&part, dest) {
        let _ = fs::remove_file(&part);
        return Err(format!("保存安装包失败: {err}"));
    }
    if let Some(dir) = dest.parent() {
        prune_old_installers(dir, dest);
    }
    Ok(())
}

/// 下载当前平台安装包到应用私有缓存目录，校验 SHA-256 后交由桌面端 opener 安全打开。
#[cfg(all(feature = "desktop", not(any(target_os = "android", target_os = "ios"))))]
pub fn download_update_in(cache_dir: &Path) -> Result<UpdateDownload, String> {
    if DOWNLOAD_IN_PROGRESS
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("正在下载安装包，请稍候".into());
    }
    struct DownloadGuard;
    impl Drop for DownloadGuard {
        fn drop(&mut self) {
            DOWNLOAD_IN_PROGRESS.store(false, Ordering::Release);
        }
    }
    let _guard = DownloadGuard;
    let info = check_update(true)?;
    if !info.available {
        return Err("当前已是最新版本".into());
    }
    if info.asset_url.trim().is_empty() {
        if !info.html_url.trim().is_empty() {
            return Ok(UpdateDownload::ReleaseUrl(validate_release_url(
                &info.html_url,
            )?));
        }
        return Err("GitHub Release 中没有适合当前系统的安装包".into());
    }
    if info.asset_digest.trim().is_empty() {
        crate::applog::warn(
            "update",
            format!("Release 资产 {} 缺少 SHA-256 摘要，改为打开官方发布页手动下载", info.asset_name),
        );
        if !info.html_url.trim().is_empty() {
            return Ok(UpdateDownload::ReleaseUrl(validate_release_url(
                &info.html_url,
            )?));
        }
        return Err("安装包缺少 SHA-256 校验摘要，出于安全考虑已取消自动下载".into());
    }
    let name = safe_file_name(&info.asset_name)?;
    let dest: PathBuf = cache_dir.join("updates").join(&name);
    let expected = Some(info.asset_digest.as_str());
    crate::applog::info("update", format!("开始下载 {name}"));
    download_file(&info.asset_url, &dest, expected)?;
    crate::applog::info("update", format!("安装包已下载并完成 SHA-256 校验 {}", dest.display()));
    Ok(UpdateDownload::LocalFile(dest))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(name: &str) -> GithubAsset {
        GithubAsset {
            name: name.into(),
            browser_download_url: format!("https://example.invalid/{name}"),
            digest: Some(
                "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into(),
            ),
        }
    }

    #[test]
    fn parse_and_compare_semver() {
        assert_eq!(parse_semver("v0.1.0"), Some((0, 1, 0)));
        assert_eq!(parse_semver("1.2.3-beta"), Some((1, 2, 3)));
        assert!(is_newer("0.2.0", "0.1.0"));
        assert!(is_newer("v0.1.1", "0.1.0"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.1.0", "0.2.0"));
        assert!(!is_newer("not-a-version", "0.1.0"));
    }

    #[test]
    fn pick_platform_assets() {
        let assets = vec![
            asset("连涨天梯_0.2.0_aarch64.dmg"),
            asset("连涨天梯_0.2.0_x64.dmg"),
            asset("连涨天梯_0.2.0_x64-setup.exe"),
        ];
        assert_eq!(
            pick_asset(&assets, "macos-arm64").unwrap().name,
            "连涨天梯_0.2.0_aarch64.dmg"
        );
        assert_eq!(
            pick_asset(&assets, "macos-x64").unwrap().name,
            "连涨天梯_0.2.0_x64.dmg"
        );
        assert_eq!(
            pick_asset(&assets, "windows-x64").unwrap().name,
            "连涨天梯_0.2.0_x64-setup.exe"
        );
        assert!(pick_asset(&assets, "linux").is_none());

        let ascii = vec![
            asset("gp-ladder_0.2.0_aarch64.dmg"),
            asset("gp-ladder_0.2.0_x64.dmg"),
            asset("gp-ladder_0.2.0_x64-setup.exe"),
            asset("gp-ladder_0.2.0_aarch64.apk"),
            asset("gp-ladder_0.2.0_universal.apk"),
            asset("gp-ladder_0.2.0_aarch64.app.tar.gz"),
        ];
        assert_eq!(
            pick_asset(&ascii, "macos-arm64").unwrap().name,
            "gp-ladder_0.2.0_aarch64.dmg"
        );
        assert_eq!(
            pick_asset(&ascii, "macos-x64").unwrap().name,
            "gp-ladder_0.2.0_x64.dmg"
        );
        assert_eq!(
            pick_asset(&ascii, "windows-x64").unwrap().name,
            "gp-ladder_0.2.0_x64-setup.exe"
        );
        assert_eq!(
            pick_asset(&ascii, "android").unwrap().name,
            "gp-ladder_0.2.0_universal.apk"
        );
        assert!(pick_asset(&assets, "android").is_none());
    }

    #[test]
    fn from_release_marks_newer_and_skips_draft() {
        let rel = GithubRelease {
            tag_name: "v9.9.9".into(),
            name: "连涨天梯 v9.9.9".into(),
            body: "修复实体涨幅".into(),
            html_url: "https://github.com/uasier/gp-ladder/releases/tag/v9.9.9".into(),
            draft: false,
            prerelease: false,
            published_at: Some("2026-09-20T14:32:46Z".into()),
            assets: vec![asset("连涨天梯_9.9.9_aarch64.dmg")],
        };
        let info = from_release(&rel, "macos-arm64");
        assert!(info.available);
        assert_eq!(info.latest_version, "9.9.9");
        assert_eq!(info.asset_name, "连涨天梯_9.9.9_aarch64.dmg");

        let mut draft = rel;
        draft.draft = true;
        assert!(!from_release(&draft, "macos-arm64").available);
    }

    #[test]
    fn same_version_is_not_available() {
        let ver = current_version();
        let rel = GithubRelease {
            tag_name: format!("v{ver}"),
            name: String::new(),
            body: String::new(),
            html_url: String::new(),
            draft: false,
            prerelease: false,
            published_at: Some("2026-09-18T06:40:15Z".into()),
            assets: vec![],
        };
        let info = from_release(&rel, "macos-arm64");
        assert!(!info.available);
        assert_eq!(info.latest_version, ver);
    }

    #[test]
    fn safe_name_rejects_paths() {
        assert!(safe_file_name("连涨天梯_0.1.0_aarch64.dmg").is_ok());
        assert!(safe_file_name("../evil.exe").is_err());
        assert!(safe_file_name("").is_err());
    }

    fn sample_rel(tag: &str, draft: bool, pre: bool) -> GithubRelease {
        GithubRelease {
            tag_name: tag.into(),
            name: format!("连涨天梯 {tag}"),
            body: "更新说明".into(),
            html_url: format!("https://github.com/uasier/gp-ladder/releases/tag/{tag}"),
            draft,
            prerelease: pre,
            published_at: Some("2026-09-20T14:32:46Z".into()),
            assets: vec![],
        }
    }

    #[test]
    fn collect_releases_skips_drafts_and_marks_current() {
        let rows = collect_releases(
            vec![
                sample_rel("v0.2.1-rc", false, true),
                sample_rel("v0.2.0", false, false),
                sample_rel("v0.1.0", true, false),
            ],
            "0.2.0",
        );
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].version, "0.2.1-rc");
        assert!(rows[0].prerelease);
        assert!(!rows[0].latest);
        assert!(!rows[0].current);
        assert_eq!(rows[1].version, "0.2.0");
        assert!(rows[1].latest);
        assert!(rows[1].current);
        assert!(!rows[1].prerelease);
    }

    #[test]
    fn release_url_rejects_unsafe_schemes_and_control_chars() {
        assert!(validate_release_url("").is_err());
        assert!(validate_release_url("javascript:alert(1)").is_err());
        assert!(validate_release_url("file:///etc/passwd").is_err());
        assert!(validate_release_url("https://example.com/\nfoo").is_err());
    }

    #[test]
    fn repo_slug_validation_rejects_traversal_and_junk() {
        assert!(is_valid_repo_slug("uasier/gp-ladder"));
        assert!(is_valid_repo_slug("org_1/repo.name-2"));
        assert!(is_valid_repo_slug("org/.github"));
        assert!(!is_valid_repo_slug("../evil"));
        assert!(!is_valid_repo_slug("./evil"));
        assert!(!is_valid_repo_slug("owner/.."));
        assert!(!is_valid_repo_slug("owner/."));
        assert!(!is_valid_repo_slug("owner/a..b"));
        assert!(!is_valid_repo_slug("a/b/c"));
        assert!(!is_valid_repo_slug("onlyowner"));
        assert!(!is_valid_repo_slug("bad /repo"));
    }

    #[test]
    fn semver_prerelease_and_release_url_and_filename_hardening() {
        assert_eq!(parse_semver("1.2.foo"), None);
        assert_eq!(parse_semver("1.2.3.4"), None);
        assert!(is_newer("0.2.12", "0.2.12-rc.1"));
        assert!(!is_newer("0.2.12-rc.1", "0.2.12"));

        assert!(safe_file_name("setup&calc.exe").is_err());
        assert!(safe_file_name("pkg|bad.dmg").is_err());

        assert!(validate_release_url("https://github.com/uasier/gp-ladder/releases/download/v0.2.12/a.dmg").is_ok());
        assert!(validate_release_url("https://github.com/evil-owner/other-repo/releases/download/v1.0.0/a.dmg").is_err());
        assert!(validate_release_url("https://objects.githubusercontent.com/github-production-release-asset/a.dmg").is_err());
        assert!(is_allowed_download_redirect_url(
            &reqwest::Url::parse("https://objects.githubusercontent.com/github-production-release-asset/a.dmg").unwrap()
        ));
        assert!(!is_allowed_download_redirect_url(
            &reqwest::Url::parse("https://github.com/evil-owner/other-repo/releases/download/v1.0.0/a.dmg").unwrap()
        ));
        assert!(validate_release_url("https://uasier.github.io/gp-ladder/").is_ok());
        assert!(validate_release_url("https://uasier.github.io/other-site/").is_err());
        assert!(validate_release_url("https://gp.uasier.com/downloads/v0.2.12/a.dmg").is_err());
        assert!(validate_release_url("https://raw.githubusercontent.com/evil/a.dmg").is_err());
        assert!(validate_release_url("http://github.com/uasier/gp-ladder/releases/download/v0.2.12/a.dmg").is_err());
        assert!(validate_release_url("https://evil.example.com/a.dmg").is_err());
        assert!(validate_release_url("https://user@github.com/a.dmg").is_err());
    }

    #[test]
    fn sha256_matches_fips_test_vectors() {
        assert_eq!(
            Sha256::new().finish_hex(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        let mut h = Sha256::new();
        h.update(b"abc");
        assert_eq!(
            h.finish_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let mut h2 = Sha256::new();
        h2.update(b"abcdbcdecdefdefgefghfghighijhijk");
        h2.update(b"ijkljklmklmnlmnomnopnopq");
        assert_eq!(
            h2.finish_hex(),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }
}
