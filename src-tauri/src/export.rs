//! 把内存快照写成 CSV / JSON / HTML，不再请求外部行情。

use crate::format::format_optional_number;
use crate::fsutil;
use crate::highlight::{self, is_highlight_stock};
use crate::types::{ExportResult, Snapshot, StockRow};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

const BASE_FIELDS: &[&str] = &[
    "序号",
    "股票代码",
    "股票简称",
    "收盘价(元)",
    "最高价(元)",
    "最低价(元)",
    "连涨天数",
    "连续涨跌幅",
    "累计换手率",
    "所属行业",
];

const EXTRA_FIELDS: &[&str] = &[
    "平均涨幅/天",
    "平均换手/天",
    "现价",
    "今日涨跌幅",
    "今开",
    "今高",
    "今低",
    "今日换手率",
    "量比",
    "成交额",
    "行情时间",
    "市盈率",
    "散户指数",
    "散户净额",
    "连板天数",
    "封板资金",
    "首次封板",
    "最后封板",
    "炸板次数",
    "涨停统计",
    "流通市值",
    "总市值",
    "筛选条件",
    "今开涨幅",
    "实体涨幅",
    "昨日连板",
    "昨日封板",
    "近日涨幅",
    "筹码获利盘",
    "筹码集中度",
    "筹码成本",
    "筹码主峰",
    "距高点",
    "MA5乖离",
    "MA20乖离",
    "均线多头",
    "阳阴量比",
    "近5日涨幅",
    "近5日均换手",
    "筹码样本日",
];

const LADDER_TEMPLATE: &str = include_str!("../templates/ladder.html");

pub fn write_snapshot_file(
    snapshot: &Snapshot,
    output_path: &Path,
    fmt: &str,
) -> Result<ExportResult, String> {
    let fmt = fmt.trim().to_ascii_lowercase();
    if !matches!(fmt.as_str(), "csv" | "json" | "html") {
        return Err(format!("不支持的导出格式: {fmt}"));
    }
    if snapshot.rows.is_empty() {
        return Err("没有可导出的榜单，请先刷新".into());
    }
    match fmt.as_str() {
        "csv" => write_csv(&snapshot.rows, output_path)?,
        "json" => {
            let mut text =
                serde_json::to_string_pretty(&snapshot.rows).map_err(|e| e.to_string())?;
            text.push('\n');
            fsutil::write_atomic_fast(output_path, text).map_err(|e| format!("写入失败: {e}"))?;
        }
        _ => {
            let html = generate_html_content(snapshot);
            fsutil::write_atomic_fast(output_path, html).map_err(|e| format!("写入失败: {e}"))?;
        }
    }
    let (selected_path, selected) = save_selected_stocks(&snapshot.rows, output_path)?;
    Ok(ExportResult {
        path: output_path.to_string_lossy().into_owned(),
        selected_path,
        count: snapshot.rows.len(),
        selected,
        format: fmt,
    })
}

fn write_csv(rows: &[StockRow], path: &Path) -> Result<(), String> {
    let mut extra_present = [false; EXTRA_FIELDS.len()];
    let mut remaining = EXTRA_FIELDS.len();
    for row in rows {
        for (idx, extra) in EXTRA_FIELDS.iter().enumerate() {
            if !extra_present[idx] && row.contains_key(*extra) {
                extra_present[idx] = true;
                remaining -= 1;
            }
        }
        if remaining == 0 {
            break;
        }
    }
    let mut fieldnames: Vec<&str> = Vec::with_capacity(BASE_FIELDS.len() + EXTRA_FIELDS.len());
    fieldnames.extend_from_slice(BASE_FIELDS);
    for (idx, extra) in EXTRA_FIELDS.iter().enumerate() {
        if extra_present[idx] && !fieldnames.contains(extra) {
            fieldnames.push(extra);
        }
    }
    let mut out = String::with_capacity(rows.len().saturating_mul(256).max(512));
    out.push('\u{FEFF}');
    for (col_idx, name) in fieldnames.iter().enumerate() {
        if col_idx > 0 {
            out.push(',');
        }
        out.push_str(name);
    }
    out.push('\n');
    for row in rows {
        for (col_idx, key) in fieldnames.iter().enumerate() {
            if col_idx > 0 {
                out.push(',');
            }
            let val = row.get(*key).map(String::as_str).unwrap_or("");
            write_escaped_csv(&mut out, val);
        }
        out.push('\n');
    }
    fsutil::write_atomic_fast(path, out).map_err(|e| format!("写入 CSV 失败: {e}"))
}

