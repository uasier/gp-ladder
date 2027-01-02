use crate::applog;
use crate::board::BoardKind;
use crate::deepseek;
use crate::refresh::{self, RefreshState};
use crate::service;
use crate::settings::{self, SettingsPatch, SettingsState};
use crate::stock_pick;
use crate::types::ExportRequest;
use crate::update;
use crate::watchlist;
use crate::workspace;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Query, Request, State};
use axum::http::header::{
    AUTHORIZATION, CACHE_CONTROL, CONTENT_SECURITY_POLICY, CONTENT_TYPE, ETAG, HeaderValue, HOST,
    IF_NONE_MATCH, ORIGIN, REFERRER_POLICY, X_CONTENT_TYPE_OPTIONS, X_FRAME_OPTIONS,
};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_core::Stream;
use serde::Deserialize;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tower_http::compression::CompressionLayer;
use tower_http::CompressionLevel;
use tower_http::services::{ServeDir, ServeFile};

const MAX_WEB_EXPORT_FILES: usize = 50;
const MAX_AI_CONCURRENCY: usize = 2;

#[derive(Clone)]
pub struct AppState {
    refresh: Arc<RefreshState>,
    settings: Arc<SettingsState>,
    settings_path: PathBuf,
    exports_dir: PathBuf,
    watchlist: Arc<watchlist::WatchlistStore>,
    ai_slots: Arc<Semaphore>,
    port: u16,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn bad(msg: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message: msg.into(),
        }
    }

    fn status(status: StatusCode, msg: impl Into<String>) -> Self {
        Self {
            status,
            message: msg.into(),
        }
    }
}

impl From<String> for ApiError {
    fn from(message: String) -> Self {
        let status = if message.contains("暂时不可用")
            || message.contains("暂时无法访问")
            || message.contains("请求失败")
            || message.contains("GitHub API")
        {
            StatusCode::BAD_GATEWAY
        } else {
            StatusCode::BAD_REQUEST
        };
        Self { status, message }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(json!({ "error": self.message }));
        (self.status, body).into_response()
    }
}

async fn block_in<T, F>(f: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| ApiError::status(StatusCode::INTERNAL_SERVER_ERROR, "后台任务执行异常"))?
        .map_err(ApiError::from)
}

async fn health(State(st): State<AppState>) -> Json<Value> {
    Json(json!({
        "ok": true,
        "port": st.port,
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

#[derive(Deserialize, Default)]
struct BoardQuery {
    board: Option<String>,
}

fn if_none_match_hits(headers: &HeaderMap, etag: &str) -> bool {
    let Some(raw) = headers.get(IF_NONE_MATCH).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let target = etag.trim().strip_prefix("W/").unwrap_or(etag.trim());
    raw.split(',').any(|part| {
        let candidate = part.trim();
        candidate == "*" || candidate.strip_prefix("W/").unwrap_or(candidate) == target
    })
}

async fn get_snapshot(
    State(st): State<AppState>,
    Query(q): Query<BoardQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let cfg = st.settings.get()?;
    let state = Arc::clone(&st.refresh);
    let kind = BoardKind::parse(q.board.as_deref());
    let (bytes, etag) =
        block_in(move || Ok(refresh::load_ladder_json_with_etag(state.as_ref(), &cfg, kind)))
            .await?;
    let etag_val = HeaderValue::from_str(&etag).ok();
    if if_none_match_hits(&headers, &etag) {
        let mut res = StatusCode::NOT_MODIFIED.into_response();
        let h = res.headers_mut();
        if let Some(val) = etag_val {
            h.insert(ETAG, val);
        }
        h.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        return Ok(res);
    }
    let mut res = (
        [(CONTENT_TYPE, HeaderValue::from_static("application/json"))],
        Bytes::from_owner(bytes),
    )
        .into_response();
    let h = res.headers_mut();
    if let Some(val) = etag_val {
        h.insert(ETAG, val);
    }
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(res)
}

async fn start_refresh(
    State(st): State<AppState>,
    Query(q): Query<BoardQuery>,
) -> Result<StatusCode, ApiError> {
    let settings = st.settings.get()?;
    let state = Arc::clone(&st.refresh);
    let kind = BoardKind::parse(q.board.as_deref());
    refresh::start_refresh(state, settings, kind, None).map_err(ApiError::from)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn cancel_refresh(State(st): State<AppState>) -> Result<StatusCode, ApiError> {
    refresh::cancel_refresh(st.refresh.as_ref(), None)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn refresh_snapshot(State(st): State<AppState>) -> Json<refresh::RefreshSnapshot> {
    Json(st.refresh.job_snapshot())
}

async fn get_settings(State(st): State<AppState>) -> Result<Json<settings::SettingsView>, ApiError> {
    Ok(Json(settings::view(st.settings.get()?.as_ref())))
}

async fn get_watchlist(
    State(st): State<AppState>,
) -> Result<Json<watchlist::WatchlistView>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.list()).await.map(Json)
}

async fn add_watchlist(
    State(st): State<AppState>,
    Json(input): Json<watchlist::AddWatchInput>,
) -> Result<Json<watchlist::WatchlistView>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.add(input)).await.map(Json)
}

async fn update_watchlist(
    State(st): State<AppState>,
    Json(input): Json<watchlist::UpdateWatchInput>,
) -> Result<Json<watchlist::WatchlistView>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.update(input)).await.map(Json)
}

