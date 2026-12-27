//! 本地日行情库。连涨天梯和涨停连板都从这里的收盘价计算。

use crate::board::BoardKind;
use crate::daily_quotes::{self, DailyQuote, DailyQuotes};
use crate::format::{format_price, format_signed_percent, shanghai_today, to_optional_float};
use crate::fsutil;
use crate::snapshot;
use crate::stock_character::{KlineBar, StockKlineView};
use crate::types::{Snapshot, StockRow};
use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use std::borrow::{Borrow, Cow};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

const LOOKBACK_CALENDAR_DAYS: i64 = 45;
const RETENTION_CALENDAR_DAYS: i64 = 90;
const REFRESH_RECENT: usize = 2;
const MAX_DAY_CACHE: usize = 64;

struct CachedDayEntry {
    mtime: Option<SystemTime>,
    len: u64,
    day: Arc<DayFile>,
    sorted_by_code: bool,
}

fn day_cache() -> &'static Mutex<HashMap<PathBuf, CachedDayEntry>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedDayEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_sorted_by_code(rows: &[StoredBar]) -> bool {
    rows.windows(2).all(|w| w[0].code <= w[1].code)
}

fn find_bar<'a>(day: &'a DayFile, sorted: bool, code: &str) -> Option<&'a StoredBar> {
    if sorted {
        day.rows
            .binary_search_by(|bar| bar.code.as_str().cmp(code))
            .ok()
            .map(|idx| &day.rows[idx])
    } else {
        day.rows.iter().find(|bar| bar.code == code)
    }
}

