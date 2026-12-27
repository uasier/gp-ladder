use crate::applog;
use crate::fsutil;
use crate::types::{Snapshot, StockRow};
use serde::de::{self, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::borrow::Cow;
use std::collections::BTreeSet;
use std::fmt;
use std::fs;
use std::path::Path;

const MAX_SNAPSHOT_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Serialize)]
struct CachePayload<'a> {
    updated_at: &'a str,
    rows: &'a [StockRow],
}

fn intern_field_key(key: &str) -> Cow<'static, str> {
    match key {
        "序号" => Cow::Borrowed("序号"),
        "股票代码" => Cow::Borrowed("股票代码"),
        "股票简称" => Cow::Borrowed("股票简称"),
        "收盘价(元)" => Cow::Borrowed("收盘价(元)"),
        "连涨天数" => Cow::Borrowed("连涨天数"),
        "连续涨跌幅" => Cow::Borrowed("连续涨跌幅"),
        "累计换手率" => Cow::Borrowed("累计换手率"),
        "所属行业" => Cow::Borrowed("所属行业"),
        "平均涨幅/天" => Cow::Borrowed("平均涨幅/天"),
        "平均换手/天" => Cow::Borrowed("平均换手/天"),
        "现价" => Cow::Borrowed("现价"),
        "今日涨跌幅" => Cow::Borrowed("今日涨跌幅"),
        "今开" => Cow::Borrowed("今开"),
        "今高" => Cow::Borrowed("今高"),
        "今低" => Cow::Borrowed("今低"),
        "今日换手率" => Cow::Borrowed("今日换手率"),
        "量比" => Cow::Borrowed("量比"),
        "成交额" => Cow::Borrowed("成交额"),
        "行情时间" => Cow::Borrowed("行情时间"),
        "市盈率" => Cow::Borrowed("市盈率"),
        "散户指数" => Cow::Borrowed("散户指数"),
        "散户净额" => Cow::Borrowed("散户净额"),
        "连板天数" => Cow::Borrowed("连板天数"),
        "封板资金" => Cow::Borrowed("封板资金"),
        "首次封板" => Cow::Borrowed("首次封板"),
        "最后封板" => Cow::Borrowed("最后封板"),
        "炸板次数" => Cow::Borrowed("炸板次数"),
        "涨停统计" => Cow::Borrowed("涨停统计"),
        "流通市值" => Cow::Borrowed("流通市值"),
        "今开涨幅" => Cow::Borrowed("今开涨幅"),
        "实体涨幅" => Cow::Borrowed("实体涨幅"),
        "昨日连板" => Cow::Borrowed("昨日连板"),
        "昨日封板" => Cow::Borrowed("昨日封板"),
        other => Cow::Owned(other.to_owned()),
    }
}

struct StringifiedCell(String);

impl<'de> Deserialize<'de> for StringifiedCell {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct CellVisitor;
        impl<'de> Visitor<'de> for CellVisitor {
            type Value = StringifiedCell;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a scalar JSON value")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(StringifiedCell(v.to_owned()))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(StringifiedCell(v))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(StringifiedCell(String::new()))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(StringifiedCell(String::new()))
            }
            fn visit_bool<E: de::Error>(self, v: bool) -> Result<Self::Value, E> {
                Ok(StringifiedCell(v.to_string()))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(StringifiedCell(v.to_string()))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(StringifiedCell(v.to_string()))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Ok(StringifiedCell(v.to_string()))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, seq: A) -> Result<Self::Value, A::Error> {
                let val = Value::deserialize(de::value::SeqAccessDeserializer::new(seq))?;
                Ok(StringifiedCell(val.to_string()))
            }
            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                let val = Value::deserialize(de::value::MapAccessDeserializer::new(map))?;
                Ok(StringifiedCell(val.to_string()))
            }
        }
        deserializer.deserialize_any(CellVisitor)
    }
}

struct FlexibleRow(Option<StockRow>);

impl<'de> Deserialize<'de> for FlexibleRow {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct RowVisitor;
        impl<'de> Visitor<'de> for RowVisitor {
            type Value = FlexibleRow;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a JSON object row")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut row = StockRow::new();
                while let Some((key, val)) = map.next_entry::<Cow<'de, str>, StringifiedCell>()? {
                    row.insert(intern_field_key(&key), val.0);
                }
                Ok(FlexibleRow(Some(row)))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(FlexibleRow(None))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(FlexibleRow(None))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(FlexibleRow(None))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(FlexibleRow(None))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(FlexibleRow(None))
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(FlexibleRow(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<de::IgnoredAny>()?.is_some() {}
                Ok(FlexibleRow(None))
            }
        }
        deserializer.deserialize_any(RowVisitor)
    }
}

#[derive(Deserialize)]
struct CachedSnapshotFile {
    #[serde(default, alias = "updatedAt")]
    updated_at: Option<String>,
    #[serde(default)]
    rows: Vec<FlexibleRow>,
}

