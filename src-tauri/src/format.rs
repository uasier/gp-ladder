//! 数值解析与展示格式化，行为对齐原 Python formatters。

use chrono::{FixedOffset, NaiveDate, TimeZone, Utc};

pub fn shanghai_offset() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("UTC+8 offset is valid")
}

pub fn shanghai_today() -> NaiveDate {
    Utc::now().with_timezone(&shanghai_offset()).date_naive()
}

pub fn to_optional_float(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty()
        || matches!(trimmed, "-" | "--" | "None" | "null" | "NaN")
    {
        return None;
    }
    // 绝大多数行情字段以单个 '%' 结尾且不含千分位逗号，直接切片零分配解析
    let stripped = trimmed.strip_suffix('%').unwrap_or(trimmed).trim_end();
    if stripped.is_empty()
        || matches!(stripped, "-" | "--" | "None" | "null" | "NaN")
    {
        return None;
    }
    let number = if !stripped.contains(['%', ',']) {
        stripped.parse::<f64>().ok()?
    } else {
        let cleaned = stripped.replace(['%', ','], "");
        if cleaned.is_empty()
            || matches!(cleaned.as_str(), "-" | "--" | "None" | "null" | "NaN")
        {
            return None;
        }
        cleaned.parse::<f64>().ok()?
    };
    number.is_finite().then_some(number)
}

pub fn json_to_optional_float(value: &serde_json::Value) -> Option<f64> {
    match value {
        serde_json::Value::Null => None,
        serde_json::Value::Bool(_) => None,
        serde_json::Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        serde_json::Value::String(s) => to_optional_float(s),
        _ => None,
    }
}

/// 实体涨幅：(现价 − 今开) / 昨收。昨收缺失时用今开作分母。
pub fn body_gain_pct(price: Option<f64>, open: Option<f64>, prev_close: Option<f64>) -> Option<f64> {
    let price = price.filter(|v| v.is_finite() && *v > 0.0)?;
    let open = open.filter(|v| v.is_finite() && *v > 0.0)?;
    let denom = prev_close
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(open);
    let pct = (price - open) / denom * 100.0;
    pct.is_finite().then_some(pct)
}

fn clean_finite(value: Option<f64>) -> Option<f64> {
    value
        .filter(|v| v.is_finite())
        .map(|v| if v == 0.0 { 0.0 } else { v })
}

pub fn format_signed_percent(value: Option<f64>) -> String {
    match clean_finite(value) {
        Some(v) => format!("{v:.2}%"),
        None => String::new(),
    }
}

pub fn format_fund_amount(value: Option<f64>) -> String {
    let Some(v) = clean_finite(value) else {
        return String::new();
    };
    if v.abs() >= 1e8 {
        format!("{:.2}亿", v / 1e8)
    } else {
        format!("{:.2}万", v / 1e4)
    }
}

pub fn format_price(value: Option<f64>) -> String {
    match clean_finite(value) {
        Some(v) => format!("{v:.2}"),
        None => String::new(),
    }
}

pub fn format_quote_time(timestamp: Option<f64>) -> String {
    let Some(ts) = timestamp.filter(|v| v.is_finite() && *v > 0.0) else {
        return String::new();
    };
    let secs = ts as i64;
    shanghai_offset()
        .timestamp_opt(secs, 0)
        .single()
        .map(|dt| dt.format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_default()
}

pub fn format_optional_number(value: Option<f64>) -> String {
    let Some(number) = clean_finite(value) else {
        return String::new();
    };
    if number.fract() == 0.0 && number.abs() <= (i64::MAX as f64) {
        format!("{}", number as i64)
    } else {
        number.to_string()
    }
}

pub fn now_stamp() -> String {
    Utc::now()
        .with_timezone(&shanghai_offset())
        .format("%Y-%m-%d %H:%M:%S")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn optional_float_parses_percent_and_placeholders() {
        assert_eq!(to_optional_float("-2.39%"), Some(-2.39));
        assert_eq!(to_optional_float("3.50%"), Some(3.5));
        assert_eq!(to_optional_float("-"), None);
        assert_eq!(to_optional_float("--"), None);
        assert_eq!(to_optional_float(""), None);
    }

    #[test]
    fn percent_and_amount_format() {
        assert_eq!(format_signed_percent(Some(-2.39)), "-2.39%");
        assert_eq!(format_signed_percent(None), "");
        assert_eq!(format_fund_amount(Some(-30486640.0)), "-3048.66万");
        assert_eq!(format_fund_amount(Some(1.2e8)), "1.20亿");
        assert_eq!(format_price(Some(18.48)), "18.48");
    }

    #[test]
    fn body_gain_uses_prev_close_as_base() {
        // 昨收 10，今开 10.30（高开 3%），现价 10.50 → 实体 (10.50-10.30)/10 = 2%
        let pct = body_gain_pct(Some(10.50), Some(10.30), Some(10.00)).unwrap();
        assert!((pct - 2.0).abs() < 1e-6);
        let no_prev = body_gain_pct(Some(10.50), Some(10.00), None).unwrap();
        assert!((no_prev - 5.0).abs() < 1e-6);
        assert_eq!(body_gain_pct(None, Some(10.0), Some(10.0)), None);
    }

    #[test]
    fn optional_float_rejects_non_finite_and_formats_quote_time_in_shanghai() {
        assert_eq!(to_optional_float("inf"), None);
        assert_eq!(to_optional_float("-inf"), None);
        assert_eq!(to_optional_float("NaN"), None);
        assert_eq!(
            json_to_optional_float(&serde_json::json!("1,234.50%")),
            Some(1234.5)
        );
        assert_eq!(
            format_quote_time(Some(1_700_000_000.0)),
            "2023-11-15 06:13:20"
        );
        assert_eq!(format_quote_time(Some(f64::INFINITY)), "");
    }

    #[test]
    fn format_optional_number_handles_special_floats() {
        assert_eq!(format_optional_number(Some(f64::NAN)), "");
        assert_eq!(format_optional_number(Some(f64::INFINITY)), "");
        assert_eq!(format_optional_number(Some(-0.0)), "0");
        assert_eq!(format_optional_number(Some(1e20)), "100000000000000000000");
        assert_eq!(format_price(Some(f64::NAN)), "");
        assert_eq!(format_signed_percent(Some(-0.0)), "0.00%");
    }
}
