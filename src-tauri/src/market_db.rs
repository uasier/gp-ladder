//! 本地日行情库。连涨天梯和涨停连板都从这里的收盘价计算。

use crate::board::BoardKind;
use crate::daily_quotes::{self, DailyQuote, DailyQuotes, MarketClock};
use crate::format::{format_price, format_signed_percent, shanghai_today, to_optional_float};
use crate::market_sqlite;
use crate::quotes::QuoteMetrics;
use crate::snapshot;
use crate::stock_character::StockKlineView;
use crate::types::{Snapshot, StockRow};
use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use std::borrow::{Borrow, Cow};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration as StdDuration;

const LOOKBACK_CALENDAR_DAYS: i64 = 90;
const RETENTION_CALENDAR_DAYS: i64 = 180;
#[cfg(test)]
const REFRESH_RECENT: usize = 2;
const COLD_START_MIN_DAYS: usize = 20;
const RECENT_PRIORITY_DAYS: usize = 5;
const PROGRESSIVE_BACKFILL_BATCH: usize = 6;
const MAX_DAY_CACHE: usize = 132;
const MAX_STRATEGY_TRADING_DAYS: usize = 125;
const MAX_INTERNED_BAR_STRINGS: usize = 24_000;
pub(crate) const MAX_RECENT_DAILY_PCTS: usize = 15;
pub(crate) const CHIP_METRICS_VERSION: &str = "2";

static DAY_CACHE_TICK: AtomicU64 = AtomicU64::new(1);

fn next_day_cache_tick() -> u64 {
    DAY_CACHE_TICK.fetch_add(1, Ordering::Relaxed)
}

pub(crate) fn empty_arc_str() -> Arc<str> {
    static EMPTY: OnceLock<Arc<str>> = OnceLock::new();
    Arc::clone(EMPTY.get_or_init(|| Arc::from("")))
}

/// 跨 125 个交易日复用股票代码/简称/行业的 `Arc<str>` 驻留池（消除 ~200 万次重复堆分配并节省 ~65 MB RSS）。
pub(crate) fn bar_str_pool() -> &'static Mutex<HashSet<Arc<str>>> {
    static POOL: OnceLock<Mutex<HashSet<Arc<str>>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashSet::with_capacity(12_000)))
}

pub(crate) fn intern_bar_str_in(pool: &mut HashSet<Arc<str>>, s: &str) -> Arc<str> {
    if s.is_empty() {
        return empty_arc_str();
    }
    if let Some(existing) = pool.get(s) {
        return Arc::clone(existing);
    }
    if pool.len() >= MAX_INTERNED_BAR_STRINGS {
        pool.retain(|item| Arc::strong_count(item) > 1);
    }
    let arc: Arc<str> = Arc::from(s);
    if pool.len() < MAX_INTERNED_BAR_STRINGS {
        pool.insert(Arc::clone(&arc));
    }
    arc
}

pub(crate) fn intern_bar_str(s: &str) -> Arc<str> {
    if s.is_empty() {
        return empty_arc_str();
    }
    let mut pool = bar_str_pool().lock().unwrap_or_else(|e| e.into_inner());
    intern_bar_str_in(&mut pool, s)
}

struct CachedDayEntry {
    day: Arc<DayFile>,
    sorted_by_code: bool,
    last_used: u64,
}

fn day_cache() -> &'static Mutex<HashMap<(PathBuf, String), CachedDayEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<(PathBuf, String), CachedDayEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn evict_lru_day_entry(cache: &mut HashMap<(PathBuf, String), CachedDayEntry>) {
    let Some(victim) = cache
        .iter()
        .min_by(|(ka, va), (kb, vb)| {
            va.last_used
                .cmp(&vb.last_used)
                .then_with(|| ka.1.cmp(&kb.1))
                .then_with(|| ka.0.cmp(&kb.0))
        })
        .map(|(k, _)| k.clone())
    else {
        return;
    };
    cache.remove(&victim);
}

/// 将内存日行情缓存按 LRU 裁剪到最近 N 条，控制常驻内存占用并保留刚访问的历史回溯窗口。
pub fn trim_day_cache(max_entries: usize) {
    let Ok(mut cache) = day_cache().lock() else {
        return;
    };
    while cache.len() > max_entries {
        evict_lru_day_entry(&mut cache);
    }
}

fn is_sorted_by_code(rows: &[StoredBar]) -> bool {
    rows.windows(2).all(|w| w[0].code <= w[1].code)
}

fn find_bar<'a>(day: &'a DayFile, sorted: bool, code: &str) -> Option<&'a StoredBar> {
    if sorted {
        day.rows
            .binary_search_by(|bar| bar.code.as_ref().cmp(code))
            .ok()
            .map(|idx| &day.rows[idx])
    } else {
        day.rows.iter().find(|bar| bar.code.as_ref() == code)
    }
}

/// 预热本地 SQLite 行情库（确保旧 JSON 已迁移，无需把全市场 45 天搬入内存）。
pub fn preload_recent_days(dir: &Path) {
    if dir.is_dir() {
        let _ = market_sqlite::ensure_migrated(dir);
    }
}

/// 列出本地行情库中已有有效交易日（倒序，最多 45 天），供历史回溯使用。
pub fn list_available_dates(dir: &Path) -> Vec<String> {
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut dates: Vec<String> = stored_dates(dir).into_iter().collect();
    dates.sort_by(|a, b| b.cmp(a));
    dates.truncate(45);
    dates
}

/// 基于本地已落盘行情库重建指定交易日的历史快照（零外网请求，支持连涨与涨停连板）。
pub fn snapshot_for_date(dir: &Path, board: BoardKind, date: &str) -> Result<Snapshot, String> {
    let target = date.trim();
    if !is_iso_date(target) {
        return Err("历史日期格式需为 YYYY-MM-DD".into());
    }
    if board == BoardKind::Jjzt {
        return Err("昨日涨停暂不支持历史切片回溯，请切换到连涨或涨停连板".into());
    }
    if !dir.is_dir() {
        return Err("本地行情库为空，请先刷新一次行情".into());
    }
    let mut dates: Vec<String> = stored_dates(dir)
        .into_iter()
        .filter(|d| d.as_str() <= target)
        .collect();
    dates.sort();
    if dates.last().map(String::as_str) != Some(target) {
        return Err(format!("本地行情库中没有 {target} 的收盘数据"));
    }
    if dates.len() > MAX_STRATEGY_TRADING_DAYS {
        dates = dates.split_off(dates.len() - MAX_STRATEGY_TRADING_DAYS);
    }
    let days = load_days_cached(dir, &dates);
    if days.is_empty() {
        return Err(format!("本地行情库中 {target} 数据不可用"));
    }
    let holidays = load_holidays(dir);
    let mut rows = match board {
        BoardKind::Lxsz => ladder_from_days_with_holidays(&days, Some(&holidays)),
        BoardKind::Zt => limit_up_from_days(&days),
        BoardKind::Jjzt => Vec::new(),
    };
    if let Some(last_day) = days.last() {
        let sorted = is_sorted_by_code(&last_day.rows);
        for row in &mut rows {
            let code = row.get("股票代码").map(String::as_str).unwrap_or("");
            if let Some(bar) = find_bar(last_day, sorted, code) {
                row.insert("现价".into(), format_price(Some(bar.close)));
                if let Some(pct) = bar.change_pct {
                    row.insert("今日涨跌幅".into(), format_signed_percent(Some(pct)));
                }
                if let Some(turn) = bar.turnover {
                    row.insert("今日换手率".into(), format!("{turn:.2}%"));
                }
                if let Some(open) = bar.open {
                    row.insert("今开".into(), format_price(Some(open)));
                    if let Some(prev) = bar.prev_close.filter(|v| v.is_finite() && *v > 0.0) {
                        row.insert(
                            "今开涨幅".into(),
                            format_signed_percent(Some((open - prev) / prev * 100.0)),
                        );
                        row.insert(
                            "实体涨幅".into(),
                            format_signed_percent(Some((bar.close - open) / prev * 100.0)),
                        );
                    }
                }
                if let Some(high) = bar.high {
                    row.insert("今高".into(), format_price(Some(high)));
                }
                if let Some(low) = bar.low {
                    row.insert("今低".into(), format_price(Some(low)));
                }
                row.insert("行情时间".into(), format!("{target} 收盘"));
            }
            let streak_days = row
                .get("连涨天数")
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| *v >= 1.0)
                .unwrap_or(1.0);
            if let Some(pct) = row.get("连续涨跌幅").and_then(|v| to_optional_float(v)) {
                row.insert("平均涨幅/天".into(), format!("{:.2}%", pct / streak_days));
            }
            if let Some(turn) = row.get("累计换手率").and_then(|v| to_optional_float(v)) {
                row.insert("平均换手/天".into(), format!("{:.2}%", turn / streak_days));
            }
        }
    }
    let mut snap = snapshot::build_snapshot(rows, Some(format!("{target} 15:00:00")));
    snap.quote_at = Some(format!("{target} 收盘（历史回溯）"));
    Ok(snap)
}

/// 离线回退：通过 SQLite `(code, trade_date)` 索引直接提取单股最近 N 个交易日走势（< 1ms），并做前复权校准。
pub fn local_kline_view(dir: &Path, code: &str, limit: usize) -> Option<StockKlineView> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (mut view, prev_closes) = market_sqlite::query_stock_kline_with_prev(dir, trimmed, limit)?;
    let holidays = load_holidays(dir);
    let trade_days = stored_dates(dir);
    forward_adjust_kline_bars_with_calendar(
        &mut view.bars,
        &prev_closes,
        Some(&holidays),
        Some(&trade_days),
    );
    Some(view)
}

/// 对本地 SQLite 提取的未复权 K 线做逆序前复权校准（跳过本地缺口日，避免把缺失日波动误判为除权）。
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn forward_adjust_kline_bars(
    bars: &mut [crate::stock_character::KlineBar],
    prev_closes: &[Option<f64>],
    holidays: Option<&HashSet<String>>,
) {
    forward_adjust_kline_bars_with_calendar(bars, prev_closes, holidays, None);
}