#[derive(Deserialize)]
struct RemoveWatchBody {
    code: String,
}

async fn remove_watchlist(
    State(st): State<AppState>,
    Json(body): Json<RemoveWatchBody>,
) -> Result<Json<watchlist::WatchlistView>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.remove(&body.code)).await.map(Json)
}

#[derive(Deserialize)]
struct BatchAddWatchBody {
    items: Vec<watchlist::AddWatchInput>,
}

async fn batch_add_watchlist(
    State(st): State<AppState>,
    Json(body): Json<BatchAddWatchBody>,
) -> Result<Json<watchlist::BatchAddResult>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.batch_add(body.items)).await.map(Json)
}

#[derive(Deserialize)]
struct BatchRemoveWatchBody {
    codes: Vec<String>,
}

async fn batch_remove_watchlist(
    State(st): State<AppState>,
    Json(body): Json<BatchRemoveWatchBody>,
) -> Result<Json<watchlist::WatchlistView>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.batch_remove(&body.codes)).await.map(Json)
}

#[derive(Deserialize)]
struct BatchGroupWatchBody {
    codes: Vec<String>,
    group: String,
}

async fn batch_group_watchlist(
    State(st): State<AppState>,
    Json(body): Json<BatchGroupWatchBody>,
) -> Result<Json<watchlist::WatchlistView>, ApiError> {
    let store = Arc::clone(&st.watchlist);
    block_in(move || store.batch_update_group(&body.codes, &body.group))
        .await
        .map(Json)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WatchQuoteBody {
    #[serde(default)]
    codes: Vec<String>,
}

async fn watchlist_quotes(
    State(st): State<AppState>,
    Json(body): Json<WatchQuoteBody>,
) -> Result<Json<Vec<crate::quotes::CodeQuote>>, ApiError> {
    let cfg = st.settings.get()?;
    let store = Arc::clone(&st.watchlist);
    block_in(move || service::refresh_watchlist_quotes(&store, &cfg, &body.codes))
        .await
        .map(Json)
}

async fn save_settings(
    State(st): State<AppState>,
    Json(patch): Json<SettingsPatch>,
) -> Result<Json<settings::SettingsView>, ApiError> {
    let settings = Arc::clone(&st.settings);
    let path = st.settings_path.clone();
    block_in(move || {
        let next = settings.update_and_save(&path, patch)?;
        applog::info("settings", format!("已保存设置  max_pages={}", next.max_pages));
        Ok(settings::view(&next))
    })
    .await
    .map(Json)
}

async fn probe_runtime(
    State(st): State<AppState>,
) -> Result<Json<settings::SettingsView>, ApiError> {
    Ok(Json(settings::view(st.settings.get()?.as_ref())))
}

async fn export_snapshot(
    State(st): State<AppState>,
    Json(body): Json<ExportRequest>,
) -> Result<Json<crate::types::ExportResult>, ApiError> {
    let cfg = st.settings.get()?;
    let refresh = Arc::clone(&st.refresh);
    let kind = BoardKind::parse(body.board.as_deref());
    let exports_dir = st.exports_dir.clone();
    let date = body.date.clone();
    let dest = crate::export::ensure_export_ext(
        &crate::export::safe_web_export_path(&exports_dir, &body.path)?,
        &body.format,
    );
    block_in(move || {
        let res = service::export_snapshot_to_path(
            refresh.as_ref(),
            &cfg,
            kind,
            date.as_deref(),
            &dest,
            &body.format,
        )?;
        crate::export::prune_exports_dir(&exports_dir, MAX_WEB_EXPORT_FILES);
        Ok(res)
    })
    .await
    .map(Json)
}

#[derive(Deserialize, Default)]
struct ExportDownloadQuery {
    name: Option<String>,
}

async fn download_exported_file(
    State(st): State<AppState>,
    Query(q): Query<ExportDownloadQuery>,
) -> Result<Response, ApiError> {
    let raw = q.name.as_deref().unwrap_or("").trim();
    if raw.is_empty()
        || raw.contains('/')
        || raw.contains('\\')
        || raw.starts_with('.')
        || raw.contains("..")
    {
        return Err(ApiError::bad("非法导出文件名"));
    }
    let target = st.exports_dir.join(raw);
    let bytes = tokio::fs::read(&target)
        .await
        .map_err(|_| ApiError::status(StatusCode::NOT_FOUND, "导出文件不存在或已过期"))?;
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "html" => "text/html; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    };
    let safe_ascii: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let mut encoded = String::with_capacity(raw.len() * 3);
    for b in raw.as_bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            encoded.push(*b as char);
        } else {
            encoded.push_str(&format!("%{b:02X}"));
        }
    }
    let disposition = format!("attachment; filename=\"{safe_ascii}\"; filename*=UTF-8''{encoded}");
    let mut res = ([(CONTENT_TYPE, HeaderValue::from_static(mime))], bytes).into_response();
    if let Ok(val) = HeaderValue::from_str(&disposition) {
        res.headers_mut()
            .insert(axum::http::header::CONTENT_DISPOSITION, val);
    }
    res.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}

