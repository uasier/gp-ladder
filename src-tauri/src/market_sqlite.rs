//! SQLite WAL 存储引擎：替代分散的 YYYY-MM-DD.json 文件，实现原子写入、并发读写和按股票代码毫秒级索引查询。

use crate::applog;
use crate::market_db::{is_iso_date, DayFile, StoredBar};
use crate::stock_character::{KlineBar, StockKlineView};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const DB_FILE_NAME: &str = "market.sqlite";
const SCHEMA_VERSION: i32 = 1;

fn db_write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn migrated_dirs() -> &'static Mutex<HashSet<PathBuf>> {
    static DIRS: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    DIRS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn db_path(dir: &Path) -> PathBuf {
    dir.join(DB_FILE_NAME)
}

pub(crate) fn db_exists(dir: &Path) -> bool {
    db_path(dir).is_file()
}

/// 返回 SQLite 主文件与 WAL 文件的轻量变更戳，用于进程内缓存一致性检查。
pub(crate) fn file_stamp(dir: &Path) -> Option<(u64, u64, u64, u64)> {
    let main_meta = fs::metadata(db_path(dir)).ok()?;
    let main_len = main_meta.len();
    let main_mtime = main_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let wal_path = dir.join(format!("{DB_FILE_NAME}-wal"));
    let (wal_len, wal_mtime) = fs::metadata(&wal_path)
        .ok()
        .map(|m| {
            let mt = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as u64)
                .unwrap_or(0);
            (m.len(), mt)
        })
        .unwrap_or((0, 0));
    Some((main_len, main_mtime, wal_len, wal_mtime))
}

fn open_connection(dir: &Path) -> Result<Connection, String> {
    fs::create_dir_all(dir).map_err(|err| format!("无法创建行情库目录: {err}"))?;
    let path = db_path(dir);
    let conn = Connection::open(&path).map_err(|err| format!("无法打开行情库 SQLite: {err}"))?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;",
    )
    .map_err(|err| format!("初始化 SQLite 参数失败: {err}"))?;
    init_schema(&conn)?;
    Ok(conn)
}

fn init_schema(conn: &Connection) -> Result<(), String> {
    let version: i32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap_or(0);
    if version >= SCHEMA_VERSION {
        return Ok(());
    }
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS trade_days (
             trade_date TEXT PRIMARY KEY,
             source     TEXT NOT NULL
         ) WITHOUT ROWID;

         CREATE TABLE IF NOT EXISTS daily_bars (
             trade_date TEXT NOT NULL,
             code       TEXT NOT NULL,
             name       TEXT NOT NULL,
             industry   TEXT NOT NULL,
             open       REAL,
             close      REAL NOT NULL,
             high       REAL,
             low        REAL,
             prev_close REAL,
             volume     REAL,
             change_pct REAL,
             turnover   REAL,
             PRIMARY KEY (trade_date, code)
         ) WITHOUT ROWID;

         CREATE INDEX IF NOT EXISTS idx_bars_code_date
             ON daily_bars (code, trade_date);

         CREATE TABLE IF NOT EXISTS holidays (
             trade_date TEXT PRIMARY KEY
         ) WITHOUT ROWID;

         PRAGMA user_version = 1;",
    )
    .map_err(|err| format!("创建行情库表结构失败: {err}"))?;
    Ok(())
}

#[derive(Deserialize)]
struct LegacyHolidayFile {
    #[serde(default)]
    dates: Vec<String>,
}

