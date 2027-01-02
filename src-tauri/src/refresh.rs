use crate::applog;
use crate::board::BoardKind;
use crate::pipeline;
use crate::settings::AppSettings;
use crate::types::{RefreshEvent, Snapshot};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

pub type RefreshEmit = Arc<dyn Fn(&RefreshEvent) + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshSnapshot {
    pub session_id: u64,
    /// idle | running | done | error | cancelled
    pub phase: String,
    pub progress: String,
    pub error: Option<String>,
    pub seq: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub board: Option<BoardKind>,
}

impl Default for RefreshSnapshot {
    fn default() -> Self {
        Self {
            session_id: 0,
            phase: "idle".into(),
            progress: String::new(),
            error: None,
            seq: 0,
            board: None,
        }
    }
}

/// 预序列化后的 UTF-8 JSON 共享句柄：Web 侧经 `Bytes::from_owner` 零拷贝响应，桌面端经 `Response::new(String)` 免除重复序列化 5400 行 `BTreeMap`。
#[derive(Clone)]
pub struct SharedJson(Arc<str>);

impl SharedJson {
    #[cfg_attr(not(feature = "desktop"), allow(dead_code))]
    pub fn to_owned_string(&self) -> String {
        self.0.as_ref().to_owned()
    }
}

impl AsRef<[u8]> for SharedJson {
    fn as_ref(&self) -> &[u8] {
        self.0.as_bytes()
    }
}

struct CachedSnap {
    path: PathBuf,
    mtime: Option<SystemTime>,
    len: u64,
    snapshot: Arc<Snapshot>,
    #[cfg_attr(not(feature = "web"), allow(dead_code))]
    etag: String,
    json_str: OnceLock<SharedJson>,
}

impl CachedSnap {
    fn make_etag(board: BoardKind, mtime: Option<SystemTime>, len: u64, snap: &Snapshot) -> String {
        let nanos = mtime
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let mut h: u64 = 0xcbf29ce484222325;
        let mut mix = |bytes: &[u8]| {
            for &b in bytes {
                h ^= u64::from(b);
                h = h.wrapping_mul(0x100000001b3);
            }
            h ^= 0xff;
            h = h.wrapping_mul(0x100000001b3);
        };
        if let Some(ts) = snap.updated_at.as_deref() {
            mix(ts.as_bytes());
        }
        if let Some(qa) = snap.quote_at.as_deref() {
            mix(qa.as_bytes());
        }
        format!(
            "W/\"{}-{}-{}-{}-{:016x}\"",
            board.as_str(),
            len,
            nanos,
            snap.count,
            h
        )
    }

    fn new(board: BoardKind, path: PathBuf, mtime: Option<SystemTime>, len: u64, snapshot: Arc<Snapshot>) -> Self {
        let etag = Self::make_etag(board, mtime, len, snapshot.as_ref());
        Self {
            path,
            mtime,
            len,
            snapshot,
            etag,
            json_str: OnceLock::new(),
        }
    }

    fn serialized_json(&self) -> SharedJson {
        self.json_str
            .get_or_init(|| {
                let mut buf =
                    Vec::with_capacity(self.snapshot.rows.len().saturating_mul(1150).max(256));
                let _ = serde_json::to_writer(&mut buf, self.snapshot.as_ref());
                let text = String::from_utf8(buf).unwrap_or_else(|_| "{}".into());
                SharedJson(Arc::from(text))
            })
            .clone()
    }
}

struct RefreshInner {
    cancel: Arc<AtomicBool>,
    snapshot: RefreshSnapshot,
    worker: Option<JoinHandle<()>>,
    retired_workers: Vec<JoinHandle<()>>,
}

pub struct RefreshState {
    inner: Mutex<RefreshInner>,
    snap_cache: Mutex<HashMap<BoardKind, Arc<CachedSnap>>>,
}

