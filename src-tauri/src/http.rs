//! 内置 HTTP 客户端：复用连接池，不依赖本机 Python，请求直接由 App 发出。

use encoding_rs::{Encoding, GBK};
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use std::io::Read;
use std::sync::OnceLock;
use std::time::Duration;

pub const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_RESPONSE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_PREALLOC_BYTES: usize = 4 * 1024 * 1024;

fn build_pooled_client(trust_env: bool, http1_only: bool) -> Result<Client, String> {
    let mut builder = Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .pool_idle_timeout(POOL_IDLE_TIMEOUT)
        .pool_max_idle_per_host(24)
        .tcp_keepalive(Some(Duration::from_secs(30)))
        .user_agent(USER_AGENT)
        .gzip(true)
        .deflate(true);
    if !trust_env {
        builder = builder.no_proxy();
    }
    if http1_only {
        builder = builder.http1_only();
    }
    builder.build().map_err(|e| format!("创建 HTTP 客户端失败: {e}"))
}

pub fn client(trust_env: bool) -> Result<&'static Client, String> {
    static PROXY_CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
    static DIRECT_CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
    let slot = if trust_env {
        &PROXY_CLIENT
    } else {
        &DIRECT_CLIENT
    };
    slot.get_or_init(|| build_pooled_client(trust_env, false))
        .as_ref()
        .map_err(Clone::clone)
}

pub fn http1_client(trust_env: bool) -> Result<&'static Client, String> {
    static PROXY_H1: OnceLock<Result<Client, String>> = OnceLock::new();
    static DIRECT_H1: OnceLock<Result<Client, String>> = OnceLock::new();
    let slot = if trust_env { &PROXY_H1 } else { &DIRECT_H1 };
    slot.get_or_init(|| build_pooled_client(trust_env, true))
        .as_ref()
        .map_err(Clone::clone)
}

pub fn trust_env_candidates() -> &'static [bool] {
    let has_proxy = [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
    ]
    .iter()
    .any(|key| std::env::var_os(key).is_some_and(|v| !v.is_empty()));
    if has_proxy {
        &[true, false]
    } else {
        &[false]
    }
}

fn header_map(pairs: &[(&str, &str)]) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    for (k, v) in pairs {
        let name = HeaderName::from_bytes(k.as_bytes()).map_err(|e| e.to_string())?;
        let value = HeaderValue::from_str(v).map_err(|e| e.to_string())?;
        map.insert(name, value);
    }
    Ok(map)
}

pub(crate) fn read_bounded(response: reqwest::blocking::Response) -> Result<Vec<u8>, String> {
    let prealloc = match response.content_length() {
        Some(len) if len > MAX_RESPONSE_BYTES => {
            return Err(format!("响应体过大（{len} 字节）"));
        }
        Some(len) => (len as usize).min(MAX_PREALLOC_BYTES),
        None => 8 * 1024,
    };
    let mut buf = Vec::with_capacity(prealloc);
    let limit = MAX_RESPONSE_BYTES + 1;
    response
        .take(limit)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取响应失败: {e}"))?;
    if buf.len() as u64 > MAX_RESPONSE_BYTES {
        return Err("响应体超过大小上限".into());
    }
    Ok(buf)
}

fn decode_body(bytes: &[u8], content_type: Option<&str>) -> String {
    if let Some(ct) = content_type {
        for part in ct.split(';').skip(1) {
            let trimmed = part.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim().eq_ignore_ascii_case("charset") {
                    let name = v.trim().trim_matches('"');
                    if let Some(enc) = Encoding::for_label(name.as_bytes()) {
                        return enc.decode(bytes).0.into_owned();
                    }
                }
            }
        }
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    GBK.decode(bytes).0.into_owned()
}

pub fn get_bytes(
    url: &str,
    headers: &[(&str, &str)],
    timeout: Duration,
    trust_env: bool,
) -> Result<(Vec<u8>, Option<String>), String> {
    let http_client = client(trust_env)?;
    let response = http_client
        .get(url)
        .timeout(timeout)
        .headers(header_map(headers)?)
        .send()
        .map_err(|e| format!("请求失败: {}", e.without_url()))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(ToOwned::to_owned);
    let bytes = read_bounded(response)?;
    Ok((bytes, content_type))
}