fn is_numeric_signed_cell(value: &str) -> bool {
    let trimmed = value.trim_end_matches(['%', '万', '亿']);
    if !trimmed.contains(',') {
        return trimmed.parse::<f64>().is_ok_and(f64::is_finite);
    }
    let mut buf = [0u8; 64];
    let mut len = 0usize;
    for b in trimmed.bytes() {
        if b == b',' {
            continue;
        }
        if len >= buf.len() || !b.is_ascii() {
            return false;
        }
        buf[len] = b;
        len += 1;
    }
    std::str::from_utf8(&buf[..len])
        .ok()
        .and_then(|s| s.parse::<f64>().ok())
        .is_some_and(f64::is_finite)
}

fn write_escaped_csv(out: &mut String, value: &str) {
    let trimmed = value.trim_start();
    let needs_formula_guard = matches!(value.as_bytes().first().copied(), Some(b'\t' | b'\r'))
        || match trimmed.as_bytes().first().copied() {
            Some(b'=' | b'@') => true,
            Some(b'+' | b'-') => !is_numeric_signed_cell(trimmed),
            _ => false,
        };
    let needs_quotes = value.contains(['"', ',', '\n', '\r']);
    if needs_quotes {
        out.push('"');
    }
    if needs_formula_guard {
        out.push('\'');
    }
    if needs_quotes && value.contains('"') {
        for ch in value.chars() {
            if ch == '"' {
                out.push_str("\"\"");
            } else {
                out.push(ch);
            }
        }
    } else {
        out.push_str(value);
    }
    if needs_quotes {
        out.push('"');
    }
}

#[cfg(test)]
fn escape_csv(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 4);
    write_escaped_csv(&mut out, value);
    out
}

fn save_selected_stocks(rows: &[StockRow], output_path: &Path) -> Result<(String, u32), String> {
    let mut selected: BTreeMap<&str, String> = BTreeMap::new();
    for row in rows {
        if !is_highlight_stock(row) {
            continue;
        }
        let code = row.get("股票代码").map(|s| s.trim()).unwrap_or("");
        if code.is_empty() {
            continue;
        }
        selected.entry(code).or_insert_with(|| {
            let name = row.get("股票简称").map(|s| s.trim()).unwrap_or("");
            if name.is_empty() {
                code.to_string()
            } else {
                format!("{code} {name}")
            }
        });
    }
    let list: Vec<String> = selected.into_values().collect();
    let count = list.len() as u32;
    let selected_path = output_path.with_file_name(format!(
        "{}_selected.txt",
        output_path.file_stem().and_then(|s| s.to_str()).unwrap_or("out")
    ));
    let mut text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    text.push('\n');
    fsutil::write_atomic_fast(&selected_path, text)
        .map_err(|e| format!("写入精选列表失败: {e}"))?;
    Ok((selected_path.to_string_lossy().into_owned(), count))
}

fn safe_inline_json(value: &impl serde::Serialize, fallback: &str) -> String {
    let raw = serde_json::to_string(value).unwrap_or_else(|_| fallback.into());
    if !raw.contains(['&', '<', '>', '\u{2028}', '\u{2029}']) {
        return raw;
    }
    let mut out = String::with_capacity(raw.len() + 64);
    let mut last = 0usize;
    for (idx, ch) in raw.char_indices() {
        let esc = match ch {
            '&' => "\\u0026",
            '<' => "\\u003c",
            '>' => "\\u003e",
            '\u{2028}' => "\\u2028",
            '\u{2029}' => "\\u2029",
            _ => continue,
        };
        out.push_str(&raw[last..idx]);
        out.push_str(esc);
        last = idx + ch.len_utf8();
    }
    out.push_str(&raw[last..]);
    out
}

