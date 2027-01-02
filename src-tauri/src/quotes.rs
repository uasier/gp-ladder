//! 东方财富当日行情与散户资金。

use crate::applog;
use crate::format::{
    body_gain_pct, format_fund_amount, format_price, format_quote_time, format_signed_percent,
    json_to_optional_float,
};
use crate::http::{self, USER_AGENT};
use crate::types::StockRow;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;

const EASTMONEY_ULIST_URLS: &[&str] = &[
    "https://push2delay.eastmoney.com/api/qt/ulist.np/get",
    "https://push2.eastmoney.com/api/qt/ulist.np/get",
];
const EASTMONEY_ULIST_FIELDS: &str = "f12,f2,f3,f6,f8,f9,f10,f15,f16,f17,f18,f20,f21,f84,f87,f124";

static WORKING: Mutex<Option<(&'static str, bool)>> = Mutex::new(None);

#[derive(Debug, Clone, Default)]
pub struct QuoteMetrics {
    pub price: Option<f64>,
    pub change_pct: Option<f64>,
    pub amount: Option<f64>,
    pub turnover: Option<f64>,
    pub volume_ratio: Option<f64>,
    pub pe: Option<f64>,
    pub high: Option<f64>,
    pub low: Option<f64>,
    pub open: Option<f64>,
    pub prev_close: Option<f64>,
    pub total_mcap: Option<f64>,
    pub float_mcap: Option<f64>,
    pub retail_amount: Option<f64>,
    pub retail_pct: Option<f64>,
    pub quote_ts: Option<f64>,
}

impl QuoteMetrics {
    pub(crate) fn from_eastmoney(item: &Value) -> Self {
        Self {
            price: json_to_optional_float(&item["f2"]).filter(|v| *v > 0.0),
            change_pct: json_to_optional_float(&item["f3"]),
            amount: json_to_optional_float(&item["f6"]).filter(|v| *v >= 0.0),
            turnover: json_to_optional_float(&item["f8"]).filter(|v| *v >= 0.0),
            // fltt=2 返回以倍为单位的量比，无需按百分比缩放。
            volume_ratio: json_to_optional_float(&item["f10"])
                .filter(|value| value.is_finite() && *value >= 0.0),
            pe: json_to_optional_float(&item["f9"]),
            high: json_to_optional_float(&item["f15"]).filter(|v| *v > 0.0),
            low: json_to_optional_float(&item["f16"]).filter(|v| *v > 0.0),
            open: json_to_optional_float(&item["f17"]).filter(|v| *v > 0.0),
            prev_close: json_to_optional_float(&item["f18"]).filter(|v| *v > 0.0),
            total_mcap: json_to_optional_float(&item["f20"]).filter(|v| *v > 0.0),
            float_mcap: json_to_optional_float(&item["f21"]).filter(|v| *v > 0.0),
            retail_amount: json_to_optional_float(&item["f84"]),
            retail_pct: json_to_optional_float(&item["f87"]),
            quote_ts: json_to_optional_float(&item["f124"]),
        }
    }
}

pub fn build_eastmoney_secid(code: &str) -> Option<String> {
    let trimmed = code.trim();
    if trimmed.len() != 6 || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if trimmed.starts_with("92") {
        return Some(format!("0.{trimmed}"));
    }
    let first = trimmed.chars().next()?;
    match first {
        '5' | '6' | '9' => Some(format!("1.{trimmed}")),
        '0' | '1' | '2' | '3' | '4' | '8' => Some(format!("0.{trimmed}")),
        _ => None,
    }
}

fn parse_diff_owned(mut payload: Value) -> Vec<Value> {
    let Some(diff) = payload
        .get_mut("data")
        .and_then(|data| data.get_mut("diff"))
        .map(Value::take)
    else {
        return Vec::new();
    };
    match diff {
        Value::Array(arr) => arr,
        Value::Object(map) => map.into_values().collect(),
        _ => Vec::new(),
    }
}

fn fetch_eastmoney_ulist_cancelable(
    query: &[(&str, String)],
    timeout: Duration,
    cancel: Option<&AtomicBool>,
) -> Result<Vec<Value>, String> {
    let mut candidates: Vec<(&'static str, bool)> = Vec::with_capacity(EASTMONEY_ULIST_URLS.len() * 2 + 1);
    if let Ok(g) = WORKING.lock() {
        if let Some(pair) = *g {
            candidates.push(pair);
        }
    }
    for &url in EASTMONEY_ULIST_URLS {
        for &trust_env in http::trust_env_candidates() {
            let pair = (url, trust_env);
            if !candidates.contains(&pair) {
                candidates.push(pair);
            }
        }
    }

    let headers = [
        ("User-Agent", USER_AGENT),
        ("Referer", "https://quote.eastmoney.com/"),
    ];
    let mut last_error = "东方财富行情暂时不可用".to_string();
    for (url, trust_env) in candidates {
        if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
            return Err("已取消".into());
        }
        match http::get_json_cancelable(url, query, &headers, timeout, trust_env, cancel) {
            Ok(payload) => {
                let rows: Vec<Value> = parse_diff_owned(payload)
                    .into_iter()
                    .filter(|v| v.is_object())
                    .collect();
                if rows.is_empty() {
                    last_error = "东方财富返回空行情".into();
                    if let Ok(mut g) = WORKING.lock() {
                        if *g == Some((url, trust_env)) {
                            *g = None;
                        }
                    }
                    continue;
                }
                if let Ok(mut g) = WORKING.lock() {
                    *g = Some((url, trust_env));
                }
                return Ok(rows);
            }
            Err(err) if err == "已取消" => return Err(err),
            Err(err) => {
                last_error = err;
                if let Ok(mut g) = WORKING.lock() {
                    if *g == Some((url, trust_env)) {
                        *g = None;
                    }
                }
            }
        }
    }
    Err(last_error)
}

pub(crate) fn fetch_ulist_with_retry(
    query: &[(&str, String)],
    timeout: Duration,
    cancel: Option<&AtomicBool>,
) -> Result<Vec<Value>, String> {
    match fetch_eastmoney_ulist_cancelable(query, timeout, cancel) {
        Ok(items) => Ok(items),
        Err(err) if err == "已取消" => Err(err),
        Err(_) => {
            if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
                return Err("已取消".into());
            }
            std::thread::sleep(Duration::from_millis(250));
            fetch_eastmoney_ulist_cancelable(query, timeout, cancel)
        }
    }
}

