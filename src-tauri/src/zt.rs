//! 东方财富涨停池：按连板数构成涨停天梯。

use crate::format::{
    format_fund_amount, format_price, format_signed_percent, json_to_optional_float, shanghai_today,
};
use crate::http::{self, USER_AGENT};
use crate::types::StockRow;
use chrono::{Datelike, Days, Weekday};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const ZT_URL: &str = "https://push2ex.eastmoney.com/getTopicZTPool";
const ZT_UT: &str = "7eea3edcaed734bea9cbfc24409ed989";
const POOL_PAGE_SIZE: usize = 500;
const MAX_POOL_PAGES: usize = 10;

pub fn format_hhmmss(value: &Value) -> String {
    let parsed: Option<u32> = match value {
        Value::Number(n) => n.as_u64().and_then(|v| u32::try_from(v).ok()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                let digits: String = trimmed.chars().filter(|ch| *ch != ':').collect();
                if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                    None
                } else {
                    digits.parse::<u32>().ok()
                }
            }
        }
        _ => None,
    };
    let Some(num) = parsed.filter(|n| *n > 0) else {
        return String::new();
    };
    let hh = num / 10_000;
    let mm = (num / 100) % 100;
    let ss = num % 100;
    if hh >= 24 || mm >= 60 || ss >= 60 {
        return String::new();
    }
    format!("{hh:02}:{mm:02}:{ss:02}")
}

pub(crate) fn price_from_pool(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                (i > 0).then_some(i as f64 / 1000.0)
            } else {
                n.as_f64().filter(|v| v.is_finite() && *v > 0.0)
            }
        }
        Value::String(_) => json_to_optional_float(value).filter(|v| *v > 0.0),
        _ => None,
    }
}

fn zttj_text(value: &Value) -> String {
    let days = value
        .get("days")
        .and_then(json_to_optional_float)
        .map(|n| n as i64);
    let ct = value
        .get("ct")
        .and_then(json_to_optional_float)
        .map(|n| n as i64);
    match (days, ct) {
        (Some(d), Some(c)) => format!("{d}天{c}板"),
        _ => String::new(),
    }
}

pub fn row_from_pool_item(item: &Value, index: usize) -> Option<StockRow> {
    let code = item.get("c").and_then(Value::as_str)?.trim().to_string();
    if code.is_empty() {
        return None;
    }
    let name = item.get("n").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let lbc = json_to_optional_float(item.get("lbc").unwrap_or(&Value::Null))
        .map(|n| n.max(1.0) as i64)
        .unwrap_or(1);
    let zdp = json_to_optional_float(item.get("zdp").unwrap_or(&Value::Null));
    let price = price_from_pool(item.get("p").unwrap_or(&Value::Null));
    let hs = json_to_optional_float(item.get("hs").unwrap_or(&Value::Null));
    let mut row = StockRow::new();
    row.insert("序号".into(), index.to_string());
    row.insert("股票代码".into(), code);
    row.insert("股票简称".into(), name);
    row.insert("所属行业".into(), item.get("hybk").and_then(Value::as_str).unwrap_or("").to_string());
    row.insert("连涨天数".into(), lbc.to_string());
    row.insert("连板天数".into(), lbc.to_string());
    row.insert("连续涨跌幅".into(), format_signed_percent(zdp));
    row.insert("今日涨跌幅".into(), format_signed_percent(zdp));
    row.insert("现价".into(), format_price(price));
    row.insert("收盘价(元)".into(), format_price(price));
    row.insert("今日换手率".into(), format_signed_percent(hs));
    row.insert("累计换手率".into(), format_signed_percent(hs));
    row.insert("成交额".into(), format_fund_amount(json_to_optional_float(item.get("amount").unwrap_or(&Value::Null))));
    row.insert("封板资金".into(), format_fund_amount(json_to_optional_float(item.get("fund").unwrap_or(&Value::Null))));
    row.insert("流通市值".into(), format_fund_amount(json_to_optional_float(item.get("ltsz").unwrap_or(&Value::Null))));
    row.insert("炸板次数".into(), json_to_optional_float(item.get("zbc").unwrap_or(&Value::Null)).map(|n| n as i64).unwrap_or(0).to_string());
    row.insert("首次封板".into(), format_hhmmss(item.get("fbt").unwrap_or(&Value::Null)));
    row.insert("最后封板".into(), format_hhmmss(item.get("lbt").unwrap_or(&Value::Null)));
    row.insert("涨停统计".into(), zttj_text(item.get("zttj").unwrap_or(&Value::Null)));
    Some(row)
}