/// 并发预热本地行情库缓存（供自选池刷新现价时与网络请求重叠执行）。
pub fn preload_recent_days(dir: &Path) {
    if dir.is_dir() {
        let _ = load_days_cached(dir, &lookback_dates(shanghai_today()));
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
    if dates.len() > 35 {
        dates = dates.split_off(dates.len() - 35);
    }
    let days = load_days_cached(dir, &dates);
    if days.is_empty() {
        return Err(format!("本地行情库中 {target} 数据不可用"));
    }
    let mut rows = match board {
        BoardKind::Lxsz => ladder_from_days(&days),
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

/// 离线回退：直接从本地行情库提取单股最近 N 个交易日走势。
pub fn local_kline_view(dir: &Path, code: &str, limit: usize) -> Option<StockKlineView> {
    if !dir.is_dir() {
        return None;
    }
    let mut dates: Vec<String> = stored_dates(dir).into_iter().collect();
    dates.sort();
    let take = limit.clamp(10, 90);
    if dates.len() > take {
        dates = dates.split_off(dates.len() - take);
    }
    let days = load_days_cached_with_meta(dir, &dates);
    let mut bars = Vec::with_capacity(days.len());
    let mut name = String::new();
    for (day, sorted) in &days {
        if let Some(bar) = find_bar(day, *sorted, code) {
            if !bar.name.trim().is_empty() {
                name = bar.name.clone();
            }
            let open = bar.prev_close.filter(|v| *v > 0.0).unwrap_or(bar.close);
            bars.push(KlineBar {
                date: day.date.clone(),
                open,
                high: bar.high.unwrap_or(bar.close.max(open)),
                low: bar.low.unwrap_or(bar.close.min(open)),
                close: bar.close,
                volume: 0.0,
                change_pct: bar.change_pct,
                turnover: bar.turnover,
            });
        }
    }
    if bars.is_empty() {
        return None;
    }
    Some(StockKlineView {
        code: code.to_string(),
        name,
        source: "本地行情库日线".into(),
        bars,
    })
}

fn holiday_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct DayFile {
    date: String,
    #[serde(default)]
    source: String,
    rows: Vec<StoredBar>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct StoredBar {
    code: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    industry: String,
    close: f64,
    #[serde(default)]
    high: Option<f64>,
    #[serde(default)]
    low: Option<f64>,
    #[serde(default)]
    prev_close: Option<f64>,
    #[serde(default)]
    change_pct: Option<f64>,
    #[serde(default)]
    turnover: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct HolidayFile {
    dates: Vec<String>,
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

/// 只读已有行情库，并把当日行情接在后面。不联网补历史。
pub fn moves_for_codes(dir: &Path, live: &[LivePoint]) -> HashMap<String, LocalMove> {
    if live.is_empty() {
        return HashMap::new();
    }
    let stored_days = if dir.is_dir() {
        load_days_cached_with_meta(dir, &lookback_dates(shanghai_today()))
    } else {
        Vec::new()
    };
    let mut wanted_codes: Vec<&str> = live.iter().map(|point| point.code.as_str()).collect();
    wanted_codes.sort_unstable();
    wanted_codes.dedup();
    let mut calendar_set: BTreeSet<String> = stored_days
        .iter()
        .map(|(day, _)| day.date.clone())
        .collect();
    let mut by_code: HashMap<&str, Vec<(&str, Cow<'_, StoredBar>)>> =
        HashMap::with_capacity(wanted_codes.len());
    for (day, sorted) in &stored_days {
        let date = day.date.as_str();
        if *sorted {
            for &code in &wanted_codes {
                if let Some(bar) = find_bar(day, true, code) {
                    by_code
                        .entry(code)
                        .or_insert_with(|| Vec::with_capacity(stored_days.len() + 1))
                        .push((date, Cow::Borrowed(bar)));
                }
            }
        } else {
            let wanted_set: HashSet<&str> = wanted_codes.iter().copied().collect();
            for bar in &day.rows {
                if let Some(&code) = wanted_set.get(bar.code.as_str()) {
                    by_code
                        .entry(code)
                        .or_insert_with(|| Vec::with_capacity(stored_days.len() + 1))
                        .push((date, Cow::Borrowed(bar)));
                }
            }
        }
    }
    for point in live {
        if !is_iso_date(&point.date) || point.close <= 0.0 {
            continue;
        }
        calendar_set.insert(point.date.clone());
        let bar = StoredBar {
            code: point.code.clone(),
            name: point.name.clone(),
            industry: String::new(),
            close: point.close,
            high: point.high,
            low: point.low,
            prev_close: point.prev_close,
            change_pct: point.change_pct,
            turnover: point.turnover,
        };
        let series = by_code.entry(point.code.as_str()).or_default();
        if let Some((_, existing)) = series.iter_mut().find(|(date, _)| *date == point.date.as_str()) {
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
            series.push((point.date.as_str(), Cow::Owned(bar)));
        }
    }
    let calendar_owned: Vec<String> = calendar_set.into_iter().collect();
    let calendar: Vec<&str> = calendar_owned.iter().map(String::as_str).collect();
    let calendar_index = build_calendar_index(&calendar);
    let mut out = HashMap::with_capacity(by_code.len());
    for (code, mut entries) in by_code {
        if !entries.windows(2).all(|w| w[0].0 < w[1].0) {
            entries.sort_by(|left, right| left.0.cmp(right.0));
            entries.dedup_by(|left, right| left.0 == right.0);
        }
        let bars: Vec<(&str, &StoredBar)> = entries
            .iter()
            .map(|(date, bar)| (*date, bar.as_ref()))
            .collect();
        if let Some(item) = move_of(&bars, &calendar, &calendar_index) {
            out.insert(code.to_string(), item);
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

fn move_of(
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> Option<LocalMove> {
    let streak = streak_of(bars.last()?.1.code.as_str(), bars, calendar, calendar_index);
    let limit_days = consecutive_limits(bars, calendar, calendar_index) as i64;
    let hits = bars
        .iter()
        .enumerate()
        .filter(|(index, (_, bar))| {
            is_limit_up(
                bar,
                previous_trading_close(bars, *index, calendar, calendar_index),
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
    let industry = bars
        .iter()
        .rev()
        .find_map(|(_, bar)| {
            let industry = bar.industry.trim();
            (!industry.is_empty()).then(|| industry.to_string())
        })
        .unwrap_or_default();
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
            format!("{}天{hits}板", bars.len())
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

pub fn build_ladder(
    dir: &Path,
    max_dates: u32,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<Vec<StockRow>, String> {
    let days = prepare_days(dir, max_dates, cancel, &on_progress)?;
    on_progress(&format!("正在根据 {} 个交易日计算连涨", days.len()));
    let rows = ladder_from_days(&days);
    if rows.is_empty() {
        return Err("本地行情里暂无连涨股票".into());
    }
    on_progress(&format!("连涨 {} 只", rows.len()));
    Ok(rows)
}

pub fn build_limit_up(
    dir: &Path,
    max_dates: u32,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<Vec<StockRow>, String> {
    let days = prepare_days(dir, max_dates, cancel, &on_progress)?;
    on_progress(&format!("正在根据 {} 个交易日计算涨停连板", days.len()));
    let rows = limit_up_from_days(&days);
    if rows.is_empty() {
        return Err("本地行情里暂无涨停股票".into());
    }
    on_progress(&format!("涨停 {} 只", rows.len()));
    Ok(rows)
}

fn is_final_historical_day(dir: &Path, date: &str) -> bool {
    let Some((day, _)) = load_day_cached_entry(&dir.join(format!("{date}.json"))) else {
        return false;
    };
    !day.rows.is_empty() && day.source != "eastmoney-live" && !day.source.is_empty()
}

fn prepare_days(
    dir: &Path,
    max_dates: u32,
    cancel: &AtomicBool,
    on_progress: impl Fn(&str) + Sync,
) -> Result<Vec<Arc<DayFile>>, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("已取消".into());
    }
    fs::create_dir_all(dir).map_err(|err| format!("无法创建行情库: {err}"))?;
    let today = shanghai_today();
    let today_text = today.format("%Y-%m-%d").to_string();
    let candidates = lookback_dates(today);
    let holidays = load_holidays(dir);
    let stored = stored_dates(dir);
    let plan: Vec<String> = dates_to_sync(&candidates, &stored, &holidays, max_dates)
        .into_iter()
        .filter(|date| date.as_str() >= today_text.as_str() || !is_final_historical_day(dir, date))
        .collect();
    on_progress(&format!(
        "行情库已有 {} 个交易日，本次补齐 {} 天",
        stored.len(),
        plan.len()
    ));

    let total = plan.len();
    let mut last_error = None;
    let report = Mutex::new(&on_progress);
    let emit_progress = |msg: &str| {
        if let Ok(cb) = report.lock() {
            cb(msg);
        }
    };
    let fetch_one = |date: &str| -> Result<(), String> {
        match daily_quotes::fetch_daily_closes_cancelable(date, Some(cancel)) {
            Ok(quotes) => {
                if !quotes.rows.is_empty() {
                    save_day(dir, &day_from_quotes(&quotes))?;
                }
                Ok(())
            }
            Err(err) if err == "已取消" => Err(err),
            Err(err) if is_closed_day(&err) && date < today_text.as_str() => {
                remember_holiday(dir, date)?;
                Ok(())
            }
            Err(err) => {
                emit_progress(&format!("{date} 行情未更新: {err}"));
                Err(err)
            }
        }
    };

    // 先处理第一天（通常是今天）以预热 LIVE_QUOTE_DATE，再并发补齐其余历史交易日。
    if let Some(first) = plan.first() {
        if cancel.load(Ordering::SeqCst) {
            return Err("已取消".into());
        }
        emit_progress(&format!("正在补齐 {first} 行情 1/{total}"));
        match fetch_one(first) {
            Ok(()) => {}
            Err(err) if err == "已取消" => return Err(err),
            Err(err) => last_error = Some(err),
        }
    }

    if plan.len() > 1 && !cancel.load(Ordering::SeqCst) {
        let rest = &plan[1..];
        let next_idx = AtomicUsize::new(0);
        let done_count = AtomicUsize::new(1);
        let shared_err: Mutex<Option<String>> = Mutex::new(None);
        let workers = rest.len().min(2);
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    if cancel.load(Ordering::SeqCst) {
                        break;
                    }
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= rest.len() {
                        break;
                    }
                    let date = &rest[idx];
                    let step = done_count.fetch_add(1, Ordering::Relaxed) + 1;
                    emit_progress(&format!("正在补齐 {date} 行情 {step}/{total}"));
                    match fetch_one(date) {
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
    let days = load_days_cached(dir, &candidates);
    if days.is_empty() {
        return Err(last_error.unwrap_or_else(|| "本地还没有可用行情".into()));
    }
    Ok(days)
}

fn prune_old_days(dir: &Path, today: NaiveDate) {
    let cutoff = (today - Duration::days(RETENTION_CALENDAR_DAYS))
        .format("%Y-%m-%d")
        .to_string();
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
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

fn dates_to_sync(
    candidates: &[String],
    stored: &HashSet<String>,
    holidays: &HashSet<String>,
    max_dates: u32,
) -> Vec<String> {
    let mut plan = Vec::new();
    for date in candidates.iter().filter(|date| !holidays.contains(date.as_str())).take(REFRESH_RECENT) {
        plan.push(date.clone());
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
    let mut rows = quotes.rows.iter().filter_map(stored_from_quote).collect::<Vec<_>>();
    rows.sort_by(|left, right| left.code.cmp(&right.code));
    DayFile {
        date: quotes.date.clone(),
        source: quotes.source.clone(),
        rows,
    }
}

fn stored_from_quote(quote: &DailyQuote) -> Option<StoredBar> {
    let close = quote.close?;
    if !close.is_finite() || close <= 0.0 {
        return None;
    }
    Some(StoredBar {
        code: quote.code.clone(),
        name: quote.name.clone(),
        industry: quote.industry.clone(),
        close,
        high: quote.high.filter(|value| value.is_finite() && *value > 0.0),
        low: quote.low.filter(|value| value.is_finite() && *value > 0.0),
        prev_close: quote.prev_close.filter(|value| value.is_finite() && *value > 0.0),
        change_pct: quote.change_pct.filter(|value| value.is_finite()),
        turnover: quote.turnover.filter(|value| value.is_finite() && *value >= 0.0),
    })
}

fn save_day(dir: &Path, day: &DayFile) -> Result<(), String> {
    if day.rows.is_empty() {
        return Ok(());
    }
    let path = dir.join(format!("{}.json", day.date));
    let raw = serde_json::to_vec(day).map_err(|err| format!("无法序列化行情: {err}"))?;
    fsutil::write_atomic_fast(&path, &raw).map_err(|err| format!("保存行情库失败: {err}"))?;
    if let Ok(meta) = fs::metadata(&path) {
        let mtime = meta.modified().ok();
        let len = meta.len();
        let sorted = is_sorted_by_code(&day.rows);
        if let Ok(mut cache) = day_cache().lock() {
            if cache.len() >= MAX_DAY_CACHE && !cache.contains_key(&path) {
                if let Some(oldest) = cache.keys().min().cloned() {
                    cache.remove(&oldest);
                }
            }
            cache.insert(
                path,
                CachedDayEntry {
                    mtime,
                    len,
                    day: Arc::new(day.clone()),
                    sorted_by_code: sorted,
                },
            );
        }
    }
    Ok(())
}

#[cfg(test)]
fn load_days(dir: &Path, candidates: &[String]) -> Vec<DayFile> {
    let mut days = Vec::new();
    for date in candidates {
        let Some(day) = read_json::<DayFile>(&dir.join(format!("{date}.json"))) else {
            continue;
        };
        if day.date == *date && !day.rows.is_empty() {
            days.push(day);
        }
    }
    days.sort_by(|left, right| left.date.cmp(&right.date));
    days
}

fn load_day_cached_entry(path: &Path) -> Option<(Arc<DayFile>, bool)> {
    let meta = fs::metadata(path).ok()?;
    let mtime = meta.modified().ok();
    let len = meta.len();
    if let Ok(cache) = day_cache().lock() {
        if let Some(entry) = cache.get(path) {
            if entry.mtime == mtime && entry.len == len {
                return Some((Arc::clone(&entry.day), entry.sorted_by_code));
            }
        }
    }
    let parsed = read_json::<DayFile>(path)?;
    let sorted = is_sorted_by_code(&parsed.rows);
    let arc = Arc::new(parsed);
    if let Ok(mut cache) = day_cache().lock() {
        if cache.len() >= MAX_DAY_CACHE && !cache.contains_key(path) {
            if let Some(oldest) = cache.keys().min().cloned() {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            path.to_path_buf(),
            CachedDayEntry {
                mtime,
                len,
                day: Arc::clone(&arc),
                sorted_by_code: sorted,
            },
        );
    }
    Some((arc, sorted))
}

fn load_days_cached_with_meta(dir: &Path, dates: &[String]) -> Vec<(Arc<DayFile>, bool)> {
    let mut days = Vec::with_capacity(dates.len());
    for date in dates {
        let Some((day, sorted)) = load_day_cached_entry(&dir.join(format!("{date}.json"))) else {
            continue;
        };
        if day.date == *date && !day.rows.is_empty() {
            days.push((day, sorted));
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
    let mut dates = HashSet::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return dates;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(date) = name.strip_suffix(".json") else {
            continue;
        };
        if is_iso_date(date) && entry.metadata().map(|m| m.len() > 2).unwrap_or(false) {
            dates.insert(date.to_string());
        }
    }
    dates
}

fn is_iso_date(text: &str) -> bool {
    text.len() == 10 && NaiveDate::parse_from_str(text, "%Y-%m-%d").is_ok()
}

fn holiday_path(dir: &Path) -> PathBuf {
    dir.join("holidays.json")
}

fn load_holidays(dir: &Path) -> HashSet<String> {
    read_json::<HolidayFile>(&holiday_path(dir))
        .map(|file| file.dates.into_iter().collect())
        .unwrap_or_default()
}

fn remember_holiday(dir: &Path, date: &str) -> Result<(), String> {
    let _guard = holiday_lock()
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    let mut dates = load_holidays(dir);
    dates.insert(date.to_string());
    let mut list: Vec<_> = dates.into_iter().collect();
    list.sort();
    write_json(&holiday_path(dir), &HolidayFile { dates: list })
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let raw = serde_json::to_vec(value).map_err(|err| format!("无法序列化行情: {err}"))?;
    fsutil::write_atomic_fast(path, raw).map_err(|err| format!("保存行情库失败: {err}"))
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    let raw = fs::read(path).ok()?;
    serde_json::from_slice(&raw).ok()
}

fn collect_candidate_histories<'a, D: Borrow<DayFile>>(
    days: &'a [D],
    candidates: &[&'a str],
) -> HashMap<&'a str, Vec<(&'a str, &'a StoredBar)>> {
    let mut by_code: HashMap<&'a str, Vec<(&'a str, &'a StoredBar)>> =
        HashMap::with_capacity(candidates.len());
    if candidates.is_empty() {
        return by_code;
    }
    let candidate_set: HashSet<&'a str> = candidates.iter().copied().collect();
    let last_len = days.last().map(|d| d.borrow().rows.len()).unwrap_or(0);
    let use_binary = candidates.len().saturating_mul(16) < last_len;
    for day_item in days {
        let day = day_item.borrow();
        let date = day.date.as_str();
        if use_binary && is_sorted_by_code(&day.rows) {
            for &code in candidates {
                if let Some(bar) = find_bar(day, true, code) {
                    by_code
                        .entry(code)
                        .or_insert_with(|| Vec::with_capacity(days.len()))
                        .push((date, bar));
                }
            }
        } else {
            for bar in &day.rows {
                if let Some(&code) = candidate_set.get(bar.code.as_str()) {
                    by_code
                        .entry(code)
                        .or_insert_with(|| Vec::with_capacity(days.len()))
                        .push((date, bar));
                }
            }
        }
    }
    by_code
}

fn ladder_from_days<D: Borrow<DayFile>>(days: &[D]) -> Vec<StockRow> {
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
    let prev_map: Option<HashMap<&str, f64>> = prev_day.map(|prev| {
        let mut map = HashMap::with_capacity(prev.rows.len());
        for bar in &prev.rows {
            map.insert(bar.code.as_str(), bar.close);
        }
        map
    });
    // 仅保留最新交易日上涨的候选，跳过下跌/平盘/停牌股的历史构建。
    let mut candidates: Vec<&str> = Vec::with_capacity(last_day.rows.len() / 2 + 1);
    for bar in &last_day.rows {
        let prev_close = prev_map
            .as_ref()
            .and_then(|map| map.get(bar.code.as_str()).copied());
        if is_up(bar, prev_close) {
            candidates.push(bar.code.as_str());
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
        if let Some(streak) = streak_of(code, &bars, &calendar, &calendar_index) {
            ranked.push(streak);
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
        .map(|(index, streak)| streak.into_row(index + 1))
        .collect()
}

struct Streak {
    code: String,
    name: String,
    industry: String,
    days: i64,
    pct: f64,
    turnover: Option<f64>,
    close: f64,
    high: Option<f64>,
    low: Option<f64>,
}

fn streak_of(
    code: &str,
    bars: &[(&str, &StoredBar)],
    calendar: &[&str],
    calendar_index: &HashMap<&str, usize>,
) -> Option<Streak> {
    if bars.is_empty() {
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
    if length == 0 {
        return None;
    }
    let start = bars.len() - length;
    let last = bars.last()?.1;
    let pct = cumulative_pct_dated(bars, start)?;
    let turnover = sum_turnover_dated(&bars[start..]);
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
        close: last.close,
        high: last.high,
        low: last.low,
    })
}

fn is_ex_rights_discontinuity(bar: &StoredBar, previous_close: f64) -> bool {
    if previous_close <= 0.0 {
        return false;
    }
    if let Some(prev) = bar.prev_close.filter(|v| v.is_finite() && *v > 0.0) {
        return (previous_close - prev).abs() > (prev * 0.005).max(0.02);
    }
    let Some(pct) = bar.change_pct.filter(|v| v.is_finite() && *v > -99.0) else {
        return false;
    };
    let implied_prev = bar.close / (1.0 + pct / 100.0);
    if !implied_prev.is_finite() || implied_prev <= 0.0 {
        return false;
    }
    let diff = (previous_close - implied_prev).abs();
    diff > (implied_prev * 0.005).max(0.02)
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
    let has_ex_rights = ((start + 1)..bars.len())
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
        row.insert("连涨天数".into(), self.days.to_string());
        row.insert("连续涨跌幅".into(), format_signed_percent(Some(self.pct)));
        row.insert(
            "累计换手率".into(),
            self.turnover.map(|value| format!("{value:.2}%")).unwrap_or_default(),
        );
        row.insert("所属行业".into(), self.industry);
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
            map.insert(bar.code.as_str(), bar.close);
        }
        map
    });
    // 仅筛出最新交易日涨停的 ~1–2% 候选标的，历史扫描量减少约 50 倍。
    let mut candidates: Vec<&str> = Vec::with_capacity(128);
    for bar in &last_day.rows {
        let prev_close = if let Some(prev) = prev_day {
            if prev_sorted {
                find_bar(prev, true, bar.code.as_str()).map(|b| b.close)
            } else {
                prev_map
                    .as_ref()
                    .and_then(|map| map.get(bar.code.as_str()).copied())
            }
        } else {
            None
        };
        if is_limit_up(bar, prev_close) {
            candidates.push(bar.code.as_str());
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
    let hits = bars
        .iter()
        .enumerate()
        .filter(|(index, (_, bar))| {
            is_limit_up(
                bar,
                previous_trading_close(bars, *index, calendar, calendar_index),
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
        stat: format!("{}天{hits}板", bars.len()),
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

fn is_limit_up(bar: &StoredBar, previous_close: Option<f64>) -> bool {
    let rate_bps = limit_rate_bps(&bar.code, &bar.name);
    if let Some(prev) = effective_prev_close(bar, previous_close) {
        let prev_fen = cents(prev);
        let limit = (prev_fen * (10_000 + rate_bps) + 5_000) / 10_000;
        return cents(bar.close) == limit;
    }
    match bar.change_pct {
        Some(pct) => {
            let target = rate_bps as f64 / 100.0;
            pct + 0.2 >= target && pct <= target + 1.5
        }
        None => false,
    }
}

fn limit_rate_bps(code: &str, name: &str) -> i64 {
    let code = code.trim();
    if code.starts_with("30") || code.starts_with("688") || code.starts_with("689") {
        return 2_000;
    }
    if code.starts_with('8') || code.starts_with('4') || code.starts_with("92") {
        return 3_000;
    }
    if name.as_bytes().windows(2).any(|w| w.eq_ignore_ascii_case(b"ST")) {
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
            close,
            high: Some(close + 0.1),
            low: Some(close - 0.1),
            prev_close: Some(prev),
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
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["股票代码"], "000001");
        assert_eq!(rows[0]["连涨天数"], "3");
        assert_eq!(rows[0]["连续涨跌幅"], "34.44%");
        assert_eq!(rows[0]["累计换手率"], "6.50%");
        assert_eq!(rows[0]["收盘价(元)"], "12.10");
        assert_eq!(rows[0]["所属行业"], "银行");
        assert_eq!(rows[0]["序号"], "1");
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

        let flat = vec![day("2026-11-10", vec![bar("000009", 10.0, 10.0, Some(1.0))])];
        assert!(ladder_from_days(&flat).is_empty());
    }

    #[test]
    fn missing_turnover_stays_blank_and_single_up_day_uses_change() {
        let mut only = bar("600000", 10.2, 10.0, None);
        only.industry.clear();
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
        ];
        let stored = HashSet::from(["2026-11-06".into(), "2026-11-05".into()]);
        let holidays = HashSet::from(["2026-11-07".into()]);
        let plan = dates_to_sync(&candidates, &stored, &holidays, 0);
        assert_eq!(plan, vec!["2026-11-10".to_string(), "2026-11-06".to_string()]);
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
        assert_eq!(loaded[0].rows[0].code, "000001");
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
        assert!(!dir.join("2026-01-05.json").exists());
        assert!(dir.join("2026-12-20.json").exists());
        assert!(dir.join("holidays.json").exists());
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
}