impl RefreshState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(RefreshInner {
                cancel: Arc::new(AtomicBool::new(false)),
                snapshot: RefreshSnapshot::default(),
                worker: None,
                retired_workers: Vec::new(),
            }),
            snap_cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn job_snapshot(&self) -> RefreshSnapshot {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .snapshot
            .clone()
    }

    fn update<F: FnOnce(&mut RefreshSnapshot)>(&self, f: F) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        f(&mut g.snapshot);
        g.snapshot.seq = g.snapshot.seq.saturating_add(1);
    }

    fn store_snapshot_cache(&self, board: BoardKind, path: PathBuf, snapshot: Arc<Snapshot>) {
        let meta = fs::metadata(&path).ok();
        let mtime = meta.as_ref().and_then(|m| m.modified().ok());
        let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let mut cache = self.snap_cache.lock().unwrap_or_else(|e| e.into_inner());
        if meta.is_some() {
            cache.insert(board, Arc::new(CachedSnap::new(board, path, mtime, len, snapshot)));
        } else {
            cache.remove(&board);
        }
    }

    fn try_begin_session(&self, board: BoardKind, starting: &str) -> Option<(u64, Arc<AtomicBool>)> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if g.snapshot.phase == "running" {
            return None;
        }
        let id = g.snapshot.session_id.saturating_add(1);
        let flag = Arc::new(AtomicBool::new(false));
        g.cancel.store(true, Ordering::SeqCst);
        g.cancel = Arc::clone(&flag);
        g.snapshot.session_id = id;
        g.snapshot.phase = "running".into();
        g.snapshot.progress = starting.into();
        g.snapshot.error = None;
        g.snapshot.board = Some(board);
        g.snapshot.seq = g.snapshot.seq.saturating_add(1);
        Some((id, flag))
    }

    #[cfg(test)]
    fn begin_session(&self) -> (u64, Arc<AtomicBool>) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let id = g.snapshot.session_id.saturating_add(1);
        let flag = Arc::new(AtomicBool::new(false));
        g.cancel.store(true, Ordering::SeqCst);
        g.cancel = Arc::clone(&flag);
        g.snapshot.session_id = id;
        g.snapshot.phase = "running".into();
        g.snapshot.progress = "正在刷新榜单…".into();
        g.snapshot.error = None;
        g.snapshot.seq = g.snapshot.seq.saturating_add(1);
        (id, flag)
    }

    pub fn cancel_and_join(&self, timeout: Duration) {
        let _ = cancel_refresh(self, None);
        let handles = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mut list = std::mem::take(&mut g.retired_workers);
            if let Some(h) = g.worker.take() {
                list.push(h);
            }
            list
        };
        let deadline = Instant::now() + timeout;
        for handle in handles {
            while !handle.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(50));
            }
            if handle.is_finished() {
                let _ = handle.join();
            }
        }
    }
}

fn load_cached_snap(
    state: &RefreshState,
    settings: &AppSettings,
    board: BoardKind,
) -> Arc<CachedSnap> {
    let path = pipeline::cache_path(settings, board);
    let meta = fs::metadata(&path).ok();
    let mtime = meta.as_ref().and_then(|m| m.modified().ok());
    let len = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    if meta.is_some() {
        // 先克隆 Arc 后立即释放锁，绝不在持有 snap_cache 互斥锁期间序列化 5MB JSON。
        let cached_hit = {
            let cache = state.snap_cache.lock().unwrap_or_else(|e| e.into_inner());
            cache
                .get(&board)
                .filter(|entry| entry.path == path && entry.mtime == mtime && entry.len == len)
                .cloned()
        };
        if let Some(entry) = cached_hit {
            return entry;
        }
    }
    let snap = Arc::new(pipeline::load_snapshot(settings, board));
    // load_snapshot 若触发了无感回填并原子重写快照文件，须重新 stat 以匹配最新 mtime/len，防止下一次必未命中缓存。
    let after_meta = fs::metadata(&path).ok();
    let final_mtime = after_meta.as_ref().and_then(|m| m.modified().ok()).or(mtime);
    let final_len = after_meta.as_ref().map(|m| m.len()).unwrap_or(len);
    let entry = Arc::new(CachedSnap::new(board, path, final_mtime, final_len, snap));
    if after_meta.is_some() || meta.is_some() {
        let mut cache = state.snap_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.insert(board, Arc::clone(&entry));
    }
    entry
}

pub fn load_ladder(state: &RefreshState, settings: &AppSettings, board: BoardKind) -> Arc<Snapshot> {
    Arc::clone(&load_cached_snap(state, settings, board).snapshot)
}

#[cfg(feature = "desktop")]
pub fn load_ladder_json(state: &RefreshState, settings: &AppSettings, board: BoardKind) -> SharedJson {
    load_cached_snap(state, settings, board).serialized_json()
}

#[cfg(feature = "web")]
pub fn load_ladder_json_with_etag(
    state: &RefreshState,
    settings: &AppSettings,
    board: BoardKind,
) -> (SharedJson, String) {
    let entry = load_cached_snap(state, settings, board);
    (entry.serialized_json(), entry.etag.clone())
}