pub(crate) fn fetch_pool(date: &str, cancel: Option<&AtomicBool>) -> Result<Vec<Value>, String> {
    let headers = [
        ("User-Agent", USER_AGENT),
        ("Referer", "https://quote.eastmoney.com/ztb/detail"),
    ];
    let timeout = Duration::from_secs(15);
    let mut all = Vec::new();
    for page_index in 0..MAX_POOL_PAGES {
        if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
            return Err("已取消".into());
        }
        let query = [
            ("ut", ZT_UT.to_string()),
            ("dpt", "wz.ztzt".into()),
            ("Pageindex", page_index.to_string()),
            ("pagesize", POOL_PAGE_SIZE.to_string()),
            ("sort", "lbc:desc".into()),
            ("date", date.to_string()),
        ];
        let mut last = String::new();
        let mut page_payload = None;
        for &trust_env in http::trust_env_candidates() {
            if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
                return Err("已取消".into());
            }
            match http::get_json_cancelable(ZT_URL, &query, &headers, timeout, trust_env, cancel) {
                Ok(payload) => {
                    page_payload = Some(payload);
                    break;
                }
                Err(err) if err == "已取消" => return Err(err),
                Err(err) => last = err,
            }
        }
        let Some(mut payload) = page_payload else {
            return Err(last);
        };
        let Some(data) = payload.get_mut("data").filter(|d| !d.is_null()) else {
            break;
        };
        let total = data.get("tc").and_then(Value::as_u64).unwrap_or(0) as usize;
        let items = match data.get_mut("pool").map(Value::take) {
            Some(Value::Array(arr)) => arr,
            _ => Vec::new(),
        };
        let count = items.len();
        all.extend(items);
        if count < POOL_PAGE_SIZE || (total > 0 && all.len() >= total) {
            break;
        }
    }
    Ok(all)
}

/// 轻量拉取指定交易日（`YYYY-MM-DD`）东方财富涨停池并转为 `StockRow`（单次请求，免扫描全市场 5400 股）。
pub(crate) fn fetch_pool_rows(
    target_date: &str,
    cancel: Option<&AtomicBool>,
) -> Result<Vec<StockRow>, String> {
    let stamp: String = target_date
        .trim()
        .chars()
        .filter(|c| c.is_ascii_digit())
        .collect();
    if stamp.len() != 8 {
        return Err("涨停池目标交易日格式无效".into());
    }
    let pool = fetch_pool(&stamp, cancel)?;
    if pool.is_empty() {
        return Ok(Vec::new());
    }
    let mut rows: Vec<StockRow> = pool
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| row_from_pool_item(item, idx + 1))
        .collect();
    rows.sort_by(|a, b| {
        let la = a
            .get("连板天数")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(1);
        let lb = b
            .get("连板天数")
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(1);
        let fa = a
            .get("首次封板")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("99:99:99");
        let fb = b
            .get("首次封板")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("99:99:99");
        lb.cmp(&la)
            .then_with(|| fa.cmp(fb))
            .then_with(|| {
                a.get("股票代码")
                    .map(String::as_str)
                    .unwrap_or("")
                    .cmp(b.get("股票代码").map(String::as_str).unwrap_or(""))
            })
    });
    for (idx, row) in rows.iter_mut().enumerate() {
        row.insert("序号".into(), (idx + 1).to_string());
    }
    Ok(rows)
}