struct CancelOnDropSseStream {
    rx: tokio::sync::mpsc::Receiver<Result<Event, Infallible>>,
    cancel: Arc<AtomicBool>,
}

impl Drop for CancelOnDropSseStream {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::SeqCst);
    }
}

impl Stream for CancelOnDropSseStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

async fn analyze_stock_stream(
    State(st): State<AppState>,
    Json(request): Json<deepseek::AnalyzeRequest>,
) -> Result<Response, ApiError> {
    let permit = st
        .ai_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::status(StatusCode::TOO_MANY_REQUESTS, "当前已有 AI 分析任务在运行，请稍候再试"))?;
    let cfg = st.settings.get()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let cancel_for_worker = Arc::clone(&cancel);
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, Infallible>>(64);
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let outcome = deepseek::analyze_stock_stream(&cfg, request, &cancel_for_worker, |delta| {
            let ev = Event::default()
                .event("delta")
                .data(json!({ "delta": delta }).to_string());
            if tx.blocking_send(Ok(ev)).is_err() {
                cancel_for_worker.store(true, Ordering::SeqCst);
            }
        });
        match outcome {
            Ok(result) => {
                if let Ok(payload) = serde_json::to_string(&result) {
                    let _ = tx.blocking_send(Ok(Event::default().event("done").data(payload)));
                }
            }
            Err(err) => {
                let _ = tx.blocking_send(Ok(Event::default()
                    .event("error")
                    .data(json!({ "error": err }).to_string())));
            }
        }
    });
    Ok(Sse::new(CancelOnDropSseStream { rx, cancel })
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)).text("ping"))
        .into_response())
}

async fn analyze_stock(
    State(st): State<AppState>,
    Json(request): Json<deepseek::AnalyzeRequest>,
) -> Result<Json<deepseek::AnalyzeResult>, ApiError> {
    let permit = st
        .ai_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::status(StatusCode::TOO_MANY_REQUESTS, "当前已有 AI 分析任务在运行，请稍候再试"))?;
    let cfg = st.settings.get()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let _drop_guard = CancelOnDropFlag(Arc::clone(&cancel));
    let cancel_worker = Arc::clone(&cancel);
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        deepseek::analyze_stock_stream(&cfg, request, &cancel_worker, |_| {})
    })
    .await
    .map_err(|e| ApiError::status(StatusCode::INTERNAL_SERVER_ERROR, format!("任务调度异常: {e}")))?
    .map(Json)
    .map_err(ApiError::bad)
}

struct CancelOnDropFlag(Arc<AtomicBool>);

impl Drop for CancelOnDropFlag {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

async fn pick_stocks(
    State(st): State<AppState>,
    Json(request): Json<stock_pick::StockPickRequest>,
) -> Result<Json<stock_pick::StockPickResult>, ApiError> {
    let permit = st
        .ai_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::status(StatusCode::TOO_MANY_REQUESTS, "当前已有 AI 选股任务在运行，请稍候再试"))?;
    let cfg = st.settings.get()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let _drop_guard = CancelOnDropFlag(Arc::clone(&cancel));
    let cancel_worker = Arc::clone(&cancel);
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        stock_pick::pick_stocks_cancelable(&cfg, request, &cancel_worker)
    })
    .await
    .map_err(|e| ApiError::status(StatusCode::INTERNAL_SERVER_ERROR, format!("任务调度异常: {e}")))?
    .map(Json)
    .map_err(ApiError::bad)
}

#[derive(Deserialize, Default)]
struct LimitQuery {
    limit: Option<u32>,
}

#[derive(Deserialize)]
struct LogWriteBody {
    level: String,
    source: String,
    message: String,
}

async fn get_app_logs(Query(q): Query<LimitQuery>) -> Json<Vec<applog::LogEntry>> {
    let limit = q.limit.unwrap_or(500) as usize;
    Json(applog::snapshot(limit))
}

async fn get_app_log_path() -> Result<Json<Value>, ApiError> {
    let path = applog::log_path()
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| ApiError::bad("日志文件尚未就绪"))?;
    Ok(Json(json!({ "path": path })))
}

async fn write_app_log(Json(body): Json<LogWriteBody>) -> StatusCode {
    let _ = tokio::task::spawn_blocking(move || {
        let source = if body.source.trim().is_empty() {
            "web"
        } else {
            body.source.as_str()
        };
        applog::log(&body.level, source, body.message);
    })
    .await;
    StatusCode::NO_CONTENT
}

async fn reveal_app_log() -> Result<Json<Value>, ApiError> {
    let path = applog::log_path()
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| ApiError::bad("日志文件尚未就绪"))?;
    Ok(Json(json!({ "path": path })))
}

#[derive(Deserialize, Default)]
struct HolderQuery {
    code: Option<String>,
}

async fn get_stock_character(
    Query(q): Query<HolderQuery>,
) -> Result<Json<Arc<crate::stock_character::CharacterView>>, ApiError> {
    let code = q.code.unwrap_or_default();
    block_in(move || crate::stock_character::lookup_stock_character(&code))
        .await
        .map(Json)
}

#[derive(Deserialize, Default)]
struct KlineQuery {
    code: Option<String>,
    limit: Option<usize>,
}

