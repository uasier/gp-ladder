//! 本机自选池。只保存用户记录的日期、价格和原因，不改写行情快照。

use crate::applog;
use crate::format::shanghai_today;
use crate::fsutil;
use crate::quotes;
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const MAX_ITEMS: usize = 500;
const PRICE_MIN: f64 = 0.01;
const PRICE_MAX: f64 = 100_000.0;
const MAX_BATCH: usize = 50;

fn deserialize_double_option<'de, D>(deserializer: D) -> Result<Option<Option<f64>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchItem {
    pub code: String,
    pub name: String,
    pub industry: String,
    pub added_date: String,
    pub added_price: f64,
    pub reason: String,
    pub source: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub target_price: Option<f64>,
    #[serde(default)]
    pub stop_price: Option<f64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct WatchlistFile {
    #[serde(default)]
    items: Vec<WatchItem>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchlistView {
    pub items: Vec<WatchItem>,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BatchAddResult {
    pub view: WatchlistView,
    pub added: usize,
    pub skipped: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddWatchInput {
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default)]
    pub added_date: String,
    pub added_price: Option<f64>,
    pub reason: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub target_price: Option<f64>,
    #[serde(default)]
    pub stop_price: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateWatchInput {
    pub code: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub industry: Option<String>,
    #[serde(default)]
    pub added_date: Option<String>,
    #[serde(default)]
    pub added_price: Option<f64>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub target_price: Option<Option<f64>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub stop_price: Option<Option<f64>>,
}

pub struct WatchlistStore {
    path: PathBuf,
    inner: Mutex<WatchlistFile>,
}

impl WatchlistStore {
    pub fn open(path: PathBuf) -> Self {
        let file = load_file(&path);
        Self {
            path,
            inner: Mutex::new(file),
        }
    }

    pub fn list(&self) -> Result<WatchlistView, String> {
        let file = self.lock()?;
        Ok(view(&file))
    }

    pub fn add(&self, input: AddWatchInput) -> Result<WatchlistView, String> {
        let item = build_new(input)?;
        let code = item.code.clone();
        let name = item.name.clone();
        let result = {
            let mut file = self.lock()?;
            if file.items.len() >= MAX_ITEMS {
                return Err(format!("自选池最多保存 {MAX_ITEMS} 只"));
            }
            if file.items.iter().any(|row| row.code == item.code) {
                return Err("已在自选池中".into());
            }
            file.items.insert(0, item);
            if let Err(err) = save_file(&self.path, &file) {
                file.items.remove(0);
                return Err(err);
            }
            view(&file)
        };
        applog::info("watchlist", format!("已加入自选 {code} {name}"));
        Ok(result)
    }

    pub fn update(&self, input: UpdateWatchInput) -> Result<WatchlistView, String> {
        let code = clean_code(&input.code)?;
        let result = {
            let mut file = self.lock()?;
            let Some(index) = file.items.iter().position(|row| row.code == code) else {
                return Err("不在自选池中".into());
            };
            let mut item = file.items[index].clone();
            if let Some(name) = input.name {
                item.name = clean_name(&name)?;
            }
            if let Some(industry) = input.industry {
                item.industry = clean_industry(&industry);
            }
            if let Some(date) = input.added_date {
                item.added_date = clean_date(&date)?;
            }
            if let Some(price) = input.added_price {
                item.added_price = clean_price(Some(price))?;
            }
            if let Some(reason) = input.reason {
                item.reason = clean_reason(&reason)?;
            }
            if let Some(group) = input.group {
                item.group = clean_group(&group);
            }
            if let Some(target) = input.target_price {
                item.target_price = clean_optional_price(target, "目标价")?;
            }
            if let Some(stop) = input.stop_price {
                item.stop_price = clean_optional_price(stop, "止损价")?;
            }
            validate_price_alerts(item.target_price, item.stop_price)?;
            item.updated_at = now_stamp();
            let prev = std::mem::replace(&mut file.items[index], item);
            if let Err(err) = save_file(&self.path, &file) {
                file.items[index] = prev;
                return Err(err);
            }
            view(&file)
        };
        applog::info("watchlist", format!("已更新自选 {code}"));
        Ok(result)
    }

    pub fn remove(&self, code: &str) -> Result<WatchlistView, String> {
        let code = clean_code(code)?;
        let result = {
            let mut file = self.lock()?;
            let Some(index) = file.items.iter().position(|row| row.code == code) else {
                return Err("不在自选池中".into());
            };
            let removed = file.items.remove(index);
            if let Err(err) = save_file(&self.path, &file) {
                file.items.insert(index, removed);
                return Err(err);
            }
            view(&file)
        };
        applog::info("watchlist", format!("已移出自选 {code}"));
        Ok(result)
    }

    pub fn batch_add(&self, inputs: Vec<AddWatchInput>) -> Result<BatchAddResult, String> {
        if inputs.is_empty() {
            return Err("没有待导入的股票".into());
        }
        if inputs.len() > MAX_BATCH {
            return Err(format!("单次最多批量导入 {MAX_BATCH} 只股票"));
        }
        let mut added = 0usize;
        let mut skipped = Vec::new();
        let result = {
            let mut file = self.lock()?;
            let prev = file.items.clone();
            let mut existing: std::collections::HashSet<String> =
                file.items.iter().map(|row| row.code.clone()).collect();
            let mut inserted = Vec::new();
            for input in inputs {
                let raw_code = input.code.trim().to_string();
                match build_new(input) {
                    Ok(item) => {
                        if file.items.len() + inserted.len() >= MAX_ITEMS {
                            skipped.push(format!("{}: 已达上限", item.code));
                            continue;
                        }
                        if !existing.insert(item.code.clone()) {
                            skipped.push(format!("{}: 已在自选池", item.code));
                            continue;
                        }
                        inserted.push(item);
                    }
                    Err(err) => {
                        skipped.push(format!("{raw_code}: {err}"));
                    }
                }
            }
            if !inserted.is_empty() {
                added = inserted.len();
                for item in inserted.into_iter().rev() {
                    file.items.insert(0, item);
                }
                if let Err(err) = save_file(&self.path, &file) {
                    file.items = prev;
                    return Err(err);
                }
            }
            view(&file)
        };
        if added > 0 {
            applog::info("watchlist", format!("批量加入自选 {added} 只"));
        }
        Ok(BatchAddResult {
            view: result,
            added,
            skipped,
        })
    }

    pub fn batch_remove(&self, codes: &[String]) -> Result<WatchlistView, String> {
        const MAX_BATCH_MUTATE: usize = 500;
        if codes.is_empty() {
            return Err("请至少选择一只股票".into());
        }
        if codes.len() > MAX_BATCH_MUTATE {
            return Err(format!("单次最多批量移除 {MAX_BATCH_MUTATE} 只股票"));
        }
        let mut target = std::collections::HashSet::with_capacity(codes.len());
        for raw in codes {
            target.insert(clean_code(raw)?);
        }
        let result = {
            let mut file = self.lock()?;
            let prev = file.items.clone();
            file.items.retain(|row| !target.contains(&row.code));
            if file.items.len() != prev.len() {
                if let Err(err) = save_file(&self.path, &file) {
                    file.items = prev;
                    return Err(err);
                }
            }
            view(&file)
        };
        applog::info("watchlist", format!("批量移出自选 {} 只", target.len()));
        Ok(result)
    }

    pub fn batch_update_group(&self, codes: &[String], group: &str) -> Result<WatchlistView, String> {
        const MAX_BATCH_MUTATE: usize = 500;
        if codes.is_empty() {
            return Err("请至少选择一只股票".into());
        }
        if codes.len() > MAX_BATCH_MUTATE {
            return Err(format!("单次最多批量修改 {MAX_BATCH_MUTATE} 只股票"));
        }
        let mut target = std::collections::HashSet::with_capacity(codes.len());
        for raw in codes {
            target.insert(clean_code(raw)?);
        }
        let next_group = clean_group(group);
        let now = now_stamp();
        let result = {
            let mut file = self.lock()?;
            let prev = file.items.clone();
            let mut changed = false;
            for row in &mut file.items {
                if target.contains(&row.code) {
                    row.group = next_group.clone();
                    row.updated_at = now.clone();
                    changed = true;
                }
            }
            if changed {
                if let Err(err) = save_file(&self.path, &file) {
                    file.items = prev;
                    return Err(err);
                }
            }
            view(&file)
        };
        applog::info(
            "watchlist",
            format!("批量设置自选分组 {} 只 → {}", target.len(), if next_group.is_empty() { "未分组" } else { &next_group }),
        );
        Ok(result)
    }

    pub fn quote_targets(&self, requested: &[String]) -> Result<Vec<String>, String> {
        let file = self.lock()?;
        let stored: Vec<String> = file.items.iter().map(|item| item.code.clone()).collect();
        normalize_quote_codes(requested, &stored)
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, WatchlistFile>, String> {
        Ok(self.inner.lock().unwrap_or_else(|err| err.into_inner()))
    }
}

pub fn normalize_quote_codes(requested: &[String], stored: &[String]) -> Result<Vec<String>, String> {
    if requested.is_empty() {
        return Ok(stored.iter().take(MAX_ITEMS).cloned().collect());
    }
    if requested.len() > 50 {
        return Err("一次最多查询 50 只股票".into());
    }
    let mut codes = Vec::new();
    for code in requested {
        codes.push(clean_code(code)?);
    }
    codes.sort();
    codes.dedup();
    Ok(codes)
}

fn view(file: &WatchlistFile) -> WatchlistView {
    WatchlistView {
        count: file.items.len(),
        items: file.items.clone(),
    }
}

fn build_new(input: AddWatchInput) -> Result<WatchItem, String> {
    let now = now_stamp();
    let added_date = if input.added_date.trim().is_empty() {
        today_string()
    } else {
        input.added_date.clone()
    };
    let target_price = clean_optional_price(input.target_price, "目标价")?;
    let stop_price = clean_optional_price(input.stop_price, "止损价")?;
    validate_price_alerts(target_price, stop_price)?;
    Ok(WatchItem {
        code: clean_code(&input.code)?,
        name: clean_name(&input.name)?,
        industry: clean_industry(&input.industry),
        added_date: clean_date(&added_date)?,
        added_price: clean_price(input.added_price)?,
        reason: clean_reason(&input.reason)?,
        source: clean_source(&input.source)?,
        group: clean_group(&input.group),
        target_price,
        stop_price,
        created_at: now.clone(),
        updated_at: now,
    })
}

fn clean_group(value: &str) -> String {
    value
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(20)
        .collect()
}

fn clean_optional_price(value: Option<f64>, label: &str) -> Result<Option<f64>, String> {
    let Some(price) = value else {
        return Ok(None);
    };
    if !price.is_finite() || !(PRICE_MIN..=PRICE_MAX).contains(&price) {
        return Err(format!("{label}需为 0.01 到 100000 之间的数字"));
    }
    Ok(Some((price * 10_000.0).round() / 10_000.0))
}

fn validate_price_alerts(target: Option<f64>, stop: Option<f64>) -> Result<(), String> {
    if let (Some(t), Some(s)) = (target, stop) {
        if s >= t {
            return Err("止损价需低于目标价".into());
        }
    }
    Ok(())
}

fn clean_code(value: &str) -> Result<String, String> {
    let code = value.trim().to_string();
    if code.len() != 6 || !code.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("股票代码需为 6 位数字".into());
    }
    if quotes::quote_secid(&code).is_none() {
        return Err("暂不支持该股票代码".into());
    }
    Ok(code)
}

fn clean_name(value: &str) -> Result<String, String> {
    let name = value.trim();
    let len = name.chars().count();
    if len == 0 {
        return Err("请填写股票简称".into());
    }
    if len > 32 {
        return Err("股票简称不能超过 32 字".into());
    }
    if name.chars().any(|ch| ch.is_control()) {
        return Err("股票简称包含无效字符".into());
    }
    Ok(name.to_string())
}

fn clean_industry(value: &str) -> String {
    value
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(40)
        .collect()
}

fn clean_reason(value: &str) -> Result<String, String> {
    let reason = value.trim();
    let len = reason.chars().count();
    if len == 0 {
        return Err("请填写自选原因".into());
    }
    if len > 200 {
        return Err("自选原因不能超过 200 字".into());
    }
    if reason.chars().any(|ch| ch.is_control() && ch != '\n' && ch != '\t') {
        return Err("自选原因包含无效字符".into());
    }
    Ok(reason.to_string())
}

fn clean_source(value: &str) -> Result<String, String> {
    match value.trim() {
        "" | "manual" => Ok("manual".into()),
        "lxsz" | "zt" | "jjzt" => Ok(value.trim().to_string()),
        _ => Err("未知来源".into()),
    }
}

fn clean_date(value: &str) -> Result<String, String> {
    let text = value.trim();
    let date = NaiveDate::parse_from_str(text, "%Y-%m-%d").map_err(|_| "自选日期无效".to_string())?;
    let earliest = NaiveDate::from_ymd_opt(1990, 1, 1).expect("1990-01-01");
    if date < earliest {
        return Err("自选日期过早".into());
    }
    let latest = today().max(shanghai_today());
    if date > latest {
        return Err("自选日期不能晚于今天".into());
    }
    Ok(date.format("%Y-%m-%d").to_string())
}

fn clean_price(value: Option<f64>) -> Result<f64, String> {
    let Some(price) = value else {
        return Err("请填写自选价格".into());
    };
    if !price.is_finite() || !(PRICE_MIN..=PRICE_MAX).contains(&price) {
        return Err("自选价格需为 0.01 到 100000 之间的数字".into());
    }
    Ok((price * 10_000.0).round() / 10_000.0)
}

fn today() -> NaiveDate {
    chrono::Local::now().date_naive()
}

fn today_string() -> String {
    shanghai_today().format("%Y-%m-%d").to_string()
}

fn now_stamp() -> String {
    chrono::Local::now()
        .format("%Y-%m-%dT%H:%M:%S%.3f%:z")
        .to_string()
}

fn load_file(path: &Path) -> WatchlistFile {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return WatchlistFile::default(),
        Err(err) if err.kind() == std::io::ErrorKind::InvalidData => {
            backup_corrupt(path);
            return WatchlistFile::default();
        }
        Err(err) => {
            applog::warn("watchlist", format!("读取自选池文件失败: {err}"));
            return WatchlistFile::default();
        }
    };
    if raw.trim().is_empty() {
        return WatchlistFile::default();
    }
    let parsed = serde_json::from_str::<serde_json::Value>(&raw);
    let Ok(value) = parsed else {
        backup_corrupt(path);
        return WatchlistFile::default();
    };
    let Some(rows) = value.get("items").and_then(|item| item.as_array()) else {
        backup_corrupt(path);
        return WatchlistFile::default();
    };
    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for row in rows {
        if items.len() >= MAX_ITEMS {
            break;
        }
        let Ok(mut item) = serde_json::from_value::<WatchItem>(row.clone()) else {
            continue;
        };
        let Ok(code) = clean_code(&item.code) else {
            continue;
        };
        let Ok(name) = clean_name(&item.name) else {
            continue;
        };
        let Ok(reason) = clean_reason(&item.reason) else {
            continue;
        };
        let Ok(price) = clean_price(Some(item.added_price)) else {
            continue;
        };
        if !seen.insert(code.clone()) {
            continue;
        }
        item.code = code;
        item.name = name;
        item.industry = clean_industry(&item.industry);
        item.reason = reason;
        item.added_price = price;
        item.group = clean_group(&item.group);
        item.target_price = item
            .target_price
            .and_then(|v| clean_optional_price(Some(v), "目标价").ok().flatten());
        item.stop_price = item
            .stop_price
            .and_then(|v| clean_optional_price(Some(v), "止损价").ok().flatten());
        if validate_price_alerts(item.target_price, item.stop_price).is_err() {
            item.stop_price = None;
        }
        item.added_date = clean_date(&item.added_date).unwrap_or_else(|_| today_string());
        item.source = clean_source(&item.source).unwrap_or_else(|_| "manual".into());
        items.push(item);
    }
    WatchlistFile { items }
}

fn backup_corrupt(path: &Path) {
    let bak = path.with_extension("json.bak");
    let _ = fsutil::replace_file(path, &bak);
    applog::warn("watchlist", "自选池文件无法读取，已保留备份并重新开始");
}

fn save_file(path: &Path, file: &WatchlistFile) -> Result<(), String> {
    let raw = serde_json::to_string_pretty(file).map_err(|err| format!("无法序列化自选池: {err}"))?;
    fsutil::write_atomic(path, format!("{raw}\n")).map_err(|err| format!("无法保存自选池: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn test_store() -> WatchlistStore {
        static N: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "gp-watch-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        WatchlistStore::open(dir.join("watchlist.json"))
    }

    fn sample() -> AddWatchInput {
        AddWatchInput {
            code: "600519".into(),
            name: " 贵州茅台 ".into(),
            industry: "白酒".into(),
            added_date: "2024-01-02".into(),
            added_price: Some(1688.5),
            reason: " 趋势跟随 ".into(),
            source: "lxsz".into(),
            group: String::new(),
            target_price: None,
            stop_price: None,
        }
    }

    #[test]
    fn add_update_remove_roundtrip() {
        let store = test_store();
        let added = store.add(sample()).unwrap();
        assert_eq!(added.count, 1);
        assert_eq!(added.items[0].code, "600519");
        assert_eq!(added.items[0].name, "贵州茅台");
        assert_eq!(added.items[0].added_date, "2024-01-02");
        assert!((added.items[0].added_price - 1688.5).abs() < 1e-9);
        assert_eq!(added.items[0].reason, "趋势跟随");
        assert_eq!(added.items[0].source, "lxsz");

        let err = store.add(sample()).unwrap_err();
        assert_eq!(err, "已在自选池中");
        assert_eq!(store.list().unwrap().count, 1);

        std::thread::sleep(std::time::Duration::from_millis(20));
        let created = added.items[0].created_at.clone();
        let updated = store
            .update(UpdateWatchInput {
                code: "600519".into(),
                name: None,
                industry: None,
                added_date: Some("2024-02-03".into()),
                added_price: Some(1700.0),
                reason: Some("回封确认".into()),
                group: Some("核心龙头".into()),
                target_price: Some(Some(1950.0)),
                stop_price: Some(Some(1580.0)),
            })
            .unwrap();
        assert_eq!(updated.items[0].created_at, created);
        assert_eq!(updated.items[0].added_date, "2024-02-03");
        assert_eq!(updated.items[0].reason, "回封确认");
        assert_eq!(updated.items[0].group, "核心龙头");
        assert_eq!(updated.items[0].target_price, Some(1950.0));
        assert_eq!(updated.items[0].stop_price, Some(1580.0));
        assert!((updated.items[0].added_price - 1700.0).abs() < 1e-9);
        assert_ne!(updated.items[0].updated_at, created);

        let reopened = WatchlistStore::open(store.path.clone());
        assert_eq!(reopened.list().unwrap().items[0].reason, "回封确认");
        assert_eq!(store.remove("600519").unwrap().count, 0);
        assert_eq!(store.remove("600519").unwrap_err(), "不在自选池中");
    }

    #[test]
    fn rejects_invalid_records_and_keeps_file() {
        let store = test_store();
        store.add(sample()).unwrap();
        let bad_code = store.add(AddWatchInput {
            code: "111111".into(),
            ..sample()
        });
        assert_eq!(bad_code.unwrap_err(), "暂不支持该股票代码");
        let bad_reason = store.add(AddWatchInput {
            code: "000001".into(),
            name: "平安银行".into(),
            reason: "  ".into(),
            source: "manual".into(),
            ..sample()
        });
        assert_eq!(bad_reason.unwrap_err(), "请填写自选原因");
        let future = store.add(AddWatchInput {
            code: "300750".into(),
            name: "宁德时代".into(),
            added_date: "2099-01-01".into(),
            ..sample()
        });
        assert_eq!(future.unwrap_err(), "自选日期不能晚于今天");
        assert_eq!(store.list().unwrap().count, 1);
        assert!(normalize_quote_codes(&["600519".into(), "000001".into()], &[]).unwrap().len() == 2);
        assert!(normalize_quote_codes(&vec!["600519".into(); 51], &[]).is_err());
    }

    #[test]
    fn corrupt_file_is_backed_up() {
        let store = test_store();
        fs::write(&store.path, "{").unwrap();
        let reopened = WatchlistStore::open(store.path.clone());
        assert_eq!(reopened.list().unwrap().count, 0);
        assert!(store.path.with_extension("json.bak").is_file());
        assert!(!store.path.is_file());
    }

    #[test]
    fn drops_invalid_items_but_keeps_valid_ones() {
        let store = test_store();
        let raw = r#"{"items":[
            {"code":"600519","name":"贵州茅台","industry":"白酒","addedDate":"2024-01-02","addedPrice":1.0,"reason":"观察","source":"manual","createdAt":"2024-01-02T00:00:00.000+08:00","updatedAt":"2024-01-02T00:00:00.000+08:00"},
            {"code":"bad"},
            {"code":"600519","name":"重复","industry":"","addedDate":"2024-01-03","addedPrice":2.0,"reason":"重复","source":"manual","createdAt":"2024-01-03T00:00:00.000+08:00","updatedAt":"2024-01-03T00:00:00.000+08:00"}
        ]}"#;
        fs::write(&store.path, raw).unwrap();
        let reopened = WatchlistStore::open(store.path.clone());
        let view = reopened.list().unwrap();
        assert_eq!(view.count, 1);
        assert_eq!(view.items[0].name, "贵州茅台");
    }

    #[test]
    fn price_alerts_validation_and_null_clear() {
        let store = test_store();
        let bad_alerts = store.add(AddWatchInput {
            target_price: Some(1500.0),
            stop_price: Some(1500.0),
            ..sample()
        });
        assert!(bad_alerts.is_err());

        store
            .add(AddWatchInput {
                group: " 核心龙头 ".into(),
                target_price: Some(1800.0),
                stop_price: Some(1500.0),
                ..sample()
            })
            .unwrap();

        // Update with omitted target_price (None) keeps 1800.0, while Some(None) clears stop_price
        let cleared = store
            .update(UpdateWatchInput {
                code: "600519".into(),
                name: None,
                industry: None,
                added_date: None,
                added_price: None,
                reason: None,
                group: None,
                target_price: None,
                stop_price: Some(None),
            })
            .unwrap();
        assert_eq!(cleared.items[0].group, "核心龙头");
        assert_eq!(cleared.items[0].target_price, Some(1800.0));
        assert_eq!(cleared.items[0].stop_price, None);
    }

    #[test]
    fn batch_add_group_and_remove_atomic() {
        let store = test_store();
        store.add(sample()).unwrap();
        let res = store
            .batch_add(vec![
                sample(), // duplicate -> skipped
                AddWatchInput {
                    code: "000001".into(),
                    name: "平安银行".into(),
                    added_price: Some(10.5),
                    group: "低吸观察".into(),
                    ..sample()
                },
                AddWatchInput {
                    code: "111111".into(), // unsupported -> skipped
                    name: "无效".into(),
                    added_price: Some(1.0),
                    ..sample()
                },
                AddWatchInput {
                    code: "300750".into(),
                    name: "宁德时代".into(),
                    added_price: Some(210.0),
                    ..sample()
                },
            ])
            .unwrap();
        assert_eq!(res.added, 2);
        assert_eq!(res.skipped.len(), 2);
        assert!(res.skipped[0].starts_with("600519"));
        assert!(res.skipped[1].starts_with("111111"));
        assert_eq!(res.view.count, 3);

        let grouped = store
            .batch_update_group(&["000001".into(), "300750".into()], "趋势中军")
            .unwrap();
        assert_eq!(
            grouped
                .items
                .iter()
                .filter(|item| item.group == "趋势中军")
                .count(),
            2
        );

        let removed = store
            .batch_remove(&["000001".into(), "600519".into()])
            .unwrap();
        assert_eq!(removed.count, 1);
        assert_eq!(removed.items[0].code, "300750");
    }

    #[test]
    fn sanitizes_corrupt_or_future_added_date_on_load() {
        let store = test_store();
        let raw = r#"{"items":[
            {"code":"600519","name":"贵州茅台","industry":"白酒","addedDate":"not-a-date","addedPrice":1680.0,"reason":"观察","source":"manual","createdAt":"2024-01-02T00:00:00.000+08:00","updatedAt":"2024-01-02T00:00:00.000+08:00"},
            {"code":"000001","name":"平安银行","industry":"银行","addedDate":"2099-12-31","addedPrice":10.5,"reason":"跟踪","source":"manual","createdAt":"2024-01-02T00:00:00.000+08:00","updatedAt":"2024-01-02T00:00:00.000+08:00"}
        ]}"#;
        fs::write(&store.path, raw).unwrap();
        let reopened = WatchlistStore::open(store.path.clone());
        let view = reopened.list().unwrap();
        assert_eq!(view.count, 2);
        let today = today_string();
        assert_eq!(view.items[0].added_date, today);
        assert_eq!(view.items[1].added_date, today);
    }
}