/// 若目录下存在旧版 YYYY-MM-DD.json / holidays.json，自动一次性导入到 SQLite 并清理已迁移的旧文件。
pub(crate) fn ensure_migrated(dir: &Path) -> Result<(), String> {
    if !dir.is_dir() {
        return Ok(());
    }
    let key = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    {
        let migrated = migrated_dirs().lock().unwrap_or_else(|e| e.into_inner());
        if migrated.contains(&key) {
            return Ok(());
        }
    }

    let mut legacy_day_files: Vec<(String, PathBuf)> = Vec::new();
    let mut legacy_holiday_file: Option<PathBuf> = None;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name == "holidays.json" {
                legacy_holiday_file = Some(entry.path());
            } else if let Some(date) = name.strip_suffix(".json") {
                if is_iso_date(date) {
                    legacy_day_files.push((date.to_string(), entry.path()));
                }
            }
        }
    }

    if legacy_day_files.is_empty() && legacy_holiday_file.is_none() {
        migrated_dirs()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key);
        return Ok(());
    }

    let _guard = db_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    {
        let migrated = migrated_dirs().lock().unwrap_or_else(|e| e.into_inner());
        if migrated.contains(&key) {
            return Ok(());
        }
    }

    let mut conn = open_connection(dir)?;
    let existing_days: HashSet<String> = {
        let mut stmt = conn
            .prepare("SELECT trade_date FROM trade_days")
            .map_err(|err| format!("查询已有交易日失败: {err}"))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|err| format!("读取已有交易日失败: {err}"))?;
        rows.filter_map(Result::ok).collect()
    };

    let tx = conn
        .transaction()
        .map_err(|err| format!("开启旧行情迁移事务失败: {err}"))?;
    let mut migrated_files: Vec<PathBuf> = Vec::new();
    let mut imported_days = 0usize;

    for (date, path) in &legacy_day_files {
        if existing_days.contains(date) {
            migrated_files.push(path.clone());
            continue;
        }
        let Ok(raw) = fs::read(path) else {
            continue;
        };
        let Ok(day) = serde_json::from_slice::<DayFile>(&raw) else {
            continue;
        };
        if day.date == *date && !day.rows.is_empty() {
            write_day_in_tx(&tx, &day)?;
            imported_days += 1;
        }
        migrated_files.push(path.clone());
    }

    if let Some(hpath) = &legacy_holiday_file {
        if let Ok(raw) = fs::read(hpath) {
            if let Ok(parsed) = serde_json::from_slice::<LegacyHolidayFile>(&raw) {
                let mut stmt = tx
                    .prepare_cached("INSERT OR IGNORE INTO holidays (trade_date) VALUES (?1)")
                    .map_err(|err| format!("准备迁移休市日语句失败: {err}"))?;
                for d in parsed.dates {
                    if is_iso_date(&d) {
                        let _ = stmt.execute(params![d]);
                    }
                }
                migrated_files.push(hpath.clone());
            }
        }
    }

    tx.commit()
        .map_err(|err| format!("提交旧行情迁移事务失败: {err}"))?;

    for path in migrated_files {
        let _ = fs::remove_file(path);
    }
    if imported_days > 0 {
        applog::info(
            "market_db",
            format!("已自动将 {imported_days} 天旧版 JSON 行情迁移至 SQLite WAL"),
        );
    }

    migrated_dirs()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key);
    Ok(())
}

fn write_day_in_tx(tx: &rusqlite::Transaction<'_>, day: &DayFile) -> Result<(), String> {
    tx.execute(
        "INSERT INTO trade_days (trade_date, source) VALUES (?1, ?2)
         ON CONFLICT(trade_date) DO UPDATE SET source = excluded.source",
        params![day.date, day.source],
    )
    .map_err(|err| format!("写入交易日元信息失败: {err}"))?;

    tx.execute("DELETE FROM daily_bars WHERE trade_date = ?1", params![day.date])
        .map_err(|err| format!("清理旧日线记录失败: {err}"))?;

    let mut stmt = tx
        .prepare_cached(
            "INSERT OR REPLACE INTO daily_bars
             (trade_date, code, name, industry, open, close, high, low, prev_close, volume, change_pct, turnover)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        )
        .map_err(|err| format!("准备日线写入语句失败: {err}"))?;

    for bar in &day.rows {
        stmt.execute(params![
            day.date,
            bar.code,
            bar.name,
            bar.industry,
            bar.open,
            bar.close,
            bar.high,
            bar.low,
            bar.prev_close,
            bar.volume,
            bar.change_pct,
            bar.turnover,
        ])
        .map_err(|err| format!("写入日线失败: {err}"))?;
    }
    Ok(())
}

pub(crate) fn save_day(dir: &Path, day: &DayFile) -> Result<(), String> {
    if day.rows.is_empty() {
        return Ok(());
    }
    let _ = ensure_migrated(dir);
    let _guard = db_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut conn = open_connection(dir)?;
    let tx = conn
        .transaction()
        .map_err(|err| format!("开启日线写入事务失败: {err}"))?;
    write_day_in_tx(&tx, day)?;
    tx.commit()
        .map_err(|err| format!("提交日线写入事务失败: {err}"))?;
    Ok(())
}