pub fn start_refresh(
    state: Arc<RefreshState>,
    settings: Arc<AppSettings>,
    board: BoardKind,
    emit: Option<RefreshEmit>,
) -> Result<(), String> {
    let starting = match board {
        BoardKind::Lxsz => "正在同步全市场行情与连涨趋势…",
        BoardKind::Zt => "正在计算涨停天梯…",
        BoardKind::Jjzt => "正在抓取昨日涨停今红…",
    };
    let Some((session_id, cancel)) = state.try_begin_session(board, starting) else {
        return Ok(());
    };
    // 先发出 running 事件，再启动工作线程，避免快速完成/失败事件先于 running 到达前端。
    if let Some(emit) = &emit {
        emit(&RefreshEvent {
            session_id,
            phase: "running".into(),
            progress: starting.into(),
            error: None,
            board: Some(board),
        });
    }
    let emit_clone = emit.clone();
    let state_for_thread = Arc::clone(&state);
    match thread::Builder::new()
        .name(format!("gp-refresh-{session_id}"))
        .spawn(move || {
            run_refresh(
                state_for_thread,
                settings,
                board,
                session_id,
                cancel,
                emit_clone,
            );
        }) {
        Ok(handle) => {
            let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            g.retired_workers.retain(|h| !h.is_finished());
            if let Some(prev) = g.worker.take() {
                if !prev.is_finished() {
                    g.retired_workers.push(prev);
                }
            }
            if g.snapshot.session_id == session_id {
                g.worker = Some(handle);
            } else if !handle.is_finished() {
                g.retired_workers.push(handle);
            }
            Ok(())
        }
        Err(err) => {
            let message = format!("无法启动刷新线程: {err}");
            state.update(|s| {
                if s.session_id == session_id {
                    s.phase = "error".into();
                    s.progress.clear();
                    s.error = Some(message.clone());
                }
            });
            if let Some(emit) = emit {
                emit(&RefreshEvent {
                    session_id,
                    phase: "error".into(),
                    progress: String::new(),
                    error: Some(message.clone()),
                    board: Some(board),
                });
            }
            Err(message)
        }
    }
}

struct PanicGuard {
    state: Arc<RefreshState>,
    board: BoardKind,
    session_id: u64,
    emit: Option<RefreshEmit>,
    settled: bool,
}

impl Drop for PanicGuard {
    fn drop(&mut self) {
        if self.settled {
            return;
        }
        let message = "刷新任务意外中止，请重试".to_string();
        let updated = {
            let mut g = self.state.inner.lock().unwrap_or_else(|e| e.into_inner());
            if g.snapshot.session_id == self.session_id && g.snapshot.phase == "running" {
                g.snapshot.phase = "error".into();
                g.snapshot.progress.clear();
                g.snapshot.error = Some(message.clone());
                g.snapshot.seq = g.snapshot.seq.saturating_add(1);
                true
            } else {
                false
            }
        };
        if updated {
            applog::error("refresh", &message);
            if let Some(emit) = &self.emit {
                emit(&RefreshEvent {
                    session_id: self.session_id,
                    phase: "error".into(),
                    progress: String::new(),
                    error: Some(message),
                    board: Some(self.board),
                });
            }
        }
    }
}