pub fn fetch_eastmoney_snapshots(
    rows: &[StockRow],
    cancel: Option<&AtomicBool>,
    on_progress: impl Fn(&str),
) -> Result<HashMap<String, QuoteMetrics>, String> {
    let mut codes: Vec<String> = rows
        .iter()
        .filter_map(|row| row.get("股票代码").map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect();
    codes.sort();
    codes.dedup();

    let secid_pairs: Vec<(String, String)> = codes
        .into_iter()
        .filter_map(|code| build_eastmoney_secid(&code).map(|secid| (code, secid)))
        .collect();
    let mut metrics = HashMap::with_capacity(secid_pairs.len());
    if secid_pairs.is_empty() {
        return Ok(metrics);
    }

    const BATCH: usize = 300;
    let chunks: Vec<String> = secid_pairs
        .chunks(BATCH)
        .map(|chunk| {
            chunk
                .iter()
                .map(|(_, secid)| secid.as_str())
                .collect::<Vec<_>>()
                .join(",")
        })
        .collect();
    let total_batches = chunks.len();
    let is_cancelled = || cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false);
    if is_cancelled() {
        return Err("已取消".into());
    }
    on_progress(&format!("正在拉取东方财富行情 1/{total_batches}"));
    let queue = Mutex::new(chunks.into_iter().rev().collect::<Vec<_>>());
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<(String, QuoteMetrics)>, String>>();
    let workers = 6.min(total_batches);
    let consecutive_failures = AtomicUsize::new(0);
    let succeeded_batches = AtomicUsize::new(0);
    let breaker_limit = workers.max(2);
    let mut succeeded = 0usize;
    let mut failed = 0usize;
    let mut last_err = String::new();
    std::thread::scope(|scope| {
        for _ in 0..workers {
            let tx = tx.clone();
            let queue = &queue;
            let consecutive_failures = &consecutive_failures;
            let succeeded_batches = &succeeded_batches;
            scope.spawn(move || loop {
                if is_cancelled() {
                    break;
                }
                let secids = match queue.lock() {
                    Ok(mut q) => q.pop(),
                    Err(_) => None,
                };
                let Some(secids) = secids else {
                    break;
                };
                let query = [
                    ("fltt", "2".into()),
                    ("invt", "2".into()),
                    ("fields", EASTMONEY_ULIST_FIELDS.into()),
                    ("secids", secids),
                ];
                let res = fetch_ulist_with_retry(&query, Duration::from_secs(10), cancel).map(
                    |items| {
                        let mut batch = Vec::with_capacity(items.len());
                        for item in items {
                            let code = item
                                .get("f12")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            if code.is_empty() {
                                continue;
                            }
                            batch.push((code, QuoteMetrics::from_eastmoney(&item)));
                        }
                        batch
                    },
                );
                if res.is_ok() {
                    succeeded_batches.fetch_add(1, Ordering::Relaxed);
                    consecutive_failures.store(0, Ordering::Relaxed);
                } else {
                    let streak = consecutive_failures.fetch_add(1, Ordering::Relaxed) + 1;
                    if succeeded_batches.load(Ordering::Relaxed) == 0 && streak >= breaker_limit {
                        if let Ok(mut q) = queue.lock() {
                            q.clear();
                        }
                    }
                }
                if tx.send(res).is_err() {
                    break;
                }
            });
        }
        drop(tx);
        let mut completed = 0usize;
        for outcome in rx {
            match outcome {
                Ok(batch) => {
                    succeeded += 1;
                    for (code, item) in batch {
                        metrics.insert(code, item);
                    }
                }
                Err(err) => {
                    failed += 1;
                    last_err = err;
                }
            }
            completed += 1;
            if !is_cancelled() {
                on_progress(&format!(
                    "正在拉取东方财富行情 {completed}/{total_batches}"
                ));
            }
        }
    });
    if is_cancelled() {
        return Err("已取消".into());
    }
    let missing_codes: Vec<String> = secid_pairs
        .iter()
        .filter(|(code, _)| !metrics.contains_key(code))
        .map(|(code, _)| code.clone())
        .collect();
    if !missing_codes.is_empty() && (succeeded == 0 || failed > 0) {
        on_progress(&format!(
            "东方财富部分失败，改用腾讯行情补齐 {} 只…",
            missing_codes.len()
        ));
        match fetch_tencent_snapshots(&missing_codes, cancel) {
            Ok(fallback) if !fallback.is_empty() => {
                applog::warn(
                    "quotes",
                    format!(
                        "东方财富行情{}，已通过腾讯行情补齐 {}/{} 只",
                        if succeeded == 0 { "不可用" } else { "部分批次失败" },
                        fallback.len(),
                        missing_codes.len()
                    ),
                );
                for (code, item) in fallback {
                    metrics.entry(code).or_insert(item);
                }
                return Ok(metrics);
            }
            Ok(_) => {}
            Err(fb_err) if fb_err == "已取消" => return Err(fb_err),
            Err(fb_err) => {
                applog::warn("quotes", format!("腾讯备源实时行情也失败: {fb_err}"));
            }
        }
    }
    if succeeded == 0 && total_batches > 0 {
        return Err(format!("拉取东方财富实时行情失败: {last_err}"));
    }
    if failed > 0 {
        applog::warn(
            "quotes",
            format!("实时行情部分批次失败（{failed}/{total_batches}）: {last_err}"),
        );
    }
    Ok(metrics)
}

