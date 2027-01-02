use crate::fsutil;
use serde::Serialize;
use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MEM_CAP: usize = 1500;
const ROTATE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_SOURCE_CHARS: usize = 32;
const MAX_MESSAGE_CHARS: usize = 2000;
const FLUSH_INTERVAL: Duration = Duration::from_secs(1);
const ROTATE_RETRY_COOLDOWN: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub ts: i64,
    pub level: String,
    pub source: String,
    pub message: String,
}

pub type LogEmit = Arc<dyn Fn(&LogEntry) + Send + Sync>;

struct LogState {
    entries: VecDeque<LogEntry>,
    file: Option<BufWriter<File>>,
    written_bytes: u64,
    last_flush: Instant,
    last_rotate_attempt: Option<Instant>,
    flushed_to_file: bool,
    path: Option<PathBuf>,
    emit: Option<LogEmit>,
}

static STATE: OnceLock<Mutex<LogState>> = OnceLock::new();

fn state() -> &'static Mutex<LogState> {
    STATE.get_or_init(|| {
        Mutex::new(LogState {
            entries: VecDeque::new(),
            file: None,
            written_bytes: 0,
            last_flush: Instant::now(),
            last_rotate_attempt: None,
            flushed_to_file: false,
            path: None,
            emit: None,
        })
    })
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_level(level: &str) -> &'static str {
    match level.trim().to_ascii_lowercase().as_str() {
        "error" => "error",
        "warn" | "warning" => "warn",
        "debug" => "debug",
        _ => "info",
    }
}

fn sanitize_single_line(input: &str, max_chars: usize) -> String {
    let mut out = String::with_capacity(input.len().min(max_chars));
    let mut chars = input.chars().peekable();
    let mut count = 0usize;
    while let Some(ch) = chars.next() {
        if count >= max_chars {
            break;
        }
        // 剥离 ANSI ESC 序列（如 \x1b[31m）
        if ch == '\x1b' {
            if chars.peek() == Some(&'[') {
                let _ = chars.next();
                for esc in chars.by_ref() {
                    if ('@'..='~').contains(&esc) {
                        break;
                    }
                }
            }
            continue;
        }
        if ch == '\n' {
            out.push_str(" | ");
            count += 3;
        } else if ch == '\r' || ch.is_control() {
            if ch == '\t' {
                out.push(' ');
                count += 1;
            }
        } else {
            out.push(ch);
            count += 1;
        }
    }
    out
}

fn level_upper(level: &str) -> &'static str {
    match level {
        "error" => "ERROR",
        "warn" => "WARN",
        "debug" => "DEBUG",
        _ => "INFO",
    }
}

fn format_line(entry: &LogEntry) -> String {
    format!(
        "{} {:<5} [{}] {}\n",
        format_ts(entry.ts),
        level_upper(&entry.level),
        entry.source,
        entry.message
    )
}

fn format_ts(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let milli = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let h = tod / 3600;
    let m = (tod % 3600) / 60;
    let s = tod % 60;
    let (y, mo, d) = civil_from_days(days);
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}.{milli:03}Z")
}

/// Unix 天数 → UTC 年月日（Howard Hinnant 算法）。
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y as i32, m, d)
}

/// 将日志落到指定文件；可重复调用（Web 与桌面各自在启动时绑定一次）。
pub fn attach_path(path: PathBuf) {
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    rotate_if_needed(&path);
    let opened = OpenOptions::new().create(true).append(true).open(&path).ok();
    let initial_bytes = opened
        .as_ref()
        .and_then(|f| f.metadata().ok())
        .map(|m| m.len())
        .unwrap_or(0);

    {
        let mut g = state().lock().unwrap_or_else(|e| e.into_inner());
        let st = &mut *g;
        let same_path = st.path.as_ref() == Some(&path);
        st.path = Some(path.clone());
        st.file = opened.map(BufWriter::new);
        st.written_bytes = initial_bytes;
        if !(same_path && st.flushed_to_file) {
            if let Some(f) = st.file.as_mut() {
                for entry in &st.entries {
                    let line = format_line(entry);
                    if f.write_all(line.as_bytes()).is_ok() {
                        st.written_bytes = st.written_bytes.saturating_add(line.len() as u64);
                    }
                }
                let _ = f.flush();
                st.flushed_to_file = true;
            }
        }
    }
    info("app", format!("日志文件 {}", path.display()));
}