pub(crate) fn forward_adjust_kline_bars_with_calendar(
    bars: &mut [crate::stock_character::KlineBar],
    prev_closes: &[Option<f64>],
    holidays: Option<&HashSet<String>>,
    known_trade_days: Option<&HashSet<String>>,
) {
    let n = bars.len();
    if n < 2 || prev_closes.len() != n {
        return;
    }
    let mut factors = vec![1.0f64; n];
    let mut factor = 1.0f64;
    for i in (1..n).rev() {
        factors[i] = factor;
        let prev_close_bar = bars[i - 1].close;
        if let Some(ip) = ex_rights_implied_prev(
            bars[i].close,
            prev_closes[i],
            bars[i].change_pct,
            prev_close_bar,
        ) {
            if !has_unrecorded_gap_between_with_calendar(
                &bars[i - 1].date,
                &bars[i].date,
                holidays,
                known_trade_days,
                None,
            ) {
                factor *= ip / prev_close_bar;
            }
        }
    }
    factors[0] = factor;
    if (factor - 1.0).abs() < 1e-9 && factors.iter().all(|f| (*f - 1.0).abs() < 1e-9) {
        return;
    }
    let round2 = |v: f64| (v * 100.0).round() / 100.0;
    for (bar, &f) in bars.iter_mut().zip(factors.iter()) {
        if (f - 1.0).abs() < 1e-9 {
            continue;
        }
        bar.open = round2(bar.open * f);
        bar.high = round2(bar.high * f);
        bar.low = round2(bar.low * f);
        bar.close = round2(bar.close * f);
        if bar.high < bar.open.max(bar.close) {
            bar.high = bar.open.max(bar.close);
        }
        if bar.low > bar.open.min(bar.close) {
            bar.low = bar.open.min(bar.close);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(crate) struct DayFile {
    pub(crate) date: String,
    #[serde(default)]
    pub(crate) source: String,
    pub(crate) rows: Vec<StoredBar>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredBar {
    pub(crate) code: Arc<str>,
    #[serde(default)]
    pub(crate) name: Arc<str>,
    #[serde(default)]
    pub(crate) industry: Arc<str>,
    #[serde(default)]
    pub(crate) open: Option<f64>,
    pub(crate) close: f64,
    #[serde(default)]
    pub(crate) high: Option<f64>,
    #[serde(default)]
    pub(crate) low: Option<f64>,
    #[serde(default)]
    pub(crate) prev_close: Option<f64>,
    #[serde(default)]
    pub(crate) volume: Option<f64>,
    #[serde(default)]
    pub(crate) change_pct: Option<f64>,
    #[serde(default)]
    pub(crate) turnover: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct LivePoint {
    pub code: String,
    pub name: String,
    pub date: String,
    pub close: f64,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub prev_close: Option<f64>,
    pub change_pct: Option<f64>,
    pub turnover: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LocalMove {
    pub rise_days: i64,
    pub rise_pct: f64,
    pub rise_turnover: Option<f64>,
    pub limit_days: i64,
    pub limit_pct: f64,
    pub limit_turnover: Option<f64>,
    pub limit_stat: String,
    pub industry: String,
}

fn last_weekday(mut date: NaiveDate) -> NaiveDate {
    while matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
        date -= Duration::days(1);
    }
    date
}

pub fn trade_date_from_quote(quote_at: &str) -> String {
    let text = quote_at.trim();
    if let Some(prefix) = text.get(..10) {
        if is_iso_date(prefix) {
            return prefix.to_string();
        }
    }
    last_weekday(shanghai_today()).format("%Y-%m-%d").to_string()
}

/// 当本机最新落盘日 `db_last` 与当日 `target_date` 之间存在未落盘的非休市工作日时，向临时日历插入占位日期，
/// 防止多日缺口被误拼为连续交易日导致连涨/连板/近日涨幅失真。
fn insert_missing_weekdays_between(
    calendar_set: &mut BTreeSet<String>,
    holidays: &HashSet<String>,
    db_last: Option<&str>,
    target_date: &str,
) {
    let (Some(start_str), Ok(end)) = (db_last, NaiveDate::parse_from_str(target_date, "%Y-%m-%d")) else {
        return;
    };
    let Ok(start) = NaiveDate::parse_from_str(start_str, "%Y-%m-%d") else {
        return;
    };
    if end <= start {
        return;
    }
    let span = (end - start).num_days().min(45);
    for offset in 1..span {
        let d = start + Duration::days(offset);
        if matches!(d.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        let ds = d.format("%Y-%m-%d").to_string();
        if !holidays.contains(&ds) {
            calendar_set.insert(ds);
        }
    }
}

/// 检查两个相邻本地交易日之间是否存在未记录的缺口工作日（用于除权判断避免误把缺失日的价格波动当成除权）。
/// 若中间工作日已在本地交易日历（`known_trade_days` / `calendar_index`）中存在，说明当日市场正常交易而仅该股停牌，不属于缺口日。
#[cfg(test)]
fn has_unrecorded_gap_between(
    prev_date: &str,
    cur_date: &str,
    holidays: Option<&HashSet<String>>,
) -> bool {
    has_unrecorded_gap_between_with_calendar(prev_date, cur_date, holidays, None, None)
}

fn has_unrecorded_gap_between_with_calendar(
    prev_date: &str,
    cur_date: &str,
    holidays: Option<&HashSet<String>>,
    known_trade_days: Option<&HashSet<String>>,
    calendar_index: Option<&HashMap<&str, usize>>,
) -> bool {
    let (Ok(start), Ok(end)) = (
        NaiveDate::parse_from_str(prev_date, "%Y-%m-%d"),
        NaiveDate::parse_from_str(cur_date, "%Y-%m-%d"),
    ) else {
        return false;
    };
    let span = (end - start).num_days();
    if span <= 1 {
        return false;
    }
    if span > 180 {
        return true;
    }
    for offset in 1..span {
        let d = start + Duration::days(offset);
        if matches!(d.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        let ds = d.format("%Y-%m-%d").to_string();
        if holidays.is_some_and(|hset| hset.contains(&ds)) {
            continue;
        }
        if known_trade_days.is_some_and(|tset| tset.contains(&ds)) {
            continue;
        }
        if calendar_index.is_some_and(|cidx| cidx.contains_key(ds.as_str())) {
            continue;
        }
        return true;
    }
    false
}

/// 只读已有行情库（通过 SQLite 索引仅加载目标股票），并把当日行情接在后面。不联网补历史。
pub fn moves_for_codes(dir: &Path, live: &[LivePoint]) -> HashMap<String, LocalMove> {
    if live.is_empty() {
        return HashMap::new();
    }
    let mut wanted_codes: Vec<&str> = live.iter().map(|point| point.code.as_str()).collect();
    wanted_codes.sort_unstable();
    wanted_codes.dedup();

    let min_date = (shanghai_today() - Duration::days(LOOKBACK_CALENDAR_DAYS))
        .format("%Y-%m-%d")
        .to_string();
    let (cal_from_db, hist_from_db) = market_sqlite::query_codes_history(dir, &wanted_codes, &min_date)
        .unwrap_or_default();
    let db_last = cal_from_db.last().cloned();
    let holidays = load_holidays(dir);

    let mut calendar_set: BTreeSet<String> = cal_from_db.into_iter().collect();
    let mut by_code: HashMap<String, Vec<(String, Cow<'_, StoredBar>)>> =
        HashMap::with_capacity(wanted_codes.len());
    for (code, entries) in hist_from_db {
        by_code.insert(
            code,
            entries
                .into_iter()
                .map(|(d, b)| (d, Cow::Owned(b)))
                .collect(),
        );
    }
    for point in live {
        if !is_iso_date(&point.date) || point.close <= 0.0 {
            continue;
        }
        insert_missing_weekdays_between(&mut calendar_set, &holidays, db_last.as_deref(), &point.date);
        calendar_set.insert(point.date.clone());
        let bar = StoredBar {
            code: intern_bar_str(&point.code),
            name: intern_bar_str(&point.name),
            industry: empty_arc_str(),
            open: None,
            close: point.close,
            high: point.high,
            low: point.low,
            prev_close: point.prev_close,
            volume: None,
            change_pct: point.change_pct,
            turnover: point.turnover,
        };
        let series = by_code.entry(point.code.clone()).or_default();
        if let Some((_, existing)) = series.iter_mut().find(|(date, _)| date == &point.date) {
            let owned = existing.to_mut();
            if owned.name.is_empty() {
                owned.name = bar.name;
            }
            owned.close = bar.close;
            owned.high = bar.high.or(owned.high);
            owned.low = bar.low.or(owned.low);
            owned.prev_close = bar.prev_close.or(owned.prev_close);
            owned.change_pct = bar.change_pct.or(owned.change_pct);
            owned.turnover = bar.turnover.or(owned.turnover);
        } else {
            series.push((point.date.clone(), Cow::Owned(bar)));
        }
    }
    let calendar_owned: Vec<String> = calendar_set.into_iter().collect();
    let calendar: Vec<&str> = calendar_owned.iter().map(String::as_str).collect();
    let calendar_index = build_calendar_index(&calendar);
    let mut out = HashMap::with_capacity(by_code.len());
    for (code, mut entries) in by_code {
        if !entries.windows(2).all(|w| w[0].0 < w[1].0) {
            entries.sort_by(|left, right| left.0.cmp(&right.0));
            entries.dedup_by(|left, right| left.0 == right.0);
        }
        let bars: Vec<(&str, &StoredBar)> = entries
            .iter()
            .map(|(date, bar)| (date.as_str(), bar.as_ref()))
            .collect();
        if let Some(item) = move_of(&bars, &calendar, &calendar_index) {
            out.insert(code, item);
        }
    }
    out
}

fn build_calendar_index<'a>(calendar: &[&'a str]) -> HashMap<&'a str, usize> {
    calendar
        .iter()
        .enumerate()
        .map(|(index, date)| (*date, index))
        .collect()
}

const LIMIT_STAT_WINDOW: usize = 20;

fn move_of(
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> Option<LocalMove> {
    let last_bar = bars.last()?;
    let industry = bars
        .iter()
        .rev()
        .find_map(|(_, bar)| {
            let industry = bar.industry.trim();
            (!industry.is_empty()).then(|| industry.to_string())
        })
        .unwrap_or_default();
    // 若该股在最新交易日无有效报价（当日停牌），连涨/连板状态清零，避免把停牌前的旧连涨展示为当日有效连涨。
    if calendar.last().is_some_and(|&latest| last_bar.0 != latest) {
        return Some(LocalMove {
            rise_days: 0,
            rise_pct: 0.0,
            rise_turnover: None,
            limit_days: 0,
            limit_pct: 0.0,
            limit_turnover: None,
            limit_stat: String::new(),
            industry,
        });
    }
    let streak = streak_of(last_bar.1.code.as_ref(), bars, calendar, calendar_index);
    let limit_days = consecutive_limits(bars, calendar, calendar_index) as i64;
    let stat_start = bars.len().saturating_sub(LIMIT_STAT_WINDOW);
    let stat_len = bars.len() - stat_start;
    let hits = (stat_start..bars.len())
        .filter(|&index| {
            is_limit_up(
                bars[index].1,
                previous_trading_close(bars, index, calendar, calendar_index),
            )
        })
        .count();
    let (limit_pct, limit_turnover) = if limit_days > 0 {
        let start = bars.len() - limit_days as usize;
        (
            cumulative_pct_dated(bars, start).unwrap_or(0.0),
            sum_turnover_dated(&bars[start..]),
        )
    } else {
        (0.0, None)
    };
    Some(LocalMove {
        rise_days: streak.as_ref().map(|item| item.days).unwrap_or(0),
        rise_pct: streak.as_ref().map(|item| item.pct).unwrap_or(0.0),
        rise_turnover: streak.and_then(|item| item.turnover),
        limit_days,
        limit_pct,
        limit_turnover,
        limit_stat: if hits == 0 {
            String::new()
        } else {
            format!("{stat_len}天{hits}板")
        },
        industry,
    })
}

fn sum_turnover_dated(bars: &[(&str, &StoredBar)]) -> Option<f64> {
    let mut sum = 0.0;
    let mut any = false;
    for (_, bar) in bars {
        if let Some(v) = bar.turnover {
            sum += v;
            any = true;
        }
    }
    any.then_some(sum)
}

pub fn db_dir_near(cache_file: &Path) -> PathBuf {
    cache_file
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("market-db")
}

pub(crate) struct BuildMarketResult {
    pub rows: Vec<StockRow>,
    pub latest_date: String,
    pub live_metrics: Option<Arc<HashMap<String, QuoteMetrics>>>,
    pub deferred_history_days: usize,
}

struct PreparedMarket {
    days: Vec<Arc<DayFile>>,
    latest_date: String,
    live_metrics: Option<Arc<HashMap<String, QuoteMetrics>>>,
    deferred_history_days: usize,
}

/// 检查本地行情库是否已将 `date` 存为盘后终态收盘（无需再次全市场拉取）。
pub(crate) fn has_finalized_day(dir: &Path, date: &str) -> bool {
    let sources = market_sqlite::stored_day_sources(dir);
    sources
        .get(date)
        .is_some_and(|src| is_final_historical_source(src))
}

/// 统计本地行情库中在 `clock_date` 之前是否仍有待补齐的缺口（用于决定盘后是否可直接跳过全市场重建）。
pub(crate) fn pending_history_gap_count(dir: &Path, clock_date: &str, max_dates: u32) -> usize {
    let effective_today = NaiveDate::parse_from_str(clock_date, "%Y-%m-%d")
        .ok()
        .map(|d| d.min(shanghai_today()))
        .unwrap_or_else(shanghai_today);
    let candidates = lookback_dates(effective_today);
    let holidays = load_holidays(dir);
    let day_sources = market_sqlite::stored_day_sources(dir);
    let finalized_stored: HashSet<String> = day_sources
        .iter()
        .filter(|(_, src)| is_final_historical_source(src.as_str()))
        .map(|(date, _)| date.clone())
        .collect();
    let plan = select_incremental_plan(
        &candidates,
        Some(clock_date),
        true,
        &finalized_stored,
        &holidays,
        day_sources.len(),
        max_dates,
    );
    usize::from(plan.fetch_live) + plan.history_dates.len()
}

pub(crate) fn build_ladder_incremental(
    dir: &Path,
    max_dates: u32,
    clock_hint: Option<MarketClock>,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<BuildMarketResult, String> {
    let prepared = prepare_days_incremental(
        dir,
        max_dates,
        clock_hint,
        StdDuration::ZERO,
        cancel,
        &on_progress,
    )?;
    on_progress(&format!(
        "正在根据 {} 个交易日计算全市场连涨与策略指标",
        prepared.days.len()
    ));
    let holidays = load_holidays(dir);
    let rows = ladder_from_days_with_holidays(&prepared.days, Some(&holidays));
    if rows.is_empty() {
        return Err("本地行情里暂无可用股票数据".into());
    }
    let rising = rows
        .iter()
        .filter(|row| row.get("连涨天数").is_some_and(|v| v != "0" && !v.is_empty()))
        .count();
    on_progress(&format!("全市场 {} 只（连涨 {} 只）", rows.len(), rising));
    Ok(BuildMarketResult {
        rows,
        latest_date: prepared.latest_date,
        live_metrics: prepared.live_metrics,
        deferred_history_days: prepared.deferred_history_days,
    })
}

pub(crate) fn build_limit_up_incremental(
    dir: &Path,
    max_dates: u32,
    clock_hint: Option<MarketClock>,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<BuildMarketResult, String> {
    let prepared = prepare_days_incremental(
        dir,
        max_dates,
        clock_hint,
        StdDuration::from_secs(15),
        cancel,
        &on_progress,
    )?;
    on_progress(&format!(
        "正在根据 {} 个交易日计算涨停连板",
        prepared.days.len()
    ));
    let rows = limit_up_from_days(&prepared.days);
    if rows.is_empty() {
        return Err("本地行情里暂无涨停股票".into());
    }
    on_progress(&format!("涨停 {} 只", rows.len()));
    Ok(BuildMarketResult {
        rows,
        latest_date: prepared.latest_date,
        live_metrics: prepared.live_metrics,
        deferred_history_days: prepared.deferred_history_days,
    })
}

/// 涨停轻量化路径专用：仅通过 SQLite `(code, trade_date)` 索引读取约几十只涨停股的本地历史（< 2ms），
/// 为东方财富涨停池直出记录补全 `近日涨幅`、连续涨跌幅、累计换手率与本机连板校准，彻底免去扫描全市场 5400 只。
pub(crate) fn enrich_zt_rows_from_local(dir: &Path, rows: &mut [StockRow], target_date: &str) {
    if rows.is_empty() || !dir.is_dir() || !is_iso_date(target_date) {
        return;
    }
    let mut codes: Vec<String> = rows
        .iter()
        .filter_map(|row| row.get("股票代码").map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    codes.sort();
    codes.dedup();
    if codes.is_empty() {
        return;
    }
    let code_refs: Vec<&str> = codes.iter().map(String::as_str).collect();
    let min_date = NaiveDate::parse_from_str(target_date, "%Y-%m-%d")
        .ok()
        .map(|d| {
            (d - Duration::days(LOOKBACK_CALENDAR_DAYS))
                .format("%Y-%m-%d")
                .to_string()
        })
        .unwrap_or_else(|| {
            (shanghai_today() - Duration::days(LOOKBACK_CALENDAR_DAYS))
                .format("%Y-%m-%d")
                .to_string()
        });
    let Some((cal_from_db, hist_from_db)) =
        market_sqlite::query_codes_history(dir, &code_refs, &min_date)
    else {
        return;
    };
    let mut calendar_set: BTreeSet<String> = cal_from_db
        .into_iter()
        .filter(|d| d.as_str() <= target_date)
        .collect();
    let db_last = calendar_set.iter().next_back().cloned();
    let holidays = load_holidays(dir);
    insert_missing_weekdays_between(&mut calendar_set, &holidays, db_last.as_deref(), target_date);
    calendar_set.insert(target_date.to_string());
    let calendar_owned: Vec<String> = calendar_set.into_iter().collect();
    let calendar: Vec<&str> = calendar_owned.iter().map(String::as_str).collect();
    let calendar_index = build_calendar_index(&calendar);

    for row in rows.iter_mut() {
        let code = row.get("股票代码").map(String::as_str).unwrap_or("").trim();
        if code.is_empty() {
            continue;
        }
        let price = row
            .get("现价")
            .or_else(|| row.get("收盘价(元)"))
            .and_then(|v| to_optional_float(v))
            .filter(|v| v.is_finite() && *v > 0.0);
        let Some(close) = price else {
            continue;
        };
        let today_pct = row
            .get("今日涨跌幅")
            .and_then(|v| to_optional_float(v))
            .filter(|v| v.is_finite());
        let today_turnover = row
            .get("今日换手率")
            .and_then(|v| to_optional_float(v))
            .filter(|v| v.is_finite() && *v >= 0.0);
        let live_bar = StoredBar {
            code: intern_bar_str(code),
            name: intern_bar_str(row.get("股票简称").map(String::as_str).unwrap_or("")),
            industry: intern_bar_str(row.get("所属行业").map(String::as_str).unwrap_or("")),
            open: row.get("今开").and_then(|v| to_optional_float(v)),
            close,
            high: row.get("今高").and_then(|v| to_optional_float(v)),
            low: row.get("今低").and_then(|v| to_optional_float(v)),
            prev_close: today_pct
                .filter(|p| *p > -99.0)
                .map(|p| close / (1.0 + p / 100.0)),
            volume: None,
            change_pct: today_pct,
            turnover: today_turnover,
        };

        let mut series: Vec<(String, StoredBar)> = hist_from_db
            .get(code)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|(d, _)| d.as_str() < target_date)
            .collect();
        series.push((target_date.to_string(), live_bar));
        if !series.windows(2).all(|w| w[0].0 < w[1].0) {
            series.sort_by(|a, b| a.0.cmp(&b.0));
            series.dedup_by(|a, b| a.0 == b.0);
        }
        let bars: Vec<(&str, &StoredBar)> =
            series.iter().map(|(d, b)| (d.as_str(), b)).collect();
        let seq = recent_daily_pcts(&bars, &calendar, &calendar_index);
        if !seq.is_empty() {
            row.insert("近日涨幅".into(), seq);
        }
        let pool_lbc = row
            .get("连板天数")
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(1)
            .max(1);
        let local_lbc = consecutive_limits(&bars, &calendar, &calendar_index);
        let effective_lbc = pool_lbc.max(local_lbc).max(1);
        row.insert("连板天数".into(), effective_lbc.to_string());
        row.insert("连涨天数".into(), effective_lbc.to_string());
        if effective_lbc > 1 && bars.len() >= effective_lbc {
            let start = bars.len() - effective_lbc;
            // 仅当区间内所有本地日线在交易日历上严格连续时，才写入累计涨跌幅与累计换手率，避免跨缺口日拼接失真。
            let contiguous = (start + 1..bars.len()).all(|i| {
                previous_calendar_date(&calendar, &calendar_index, bars[i].0)
                    == Some(bars[i - 1].0)
            });
            if contiguous {
                if let Some(cum_pct) = cumulative_pct_dated(&bars, start) {
                    row.insert("连续涨跌幅".into(), format_signed_percent(Some(cum_pct)));
                }
                if let Some(cum_turn) = sum_turnover_dated(&bars[start..]) {
                    row.insert("累计换手率".into(), format!("{cum_turn:.2}%"));
                }
            }
        }
        if row
            .get("所属行业")
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            if let Some(ind) = bars.iter().rev().find_map(|(_, b)| {
                let s = b.industry.trim();
                (!s.is_empty()).then(|| s.to_string())
            }) {
                row.insert("所属行业".into(), ind);
            }
        }
    }

    // 校准连板数后按连板天数降序、首次封板升序、代码升序重排并重编序号，保证与涨停主路径顺序一致。
    rows.sort_by(|a, b| {
        let la = a
            .get("连板天数")
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(1);
        let lb = b
            .get("连板天数")
            .and_then(|s| s.trim().parse::<usize>().ok())
            .unwrap_or(1);
        let sa = a.get("首次封板").map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("99:99:99");
        let sb = b.get("首次封板").map(|s| s.trim()).filter(|s| !s.is_empty()).unwrap_or("99:99:99");
        let ca = a.get("股票代码").map(String::as_str).unwrap_or("");
        let cb = b.get("股票代码").map(String::as_str).unwrap_or("");
        lb.cmp(&la).then_with(|| sa.cmp(sb)).then_with(|| ca.cmp(cb))
    });
    for (idx, row) in rows.iter_mut().enumerate() {
        row.insert("序号".into(), (idx + 1).to_string());
    }
}

fn is_final_historical_source(source: &str) -> bool {
    matches!(
        source,
        "eastmoney" | "eastmoney+szse" | "eastmoney-close" | "eastmoney-val"
    )
}

fn is_partial_source(source: &str) -> bool {
    source.ends_with("-partial")
}

/// 将新拉取的日行情与已落盘记录合并：
/// 1. 禁止用残缺源（*-partial）覆盖已有完整日线；
/// 2. 禁止用缺 OHLC/换手的历史估值源（eastmoney / eastmoney-val）降级覆盖已定稿的完整日线（eastmoney-close / eastmoney / eastmoney+szse）；
/// 3. 历史收盘源升级旧日盘中快照（eastmoney-live）时，保留已有 prev_close；
///    若收盘价一致，同时保留其 open/high/low/volume 避免压平离线 K 线。
fn merge_with_existing_day(mut incoming: DayFile, existing: Option<DayFile>) -> Option<DayFile> {
    let Some(existing) = existing else {
        return Some(incoming);
    };
    if is_partial_source(&incoming.source) && !is_partial_source(&existing.source) {
        return None;
    }
    if is_final_historical_source(&existing.source) && !is_final_historical_source(&incoming.source)
    {
        return None;
    }
    if existing.source == "eastmoney-close"
        && matches!(incoming.source.as_str(), "eastmoney" | "eastmoney-val")
    {
        return None;
    }
    if matches!(existing.source.as_str(), "eastmoney" | "eastmoney+szse")
        && incoming.source == "eastmoney-val"
    {
        return None;
    }
    if is_final_historical_source(&incoming.source) && !existing.rows.is_empty() {
        let prev_by_code: HashMap<&str, &StoredBar> = existing
            .rows
            .iter()
            .map(|r| (r.code.as_ref(), r))
            .collect();
        for row in &mut incoming.rows {
            let Some(old) = prev_by_code.get(row.code.as_ref()) else {
                continue;
            };
            if row.prev_close.is_none() {
                row.prev_close = old.prev_close;
            }
            if (old.close - row.close).abs() <= 0.005 {
                if row.open.is_none() {
                    row.open = old.open;
                }
                if row.high.is_none() {
                    row.high = old.high;
                }
                if row.low.is_none() {
                    row.low = old.low;
                }
                if row.volume.is_none() {
                    row.volume = old.volume;
                }
                if row.turnover.is_none() {
                    row.turnover = old.turnover;
                }
            }
        }
    }
    Some(incoming)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SyncPlan {
    fetch_live: bool,
    history_dates: Vec<String>,
    deferred_history: usize,
}

/// 智能增量同步规划：
/// 1. 最新交易日已盘后定稿（eastmoney-close / eastmoney）时不再重复拉取；
/// 2. 盘中（live_finalized = false）且本地已有 ≥20 日基线时，仅更新当日与最近 5 日内缺口，避免盘中阻塞拉老历史；
/// 3. 冷启动（<20 日）先补至 20 日快速可用，后续盘后每次刷新渐进补齐 6 天直至覆盖 90 日；
/// 4. 若用户在设置中显式填写 max_dates > 0，严格遵守其单次上限。
fn select_incremental_plan(
    candidates: &[String],
    live_date: Option<&str>,
    live_finalized: bool,
    finalized_stored: &HashSet<String>,
    holidays: &HashSet<String>,
    existing_day_count: usize,
    max_dates: u32,
) -> SyncPlan {
    let fetch_live = live_date.is_some_and(|ld| !finalized_stored.contains(ld));

    let non_holiday_candidates: Vec<&String> = candidates
        .iter()
        .filter(|d| !holidays.contains(d.as_str()))
        .collect();
    let recent_window: HashSet<&str> = non_holiday_candidates
        .iter()
        .take(RECENT_PRIORITY_DAYS)
        .map(|d| d.as_str())
        .collect();

    let missing_history: Vec<String> = non_holiday_candidates
        .iter()
        .filter(|d| Some(d.as_str()) != live_date && !finalized_stored.contains(d.as_str()))
        .map(|d| (*d).clone())
        .collect();

    if missing_history.is_empty() {
        return SyncPlan {
            fetch_live,
            history_dates: Vec::new(),
            deferred_history: 0,
        };
    }

    let take = if max_dates > 0 {
        (max_dates as usize)
            .saturating_sub(usize::from(fetch_live))
            .min(missing_history.len())
    } else {
        let recent_missing = missing_history
            .iter()
            .filter(|d| recent_window.contains(d.as_str()))
            .count();
        if existing_day_count < COLD_START_MIN_DAYS {
            let need_to_baseline = COLD_START_MIN_DAYS
                .saturating_sub(existing_day_count)
                .saturating_sub(usize::from(fetch_live));
            need_to_baseline
                .max(recent_missing)
                .min(missing_history.len())
        } else if !live_finalized && live_date.is_some() {
            // 盘中已有 20 日基线：只补最近 5 日内缺口，老历史推迟到盘后渐进补齐
            recent_missing.min(missing_history.len())
        } else {
            // 盘后/休市：优先补近期缺口，同时渐进补齐一批老历史（最多 6 天）
            (recent_missing + PROGRESSIVE_BACKFILL_BATCH).min(missing_history.len())
        }
    };

    let deferred_history = missing_history.len().saturating_sub(take);
    let history_dates = missing_history.into_iter().take(take).collect();
    SyncPlan {
        fetch_live,
        history_dates,
        deferred_history,
    }
}

fn prepare_days_incremental(
    dir: &Path,
    max_dates: u32,
    clock_hint: Option<MarketClock>,
    max_intraday_reuse: StdDuration,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<PreparedMarket, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    fs::create_dir_all(dir).map_err(|err| format!("无法创建行情库: {err}"))?;
    let today = shanghai_today();
    let clock = match clock_hint {
        Some(c) => Some(c),
        None => {
            on_progress("正在探测最新市场交易日…");
            match daily_quotes::probe_market_clock(Some(cancel)) {
                Ok(c) => Some(c),
                Err(err) if err == "已取消" => return Err(err),
                Err(_) => None,
            }
        }
    };
    let effective_today = clock
        .as_ref()
        .and_then(|c| NaiveDate::parse_from_str(&c.date, "%Y-%m-%d").ok())
        .map(|d| d.min(today))
        .unwrap_or(today);
    let live_date_str = clock.as_ref().map(|c| c.date.as_str());
    let live_finalized = clock.as_ref().is_some_and(|c| c.finalized_close);
    // 盘后定稿时，严格早于最新收盘交易日的无数据日均可安全记为休市日（修复周四休市、周五收盘后周末反复重查的问题）。
    let holiday_guard_cutoff = if live_finalized {
        effective_today.format("%Y-%m-%d").to_string()
    } else {
        (effective_today - Duration::days(2))
            .format("%Y-%m-%d")
            .to_string()
    };
    let candidates = lookback_dates(effective_today);
    let holidays = load_holidays(dir);
    let day_sources = market_sqlite::stored_day_sources(dir);
    // 已定稿的盘后快照（eastmoney-close）和历史收盘（eastmoney / eastmoney+szse）均视为终态，不再重复拉取。
    let finalized_stored: HashSet<String> = day_sources
        .iter()
        .filter(|(_, src)| is_final_historical_source(src.as_str()))
        .map(|(date, _)| date.clone())
        .collect();

    let plan = select_incremental_plan(
        &candidates,
        live_date_str,
        live_finalized,
        &finalized_stored,
        &holidays,
        day_sources.len(),
        max_dates,
    );

    let total_steps = usize::from(plan.fetch_live) + plan.history_dates.len();
    if total_steps == 0 {
        on_progress(&format!(
            "行情库已是 {} 最新收盘数据（共 {} 个交易日），跳过重复拉取",
            live_date_str.unwrap_or("最新"),
            day_sources.len()
        ));
    } else if plan.deferred_history > 0 {
        on_progress(&format!(
            "行情库已有 {} 日，本次增量更新 {} 天（其余 {} 天历史将按需渐进补齐）",
            day_sources.len(),
            total_steps,
            plan.deferred_history
        ));
    } else {
        on_progress(&format!(
            "行情库已有 {} 个交易日，本次增量补齐 {} 天",
            day_sources.len(),
            total_steps
        ));
    }

    let mut last_error: Option<String> = None;
    let mut live_metrics: Option<Arc<HashMap<String, QuoteMetrics>>> = None;
    let report = Mutex::new(&on_progress);
    let emit_progress = |msg: &str| {
        if let Ok(cb) = report.lock() {
            cb(msg);
        }
    };

    // 1. 仅当最新交易日尚未盘后定稿时，走单通道实时快照（400 只/批 ≈ 14 请求，同时带回全部实时扩展指标）
    if plan.fetch_live {
        if let Some(ref clk) = clock {
            if cancel.load(Ordering::SeqCst) {
                return Err("已取消".into());
            }
            let mut known_codes = market_sqlite::latest_universe_codes(dir);
            // 仅在盘后定稿且当日尚未终态落盘时顺带刷新一次全市场代码表并集（盘中免去估值表请求），确保当日新股及时纳入。
            if clk.finalized_close
                && !finalized_stored.contains(&clk.date)
                && known_codes.len() >= 3_000
            {
                if let Ok(fresh_codes) =
                    daily_quotes::discover_universe_codes_via_valuation(&clk.date, Some(cancel))
                {
                    known_codes.extend(fresh_codes);
                    known_codes.sort();
                    known_codes.dedup();
                }
            }
            match daily_quotes::fetch_live_market_bundle(
                &known_codes,
                clk,
                max_intraday_reuse,
                Some(cancel),
                emit_progress,
            ) {
                Ok(bundle) => {
                    if !bundle.quotes.rows.is_empty() {
                        let incoming = day_from_quotes(&bundle.quotes);
                        let existing = if day_sources.contains_key(&clk.date) {
                            market_sqlite::load_days_batch(dir, std::slice::from_ref(&clk.date))
                                .into_iter()
                                .next()
                        } else {
                            None
                        };
                        if let Some(merged) = merge_with_existing_day(incoming, existing) {
                            save_day(dir, &merged)?;
                        }
                    }
                    live_metrics = Some(bundle.metrics);
                }
                Err(err) if err == "已取消" => return Err(err),
                Err(err) => {
                    emit_progress(&format!("实时单通道暂不可用，回退补齐 {}…", clk.date));
                    match daily_quotes::fetch_daily_closes_cancelable(&clk.date, Some(cancel)) {
                        Ok(quotes) if !quotes.rows.is_empty() => {
                            let incoming = day_from_quotes(&quotes);
                            let existing = if day_sources.contains_key(&clk.date) {
                                market_sqlite::load_days_batch(dir, std::slice::from_ref(&clk.date))
                                    .into_iter()
                                    .next()
                            } else {
                                None
                            };
                            if let Some(merged) = merge_with_existing_day(incoming, existing) {
                                save_day(dir, &merged)?;
                            }
                            if let Some(cached) = daily_quotes::cached_live_bundle(
                                &clk.date,
                                StdDuration::from_secs(60),
                            ) {
                                live_metrics = Some(cached.metrics);
                            }
                        }
                        Ok(_) => {}
                        Err(e) if e == "已取消" => return Err(e),
                        Err(e) => {
                            emit_progress(&format!("{} 行情未更新: {e}", clk.date));
                            last_error = Some(format!("{err}；{e}"));
                        }
                    }
                }
            }
        }
    } else if let Some(ref clk) = clock {
        if let Some(cached) =
            daily_quotes::cached_live_bundle(&clk.date, StdDuration::from_secs(18 * 3600))
        {
            live_metrics = Some(cached.metrics);
        }
    }

    // 2. 增量并发补齐缺失的历史交易日
    let fetch_history_one = |date: &str| -> Result<(), String> {
        match daily_quotes::fetch_daily_closes_cancelable(date, Some(cancel)) {
            Ok(quotes) => {
                if !quotes.rows.is_empty() {
                    let incoming = day_from_quotes(&quotes);
                    let existing = if day_sources.contains_key(date) {
                        market_sqlite::load_days_batch(dir, &[date.to_string()])
                            .into_iter()
                            .next()
                    } else {
                        None
                    };
                    if let Some(merged) = merge_with_existing_day(incoming, existing) {
                        save_day(dir, &merged)?;
                    }
                }
                Ok(())
            }
            Err(err) if err == "已取消" => Err(err),
            Err(err)
                if is_closed_day(&err)
                    && date < holiday_guard_cutoff.as_str()
                    && !day_sources.contains_key(date) =>
            {
                remember_holiday(dir, date)?;
                Ok(())
            }
            Err(err) => {
                emit_progress(&format!("{date} 历史行情未更新: {err}"));
                Err(err)
            }
        }
    };

    if !plan.history_dates.is_empty() && !cancel.load(Ordering::SeqCst) {
        let history = &plan.history_dates;
        let next_idx = AtomicUsize::new(0);
        let done_count = AtomicUsize::new(usize::from(plan.fetch_live));
        let shared_err: Mutex<Option<String>> = Mutex::new(None);
        let workers = history.len().min(3);
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= history.len() {
                        break;
                    }
                    let date = &history[idx];
                    let step = done_count.fetch_add(1, Ordering::Relaxed) + 1;
                    emit_progress(&format!("正在增量补齐 {date} 历史 {step}/{total_steps}"));
                    match fetch_history_one(date) {
                        Ok(()) => {}
                        Err(err) if err == "已取消" => break,
                        Err(err) => {
                            *shared_err.lock().unwrap_or_else(|e| e.into_inner()) = Some(err);
                        }
                    }
                });
            }
        });
        if let Some(err) = shared_err.into_inner().unwrap_or_else(|e| e.into_inner()) {
            last_error = Some(err);
        }
    }

    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    prune_old_days(dir, today);
    let mut load_dates: Vec<String> = stored_dates(dir).into_iter().collect();
    load_dates.sort();
    if load_dates.len() > MAX_STRATEGY_TRADING_DAYS {
        load_dates = load_dates.split_off(load_dates.len() - MAX_STRATEGY_TRADING_DAYS);
    }
    let days = if load_dates.is_empty() {
        load_days_cached(dir, &candidates)
    } else {
        load_days_cached(dir, &load_dates)
    };
    if days.is_empty() {
        return Err(last_error.unwrap_or_else(|| "本地还没有可用行情".into()));
    }
    let latest_date = days.last().map(|d| d.date.clone()).unwrap_or_default();
    Ok(PreparedMarket {
        days,
        latest_date,
        live_metrics,
        deferred_history_days: plan.deferred_history,
    })
}

fn prune_old_days(dir: &Path, today: NaiveDate) {
    let cutoff = (today - Duration::days(RETENTION_CALENDAR_DAYS))
        .format("%Y-%m-%d")
        .to_string();
    let _ = market_sqlite::prune_old_days(dir, &cutoff);
    if let Ok(mut cache) = day_cache().lock() {
        cache.retain(|(d, date), _| d != dir || date.as_str() >= cutoff.as_str());
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Some(date) = name.strip_suffix(".json") else {
                continue;
            };
            if is_iso_date(date) && date < cutoff.as_str() {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
}

fn lookback_dates(today: NaiveDate) -> Vec<String> {
    let mut dates = Vec::new();
    for offset in 0..=LOOKBACK_CALENDAR_DAYS {
        let date = today - Duration::days(offset);
        if matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        dates.push(date.format("%Y-%m-%d").to_string());
    }
    dates
}

#[cfg(test)]
fn dates_to_sync(
    candidates: &[String],
    stored: &HashSet<String>,
    holidays: &HashSet<String>,
    max_dates: u32,
) -> Vec<String> {
    let mut plan = Vec::new();
    // 最近 REFRESH_RECENT 个非休市交易日中，仅拉取尚未终态落盘的日期，避免无效槽位占用 max_dates 配额。
    for date in candidates
        .iter()
        .filter(|date| !holidays.contains(date.as_str()))
        .take(REFRESH_RECENT)
    {
        if !stored.contains(date) {
            plan.push(date.clone());
        }
    }
    for date in candidates {
        if holidays.contains(date) || stored.contains(date) || plan.iter().any(|item| item == date) {
            continue;
        }
        plan.push(date.clone());
    }
    if max_dates > 0 {
        plan.truncate(max_dates as usize);
    }
    plan
}

fn is_closed_day(err: &str) -> bool {
    err.contains("不是交易日")
}

fn day_from_quotes(quotes: &DailyQuotes) -> DayFile {
    let mut pool = bar_str_pool().lock().unwrap_or_else(|e| e.into_inner());
    let mut rows = quotes
        .rows
        .iter()
        .filter_map(|quote| stored_from_quote(quote, &mut pool))
        .collect::<Vec<_>>();
    drop(pool);
    rows.sort_by(|left, right| left.code.cmp(&right.code));
    DayFile {
        date: quotes.date.clone(),
        source: quotes.source.clone(),
        rows,
    }
}

fn stored_from_quote(quote: &DailyQuote, pool: &mut HashSet<Arc<str>>) -> Option<StoredBar> {
    let close = quote.close?;
    if !close.is_finite() || close <= 0.0 {
        return None;
    }
    Some(StoredBar {
        code: intern_bar_str_in(pool, &quote.code),
        name: intern_bar_str_in(pool, &quote.name),
        industry: intern_bar_str_in(pool, &quote.industry),
        open: quote.open.filter(|value| value.is_finite() && *value > 0.0),
        close,
        high: quote.high.filter(|value| value.is_finite() && *value > 0.0),
        low: quote.low.filter(|value| value.is_finite() && *value > 0.0),
        prev_close: quote.prev_close.filter(|value| value.is_finite() && *value > 0.0),
        volume: quote.volume.filter(|value| value.is_finite() && *value >= 0.0),
        change_pct: quote.change_pct.filter(|value| value.is_finite()),
        turnover: quote.turnover.filter(|value| value.is_finite() && *value >= 0.0),
    })
}

fn save_day(dir: &Path, day: &DayFile) -> Result<(), String> {
    if day.rows.is_empty() {
        return Ok(());
    }
    market_sqlite::save_day(dir, day)?;
    let sorted = is_sorted_by_code(&day.rows);
    let key = (dir.to_path_buf(), day.date.clone());
    if let Ok(mut cache) = day_cache().lock() {
        if cache.len() >= MAX_DAY_CACHE && !cache.contains_key(&key) {
            evict_lru_day_entry(&mut cache);
        }
        cache.insert(
            key,
            CachedDayEntry {
                day: Arc::new(day.clone()),
                sorted_by_code: sorted,
                last_used: next_day_cache_tick(),
            },
        );
    }
    Ok(())
}

#[cfg(test)]
fn load_days(dir: &Path, candidates: &[String]) -> Vec<DayFile> {
    let mut days = Vec::new();
    for date in candidates {
        let Some(day) = market_sqlite::load_day(dir, date) else {
            continue;
        };
        if day.date == *date && !day.rows.is_empty() {
            days.push(day);
        }
    }
    days.sort_by(|left, right| left.date.cmp(&right.date));
    days
}

fn load_days_cached_with_meta(dir: &Path, dates: &[String]) -> Vec<(Arc<DayFile>, bool)> {
    let mut days = Vec::with_capacity(dates.len());
    let mut missing = Vec::new();
    if let Ok(mut cache) = day_cache().lock() {
        for date in dates {
            let key = (dir.to_path_buf(), date.clone());
            if let Some(entry) = cache.get_mut(&key) {
                if entry.day.date == *date && !entry.day.rows.is_empty() {
                    entry.last_used = next_day_cache_tick();
                    days.push((Arc::clone(&entry.day), entry.sorted_by_code));
                }
            } else {
                missing.push(date.clone());
            }
        }
    } else {
        missing.extend(dates.iter().cloned());
    }
    if !missing.is_empty() {
        let fetched = market_sqlite::load_days_batch(dir, &missing);
        let mut cache_guard = day_cache().lock().ok();
        for parsed in fetched {
            if parsed.rows.is_empty() {
                continue;
            }
            let sorted = is_sorted_by_code(&parsed.rows);
            let date_key = parsed.date.clone();
            let arc = Arc::new(parsed);
            if let Some(cache) = cache_guard.as_mut() {
                let key = (dir.to_path_buf(), date_key);
                if cache.len() >= MAX_DAY_CACHE && !cache.contains_key(&key) {
                    evict_lru_day_entry(cache);
                }
                cache.insert(
                    key,
                    CachedDayEntry {
                        day: Arc::clone(&arc),
                        sorted_by_code: sorted,
                        last_used: next_day_cache_tick(),
                    },
                );
            }
            days.push((arc, sorted));
        }
    }
    days.sort_by(|left, right| left.0.date.cmp(&right.0.date));
    days
}

fn load_days_cached(dir: &Path, dates: &[String]) -> Vec<Arc<DayFile>> {
    load_days_cached_with_meta(dir, dates)
        .into_iter()
        .map(|(day, _)| day)
        .collect()
}

fn stored_dates(dir: &Path) -> HashSet<String> {
    market_sqlite::stored_dates(dir)
}

pub(crate) fn is_iso_date(text: &str) -> bool {
    text.len() == 10 && NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok()
}

fn load_holidays(dir: &Path) -> HashSet<String> {
    market_sqlite::load_holidays(dir)
}

fn remember_holiday(dir: &Path, date: &str) -> Result<(), String> {
    market_sqlite::remember_holiday(dir, date)
}

fn collect_candidate_histories<'a, D: Borrow<DayFile>>(
    days: &'a [D],
    candidates: &[&'a str],
) -> HashMap<&'a str, Vec<(&'a str, &'a StoredBar)>> {
    if candidates.is_empty() {
        return HashMap::new();
    }
    let last_len = days.last().map(|d| d.borrow().rows.len()).unwrap_or(0);
    let use_binary = candidates.len().saturating_mul(16) < last_len;

    // 当候选股占全市场大半且各日行按 code 有序（SQLite ORDER BY code ASC），用零哈希双指针归并省去 ~67 万次 SipHash。
    if !use_binary && days.iter().all(|d| is_sorted_by_code(&d.borrow().rows)) {
        let mut sorted_codes: Vec<&'a str> = candidates.to_vec();
        if !sorted_codes.windows(2).all(|w| w[0] < w[1]) {
            sorted_codes.sort_unstable();
            sorted_codes.dedup();
        }
        let mut buckets: Vec<Vec<(&'a str, &'a StoredBar)>> = (0..sorted_codes.len())
            .map(|_| Vec::with_capacity(days.len()))
            .collect();
        for day_item in days {
            let day = day_item.borrow();
            let date = day.date.as_str();
            let rows = &day.rows;
            let mut ci = 0usize;
            let mut ri = 0usize;
            while ci < sorted_codes.len() && ri < rows.len() {
                match sorted_codes[ci].cmp(rows[ri].code.as_ref()) {
                    std::cmp::Ordering::Equal => {
                        buckets[ci].push((date, &rows[ri]));
                        ci += 1;
                        ri += 1;
                    }
                    std::cmp::Ordering::Less => ci += 1,
                    std::cmp::Ordering::Greater => ri += 1,
                }
            }
        }
        let mut by_code = HashMap::with_capacity(sorted_codes.len());
        for (code, series) in sorted_codes.into_iter().zip(buckets) {
            if !series.is_empty() {
                by_code.insert(code, series);
            }
        }
        return by_code;
    }

    let mut by_code: HashMap<&'a str, Vec<(&'a str, &'a StoredBar)>> =
        HashMap::with_capacity(candidates.len());
    for &code in candidates {
        by_code
            .entry(code)
            .or_insert_with(|| Vec::with_capacity(days.len()));
    }
    for day_item in days {
        let day = day_item.borrow();
        let date = day.date.as_str();
        if use_binary && is_sorted_by_code(&day.rows) {
            for (&code, series) in by_code.iter_mut() {
                if let Some(bar) = find_bar(day, true, code) {
                    series.push((date, bar));
                }
            }
        } else {
            for bar in &day.rows {
                if let Some(series) = by_code.get_mut(bar.code.as_ref()) {
                    series.push((date, bar));
                }
            }
        }
    }
    by_code.retain(|_, v| !v.is_empty());
    by_code
}

#[cfg(test)]
fn ladder_from_days<D: Borrow<DayFile>>(days: &[D]) -> Vec<StockRow> {
    ladder_from_days_with_holidays(days, None)
}

fn ladder_from_days_with_holidays<D: Borrow<DayFile>>(
    days: &[D],
    holidays: Option<&HashSet<String>>,
) -> Vec<StockRow> {
    let calendar: Vec<&str> = days.iter().map(|day| day.borrow().date.as_str()).collect();
    let calendar_index = build_calendar_index(&calendar);
    let Some(last_day) = days.last().map(Borrow::borrow) else {
        return Vec::new();
    };
    // 纳入最新交易日全市场全部有效非停牌标的（含当日平盘/回调股，连涨天数记 0），以便筛选近 3–5 日震荡上涨趋势。
    let mut candidates: Vec<&str> = Vec::with_capacity(last_day.rows.len());
    for bar in &last_day.rows {
        if bar.close.is_finite() && bar.close > 0.0 {
            candidates.push(bar.code.as_ref());
        }
    }
    let strictly_ordered = calendar.windows(2).all(|w| w[0] < w[1]);
    let by_code = collect_candidate_histories(days, &candidates);
    let mut items: Vec<(&str, Vec<(&str, &StoredBar)>)> = by_code.into_iter().collect();
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(1, 6);
    let mut ranked = if items.len() >= 256 && workers > 1 {
        let chunk_size = items.len().div_ceil(workers);
        std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(workers);
            for chunk in items.chunks_mut(chunk_size) {
                let calendar = &calendar;
                let calendar_index = &calendar_index;
                handles.push(scope.spawn(move || {
                    let mut local = Vec::with_capacity(chunk.len());
                    for (code, bars) in chunk.iter_mut() {
                        if !strictly_ordered {
                            bars.sort_by(|left, right| left.0.cmp(right.0));
                            bars.dedup_by(|left, right| left.0 == right.0);
                        }
                        if let Some(entry) =
                            market_row_of(code, bars, calendar, calendar_index, holidays)
                        {
                            local.push(entry);
                        }
                    }
                    local
                }));
            }
            let mut merged = Vec::with_capacity(candidates.len());
            for handle in handles {
                if let Ok(part) = handle.join() {
                    merged.extend(part);
                }
            }
            merged
        })
    } else {
        let mut local = Vec::with_capacity(items.len());
        for (code, mut bars) in items {
            if !strictly_ordered {
                bars.sort_by(|left, right| left.0.cmp(right.0));
                bars.dedup_by(|left, right| left.0 == right.0);
            }
            if let Some(entry) = market_row_of(code, &bars, &calendar, &calendar_index, holidays) {
                local.push(entry);
            }
        }
        local
    };
    ranked.sort_by(|left, right| {
        right
            .days
            .cmp(&left.days)
            .then_with(|| right.pct.partial_cmp(&left.pct).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| left.code.cmp(&right.code))
    });
    ranked
        .into_iter()
        .enumerate()
        .map(|(index, streak)| streak.into_row(index + 1))
        .collect()
}

struct ChipStrategyMetrics {
    sample_days: usize,
    profit_ratio: Option<f64>,
    conc70: Option<f64>,
    avg_cost: Option<f64>,
    peak_price: Option<f64>,
    from_high_pct: Option<f64>,
    bias_ma5: Option<f64>,
    bias_ma20: Option<f64>,
    ma_bull_level: u8,
    up_down_vol_ratio: Option<f64>,
    ret5: Option<f64>,
    turn5: Option<f64>,
}

impl ChipStrategyMetrics {
    fn write_to_row(&self, row: &mut StockRow) {
        row.insert("筹码算法版本".into(), CHIP_METRICS_VERSION.into());
        row.insert("筹码样本日".into(), self.sample_days.to_string());
        if let Some(v) = self.profit_ratio {
            row.insert("筹码获利盘".into(), format!("{v:.1}%"));
        }
        if let Some(v) = self.conc70 {
            row.insert("筹码集中度".into(), format!("{v:.1}%"));
        }
        if let Some(v) = self.avg_cost {
            row.insert("筹码成本".into(), format_price(Some(v)));
        }
        if let Some(v) = self.peak_price {
            row.insert("筹码主峰".into(), format_price(Some(v)));
        }
        if let Some(v) = self.from_high_pct {
            row.insert("距高点".into(), format_signed_percent(Some(v)));
        }
        if let Some(v) = self.bias_ma5 {
            row.insert("MA5乖离".into(), format_signed_percent(Some(v)));
        }
        if let Some(v) = self.bias_ma20 {
            row.insert("MA20乖离".into(), format_signed_percent(Some(v)));
        }
        row.insert("均线多头".into(), self.ma_bull_level.to_string());
        if let Some(v) = self.up_down_vol_ratio {
            row.insert("阳阴量比".into(), format!("{v:.2}"));
        }
        if let Some(v) = self.ret5 {
            row.insert("近5日涨幅".into(), format_signed_percent(Some(v)));
        }
        if let Some(v) = self.turn5 {
            row.insert("近5日均换手".into(), format!("{v:.2}%"));
        }
    }
}

struct AdjBar {
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: Option<f64>,
    turnover: Option<f64>,
    pct: Option<f64>,
}

fn cyq_quantile(lo: f64, step: f64, dist: &[f64], q: f64) -> f64 {
    let mut acc = 0.0;
    for (idx, &d) in dist.iter().enumerate() {
        acc += d;
        if acc >= q {
            return lo + (idx as f64 + 0.5) * step;
        }
    }
    lo + (dist.len() as f64 - 0.5).max(0.0) * step
}

/// 基于本机行情序列计算前复权 CYQ 筹码分布、多周期均线、阶段高点与阳阴量比，用于全市场策略板块筛选。
fn compute_chip_strategy_metrics(
    bars: &[(&str, &StoredBar)],
    holidays: Option<&HashSet<String>>,
    calendar_index: Option<&HashMap<&str, usize>>,
) -> Option<ChipStrategyMetrics> {
    let n = bars.len();
    if n < 5 {
        return None;
    }
    let last_close = bars.last()?.1.close;
    if !last_close.is_finite() || last_close <= 0.0 {
        return None;
    }

    // 1. 逆序构建前复权因子（处理分红送转除权缺口），跳过本机缺口日以防把缺失日的正常波动误判为除权。
    let mut factors = vec![1.0f64; n];
    let mut factor = 1.0f64;
    for i in (1..n).rev() {
        factors[i] = factor;
        let cur = bars[i].1;
        let prev = bars[i - 1].1;
        if prev.close.is_finite()
            && prev.close > 0.0
            && is_ex_rights_discontinuity(cur, prev.close)
            && !has_unrecorded_gap_between_with_calendar(
                bars[i - 1].0,
                bars[i].0,
                holidays,
                None,
                calendar_index,
            )
        {
            let implied_prev = cur
                .prev_close
                .filter(|v| v.is_finite() && *v > 0.0)
                .or_else(|| {
                    cur.change_pct
                        .filter(|p| p.is_finite() && *p > -99.0)
                        .map(|p| cur.close / (1.0 + p / 100.0))
                });
            if let Some(ip) = implied_prev.filter(|v| v.is_finite() && *v > 0.0) {
                factor *= ip / prev.close;
            }
        }
    }
    factors[0] = factor;

    let mut adj: Vec<AdjBar> = Vec::with_capacity(n);
    for (i, (_, bar)) in bars.iter().enumerate() {
        let f = factors[i];
        let close = bar.close * f;
        if !close.is_finite() || close <= 0.0 {
            continue;
        }
        let prev_close = adj
            .last()
            .map(|b| b.close)
            .or_else(|| bar.prev_close.filter(|v| v.is_finite() && *v > 0.0).map(|v| v * f))
            .unwrap_or(close);
        let pct = bar
            .change_pct
            .filter(|v| v.is_finite())
            .or_else(|| (prev_close > 0.0).then_some((close - prev_close) / prev_close * 100.0));
        let open = bar
            .open
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v * f)
            .unwrap_or(prev_close);
        let high = bar
            .high
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v * f)
            .unwrap_or_else(|| close.max(prev_close) * 1.004)
            .max(close)
            .max(open);
        let low = bar
            .low
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| v * f)
            .unwrap_or_else(|| close.min(prev_close) * 0.996)
            .min(close)
            .min(open);
        adj.push(AdjBar {
            open,
            high,
            low,
            close,
            volume: bar.volume.filter(|v| v.is_finite() && *v > 0.0),
            turnover: bar.turnover.filter(|v| v.is_finite() && *v >= 0.0),
            pct,
        });
    }
    let m = adj.len();
    if m < 5 {
        return None;
    }
    let cur = adj[m - 1].close;

    // 2. 64 档三角分布 + 换手衰减 CYQ 筹码模拟（全市场 5400 股 < 40ms）。
    let (profit_ratio, conc70, avg_cost, peak_price) = if m >= 10 {
        const BINS: usize = 64;
        let mut lo = f64::INFINITY;
        let mut hi = f64::NEG_INFINITY;
        for b in &adj {
            if b.low < lo {
                lo = b.low;
            }
            if b.high > hi {
                hi = b.high;
            }
        }
        let span = (hi - lo).max(cur * 0.02).max(0.01);
        lo -= span * 0.02;
        hi += span * 0.02;
        let step = (hi - lo) / BINS as f64;
        let mut dist = [0.0f64; BINS];

        // 缺失历史换手率时，用个股自身已观测换手率（含爆量日振幅阻尼）与当日涨跌幅振幅自校准估算，
        // 避免高活跃突破股按固定 1.5% 衰减导致远古老筹码残留、集中度与成本严重失真。
        let mut known_turns: Vec<f64> = adj
            .iter()
            .filter_map(|b| b.turnover.filter(|v| v.is_finite() && *v > 0.0))
            .collect();
        known_turns.sort_by(|a, b| a.total_cmp(b));
        let base_turn = if !known_turns.is_empty() {
            let med = known_turns[known_turns.len() / 2];
            if known_turns.len() <= 2 {
                let last_abs = adj.last().and_then(|b| b.pct).map(f64::abs).unwrap_or(0.0);
                let vol_scale = (0.75 + last_abs / 5.0).clamp(1.0, 2.2);
                (med / vol_scale).clamp(0.8, 14.0)
            } else {
                med.clamp(0.8, 14.0)
            }
        } else {
            2.0
        };
        let avg_abs_pct = (adj
            .iter()
            .map(|b| b.pct.map(f64::abs).unwrap_or(0.0))
            .sum::<f64>()
            / m as f64)
            .max(0.8);

        for b in &adj {
            let t_pct = match b.turnover.filter(|v| v.is_finite() && *v > 0.0) {
                Some(real_t) => real_t,
                None => {
                    let abs_p = b.pct.map(f64::abs).unwrap_or(0.0);
                    let rel = (0.4 + 0.6 * abs_p / avg_abs_pct).clamp(0.45, 2.4);
                    (base_turn * rel).clamp(0.3, 35.0)
                }
            };
            let t = t_pct.clamp(0.05, 100.0) / 100.0;
            let decay = 1.0 - t;
            for d in &mut dist {
                *d *= decay;
            }
            let avg_p = ((b.open + b.high + b.low + 2.0 * b.close) / 5.0).clamp(b.low, b.high);
            if b.high - b.low < step * 0.5 {
                let idx = (((avg_p - lo) / step).floor() as isize).clamp(0, (BINS - 1) as isize) as usize;
                dist[idx] += t;
            } else {
                let i_start = (((b.low - lo) / step).floor() as isize).clamp(0, (BINS - 1) as isize) as usize;
                let i_end = (((b.high - lo) / step).floor() as isize).clamp(0, (BINS - 1) as isize) as usize;
                let mut weights = [0.0f64; BINS];
                let mut w_sum = 0.0;
                for (i, slot) in weights.iter_mut().enumerate().take(i_end + 1).skip(i_start) {
                    let p = lo + (i as f64 + 0.5) * step;
                    let raw = if p <= avg_p {
                        (p - b.low) / (avg_p - b.low).max(1e-6)
                    } else {
                        (b.high - p) / (b.high - avg_p).max(1e-6)
                    };
                    let w = raw.max(0.05);
                    *slot = w;
                    w_sum += w;
                }
                if w_sum > 0.0 {
                    for i in i_start..=i_end {
                        dist[i] += t * (weights[i] / w_sum);
                    }
                }
            }
        }
        let total: f64 = dist.iter().sum();
        if total > 0.0 {
            for d in &mut dist {
                *d /= total;
            }
            let mut profit = 0.0;
            let mut cost = 0.0;
            let mut peak_idx = 0usize;
            let mut peak_val = -1.0;
            for (i, &d) in dist.iter().enumerate() {
                let p = lo + (i as f64 + 0.5) * step;
                if p <= cur {
                    profit += d;
                }
                cost += p * d;
                if d > peak_val {
                    peak_val = d;
                    peak_idx = i;
                }
            }
            let p15 = cyq_quantile(lo, step, &dist, 0.15);
            let p85 = cyq_quantile(lo, step, &dist, 0.85);
            let conc = if p85 + p15 > 0.0 {
                Some(((p85 - p15) / (p85 + p15) * 100.0).max(0.0))
            } else {
                None
            };
            let peak_p = lo + (peak_idx as f64 + 0.5) * step;
            (
                Some((profit * 100.0).clamp(0.0, 100.0)),
                conc,
                Some(cost),
                Some(peak_p),
            )
        } else {
            (None, None, None, None)
        }
    } else {
        (None, None, None, None)
    };

    // 3. 均线多头与乖离率
    let sma = |period: usize| -> Option<f64> {
        if m < period {
            return None;
        }
        let sum: f64 = adj[m - period..].iter().map(|b| b.close).sum();
        Some(sum / period as f64)
    };
    let ma5 = sma(5);
    let ma10 = sma(10);
    let ma20 = sma(20);
    let ma60 = sma(60);
    let bias_ma5 = ma5.filter(|v| *v > 0.0).map(|v| (cur / v - 1.0) * 100.0);
    let bias_ma20 = ma20.filter(|v| *v > 0.0).map(|v| (cur / v - 1.0) * 100.0);
    let short_bull = matches!((ma5, ma10, ma20), (Some(m5), Some(m10), Some(m20)) if cur > m5 && m5 > m10 && m10 > m20);
    let ma_bull_level = if !short_bull {
        0
    } else if ma60.is_some_and(|m60| cur > m60) {
        2
    } else {
        1
    };

    // 4. 阶段高点距离（近 120 日或全可用区间）
    let hi_window = &adj[m.saturating_sub(120)..];
    let period_high = hi_window
        .iter()
        .map(|b| b.high.max(b.close))
        .fold(0.0f64, f64::max);
    let from_high_pct = (period_high > 0.0).then_some(((cur - period_high) / period_high * 100.0).min(0.0));

    // 5. 近 10 日阳阴量比（优先成交量，沪/北交所历史缺失成交量时回退换手率，口径等价）
    let mut up_sum = 0.0;
    let mut up_cnt = 0usize;
    let mut dn_sum = 0.0;
    let mut dn_cnt = 0usize;
    for b in &adj[m.saturating_sub(10)..] {
        let Some(pct) = b.pct else { continue };
        let Some(act) = b.volume.or_else(|| b.turnover.filter(|v| *v > 0.0)) else {
            continue;
        };
        if pct > 0.0 {
            up_sum += act;
            up_cnt += 1;
        } else if pct < 0.0 {
            dn_sum += act;
            dn_cnt += 1;
        }
    }
    let up_down_vol_ratio = if up_cnt > 0 && dn_cnt > 0 {
        Some(((up_sum / up_cnt as f64) / (dn_sum / dn_cnt as f64)).min(9.99))
    } else if up_cnt >= 3 && dn_cnt == 0 {
        Some(3.0)
    } else {
        None
    };

    // 6. 近 5 日复利涨幅与 5 日均换手
    let ret5 = if m >= 6 && adj[m - 6].close > 0.0 {
        Some((cur / adj[m - 6].close - 1.0) * 100.0)
    } else {
        None
    };
    let mut turn_sum = 0.0;
    let mut turn_cnt = 0usize;
    for b in &adj[m.saturating_sub(5)..] {
        if let Some(t) = b.turnover {
            turn_sum += t;
            turn_cnt += 1;
        }
    }
    let turn5 = (turn_cnt > 0).then_some(turn_sum / turn_cnt as f64);

    Some(ChipStrategyMetrics {
        sample_days: m,
        profit_ratio,
        conc70,
        avg_cost,
        peak_price,
        from_high_pct,
        bias_ma5,
        bias_ma20,
        ma_bull_level,
        up_down_vol_ratio,
        ret5,
        turn5,
    })
}