/// 叠加实时行情与散户指标；若 `cached` 已覆盖全部标的则零外网请求，仅对缺失代码做增量补齐（零克隆 5400 条主映射）。
pub fn annotate_with_cached_live_quotes(
    rows: &mut [StockRow],
    cached: Option<&HashMap<String, QuoteMetrics>>,
    base_date: Option<&str>,
    cancel: Option<&AtomicBool>,
    on_progress: impl Fn(&str),
) -> Result<(), String> {
    let Some(cached_map) = cached.filter(|m| !m.is_empty()) else {
        let snapshots = fetch_eastmoney_snapshots(rows, cancel, on_progress)?;
        apply_quote_metrics(rows, &snapshots, None, base_date);
        return Ok(());
    };
    let missing_rows: Vec<StockRow> = rows
        .iter()
        .filter(|row| {
            row.get("股票代码")
                .map(|s| s.trim())
                .filter(|code| !code.is_empty())
                .is_some_and(|code| !cached_map.contains_key(code))
        })
        .cloned()
        .collect();
    if missing_rows.is_empty() {
        apply_quote_metrics(rows, cached_map, None, base_date);
        return Ok(());
    }
    let extra_map = match fetch_eastmoney_snapshots(&missing_rows, cancel, on_progress) {
        Ok(extra) => Some(extra),
        Err(err) if err == "已取消" => return Err(err),
        Err(err) => {
            applog::warn(
                "quotes",
                format!(
                    "实时行情增量补齐 {} 只失败（已保留 {} 只已缓存指标）: {err}",
                    missing_rows.len(),
                    cached_map.len()
                ),
            );
            None
        }
    };
    apply_quote_metrics(rows, cached_map, extra_map.as_ref(), base_date);
    Ok(())
}

fn set_or_preserve(row: &mut StockRow, key: &'static str, value: String) {
    if !value.is_empty() || !row.get(key).is_some_and(|prev| !prev.trim().is_empty()) {
        row.insert(key.into(), value);
    }
}

fn apply_quote_metrics(
    rows: &mut [StockRow],
    primary: &HashMap<String, QuoteMetrics>,
    secondary: Option<&HashMap<String, QuoteMetrics>>,
    base_date: Option<&str>,
) {
    let empty = QuoteMetrics::default();
    for row in rows.iter_mut() {
        let snapshot_hit = row.get("股票代码").and_then(|s| {
            let code = s.trim();
            primary
                .get(code)
                .or_else(|| secondary.and_then(|m| m.get(code)))
        });
        let item = snapshot_hit.unwrap_or(&empty);
        match snapshot_hit {
            None => {
                // 局部批次未命中（拉取失败或缺失）：保留已有有效字段，避免误清空本机或昨涨池数据。
                set_or_preserve(row, "现价", String::new());
                set_or_preserve(row, "今日涨跌幅", String::new());
                set_or_preserve(row, "今日换手率", String::new());
                set_or_preserve(row, "成交额", String::new());
                set_or_preserve(row, "行情时间", String::new());
            }
            Some(live) if live.price.is_some() => {
                // 当日已有实时成交价：全部当日核心指标以实时快照为准，防止混入昨日换手率/成交额。
                let quote_time = format_quote_time(live.quote_ts);
                row.insert("现价".into(), format_price(live.price));
                row.insert("今日涨跌幅".into(), format_signed_percent(live.change_pct));
                row.insert("今日换手率".into(), format_signed_percent(live.turnover));
                row.insert("成交额".into(), format_fund_amount(live.amount));
                row.insert("行情时间".into(), quote_time.clone());
                if let Some(pct) = live.change_pct.filter(|v| v.is_finite()) {
                    if let Some(existing) = row.get("近日涨幅").filter(|s| !s.trim().is_empty()).cloned() {
                        let live_date = quote_time.get(..10).filter(|d| crate::market_db::is_iso_date(d));
                        let append = match (base_date, live_date) {
                            (Some(bd), Some(ld)) => ld > bd,
                            _ => false,
                        };
                        let synced = crate::market_db::sync_recent_pct_with_live(&existing, pct, append);
                        row.insert("近日涨幅".into(), synced);
                    }
                }
            }
            Some(live) => {
                // 实时接口命中但无成交价（盘前或今日停牌）：现价保留昨收参考，其余当日活跃指标以实时值覆写（清空停牌股残留）。
                set_or_preserve(row, "现价", format_price(live.price));
                row.insert("今日涨跌幅".into(), format_signed_percent(live.change_pct));
                row.insert("今日换手率".into(), format_signed_percent(live.turnover));
                row.insert("成交额".into(), format_fund_amount(live.amount));
                set_or_preserve(row, "行情时间", format_quote_time(live.quote_ts));
            }
        }
        row.insert("今开".into(), format_price(item.open));
        let open_gain = match (item.open, item.prev_close) {
            (Some(open), Some(prev)) if prev > 0.0 => Some((open - prev) / prev * 100.0),
            _ => None,
        };
        row.insert("今开涨幅".into(), format_signed_percent(open_gain));
        row.insert(
            "实体涨幅".into(),
            format_signed_percent(body_gain_pct(item.price, item.open, item.prev_close)),
        );
        row.insert("今高".into(), format_price(item.high));
        row.insert("今低".into(), format_price(item.low));
        row.insert("量比".into(), format_price(item.volume_ratio));
        row.insert(
            "市盈率".into(),
            item.pe.map(|pe| format!("{pe:.2}")).unwrap_or_default(),
        );
        row.insert("散户指数".into(), format_signed_percent(item.retail_pct));
        row.insert("散户净额".into(), format_fund_amount(item.retail_amount));
        let float_mcap = format_fund_amount(item.float_mcap);
        if !float_mcap.is_empty() {
            row.insert("流通市值".into(), float_mcap);
        }
        let total_mcap = format_fund_amount(item.total_mcap);
        if !total_mcap.is_empty() {
            row.insert("总市值".into(), total_mcap);
        }
    }
}