pub(crate) fn load_day(dir: &Path, date: &str) -> Option<DayFile> {
    if !dir.is_dir() {
        return None;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return None;
    }
    let conn = open_connection(dir).ok()?;
    let source: Option<String> = conn
        .query_row(
            "SELECT source FROM trade_days WHERE trade_date = ?1",
            params![date],
            |row| row.get(0),
        )
        .optional()
        .ok()?;
    let source = source?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT code, name, industry, open, close, high, low, prev_close, volume, change_pct, turnover
             FROM daily_bars
             WHERE trade_date = ?1
             ORDER BY code ASC",
        )
        .ok()?;
    let rows_iter = stmt
        .query_map(params![date], |row| {
            Ok(StoredBar {
                code: row.get(0)?,
                name: row.get(1)?,
                industry: row.get(2)?,
                open: row.get(3)?,
                close: row.get(4)?,
                high: row.get(5)?,
                low: row.get(6)?,
                prev_close: row.get(7)?,
                volume: row.get(8)?,
                change_pct: row.get(9)?,
                turnover: row.get(10)?,
            })
        })
        .ok()?;
    let mut rows = Vec::with_capacity(5400);
    for bar in rows_iter.flatten() {
        rows.push(bar);
    }
    if rows.is_empty() {
        return None;
    }
    Some(DayFile {
        date: date.to_string(),
        source,
        rows,
    })
}

pub(crate) fn day_source(dir: &Path, date: &str) -> Option<String> {
    if !dir.is_dir() {
        return None;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return None;
    }
    let conn = open_connection(dir).ok()?;
    conn.query_row(
        "SELECT source FROM trade_days WHERE trade_date = ?1",
        params![date],
        |row| row.get(0),
    )
    .optional()
    .ok()?
}

pub(crate) fn stored_dates(dir: &Path) -> HashSet<String> {
    let mut dates = HashSet::new();
    if !dir.is_dir() {
        return dates;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return dates;
    }
    let Ok(conn) = open_connection(dir) else {
        return dates;
    };
    let Ok(mut stmt) = conn.prepare("SELECT trade_date FROM trade_days") else {
        return dates;
    };
    if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) {
        for date in rows.flatten() {
            if is_iso_date(&date) {
                dates.insert(date);
            }
        }
    }
    dates
}

pub(crate) fn load_holidays(dir: &Path) -> HashSet<String> {
    let mut dates = HashSet::new();
    if !dir.is_dir() {
        return dates;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return dates;
    }
    let Ok(conn) = open_connection(dir) else {
        return dates;
    };
    let Ok(mut stmt) = conn.prepare("SELECT trade_date FROM holidays") else {
        return dates;
    };
    if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) {
        for date in rows.flatten() {
            if is_iso_date(&date) {
                dates.insert(date);
            }
        }
    }
    dates
}

pub(crate) fn remember_holiday(dir: &Path, date: &str) -> Result<(), String> {
    let _ = ensure_migrated(dir);
    let _guard = db_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let conn = open_connection(dir)?;
    conn.execute(
        "INSERT OR IGNORE INTO holidays (trade_date) VALUES (?1)",
        params![date],
    )
    .map_err(|err| format!("保存休市日失败: {err}"))?;
    Ok(())
}

pub(crate) fn prune_old_days(dir: &Path, cutoff: &str) -> Result<usize, String> {
    if !dir.is_dir() {
        return Ok(0);
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return Ok(0);
    }
    let _guard = db_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut conn = open_connection(dir)?;
    let tx = conn
        .transaction()
        .map_err(|err| format!("开启过期行情清理事务失败: {err}"))?;
    let _ = tx.execute("DELETE FROM daily_bars WHERE trade_date < ?1", params![cutoff]);
    let removed = tx
        .execute("DELETE FROM trade_days WHERE trade_date < ?1", params![cutoff])
        .unwrap_or(0);
    tx.commit()
        .map_err(|err| format!("提交过期行情清理事务失败: {err}"))?;
    Ok(removed)
}