fn run_refresh(
    state: Arc<RefreshState>,
    settings: Arc<AppSettings>,
    board: BoardKind,
    session_id: u64,
    cancel: Arc<AtomicBool>,
    emit: Option<RefreshEmit>,
) {
    let mut panic_guard = PanicGuard {
        state: Arc::clone(&state),
        board,
        session_id,
        emit: emit.clone(),
        settled: false,
    };
    applog::info("refresh", format!("开始刷新{}（内置引擎）", board.title()));
    let emit_event = |phase: &str, progress: &str, error: Option<String>| {
        let updated = {
            let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
            let still_active = g.snapshot.session_id == session_id && g.snapshot.phase == "running";
            let blocked_by_cancel = matches!(phase, "running" | "done") && cancel.load(Ordering::SeqCst);
            if still_active && !blocked_by_cancel {
                g.snapshot.phase = phase.into();
                g.snapshot.progress = progress.into();
                g.snapshot.error = error.clone();
                g.snapshot.board = Some(board);
                g.snapshot.seq = g.snapshot.seq.saturating_add(1);
                true
            } else {
                false
            }
        };
        if updated {
            if let Some(emit) = &emit {
                emit(&RefreshEvent {
                    session_id,
                    phase: phase.into(),
                    progress: progress.into(),
                    error,
                    board: Some(board),
                });
            }
        }
    };

    let result = pipeline::run_refresh_with_meta(&settings, board, &cancel, |msg| {
        if !cancel.load(Ordering::SeqCst) {
            emit_event("running", msg, None);
        }
    });

    if cancel.load(Ordering::SeqCst) {
        emit_event("cancelled", "已取消", None);
        applog::warn("refresh", "刷新已取消");
        panic_guard.settled = true;
        return;
    }
    match result {
        Ok(outcome) => {
            let snap = outcome.snapshot;
            let progress = if outcome.reused_post_close {
                let d = outcome.market_date.as_deref().unwrap_or("最新");
                format!("已是 {d} 最新收盘数据（{} 只 · 跳过重复拉取）", snap.count)
            } else if board == BoardKind::Lxsz {
                let rising = snap
                    .rows
                    .iter()
                    .filter(|r| r.get("连涨天数").is_some_and(|v| v != "0" && !v.is_empty()))
                    .count();
                let suffix = if outcome.deferred_history_days > 0 {
                    format!(" · 另有 {} 天老历史将盘后渐进补齐", outcome.deferred_history_days)
                } else {
                    String::new()
                };
                match &snap.updated_at {
                    Some(ts) => format!(
                        "已增量更新全市场 {} 只（连涨 {} 只{suffix}） · {ts}",
                        snap.count, rising
                    ),
                    None => format!(
                        "已增量更新全市场 {} 只（连涨 {} 只{suffix}）",
                        snap.count, rising
                    ),
                }
            } else {
                match &snap.updated_at {
                    Some(ts) => format!("已更新 {} 只 · {ts}", snap.count),
                    None => format!("已更新 {} 只", snap.count),
                }
            };
            // 仅当本会话仍是活跃会话且未取消时才覆写缓存与裁剪共享日行情缓存，防止迟到的旧会话污染新会话。
            let still_current = {
                let g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
                g.snapshot.session_id == session_id
                    && g.snapshot.phase == "running"
                    && !cancel.load(Ordering::SeqCst)
            };
            if still_current {
                let cache_path = pipeline::cache_path(&settings, board);
                state.store_snapshot_cache(board, cache_path, Arc::new(snap));
                crate::market_db::trim_day_cache(125);
                crate::daily_quotes::trim_caches();
                crate::stock_character::trim_expired_caches();
                crate::holders::trim_expired_caches();
                emit_event("done", &progress, None);
                applog::info("refresh", progress);
            }
        }
        Err(err) if err == "已取消" => {
            emit_event("cancelled", "已取消", None);
            applog::warn("refresh", "刷新已取消");
        }
        Err(err) => {
            emit_event("error", "", Some(err.clone()));
            applog::error("refresh", err);
        }
    }
    panic_guard.settled = true;
}

pub fn cancel_refresh(state: &RefreshState, emit: Option<&RefreshEmit>) -> Result<(), String> {
    let cancelled_meta = {
        let mut g = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.cancel.store(true, Ordering::SeqCst);
        if g.snapshot.phase == "running" {
            g.snapshot.phase = "cancelled".into();
            g.snapshot.progress = "已取消".into();
            g.snapshot.seq = g.snapshot.seq.saturating_add(1);
            Some((g.snapshot.session_id, g.snapshot.board))
        } else {
            None
        }
    };
    if let Some((session_id, board)) = cancelled_meta {
        if let Some(emit) = emit {
            emit(&RefreshEvent {
                session_id,
                phase: "cancelled".into(),
                progress: "已取消".into(),
                error: None,
                board,
            });
        }
        applog::warn("refresh", "用户取消刷新");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn begin_session_increments() {
        let state = RefreshState::new();
        let (a, _) = state.begin_session();
        let (b, _) = state.begin_session();
        assert_eq!(a, 1);
        assert_eq!(b, 2);
        assert_eq!(state.job_snapshot().phase, "running");
    }

    #[test]
    fn try_begin_session_prevents_concurrent_runs_and_recovers_after_cancel() {
        let state = RefreshState::new();
        let (first, flag) = state.try_begin_session(BoardKind::Lxsz, "开始").unwrap();
        assert_eq!(first, 1);
        assert!(state.try_begin_session(BoardKind::Zt, "并发").is_none());
        cancel_refresh(&state, None).unwrap();
        assert!(flag.load(Ordering::SeqCst));
        let (second, _) = state.try_begin_session(BoardKind::Zt, "再次开始").unwrap();
        assert_eq!(second, 2);
        assert_eq!(state.job_snapshot().board, Some(BoardKind::Zt));
    }

    #[test]
    fn cached_snap_etag_reflects_updated_at_and_quote_at_contents() {
        let mut s1 = Snapshot::empty();
        s1.updated_at = Some("2026-10-19 14:30:00".into());
        s1.quote_at = Some("2026-10-19 14:29:50".into());
        let mut s2 = s1.clone();
        s2.updated_at = Some("2026-10-19 14:31:00".into());
        let e1 = CachedSnap::make_etag(BoardKind::Lxsz, None, 1024, &s1);
        let e2 = CachedSnap::make_etag(BoardKind::Lxsz, None, 1024, &s2);
        assert_ne!(e1, e2);
    }
}