/// 将东方财富涨停池的封板元信息叠加到本机行情库计算出的涨停天梯上（不覆盖已算出的连板天数）。
pub fn apply_pool_overlay(rows: &mut [StockRow], pool: &[Value]) -> usize {
    if rows.is_empty() || pool.is_empty() {
        return 0;
    }
    let mut by_code = std::collections::HashMap::with_capacity(pool.len());
    for item in pool {
        if let Some(code) = item.get("c").and_then(Value::as_str).map(str::trim) {
            if !code.is_empty() {
                by_code.insert(code.to_string(), item);
            }
        }
    }
    let mut matched = 0usize;
    for row in rows.iter_mut() {
        let Some(code) = row.get("股票代码").map(|s| s.trim().to_string()) else {
            continue;
        };
        let Some(item) = by_code.get(&code) else {
            continue;
        };
        matched += 1;
        let seal_fund = format_fund_amount(json_to_optional_float(
            item.get("fund").unwrap_or(&Value::Null),
        ));
        if !seal_fund.is_empty() {
            row.insert("封板资金".into(), seal_fund);
        }
        let float_mcap = format_fund_amount(json_to_optional_float(
            item.get("ltsz").unwrap_or(&Value::Null),
        ));
        if !float_mcap.is_empty() {
            row.insert("流通市值".into(), float_mcap);
        }
        if let Some(zbc) = json_to_optional_float(item.get("zbc").unwrap_or(&Value::Null)) {
            row.insert("炸板次数".into(), (zbc.max(0.0) as i64).to_string());
        }
        let fbt = format_hhmmss(item.get("fbt").unwrap_or(&Value::Null));
        if !fbt.is_empty() {
            row.insert("首次封板".into(), fbt);
        }
        let lbt = format_hhmmss(item.get("lbt").unwrap_or(&Value::Null));
        if !lbt.is_empty() {
            row.insert("最后封板".into(), lbt);
        }
        let zttj = zttj_text(item.get("zttj").unwrap_or(&Value::Null));
        if !zttj.is_empty() {
            row.insert("涨停统计".into(), zttj);
        }
        if row
            .get("所属行业")
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            if let Some(ind) = item
                .get("hybk")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                row.insert("所属行业".into(), ind.to_string());
            }
        }
    }
    matched
}

