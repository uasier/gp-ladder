mod applog;
mod board;
mod daily_quotes;
mod deepseek;
mod enrich;
mod export;
mod format;
mod fsutil;
mod highlight;
mod holders;
mod http;
mod jjzt;
mod market_db;
mod market_sqlite;
mod pipeline;
mod quotes;
mod refresh;
mod secret_store;
mod service;
mod settings;
mod snapshot;
mod stock_character;
mod stock_pick;
mod types;
mod update;
mod watchlist;
mod workspace;
mod zt;

#[cfg(feature = "web")]
pub mod server;

#[cfg(feature = "desktop")]
use refresh::RefreshState;
#[cfg(feature = "desktop")]
use settings::{SettingsPatch, SettingsState};
#[cfg(feature = "desktop")]
use std::sync::Arc;
#[cfg(feature = "desktop")]
use tauri::{Emitter, Manager};

#[cfg(feature = "desktop")]
async fn block_in<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务失败: {e}"))?
}

#[cfg(feature = "desktop")]
fn refresh_emitter(app: tauri::AppHandle) -> refresh::RefreshEmit {
    Arc::new(move |event| {
        if let Err(e) = app.emit("refresh-event", event) {
            applog::error("refresh", format!("emit(app) 失败: {e}"));
        }
    })
}