pub fn get_text_cancelable(
    url: &str,
    headers: &[(&str, &str)],
    timeout: Duration,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<String, String> {
    let mut last = String::new();
    for &trust_env in trust_env_candidates() {
        if cancel.is_some_and(|c| c.load(std::sync::atomic::Ordering::SeqCst)) {
            return Err("已取消".into());
        }
        match get_bytes(url, headers, timeout, trust_env) {
            Ok((bytes, ct)) => return Ok(decode_body(&bytes, ct.as_deref())),
            Err(err) => last = err,
        }
    }
    Err(last)
}

fn sleep_cancelable(total: Duration, cancel: Option<&std::sync::atomic::AtomicBool>) -> bool {
    let start = std::time::Instant::now();
    while start.elapsed() < total {
        if cancel.is_some_and(|c| c.load(std::sync::atomic::Ordering::SeqCst)) {
            return true;
        }
        let remain = total.saturating_sub(start.elapsed());
        std::thread::sleep(remain.min(Duration::from_millis(50)));
    }
    cancel.is_some_and(|c| c.load(std::sync::atomic::Ordering::SeqCst))
}

pub fn get_json(
    url: &str,
    query: &[(&str, String)],
    headers: &[(&str, &str)],
    timeout: Duration,
    trust_env: bool,
) -> Result<serde_json::Value, String> {
    get_json_cancelable(url, query, headers, timeout, trust_env, None)
}

pub fn get_json_cancelable(
    url: &str,
    query: &[(&str, String)],
    headers: &[(&str, &str)],
    timeout: Duration,
    trust_env: bool,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<serde_json::Value, String> {
    let is_cancelled = || cancel.is_some_and(|c| c.load(std::sync::atomic::Ordering::SeqCst));
    if is_cancelled() {
        return Err("已取消".into());
    }
    let http_client = client(trust_env)?;
    let hdrs = header_map(headers)?;
    let mut attempt = 0u8;
    loop {
        if is_cancelled() {
            return Err("已取消".into());
        }
        attempt += 1;
        let send = http_client
            .get(url)
            .timeout(timeout)
            .query(query)
            .headers(hdrs.clone())
            .send();
        let response = match send {
            Ok(resp) => resp,
            Err(err)
                if attempt < 2
                    && (err.is_timeout() || err.is_connect() || err.is_request() || err.is_body()) =>
            {
                if sleep_cancelable(Duration::from_millis(250), cancel) {
                    return Err("已取消".into());
                }
                continue;
            }
            Err(err) => {
                if is_cancelled() {
                    return Err("已取消".into());
                }
                return Err(format!("请求失败: {}", err.without_url()));
            }
        };
        if is_cancelled() {
            return Err("已取消".into());
        }
        let status = response.status();
        let retryable = matches!(status.as_u16(), 429 | 500 | 502 | 503 | 504);
        if retryable && attempt < 2 {
            drop(response);
            if sleep_cancelable(Duration::from_millis(300), cancel) {
                return Err("已取消".into());
            }
            continue;
        }
        if !status.is_success() {
            return Err(format!("HTTP {status}"));
        }
        let bytes = match read_bounded(response) {
            Ok(b) => b,
            Err(_) if attempt < 2 => {
                if sleep_cancelable(Duration::from_millis(250), cancel) {
                    return Err("已取消".into());
                }
                continue;
            }
            Err(err) => return Err(err),
        };
        return serde_json::from_slice(&bytes).map_err(|e| format!("解析 JSON 失败: {e}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decode_body_handles_case_insensitive_charset() {
        let (gbk_bytes, _, _) = GBK.encode("连涨天梯");
        let decoded = decode_body(&gbk_bytes, Some("text/html; CHARSET=\"GBK\""));
        assert_eq!(decoded, "连涨天梯");
    }
}