const WATCH_QUOTE_FIELDS: &str = "f12,f14,f100,f2,f3,f6,f8,f9,f10,f15,f16,f17,f18,f20,f21,f84,f87,f124";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CodeQuote {
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub industry: String,
    pub price: Option<f64>,
    pub change_pct: Option<f64>,
    pub quote_at: String,
    #[serde(default)]
    pub open: Option<f64>,
    #[serde(default)]
    pub high: Option<f64>,
    #[serde(default)]
    pub low: Option<f64>,
    #[serde(default)]
    pub prev_close: Option<f64>,
    #[serde(default)]
    pub turnover: Option<f64>,
    #[serde(default)]
    pub volume_ratio: Option<f64>,
    #[serde(default)]
    pub amount: Option<f64>,
    #[serde(default)]
    pub pe: Option<f64>,
    #[serde(default)]
    pub retail_pct: Option<f64>,
    #[serde(default)]
    pub retail_amount: Option<f64>,
    #[serde(default)]
    pub rise_days: Option<i64>,
    #[serde(default)]
    pub rise_pct: Option<f64>,
    #[serde(default)]
    pub rise_turnover: Option<f64>,
    #[serde(default)]
    pub limit_days: Option<i64>,
    #[serde(default)]
    pub limit_pct: Option<f64>,
    #[serde(default)]
    pub limit_turnover: Option<f64>,
    #[serde(default)]
    pub limit_stat: String,
}

/// 自选池支持的 A 股代码：沪市 6、深市 0/3、北交所 4/8/92。
pub fn quote_secid(code: &str) -> Option<String> {
    let code = code.trim();
    if code.len() != 6 || !code.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    if code.starts_with("92")
        || code.starts_with('4')
        || code.starts_with('8')
        || code.starts_with('0')
        || code.starts_with('3')
    {
        Some(format!("0.{code}"))
    } else if code.starts_with('6') {
        Some(format!("1.{code}"))
    } else {
        None
    }
}

pub fn parse_code_quote(item: &Value) -> Option<CodeQuote> {
    let code = json_text(&item["f12"]);
    quote_secid(&code)?;
    let metrics = QuoteMetrics::from_eastmoney(item);
    Some(CodeQuote {
        code,
        name: json_text(&item["f14"]),
        industry: json_text(&item["f100"]),
        price: metrics.price.filter(|value| value.is_finite() && *value > 0.0),
        change_pct: metrics.change_pct.filter(|value| value.is_finite()),
        quote_at: format_quote_time(metrics.quote_ts),
        open: positive_metric(metrics.open),
        high: positive_metric(metrics.high),
        low: positive_metric(metrics.low),
        prev_close: positive_metric(metrics.prev_close),
        turnover: metrics.turnover.filter(|value| value.is_finite() && *value >= 0.0),
        volume_ratio: metrics.volume_ratio,
        amount: metrics.amount.filter(|value| value.is_finite() && *value >= 0.0),
        pe: metrics.pe.filter(|value| value.is_finite()),
        retail_pct: metrics.retail_pct.filter(|value| value.is_finite()),
        retail_amount: metrics.retail_amount.filter(|value| value.is_finite()),
        rise_days: None,
        rise_pct: None,
        rise_turnover: None,
        limit_days: None,
        limit_pct: None,
        limit_turnover: None,
        limit_stat: String::new(),
    })
}

fn positive_metric(value: Option<f64>) -> Option<f64> {
    value.filter(|item| item.is_finite() && *item > 0.0)
}

pub fn attach_local_moves(dir: &std::path::Path, quotes: &mut [CodeQuote]) {
    let live = quotes
        .iter()
        .filter_map(|quote| {
            let close = quote.price?;
            Some(crate::market_db::LivePoint {
                code: quote.code.clone(),
                name: quote.name.clone(),
                date: crate::market_db::trade_date_from_quote(&quote.quote_at),
                close,
                high: quote.high,
                low: quote.low,
                prev_close: quote.prev_close,
                change_pct: quote.change_pct,
                turnover: quote.turnover,
            })
        })
        .collect::<Vec<_>>();
    let moves = crate::market_db::moves_for_codes(dir, &live);
    for quote in quotes {
        let Some(item) = moves.get(&quote.code) else {
            continue;
        };
        if quote.industry.is_empty() {
            quote.industry = item.industry.clone();
        }
        quote.rise_days = Some(item.rise_days);
        quote.rise_pct = Some(item.rise_pct);
        quote.rise_turnover = item.rise_turnover;
        quote.limit_days = Some(item.limit_days);
        quote.limit_pct = Some(item.limit_pct);
        quote.limit_turnover = item.limit_turnover;
        quote.limit_stat = item.limit_stat.clone();
    }
}

fn json_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.trim().to_string(),
        Value::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