#[cfg(feature = "desktop")]
fn log_emitter(app: tauri::AppHandle) -> applog::LogEmit {
    Arc::new(move |entry| {
        let _ = app.emit("app-log", entry);
    })
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_snapshot(
    state: tauri::State<'_, Arc<RefreshState>>,
    settings: tauri::State<'_, Arc<SettingsState>>,
    board: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let cfg = settings.get()?;
    let refresh = Arc::clone(&state);
    let kind = board::BoardKind::parse(board.as_deref());
    // 复用预序列化 JSON 缓存并以 InvokeResponseBody::Json(String) 返回，免去每次切榜重复序列化 5400 行 BTreeMap。
    let json = block_in(move || Ok(refresh::load_ladder_json(refresh.as_ref(), &cfg, kind))).await?;
    Ok(tauri::ipc::Response::new(json.to_owned_string()))
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn start_refresh(
    app: tauri::AppHandle,
    state: tauri::State<Arc<RefreshState>>,
    settings: tauri::State<Arc<SettingsState>>,
    board: Option<String>,
) -> Result<(), String> {
    let kind = board::BoardKind::parse(board.as_deref());
    refresh::start_refresh(
        Arc::clone(&state),
        settings.get()?,
        kind,
        Some(refresh_emitter(app)),
    )
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn cancel_refresh(
    app: tauri::AppHandle,
    state: tauri::State<Arc<RefreshState>>,
) -> Result<(), String> {
    refresh::cancel_refresh(state.as_ref(), Some(&refresh_emitter(app)))
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn get_refresh_snapshot(state: tauri::State<Arc<RefreshState>>) -> refresh::RefreshSnapshot {
    state.job_snapshot()
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn probe_runtime(
    settings: tauri::State<Arc<SettingsState>>,
) -> Result<settings::SettingsView, String> {
    Ok(settings::view(settings.get()?.as_ref()))
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn get_settings(
    settings: tauri::State<Arc<SettingsState>>,
) -> Result<settings::SettingsView, String> {
    Ok(settings::view(settings.get()?.as_ref()))
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn save_settings(
    app: tauri::AppHandle,
    settings: tauri::State<'_, Arc<SettingsState>>,
    patch: SettingsPatch,
) -> Result<settings::SettingsView, String> {
    let path = settings::config_path(&app)?;
    let state = Arc::clone(&settings);
    block_in(move || {
        let next = state.update_and_save(&path, patch)?;
        applog::info(
            "settings",
            format!(
                "已保存设置  max_pages={}  deepseek={}",
                next.max_pages,
                if next.deepseek_api_key.trim().is_empty() {
                    "未配置"
                } else {
                    "已配置"
                }
            ),
        );
        Ok(settings::view(&next))
    })
    .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
) -> Result<watchlist::WatchlistView, String> {
    let store = Arc::clone(&store);
    block_in(move || store.list()).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn add_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    input: watchlist::AddWatchInput,
) -> Result<watchlist::WatchlistView, String> {
    let store = Arc::clone(&store);
    block_in(move || store.add(input)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn update_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    input: watchlist::UpdateWatchInput,
) -> Result<watchlist::WatchlistView, String> {
    let store = Arc::clone(&store);
    block_in(move || store.update(input)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn remove_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    code: String,
) -> Result<watchlist::WatchlistView, String> {
    let store = Arc::clone(&store);
    block_in(move || store.remove(&code)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn batch_add_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    items: Vec<watchlist::AddWatchInput>,
) -> Result<watchlist::BatchAddResult, String> {
    let store = Arc::clone(&store);
    block_in(move || store.batch_add(items)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn batch_remove_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    codes: Vec<String>,
) -> Result<watchlist::WatchlistView, String> {
    let store = Arc::clone(&store);
    block_in(move || store.batch_remove(&codes)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn batch_group_watchlist(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    codes: Vec<String>,
    group: String,
) -> Result<watchlist::WatchlistView, String> {
    let store = Arc::clone(&store);
    block_in(move || store.batch_update_group(&codes, &group)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn refresh_watchlist_quotes(
    store: tauri::State<'_, Arc<watchlist::WatchlistStore>>,
    settings: tauri::State<'_, Arc<SettingsState>>,
    codes: Option<Vec<String>>,
) -> Result<Vec<quotes::CodeQuote>, String> {
    let cfg = settings.get()?;
    let store = Arc::clone(&store);
    let requested = codes.unwrap_or_default();
    block_in(move || service::refresh_watchlist_quotes(&store, &cfg, &requested)).await
}

#[cfg(feature = "desktop")]
fn export_dir_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    #[cfg(target_os = "android")]
    {
        if let Ok(dir) = app.path().document_dir() {
            return Ok(dir.join("gp-ladder"));
        }
        if let Ok(dir) = app.path().download_dir() {
            return Ok(dir.join("gp-ladder"));
        }
        return Ok(app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法解析导出目录: {e}"))?
            .join("files")
            .join("exports"));
    }
    #[cfg(not(target_os = "android"))]
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析导出目录: {e}"))?
        .join("exports"))
}

#[cfg(feature = "desktop")]
fn open_release_url(app: &tauri::AppHandle, target: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let validated = update::validate_release_url(target)?;
    app.opener()
        .open_url(&validated, None::<&str>)
        .map_err(|e| format!("无法打开链接: {e}"))
}

#[cfg(feature = "desktop")]
fn open_local_path(app: &tauri::AppHandle, target: &std::path::Path) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let t = target.to_string_lossy();
    if t.trim().is_empty() {
        return Err("路径为空".into());
    }
    app.opener()
        .open_path(t.as_ref(), None::<&str>)
        .map_err(|e| format!("无法打开: {e}"))
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn export_snapshot(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<RefreshState>>,
    settings: tauri::State<'_, Arc<SettingsState>>,
    format: String,
    path: String,
    board: Option<String>,
    date: Option<String>,
) -> Result<types::ExportResult, String> {
    let cfg = settings.get()?;
    let refresh = Arc::clone(&state);
    let kind = board::BoardKind::parse(board.as_deref());
    let dir = export_dir_path(&app)?;
    block_in(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建导出目录: {e}"))?;
        #[cfg(mobile)]
        let dest = crate::export::ensure_export_ext(
            &crate::export::safe_web_export_path(&dir, &path)?,
            &format,
        );
        #[cfg(not(mobile))]
        let dest = crate::export::ensure_export_ext(
            &crate::export::join_export_path(&dir, &path)?,
            &format,
        );
        service::export_snapshot_to_path(
            refresh.as_ref(),
            &cfg,
            kind,
            date.as_deref(),
            &dest,
            &format,
        )
    })
    .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn save_watch_export(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let encoded_path = request
        .headers()
        .get("x-export-path")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "缺少导出路径".to_string())?;
    let path = crate::export::percent_decode_utf8(encoded_path)?;
    // 桌面端通过二进制 IPC 传 Raw；Android WebView 的 postMessage IPC 会把 Uint8Array 编码为 JSON 数字数组。
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(raw_bytes) => {
            if raw_bytes.len() > crate::export::MAX_XLSX_EXPORT_BYTES {
                return Err("不是有效的 Excel 文件".into());
            }
            raw_bytes.clone()
        }
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(arr)) => {
            crate::export::decode_json_bytes(arr, crate::export::MAX_XLSX_EXPORT_BYTES)?
        }
        _ => return Err("导出内容无效".into()),
    };
    let dir = export_dir_path(&app)?;
    block_in(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建导出目录: {e}"))?;
        #[cfg(mobile)]
        let safe_path = crate::export::safe_web_export_path(&dir, &path)?;
        #[cfg(mobile)]
        let path_arg = safe_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("watch.xlsx")
            .to_string();
        #[cfg(not(mobile))]
        let path_arg = path;
        let dest = crate::export::write_xlsx_export(&dir, &path_arg, &bytes)?;
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn save_text_export(
    app: tauri::AppHandle,
    path: String,
    content: String,
) -> Result<String, String> {
    let dir = export_dir_path(&app)?;
    block_in(move || {
        std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建导出目录: {e}"))?;
        let sandboxed = cfg!(mobile);
        let dest = crate::export::write_text_export(&dir, &path, &content, sandboxed)?;
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_holder_count(code: String) -> Result<Arc<holders::HolderCountView>, String> {
    block_in(move || holders::lookup_holder_count(&code)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_stock_character(code: String) -> Result<Arc<stock_character::CharacterView>, String> {
    block_in(move || stock_character::lookup_stock_character(&code)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_stock_kline(
    settings: tauri::State<'_, Arc<SettingsState>>,
    code: String,
    limit: Option<usize>,
) -> Result<stock_character::StockKlineView, String> {
    let cfg = settings.get()?;
    block_in(move || service::get_stock_kline(&cfg, &code, limit)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_history_dates(
    settings: tauri::State<'_, Arc<SettingsState>>,
) -> Result<Vec<String>, String> {
    let cfg = settings.get()?;
    block_in(move || Ok(service::get_history_dates(&cfg))).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_history_snapshot(
    settings: tauri::State<'_, Arc<SettingsState>>,
    board: Option<String>,
    date: String,
) -> Result<types::Snapshot, String> {
    let cfg = settings.get()?;
    let kind = board::BoardKind::parse(board.as_deref());
    block_in(move || service::get_history_snapshot(&cfg, kind, &date)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn get_daily_quotes(date: String) -> Result<Arc<daily_quotes::DailyQuotes>, String> {
    block_in(move || daily_quotes::fetch_daily_quotes(&date)).await
}

#[cfg(feature = "desktop")]
const MAX_AI_CONCURRENCY: usize = 2;

#[cfg(feature = "desktop")]
struct DesktopAiSlots(Arc<std::sync::atomic::AtomicUsize>);

#[cfg(feature = "desktop")]
struct DesktopAiPermit(Arc<std::sync::atomic::AtomicUsize>);

#[cfg(feature = "desktop")]
impl Drop for DesktopAiPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::AcqRel);
    }
}

#[cfg(feature = "desktop")]
impl DesktopAiSlots {
    fn new() -> Self {
        Self(Arc::new(std::sync::atomic::AtomicUsize::new(0)))
    }

    fn try_acquire(&self) -> Option<DesktopAiPermit> {
        use std::sync::atomic::Ordering;
        let mut cur = self.0.load(Ordering::Acquire);
        loop {
            if cur >= MAX_AI_CONCURRENCY {
                return None;
            }
            match self
                .0
                .compare_exchange_weak(cur, cur + 1, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => return Some(DesktopAiPermit(Arc::clone(&self.0))),
                Err(next) => cur = next,
            }
        }
    }
}

#[cfg(feature = "desktop")]
struct DesktopCancelRegistry(
    std::sync::Mutex<std::collections::HashMap<u64, Arc<std::sync::atomic::AtomicBool>>>,
);

#[cfg(feature = "desktop")]
impl DesktopCancelRegistry {
    fn new() -> Self {
        Self(std::sync::Mutex::new(std::collections::HashMap::new()))
    }

    fn register(&self, request_id: u64) -> Result<Arc<std::sync::atomic::AtomicBool>, String> {
        if request_id == 0 {
            return Err("无效的请求 ID".into());
        }
        let flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = map.insert(request_id, Arc::clone(&flag)) {
            prev.store(true, std::sync::atomic::Ordering::SeqCst);
        }
        Ok(flag)
    }

    fn remove_if_same(&self, request_id: u64, flag: &Arc<std::sync::atomic::AtomicBool>) {
        if let Ok(mut map) = self.0.lock() {
            if map.get(&request_id).is_some_and(|cur| Arc::ptr_eq(cur, flag)) {
                map.remove(&request_id);
            }
        }
    }

    fn cancel(&self, request_id: u64) {
        if let Ok(map) = self.0.lock() {
            if request_id == 0 {
                for flag in map.values() {
                    flag.store(true, std::sync::atomic::Ordering::SeqCst);
                }
            } else if let Some(flag) = map.get(&request_id) {
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
            }
        }
    }
}

#[cfg(feature = "desktop")]
struct DesktopAnalyzeCancels(DesktopCancelRegistry);

#[cfg(feature = "desktop")]
struct DesktopPickCancels(DesktopCancelRegistry);

#[cfg(feature = "desktop")]
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeStreamDeltaEvent {
    request_id: u64,
    delta: String,
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn analyze_stock(
    settings: tauri::State<'_, Arc<SettingsState>>,
    ai_slots: tauri::State<'_, DesktopAiSlots>,
    request: deepseek::AnalyzeRequest,
) -> Result<deepseek::AnalyzeResult, String> {
    let permit = ai_slots
        .try_acquire()
        .ok_or_else(|| "已有 AI 分析任务正在进行，请稍候".to_string())?;
    let cfg = settings.get()?;
    block_in(move || {
        let _permit = permit;
        crate::deepseek::analyze_stock(&cfg, request)
    })
    .await
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn cancel_analyze(
    cancels: tauri::State<'_, Arc<DesktopAnalyzeCancels>>,
    request_id: u64,
) {
    cancels.0.cancel(request_id);
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn cancel_pick(
    cancels: tauri::State<'_, Arc<DesktopPickCancels>>,
    request_id: u64,
) {
    cancels.0.cancel(request_id);
}

#[cfg(feature = "desktop")]
struct DesktopCancelOnDrop {
    flag: Arc<std::sync::atomic::AtomicBool>,
    armed: bool,
}

#[cfg(feature = "desktop")]
impl Drop for DesktopCancelOnDrop {
    fn drop(&mut self) {
        if self.armed {
            self.flag.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn analyze_stock_stream(
    app: tauri::AppHandle,
    settings: tauri::State<'_, Arc<SettingsState>>,
    ai_slots: tauri::State<'_, DesktopAiSlots>,
    cancels: tauri::State<'_, Arc<DesktopAnalyzeCancels>>,
    request_id: u64,
    request: deepseek::AnalyzeRequest,
) -> Result<deepseek::AnalyzeResult, String> {
    let permit = ai_slots
        .try_acquire()
        .ok_or_else(|| "已有 AI 分析任务正在进行，请稍候".to_string())?;
    let cfg = settings.get()?;
    let cancel_store = Arc::clone(&cancels);
    let cancel_flag = cancel_store.0.register(request_id)?;
    let mut drop_cancel = DesktopCancelOnDrop {
        flag: Arc::clone(&cancel_flag),
        armed: true,
    };
    struct CancelCleanup {
        store: Arc<DesktopAnalyzeCancels>,
        id: u64,
        flag: Arc<std::sync::atomic::AtomicBool>,
    }
    impl Drop for CancelCleanup {
        fn drop(&mut self) {
            self.store.0.remove_if_same(self.id, &self.flag);
        }
    }
    let cleanup = CancelCleanup {
        store: cancel_store,
        id: request_id,
        flag: Arc::clone(&cancel_flag),
    };
    let result = block_in(move || {
        // permit 与注册表清理均绑定至阻塞工作线程生命周期，WebView 刷新或 Future 取消不会提前释放并发槽位。
        let _permit = permit;
        let _cleanup = cleanup;
        crate::deepseek::analyze_stock_stream(&cfg, request, &cancel_flag, |chunk| {
            let _ = app.emit(
                "analyze-stream",
                AnalyzeStreamDeltaEvent {
                    request_id,
                    delta: chunk.to_string(),
                },
            );
        })
    })
    .await;
    drop_cancel.armed = false;
    result
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn pick_stocks(
    settings: tauri::State<'_, Arc<SettingsState>>,
    ai_slots: tauri::State<'_, DesktopAiSlots>,
    cancels: tauri::State<'_, Arc<DesktopPickCancels>>,
    request_id: Option<u64>,
    request: stock_pick::StockPickRequest,
) -> Result<stock_pick::StockPickResult, String> {
    let permit = ai_slots
        .try_acquire()
        .ok_or_else(|| "已有 AI 选股或分析任务正在进行，请稍候".to_string())?;
    let cfg = settings.get()?;
    let registered = if let Some(id) = request_id.filter(|id| *id > 0) {
        let store = Arc::clone(&cancels);
        let flag = store.0.register(id)?;
        Some((store, id, flag))
    } else {
        None
    };
    let cancel_flag = registered
        .as_ref()
        .map(|(_, _, flag)| Arc::clone(flag))
        .unwrap_or_else(|| Arc::new(std::sync::atomic::AtomicBool::new(false)));
    let mut drop_cancel = DesktopCancelOnDrop {
        flag: Arc::clone(&cancel_flag),
        armed: true,
    };
    struct PickCancelCleanup {
        registered: Option<(Arc<DesktopPickCancels>, u64, Arc<std::sync::atomic::AtomicBool>)>,
    }
    impl Drop for PickCancelCleanup {
        fn drop(&mut self) {
            if let Some((store, id, flag)) = self.registered.take() {
                store.0.remove_if_same(id, &flag);
            }
        }
    }
    let cleanup = PickCancelCleanup { registered };
    let result = block_in(move || {
        let _permit = permit;
        let _cleanup = cleanup;
        stock_pick::pick_stocks_cancelable(&cfg, request, &cancel_flag)
    })
    .await;
    drop_cancel.armed = false;
    result
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn test_deepseek_connection(
    settings: tauri::State<'_, Arc<SettingsState>>,
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
) -> Result<String, String> {
    let cfg = settings.get()?;
    block_in(move || service::test_deepseek_with_defaults(&cfg, api_key, base_url, model)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn get_app_logs(limit: Option<usize>) -> Vec<applog::LogEntry> {
    applog::snapshot(limit.unwrap_or(500))
}

#[cfg(feature = "desktop")]
#[tauri::command]
fn get_app_log_path() -> Result<String, String> {
    applog::log_path()
        .map(|p| p.to_string_lossy().into_owned())
        .ok_or_else(|| "日志文件尚未就绪".into())
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn write_app_log(level: String, source: String, message: String) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        applog::log(&level, &source, message);
    })
    .await;
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn check_update(force: Option<bool>) -> Result<update::UpdateCheck, String> {
    let force = force.unwrap_or(false);
    block_in(move || update::check_update(force)).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn list_releases() -> Result<Vec<update::ReleaseInfo>, String> {
    block_in(update::list_releases).await
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn open_release_page(app: tauri::AppHandle, url: Option<String>) -> Result<(), String> {
    let target = match url {
        Some(u) if !u.trim().is_empty() => u,
        _ => block_in(|| update::check_update(false).map(|c| c.html_url)).await?,
    };
    open_release_url(&app, &target)
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<String, String> {
    #[cfg(mobile)]
    {
        let info = block_in(|| update::check_update(true)).await?;
        if !info.available {
            return Err("当前已是最新版本".into());
        }
        let url = if !info.asset_url.trim().is_empty() {
            info.asset_url
        } else if !info.html_url.trim().is_empty() {
            info.html_url
        } else {
            return Err("GitHub Release 中没有适合当前系统的安装包".into());
        };
        open_release_url(&app, &url)?;
        return Ok(url);
    }
    #[cfg(not(mobile))]
    {
        let cache_dir = app
            .path()
            .app_cache_dir()
            .or_else(|_| app.path().app_data_dir())
            .map_err(|e| format!("无法解析缓存目录: {e}"))?;
        let downloaded = block_in(move || update::download_update_in(&cache_dir)).await?;
        match downloaded {
            update::UpdateDownload::LocalFile(dest) => {
                open_local_path(&app, &dest)?;
                applog::info("update", format!("已打开安装包 {}", dest.display()));
                Ok(dest.to_string_lossy().into_owned())
            }
            update::UpdateDownload::ReleaseUrl(url) => {
                open_release_url(&app, &url)?;
                Ok(url)
            }
        }
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
async fn reveal_app_log(app: tauri::AppHandle) -> Result<String, String> {
    let path = applog::log_path().ok_or_else(|| "日志文件尚未就绪".to_string())?;
    let parent = path.parent().map(std::path::Path::to_path_buf);
    block_in(move || {
        if let Some(dir) = parent {
            let _ = std::fs::create_dir_all(dir);
        }
        Ok(())
    })
    .await?;
    #[cfg(mobile)]
    {
        let _ = app;
        // Android 7+ 禁止直接用原始路径发起 ACTION_VIEW，tauri-plugin-opener 移动端的 open_path 也会拒收裸路径；
        // 直接返回日志文件路径，由前端展示并支持一键复制。
        return Ok(path.to_string_lossy().into_owned());
    }
    #[cfg(not(mobile))]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .reveal_item_in_dir(&path)
            .map_err(|e| format!("无法打开日志目录: {e}"))?;
        Ok(path.to_string_lossy().into_owned())
    }
}

#[cfg(feature = "desktop")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let refresh_state = Arc::new(RefreshState::new());
    let refresh_on_exit = Arc::clone(&refresh_state);
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(refresh_state)
        .manage(DesktopAiSlots::new())
        .manage(Arc::new(DesktopAnalyzeCancels(DesktopCancelRegistry::new())))
        .manage(Arc::new(DesktopPickCancels(DesktopCancelRegistry::new())))
        .setup(|app| {
            #[cfg(target_os = "android")]
            let log_dir = app
                .path()
                .app_data_dir()
                .map(|d| d.join("files").join("logs"))
                .or_else(|_| app.path().app_log_dir())
                .unwrap_or_else(|_| std::env::temp_dir().join("gp-ladder").join("logs"));
            #[cfg(not(target_os = "android"))]
            let log_dir = app
                .path()
                .app_log_dir()
                .or_else(|_| app.path().app_data_dir().map(|d| d.join("logs")))
                .unwrap_or_else(|_| std::env::temp_dir().join("gp-ladder").join("logs"));
            applog::attach_path(log_dir.join("gp-ladder.log"));
            applog::set_emitter(log_emitter(app.handle().clone()));
            let loaded = settings::load(app.handle());
            applog::info(
                "app",
                format!(
                    "连涨天梯已启动（内置抓取引擎） cache={}",
                    loaded.cache_path
                ),
            );
            app.manage(Arc::new(SettingsState::new(loaded)));
            let watch_path = match app.path().app_data_dir() {
                Ok(dir) => {
                    let _ = std::fs::create_dir_all(&dir);
                    dir.join("watchlist.json")
                }
                Err(_) => std::env::temp_dir().join("gp-ladder").join("watchlist.json"),
            };
            applog::info("watchlist", format!("自选池 {}", watch_path.display()));
            app.manage(Arc::new(watchlist::WatchlistStore::open(watch_path)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            start_refresh,
            cancel_refresh,
            get_refresh_snapshot,
            probe_runtime,
            get_settings,
            save_settings,
            get_watchlist,
            add_watchlist,
            update_watchlist,
            remove_watchlist,
            batch_add_watchlist,
            batch_remove_watchlist,
            batch_group_watchlist,
            refresh_watchlist_quotes,
            export_snapshot,
            save_watch_export,
            save_text_export,
            get_holder_count,
            get_stock_character,
            get_stock_kline,
            get_history_dates,
            get_history_snapshot,
            get_daily_quotes,
            analyze_stock,
            analyze_stock_stream,
            cancel_analyze,
            pick_stocks,
            cancel_pick,
            get_app_logs,
            get_app_log_path,
            write_app_log,
            reveal_app_log,
            check_update,
            list_releases,
            open_release_page,
            install_update,
            test_deepseek_connection
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |_app_handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            refresh_on_exit.cancel_and_join(std::time::Duration::from_secs(3));
            applog::flush();
        }
    });
}