/// 为升级前的旧快照从本机 SQLite 行情库无感回填全市场筹码与均线策略指标（零外网请求）。
/// 返回是否实际写入了更新（供上层决定是否写回磁盘避免重复回填）。
pub fn backfill_chip_strategy_metrics(dir: &Path, rows: &mut [StockRow], ref_time: Option<&str>) -> bool {
    if rows.is_empty() || !dir.is_dir() {
        return false;
    }
    // 先筛选真正缺失/旧版本的股票代码，若全部已齐直接返回，避免无谓加载 125 日全市场行情。
    let need_codes: Vec<String> = rows
        .iter()
        .filter(|r| {
            let version_ok =
                r.get("筹码算法版本").map(String::as_str) == Some(CHIP_METRICS_VERSION);
            let has_profit = r.get("筹码获利盘").is_some_and(|v| !v.trim().is_empty());
            let short_history_ok = r
                .get("筹码样本日")
                .and_then(|v| v.trim().parse::<usize>().ok())
                .is_some_and(|d| (5..10).contains(&d));
            !(version_ok && (has_profit || short_history_ok))
        })
        .filter_map(|r| r.get("股票代码").map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    if need_codes.is_empty() {
        return false;
    }
    let snap_date = ref_time
        .map(str::trim)
        .and_then(|t| t.get(..10))
        .filter(|d| is_iso_date(d));
    let mut dates: Vec<String> = stored_dates(dir)
        .into_iter()
        .filter(|d| snap_date.is_none_or(|sd| d.as_str() <= sd))
        .collect();
    if dates.len() < 5 {
        return false;
    }
    dates.sort();
    if dates.len() > MAX_STRATEGY_TRADING_DAYS {
        dates = dates.split_off(dates.len() - MAX_STRATEGY_TRADING_DAYS);
    }
    let db_latest = dates.last().map(String::as_str).unwrap_or("");
    if let Some(sd) = snap_date {
        if db_latest != sd {
            return false;
        }
    }
    let days = load_days_cached(dir, &dates);
    if days.len() < 5 {
        return false;
    }
    let holidays = load_holidays(dir);
    let calendar: Vec<&str> = days.iter().map(|d| d.date.as_str()).collect();
    let calendar_index = build_calendar_index(&calendar);
    let code_refs: Vec<&str> = need_codes.iter().map(String::as_str).collect();
    let by_code = collect_candidate_histories(&days, &code_refs);
    let mut updated = false;
    for row in rows.iter_mut() {
        if row.get("筹码获利盘").is_some_and(|v| !v.trim().is_empty())
            && row.get("筹码算法版本").map(String::as_str) == Some(CHIP_METRICS_VERSION)
        {
            continue;
        }
        let code = row.get("股票代码").map(String::as_str).unwrap_or("").trim();
        let Some(bars) = by_code.get(code) else {
            continue;
        };
        if bars.last().map(|(d, _)| *d) != Some(db_latest) {
            continue;
        }
        if let Some(metrics) =
            compute_chip_strategy_metrics(bars, Some(&holidays), Some(&calendar_index))
        {
            metrics.write_to_row(row);
            updated = true;
        }
    }
    updated
}

struct Streak {
    code: String,
    name: String,
    industry: String,
    days: i64,
    pct: f64,
    turnover: Option<f64>,
    today_pct: Option<f64>,
    today_turnover: Option<f64>,
    close: f64,
    high: Option<f64>,
    low: Option<f64>,
    recent_pcts: String,
    chip_metrics: Option<ChipStrategyMetrics>,
}

fn bar_daily_pct(bar: &StoredBar, previous_close: Option<f64>) -> Option<f64> {
    if let Some(pct) = bar.change_pct.filter(|v| v.is_finite()) {
        return Some(pct);
    }
    effective_prev_close(bar, previous_close)
        .filter(|prev| *prev > 0.0 && bar.close.is_finite())
        .map(|prev| (bar.close - prev) / prev * 100.0)
}

/// 收集截至最新交易日的连续不断档逐日涨幅（旧 -> 新，逗号分隔，最多 15 个交易日；遇停牌缺日即止）。
fn recent_daily_pcts(
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> String {
    if bars.is_empty() {
        return String::new();
    }
    let mut rev: Vec<f64> = Vec::with_capacity(bars.len().min(MAX_RECENT_DAILY_PCTS));
    for index in (0..bars.len()).rev() {
        if rev.len() >= MAX_RECENT_DAILY_PCTS {
            break;
        }
        if !rev.is_empty() {
            let newer = bars[index + 1].0;
            if previous_calendar_date(calendar, calendar_index, newer) != Some(bars[index].0) {
                break;
            }
        }
        let previous = previous_trading_close(bars, index, calendar, calendar_index);
        let Some(pct) = bar_daily_pct(bars[index].1, previous) else {
            break;
        };
        rev.push(pct);
    }
    if rev.is_empty() {
        return String::new();
    }
    rev.reverse();
    let mut out = String::with_capacity(rev.len() * 7);
    for (idx, pct) in rev.into_iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let _ = write!(&mut out, "{pct:.2}");
    }
    out
}

/// 将实时接口返回的最新单日涨幅同步进 `近日涨幅`（同日替换末项，跨日追加末项并截断至最近 15 日）。
pub(crate) fn sync_recent_pct_with_live(existing: &str, live_pct: f64, append: bool) -> String {
    if !live_pct.is_finite() {
        return existing.to_string();
    }
    let formatted = format!("{live_pct:.2}");
    let mut items: Vec<String> = existing
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if items.is_empty() {
        return formatted;
    }
    if append {
        items.push(formatted);
        if items.len() > MAX_RECENT_DAILY_PCTS {
            let drop_count = items.len() - MAX_RECENT_DAILY_PCTS;
            items.drain(0..drop_count);
        }
    } else if let Some(last) = items.last_mut() {
        *last = formatted;
    }
    items.join(",")
}

/// 为旧快照或昨日涨停池从本机行情库回填 `近日涨幅`（零外网请求，严格按交易日对齐）。
/// 返回是否实际写入了更新；当缺口标的 ≤ 200 只（如昨日涨停/涨停池）时直走 SQLite 索引，避免加载 16 日全市场 8.6 万行。
pub fn backfill_recent_daily_pcts(
    dir: &Path,
    rows: &mut [StockRow],
    ref_time: Option<&str>,
    allow_append_live: bool,
) -> bool {
    if rows.is_empty() || !dir.is_dir() {
        return false;
    }
    let mut need_codes: Vec<String> = rows
        .iter()
        .filter(|r| !r.get("近日涨幅").is_some_and(|v| !v.trim().is_empty()))
        .filter_map(|r| r.get("股票代码").map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    if need_codes.is_empty() {
        return false;
    }
    let snap_date = ref_time
        .map(str::trim)
        .and_then(|t| t.get(..10))
        .filter(|d| is_iso_date(d));
    let mut dates: Vec<String> = stored_dates(dir)
        .into_iter()
        .filter(|d| snap_date.is_none_or(|sd| d.as_str() <= sd))
        .collect();
    if dates.is_empty() {
        return false;
    }
    dates.sort();
    let keep = MAX_RECENT_DAILY_PCTS + 1;
    if dates.len() > keep {
        dates = dates.split_off(dates.len() - keep);
    }
    let db_latest = dates.last().map(String::as_str).unwrap_or("");
    let min_date = dates.first().map(String::as_str).unwrap_or("");
    let append_live = match snap_date {
        Some(sd) if db_latest == sd => false,
        Some(sd) if allow_append_live && db_latest < sd => {
            match (
                NaiveDate::parse_from_str(sd, "%Y-%m-%d"),
                NaiveDate::parse_from_str(db_latest, "%Y-%m-%d"),
            ) {
                (Ok(a), Ok(b)) if (a - b).num_days() <= 14 => true,
                _ => return false,
            }
        }
        Some(_) => return false,
        None => false,
    };

    let mut updated = false;
    need_codes.sort();
    need_codes.dedup();
    if need_codes.len() <= 200 {
        let code_refs: Vec<&str> = need_codes.iter().map(String::as_str).collect();
        let Some((cal_all, hist_map)) = market_sqlite::query_codes_history(dir, &code_refs, min_date)
        else {
            return false;
        };
        let calendar_owned: Vec<String> = cal_all
            .into_iter()
            .filter(|d| d.as_str() <= db_latest)
            .collect();
        let calendar: Vec<&str> = calendar_owned.iter().map(String::as_str).collect();
        let calendar_index = build_calendar_index(&calendar);
        for row in rows.iter_mut() {
            if row.get("近日涨幅").is_some_and(|v| !v.trim().is_empty()) {
                continue;
            }
            let code = row.get("股票代码").map(String::as_str).unwrap_or("").trim();
            let Some(entries) = hist_map.get(code) else {
                continue;
            };
            let bars: Vec<(&str, &StoredBar)> = entries
                .iter()
                .filter(|(d, _)| d.as_str() <= db_latest)
                .map(|(d, b)| (d.as_str(), b))
                .collect();
            if bars.last().map(|(d, _)| *d) != Some(db_latest) {
                continue;
            }
            let mut seq = recent_daily_pcts(&bars, &calendar, &calendar_index);
            if seq.is_empty() {
                continue;
            }
            if let Some(today_pct) = row
                .get("今日涨跌幅")
                .and_then(|raw| to_optional_float(raw))
                .filter(|v| v.is_finite())
            {
                seq = sync_recent_pct_with_live(&seq, today_pct, append_live);
            }
            if !seq.is_empty() {
                row.insert("近日涨幅".into(), seq);
                updated = true;
            }
        }
        return updated;
    }

    let days = load_days_cached(dir, &dates);
    if days.is_empty() {
        return false;
    }
    let calendar: Vec<&str> = days.iter().map(|d| d.date.as_str()).collect();
    let calendar_index = build_calendar_index(&calendar);
    let sorted_flags: Vec<bool> = days.iter().map(|d| is_sorted_by_code(&d.rows)).collect();

    for row in rows.iter_mut() {
        if row.get("近日涨幅").is_some_and(|v| !v.trim().is_empty()) {
            continue;
        }
        let code = row.get("股票代码").map(String::as_str).unwrap_or("").trim();
        if code.is_empty() {
            continue;
        }
        let mut bars: Vec<(&str, &StoredBar)> = Vec::with_capacity(days.len());
        for (idx, day) in days.iter().enumerate() {
            if let Some(bar) = find_bar(day, sorted_flags[idx], code) {
                bars.push((day.date.as_str(), bar));
            }
        }
        if bars.is_empty() {
            continue;
        }
        // 若最新交易日无该股数据（当日停牌），不能把停牌前的序列误标为截至最新交易日的连续序列。
        if bars.last().map(|(d, _)| *d) != Some(db_latest) {
            continue;
        }
        let mut seq = recent_daily_pcts(&bars, &calendar, &calendar_index);
        if seq.is_empty() {
            continue;
        }
        if let Some(today_pct) = row
            .get("今日涨跌幅")
            .and_then(|raw| to_optional_float(raw))
            .filter(|v| v.is_finite())
        {
            seq = sync_recent_pct_with_live(&seq, today_pct, append_live);
        }
        if !seq.is_empty() {
            row.insert("近日涨幅".into(), seq);
            updated = true;
        }
    }
    updated
}

fn build_streak_entry(
    code: &str,
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
    include_non_rising: bool,
    holidays: Option<&HashSet<String>>,
) -> Option<Streak> {
    if bars.is_empty() {
        return None;
    }
    let last = bars.last()?.1;
    if !last.close.is_finite() || last.close <= 0.0 {
        return None;
    }
    let mut length = 0usize;
    for index in (0..bars.len()).rev() {
        if length > 0 {
            let newer = bars[index + 1].0;
            if previous_calendar_date(calendar, calendar_index, newer) != Some(bars[index].0) {
                break;
            }
        }
        let previous = previous_trading_close(bars, index, calendar, calendar_index);
        if !is_up(bars[index].1, previous) {
            break;
        }
        length += 1;
    }
    if length == 0 && !include_non_rising {
        return None;
    }
    let last_prev = previous_trading_close(bars, bars.len() - 1, calendar, calendar_index);
    let today_pct = bar_daily_pct(last, last_prev);
    let today_turnover = last.turnover;
    let (pct, turnover) = if length > 0 {
        let start = bars.len() - length;
        let pct = cumulative_pct_dated(bars, start)?;
        let turnover = sum_turnover_dated(&bars[start..]);
        (pct, turnover)
    } else {
        (today_pct.unwrap_or(0.0), today_turnover)
    };
    let recent_pcts = recent_daily_pcts(bars, calendar, calendar_index);
    let chip_metrics = include_non_rising
        .then(|| compute_chip_strategy_metrics(bars, holidays, Some(calendar_index)))
        .flatten();
    let name = bars.iter().rev().find_map(|(_, bar)| {
        let name = bar.name.trim();
        (!name.is_empty()).then(|| name.to_string())
    })?;
    let industry = bars
        .iter()
        .rev()
        .find_map(|(_, bar)| {
            let industry = bar.industry.trim();
            (!industry.is_empty()).then(|| industry.to_string())
        })
        .unwrap_or_default();
    Some(Streak {
        code: code.to_string(),
        name,
        industry,
        days: length as i64,
        pct,
        turnover,
        today_pct,
        today_turnover,
        close: last.close,
        high: last.high,
        low: last.low,
        recent_pcts,
        chip_metrics,
    })
}

fn streak_of(
    code: &str,
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> Option<Streak> {
    build_streak_entry(code, bars, calendar, calendar_index, false, None)
}

fn market_row_of(
    code: &str,
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
    holidays: Option<&HashSet<String>>,
) -> Option<Streak> {
    build_streak_entry(code, bars, calendar, calendar_index, true, holidays)
}

fn ex_rights_implied_prev(
    close: f64,
    prev_close: Option<f64>,
    change_pct: Option<f64>,
    previous_close: f64,
) -> Option<f64> {
    if !previous_close.is_finite() || previous_close <= 0.0 || !close.is_finite() || close <= 0.0 {
        return None;
    }
    if let Some(prev) = prev_close.filter(|v| v.is_finite() && *v > 0.0) {
        // 交易所下发的昨收价精确到分，与前一日实际收盘相差 >= 0.5 分即可确认除权除息（覆盖 0.1%–0.4% 小额现金分红）。
        return ((previous_close - prev).abs() >= 0.005).then_some(prev);
    }
    let pct = change_pct.filter(|v| v.is_finite() && *v > -99.0)?;
    let implied_prev = close / (1.0 + pct / 100.0);
    if !implied_prev.is_finite() || implied_prev <= 0.0 {
        return None;
    }
    // 方向冲突直接判定除权除息（如小额现金分红导致未复权价下跌但官方涨幅为正）
    if (pct > 0.05 && close + 0.001 < previous_close)
        || (pct < -0.05 && close > previous_close + 0.001)
    {
        return Some(implied_prev);
    }
    let diff = (previous_close - implied_prev).abs();
    // 兼顾官方两位小数涨幅的 ±0.005% 量化误差与小额现金分红（>0.1% 或 >1.5 分）
    (diff > (implied_prev * 0.001).max(0.015)).then_some(implied_prev)
}

fn is_ex_rights_discontinuity(bar: &StoredBar, previous_close: f64) -> bool {
    ex_rights_implied_prev(bar.close, bar.prev_close, bar.change_pct, previous_close).is_some()
}

fn effective_prev_close(bar: &StoredBar, previous_close: Option<f64>) -> Option<f64> {
    if let Some(prev) = bar.prev_close.filter(|value| *value > 0.0) {
        return Some(prev);
    }
    if let Some(prev) = previous_close.filter(|value| *value > 0.0) {
        if !is_ex_rights_discontinuity(bar, prev) {
            return Some(prev);
        }
    }
    None
}

fn is_up(bar: &StoredBar, previous_close: Option<f64>) -> bool {
    if let Some(prev) = effective_prev_close(bar, previous_close) {
        return cents(bar.close) > cents(prev);
    }
    bar.change_pct.unwrap_or(0.0) > 0.0
}

fn cents(value: f64) -> i64 {
    (value * 100.0).round() as i64
}

fn cumulative_pct_dated(bars: &[(&str, &StoredBar)], start: usize) -> Option<f64> {
    let last = bars.last()?.1;
    let start_ex_rights = start > 0
        && bars[start].1.prev_close.is_none()
        && is_ex_rights_discontinuity(bars[start].1, bars[start - 1].1.close);
    let has_ex_rights = start_ex_rights
        || ((start + 1)..bars.len())
            .any(|index| is_ex_rights_discontinuity(bars[index].1, bars[index - 1].1.close));
    if !has_ex_rights {
        let base = bars
            .get(start)
            .and_then(|(_, bar)| bar.prev_close)
            .or_else(|| if start > 0 { Some(bars[start - 1].1.close) } else { None });
        if let Some(base) = base.filter(|value| *value > 0.0) {
            return Some((last.close - base) / base * 100.0);
        }
    }
    let mut factor = 1.0;
    let mut any = false;
    for (offset, (_, bar)) in bars[start..].iter().enumerate() {
        let idx = start + offset;
        let step_ratio = if let Some(prev) = bar.prev_close.filter(|v| v.is_finite() && *v > 0.0) {
            Some(bar.close / prev)
        } else if let Some(pct) = bar.change_pct.filter(|v| v.is_finite()) {
            Some(1.0 + pct / 100.0)
        } else if idx > 0 && bars[idx - 1].1.close > 0.0 {
            Some(bar.close / bars[idx - 1].1.close)
        } else {
            None
        };
        if let Some(ratio) = step_ratio.filter(|v| v.is_finite() && *v > 0.0) {
            factor *= ratio;
            any = true;
        }
    }
    any.then_some((factor - 1.0) * 100.0)
}

impl Streak {
    fn into_row(self, index: usize) -> StockRow {
        let mut row = StockRow::new();
        row.insert("序号".into(), index.to_string());
        row.insert("股票代码".into(), self.code);
        row.insert("股票简称".into(), self.name);
        row.insert("收盘价(元)".into(), format_price(Some(self.close)));
        row.insert("最高价(元)".into(), format_price(self.high));
        row.insert("最低价(元)".into(), format_price(self.low));
        row.insert("现价".into(), format_price(Some(self.close)));
        row.insert("连涨天数".into(), self.days.to_string());
        row.insert("连续涨跌幅".into(), format_signed_percent(Some(self.pct)));
        if self.today_pct.is_some() {
            row.insert("今日涨跌幅".into(), format_signed_percent(self.today_pct));
        }
        if let Some(turn) = self.today_turnover {
            row.insert("今日换手率".into(), format!("{turn:.2}%"));
        }
        row.insert(
            "累计换手率".into(),
            self.turnover.map(|value| format!("{value:.2}%")).unwrap_or_default(),
        );
        row.insert("所属行业".into(), self.industry);
        if !self.recent_pcts.is_empty() {
            row.insert("近日涨幅".into(), self.recent_pcts);
        }
        if let Some(chip) = self.chip_metrics {
            chip.write_to_row(&mut row);
        }
        row
    }
}

fn limit_up_from_days<D: Borrow<DayFile>>(days: &[D]) -> Vec<StockRow> {
    let calendar: Vec<&str> = days.iter().map(|day| day.borrow().date.as_str()).collect();
    let calendar_index = build_calendar_index(&calendar);
    let Some(last_day) = days.last().map(Borrow::borrow) else {
        return Vec::new();
    };
    let prev_day = if days.len() >= 2 {
        Some(days[days.len() - 2].borrow())
    } else {
        None
    };
    let prev_sorted = prev_day.is_some_and(|prev| is_sorted_by_code(&prev.rows));
    let prev_map: Option<HashMap<&str, f64>> = prev_day.filter(|_| !prev_sorted).map(|prev| {
        let mut map = HashMap::with_capacity(prev.rows.len());
        for bar in &prev.rows {
            map.insert(bar.code.as_ref(), bar.close);
        }
        map
    });
    // 仅筛出最新交易日涨停的 ~1–2% 候选标的，历史扫描量减少约 50 倍。
    let mut candidates: Vec<&str> = Vec::with_capacity(128);
    for bar in &last_day.rows {
        let prev_close = if let Some(prev) = prev_day {
            if prev_sorted {
                find_bar(prev, true, bar.code.as_ref()).map(|b| b.close)
            } else {
                prev_map
                    .as_ref()
                    .and_then(|map| map.get(bar.code.as_ref()).copied())
            }
        } else {
            None
        };
        if is_limit_up(bar, prev_close) {
            candidates.push(bar.code.as_ref());
        }
    }
    let strictly_ordered = calendar.windows(2).all(|w| w[0] < w[1]);
    let by_code = collect_candidate_histories(days, &candidates);
    let mut ranked = Vec::with_capacity(by_code.len());
    for (code, mut bars) in by_code {
        if !strictly_ordered {
            bars.sort_by(|left, right| left.0.cmp(right.0));
            bars.dedup_by(|left, right| left.0 == right.0);
        }
        if let Some(board) = limit_board_of(code, &bars, &calendar, &calendar_index) {
            ranked.push(board);
        }
    }
    ranked.sort_by(|left, right| {
        right
            .days
            .cmp(&left.days)
            .then_with(|| right.pct.partial_cmp(&left.pct).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| left.code.cmp(&right.code))
    });
    ranked
        .into_iter()
        .enumerate()
        .map(|(index, board)| board.into_row(index + 1))
        .collect()
}

struct LimitBoard {
    code: String,
    name: String,
    industry: String,
    days: i64,
    pct: f64,
    today_pct: Option<f64>,
    turnover: Option<f64>,
    today_turnover: Option<f64>,
    close: f64,
    high: Option<f64>,
    low: Option<f64>,
    stat: String,
    recent_pcts: String,
}

fn limit_board_of(
    code: &str,
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> Option<LimitBoard> {
    let length = consecutive_limits(bars, calendar, calendar_index);
    if length == 0 {
        return None;
    }
    let start = bars.len() - length;
    let last = bars.last()?.1;
    let pct = cumulative_pct_dated(bars, start)?;
    let turnover = sum_turnover_dated(&bars[start..]);
    let recent_pcts = recent_daily_pcts(bars, calendar, calendar_index);
    let name = bars.iter().rev().find_map(|(_, bar)| {
        let name = bar.name.trim();
        (!name.is_empty()).then(|| name.to_string())
    })?;
    let industry = bars
        .iter()
        .rev()
        .find_map(|(_, bar)| {
            let industry = bar.industry.trim();
            (!industry.is_empty()).then(|| industry.to_string())
        })
        .unwrap_or_default();
    let stat_start = bars.len().saturating_sub(LIMIT_STAT_WINDOW);
    let stat_len = bars.len() - stat_start;
    let hits = (stat_start..bars.len())
        .filter(|&index| {
            is_limit_up(
                bars[index].1,
                previous_trading_close(bars, index, calendar, calendar_index),
            )
        })
        .count();
    Some(LimitBoard {
        code: code.to_string(),
        name,
        industry,
        days: length as i64,
        pct,
        today_pct: last.change_pct,
        turnover,
        today_turnover: last.turnover,
        close: last.close,
        high: last.high,
        low: last.low,
        stat: format!("{stat_len}天{hits}板"),
        recent_pcts,
    })
}

fn consecutive_limits(
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> usize {
    let mut length = 0usize;
    for index in (0..bars.len()).rev() {
        if length > 0 {
            let newer = bars[index + 1].0;
            if previous_calendar_date(calendar, calendar_index, newer) != Some(bars[index].0) {
                break;
            }
        }
        let previous = previous_trading_close(bars, index, calendar, calendar_index);
        if !is_limit_up(bars[index].1, previous) {
            break;
        }
        length += 1;
    }
    length
}

fn previous_calendar_date<'a>(
    calendar: &[&'a str],
    calendar_index: &HashMap<&str, usize>,
    date: &str,
) -> Option<&'a str> {
    let index = *calendar_index.get(date)?;
    if index == 0 {
        None
    } else {
        Some(calendar[index - 1])
    }
}

fn previous_trading_close(
    bars: &[(&str, &StoredBar)],
    index: usize,
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> Option<f64> {
    if index == 0 {
        return None;
    }
    let expected = previous_calendar_date(calendar, calendar_index, bars[index].0)?;
    if bars[index - 1].0 == expected {
        Some(bars[index - 1].1.close)
    } else {
        None
    }
}

fn is_uncapped_ipo_name(name: &str) -> bool {
    let trimmed = name.trim_start();
    let mut chars = trimmed.chars();
    matches!(chars.next(), Some('N' | 'C'))
        && matches!(chars.next(), Some(ch) if !ch.is_ascii() || ch == ' ')
}

fn is_st_risk_warning_name(name: &str) -> bool {
    let mut s = name.trim_start();
    for prefix in ["XD", "XR", "DR"] {
        if s.get(..prefix.len())
            .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
        {
            s = s[prefix.len()..].trim_start();
            break;
        }
    }
    let upper: String = s.chars().take(4).map(|c| c.to_ascii_uppercase()).collect();
    upper.starts_with("ST")
        || upper.starts_with("*ST")
        || upper.starts_with("SST")
        || upper.starts_with("S*ST")
}

fn calc_limit_fen(prev_fen: i64, rate_bps: i64) -> Option<i64> {
    if prev_fen <= 0 || prev_fen > 100_000_000 {
        return None;
    }
    let p = i128::from(prev_fen);
    let mul = i128::from(10_000 + rate_bps);
    // 北交所 30% 涨停价严格不得超过 +30.00%，按交易规则向分截断（floor）；沪深按四舍五入。
    let limit = if rate_bps == 3_000 {
        p * mul / 10_000
    } else {
        (p * mul + 5_000) / 10_000
    };
    i64::try_from(limit).ok()
}

fn is_limit_up(bar: &StoredBar, previous_close: Option<f64>) -> bool {
    if !bar.close.is_finite() || bar.close <= 0.0 || is_uncapped_ipo_name(&bar.name) {
        return false;
    }
    let close_fen = cents(bar.close);
    let rate_bps = limit_rate_bps(&bar.code, &bar.name);
    if let Some(prev) = effective_prev_close(bar, previous_close) {
        return calc_limit_fen(cents(prev), rate_bps).is_some_and(|limit| close_fen == limit);
    }
    // 无昨收时按官方涨跌幅反推昨收（分）并按精确涨停价校验，避免 +9.80% 误判或低价 ST 4.76% 漏判。
    let Some(pct) = bar.change_pct.filter(|v| v.is_finite() && *v > 0.0) else {
        return false;
    };
    let implied_prev = bar.close / (1.0 + pct / 100.0);
    if !implied_prev.is_finite() || implied_prev <= 0.0 {
        return false;
    }
    let base_fen = cents(implied_prev);
    let offsets: &[i64] = if base_fen >= 5_000 { &[0, -1, 1] } else { &[0] };
    offsets.iter().any(|&delta| {
        let cand = base_fen + delta;
        let Some(limit) = calc_limit_fen(cand, rate_bps) else {
            return false;
        };
        if close_fen != limit {
            return false;
        }
        let exact_pct = (close_fen - cand) as f64 / cand as f64 * 100.0;
        (exact_pct - pct).abs() <= 0.015
    })
}

fn limit_rate_bps(code: &str, name: &str) -> i64 {
    let code = code.trim();
    if code.starts_with("30") || code.starts_with("688") || code.starts_with("689") {
        return 2_000;
    }
    if code.starts_with('8') || code.starts_with('4') || code.starts_with("92") {
        return 3_000;
    }
    if is_st_risk_warning_name(name) {
        return 500;
    }
    1_000
}

impl LimitBoard {
    fn into_row(self, index: usize) -> StockRow {
        let mut row = StockRow::new();
        row.insert("序号".into(), index.to_string());
        row.insert("股票代码".into(), self.code);
        row.insert("股票简称".into(), self.name);
        row.insert("收盘价(元)".into(), format_price(Some(self.close)));
        row.insert("最高价(元)".into(), format_price(self.high));
        row.insert("最低价(元)".into(), format_price(self.low));
        row.insert("现价".into(), format_price(Some(self.close)));
        row.insert("连涨天数".into(), self.days.to_string());
        row.insert("连板天数".into(), self.days.to_string());
        row.insert("连续涨跌幅".into(), format_signed_percent(Some(self.pct)));
        row.insert("今日涨跌幅".into(), format_signed_percent(self.today_pct));
        row.insert(
            "今日换手率".into(),
            self.today_turnover.map(|value| format!("{value:.2}%")).unwrap_or_default(),
        );
        row.insert(
            "累计换手率".into(),
            self.turnover.map(|value| format!("{value:.2}%")).unwrap_or_default(),
        );
        row.insert("所属行业".into(), self.industry);
        row.insert("涨停统计".into(), self.stat);
        if !self.recent_pcts.is_empty() {
            row.insert("近日涨幅".into(), self.recent_pcts);
        }
        row
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(code: &str, close: f64, prev: f64, turnover: Option<f64>) -> StoredBar {
        StoredBar {
            code: code.into(),
            name: "样例".into(),
            industry: "银行".into(),
            open: Some(prev),
            close,
            high: Some(close + 0.1),
            low: Some(close - 0.1),
            prev_close: Some(prev),
            volume: Some(12345.0),
            change_pct: Some((close - prev) / prev * 100.0),
            turnover,
        }
    }

    fn day(date: &str, rows: Vec<StoredBar>) -> DayFile {
        DayFile {
            date: date.into(),
            source: "test".into(),
            rows,
        }
    }

    #[test]
    fn streak_counts_only_unbroken_up_days_and_sums_turnover() {
        let days = vec![
            day("2026-11-06", vec![bar("000001", 10.0, 9.0, Some(1.0)), bar("000002", 8.0, 9.0, Some(1.0))]),
            day("2026-11-07", vec![bar("000001", 11.0, 10.0, Some(2.5)), bar("000002", 8.5, 8.0, Some(0.4))]),
            day("2026-11-10", vec![bar("000001", 12.1, 11.0, Some(3.0)), bar("000002", 8.4, 8.5, Some(9.0))]),
        ];
        let rows = ladder_from_days(&days);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["股票代码"], "000001");
        assert_eq!(rows[0]["连涨天数"], "3");
        assert_eq!(rows[0]["连续涨跌幅"], "34.44%");
        assert_eq!(rows[0]["累计换手率"], "6.50%");
        assert_eq!(rows[0]["收盘价(元)"], "12.10");
        assert_eq!(rows[0]["所属行业"], "银行");
        assert_eq!(rows[0]["序号"], "1");

        // 全市场刷新保留当日回调股（连涨天数记 0，并保留完整连续逐日涨幅序列）
        assert_eq!(rows[1]["股票代码"], "000002");
        assert_eq!(rows[1]["连涨天数"], "0");
        assert_eq!(rows[1]["连续涨跌幅"], "-1.18%");
        assert_eq!(rows[1]["今日涨跌幅"], "-1.18%");
        assert_eq!(rows[1]["累计换手率"], "9.00%");
        assert_eq!(rows[1]["近日涨幅"], "-11.11,6.25,-1.18");
        assert_eq!(rows[1]["序号"], "2");
    }

    #[test]
    fn down_day_breaks_streak_and_flat_close_is_not_up() {
        let days = vec![
            day("2026-11-06", vec![bar("000001", 11.0, 10.0, Some(1.0))]),
            day("2026-11-07", vec![bar("000001", 10.0, 11.0, Some(8.0))]),
            day("2026-11-10", vec![bar("000001", 10.5, 10.0, Some(1.25))]),
        ];
        let rows = ladder_from_days(&days);
        assert_eq!(rows[0]["连涨天数"], "1");
        assert_eq!(rows[0]["累计换手率"], "1.25%");
        assert_eq!(rows[0]["连续涨跌幅"], "5.00%");

        let flat_bar = bar("000009", 10.0, 10.0, Some(1.0));
        let flat = vec![day("2026-11-10", vec![flat_bar.clone()])];
        let flat_rows = ladder_from_days(&flat);
        assert_eq!(flat_rows.len(), 1);
        assert_eq!(flat_rows[0]["连涨天数"], "0");
        assert_eq!(flat_rows[0]["连续涨跌幅"], "0.00%");
        let cal = vec!["2026-11-10"];
        let cal_idx = build_calendar_index(&cal);
        assert!(streak_of("000009", &[("2026-11-10", &flat_bar)], &cal, &cal_idx).is_none());
    }

    #[test]
    fn full_market_ladder_includes_pullback_stocks_with_recent_pcts_and_excludes_suspended() {
        // 000001: 4 连阳后当日小幅回调 -0.8% -> 仍被纳入全市场快照，连涨天数=0 且保留完整 5 日涨幅
        // 000002: 当日停牌（最新日缺失）-> 必须排除
        // 000003: 近 3 日温和连涨 -> 排在 000001 前面
        let days = vec![
            day("2026-11-04", vec![named("000001", "趋势回调", 10.30, 10.00), named("000002", "停牌股", 10.50, 10.00), named("000003", "连涨股", 10.00, 10.10)]),
            day("2026-11-05", vec![named("000001", "趋势回调", 10.506, 10.30), named("000002", "停牌股", 11.00, 10.50), named("000003", "连涨股", 10.20, 10.00)]),
            day("2026-11-06", vec![named("000001", "趋势回调", 10.82118, 10.506), named("000002", "停牌股", 11.20, 11.00), named("000003", "连涨股", 10.404, 10.20)]),
            day("2026-11-07", vec![named("000001", "趋势回调", 11.0376036, 10.82118), named("000003", "连涨股", 10.61208, 10.404)]),
            day("2026-11-10", vec![named("000001", "趋势回调", 10.9493027712, 11.0376036), named("000003", "连涨股", 10.8243216, 10.61208)]),
        ];
        let rows = ladder_from_days(&days);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["股票代码"], "000003");
        assert_eq!(rows[0]["连涨天数"], "4");
        assert_eq!(rows[1]["股票代码"], "000001");
        assert_eq!(rows[1]["连涨天数"], "0");
        assert_eq!(rows[1]["近日涨幅"], "3.00,2.00,3.00,2.00,-0.80");
        assert!(!rows.iter().any(|r| r["股票代码"] == "000002"));
    }

    #[test]
    fn missing_turnover_stays_blank_and_single_up_day_uses_change() {
        let mut only = bar("600000", 10.2, 10.0, None);
        only.industry = empty_arc_str();
        let rows = ladder_from_days(&[day("2026-11-10", vec![only])]);
        assert_eq!(rows[0]["连涨天数"], "1");
        assert_eq!(rows[0]["累计换手率"], "");
        assert_eq!(rows[0]["连续涨跌幅"], "2.00%");
    }

    #[test]
    fn sync_plan_refreshes_recent_dates_and_respects_cap() {
        let candidates = vec![
            "2026-11-10".into(),
            "2026-11-07".into(),
            "2026-11-06".into(),
            "2026-11-05".into(),
            "2026-11-04".into(),
        ];
        // 2026-11-06 已终态落盘，不再浪费 max_dates 配额，应直接补齐缺失的 2026-11-04
        let stored = HashSet::from(["2026-11-06".into(), "2026-11-05".into()]);
        let holidays = HashSet::from(["2026-11-07".into()]);
        let plan = dates_to_sync(&candidates, &stored, &holidays, 2);
        assert_eq!(plan, vec!["2026-11-10".to_string(), "2026-11-04".to_string()]);
        let capped = dates_to_sync(&candidates, &HashSet::new(), &HashSet::new(), 1);
        assert_eq!(capped, vec!["2026-11-10".to_string()]);
    }

    #[test]
    fn day_file_roundtrip() {
        let dir = std::env::temp_dir().join(format!("gp-market-db-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let day = day("2026-11-10", vec![bar("000001", 11.0, 10.0, Some(1.5))]);
        save_day(&dir, &day).unwrap();
        let loaded = load_days(&dir, &["2026-11-10".into(), "2026-11-07".into()]);
        assert_eq!(loaded.len(), 1);
        assert_eq!(loaded[0].rows[0].code.as_ref(), "000001");
        assert_eq!(loaded[0].rows[0].turnover, Some(1.5));
        remember_holiday(&dir, "2026-11-08").unwrap();
        assert!(load_holidays(&dir).contains("2026-11-08"));
        let _ = fs::remove_dir_all(&dir);
    }

    fn named(code: &str, name: &str, close: f64, prev: f64) -> StoredBar {
        let mut item = bar(code, close, prev, Some(1.0));
        item.name = name.into();
        item
    }

    #[test]
    fn limit_up_follows_board_and_st_rates() {
        assert!(is_limit_up(&named("600000", "浦发银行", 11.0, 10.0), None));
        assert!(!is_limit_up(&named("600000", "浦发银行", 10.5, 10.0), None));
        assert!(is_limit_up(&named("000001", "平安银行", 10.99, 9.99), None));
        assert!(!is_limit_up(&named("000001", "平安银行", 10.98, 9.99), None));
        assert!(is_limit_up(&named("600000", "*ST浦发", 10.5, 10.0), None));
        assert!(!is_limit_up(&named("600000", "*ST浦发", 11.0, 10.0), None));
        assert!(is_limit_up(&named("300001", "创业板", 12.0, 10.0), None));
        assert!(is_limit_up(&named("688001", "科创板", 12.0, 10.0), None));
        assert!(!is_limit_up(&named("300001", "创业板", 11.0, 10.0), None));
        assert!(is_limit_up(&named("830001", "北交所", 13.0, 10.0), None));
        assert!(is_limit_up(&named("920001", "北交所", 13.0, 10.0), None));
        assert!(!is_limit_up(&named("830001", "北交所", 12.0, 10.0), None));
    }

    #[test]
    fn broken_board_and_missing_day_stop_the_streak() {
        let days = vec![
            day(
                "2026-11-06",
                vec![
                    named("000001", "连板", 11.0, 10.0),
                    named("000002", "断板", 11.0, 10.0),
                    named("000003", "缺日", 11.0, 10.0),
                ],
            ),
            day(
                "2026-11-07",
                vec![
                    named("000001", "连板", 12.1, 11.0),
                    named("000002", "断板", 11.5, 11.0),
                ],
            ),
            day(
                "2026-11-10",
                vec![
                    named("000001", "连板", 13.31, 12.1),
                    named("000002", "断板", 12.65, 11.5),
                    named("000003", "缺日", 12.1, 11.0),
                    named("000004", "未板", 10.5, 10.0),
                ],
            ),
        ];
        let rows = limit_up_from_days(&days);
        let by_code = rows
            .iter()
            .map(|row| (row["股票代码"].clone(), row.clone()))
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(by_code["000001"]["连板天数"], "3");
        assert_eq!(by_code["000001"]["涨停统计"], "3天3板");
        assert_eq!(by_code["000001"]["连续涨跌幅"], "33.10%");
        assert_eq!(by_code["000002"]["连板天数"], "1");
        assert_eq!(by_code["000002"]["涨停统计"], "3天2板");
        assert_eq!(by_code["000003"]["连板天数"], "1");
        assert!(!by_code.contains_key("000004"));
        assert!(rows.iter().all(|row| !row.contains_key("首次封板") && !row.contains_key("封板资金")));
    }

    #[test]
    fn local_moves_use_saved_history_and_live_quote_without_network() {
        let dates = lookback_dates(shanghai_today());
        let newest = &dates[0];
        let middle = &dates[1];
        let oldest = &dates[2];
        let dir = std::env::temp_dir().join(format!("gp-moves-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        save_day(&dir, &day(oldest, vec![named("000001", "甲", 11.0, 10.0)])).unwrap();
        save_day(&dir, &day(middle, vec![named("000001", "甲", 12.1, 11.0)])).unwrap();
        let moves = moves_for_codes(
            &dir,
            &[LivePoint {
                code: "000001".into(),
                name: "甲".into(),
                date: newest.clone(),
                close: 13.31,
                high: Some(13.4),
                low: Some(12.2),
                prev_close: Some(12.1),
                change_pct: Some(10.0),
                turnover: Some(1.5),
            }],
        );
        let item = &moves["000001"];
        assert_eq!(item.rise_days, 3);
        assert_eq!(item.limit_days, 3);
        assert_eq!(item.limit_stat, "3天3板");
        assert_eq!(item.industry, "银行");

        let only_live = moves_for_codes(
            Path::new("/no/such/gp-market-db"),
            &[LivePoint {
                code: "000002".into(),
                name: "乙".into(),
                date: newest.clone(),
                close: 10.2,
                high: None,
                low: None,
                prev_close: Some(10.0),
                change_pct: Some(2.0),
                turnover: Some(0.4),
            }],
        );
        assert_eq!(only_live["000002"].rise_days, 1);
        assert_eq!(only_live["000002"].limit_days, 0);
        assert_eq!(only_live["000002"].limit_stat, "");
        assert!(moves_for_codes(&dir, &[]).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_old_days_removes_only_expired_date_files() {
        let dir = std::env::temp_dir().join(format!("gp-prune-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 27).unwrap();
        save_day(&dir, &day("2026-01-05", vec![bar("000001", 10.0, 9.5, Some(1.0))])).unwrap();
        save_day(&dir, &day("2026-12-20", vec![bar("000001", 10.5, 10.0, Some(1.2))])).unwrap();
        remember_holiday(&dir, "2026-10-01").unwrap();
        prune_old_days(&dir, today);
        let dates = stored_dates(&dir);
        assert!(!dates.contains("2026-01-05"));
        assert!(dates.contains("2026-12-20"));
        assert!(load_holidays(&dir).contains("2026-10-01"));
        assert!(dir.join("market.sqlite").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_json_files_auto_migrate_to_sqlite_and_cleanup() {
        let dir = std::env::temp_dir().join(format!("gp-migrate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let legacy_day = day("2026-11-10", vec![named("600519", "贵州茅台", 1528.0, 1500.0)]);
        fs::write(
            dir.join("2026-11-10.json"),
            serde_json::to_vec(&legacy_day).unwrap(),
        )
        .unwrap();
        fs::write(
            dir.join("holidays.json"),
            br#"{"dates":["2026-10-01","2026-10-02"]}"#,
        )
        .unwrap();

        let dates = list_available_dates(&dir);
        assert_eq!(dates, vec!["2026-11-10"]);
        assert!(load_holidays(&dir).contains("2026-10-01"));
        assert!(dir.join("market.sqlite").is_file());
        assert!(!dir.join("2026-11-10.json").exists());
        assert!(!dir.join("holidays.json").exists());

        let kline = local_kline_view(&dir, "600519", 10).unwrap();
        assert_eq!(kline.bars.len(), 1);
        assert_eq!(kline.bars[0].close, 1528.0);
        // SQLite 存 12345 股，K 线输出统一换算为手（/ 100）
        assert!((kline.bars[0].volume - 123.45).abs() < 1e-6);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn limit_up_exact_basis_points_and_chinext_302() {
        // 17.15 * 1.10 = 18.865 -> exact round-half-up = 18.87
        assert!(is_limit_up(&named("600000", "浦发银行", 18.87, 17.15), None));
        assert!(!is_limit_up(&named("600000", "浦发银行", 18.86, 17.15), None));
        assert!(is_limit_up(&named("302132", "创业新股", 12.00, 10.00), None));
        assert!(!is_limit_up(&named("302132", "创业新股", 11.00, 10.00), None));
    }

    #[test]
    fn suspended_stock_excluded_and_ex_rights_preserves_streak() {
        // 000001 stopped trading on newest date -> must not appear in ladder
        // 000002 went ex-rights on day 2 (raw close dropped from 20 -> 10.5, prev_close = 10.0, +5%)
        let days = vec![
            day(
                "2026-11-06",
                vec![
                    named("000001", "停牌股", 11.0, 10.0),
                    named("000002", "除权股", 20.0, 19.0),
                ],
            ),
            day(
                "2026-11-07",
                vec![named("000002", "除权股", 10.5, 10.0)],
            ),
        ];
        let rows = ladder_from_days(&days);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["股票代码"], "000002");
        assert_eq!(rows[0]["连涨天数"], "2");
        // Compound: (20/19) * (10.5/10) - 1 = 1.05263158 * 1.05 - 1 = +10.53%
        assert_eq!(rows[0]["连续涨跌幅"], "10.53%");
    }

    #[test]
    fn trade_date_from_quote_handles_utf8_safely() {
        assert_eq!(trade_date_from_quote("2026-11-10 15:00:00"), "2026-11-10");
        let fallback = trade_date_from_quote("未知时间");
        assert_eq!(fallback.len(), 10);
        assert_eq!(fallback.as_bytes()[4], b'-');
        assert_eq!(fallback.as_bytes()[7], b'-');
    }

    #[test]
    fn history_dates_and_snapshot_replay_for_lxsz_and_zt() {
        let dir = std::env::temp_dir().join(format!("gp-hist-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        save_day(
            &dir,
            &day(
                "2026-11-05",
                vec![
                    named("000001", "甲股", 11.0, 10.0),
                    named("000002", "乙股", 10.5, 10.0),
                ],
            ),
        )
        .unwrap();
        save_day(
            &dir,
            &day(
                "2026-11-06",
                vec![
                    named("000001", "甲股", 12.1, 11.0),
                    named("000002", "乙股", 10.9, 10.5),
                ],
            ),
        )
        .unwrap();
        save_day(
            &dir,
            &day(
                "2026-11-07",
                vec![
                    named("000001", "甲股", 11.8, 12.1),
                    named("000002", "乙股", 11.4, 10.9),
                ],
            ),
        )
        .unwrap();

        let dates = list_available_dates(&dir);
        assert_eq!(dates, vec!["2026-11-07", "2026-11-06", "2026-11-05"]);

        let lxsz = snapshot_for_date(&dir, BoardKind::Lxsz, "2026-11-06").unwrap();
        assert_eq!(lxsz.count, 2);
        assert_eq!(lxsz.max_days, 2);
        assert_eq!(lxsz.rows[0]["股票代码"], "000001");
        assert_eq!(lxsz.rows[0]["现价"], "12.10");
        assert_eq!(lxsz.rows[0]["行情时间"], "2026-11-06 收盘");
        assert!(!lxsz.rows[0]["平均涨幅/天"].is_empty());

        let zt = snapshot_for_date(&dir, BoardKind::Zt, "2026-11-06").unwrap();
        assert_eq!(zt.count, 1);
        assert_eq!(zt.rows[0]["股票代码"], "000001");
        assert_eq!(zt.rows[0]["连板天数"], "2");

        assert!(snapshot_for_date(&dir, BoardKind::Jjzt, "2026-11-06").is_err());
        assert!(snapshot_for_date(&dir, BoardKind::Lxsz, "bad-date").is_err());
        assert!(snapshot_for_date(&dir, BoardKind::Lxsz, "2026-11-09").is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_kline_view_builds_fallback_series() {
        let dir = std::env::temp_dir().join(format!("gp-kline-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for idx in 1..=12 {
            let date = format!("2026-11-{idx:02}");
            let prev = 1480.0 + (idx as f64 - 1.0) * 10.0;
            let close = prev + 10.0;
            save_day(&dir, &day(&date, vec![named("600519", "贵州茅台", close, prev)])).unwrap();
        }

        let view = local_kline_view(&dir, "600519", 10).unwrap();
        assert_eq!(view.code, "600519");
        assert_eq!(view.bars.len(), 10);
        assert_eq!(view.bars[0].date, "2026-11-03");
        assert_eq!(view.bars[9].date, "2026-11-12");
        assert!(view.bars[9].high >= view.bars[9].close);
        assert!(view.bars[9].low <= view.bars[9].close);
        assert!(local_kline_view(&dir, "000001", 10).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bse_limit_up_truncates_to_fen_and_ex_rights_on_start_day_is_positive() {
        // 北交所 30%：16.76 * 1.30 = 21.788，按规则截断至 21.78（而非 21.79）
        assert!(is_limit_up(&named("920001", "北交测试", 21.78, 16.76), None));
        assert!(!is_limit_up(&named("920001", "北交测试", 21.79, 16.76), None));

        // 历史收盘无 prev_close，且在连涨第 1 天除权（20.00 -> 10.50，官方涨幅 +5.0%）
        let mut split_day = named("000002", "除权首日", 10.50, 10.00);
        split_day.prev_close = None;
        split_day.change_pct = Some(5.0);
        let days = vec![
            day("2026-11-05", vec![named("000002", "除权首日", 20.0, 20.2)]),
            day("2026-11-06", vec![split_day]),
        ];
        let rows = ladder_from_days(&days);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["连涨天数"], "1");
        assert_eq!(rows[0]["连续涨跌幅"], "5.00%");

        assert!(is_final_historical_source("eastmoney"));
        assert!(is_final_historical_source("eastmoney+szse"));
        assert!(!is_final_historical_source("eastmoney-live"));
        assert!(!is_final_historical_source("eastmoney-partial"));
        assert!(!is_final_historical_source("szse-partial"));
    }

    #[test]
    fn fallback_limit_up_and_uncapped_ipo_and_small_cash_dividend() {
        // 1. 无 prev_close 回退不再误判 +9.80%，也不漏判低价 ST +4.76%（1.05 -> 1.10）
        let mut near_limit = named("600000", "浦发银行", 10.98, 10.00);
        near_limit.prev_close = None;
        near_limit.change_pct = Some(9.80);
        assert!(!is_limit_up(&near_limit, None));

        let mut low_st = named("600111", "*ST测试", 1.10, 1.05);
        low_st.prev_close = None;
        low_st.change_pct = Some(4.76);
        assert!(is_limit_up(&low_st, None));

        // 2. N/C 无涨跌幅新股不计入涨停，且 ST 匹配限定在风险警示前缀（不误伤名称含 ST 的普通股）
        let mut ipo_n = named("601999", "N测试新股", 11.00, 10.00);
        ipo_n.prev_close = None;
        ipo_n.change_pct = Some(10.0);
        assert!(!is_limit_up(&ipo_n, None));
        assert!(is_st_risk_warning_name("XD*ST海越"));
        assert!(!is_st_risk_warning_name("中科ST测试"));

        // 3. 小额现金分红（0.4% 股息：10.00 除息 0.04 -> 9.96，收盘 9.98 涨 +0.20%）不打断连涨
        let mut div_day = named("600001", "分红股", 9.98, 9.96);
        div_day.prev_close = None;
        div_day.change_pct = Some(0.20);
        assert!(is_ex_rights_discontinuity(&div_day, 10.00));
        assert!(is_up(&div_day, Some(10.00)));

        // 4. SQLite 文件运行时被删除重建后仍能自动重建 schema 正常读写
        let dir = std::env::temp_dir().join(format!("gp-sqlite-recreate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        save_day(&dir, &day("2026-11-05", vec![named("600000", "甲", 11.0, 10.0)])).unwrap();
        fs::remove_file(dir.join("market.sqlite")).unwrap();
        save_day(&dir, &day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)])).unwrap();
        assert_eq!(list_available_dates(&dir), vec!["2026-11-06"]);
        let _ = fs::remove_dir_all(&dir);

        // 5. merge_with_existing_day 拒绝 partial 覆盖完整日，且升级历史收盘时保留盘后 OHLC/prev_close
        let mut full_live = day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)]);
        full_live.source = "eastmoney-live".into();
        let mut partial = day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)]);
        partial.source = "eastmoney-partial".into();
        assert!(merge_with_existing_day(partial, Some(full_live.clone())).is_none());

        let mut hist_bar = named("600000", "甲", 12.1, 11.0);
        hist_bar.open = None;
        hist_bar.high = None;
        hist_bar.low = None;
        hist_bar.prev_close = None;
        hist_bar.volume = None;
        let hist = DayFile {
            date: "2026-11-06".into(),
            source: "eastmoney".into(),
            rows: vec![hist_bar],
        };
        let merged = merge_with_existing_day(hist, Some(full_live)).unwrap();
        assert_eq!(merged.rows[0].prev_close, Some(11.0));
        assert_eq!(merged.rows[0].open, Some(11.0));
        assert_eq!(merged.rows[0].volume, Some(12_345.0));
    }

    #[test]
    fn recent_daily_pcts_records_unbroken_series_stops_at_gaps_and_backfills_legacy_snapshots() {
        // 000001 连续 4 个交易日无停牌（含前一日小跌 -1.00%，最近 3 日连涨 +2.00%, +3.00%, +4.00%）
        // 000002 在 2026-11-06 停牌，只在 11-05 与 11-07/11-10 有数据 -> 只能记录最近 2 日，绝不跨停牌拼连续
        let days = vec![
            day(
                "2026-11-05",
                vec![
                    named("000001", "稳步股", 9.90, 10.00),
                    named("000002", "停牌复牌", 10.30, 10.00),
                ],
            ),
            day(
                "2026-11-06",
                vec![named("000001", "稳步股", 10.098, 9.90)],
            ),
            day(
                "2026-11-07",
                vec![
                    named("000001", "稳步股", 10.40094, 10.098),
                    named("000002", "停牌复牌", 10.609, 10.30),
                ],
            ),
            day(
                "2026-11-10",
                vec![
                    named("000001", "稳步股", 10.8169776, 10.40094),
                    named("000002", "停牌复牌", 10.92727, 10.609),
                ],
            ),
        ];
        let rows = ladder_from_days(&days);
        let by_code: HashMap<&str, &StockRow> = rows
            .iter()
            .map(|r| (r["股票代码"].as_str(), r))
            .collect();
        assert_eq!(by_code["000001"]["连涨天数"], "3");
        assert_eq!(by_code["000001"]["近日涨幅"], "-1.00,2.00,3.00,4.00");
        assert_eq!(by_code["000002"]["连涨天数"], "2");
        assert_eq!(by_code["000002"]["近日涨幅"], "3.00,3.00");

        // 实时同步：同日替换末项、跨日追加并截断至 MAX_RECENT_DAILY_PCTS
        assert_eq!(sync_recent_pct_with_live("2.00,3.00,4.00", 4.55, false), "2.00,3.00,4.55");
        assert_eq!(sync_recent_pct_with_live("2.00,3.00,4.00", 5.10, true), "2.00,3.00,4.00,5.10");
        let full = vec!["1.00"; MAX_RECENT_DAILY_PCTS].join(",");
        let appended = sync_recent_pct_with_live(&full, 9.99, true);
        let parts: Vec<&str> = appended.split(',').collect();
        assert_eq!(parts.len(), MAX_RECENT_DAILY_PCTS);
        assert_eq!(parts.last(), Some(&"9.99"));

        // 旧缓存无 `近日涨幅` 时可按交易日精准回填，且 jjzt 模式支持在昨日库后追加今日涨幅
        let dir = std::env::temp_dir().join(format!("gp-backfill-pcts-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for d in &days {
            save_day(&dir, d).unwrap();
        }
        let mut legacy = vec![StockRow::from([
            ("股票代码".into(), "000001".into()),
            ("今日涨跌幅".into(), "4.25%".into()),
        ])];
        backfill_recent_daily_pcts(&dir, &mut legacy, Some("2026-11-10 15:00:00"), false);
        assert_eq!(legacy[0]["近日涨幅"], "-1.00,2.00,3.00,4.25");

        let mut jjzt_rows = vec![StockRow::from([
            ("股票代码".into(), "000001".into()),
            ("今日涨跌幅".into(), "3.50%".into()),
        ])];
        backfill_recent_daily_pcts(&dir, &mut jjzt_rows, Some("2026-11-11 09:30:00"), true);
        assert_eq!(jjzt_rows[0]["近日涨幅"], "-1.00,2.00,3.00,4.00,3.50");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn chip_strategy_metrics_compute_cyq_ma_and_backfill_legacy_snapshots() {
        let mut days: Vec<DayFile> = Vec::new();
        let start = NaiveDate::from_ymd_opt(2026, 8, 1).unwrap();
        let mut date = start;
        let mut prev_close = 10.0;
        for idx in 0..65 {
            while matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
                date += Duration::days(1);
            }
            let close = if idx < 55 {
                10.0 + ((idx % 4) as f64 - 1.5) * 0.08
            } else {
                prev_close * 1.012
            };
            let up = close >= prev_close;
            let mut b = named("000555", "蓄势测试", close, prev_close);
            b.turnover = Some(if idx < 55 { 1.8 } else if up { 3.5 } else { 1.2 });
            b.volume = Some(if idx < 55 { 8000.0 } else if up { 18000.0 } else { 6000.0 });
            days.push(day(&date.format("%Y-%m-%d").to_string(), vec![b]));
            prev_close = close;
            date += Duration::days(1);
        }

        let rows = ladder_from_days(&days);
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row["筹码样本日"], "65");
        assert_eq!(row["均线多头"], "2");
        let profit: f64 = row["筹码获利盘"].trim_end_matches('%').parse().unwrap();
        let conc: f64 = row["筹码集中度"].trim_end_matches('%').parse().unwrap();
        assert!(profit >= 95.0, "expected high profit ratio, got {profit}");
        assert!(conc <= 10.0, "expected tight 70% concentration, got {conc}");
        assert!(!row["筹码成本"].is_empty());
        assert!(!row["筹码主峰"].is_empty());
        assert!(!row["MA5乖离"].is_empty());
        assert!(!row["MA20乖离"].is_empty());
        assert!(!row["近5日涨幅"].is_empty());

        // 旧缓存无筹码字段时，从 SQLite 自动无感回填
        let dir = std::env::temp_dir().join(format!("gp-chip-backfill-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for d in &days {
            save_day(&dir, d).unwrap();
        }
        let latest_date = days.last().unwrap().date.clone();
        let mut legacy = vec![StockRow::from([
            ("股票代码".into(), "000555".into()),
            ("股票简称".into(), "蓄势测试".into()),
        ])];
        backfill_chip_strategy_metrics(&dir, &mut legacy, Some(&format!("{latest_date} 15:00:00")));
        assert_eq!(legacy[0]["筹码样本日"], "65");
        assert_eq!(legacy[0]["均线多头"], "2");
        assert!(!legacy[0]["筹码获利盘"].is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn incremental_sync_plan_handles_post_close_intraday_cold_start_and_explicit_cap() {
        let candidates: Vec<String> = (1..=40)
            .rev()
            .map(|d| format!("2026-10-{d:02}"))
            .collect();
        let holidays = HashSet::from(["2026-10-39".to_string()]);

        // 1. 盘后最新日已定稿且无历史缺口 -> 零拉取计划
        let all_stored: HashSet<String> = candidates
            .iter()
            .filter(|d| !holidays.contains(d.as_str()))
            .cloned()
            .collect();
        let empty = select_incremental_plan(
            &candidates,
            Some("2026-10-40"),
            true,
            &all_stored,
            &holidays,
            all_stored.len(),
            0,
        );
        assert!(!empty.fetch_live);
        assert!(empty.history_dates.is_empty());
        assert_eq!(empty.deferred_history, 0);

        // 2. 盘中且本地已有 ≥20 日基线、无近 5 日缺口 -> 仅拉当日实时，不阻塞补老历史
        let recent_22: HashSet<String> = candidates
            .iter()
            .skip(1)
            .filter(|d| !holidays.contains(d.as_str()))
            .take(22)
            .cloned()
            .collect();
        let intraday = select_incremental_plan(
            &candidates,
            Some("2026-10-40"),
            false,
            &recent_22,
            &holidays,
            recent_22.len(),
            0,
        );
        assert!(intraday.fetch_live);
        assert!(intraday.history_dates.is_empty());
        assert!(intraday.deferred_history > 0);

        // 3. 盘后且本地已有 ≥20 日基线、仍有老历史缺口 -> 渐进补齐 6 天，其余顺延
        let post_close = select_incremental_plan(
            &candidates,
            Some("2026-10-40"),
            true,
            &recent_22,
            &holidays,
            recent_22.len(),
            0,
        );
        assert!(post_close.fetch_live);
        assert_eq!(post_close.history_dates.len(), PROGRESSIVE_BACKFILL_BATCH);
        assert_eq!(
            post_close.history_dates.len() + post_close.deferred_history,
            candidates.len() - 1 - 1 - recent_22.len()
        );

        // 4. 冷启动（本地 0 日，max_dates = 0）-> 仅补至 20 日基线（含当日），不一口气拉 40 天
        let cold = select_incremental_plan(
            &candidates,
            Some("2026-10-40"),
            true,
            &HashSet::new(),
            &holidays,
            0,
            0,
        );
        assert!(cold.fetch_live);
        assert_eq!(cold.history_dates.len(), COLD_START_MIN_DAYS - 1);
        assert!(cold.deferred_history > 0);

        // 5. 显式设置 max_dates = 3 -> 严格遵守单次上限（当日 + 2 天历史）
        let capped = select_incremental_plan(
            &candidates,
            Some("2026-10-40"),
            true,
            &HashSet::new(),
            &holidays,
            0,
            3,
        );
        assert!(capped.fetch_live);
        assert_eq!(capped.history_dates.len(), 2);

        // 6. eastmoney-close 视作终态，且不被缺 OHLC 的 eastmoney 降级覆盖
        assert!(is_final_historical_source("eastmoney-close"));
        let mut close_day = day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)]);
        close_day.source = "eastmoney-close".into();
        let mut em_day = day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)]);
        em_day.source = "eastmoney".into();
        assert!(merge_with_existing_day(em_day, Some(close_day)).is_none());
    }

    #[test]
    fn enrich_zt_rows_from_local_and_latest_universe_codes_work_via_sqlite_index() {
        let dir = std::env::temp_dir().join(format!("gp-zt-local-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        save_day(
            &dir,
            &day(
                "2026-11-05",
                vec![
                    named("000001", "连板龙头", 11.0, 10.0),
                    named("000002", "伴生股", 5.0, 5.0),
                ],
            ),
        )
        .unwrap();
        save_day(
            &dir,
            &day(
                "2026-11-06",
                vec![
                    named("000001", "连板龙头", 12.1, 11.0),
                    named("000003", "新入股", 8.0, 7.8),
                ],
            ),
        )
        .unwrap();

        let universe = market_sqlite::latest_universe_codes(&dir);
        assert_eq!(universe, vec!["000001", "000002", "000003"]);

        let mut zt_rows = vec![StockRow::from([
            ("股票代码".into(), "000001".into()),
            ("股票简称".into(), "连板龙头".into()),
            ("连板天数".into(), "2".into()),
            ("连涨天数".into(), "2".into()),
            ("现价".into(), "13.31".into()),
            ("今日涨跌幅".into(), "10.00%".into()),
            ("今日换手率".into(), "4.50%".into()),
        ])];
        enrich_zt_rows_from_local(&dir, &mut zt_rows, "2026-11-07");
        assert_eq!(zt_rows[0]["连板天数"], "3");
        assert_eq!(zt_rows[0]["连涨天数"], "3");
        assert_eq!(zt_rows[0]["近日涨幅"], "10.00,10.00,10.00");
        assert_eq!(zt_rows[0]["连续涨跌幅"], "33.10%");
        assert_eq!(zt_rows[0]["累计换手率"], "6.50%");
        assert_eq!(zt_rows[0]["所属行业"], "银行");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn calibrated_cyq_handles_missing_historical_turnover_and_upgrades_v1_snapshots() {
        // 模拟神州信息型：前 25 日低位震荡、5 日温和抬升、26 日高位平台震荡且历史 60 日均缺失换手（turnover = None），末日放量换手 17.79%
        let mut days: Vec<DayFile> = Vec::new();
        let start = NaiveDate::from_ymd_opt(2026, 8, 1).unwrap();
        let mut date = start;
        let mut prev_close = 10.0;
        for idx in 0..61 {
            while matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
                date += Duration::days(1);
            }
            let close = if idx < 25 {
                10.0 + ((idx % 5) as f64 - 2.0) * 0.15
            } else if idx < 30 {
                10.2 + (idx - 24) as f64 * 0.65
            } else if idx < 56 {
                13.6 + ((idx % 4) as f64 - 1.5) * 0.25
            } else {
                [12.85, 14.14, 14.74, 14.02, 15.00][idx - 56]
            };
            let mut b = named("000555", "神州测试", close, prev_close);
            // 仅最新交易日有换手率，历史 60 日全部 None（对齐东财历史估值表真实情况）
            b.turnover = if idx == 60 { Some(17.79) } else { None };
            b.volume = if idx == 60 { Some(173_478_700.0) } else { None };
            days.push(day(&date.format("%Y-%m-%d").to_string(), vec![b]));
            prev_close = close;
            date += Duration::days(1);
        }

        let rows = ladder_from_days(&days);
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row["筹码算法版本"], CHIP_METRICS_VERSION);
        let profit: f64 = row["筹码获利盘"].trim_end_matches('%').parse().unwrap();
        let conc70: f64 = row["筹码集中度"].trim_end_matches('%').parse().unwrap();
        let cost: f64 = row["筹码成本"].parse().unwrap();
        assert!(profit >= 95.0, "expected high profit ratio, got {profit}");
        assert!(conc70 <= 12.5, "calibrated conc70 should not blow up to ~22%, got {conc70}");
        assert!(cost >= 13.0, "calibrated cost should follow recent high-turnover platform, got {cost}");

        // 旧快照虽已有旧版筹码字段但缺 `筹码算法版本 = "2"`，backfill 必须自动重算覆写
        let dir = std::env::temp_dir().join(format!("gp-cyq-v2-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        for d in &days {
            save_day(&dir, d).unwrap();
        }
        let latest = days.last().unwrap().date.clone();
        let mut stale_v1 = vec![StockRow::from([
            ("股票代码".into(), "000555".into()),
            ("筹码获利盘".into(), "98.4%".into()),
            ("筹码集中度".into(), "22.6%".into()),
            ("筹码成本".into(), "12.10".into()),
        ])];
        backfill_chip_strategy_metrics(&dir, &mut stale_v1, Some(&format!("{latest} 15:00:00")));
        assert_eq!(stale_v1[0]["筹码算法版本"], CHIP_METRICS_VERSION);
        let upgraded_conc: f64 = stale_v1[0]["筹码集中度"].trim_end_matches('%').parse().unwrap();
        assert!(upgraded_conc <= 12.5, "stale v1 conc70 must be upgraded, got {upgraded_conc}");

        // eastmoney-val 视为终态且不得覆盖 eastmoney-close / eastmoney
        assert!(is_final_historical_source("eastmoney-val"));
        let mut val_day = day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)]);
        val_day.source = "eastmoney-val".into();
        let mut em_day = day("2026-11-06", vec![named("600000", "甲", 12.1, 11.0)]);
        em_day.source = "eastmoney".into();
        assert!(merge_with_existing_day(val_day, Some(em_day)).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn db_gap_guards_break_false_streaks_preserve_holidays_and_block_false_ex_rights() {
        // 1. 周末与登记节假日不视为缺口，未登记的工作日缺口则会被插入临时日历
        let mut cal = BTreeSet::from(["2026-11-06".to_string()]); // 周五
        let no_holidays = HashSet::new();
        insert_missing_weekdays_between(&mut cal, &no_holidays, Some("2026-11-06"), "2026-11-09"); // 周一
        assert_eq!(cal.len(), 1, "weekend gap must not inject synthetic weekday");

        let holiday_mon = HashSet::from(["2026-11-09".to_string()]);
        insert_missing_weekdays_between(&mut cal, &holiday_mon, Some("2026-11-06"), "2026-11-10"); // 周二
        assert_eq!(cal.len(), 1, "known holiday must not inject synthetic weekday");
        assert!(!has_unrecorded_gap_between("2026-11-06", "2026-11-10", Some(&holiday_mon)));

        insert_missing_weekdays_between(&mut cal, &no_holidays, Some("2026-11-06"), "2026-11-11"); // 缺周一、周二
        assert!(cal.contains("2026-11-09"));
        assert!(cal.contains("2026-11-10"));
        assert!(has_unrecorded_gap_between("2026-11-06", "2026-11-11", Some(&no_holidays)));

        // 2. enrich_zt_rows_from_local 在多日缺口时不误拼连板，并按连板降序重排重编序号
        let dir = std::env::temp_dir().join(format!("gp-zt-gap-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        // 仅落盘 2026-11-06（周五），缺失 11-09（周一）
        save_day(
            &dir,
            &day(
                "2026-11-06",
                vec![
                    named("000001", "缺口股", 11.0, 10.0),
                    named("000002", "二板股", 11.0, 10.0),
                ],
            ),
        )
        .unwrap();

        let mut zt_rows = vec![
            StockRow::from([
                ("序号".into(), "1".into()),
                ("股票代码".into(), "000001".into()),
                ("股票简称".into(), "缺口股".into()),
                ("连板天数".into(), "1".into()),
                ("连涨天数".into(), "1".into()),
                ("首次封板".into(), "10:15:00".into()),
                ("现价".into(), "12.10".into()),
                ("今日涨跌幅".into(), "10.00%".into()),
            ]),
            StockRow::from([
                ("序号".into(), "2".into()),
                ("股票代码".into(), "000002".into()),
                ("股票简称".into(), "二板股".into()),
                ("连板天数".into(), "2".into()),
                ("连涨天数".into(), "2".into()),
                ("首次封板".into(), "09:35:00".into()),
                ("现价".into(), "13.31".into()),
                ("今日涨跌幅".into(), "10.00%".into()),
            ]),
        ];
        enrich_zt_rows_from_local(&dir, &mut zt_rows, "2026-11-10");
        // 缺口股不得因 11-06 涨停被误拼接成 2 连板；二板股应重排到序号 1，且跨缺口不得写出失真累计涨跌幅
        assert_eq!(zt_rows[0]["股票代码"], "000002");
        assert_eq!(zt_rows[0]["序号"], "1");
        assert!(
            !zt_rows[0].contains_key("连续涨跌幅"),
            "gapped 2-board row must not stitch bogus cumulative pct across missing day"
        );
        assert_eq!(zt_rows[1]["股票代码"], "000001");
        assert_eq!(zt_rows[1]["序号"], "2");
        assert_eq!(zt_rows[1]["连板天数"], "1");
        let _ = fs::remove_dir_all(&dir);

        // 3. merge_with_existing_day 保留同收盘价的收盘换手率，且禁止 live 覆盖终态
        let mut live_day = day("2026-11-06", vec![named("600000", "甲", 11.0, 10.0)]);
        live_day.source = "eastmoney-live".into();
        live_day.rows[0].turnover = Some(6.42);
        let mut val_day = day("2026-11-06", vec![named("600000", "甲", 11.0, 10.0)]);
        val_day.source = "eastmoney-val".into();
        val_day.rows[0].turnover = None;
        let upgraded = merge_with_existing_day(val_day, Some(live_day.clone())).unwrap();
        assert_eq!(upgraded.rows[0].turnover, Some(6.42));
        assert!(merge_with_existing_day(live_day, Some(upgraded)).is_none());

        // 4. 离线本地 K 线前复权校准（10送10除权：前日收 20.0 -> 除权日 prev_close 10.0、收 10.5）
        let mut kbars = vec![
            crate::stock_character::KlineBar {
                date: "2026-11-05".into(),
                open: 19.6,
                high: 20.4,
                low: 19.2,
                close: 20.0,
                volume: 1000.0,
                change_pct: Some(2.0),
                turnover: Some(3.0),
            },
            crate::stock_character::KlineBar {
                date: "2026-11-06".into(),
                open: 10.0,
                high: 10.6,
                low: 9.9,
                close: 10.5,
                volume: 2000.0,
                change_pct: Some(5.0),
                turnover: Some(4.0),
            },
        ];
        forward_adjust_kline_bars(&mut kbars, &[Some(19.6), Some(10.0)], Some(&no_holidays));
        assert!((kbars[0].close - 10.0).abs() < 0.02, "expected forward-adjusted close 10.0, got {}", kbars[0].close);
        assert!((kbars[1].close - 10.5).abs() < 0.01);

        // 5. 小额 0.3% 现金分红（20.00 -> prev_close 19.94）应被识别为除权；停牌复牌若中间日已在交易日历中则不视为库缺口
        assert_eq!(ex_rights_implied_prev(20.10, Some(19.94), Some(0.80), 20.00), Some(19.94));
        assert_eq!(ex_rights_implied_prev(20.10, Some(20.00), Some(0.50), 20.00), None);
        let known_days = HashSet::from(["2026-11-09".to_string()]);
        assert!(!has_unrecorded_gap_between_with_calendar(
            "2026-11-06",
            "2026-11-10",
            Some(&no_holidays),
            Some(&known_days),
            None,
        ));

        // 6. 停牌股（缺失最新交易日）在 move_of 中清零旧连涨但保留行业；涨停统计窗口限制在近 20 日
        let cal = vec!["2026-11-05", "2026-11-06", "2026-11-09"];
        let cal_idx = build_calendar_index(&cal);
        let b1 = named("000001", "停牌股", 11.0, 10.0);
        let b2 = named("000001", "停牌股", 12.1, 11.0);
        let mv = move_of(&[("2026-11-05", &b1), ("2026-11-06", &b2)], &cal, &cal_idx).unwrap();
        assert_eq!(mv.rise_days, 0);
        assert_eq!(mv.limit_days, 0);
        assert_eq!(mv.industry, "银行");

        // 7. Arc<str> 驻留池跨日复用同一底层分配
        let s1 = intern_bar_str("600519");
        let s2 = intern_bar_str("600519");
        assert!(Arc::ptr_eq(&s1, &s2));
    }
}