async fn get_stock_kline(
    State(st): State<AppState>,
    Query(q): Query<KlineQuery>,
) -> Result<Json<crate::stock_character::StockKlineView>, ApiError> {
    let cfg = st.settings.get()?;
    let code = q.code.unwrap_or_default();
    let limit = q.limit;
    block_in(move || service::get_stock_kline(&cfg, &code, limit))
        .await
        .map(Json)
}

async fn get_history_dates(State(st): State<AppState>) -> Result<Json<Vec<String>>, ApiError> {
    let cfg = st.settings.get()?;
    block_in(move || Ok(service::get_history_dates(&cfg)))
        .await
        .map(Json)
}

#[derive(Deserialize, Default)]
struct HistorySnapshotQuery {
    board: Option<String>,
    date: Option<String>,
}

struct CachedHistoryEntry {
    key: (std::path::PathBuf, BoardKind, String, u64),
    bytes: Arc<[u8]>,
    etag: String,
    touched: std::time::Instant,
}

fn history_snap_cache() -> &'static std::sync::Mutex<Vec<CachedHistoryEntry>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Vec<CachedHistoryEntry>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(Vec::new()))
}

fn history_etag_for(bytes: &[u8], board: BoardKind, date: &str, db_gen: u64) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in board
        .as_str()
        .as_bytes()
        .iter()
        .chain(date.as_bytes())
        .chain(&db_gen.to_le_bytes())
        .chain(bytes)
    {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x100000001b3);
    }
    format!(
        "W/\"hist-{}-g{}-{}-{:016x}\"",
        board.as_str(),
        db_gen,
        bytes.len(),
        h
    )
}

async fn get_history_snapshot(
    State(st): State<AppState>,
    Query(q): Query<HistorySnapshotQuery>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let cfg = st.settings.get()?;
    let kind = BoardKind::parse(q.board.as_deref());
    let date = q.date.unwrap_or_default().trim().to_string();
    let cache_dir = crate::market_db::db_dir_near(&settings::resolved_cache_path(&cfg));
    let today = chrono::Utc::now()
        .with_timezone(&chrono::FixedOffset::east_opt(8 * 3600).unwrap())
        .format("%Y-%m-%d")
        .to_string();
    let is_past_date = crate::market_db::is_iso_date(&date) && date < today;
    let db_gen = crate::market_sqlite::db_write_generation();

    let (bytes, etag) = if is_past_date {
        let key = (cache_dir.clone(), kind, date.clone(), db_gen);
        let hit = {
            let mut guard = history_snap_cache()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.iter_mut().find(|e| e.key == key).map(|e| {
                e.touched = std::time::Instant::now();
                (Arc::clone(&e.bytes), e.etag.clone())
            })
        };
        if let Some(found) = hit {
            found
        } else {
            let cfg_clone = Arc::clone(&cfg);
            let date_clone = date.clone();
            let snap =
                block_in(move || service::get_history_snapshot(&cfg_clone, kind, &date_clone))
                    .await?;
            let raw = serde_json::to_vec(&snap)
                .map_err(|e| ApiError::status(StatusCode::INTERNAL_SERVER_ERROR, format!("序列化历史快照失败: {e}")))?;
            let after_gen = crate::market_sqlite::db_write_generation();
            let etag = history_etag_for(&raw, kind, &date, after_gen);
            let arc: Arc<[u8]> = Arc::from(raw);
            if after_gen == db_gen {
                let mut guard = history_snap_cache()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                guard.retain(|e| {
                    !(e.key.0 == key.0 && e.key.1 == key.1 && e.key.2 == key.2)
                });
                if guard.len() >= 4 {
                    if let Some((oldest_idx, _)) =
                        guard.iter().enumerate().min_by_key(|(_, e)| e.touched)
                    {
                        guard.remove(oldest_idx);
                    }
                }
                guard.push(CachedHistoryEntry {
                    key,
                    bytes: Arc::clone(&arc),
                    etag: etag.clone(),
                    touched: std::time::Instant::now(),
                });
            }
            (arc, etag)
        }
    } else {
        let date_clone = date.clone();
        let snap = block_in(move || service::get_history_snapshot(&cfg, kind, &date_clone)).await?;
        let raw = serde_json::to_vec(&snap)
            .map_err(|e| ApiError::status(StatusCode::INTERNAL_SERVER_ERROR, format!("序列化历史快照失败: {e}")))?;
        let etag = history_etag_for(&raw, kind, &date, crate::market_sqlite::db_write_generation());
        (Arc::from(raw), etag)
    };

    let etag_val = HeaderValue::from_str(&etag).ok();
    if if_none_match_hits(&headers, &etag) {
        let mut res = StatusCode::NOT_MODIFIED.into_response();
        let h = res.headers_mut();
        if let Some(val) = etag_val {
            h.insert(ETAG, val);
        }
        h.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        return Ok(res);
    }
    let mut res = (
        [(CONTENT_TYPE, HeaderValue::from_static("application/json"))],
        Bytes::from_owner(bytes),
    )
        .into_response();
    let h = res.headers_mut();
    if let Some(val) = etag_val {
        h.insert(ETAG, val);
    }
    h.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    Ok(res)
}

