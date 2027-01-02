//! 内置刷新管线：智能增量拉取 + 盘后定稿零重复 + 涨停轻量化路径。

use crate::applog;
use crate::board::BoardKind;
use crate::daily_quotes;
use crate::enrich;
use crate::format::now_stamp;
use crate::jjzt;
use crate::market_db;
use crate::settings::AppSettings;
use crate::snapshot;
use crate::types::Snapshot;
use crate::zt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub struct RefreshOutcome {
    pub snapshot: Snapshot,
    pub reused_post_close: bool,
    pub market_date: Option<String>,
    pub deferred_history_days: usize,
}

pub fn cache_path(settings: &AppSettings, board: BoardKind) -> PathBuf {
    crate::settings::resolved_cache_path_for(settings, board)
}

/// 判断已落盘快照是否已是 `target_date` 盘后（≥ 15:00）完整快照，避免盘后/节假日重复全量拉取。
pub(crate) fn is_fresh_post_close_snapshot(
    snap: &Snapshot,
    board: BoardKind,
    target_date: &str,
) -> bool {
    if snap.rows.is_empty() {
        return false;
    }
    if board == BoardKind::Lxsz && snap.count < 3_000 {
        return false;
    }
    let Some(quote_at) = snap.quote_at.as_deref().map(str::trim) else {
        return false;
    };
    if !quote_at.starts_with(target_date) {
        return false;
    }
    let time_part = quote_at.get(11..16).unwrap_or("");
    if time_part < "15:00" {
        return false;
    }
    // 若快照本身是在当日 15:05 之前写入的（尾盘集合竞价/结算尚未落定），拒绝视作盘后定稿。
    if let Some(updated) = snap.updated_at.as_deref().map(str::trim) {
        if let Some(upd_date) = updated.get(..10) {
            if upd_date < target_date {
                return false;
            }
            if upd_date == target_date {
                let upd_time = updated.get(11..16).unwrap_or("");
                if upd_time < "15:05" {
                    return false;
                }
            }
        }
    }
    let has_retail = snap
        .rows
        .iter()
        .take(50)
        .any(|r| r.get("散户指数").is_some_and(|v| !v.trim().is_empty()));
    if !has_retail {
        return false;
    }
    match board {
        BoardKind::Lxsz => {
            let has_recent = snap
                .rows
                .iter()
                .take(50)
                .any(|r| r.get("近日涨幅").is_some_and(|v| !v.trim().is_empty()));
            let has_chip = snap.rows.iter().take(50).any(|r| {
                let version_ok = r.get("筹码算法版本").map(String::as_str)
                    == Some(market_db::CHIP_METRICS_VERSION);
                let has_profit = r.get("筹码获利盘").is_some_and(|v| !v.trim().is_empty());
                let short_history_ok = r
                    .get("筹码样本日")
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .is_some_and(|d| (5..10).contains(&d));
                version_ok && (has_profit || short_history_ok)
            });
            has_recent && has_chip
        }
        BoardKind::Zt => true,
        BoardKind::Jjzt => false,
    }
}

fn zt_snapshot_has_recent_history(snap: &Snapshot) -> bool {
    snap.rows
        .iter()
        .take(50)
        .any(|r| r.get("近日涨幅").is_some_and(|v| !v.trim().is_empty()))
}

