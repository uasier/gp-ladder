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
    let trimmed = code.trim();
    let dir = market_db::db_dir_near(&settings::resolved_cache_path(cfg));
    let take = limit.unwrap_or(45);
    match stock_character::lookup_stock_kline(trimmed, take) {
        Ok(view) if !view.bars.is_empty() => Ok(view),
        Ok(view) => Ok(market_db::local_kline_view(&dir, trimmed, take).unwrap_or(view)),
        Err(err) => market_db::local_kline_view(&dir, trimmed, take).ok_or(err),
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

fn normalize_base_for_compare(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        deepseek::DEFAULT_BASE_URL.trim_end_matches('/').to_ascii_lowercase()
    } else {
        trimmed.to_ascii_lowercase()
    }
}

pub fn test_deepseek_with_defaults(
    cfg: &AppSettings,
    api_key: String,
    base_url: Option<String>,
    model: Option<String>,
) -> Result<String, String> {
    let effective_base = base_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.deepseek_base_url.clone());
    let effective_key = if api_key.trim().is_empty() {
        let same_base = normalize_base_for_compare(&effective_base)
            == normalize_base_for_compare(&cfg.deepseek_base_url);
        if same_base {
            cfg.deepseek_api_key.clone()
        } else if deepseek::is_loopback_base_url(&effective_base) {
            String::new()
        } else {
            return Err("测试与当前已保存不同的接口地址时，请显式填写对应的 API Key".into());
        }
    } else {
        api_key
    };
    let effective_model = model
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| cfg.deepseek_model.clone());
    deepseek::test_connection(&effective_key, &effective_base, &effective_model)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_reusing_stored_api_key_against_different_base_url() {
        let cfg = AppSettings {
            deepseek_api_key: "sk-saved-secret".into(),
            deepseek_base_url: "https://api.deepseek.com".into(),
            ..Default::default()
        };
        let err = test_deepseek_with_defaults(
            &cfg,
            String::new(),
            Some("https://attacker.example/v1".into()),
            None,
        )
        .unwrap_err();
        assert!(err.contains("显式填写对应的 API Key"));
    }
}