/// 读取 `{updated_at, rows}` 本地快照（单遍零中间 Value DOM 反序列化 + 静态字段键零分配驻留）。
pub fn load_cache(path: &Path) -> Snapshot {
    let meta = match fs::metadata(path) {
        Ok(m) if m.is_file() => m,
        _ => return Snapshot::empty(),
    };
    if meta.len() > MAX_SNAPSHOT_BYTES {
        applog::warn(
            "snapshot",
            format!("快照文件过大（{} 字节），已忽略", meta.len()),
        );
        return Snapshot::empty();
    }
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(err) => {
            applog::warn("snapshot", format!("读取快照失败: {err}"));
            return Snapshot::empty();
        }
    };
    let parsed: CachedSnapshotFile = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(err) => {
            applog::warn("snapshot", format!("解析快照 JSON 失败: {err}"));
            return Snapshot::empty();
        }
    };
    let updated_at = parsed
        .updated_at
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let rows: Vec<StockRow> = parsed.rows.into_iter().filter_map(|r| r.0).collect();
    build_snapshot(rows, updated_at)
}

pub fn save_cache(path: &Path, rows: &[StockRow], updated_at: &str) -> Result<(), String> {
    let payload = CachePayload { updated_at, rows };
    let mut raw = Vec::with_capacity(rows.len().saturating_mul(512).max(256));
    serde_json::to_writer(&mut raw, &payload).map_err(|e| e.to_string())?;
    fsutil::write_atomic_fast(path, raw).map_err(|e| format!("保存快照失败: {e}"))
}

#[allow(dead_code)]
pub fn from_engine_event(value: &Value) -> Snapshot {
    if value.get("rows").is_some() {
        return from_payload_owned(value.clone());
    }
    Snapshot::empty()
}

#[allow(dead_code)]
fn from_payload_owned(mut value: Value) -> Snapshot {
    let updated_at = value
        .get("updated_at")
        .or_else(|| value.get("updatedAt"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let rows = match value.get_mut("rows").map(Value::take) {
        Some(Value::Array(arr)) => arr.into_iter().filter_map(row_from_value_owned).collect(),
        _ => Vec::new(),
    };
    build_snapshot(rows, updated_at)
}

#[allow(dead_code)]
fn row_from_value_owned(value: Value) -> Option<StockRow> {
    let Value::Object(obj) = value else {
        return None;
    };
    let mut row = StockRow::new();
    for (key, val) in obj {
        row.insert(intern_field_key(&key), value_to_string_owned(val));
    }
    Some(row)
}

#[allow(dead_code)]
fn value_to_string_owned(value: Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s,
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    }
}

pub fn build_snapshot(rows: Vec<StockRow>, updated_at: Option<String>) -> Snapshot {
    let mut max_days: i64 = 0;
    let mut industries_set: BTreeSet<&str> = BTreeSet::new();
    let mut quote_at: Option<&str> = None;
    for row in &rows {
        let industry = row
            .get("所属行业")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("未知");
        industries_set.insert(industry);
        if let Some(days) = row.get("连涨天数").and_then(|s| s.trim().parse::<i64>().ok()) {
            max_days = max_days.max(days);
        }
        if let Some(quote) = row.get("行情时间").map(|s| s.trim()).filter(|s| !s.is_empty()) {
            if quote_at.is_none_or(|cur| quote > cur) {
                quote_at = Some(quote);
            }
        }
    }
    let industries = industries_set.into_iter().map(ToOwned::to_owned).collect();
    let quote_at = quote_at.map(ToOwned::to_owned);
    let count = rows.len();
    Snapshot {
        rows,
        updated_at,
        count,
        max_days,
        quote_at,
        industries,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn missing_file_is_empty() {
        let snap = load_cache(Path::new("/no/such/gp-snapshot.json"));
        assert_eq!(snap.count, 0);
        assert!(snap.rows.is_empty());
    }

    #[test]
    fn reads_cache_and_computes_kpi() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gp-snap-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("web_snapshot.json");
        fs::write(
            &path,
            r#"{"updated_at":"2026-09-11 12:00:00","rows":[{"股票代码":"000001","连涨天数":"3","所属行业":"银行","行情时间":"2026-09-11 11:00:00"}]}"#,
        )
        .unwrap();
        let snap = load_cache(&path);
        assert_eq!(snap.count, 1);
        assert_eq!(snap.max_days, 3);
        assert_eq!(snap.updated_at.as_deref(), Some("2026-09-11 12:00:00"));
        assert_eq!(snap.quote_at.as_deref(), Some("2026-09-11 11:00:00"));
        assert_eq!(snap.industries, vec!["银行".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn engine_snapshot_event_maps_rows() {
        let value = serde_json::json!({
            "type": "snapshot",
            "rows": [{"股票代码": "000002", "连涨天数": "5", "所属行业": "电子"}],
            "updated_at": "2026-09-12 09:00:00",
            "count": 1
        });
        let snap = from_engine_event(&value);
        assert_eq!(snap.count, 1);
        assert_eq!(snap.max_days, 5);
        assert_eq!(snap.rows[0]["股票代码"], "000002");
    }
}