/// 主动将内存缓冲中的日志刷盘（应用优雅退出前调用，避免丢失最后 1 秒日志）。
pub fn flush() {
    let mut g = state().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(f) = g.file.as_mut() {
        let _ = f.flush();
    }
    g.last_flush = Instant::now();
}

#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn set_emitter(emit: LogEmit) {
    let mut g = state().lock().unwrap_or_else(|e| e.into_inner());
    g.emit = Some(emit);
}

fn rotate_if_needed(path: &Path) {
    if let Ok(meta) = fs::metadata(path) {
        if meta.len() >= ROTATE_BYTES {
            let bak = path.with_extension("log.1");
            let _ = fsutil::replace_file(path, &bak);
        }
    }
}

pub fn log(level: &str, source: &str, message: impl Into<String>) {
    let norm_level = normalize_level(level);
    let clean_source = sanitize_single_line(source.trim(), MAX_SOURCE_CHARS);
    let clean_source = if clean_source.is_empty() {
        "app".to_string()
    } else {
        clean_source
    };
    let clean_message = sanitize_single_line(&message.into(), MAX_MESSAGE_CHARS);
    let entry = LogEntry {
        ts: now_ms(),
        level: norm_level.to_string(),
        source: clean_source,
        message: clean_message,
    };
    let line = format_line(&entry);
    let urgent_flush = matches!(norm_level, "error" | "warn");
    let emit: Option<LogEmit> = {
        let mut g = state().lock().unwrap_or_else(|e| e.into_inner());
        let st = &mut *g;
        let rotate_ready = st
            .last_rotate_attempt
            .is_none_or(|at| at.elapsed() >= ROTATE_RETRY_COOLDOWN);
        if (st.file.is_none() || st.written_bytes >= ROTATE_BYTES) && rotate_ready {
            if let Some(path) = st.path.clone() {
                st.last_rotate_attempt = Some(Instant::now());
                if let Some(mut f) = st.file.take() {
                    let _ = f.flush();
                }
                rotate_if_needed(&path);
                let reopened = OpenOptions::new().create(true).append(true).open(&path).ok();
                st.written_bytes = reopened
                    .as_ref()
                    .and_then(|f| f.metadata().ok())
                    .map(|m| m.len())
                    .unwrap_or(0);
                st.file = reopened.map(BufWriter::new);
                st.last_flush = Instant::now();
            }
        }
        if let Some(f) = st.file.as_mut() {
            if f.write_all(line.as_bytes()).is_ok() {
                st.written_bytes = st.written_bytes.saturating_add(line.len() as u64);
            }
            if urgent_flush || st.last_flush.elapsed() >= FLUSH_INTERVAL {
                let _ = f.flush();
                st.last_flush = Instant::now();
            }
        }
        st.entries.push_back(entry.clone());
        while st.entries.len() > MEM_CAP {
            st.entries.pop_front();
        }
        if entry.level != "debug" {
            st.emit.clone()
        } else {
            None
        }
    };
    if let Some(emit) = emit {
        emit(&entry);
    }
}

pub fn info(source: &str, message: impl Into<String>) {
    log("info", source, message);
}

pub fn warn(source: &str, message: impl Into<String>) {
    log("warn", source, message);
}

pub fn error(source: &str, message: impl Into<String>) {
    log("error", source, message);
}

pub fn snapshot(limit: usize) -> Vec<LogEntry> {
    let n = limit.clamp(1, MEM_CAP);
    let g = state().lock().unwrap_or_else(|e| e.into_inner());
    g.entries
        .iter()
        .rev()
        .take(n)
        .cloned()
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect()
}

pub fn log_path() -> Option<PathBuf> {
    state().lock().unwrap_or_else(|e| e.into_inner()).path.clone()
}

#[cfg(test)]
mod tests {
    use super::{civil_from_days, normalize_level, sanitize_single_line};

    #[test]
    fn unix_epoch_is_1970_01_01() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
    }

    #[test]
    fn sanitize_strips_ansi_and_control_chars_and_normalizes_level() {
        assert_eq!(
            sanitize_single_line("\x1b[31merr\x1b[0m\r\nline2\x07\tok", 100),
            "err | line2 ok"
        );
        assert_eq!(sanitize_single_line("abcdef", 4), "abcd");
        assert_eq!(normalize_level("WARNING"), "warn");
        assert_eq!(normalize_level("ERROR"), "error");
        assert_eq!(normalize_level("bogus"), "info");
    }
}