/// 通过 `(code, trade_date)` 复合索引直接提取单只股票最近 N 根本地日线（< 1ms）。
pub(crate) fn query_stock_kline(dir: &Path, code: &str, limit: usize) -> Option<StockKlineView> {
    if !dir.is_dir() {
        return None;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return None;
    }
    let conn = open_connection(dir).ok()?;
    let take = limit.clamp(10, 90) as i64;
    let mut stmt = conn
        .prepare_cached(
            "SELECT trade_date, name, open, high, low, close, prev_close, volume, change_pct, turnover
             FROM daily_bars
             WHERE code = ?1
             ORDER BY trade_date DESC
             LIMIT ?2",
        )
        .ok()?;
    let rows_iter = stmt
        .query_map(params![code, take], |row| {
            let date: String = row.get(0)?;
            let name: String = row.get(1)?;
            let open_raw: Option<f64> = row.get(2)?;
            let high_raw: Option<f64> = row.get(3)?;
            let low_raw: Option<f64> = row.get(4)?;
            let close: f64 = row.get(5)?;
            let prev_close: Option<f64> = row.get(6)?;
            let volume: Option<f64> = row.get(7)?;
            let change_pct: Option<f64> = row.get(8)?;
            let turnover: Option<f64> = row.get(9)?;
            Ok((
                name,
                date,
                open_raw,
                high_raw,
                low_raw,
                close,
                prev_close,
                volume,
                change_pct,
                turnover,
            ))
        })
        .ok()?;

    let mut collected = Vec::new();
    for item in rows_iter.flatten() {
        collected.push(item);
    }
    if collected.is_empty() {
        return None;
    }
    collected.reverse();

    let mut name = String::new();
    let mut bars = Vec::with_capacity(collected.len());
    for (row_name, date, open_raw, high_raw, low_raw, close, prev_close, volume, change_pct, turnover) in
        collected
    {
        if !row_name.trim().is_empty() {
            name = row_name;
        }
        let open = open_raw
            .filter(|v| v.is_finite() && *v > 0.0)
            .or_else(|| prev_close.filter(|v| v.is_finite() && *v > 0.0))
            .unwrap_or(close);
        let high = high_raw
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or_else(|| close.max(open));
        let low = low_raw
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or_else(|| close.min(open));
        bars.push(KlineBar {
            date,
            open,
            high,
            low,
            close,
            volume: volume.filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(0.0),
            change_pct,
            turnover,
        });
    }

    Some(StockKlineView {
        code: code.to_string(),
        name,
        source: "本地行情库日线".into(),
        bars,
    })
}

pub(crate) type CodesHistoryMap = HashMap<String, Vec<(String, StoredBar)>>;

/// 通过 `(code, trade_date)` 索引直接查询指定股票池在回溯窗口内的历史日线与交易日历，避免加载全市场 25 万行。
pub(crate) fn query_codes_history(
    dir: &Path,
    codes: &[&str],
    min_date: &str,
) -> Option<(Vec<String>, CodesHistoryMap)> {
    if !dir.is_dir() || codes.is_empty() {
        return None;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return None;
    }
    let conn = open_connection(dir).ok()?;

    let mut cal_stmt = conn
        .prepare_cached(
            "SELECT trade_date FROM trade_days WHERE trade_date >= ?1 ORDER BY trade_date ASC",
        )
        .ok()?;
    let calendar: Vec<String> = cal_stmt
        .query_map(params![min_date], |row| row.get::<_, String>(0))
        .ok()?
        .filter_map(Result::ok)
        .collect();

    let mut bar_stmt = conn
        .prepare_cached(
            "SELECT trade_date, code, name, industry, open, close, high, low, prev_close, volume, change_pct, turnover
             FROM daily_bars
             WHERE code = ?1 AND trade_date >= ?2
             ORDER BY trade_date ASC",
        )
        .ok()?;

    let mut by_code: HashMap<String, Vec<(String, StoredBar)>> = HashMap::with_capacity(codes.len());
    for &code in codes {
        let Ok(rows) = bar_stmt.query_map(params![code, min_date], |row| {
            let date: String = row.get(0)?;
            let bar = StoredBar {
                code: row.get(1)?,
                name: row.get(2)?,
                industry: row.get(3)?,
                open: row.get(4)?,
                close: row.get(5)?,
                high: row.get(6)?,
                low: row.get(7)?,
                prev_close: row.get(8)?,
                volume: row.get(9)?,
                change_pct: row.get(10)?,
                turnover: row.get(11)?,
            };
            Ok((date, bar))
        }) else {
            continue;
        };
        let list: Vec<(String, StoredBar)> = rows.flatten().collect();
        if !list.is_empty() {
            by_code.insert(code.to_string(), list);
        }
    }
    Some((calendar, by_code))
}