async fn get_holder_count(
    Query(q): Query<HolderQuery>,
) -> Result<Json<Arc<crate::holders::HolderCountView>>, ApiError> {
    let code = q.code.unwrap_or_default();
    block_in(move || crate::holders::lookup_holder_count(&code))
        .await
        .map(Json)
}

#[derive(Deserialize, Default)]
struct DailyQuoteQuery {
    date: Option<String>,
}

async fn get_daily_quotes(
    Query(q): Query<DailyQuoteQuery>,
) -> Result<Json<Arc<crate::daily_quotes::DailyQuotes>>, ApiError> {
    let date = q.date.unwrap_or_default();
    block_in(move || crate::daily_quotes::fetch_daily_quotes(&date))
        .await
        .map(Json)
}

#[derive(Deserialize, Default)]
struct UpdateQuery {
    force: Option<u8>,
}

#[derive(Deserialize, Default)]
struct OpenReleaseBody {
    url: Option<String>,
}

async fn check_update(Query(q): Query<UpdateQuery>) -> Result<Json<update::UpdateCheck>, ApiError> {
    let force = q.force.unwrap_or(0) != 0;
    let mut info = block_in(move || update::check_update(force)).await?;
    // Web 模式运行在服务端（常见为 Linux 容器），不可将服务端平台的安装包推送给 macOS/Windows/移动端浏览器。
    info.asset_name.clear();
    info.asset_url.clear();
    info.asset_digest.clear();
    Ok(Json(info))
}

async fn list_releases() -> Result<Json<Vec<update::ReleaseInfo>>, ApiError> {
    block_in(update::list_releases).await.map(Json)
}

async fn open_release_page(Json(body): Json<OpenReleaseBody>) -> Result<Json<Value>, ApiError> {
    // Web 模式不在服务器本机拉起浏览器，仅返回经白名单校验的官方 Release 地址供客户端打开。
    let target = match body.url.filter(|u| !u.trim().is_empty()) {
        Some(url) => update::validate_release_url(&url)?,
        None => block_in(|| update::check_update(false).map(|c| c.html_url)).await?,
    };
    Ok(Json(json!({ "url": target })))
}