/// 为当日涨停天梯补齐封板资金、首封/末封时间、炸板次数与流通市值；优先按本机连板计算所用的精确交易日匹配，抓取失败时优雅降级保留本机数据。
pub fn overlay_pool_metadata(
    rows: &mut [StockRow],
    target_date: Option<&str>,
    cancel: Option<&AtomicBool>,
    on_progress: impl Fn(&str),
) {
    if rows.is_empty() || cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
        return;
    }
    on_progress("正在补充涨停池封板与流通市值数据…");
    if let Some(raw) = target_date.map(str::trim).filter(|s| !s.is_empty()) {
        let stamp: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
        if stamp.len() == 8 {
            match fetch_pool(&stamp, cancel) {
                Ok(pool) if !pool.is_empty() => {
                    let matched = apply_pool_overlay(rows, &pool);
                    crate::applog::info(
                        "zt",
                        format!("已叠加 {stamp} 涨停池封板元信息：{matched}/{} 只", rows.len()),
                    );
                }
                Ok(_) => {
                    crate::applog::info("zt", format!("{stamp} 涨停池暂未公布，保留本机连板结果"));
                }
                Err(err) => {
                    crate::applog::warn(
                        "zt",
                        format!("补充 {stamp} 涨停池封板信息失败（已保留本机连板结果）: {err}"),
                    );
                }
            }
            return;
        }
    }
    let mut date = shanghai_today();
    for offset in 0..14 {
        if cancel.map(|c| c.load(Ordering::SeqCst)).unwrap_or(false) {
            return;
        }
        if offset > 0 {
            date = date.checked_sub_days(Days::new(1)).unwrap_or(date);
        }
        if matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        let stamp = date.format("%Y%m%d").to_string();
        match fetch_pool(&stamp, cancel) {
            Ok(pool) if !pool.is_empty() => {
                let matched = apply_pool_overlay(rows, &pool);
                crate::applog::info(
                    "zt",
                    format!("已叠加 {stamp} 涨停池封板元信息：{matched}/{} 只", rows.len()),
                );
                return;
            }
            Ok(_) => continue,
            Err(err) => {
                crate::applog::warn("zt", format!("补充涨停池封板信息失败（已保留本机连板结果）: {err}"));
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn apply_pool_overlay_restores_seal_and_float_mcap_fields() {
        let mut row = StockRow::new();
        row.insert("股票代码".into(), "002156".into());
        row.insert("股票简称".into(), "通富微电".into());
        row.insert("连涨天数".into(), "5".into());
        row.insert("连板天数".into(), "5".into());
        let mut rows = vec![row];
        let pool = vec![json!({
            "c": "002156",
            "n": "通富微电",
            "lbc": 4,
            "fund": 152_000_000.0,
            "ltsz": 42_500_000_000.0,
            "zbc": 1,
            "fbt": 93412,
            "lbt": 141205,
            "hybk": "半导体",
            "zttj": { "days": 5, "ct": 5 }
        })];
        let matched = apply_pool_overlay(&mut rows, &pool);
        assert_eq!(matched, 1);
        // 保留本机计算出的连板天数，不倒退
        assert_eq!(rows[0].get("连板天数").map(String::as_str), Some("5"));
        assert_eq!(rows[0].get("首次封板").map(String::as_str), Some("09:34:12"));
        assert_eq!(rows[0].get("最后封板").map(String::as_str), Some("14:12:05"));
        assert_eq!(rows[0].get("炸板次数").map(String::as_str), Some("1"));
        assert_eq!(rows[0].get("涨停统计").map(String::as_str), Some("5天5板"));
        assert_eq!(rows[0].get("所属行业").map(String::as_str), Some("半导体"));
        assert!(!rows[0].get("封板资金").map(String::as_str).unwrap_or("").is_empty());
        assert!(!rows[0].get("流通市值").map(String::as_str).unwrap_or("").is_empty());
    }

    #[test]
    fn formats_seal_time() {
        assert_eq!(format_hhmmss(&json!(92500)), "09:25:00");
        assert_eq!(format_hhmmss(&json!(145600)), "14:56:00");
        assert_eq!(format_hhmmss(&json!(0)), "");
    }

    #[test]
    fn maps_pool_item() {
        let item = json!({
            "c": "000020",
            "n": "深华发Ａ",
            "p": 17530,
            "zdp": 9.97,
            "amount": 130046340.0,
            "hs": 4.09,
            "lbc": 2,
            "fbt": 92500,
            "lbt": 92500,
            "fund": 371406321.0,
            "zbc": 0,
            "hybk": "电子元件",
            "zttj": {"days": 5, "ct": 2}
        });
        let row = row_from_pool_item(&item, 1).unwrap();
        assert_eq!(row["股票代码"], "000020");
        assert_eq!(row["连涨天数"], "2");
        assert_eq!(row["连板天数"], "2");
        assert_eq!(row["今日涨跌幅"], "9.97%");
        assert_eq!(row["现价"], "17.53");
        assert_eq!(row["首次封板"], "09:25:00");
        assert_eq!(row["涨停统计"], "5天2板");
        assert_eq!(row["所属行业"], "电子元件");
    }

    #[test]
    fn price_from_pool_distinguishes_milli_yuan_integers_and_float_yuan() {
        assert!((price_from_pool(&json!(850)).unwrap() - 0.85).abs() < 1e-6);
        assert!((price_from_pool(&json!(17530)).unwrap() - 17.53).abs() < 1e-6);
        assert!((price_from_pool(&json!(150.5)).unwrap() - 150.5).abs() < 1e-6);
        assert_eq!(price_from_pool(&json!(0)), None);
        assert_eq!(price_from_pool(&json!(-500)), None);
    }

    #[test]
    fn format_hhmmss_handles_utf8_and_malformed_inputs_without_panic() {
        assert_eq!(format_hhmmss(&json!("未知")), "");
        assert_eq!(format_hhmmss(&json!("-1")), "");
        assert_eq!(format_hhmmss(&json!("09:25:00")), "09:25:00");
        assert_eq!(format_hhmmss(&json!("999999")), "");
        assert_eq!(format_hhmmss(&json!(259999)), "");
        assert_eq!(format_hhmmss(&json!(925)), "00:09:25");
    }
}
