//! 原子写文件：先写唯一临时文件（`create_new` + `sync_data`）再替换目标，避免中途崩溃损坏配置/快照并兼容 Windows 覆盖。

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn unique_temp_path(path: &Path) -> PathBuf {
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let stem: String = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("file")
        .chars()
        .take(40)
        .collect();
    path.with_file_name(format!(".{stem}.{pid}.{seq}.tmp"))
}

pub fn replace_file(tmp: &Path, dest: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        fs::rename(tmp, dest)
    }
    #[cfg(not(unix))]
    {
        // Windows 上 fs::rename 底层调用 MoveFileExW(MOVEFILE_REPLACE_EXISTING) 本身即支持覆盖。
        // 切勿先 remove_file(dest) 再重命名，否则杀软锁文件或中途崩溃会导致原配置/自选永久丢失；
        // 对瞬时共享锁做短退避重试即可。
        let mut last_err = None;
        for attempt in 0..6u64 {
            match fs::rename(tmp, dest) {
                Ok(()) => return Ok(()),
                Err(err) => {
                    let retryable = err.kind() == std::io::ErrorKind::PermissionDenied
                        || matches!(err.raw_os_error(), Some(5 | 32 | 33));
                    last_err = Some(err);
                    if !retryable || attempt == 5 {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(20 * (attempt + 1)));
                }
            }
        }
        Err(last_err.unwrap_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::Other, "replace_file failed")
        }))
    }
}

pub fn write_atomic(path: &Path, content: impl AsRef<[u8]>) -> std::io::Result<()> {
    write_atomic_inner(path, content.as_ref(), None, true)
}

/// 可再生缓存与导出文件的原子写：保留临时文件 + 原子重命名语义，省去每次 fsync 磁盘阻塞。
pub fn write_atomic_fast(path: &Path, content: impl AsRef<[u8]>) -> std::io::Result<()> {
    write_atomic_inner(path, content.as_ref(), None, false)
}

pub fn write_atomic_mode(
    path: &Path,
    content: impl AsRef<[u8]>,
    unix_mode: Option<u32>,
) -> std::io::Result<()> {
    write_atomic_inner(path, content.as_ref(), unix_mode, true)
}

fn write_atomic_inner(
    path: &Path,
    content: &[u8],
    #[cfg_attr(not(unix), allow(unused_variables))] unix_mode: Option<u32>,
    sync_data: bool,
) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let tmp = unique_temp_path(path);
    let write_res = (|| -> std::io::Result<()> {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        if let Some(mode) = unix_mode {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(mode);
        }
        let mut file = opts.open(&tmp)?;
        file.write_all(content)?;
        if sync_data {
            file.sync_data()?;
        }
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    if let Err(err) = replace_file(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_atomic_creates_and_overwrites_cleanly() {
        let dir = std::env::temp_dir().join(format!("gp-fsutil-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let file = dir.join("nested").join("data.json");
        write_atomic(&file, b"first").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"first");
        write_atomic(&file, b"second").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"second");
        let leftovers: Vec<_> = fs::read_dir(file.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
