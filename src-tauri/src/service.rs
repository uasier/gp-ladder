//! 桌面端（Tauri）与 Web 端（Axum）共享的业务编排层，避免双端逻辑漂移。

use crate::board::BoardKind;
use crate::deepseek;
use crate::export;
use crate::market_db;
use crate::quotes::{self, CodeQuote};
use crate::refresh::{self, RefreshState};
use crate::settings::{self, AppSettings};
use crate::stock_character::{self, StockKlineView};
use crate::types::{ExportResult, Snapshot};
use crate::watchlist::WatchlistStore;
use std::path::Path;

pub fn refresh_watchlist_quotes(
    store: &WatchlistStore,
    cfg: &AppSettings,
    requested_codes: &[String],
) -> Result<Vec<CodeQuote>, String> {
    let dir = market_db::db_dir_near(&settings::resolved_cache_path(cfg));
    let targets = store.quote_targets(requested_codes)?;
    let mut list = std::thread::scope(|scope| {
        let preload = scope.spawn(|| market_db::preload_recent_days(&dir));
        let res = quotes::fetch_code_quotes(&targets);
        let _ = preload.join();
        res
    })?;
    quotes::attach_local_moves(&dir, &mut list);
    Ok(list)
}

pub fn get_stock_kline(cfg: &AppSettings, code: &str, limit: Option<usize>) -> Result<StockKlineView, String> {
    let dir = market_db::db_dir_near(&settings::resolved_cache_path(cfg));
    let take = limit.unwrap_or(45);
    match stock_character::lookup_stock_kline(code, take) {
        Ok(view) if !view.bars.is_empty() => Ok(view),
        Ok(view) => Ok(market_db::local_kline_view(&dir, code, take).unwrap_or(view)),
        Err(err) => market_db::local_kline_view(&dir, code, take).ok_or(err),
    }
}

pub fn get_history_dates(cfg: &AppSettings) -> Vec<String> {
    let dir = market_db::db_dir_near(&settings::resolved_cache_path(cfg));
    market_db::list_available_dates(&dir)
}

pub fn get_history_snapshot(
    cfg: &AppSettings,
    board: BoardKind,
    date: &str,
) -> Result<Snapshot, String> {
    let dir = market_db::db_dir_near(&settings::resolved_cache_path(cfg));
    market_db::snapshot_for_date(&dir, board, date)
}

pub fn export_snapshot_to_path(
    refresh: &RefreshState,
    cfg: &AppSettings,
    board: BoardKind,
    date: Option<&str>,
    dest: &Path,
    format: &str,
) -> Result<ExportResult, String> {
    if let Some(d) = date.map(str::trim).filter(|s| !s.is_empty()) {
        let db_dir = market_db::db_dir_near(&settings::resolved_cache_path(cfg));
        let snap = market_db::snapshot_for_date(&db_dir, board, d)?;
        return export::write_snapshot_file(&snap, dest, format);
    }
    let snap = refresh::load_ladder(refresh, cfg, board);
    export::write_snapshot_file(&snap, dest, format)
}

pub fn test_deepseek_with_defaults(
    cfg: &AppSettings,
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
) -> Result<String, String> {
    let effective_key = if api_key.trim().is_empty() {
        cfg.deepseek_api_key.clone()
    } else {
        api_key
    };
    let effective_base = base_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.deepseek_base_url.clone());
    let effective_model = model
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.deepseek_model.clone());
    deepseek::test_connection(&effective_key, &effective_base, &effective_model)
}