fn generate_html_content(snapshot: &Snapshot) -> String {
    let data_json = safe_inline_json(&snapshot.rows, "[]");
    let industries_json = safe_inline_json(&snapshot.industries, "[]");
    let refresh_time = snapshot
        .updated_at
        .clone()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if snapshot.rows.is_empty() {
                "尚未刷新".into()
            } else {
                crate::format::now_stamp()
            }
        });
    let quote_at = snapshot.quote_at.clone().unwrap_or_else(|| "--".into());
    let total = snapshot.count.to_string();
    let max_days = snapshot.max_days.to_string();
    let escaped_refresh = html_escape::encode_double_quoted_attribute(&refresh_time);
    let escaped_quote = html_escape::encode_double_quoted_attribute(&quote_at);
    let hl_retail = format_optional_number(Some(highlight::RETAIL_MAX));
    let hl_turn = format_optional_number(Some(highlight::TODAY_TURNOVER_MAX));
    let hl_avg = format_optional_number(Some(highlight::AVG_PCT_MIN));

    static TOKEN_RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = TOKEN_RE.get_or_init(|| {
        regex::Regex::new(
            r"__(?:TOTAL|MAX_DAYS|UPDATED_AT|GENERATED_AT|QUOTE_AT|DATA_JSON|INDUSTRIES_JSON|RETAIL_MIN|RETAIL_MAX|HL_RETAIL_MAX|HL_TODAY_TURN_MAX|HL_AVG_PCT_MIN)__",
        )
        .expect("template token regex")
    });
    // 单遍替换，避免股票名称等 JSON 内容里包含占位符被二次展开。
    re.replace_all(LADDER_TEMPLATE, |caps: &regex::Captures<'_>| {
        match caps.get(0).map(|m| m.as_str()).unwrap_or("") {
            "__TOTAL__" => total.as_str(),
            "__MAX_DAYS__" => max_days.as_str(),
            "__UPDATED_AT__" | "__GENERATED_AT__" => escaped_refresh.as_ref(),
            "__QUOTE_AT__" => escaped_quote.as_ref(),
            "__DATA_JSON__" => data_json.as_str(),
            "__INDUSTRIES_JSON__" => industries_json.as_str(),
            "__RETAIL_MIN__" | "__RETAIL_MAX__" => "",
            "__HL_RETAIL_MAX__" => hl_retail.as_str(),
            "__HL_TODAY_TURN_MAX__" => hl_turn.as_str(),
            "__HL_AVG_PCT_MIN__" => hl_avg.as_str(),
            _ => "",
        }
    })
    .into_owned()
}

/// 前端本地生成的 `.xlsx` 导出字节上限（4 MB）。
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub const MAX_XLSX_EXPORT_BYTES: usize = 4_000_000;

/// 将 Android 等平台通过 JSON 数组传入的 IPC 字节体解码为 `Vec<u8>`，先校验长度上限再分配。
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn decode_json_bytes(values: &[serde_json::Value], max_len: usize) -> Result<Vec<u8>, String> {
    if values.len() > max_len {
        return Err("不是有效的 Excel 文件".into());
    }
    let mut out = Vec::with_capacity(values.len());
    for v in values {
        let Some(byte) = v.as_u64().and_then(|n| u8::try_from(n).ok()) else {
            return Err("导出内容无效".into());
        };
        out.push(byte);
    }
    Ok(out)
}

