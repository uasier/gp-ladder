//! SQLite WAL 存储引擎：替代分散的 YYYY-MM-DD.json 文件，实现原子写入、并发读写和按股票代码毫秒级索引查询。

use crate::applog;
use crate::market_db::{bar_str_pool, intern_bar_str_in, is_iso_date, DayFile, StoredBar};
use crate::stock_character::{KlineBar, StockKlineView};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

const DB_FILE_NAME: &str = "market.sqlite";
const SCHEMA_VERSION: i32 = 2;
const MAX_POOLED_PATHS: usize = 4;
const MAX_CONNS_PER_PATH: usize = 2;

static DB_WRITE_GEN: AtomicU64 = AtomicU64::new(1);

/// 单调递增的行情库写入代次，供 Web 历史快照缓存与 ETag 在数据回填/清理后自动失效。
#[cfg_attr(not(feature = "web"), allow(dead_code))]
pub(crate) fn db_write_generation() -> u64 {
    DB_WRITE_GEN.load(Ordering::Acquire)
}

fn bump_db_write_generation() {
    DB_WRITE_GEN.fetch_add(1, Ordering::AcqRel);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileIdentity {
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
    #[cfg(not(unix))]
    created_ns: Option<u128>,
}

fn file_identity(path: &Path) -> Option<FileIdentity> {
    let meta = fs::metadata(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some(FileIdentity {
            dev: meta.dev(),
            ino: meta.ino(),
        })
    }
    #[cfg(not(unix))]
    {
        let created_ns = meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos());
        Some(FileIdentity { created_ns })
    }
}

struct PooledConn {
    conn: Connection,
    identity: FileIdentity,
}

fn conn_pool() -> &'static Mutex<HashMap<PathBuf, Vec<PooledConn>>> {
    static POOL: OnceLock<Mutex<HashMap<PathBuf, Vec<PooledConn>>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn canonical_dir_key(dir: &Path) -> PathBuf {
    fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
}

fn checkout_pooled_conn(dir_key: &Path, path: &Path) -> Option<PooledConn> {
    let expected = file_identity(path)?;
    let mut pool = conn_pool().lock().unwrap_or_else(|e| e.into_inner());
    let list = pool.get_mut(dir_key)?;
    while let Some(item) = list.pop() {
        if item.identity == expected {
            return Some(item);
        }
    }
    None
}

fn checkin_pooled_conn(
    dir_key: PathBuf,
    path: &Path,
    conn: Connection,
    expected_identity: FileIdentity,
) {
    // 仅当文件仍指向打开时的同一 inode/创建时间时归还连接；若期间数据库文件被替换或删除则直接丢弃连接。
    if file_identity(path) != Some(expected_identity) {
        return;
    }
    let mut pool = conn_pool().lock().unwrap_or_else(|e| e.into_inner());
    if !pool.contains_key(&dir_key) && pool.len() >= MAX_POOLED_PATHS {
        if let Some(evict) = pool.keys().next().cloned() {
            pool.remove(&evict);
        }
    }
    let list = pool.entry(dir_key).or_default();
    if list.len() < MAX_CONNS_PER_PATH {
        list.push(PooledConn {
            conn,
            identity: expected_identity,
        });
    }
}

struct CheckedOutConn {
    dir_key: PathBuf,
    path: PathBuf,
    identity: Option<FileIdentity>,
    conn: Option<Connection>,
}

impl CheckedOutConn {
    fn as_ref(&self) -> &Connection {
        self.conn.as_ref().expect("connection active")
    }

    fn as_mut(&mut self) -> &mut Connection {
        self.conn.as_mut().expect("connection active")
    }
}

impl Drop for CheckedOutConn {
    fn drop(&mut self) {
        if let (Some(conn), Some(identity)) = (self.conn.take(), self.identity) {
            checkin_pooled_conn(std::mem::take(&mut self.dir_key), &self.path, conn, identity);
        }
    }
}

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

fn configure_connection(conn: &Connection) -> Result<(), String> {
    // 必须先设置 busy_timeout，避免 WAL 模式切换/并发读在锁竞争时立刻抛出 SQLITE_BUSY；
    // synchronous = NORMAL 属于连接级设置，每个连接都必须生效。
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA synchronous = NORMAL;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -16000;",
    )
    .map_err(|err| format!("初始化 SQLite 连接参数失败: {err}"))
}

fn schema_version(conn: &Connection) -> i32 {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap_or(0)
}

