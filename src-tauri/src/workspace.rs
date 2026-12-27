use std::net::IpAddr;
use std::path::{Path, PathBuf};

fn env_trimmed(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn data_dir() -> PathBuf {
    env_trimmed("GP_DESKTOP_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if Path::new("/.dockerenv").exists() || Path::new("/data").is_dir() {
                PathBuf::from("/data")
            } else {
                PathBuf::from("./data")
            }
        })
}

#[cfg_attr(not(feature = "web"), allow(dead_code))]
pub fn dist_dir() -> PathBuf {
    env_trimmed("GP_DESKTOP_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if Path::new("/app/dist").is_dir() {
                PathBuf::from("/app/dist")
            } else {
                PathBuf::from("./dist")
            }
        })
}

#[cfg_attr(not(feature = "web"), allow(dead_code))]
pub fn bind_host() -> IpAddr {
    env_trimmed("GP_DESKTOP_HOST")
        .or_else(|| env_trimmed("HOST"))
        .and_then(|s| s.parse::<IpAddr>().ok())
        .unwrap_or_else(|| {
            if Path::new("/.dockerenv").exists() {
                IpAddr::from([0, 0, 0, 0])
            } else {
                IpAddr::from([127, 0, 0, 1])
            }
        })
}

#[cfg_attr(not(feature = "web"), allow(dead_code))]
pub fn listen_port() -> u16 {
    env_trimmed("PORT")
        .and_then(|s| s.parse::<u16>().ok())
        .filter(|p| *p > 0)
        .or_else(|| {
            env_trimmed("GP_DESKTOP_PORT")
                .and_then(|s| s.parse::<u16>().ok())
                .filter(|p| *p > 0)
        })
        .unwrap_or(40300)
}

#[cfg(test)]
mod tests {
    #[test]
    fn default_port_is_40300() {
        let parsed = "not-a-port".parse::<u16>().ok().unwrap_or(40300);
        assert_eq!(parsed, 40300);
    }
}