/// 把前端本地生成的 xlsx 写入用户选择的路径，或移动端应用导出目录。
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn write_xlsx_export(base: &Path, path: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.len() < 4 || bytes.len() > MAX_XLSX_EXPORT_BYTES || &bytes[..4] != b"PK\x03\x04" {
        return Err("不是有效的 Excel 文件".into());
    }
    let dest = join_export_path(base, path)?;
    let name = dest
        .file_name()
        .and_then(|item| item.to_str())
        .unwrap_or("");
    if !name.to_ascii_lowercase().ends_with(".xlsx") {
        return Err("只能保存 .xlsx 文件".into());
    }
    fsutil::write_atomic_fast(&dest, bytes).map_err(|err| format!("写入 Excel 失败: {err}"))?;
    Ok(dest)
}

/// 解码前端在二进制 IPC 请求头 `x-export-path` 中传入的 `encodeURIComponent` UTF-8 路径。
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn percent_decode_utf8(input: &str) -> Result<String, String> {
    let raw = input.as_bytes();
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'%' {
            if i + 2 >= raw.len() {
                return Err("导出路径编码无效".into());
            }
            let hi = hex_value(raw[i + 1])?;
            let lo = hex_value(raw[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(raw[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "导出路径不是有效的 UTF-8".into())
}

#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
fn hex_value(byte: u8) -> Result<u8, String> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err("导出路径编码无效".into()),
    }
}

fn is_windows_reserved_stem(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_uppercase();
    matches!(
        stem.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// 绝对路径原样使用；相对路径只取文件名并放到 `base`（应用文档目录）。
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn ensure_export_ext(dest: &Path, format: &str) -> PathBuf {
    let expected = match format.trim().to_ascii_lowercase().as_str() {
        "csv" => "csv",
        "json" => "json",
        _ => "html",
    };
    let ext = dest
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    if ext.as_deref() == Some(expected) {
        dest.to_path_buf()
    } else {
        dest.with_extension(expected)
    }
}

pub fn join_export_path(base: &Path, path: &str) -> Result<PathBuf, String> {
    let raw = path.trim();
    if raw.is_empty() || raw.chars().any(|ch| ch.is_control()) {
        return Err("导出路径为空".into());
    }
    let p = PathBuf::from(raw);
    if p.is_absolute() {
        if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
            return Err("导出路径不能包含上级目录跳转".into());
        }
        return Ok(p);
    }
    safe_web_export_path(base, raw)
}

/// Web/移动端严格沙箱：无论客户端传什么路径，都只允许写出到 `base` 下的单层安全文件名。
#[cfg_attr(not(any(feature = "web", feature = "desktop")), allow(dead_code))]
pub fn safe_web_export_path(base: &Path, path: &str) -> Result<PathBuf, String> {
    let raw = path.trim();
    if raw.is_empty() || raw.chars().any(|ch| ch.is_control()) {
        return Err("导出路径为空".into());
    }
    let name = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.starts_with('.')
        || name.ends_with('.')
        || name.ends_with(' ')
        || name.len() > 120
        || name.contains([':', '*', '?', '"', '<', '>', '|'])
        || is_windows_reserved_stem(name)
    {
        return Err("导出文件名不合法".into());
    }
    let candidate = Path::new(name);
    let mut comps = candidate.components();
    if !matches!(comps.next(), Some(std::path::Component::Normal(_))) || comps.next().is_some() {
        return Err("导出文件名不合法".into());
    }
    Ok(base.join(name))
}

/// 写入前端生成的文本导出文件（JSON 备份 / CSV / HTML / TXT），限制扩展名与最大体积。
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub fn write_text_export(
    base: &Path,
    path: &str,
    content: &str,
    sandboxed: bool,
) -> Result<PathBuf, String> {
    const MAX_TEXT_EXPORT_BYTES: usize = 20 * 1024 * 1024;
    if content.len() > MAX_TEXT_EXPORT_BYTES {
        return Err("导出内容超过 20MB 安全上限".into());
    }
    let dest = if sandboxed {
        safe_web_export_path(base, path)?
    } else {
        join_export_path(base, path)?
    };
    let ext = dest
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "json" | "csv" | "html" | "txt") {
        return Err("仅允许导出 .json / .csv / .html / .txt 文件".into());
    }
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|e| format!("无法创建导出目录: {e}"))?;
        }
    }
    fsutil::write_atomic(&dest, content.as_bytes()).map_err(|e| format!("写入导出文件失败: {e}"))?;
    Ok(dest)
}