fn open_connection(dir: &Path) -> Result<CheckedOutConn, String> {
    fs::create_dir_all(dir).map_err(|err| format!("无法创建行情库目录: {err}"))?;
    let dir_key = canonical_dir_key(dir);
    let path = db_path(dir);
    if let Some(pooled) = checkout_pooled_conn(&dir_key, &path) {
        return Ok(CheckedOutConn {
            dir_key,
            path,
            identity: Some(pooled.identity),
            conn: Some(pooled.conn),
        });
    }
    let conn = Connection::open(&path).map_err(|err| format!("无法打开行情库 SQLite: {err}"))?;
    configure_connection(&conn)?;
    if schema_version(&conn) < SCHEMA_VERSION {
        let _guard = db_write_lock().lock().unwrap_or_else(|e| e.into_inner());
        if schema_version(&conn) < SCHEMA_VERSION {
            conn.execute_batch("PRAGMA journal_mode = WAL;")
                .map_err(|err| format!("启用 SQLite WAL 失败: {err}"))?;
            init_schema(&conn)?;
        }
    }
    let identity = file_identity(&path);
    Ok(CheckedOutConn {
        dir_key,
        path,
        identity,
        conn: Some(conn),
    })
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

         UPDATE trade_days
         SET source = 'eastmoney-val'
         WHERE source = 'eastmoney-partial'
           AND (SELECT COUNT(*) FROM daily_bars WHERE daily_bars.trade_date = trade_days.trade_date) >= 3000;

         PRAGMA user_version = 2;",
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

    let mut pooled = open_connection_locked(dir)?;
    let conn = pooled.as_mut();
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
        bump_db_write_generation();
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
            bar.code.as_ref(),
            bar.name.as_ref(),
            bar.industry.as_ref(),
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
    let mut pooled = open_connection_locked(dir)?;
    let tx = pooled
        .as_mut()
        .transaction()
        .map_err(|err| format!("开启日线写入事务失败: {err}"))?;
    write_day_in_tx(&tx, day)?;
    tx.commit()
        .map_err(|err| format!("提交日线写入事务失败: {err}"))?;
    bump_db_write_generation();
    Ok(())
}

fn open_connection_locked(dir: &Path) -> Result<CheckedOutConn, String> {
    fs::create_dir_all(dir).map_err(|err| format!("无法创建行情库目录: {err}"))?;
    let dir_key = canonical_dir_key(dir);
    let path = db_path(dir);
    if let Some(pooled) = checkout_pooled_conn(&dir_key, &path) {
        return Ok(CheckedOutConn {
            dir_key,
            path,
            identity: Some(pooled.identity),
            conn: Some(pooled.conn),
        });
    }
    let conn = Connection::open(&path).map_err(|err| format!("无法打开行情库 SQLite: {err}"))?;
    configure_connection(&conn)?;
    if schema_version(&conn) < SCHEMA_VERSION {
        conn.execute_batch("PRAGMA journal_mode = WAL;")
            .map_err(|err| format!("启用 SQLite WAL 失败: {err}"))?;
        init_schema(&conn)?;
    }
    let identity = file_identity(&path);
    Ok(CheckedOutConn {
        dir_key,
        path,
        identity,
        conn: Some(conn),
    })
}

fn get_str_ref<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<&'a str> {
    row.get_ref(idx)?.as_str().map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, Box::new(e))
    })
}

fn load_day_with_conn(conn: &Connection, date: &str) -> Option<DayFile> {
    let source: Option<String> = match conn
        .query_row(
            "SELECT source FROM trade_days WHERE trade_date = ?1",
            params![date],
            |row| row.get(0),
        )
        .optional()
    {
        Ok(val) => val,
        Err(err) => {
            applog::warn("market_db", format!("查询交易日 {date} 元信息失败: {err}"));
            return None;
        }
    };
    let source = source?;
    let mut stmt = match conn.prepare_cached(
        "SELECT code, name, industry, open, close, high, low, prev_close, volume, change_pct, turnover
         FROM daily_bars
         WHERE trade_date = ?1
         ORDER BY code ASC",
    ) {
        Ok(s) => s,
        Err(err) => {
            applog::warn("market_db", format!("准备读取 {date} 日线语句失败: {err}"));
            return None;
        }
    };
    let mut pool = bar_str_pool().lock().unwrap_or_else(|e| e.into_inner());
    let rows_iter = match stmt.query_map(params![date], |row| {
        Ok(StoredBar {
            code: intern_bar_str_in(&mut pool, get_str_ref(row, 0)?),
            name: intern_bar_str_in(&mut pool, get_str_ref(row, 1)?),
            industry: intern_bar_str_in(&mut pool, get_str_ref(row, 2)?),
            open: row.get(3)?,
            close: row.get(4)?,
            high: row.get(5)?,
            low: row.get(6)?,
            prev_close: row.get(7)?,
            volume: row.get(8)?,
            change_pct: row.get(9)?,
            turnover: row.get(10)?,
        })
    }) {
        Ok(iter) => iter,
        Err(err) => {
            applog::warn("market_db", format!("读取 {date} 日线失败: {err}"));
            return None;
        }
    };
    let mut rows = Vec::with_capacity(5400);
    for bar in rows_iter.flatten() {
        rows.push(bar);
    }
    drop(pool);
    if rows.is_empty() {
        return None;
    }
    Some(DayFile {
        date: date.to_string(),
        source,
        rows,
    })
}