#[allow(dead_code)]
pub fn run_refresh(
    settings: &AppSettings,
    board: BoardKind,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<Snapshot, String> {
    run_refresh_with_meta(settings, board, cancel, on_progress).map(|o| o.snapshot)
}

pub fn run_refresh_with_meta(
    settings: &AppSettings,
    board: BoardKind,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<RefreshOutcome, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    let cache = cache_path(settings, board);
    let db_dir = market_db::db_dir_near(&cache);

    // 1. 极轻量市场时钟探针（1 次 <1KB 请求，~80ms）：判断真实最新交易日及是否已盘后定稿
    let clock = if matches!(board, BoardKind::Lxsz | BoardKind::Zt) {
        on_progress("正在探测最新市场交易日…");
        match daily_quotes::probe_market_clock(Some(cancel)) {
            Ok(c) => Some(c),
            Err(err) if err == "已取消" => return Err(err),
            Err(_) => None,
        }
    } else {
        None
    };

    // 2. 盘后/节假日零重复拉取快车道：若最新收盘数据与历史库均已就绪，直接复用现有盘后快照
    if let Some(ref clk) = clock {
        if clk.finalized_close {
            let can_reuse = match board {
                BoardKind::Lxsz => {
                    market_db::has_finalized_day(&db_dir, &clk.date)
                        && market_db::pending_history_gap_count(
                            &db_dir,
                            &clk.date,
                            settings.max_pages,
                        ) == 0
                }
                BoardKind::Zt => true,
                BoardKind::Jjzt => false,
            };
            if can_reuse {
                let existing = snapshot::load_cache(&cache);
                let zt_history_ready = board != BoardKind::Zt
                    || zt_snapshot_has_recent_history(&existing)
                    || crate::market_sqlite::stored_dates(&db_dir).len() < 2;
                if zt_history_ready && is_fresh_post_close_snapshot(&existing, board, &clk.date) {
                    on_progress(&format!("已是 {} 最新收盘数据，跳过重复拉取", clk.date));
                    applog::info(
                        "refresh",
                        format!(
                            "{} 已是 {} 最新盘后快照（{} 只），零重复拉取",
                            board.title(),
                            clk.date,
                            existing.count
                        ),
                    );
                    return Ok(RefreshOutcome {
                        snapshot: existing,
                        reused_post_close: true,
                        market_date: Some(clk.date.clone()),
                        deferred_history_days: 0,
                    });
                }
            }
        }
    }

    // 3. 涨停轻量化路径：本地尚无当日全市场快照时，直接拉涨停池（1 请求）+ 仅补这几十只实时指标（1 批）+ SQLite 索引补历史（<2ms）
    if board == BoardKind::Zt {
        if let Some(ref clk) = clock {
            let has_local_day = market_db::has_finalized_day(&db_dir, &clk.date);
            let has_warm_bundle =
                daily_quotes::cached_live_bundle(&clk.date, Duration::from_secs(15)).is_some();
            if !has_local_day && !has_warm_bundle {
                on_progress(&format!("正在轻量拉取 {} 涨停池…", clk.date));
                match zt::fetch_pool_rows(&clk.date, Some(cancel)) {
                    Ok(pool_rows) if !pool_rows.is_empty() => {
                        let mut rows = enrich::enrich_output_rows_with_cached_quotes(
                            pool_rows,
                            None,
                            Some(&clk.date),
                            Some(cancel),
                            &on_progress,
                        )?;
                        market_db::enrich_zt_rows_from_local(&db_dir, &mut rows, &clk.date);
                        enrich::annotate_with_averages(&mut rows);
                        if cancel.load(Ordering::SeqCst) {
                            return Err("已取消".into());
                        }
                        on_progress("正在保存快照…");
                        let updated = now_stamp();
                        snapshot::save_cache(&cache, &rows, &updated)?;
                        applog::info(
                            "zt",
                            format!(
                                "涨停轻量通道完成：{} 共 {} 只（免全市场 5400 只扫描）",
                                clk.date,
                                rows.len()
                            ),
                        );
                        return Ok(RefreshOutcome {
                            snapshot: snapshot::build_snapshot(rows, Some(updated)),
                            reused_post_close: false,
                            market_date: Some(clk.date.clone()),
                            deferred_history_days: 0,
                        });
                    }
                    Ok(_) => {
                        applog::info(
                            "zt",
                            format!("{} 涨停池为空，回退本机行情库计算涨停", clk.date),
                        );
                    }
                    Err(err) if err == "已取消" => return Err(err),
                    Err(err) => {
                        applog::warn(
                            "zt",
                            format!("涨停轻量通道失败，回退本机行情库计算: {err}"),
                        );
                    }
                }
            }
        }
    }

    // 4. 标准增量单通道管线（Lxsz / Zt 复用本机库 / Jjzt）
    let mut deferred_history_days = 0usize;
    let (rows, base_date, live_metrics) = match board {
        BoardKind::Lxsz => {
            let built = market_db::build_ladder_incremental(
                &db_dir,
                settings.max_pages,
                clock.clone(),
                cancel,
                &on_progress,
            )?;
            deferred_history_days = built.deferred_history_days;
            let bd = (!built.latest_date.is_empty()).then_some(built.latest_date);
            (built.rows, bd, built.live_metrics)
        }
        BoardKind::Zt => {
            let mut built = market_db::build_limit_up_incremental(
                &db_dir,
                settings.max_pages,
                clock.clone(),
                cancel,
                &on_progress,
            )?;
            deferred_history_days = built.deferred_history_days;
            let target = (!built.latest_date.is_empty()).then_some(built.latest_date.as_str());
            zt::overlay_pool_metadata(&mut built.rows, target, Some(cancel), &on_progress);
            let bd = (!built.latest_date.is_empty()).then_some(built.latest_date);
            (built.rows, bd, built.live_metrics)
        }
        BoardKind::Jjzt => {
            let (rows, date) = jjzt::crawl_yesterday_red(Some(cancel), &on_progress)?;
            on_progress(&format!("昨日涨停池 {date}，共 {} 只，正在看今日竞价", rows.len()));
            let iso_pool_date = if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) {
                Some(format!("{}-{}-{}", &date[..4], &date[4..6], &date[6..8]))
            } else {
                None
            };
            (rows, iso_pool_date, None)
        }
    };
    if rows.is_empty() {
        return Err("未获取到榜单数据".into());
    }
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    let mut rows = enrich::enrich_output_rows_with_cached_quotes(
        rows,
        live_metrics.as_deref(),
        base_date.as_deref(),
        Some(cancel),
        &on_progress,
    )?;
    if board == BoardKind::Jjzt {
        // 若东方财富当日昨日涨停池尚未发布而回退了前一日池子，且实时行情已是新交易日，拒绝混拼两日数据。
        if let Some(ref pool_iso) = base_date {
            let live_date = rows.iter().find_map(|r| {
                r.get("行情时间")
                    .and_then(|s| s.trim().get(..10))
                    .filter(|d| market_db::is_iso_date(d))
            });
            if let Some(ld) = live_date {
                if ld > pool_iso.as_str() {
                    return Err(format!(
                        "今日（{ld}）昨日涨停池尚未发布（当前最新仅到 {pool_iso}），请稍候再试"
                    ));
                }
            }
        }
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
    Ok(RefreshOutcome {
        snapshot: snapshot::build_snapshot(rows, Some(updated)),
        reused_post_close: false,
        market_date: base_date,
        deferred_history_days,
    })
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
        && !snap.rows.iter().take(50).any(|r| {
            let version_ok = r.get("筹码算法版本").map(String::as_str)
                == Some(market_db::CHIP_METRICS_VERSION);
            let has_profit = r.get("筹码获利盘").is_some_and(|v| !v.is_empty());
            let short_history_ok = r
                .get("筹码样本日")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .is_some_and(|d| (5..10).contains(&d));
            version_ok && (has_profit || short_history_ok)
        });
    if needs_recent || needs_chip {
        let db_dir = market_db::db_dir_near(&cache);
        let ref_time = snap.quote_at.clone().or_else(|| snap.updated_at.clone());
        let mut changed = false;
        if needs_recent {
            changed |= market_db::backfill_recent_daily_pcts(
                &db_dir,
                &mut snap.rows,
                ref_time.as_deref(),
                board == BoardKind::Jjzt,
            );
        }
        if needs_chip {
            changed |= market_db::backfill_chip_strategy_metrics(
                &db_dir,
                &mut snap.rows,
                ref_time.as_deref(),
            );
        }
        if changed {
            let stamp = snap.updated_at.clone().unwrap_or_else(now_stamp);
            let _ = snapshot::save_cache(&cache, &snap.rows, &stamp);
        }
    }
    snap
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::StockRow;

    fn make_row(quote_at: &str, with_chip: bool, with_retail: bool) -> StockRow {
        let mut r = StockRow::new();
        r.insert("股票代码".into(), "000555".into());
        r.insert("行情时间".into(), quote_at.into());
        r.insert("近日涨幅".into(), "1.00,2.00".into());
        if with_chip {
            r.insert("筹码获利盘".into(), "98.0%".into());
            r.insert("筹码算法版本".into(), market_db::CHIP_METRICS_VERSION.into());
        }
        if with_retail {
            r.insert("散户指数".into(), "-1.20%".into());
        }
        r
    }

    #[test]
    fn post_close_snapshot_reuse_validates_date_time_and_completeness() {
        let zt_close = snapshot::build_snapshot(
            vec![make_row("2026-12-31 15:34:48", false, true)],
            Some("2026-12-31 15:35:00".into()),
        );
        assert!(is_fresh_post_close_snapshot(&zt_close, BoardKind::Zt, "2026-12-31"));
        assert!(!is_fresh_post_close_snapshot(&zt_close, BoardKind::Zt, "2027-01-04"));
        assert!(!is_fresh_post_close_snapshot(&zt_close, BoardKind::Jjzt, "2026-12-31"));

        // 盘中快照（14:55）绝不可被当成盘后定稿复用
        let zt_intra = snapshot::build_snapshot(
            vec![make_row("2026-12-31 14:55:00", false, true)],
            Some("2026-12-31 14:55:05".into()),
        );
        assert!(!is_fresh_post_close_snapshot(&zt_intra, BoardKind::Zt, "2026-12-31"));

        // 全市场快照必须满 3000 只且带筹码与散户字段才可零拉取复用
        let lxsz_rows = vec![make_row("2026-12-31 15:05:00", true, true); 3_100];
        let lxsz_close = snapshot::build_snapshot(lxsz_rows, Some("2026-12-31 15:06:00".into()));
        assert!(is_fresh_post_close_snapshot(&lxsz_close, BoardKind::Lxsz, "2026-12-31"));

        let lxsz_no_chip = snapshot::build_snapshot(
            vec![make_row("2026-12-31 15:05:00", false, true); 3_100],
            Some("2026-12-31 15:06:00".into()),
        );
        assert!(!is_fresh_post_close_snapshot(&lxsz_no_chip, BoardKind::Lxsz, "2026-12-31"));

        // 15:05 之前落盘的尾盘竞价快照不可视作盘后定稿
        let lxsz_early_write = snapshot::build_snapshot(
            vec![make_row("2026-12-31 15:00:00", true, true); 3_100],
            Some("2026-12-31 15:02:00".into()),
        );
        assert!(!is_fresh_post_close_snapshot(&lxsz_early_write, BoardKind::Lxsz, "2026-12-31"));

        // 本地库仅 5~9 天历史时虽无筹码获利盘，但已写入筹码算法版本与样本日，仍可视为有效盘后快照
        let mut short_row = make_row("2026-12-31 15:05:00", false, true);
        short_row.insert("筹码算法版本".into(), market_db::CHIP_METRICS_VERSION.into());
        short_row.insert("筹码样本日".into(), "7".into());
        let lxsz_short_hist = snapshot::build_snapshot(
            vec![short_row; 3_100],
            Some("2026-12-31 15:06:00".into()),
        );
        assert!(is_fresh_post_close_snapshot(&lxsz_short_hist, BoardKind::Lxsz, "2026-12-31"));
    }
}