#[cfg_attr(not(feature = "web"), allow(dead_code))]
pub fn prune_exports_dir(base: &Path, max_files: usize) {
    let Ok(entries) = fs::read_dir(base) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
            Some((modified, e.path()))
        })
        .collect();
    if files.len() <= max_files {
        return;
    }
    files.sort_by_key(|(ts, _)| *ts);
    let remove_count = files.len().saturating_sub(max_files);
    for (_, path) in files.into_iter().take(remove_count) {
        let _ = fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn exports_keep_volume_ratio_and_selected_stocks() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gp-export-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let mut row = StockRow::new();
        row.insert("股票代码".into(), "000001".into());
        row.insert("股票简称".into(), "平安银行".into());
        row.insert("连涨天数".into(), "3".into());
        row.insert("散户指数".into(), "-6.20%".into());
        row.insert("今日换手率".into(), "4.50%".into());
        row.insert("量比".into(), "1.25".into());
        row.insert("平均涨幅/天".into(), "3.00%".into());
        let snap = snapshot::build_snapshot(vec![row], Some("2026-09-11 12:00:00".into()));
        let out = dir.join("out.json");
        let result = write_snapshot_file(&snap, &out, "json").unwrap();
        assert_eq!(result.count, 1);
        assert_eq!(result.selected, 1);
        let text = fs::read_to_string(&out).unwrap();
        assert!(text.contains("000001"));
        assert!(Path::new(&result.selected_path).is_file());
        let json_rows: Vec<StockRow> = serde_json::from_str(&text).unwrap();
        assert_eq!(json_rows[0]["量比"], "1.25");
        let csv_path = dir.join("out.csv");
        write_snapshot_file(&snap, &csv_path, "csv").unwrap();
        let csv = fs::read_to_string(csv_path).unwrap();
        let mut lines = csv.trim_start_matches('\u{FEFF}').lines();
        let ratio_column = lines.next().unwrap().split(',').position(|field| field == "量比").unwrap();
        assert_eq!(lines.next().unwrap().split(',').nth(ratio_column), Some("1.25"));
        let html_path = dir.join("out.html");
        write_snapshot_file(&snap, &html_path, "html").unwrap();
        let html = fs::read_to_string(html_path).unwrap();
        assert!(html.contains("\"量比\":\"1.25\""));
        assert!(!html.contains("__DATA_JSON__"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn relative_export_stays_under_base() {
        let base = PathBuf::from("/tmp/gp-docs");
        let dest = join_export_path(&base, "lxsz_rankings_20260101_120000.html").unwrap();
        assert_eq!(dest, base.join("lxsz_rankings_20260101_120000.html"));
        let sneak = join_export_path(&base, "../evil.html").unwrap();
        assert_eq!(sneak, base.join("evil.html"));
        assert!(join_export_path(&base, "").is_err());
        let abs = join_export_path(&base, "/tmp/out.html").unwrap();
        assert_eq!(abs, PathBuf::from("/tmp/out.html"));
    }

    #[test]
    fn xlsx_export_keeps_only_a_workbook_under_the_export_dir() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("gp-xlsx-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let bytes = b"PK\x03\x04watch".to_vec();
        let saved = write_xlsx_export(&dir, "../gp-ladder_watch_20261123.xlsx", &bytes).unwrap();
        assert_eq!(saved, dir.join("gp-ladder_watch_20261123.xlsx"));
        assert_eq!(fs::read(&saved).unwrap(), bytes);
        assert!(write_xlsx_export(&dir, "notes.txt", &bytes).is_err());
        assert!(write_xlsx_export(&dir, "empty.xlsx", b"nope").is_err());
        assert_eq!(
            percent_decode_utf8("/tmp/%E8%87%AA%E9%80%89%202026.xlsx").unwrap(),
            "/tmp/自选 2026.xlsx"
        );
        assert!(percent_decode_utf8("%zz").is_err());
        // Android postMessage IPC JSON 字节数组解码校验
        let json_vals = vec![
            serde_json::json!(0x50),
            serde_json::json!(0x4b),
            serde_json::json!(0x03),
            serde_json::json!(0x04),
        ];
        assert_eq!(decode_json_bytes(&json_vals, MAX_XLSX_EXPORT_BYTES).unwrap(), b"PK\x03\x04");
        assert!(decode_json_bytes(&[serde_json::json!(256)], MAX_XLSX_EXPORT_BYTES).is_err());
        assert!(decode_json_bytes(&[serde_json::json!(-1)], MAX_XLSX_EXPORT_BYTES).is_err());
        assert!(decode_json_bytes(&json_vals, 2).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn safe_web_export_path_sandboxes_to_base_dir() {
        let base = PathBuf::from("/tmp/gp-web-exports");
        assert_eq!(
            safe_web_export_path(&base, "/etc/passwd").unwrap(),
            base.join("passwd")
        );
        assert_eq!(
            safe_web_export_path(&base, "../evil.html").unwrap(),
            base.join("evil.html")
        );
        assert_eq!(
            safe_web_export_path(&base, r"sub\dir\out.csv").unwrap(),
            base.join("out.csv")
        );
        assert!(safe_web_export_path(&base, "").is_err());
        assert!(safe_web_export_path(&base, ".hidden").is_err());
        assert!(safe_web_export_path(&base, "..").is_err());
        assert!(safe_web_export_path(&base, "bad\0name.csv").is_err());
        assert!(safe_web_export_path(&base, "C:evil.json").is_err());
        assert!(safe_web_export_path(&base, "CON.csv").is_err());
        assert!(safe_web_export_path(&base, "a.csv:ads").is_err());
        assert!(safe_web_export_path(&base, &format!("{}.csv", "a".repeat(125))).is_err());
    }

    #[test]
    fn html_export_escapes_script_breakout_and_csv_escapes_cr() {
        let mut row = StockRow::new();
        row.insert("股票代码".into(), "000001".into());
        row.insert(
            "股票简称".into(),
            "测试</script><script>alert(1)</script>__DATA_JSON__".into(),
        );
        let snap = snapshot::build_snapshot(vec![row], Some("2026-09-11\" onclick=\"x".into()));
        let html = generate_html_content(&snap);
        assert!(html.contains(r"\u003c/script\u003e\u003cscript\u003ealert(1)\u003c/script\u003e"));
        assert!(!html.contains("</script><script>alert(1)</script>"));
        assert!(!html.contains("\" onclick=\"x"));
        assert!(html.contains("&quot; onclick=&quot;x"));
        assert!(!html.contains("startRefresh"));
        assert!(EXTRA_FIELDS.contains(&"总市值"));
        assert!(EXTRA_FIELDS.contains(&"筛选条件"));
        assert_eq!(escape_csv("line1\rline2"), "\"line1\rline2\"");
        assert_eq!(escape_csv("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
        assert_eq!(escape_csv("  =SUM(A1)"), "'  =SUM(A1)");
        assert_eq!(escape_csv("+1+1"), "'+1+1");
        assert_eq!(escape_csv(" +1+1"), "' +1+1");
        assert_eq!(escape_csv("@SUM(A1)"), "'@SUM(A1)");
        assert_eq!(escape_csv("-6.20%"), "-6.20%");
        assert_eq!(escape_csv("-12.3"), "-12.3");

        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("gp-txt-exp-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let ok_path = write_text_export(&dir, "../backup.json", "{\"ok\":true}", true).unwrap();
        assert_eq!(ok_path, dir.join("backup.json"));
        assert_eq!(fs::read_to_string(&ok_path).unwrap(), "{\"ok\":true}");
        assert!(write_text_export(&dir, "evil.exe", "bad", true).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
