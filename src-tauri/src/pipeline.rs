//! 内置刷新管线：本地行情库计算连涨和涨停连板，昨日涨停仍走涨停池。

use crate::board::BoardKind;
use crate::enrich;
use crate::format::now_stamp;
use crate::settings::AppSettings;
use crate::snapshot;
use crate::types::Snapshot;
use crate::jjzt;
use crate::market_db;
use crate::zt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

pub fn cache_path(settings: &AppSettings, board: BoardKind) -> PathBuf {
    crate::settings::resolved_cache_path_for(settings, board)
}

pub fn run_refresh(
    settings: &AppSettings,
    board: BoardKind,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<Snapshot, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    let cache = cache_path(settings, board);
    let db_dir = market_db::db_dir_near(&cache);
    let (rows, base_date) = match board {
        BoardKind::Lxsz => {
            let (rows, latest_date) = market_db::build_ladder(
                &db_dir,
                settings.max_pages,
                cancel,
                &on_progress,
            )?;
            (rows, (!latest_date.is_empty()).then_some(latest_date))
        }
        BoardKind::Zt => {
            let (mut rows, latest_date) = market_db::build_limit_up(
                &db_dir,
                settings.max_pages,
                cancel,
                &on_progress,
            )?;
            let target = (!latest_date.is_empty()).then_some(latest_date.as_str());
            zt::overlay_pool_metadata(&mut rows, target, Some(cancel), &on_progress);
            (rows, (!latest_date.is_empty()).then_some(latest_date))
        }
        BoardKind::Jjzt => {
            let (rows, date) = jjzt::crawl_yesterday_red(Some(cancel), &on_progress)?;
            on_progress(&format!("昨日涨停池 {date}，共 {} 只，正在看今日竞价", rows.len()));
            (rows, None)
        }
    };
    if rows.is_empty() {
        return Err("未获取到榜单数据".into());
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    let mut rows = enrich::enrich_output_rows(rows, base_date.as_deref(), Some(cancel), &on_progress)?;
    if board == BoardKind::Jjzt {
        on_progress("筛选竞价后红盘且涨幅 2%–8%");
        rows = jjzt::keep_open_gain_2_to_8(rows);
        if rows.is_empty() {
            return Err("昨日涨停里，今日竞价后涨幅落在 2%–8% 的红盘暂无".into());
        }
        let quote_ref = rows
            .iter()
            .find_map(|r| r.get("行情时间").map(String::as_str).filter(|s| !s.is_empty()))
            .map(str::to_string);
        market_db::backfill_recent_daily_pcts(&db_dir, &mut rows, quote_ref.as_deref(), true);
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    on_progress("正在保存快照…");
    let updated = now_stamp();
    snapshot::save_cache(&cache, &rows, &updated)?;
    Ok(snapshot::build_snapshot(rows, Some(updated)))
}

pub fn load_snapshot(settings: &AppSettings, board: BoardKind) -> Snapshot {
    let cache = cache_path(settings, board);
    let mut snap = snapshot::load_cache(&cache);
    // 兼容升级前的旧快照：若缺少 `近日涨幅` 或（连涨榜）缺少 `筹码获利盘`，从本机 SQLite 行情库无感回填。
    let needs_recent = !snap.rows.is_empty()
        && !snap
            .rows
            .iter()
            .any(|r| r.get("近日涨幅").is_some_and(|v| !v.is_empty()));
    let needs_chip = board == BoardKind::Lxsz
        && !snap.rows.is_empty()
        && !snap
            .rows
            .iter()
            .any(|r| r.get("筹码获利盘").is_some_and(|v| !v.is_empty()));
    if needs_recent || needs_chip {
        let db_dir = market_db::db_dir_near(&cache);
        let ref_time = snap.quote_at.clone().or_else(|| snap.updated_at.clone());
        if needs_recent {
            market_db::backfill_recent_daily_pcts(
                &db_dir,
                &mut snap.rows,
                ref_time.as_deref(),
                board == BoardKind::Jjzt,
            );
        }
        if needs_chip {
            market_db::backfill_chip_strategy_metrics(
                &db_dir,
                &mut snap.rows,
                ref_time.as_deref(),
            );
        }
    }
    snap
}