pub fn fetch_code_quotes(codes: &[String]) -> Result<Vec<CodeQuote>, String> {
    let mut seen = HashSet::new();
    let pairs: Vec<(String, String)> = codes
        .iter()
        .filter_map(|code| {
            let trimmed = code.trim().to_string();
            if !seen.insert(trimmed.clone()) {
                return None;
            }
            quote_secid(&trimmed).map(|secid| (trimmed, secid))
        })
        .collect();
    if pairs.is_empty() {
        return Ok(Vec::new());
    }
    let (em_list, em_error) = fetch_eastmoney_code_quotes(&pairs);
    let mut by_code: HashMap<String, CodeQuote> = HashMap::with_capacity(pairs.len());
    for q in em_list {
        by_code.insert(q.code.clone(), q);
    }
    let missing: Vec<String> = pairs
        .iter()
        .filter(|(code, _)| !by_code.contains_key(code))
        .map(|(code, _)| code.clone())
        .collect();
    if !missing.is_empty() && (em_error.is_some() || by_code.len() * 2 < pairs.len()) {
        match fetch_tencent_code_quotes(&missing) {
            Ok(fallback) if !fallback.is_empty() => {
                applog::warn(
                    "quotes",
                    format!(
                        "东方财富自选现价{}，已用腾讯行情补齐 {}/{} 只",
                        if em_error.is_some() { "不可用" } else { "不完整" },
                        fallback.len(),
                        missing.len()
                    ),
                );
                for q in fallback {
                    by_code.entry(q.code.clone()).or_insert(q);
                }
            }
            Ok(_) => {}
            Err(fb_err) => {
                applog::warn("quotes", format!("腾讯备源自选现价失败: {fb_err}"));
            }
        }
    }
    if by_code.is_empty() {
        return Err(em_error.unwrap_or_else(|| "未获取到这些股票的现价".into()));
    }
    let mut quotes = Vec::with_capacity(by_code.len());
    for (code, _) in &pairs {
        if let Some(q) = by_code.remove(code) {
            quotes.push(q);
        }
    }
    Ok(quotes)
}

const WATCH_ULIST_BATCH: usize = 200;

fn fetch_eastmoney_code_quotes(pairs: &[(String, String)]) -> (Vec<CodeQuote>, Option<String>) {
    let chunks: Vec<String> = pairs
        .chunks(WATCH_ULIST_BATCH)
        .map(|chunk| {
            chunk
                .iter()
                .map(|(_, secid)| secid.as_str())
                .collect::<Vec<_>>()
                .join(",")
        })
        .collect();
    let mut quotes = Vec::new();
    let mut first_error = None;
    if chunks.len() == 1 {
        let query = [
            ("fltt", "2".into()),
            ("invt", "2".into()),
            ("fields", WATCH_QUOTE_FIELDS.into()),
            ("secids", chunks.into_iter().next().unwrap()),
        ];
        match fetch_ulist_with_retry(&query, Duration::from_secs(10), None) {
            Ok(items) => {
                for item in items {
                    if let Some(quote) = parse_code_quote(&item) {
                        quotes.push(quote);
                    }
                }
            }
            Err(err) => first_error = Some(err),
        }
    } else {
        let queue = Mutex::new(chunks.into_iter().rev().collect::<Vec<_>>());
        let results = Mutex::new(Vec::<Vec<CodeQuote>>::new());
        let first_err = Mutex::new(None::<String>);
        let workers = 4.min(pairs.len().div_ceil(WATCH_ULIST_BATCH));
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let secids = match queue.lock() {
                        Ok(mut q) => q.pop(),
                        Err(_) => None,
                    };
                    let Some(secids) = secids else {
                        break;
                    };
                    let query = [
                        ("fltt", "2".into()),
                        ("invt", "2".into()),
                        ("fields", WATCH_QUOTE_FIELDS.into()),
                        ("secids", secids),
                    ];
                    match fetch_ulist_with_retry(&query, Duration::from_secs(10), None) {
                        Ok(items) => {
                            let parsed: Vec<CodeQuote> =
                                items.iter().filter_map(parse_code_quote).collect();
                            if let Ok(mut out) = results.lock() {
                                out.push(parsed);
                            }
                        }
                        Err(err) => {
                            if let Ok(mut slot) = first_err.lock() {
                                if slot.is_none() {
                                    *slot = Some(err);
                                }
                            }
                        }
                    }
                });
            }
        });
        // 保留已成功批次（含散户资金与行业），仅将失败批次缺失的股票交由腾讯备源补齐。
        if let Ok(mut slot) = first_err.lock() {
            first_error = slot.take();
        }
        if let Ok(mut out) = results.lock() {
            for batch in out.drain(..) {
                quotes.extend(batch);
            }
        };
    }
    (quotes, first_error)
}

/// 腾讯财经股票前缀映射：沪市 `sh`、深市 `sz`、北交所 `bj`。
pub fn tencent_symbol(code: &str) -> Option<String> {
    let trimmed = code.trim();
    if trimmed.len() != 6 || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if trimmed.starts_with('6') {
        Some(format!("sh{trimmed}"))
    } else if trimmed.starts_with('0') || trimmed.starts_with('3') {
        Some(format!("sz{trimmed}"))
    } else if trimmed.starts_with("92") || trimmed.starts_with('4') || trimmed.starts_with('8') {
        Some(format!("bj{trimmed}"))
    } else {
        None
    }
}

fn parse_tencent_float(fields: &[&str], idx: usize) -> Option<f64> {
    let raw = fields.get(idx)?.trim();
    if raw.is_empty() {
        return None;
    }
    raw.parse::<f64>().ok().filter(|v| v.is_finite())
}