#[cfg(test)]
pub(crate) fn load_day(dir: &Path, date: &str) -> Option<DayFile> {
    if !dir.is_dir() {
        return None;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return None;
    }
    let conn = match open_connection(dir) {
        Ok(c) => c,
        Err(err) => {
            applog::warn("market_db", err);
            return None;
        }
    };
    load_day_with_conn(conn.as_ref(), date)
}

/// 复用连接池批量读取多日行情，在单次 DEFERRED 只读快照事务内命中热页与语句缓存，避免多日读撕裂。
pub(crate) fn load_days_batch(dir: &Path, dates: &[String]) -> Vec<DayFile> {
    if !dir.is_dir() || dates.is_empty() {
        return Vec::new();
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return Vec::new();
    }
    let mut conn = match open_connection(dir) {
        Ok(c) => c,
        Err(err) => {
            applog::warn("market_db", err);
            return Vec::new();
        }
    };
    let mut out = Vec::with_capacity(dates.len());
    if let Ok(tx) = conn
        .as_mut()
        .transaction_with_behavior(TransactionBehavior::Deferred)
    {
        for date in dates {
            if let Some(day) = load_day_with_conn(&tx, date) {
                out.push(day);
            }
        }
        let _ = tx.finish();
        return out;
    }
    for date in dates {
        if let Some(day) = load_day_with_conn(conn.as_ref(), date) {
            out.push(day);
        }
    }
    out
}

/// 单次查询全部已存交易日及其来源标记。
pub(crate) fn stored_day_sources(dir: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    if !dir.is_dir() {
        return map;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return map;
    }
    let conn = match open_connection(dir) {
        Ok(c) => c,
        Err(err) => {
            applog::warn("market_db", err);
            return map;
        }
    };
    let Ok(mut stmt) = conn.as_ref().prepare_cached("SELECT trade_date, source FROM trade_days") else {
        return map;
    };
    if let Ok(rows) = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))) {
        for (date, source) in rows.flatten() {
            if is_iso_date(&date) {
                map.insert(date, source);
            }
        }
    }
    map
}

pub(crate) fn stored_dates(dir: &Path) -> HashSet<String> {
    stored_day_sources(dir).into_keys().collect()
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
    let Ok(mut stmt) = conn.as_ref().prepare_cached("SELECT trade_date FROM holidays") else {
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
    let conn = open_connection_locked(dir)?;
    conn.as_ref()
        .execute(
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
    // O(1) 索引最小值快速检查：没有过期交易日或休市日时直接跳过写事务与全表扫描。
    {
        let conn = open_connection(dir)?;
        let min_day: Option<String> = conn
            .as_ref()
            .query_row("SELECT MIN(trade_date) FROM trade_days", [], |row| row.get(0))
            .optional()
            .ok()
            .flatten();
        let min_hol: Option<String> = conn
            .as_ref()
            .query_row("SELECT MIN(trade_date) FROM holidays", [], |row| row.get(0))
            .optional()
            .ok()
            .flatten();
        let has_old_day = min_day.as_deref().is_some_and(|d| d < cutoff);
        let has_old_hol = min_hol.as_deref().is_some_and(|d| d < cutoff);
        if !has_old_day && !has_old_hol {
            return Ok(0);
        }
    }
    let _guard = db_write_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut pooled = open_connection_locked(dir)?;
    let tx = pooled
        .as_mut()
        .transaction()
        .map_err(|err| format!("开启过期行情清理事务失败: {err}"))?;
    tx.execute("DELETE FROM daily_bars WHERE trade_date < ?1", params![cutoff])
        .map_err(|err| format!("清理过期日线明细失败: {err}"))?;
    let removed = tx
        .execute("DELETE FROM trade_days WHERE trade_date < ?1", params![cutoff])
        .map_err(|err| format!("清理过期交易日索引失败: {err}"))?;
    tx.execute("DELETE FROM holidays WHERE trade_date < ?1", params![cutoff])
        .map_err(|err| format!("清理过期休市日失败: {err}"))?;
    tx.commit()
        .map_err(|err| format!("提交过期行情清理事务失败: {err}"))?;
    if removed > 0 {
        bump_db_write_generation();
    }
    let _ = pooled.as_ref().execute_batch("PRAGMA optimize;");
    Ok(removed)
}

/// 通过 `(code, trade_date)` 复合索引直接提取单只股票最近 N 根本地日线（< 1ms），同时返回原始昨收供前复权校准。
pub(crate) fn query_stock_kline_with_prev(
    dir: &Path,
    code: &str,
    limit: usize,
) -> Option<(StockKlineView, Vec<Option<f64>>)> {
    if !dir.is_dir() {
        return None;
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return None;
    }
    let conn = open_connection(dir).ok()?;
    let take = limit.clamp(10, 260) as i64;
    let mut stmt = conn
        .as_ref()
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
    let mut prev_closes = Vec::with_capacity(collected.len());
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
        prev_closes.push(prev_close);
        bars.push(KlineBar {
            date,
            open,
            high,
            low,
            close,
            // SQLite daily_bars.volume 存的是股数，在线日 K 统一为手（100 股 = 1 手）
            volume: volume
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v / 100.0)
                .unwrap_or(0.0),
            change_pct,
            turnover,
        });
    }
    // 历史日线多半不含成交量，仅最新实时日有值时会渲染出 44 根零柱 + 1 根尖峰；有效量不足半数时清零让前端切到换手率副图。
    let pos_vol_count = bars.iter().filter(|b| b.volume > 0.0).count();
    if pos_vol_count * 2 < bars.len() {
        for bar in &mut bars {
            bar.volume = 0.0;
        }
    }

    Some((
        StockKlineView {
            code: code.to_string(),
            name,
            source: "本地行情库日线".into(),
            bars,
        },
        prev_closes,
    ))
}