async fn install_update() -> Result<Json<Value>, ApiError> {
    // Web 模式不代客户端挑选服务端架构包，统一返回官方 Release 页面地址供用户按本机系统下载。
    let info = block_in(|| update::check_update(true)).await?;
    if !info.available {
        return Err(ApiError::bad("当前已是最新版本"));
    }
    if info.html_url.trim().is_empty() {
        return Err(ApiError::bad("未获取到发布页地址"));
    }
    let path = update::validate_release_url(&info.html_url)?;
    Ok(Json(json!({ "path": path })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestDeepseekBody {
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
}

async fn test_deepseek(
    State(state): State<AppState>,
    Json(body): Json<TestDeepseekBody>,
) -> Result<Json<Value>, ApiError> {
    let cfg = state.settings.get()?;
    let msg = block_in(move || {
        service::test_deepseek_with_defaults(&cfg, body.api_key, body.base_url, body.model)
    })
    .await?;
    Ok(Json(json!({ "message": msg })))
}

async fn api_not_found() -> ApiError {
    ApiError::status(StatusCode::NOT_FOUND, "接口不存在")
}

fn api_router() -> Router<AppState> {
    Router::new()
        .route("/health", get(health))
        .route("/snapshot", get(get_snapshot))
        .route("/refresh/start", post(start_refresh))
        .route("/refresh/cancel", post(cancel_refresh))
        .route("/refresh/snapshot", get(refresh_snapshot))
        .route("/settings", get(get_settings).post(save_settings))
        .route("/watchlist", get(get_watchlist).post(add_watchlist))
        .route("/watchlist/update", post(update_watchlist))
        .route("/watchlist/remove", post(remove_watchlist))
        .route("/watchlist/batch-add", post(batch_add_watchlist))
        .route("/watchlist/batch-remove", post(batch_remove_watchlist))
        .route("/watchlist/batch-group", post(batch_group_watchlist))
        .route("/watchlist/quotes", post(watchlist_quotes))
        .route("/runtime", get(probe_runtime))
        .route("/export", post(export_snapshot))
        .route("/export/download", get(download_exported_file))
        .route("/holders", get(get_holder_count))
        .route("/character", get(get_stock_character))
        .route("/kline", get(get_stock_kline))
        .route("/history/dates", get(get_history_dates))
        .route("/history/snapshot", get(get_history_snapshot))
        .route("/quotes/daily", get(get_daily_quotes))
        .route("/analyze", post(analyze_stock))
        .route("/analyze/stream", post(analyze_stock_stream))
        .route(
            "/stocks/pick",
            post(pick_stocks).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/logs",
            get(get_app_logs).post(write_app_log).layer(DefaultBodyLimit::max(8 * 1024)),
        )
        .route("/logs/path", get(get_app_log_path))
        .route("/logs/reveal", post(reveal_app_log))
        .route("/update", get(check_update))
        .route("/update/history", get(list_releases))
        .route("/update/open", post(open_release_page))
        .route("/update/install", post(install_update))
        .route("/deepseek/test", post(test_deepseek))
        .fallback(api_not_found)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn parse_host_authority(host_header: &str) -> Option<(String, Option<u16>)> {
    let raw = host_header.trim();
    if raw.is_empty() || raw.contains('@') || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let auth: axum::http::uri::Authority = raw.parse().ok()?;
    let host = auth.host().to_ascii_lowercase();
    if host.is_empty() {
        return None;
    }
    let port = auth.port_u16();
    let canonical = match port {
        Some(p) => format!("{host}:{p}"),
        None => host.clone(),
    };
    if canonical != raw.to_ascii_lowercase() {
        return None;
    }
    Some((host, port))
}

fn is_allowed_web_host(host_header: &str) -> bool {
    let Some((host, port)) = parse_host_authority(host_header) else {
        return false;
    };
    let bare = host.trim_matches(['[', ']']);
    let canonical = match port {
        Some(p) => format!("{host}:{p}"),
        None => host.clone(),
    };
    if matches!(bare, "localhost" | "127.0.0.1" | "::1") {
        return true;
    }
    if let Ok(allowed) = std::env::var("GP_ALLOWED_HOSTS") {
        for entry in allowed.split(',') {
            let item = entry.trim().to_ascii_lowercase();
            if item == "*" || item == canonical || item == host || item == bare {
                return true;
            }
        }
    }
    false
}

fn check_web_token(req: &Request) -> bool {
    let Ok(expected) = std::env::var("GP_WEB_TOKEN") else {
        return true;
    };
    let expected = expected.trim();
    if expected.is_empty() {
        return true;
    }
    if let Some(auth) = req.headers().get(AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(token) = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")) {
            if constant_time_eq(token.trim().as_bytes(), expected.as_bytes()) {
                return true;
            }
        }
    }
    if let Some(token) = req.headers().get("x-gp-token").and_then(|v| v.to_str().ok()) {
        if constant_time_eq(token.trim().as_bytes(), expected.as_bytes()) {
            return true;
        }
    }
    false
}

fn normalize_host_for_origin(host: &str, scheme: &str) -> String {
    let Some((h, port)) = parse_host_authority(host) else {
        return String::new();
    };
    let default_port = match scheme {
        "http" => Some(80),
        "https" => Some(443),
        _ => None,
    };
    match port {
        Some(p) if Some(p) != default_port => format!("{h}:{p}"),
        _ => h,
    }
}

async fn csrf_and_security_headers(req: Request, next: Next) -> Response {
    let path = req.uri().path().to_owned();
    let is_api = path.starts_with("/api/");
    let is_immutable_asset = path.starts_with("/assets/");
    if is_api {
        let Some(host) = req
            .headers()
            .get(HOST)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|h| !h.is_empty())
        else {
            return ApiError::status(StatusCode::BAD_REQUEST, "请求缺少合法的 Host 头")
                .into_response();
        };
        if !is_allowed_web_host(host) {
            return ApiError::status(StatusCode::FORBIDDEN, "禁止非受信任 Host 访问（如需远程访问请配置 GP_ALLOWED_HOSTS）")
                .into_response();
        }
        if path != "/api/health" && !check_web_token(&req) {
            return ApiError::status(StatusCode::UNAUTHORIZED, "未提供有效的访问令牌")
                .into_response();
        }
    }
    if is_api && req.method() == Method::POST {
        if let Some(site) = req
            .headers()
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
        {
            if site.eq_ignore_ascii_case("cross-site") {
                return ApiError::status(StatusCode::FORBIDDEN, "禁止跨站 POST 请求")
                    .into_response();
            }
        }
        if let Some(origin) = req.headers().get(ORIGIN).and_then(|v| v.to_str().ok()) {
            let trimmed = origin.trim();
            if trimmed.eq_ignore_ascii_case("null") {
                return ApiError::status(StatusCode::FORBIDDEN, "禁止匿名 Origin 发起写请求")
                    .into_response();
            }
            let Ok(parsed) = reqwest::Url::parse(trimmed) else {
                return ApiError::status(StatusCode::FORBIDDEN, "请求 Origin 格式不合法")
                    .into_response();
            };
            if !matches!(parsed.scheme(), "http" | "https") {
                return ApiError::status(StatusCode::FORBIDDEN, "仅允许 HTTP/HTTPS 来源发起写请求")
                    .into_response();
            }
            let origin_authority = match (parsed.host_str(), parsed.port()) {
                (Some(h), Some(p)) => format!("{h}:{p}"),
                (Some(h), None) => h.to_string(),
                _ => String::new(),
            };
            let host = req
                .headers()
                .get(HOST)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            let normalized_host = normalize_host_for_origin(host, parsed.scheme());
            if origin_authority.is_empty()
                || !origin_authority.eq_ignore_ascii_case(&normalized_host)
            {
                return ApiError::status(StatusCode::FORBIDDEN, "请求来源与服务主机不一致")
                    .into_response();
            }
        }
    }
    let mut res = next.run(req).await;
    let is_success = res.status().is_success();
    let headers = res.headers_mut();
    headers.insert(X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(X_FRAME_OPTIONS, HeaderValue::from_static("SAMEORIGIN"));
    headers.insert(
        REFERRER_POLICY,
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    headers.insert(
        CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; object-src 'none'; form-action 'none'; frame-ancestors 'self'; base-uri 'self'",
        ),
    );
    let is_html = headers
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("text/html"));
    if is_api {
        if !headers.contains_key(CACHE_CONTROL) {
            headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
    } else if is_immutable_asset && is_success && !is_html {
        headers.insert(
            CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    res
}

pub(crate) fn build_app(state: AppState, dist: &std::path::Path) -> Router {
    let mut app = Router::new().nest("/api", api_router());

    if dist.join("index.html").is_file() {
        let index = dist.join("index.html");
        let assets_dir = dist.join("assets");
        if assets_dir.is_dir() {
            // /assets/* 缺失时严格返回 404，禁止回退 index.html 污染不可变缓存。
            app = app.nest_service(
                "/assets",
                ServeDir::new(assets_dir)
                    .precompressed_br()
                    .precompressed_gzip(),
            );
        }
        let static_files = ServeDir::new(dist)
            .precompressed_br()
            .precompressed_gzip()
            .not_found_service(ServeFile::new(index));
        app = app.fallback_service(static_files);
    } else {
        applog::warn(
            "app",
            format!("未找到前端产物 {}，仅提供 /api", dist.display()),
        );
        app = app.fallback(|| async {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "前端尚未构建，请先 npm run build",
            )
        });
    }

    app.layer(CompressionLayer::new().quality(CompressionLevel::Fastest))
        .layer(middleware::from_fn(csrf_and_security_headers))
        .with_state(state)
}

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let data_dir = workspace::data_dir();
    let dist = workspace::dist_dir();
    let host = workspace::bind_host();
    let port = workspace::listen_port();
    let settings_path = data_dir.join("settings.json");
    let log_path = data_dir.join("logs").join("gp-ladder.log");

    std::fs::create_dir_all(&data_dir)?;
    std::fs::create_dir_all(data_dir.join("logs"))?;

    applog::attach_path(log_path);
    let mut loaded = if settings_path.is_file() {
        settings::load_from_file(&settings_path)
    } else {
        settings::load_from_env()
    };
    if loaded.cache_path.trim().is_empty() {
        loaded.cache_path = data_dir.join("snapshot.json").to_string_lossy().into_owned();
    }
    applog::info(
        "app",
        format!(
            "连涨天梯 Web 已启动（内置抓取引擎）  host={}  port={}  cache={}",
            host, port, loaded.cache_path
        ),
    );

    let refresh = Arc::new(RefreshState::new());
    let refresh_for_shutdown = Arc::clone(&refresh);
    let exports_dir = data_dir.join("exports");

    let addr = SocketAddr::new(host, port);
    let listener = TcpListener::bind(addr).await?;
    let bound_port = listener.local_addr()?.port();

    let state = AppState {
        refresh,
        settings: Arc::new(SettingsState::new(loaded)),
        settings_path,
        exports_dir,
        watchlist: Arc::new(watchlist::WatchlistStore::open(data_dir.join("watchlist.json"))),
        ai_slots: Arc::new(Semaphore::new(MAX_AI_CONCURRENCY)),
        port: bound_port,
    };

    if !host.is_loopback() && std::env::var("GP_WEB_TOKEN").ok().is_none_or(|v| v.trim().is_empty()) {
        applog::warn(
            "security",
            format!("Web 服务监听在非回环地址 {host} 且未配置 GP_WEB_TOKEN，建议设置访问令牌与 GP_ALLOWED_HOSTS"),
        );
    }

    let app = build_app(state, &dist);
    println!("连涨天梯  http://{host}:{bound_port}");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal(refresh_for_shutdown))
        .await?;
    Ok(())
}

async fn shutdown_signal(refresh: Arc<RefreshState>) {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }
    applog::info("app", "收到停止信号，正在等待刷新任务收敛并优雅退出");
    let _ = tokio::task::spawn_blocking(move || {
        refresh.cancel_and_join(Duration::from_secs(5));
        applog::flush();
    })
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[tokio::test]
    async fn web_server_enforces_security_headers_and_export_sandbox() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gp-srv-test-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        let snap_path = dir.join("snapshot.json");
        std::fs::write(
            &snap_path,
            r#"{"updated_at":"2026-12-27 10:00:00","rows":[{"股票代码":"000001","股票简称":"平安银行","连涨天数":"3"}]}"#,
        )
        .unwrap();

        let loaded = settings::AppSettings {
            cache_path: snap_path.to_string_lossy().into_owned(),
            ..Default::default()
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let state = AppState {
            refresh: Arc::new(RefreshState::new()),
            settings: Arc::new(SettingsState::new(loaded)),
            settings_path: dir.join("settings.json"),
            exports_dir: dir.join("exports"),
            watchlist: Arc::new(watchlist::WatchlistStore::open(dir.join("watchlist.json"))),
            ai_slots: Arc::new(Semaphore::new(MAX_AI_CONCURRENCY)),
            port: addr.port(),
        };
        let dist_dir = dir.join("dist");
        std::fs::create_dir_all(dist_dir.join("assets")).unwrap();
        std::fs::write(dist_dir.join("index.html"), "<!doctype html><h1>ok</h1>").unwrap();
        std::fs::write(dist_dir.join("assets").join("app-abc123.js"), "console.log(1);").unwrap();
        let app = build_app(state, &dist_dir);
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let base = format!("http://{addr}");
        let res = tokio::task::spawn_blocking(move || -> Result<(), String> {
            let client = crate::http::client(false)?;
            let health = client
                .get(format!("{base}/api/health"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(health.status().as_u16(), 200);
            assert_eq!(
                health
                    .headers()
                    .get("x-content-type-options")
                    .and_then(|v| v.to_str().ok()),
                Some("nosniff")
            );
            assert_eq!(
                health
                    .headers()
                    .get("cache-control")
                    .and_then(|v| v.to_str().ok()),
                Some("no-store")
            );
            assert_eq!(
                health
                    .headers()
                    .get("x-frame-options")
                    .and_then(|v| v.to_str().ok()),
                Some("SAMEORIGIN")
            );
            let health_json: Value = health.json().map_err(|e| e.to_string())?;
            assert!(health_json.get("cache").is_none());

            let snap = client
                .get(format!("{base}/api/snapshot"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(snap.status().as_u16(), 200);
            let snap_etag = snap
                .headers()
                .get("etag")
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
                .expect("snapshot response should include ETag");
            assert_eq!(
                snap.headers()
                    .get("cache-control")
                    .and_then(|v| v.to_str().ok()),
                Some("no-cache")
            );
            let snap_json: Value = snap.json().map_err(|e| e.to_string())?;
            assert_eq!(snap_json["count"].as_u64(), Some(1));

            let snap_304 = client
                .get(format!("{base}/api/snapshot"))
                .header("If-None-Match", &snap_etag)
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(snap_304.status().as_u16(), 304);
            assert_eq!(
                snap_304.headers().get("etag").and_then(|v| v.to_str().ok()),
                Some(snap_etag.as_str())
            );

            let asset = client
                .get(format!("{base}/assets/app-abc123.js"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(asset.status().as_u16(), 200);
            assert_eq!(
                asset
                    .headers()
                    .get("cache-control")
                    .and_then(|v| v.to_str().ok()),
                Some("public, max-age=31536000, immutable")
            );

            let not_found = client
                .get(format!("{base}/api/does-not-exist"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(not_found.status().as_u16(), 404);

            let csrf = client
                .post(format!("{base}/api/refresh/cancel"))
                .header("Sec-Fetch-Site", "cross-site")
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(csrf.status().as_u16(), 403);

            let null_origin = client
                .post(format!("{base}/api/refresh/cancel"))
                .header("Origin", "null")
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(null_origin.status().as_u16(), 403);

            let rebind = client
                .get(format!("{base}/api/settings"))
                .header("Host", "evil.example.com")
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(rebind.status().as_u16(), 403);

            let settings_res = client
                .get(format!("{base}/api/settings"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(settings_res.status().as_u16(), 200);
            let csp = settings_res
                .headers()
                .get("content-security-policy")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            assert!(csp.contains("script-src 'self';"));
            assert!(!csp.contains("script-src 'self' 'unsafe-inline'"));
            assert_eq!(normalize_host_for_origin("example.com:443", "https"), "example.com");
            assert_eq!(normalize_host_for_origin("example.com:80", "http"), "example.com");
            assert_eq!(normalize_host_for_origin("example.com:8443", "https"), "example.com:8443");
            assert!(is_allowed_web_host("localhost:40300"));
            assert!(is_allowed_web_host("[::1]:40300"));
            assert!(!is_allowed_web_host("localhost:evil.com"));
            assert!(!is_allowed_web_host("[::1]evil.com"));
            assert!(!is_allowed_web_host("user@localhost:40300"));

            let bad_origin_scheme = client
                .post(format!("{base}/api/refresh/cancel"))
                .header("Origin", "chrome-extension://localhost")
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(bad_origin_scheme.status().as_u16(), 403);
            let settings_json: Value = settings_res.json().map_err(|e| e.to_string())?;
            assert_eq!(settings_json["deepseekApiKey"].as_str(), Some(""));

            let bad_open = client
                .post(format!("{base}/api/update/open"))
                .json(&json!({ "url": "javascript:alert(1)" }))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(bad_open.status().as_u16(), 400);

            let bad_ctrl = client
                .post(format!("{base}/api/update/open"))
                .json(&json!({ "url": "https://example.com/\r\nX: 1" }))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(bad_ctrl.status().as_u16(), 400);

            let exp = client
                .post(format!("{base}/api/export"))
                .json(&json!({ "format": "json", "path": "/tmp/escape/evil.json" }))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(exp.status().as_u16(), 200);
            let exp_body: Value = exp.json().map_err(|e| e.to_string())?;
            let out_path = exp_body["path"].as_str().unwrap_or("");
            assert!(out_path.contains("exports") && out_path.ends_with("evil.json"));
            assert!(!std::path::Path::new("/tmp/escape/evil.json").exists());

            let dl_ok = client
                .get(format!("{base}/api/export/download?name=evil.json"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(dl_ok.status().as_u16(), 200);
            assert!(dl_ok
                .headers()
                .get("content-disposition")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .contains("evil.json"));

            let dl_bad = client
                .get(format!("{base}/api/export/download?name=../snapshot.json"))
                .send()
                .map_err(|e| e.to_string())?;
            assert_eq!(dl_bad.status().as_u16(), 400);
            Ok(())
        })
        .await
        .unwrap();
        handle.abort();
        let _ = std::fs::remove_dir_all(&dir);
        res.unwrap();
    }
}