fn format_tencent_datetime(raw: &str) -> String {
    let s = raw.trim();
    if s.len() >= 14 && s.as_bytes()[..14].iter().all(|b| b.is_ascii_digit()) {
        return format!(
            "{}-{}-{} {}:{}:{}",
            &s[0..4],
            &s[4..6],
            &s[6..8],
            &s[8..10],
            &s[10..12],
            &s[12..14]
        );
    }
    String::new()
}

fn parse_tencent_quote_line(line: &str) -> Option<(CodeQuote, QuoteMetrics)> {
    let eq = line.find('=')?;
    let body = line[eq + 1..].trim().trim_end_matches(';').trim();
    let inner = body.strip_prefix('"')?.strip_suffix('"')?;
    if inner.is_empty() {
        return None;
    }
    let fields: Vec<&str> = inner.split('~').collect();
    if fields.len() < 40 {
        return None;
    }
    let name = fields.get(1)?.trim().to_string();
    let code = fields.get(2)?.trim().to_string();
    quote_secid(&code)?;
    let price = parse_tencent_float(&fields, 3).filter(|v| *v > 0.0);
    let prev_close = parse_tencent_float(&fields, 4).filter(|v| *v > 0.0);
    let open = parse_tencent_float(&fields, 5).filter(|v| *v > 0.0);
    let quote_at = format_tencent_datetime(fields.get(30).copied().unwrap_or(""));
    let change_pct = parse_tencent_float(&fields, 32);
    let high = parse_tencent_float(&fields, 33).filter(|v| *v > 0.0);
    let low = parse_tencent_float(&fields, 34).filter(|v| *v > 0.0);
    let amount = fields
        .get(35)
        .and_then(|s| s.split('/').nth(2))
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .or_else(|| {
            parse_tencent_float(&fields, 37)
                .filter(|v| *v >= 0.0)
                .map(|wan| wan * 10_000.0)
        });
    let turnover = parse_tencent_float(&fields, 38).filter(|v| *v >= 0.0);
    let pe = parse_tencent_float(&fields, 39);
    let float_mcap = parse_tencent_float(&fields, 44)
        .filter(|v| *v > 0.0)
        .map(|yi| yi * 100_000_000.0);
    let total_mcap = parse_tencent_float(&fields, 45)
        .filter(|v| *v > 0.0)
        .map(|yi| yi * 100_000_000.0);
    let volume_ratio = parse_tencent_float(&fields, 49).filter(|v| *v >= 0.0);
    let quote_ts = if quote_at.len() == 19 {
        chrono::NaiveDateTime::parse_from_str(&quote_at, "%Y-%m-%d %H:%M:%S")
            .ok()
            .and_then(|dt| {
                chrono::FixedOffset::east_opt(8 * 3600)
                    .and_then(|tz| dt.and_local_timezone(tz).single())
            })
            .map(|dt| dt.timestamp() as f64)
    } else {
        None
    };

    let metrics = QuoteMetrics {
        price,
        change_pct,
        amount,
        turnover,
        volume_ratio,
        pe,
        high,
        low,
        open,
        prev_close,
        total_mcap,
        float_mcap,
        retail_amount: None,
        retail_pct: None,
        quote_ts,
    };
    let code_quote = CodeQuote {
        code,
        name,
        industry: String::new(),
        price,
        change_pct,
        quote_at,
        open,
        high,
        low,
        prev_close,
        turnover,
        volume_ratio,
        amount,
        pe,
        retail_pct: None,
        retail_amount: None,
        rise_days: None,
        rise_pct: None,
        rise_turnover: None,
        limit_days: None,
        limit_pct: None,
        limit_turnover: None,
        limit_stat: String::new(),
    };
    Some((code_quote, metrics))
}

fn fetch_tencent_raw(
    codes: &[String],
    cancel: Option<&AtomicBool>,
) -> Result<Vec<(CodeQuote, QuoteMetrics)>, String> {
    let symbols: Vec<String> = codes
        .iter()
        .filter_map(|c| tencent_symbol(c))
        .collect();
    if symbols.is_empty() {
        return Ok(Vec::new());
    }
    let is_cancelled = || cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false);
    if is_cancelled() {
        return Err("已取消".into());
    }
    let headers = [
        ("User-Agent", USER_AGENT),
        ("Referer", "https://gu.qq.com/"),
    ];
    let chunks: Vec<String> = symbols.chunks(60).map(|c| c.join(",")).collect();
    let workers = chunks.len().clamp(1, 5);
    let queue = Mutex::new(VecDeque::from(chunks));
    let consecutive_failures = AtomicUsize::new(0);
    let succeeded_batches = AtomicUsize::new(0);
    let breaker_limit = workers.max(2);

    let mut out = Vec::with_capacity(symbols.len());
    let mut last_err: Option<String> = None;

    std::thread::scope(|scope| {
        let (tx, rx) = mpsc::channel::<Result<Vec<(CodeQuote, QuoteMetrics)>, String>>();
        for _ in 0..workers {
            let tx = tx.clone();
            let queue = &queue;
            let consecutive_failures = &consecutive_failures;
            let succeeded_batches = &succeeded_batches;
            scope.spawn(move || loop {
                if is_cancelled() {
                    break;
                }
                let next_chunk = {
                    let Ok(mut q) = queue.lock() else {
                        break;
                    };
                    q.pop_front()
                };
                let Some(joined) = next_chunk else {
                    break;
                };
                let url = format!("https://qt.gtimg.cn/q={joined}");
                let res = http::get_text_cancelable(&url, &headers, Duration::from_secs(10), cancel)
                    .map(|text| {
                        text.lines()
                            .filter_map(parse_tencent_quote_line)
                            .collect::<Vec<_>>()
                    });
                if res.is_ok() {
                    succeeded_batches.fetch_add(1, Ordering::Relaxed);
                    consecutive_failures.store(0, Ordering::Relaxed);
                } else {
                    let streak = consecutive_failures.fetch_add(1, Ordering::Relaxed) + 1;
                    if succeeded_batches.load(Ordering::Relaxed) == 0 && streak >= breaker_limit {
                        if let Ok(mut q) = queue.lock() {
                            q.clear();
                        }
                    }
                }
                if tx.send(res).is_err() {
                    break;
                }
            });
        }
        drop(tx);
        for outcome in rx {
            match outcome {
                Ok(batch) => out.extend(batch),
                Err(err) => {
                    if err != "已取消" {
                        crate::applog::warn("quotes", format!("腾讯行情分片失败，跳过本批: {err}"));
                    }
                    last_err = Some(err);
                }
            }
        }
    });

    if is_cancelled() {
        return Err("已取消".into());
    }
    if out.is_empty() {
        if let Some(err) = last_err {
            return Err(err);
        }
    }
    Ok(out)
}