pub(crate) type CodesHistoryMap = HashMap<String, Vec<(String, StoredBar)>>;

/// 通过 `(code, trade_date)` 索引在单次 DEFERRED 只读快照事务中查询指定股票池的历史日线与交易日历，
/// 避免并发写入导致日历与明细撕裂，同时省去全市场 25 万行扫描。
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
    let mut conn = open_connection(dir).ok()?;
    let tx = conn
        .as_mut()
        .transaction_with_behavior(TransactionBehavior::Deferred)
        .ok()?;

    let calendar: Vec<String> = {
        let mut cal_stmt = tx
            .prepare_cached(
                "SELECT trade_date FROM trade_days WHERE trade_date >= ?1 ORDER BY trade_date ASC",
            )
            .ok()?;
        let res = cal_stmt
            .query_map(params![min_date], |row| row.get::<_, String>(0))
            .ok()?
            .filter_map(Result::ok)
            .collect();
        res
    };

    let by_code = {
        let mut bar_stmt = tx
            .prepare_cached(
                "SELECT trade_date, code, name, industry, open, close, high, low, prev_close, volume, change_pct, turnover
                 FROM daily_bars
                 WHERE code = ?1 AND trade_date >= ?2
                 ORDER BY trade_date ASC",
            )
            .ok()?;

        let mut pool = bar_str_pool().lock().unwrap_or_else(|e| e.into_inner());
        let mut map: HashMap<String, Vec<(String, StoredBar)>> = HashMap::with_capacity(codes.len());
        for &code in codes {
            let Ok(rows) = bar_stmt.query_map(params![code, min_date], |row| {
                let date: String = row.get(0)?;
                let bar = StoredBar {
                    code: intern_bar_str_in(&mut pool, get_str_ref(row, 1)?),
                    name: intern_bar_str_in(&mut pool, get_str_ref(row, 2)?),
                    industry: intern_bar_str_in(&mut pool, get_str_ref(row, 3)?),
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
                map.insert(code.to_string(), list);
            }
        }
        map
    };
    let _ = tx.finish();
    Some((calendar, by_code))
}

/// 快速提取最近 2 个已落盘交易日的全市场股票代码并集（< 3ms），供单通道 `ulist.np/get` 增量刷新使用。
pub(crate) fn latest_universe_codes(dir: &Path) -> Vec<String> {
    if !dir.is_dir() {
        return Vec::new();
    }
    let _ = ensure_migrated(dir);
    if !db_exists(dir) {
        return Vec::new();
    }
    let Ok(conn) = open_connection(dir) else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn.as_ref().prepare_cached(
        "SELECT DISTINCT code
         FROM daily_bars
         WHERE trade_date IN (
             SELECT trade_date FROM trade_days ORDER BY trade_date DESC LIMIT 2
         )
         ORDER BY code ASC",
    ) else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return Vec::new();
    };
    rows.filter_map(Result::ok).collect()
}