pub(crate) fn fetch_tencent_snapshots(
    codes: &[String],
    cancel: Option<&AtomicBool>,
) -> Result<HashMap<String, QuoteMetrics>, String> {
    let items = fetch_tencent_raw(codes, cancel)?;
    Ok(items
        .into_iter()
        .map(|(q, m)| (q.code, m))
        .collect())
}

fn fetch_tencent_code_quotes(codes: &[String]) -> Result<Vec<CodeQuote>, String> {
    let items = fetch_tencent_raw(codes, None)?;
    Ok(items.into_iter().map(|(q, _)| q).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volume_ratio_parses_numbers_and_missing_values() {
        assert!(EASTMONEY_ULIST_FIELDS.split(',').any(|field| field == "f10"));
        for value in [serde_json::json!(1.25), serde_json::json!("1.25")] {
            let metrics = QuoteMetrics::from_eastmoney(&serde_json::json!({"f10": value}));
            assert_eq!(metrics.volume_ratio, Some(1.25));
        }
        assert_eq!(
            QuoteMetrics::from_eastmoney(&serde_json::json!({"f10": 0})).volume_ratio,
            Some(0.0),
        );
        for value in [
            Value::Null, serde_json::json!("-"), serde_json::json!("--"),
            serde_json::json!(""), serde_json::json!("NaN"), serde_json::json!("inf"),
            serde_json::json!(-1), serde_json::json!(false),
        ] {
            assert_eq!(
                QuoteMetrics::from_eastmoney(&serde_json::json!({"f10": value})).volume_ratio,
                None,
            );
        }
        assert_eq!(QuoteMetrics::from_eastmoney(&serde_json::json!({})).volume_ratio, None);
    }

    #[test]
    fn volume_ratio_is_saved_in_snapshot_rows_without_percent_scaling() {
        let mut rows = vec![
            StockRow::from([("股票代码".into(), "600519".into())]),
            StockRow::from([("股票代码".into(), "000001".into()), ("量比".into(), "9.99".into())]),
            StockRow::from([("股票代码".into(), "000002".into())]),
        ];
        let metrics = HashMap::from([
            ("600519".into(), QuoteMetrics::from_eastmoney(&serde_json::json!({"f10": 1.25, "f2": 15.5, "f8": 3.2}))),
            ("000002".into(), QuoteMetrics::from_eastmoney(&serde_json::json!({"f10": 0}))),
        ]);
        apply_quote_metrics(&mut rows, &metrics, None, None);
        assert_eq!(rows[0]["量比"], "1.25");
        assert_eq!(rows[0]["现价"], "15.50");
        assert_eq!(rows[0]["今日换手率"], "3.20%");
        assert_eq!(rows[1]["量比"], "");
        assert_eq!(rows[2]["量比"], "0.00");

        // 局部批次失败时保留已有现价/涨跌幅/换手率，不清空
        let mut fallback_rows = vec![StockRow::from([
            ("股票代码".into(), "000001".into()),
            ("现价".into(), "12.50".into()),
            ("今日涨跌幅".into(), "+10.00%".into()),
            ("今日换手率".into(), "5.20%".into()),
            ("成交额".into(), "3.45亿".into()),
            ("近日涨幅".into(), "2.10,3.40".into()),
        ])];
        apply_quote_metrics(&mut fallback_rows, &HashMap::new(), None, Some("2026-12-28"));
        assert_eq!(fallback_rows[0]["现价"], "12.50");
        assert_eq!(fallback_rows[0]["今日涨跌幅"], "+10.00%");
        assert_eq!(fallback_rows[0]["今日换手率"], "5.20%");
        assert_eq!(fallback_rows[0]["成交额"], "3.45亿");
        assert_eq!(fallback_rows[0]["近日涨幅"], "2.10,3.40");

        // 实时命中且有新成交价时，缺失的次级字段不再混用昨日旧值，并同步更新近日涨幅末项
        let live_only_price = HashMap::from([(
            "000001".into(),
            QuoteMetrics::from_eastmoney(&serde_json::json!({"f2": 13.00, "f3": 4.0})),
        )]);
        apply_quote_metrics(&mut fallback_rows, &live_only_price, None, Some("2026-12-28"));
        assert_eq!(fallback_rows[0]["现价"], "13.00");
        assert_eq!(fallback_rows[0]["今日涨跌幅"], "4.00%");
        assert_eq!(fallback_rows[0]["今日换手率"], "");
        assert_eq!(fallback_rows[0]["成交额"], "");
        assert_eq!(fallback_rows[0]["近日涨幅"], "2.10,4.00");
    }

    #[test]
    fn secid_by_exchange_prefix() {
        assert_eq!(build_eastmoney_secid("000001").as_deref(), Some("0.000001"));
        assert_eq!(build_eastmoney_secid("600519").as_deref(), Some("1.600519"));
        assert_eq!(build_eastmoney_secid("300741").as_deref(), Some("0.300741"));
        assert_eq!(build_eastmoney_secid("830001").as_deref(), Some("0.830001"));
        assert_eq!(build_eastmoney_secid("920001").as_deref(), Some("0.920001"));
        assert_eq!(build_eastmoney_secid("920992").as_deref(), Some("0.920992"));
        assert_eq!(build_eastmoney_secid(""), None);
    }

    #[test]
    fn watch_quote_secid_covers_beijing_codes() {
        assert_eq!(quote_secid("600519").as_deref(), Some("1.600519"));
        assert_eq!(quote_secid("688001").as_deref(), Some("1.688001"));
        assert_eq!(quote_secid("000001").as_deref(), Some("0.000001"));
        assert_eq!(quote_secid("300750").as_deref(), Some("0.300750"));
        assert_eq!(quote_secid("920001").as_deref(), Some("0.920001"));
        assert_eq!(quote_secid("830001").as_deref(), Some("0.830001"));
        assert_eq!(quote_secid("111111"), None);
        assert!(fetch_code_quotes(&[]).unwrap().is_empty());
        assert!(fetch_code_quotes(&["abc".into(), "111111".into()]).unwrap().is_empty());
    }

    #[test]
    fn parses_a_single_code_quote() {
        let quote = parse_code_quote(&serde_json::json!({
            "f12": "600519",
            "f14": " 贵州茅台 ",
            "f2": 1688.5,
            "f3": 1.25,
            "f8": 2.4,
            "f10": 1.8,
            "f17": 1670.0,
            "f124": 1700000000
        }))
        .unwrap();
        assert_eq!(quote.code, "600519");
        assert_eq!(quote.name, "贵州茅台");
        assert_eq!(quote.price, Some(1688.5));
        assert_eq!(quote.change_pct, Some(1.25));
        assert_eq!(quote.turnover, Some(2.4));
        assert_eq!(quote.volume_ratio, Some(1.8));
        assert_eq!(quote.open, Some(1670.0));
        assert!(quote.quote_at.contains('-'));
        assert!(parse_code_quote(&serde_json::json!({"f12": "111111"})).is_none());
    }

    #[test]
    fn tencent_symbol_and_line_parser_extract_full_metrics() {
        assert_eq!(tencent_symbol("600519").as_deref(), Some("sh600519"));
        assert_eq!(tencent_symbol("000001").as_deref(), Some("sz000001"));
        assert_eq!(tencent_symbol("300750").as_deref(), Some("sz300750"));
        assert_eq!(tencent_symbol("920001").as_deref(), Some("bj920001"));
        assert_eq!(tencent_symbol("111111"), None);

        let sample = r#"v_sh600519="1~贵州茅台~600519~1528.00~1531.49~1531.03~27727~13391~14336~1528.00~12~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~~20261228150548~-3.49~-0.23~1548.58~1519.00~1528.00/27727/4248801419~27727~424880~0.22~23.25~~1548.58~1519.00~1.93~19101.25~19101.25~7.99~1684.64~1378.34~1.05~12~";"#;
        let (q, m) = parse_tencent_quote_line(sample).unwrap();
        assert_eq!(q.code, "600519");
        assert_eq!(q.name, "贵州茅台");
        assert_eq!(q.price, Some(1528.0));
        assert_eq!(q.prev_close, Some(1531.49));
        assert_eq!(q.open, Some(1531.03));
        assert_eq!(q.high, Some(1548.58));
        assert_eq!(q.low, Some(1519.0));
        assert_eq!(q.change_pct, Some(-0.23));
        assert_eq!(q.turnover, Some(0.22));
        assert_eq!(q.pe, Some(23.25));
        assert_eq!(q.volume_ratio, Some(1.05));
        assert_eq!(q.amount, Some(4_248_801_419.0));
        assert_eq!(q.quote_at, "2026-12-28 15:05:48");
        assert_eq!(m.float_mcap, Some(1_910_125_000_000.0));
        assert_eq!(m.total_mcap, Some(1_910_125_000_000.0));
    }

    #[test]
    fn cached_live_quotes_applies_without_network_when_fully_covered() {
        let mut rows = vec![StockRow::from([
            ("股票代码".into(), "000555".into()),
            ("近日涨幅".into(), "1.00,2.00".into()),
        ])];
        let cached = HashMap::from([(
            "000555".into(),
            QuoteMetrics::from_eastmoney(&serde_json::json!({
                "f2": 15.0,
                "f3": 6.99,
                "f8": 17.79,
                "f10": 0.91,
                "f21": 14_623_753_305.0,
                "f84": -98_606_048.0,
                "f87": -3.88,
                "f124": 1_798_702_494
            })),
        )]);
        // 即使传入已取消信号，因为完全命中缓存不应走任何外网，也不会报取消错误（先由调用方外层检查取消）
        annotate_with_cached_live_quotes(&mut rows, Some(&cached), Some("2026-12-31"), None, |_| {})
            .unwrap();
        assert_eq!(rows[0]["现价"], "15.00");
        assert_eq!(rows[0]["今日涨跌幅"], "6.99%");
        assert_eq!(rows[0]["量比"], "0.91");
        assert_eq!(rows[0]["散户指数"], "-3.88%");
        assert_eq!(rows[0]["流通市值"], "146.24亿");
        assert_eq!(rows[0]["近日涨幅"], "1.00,6.99");
    }
}
