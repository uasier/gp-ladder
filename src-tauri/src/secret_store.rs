//! 系统级密钥存储：macOS Keychain / Windows Credential Manager。
//! 仅在桌面端 macOS/Windows 运行时启用；Linux/Android/Web/单元测试下自动降级为 0o600 配置文件。

#[cfg(all(
    feature = "desktop",
    not(test),
    any(target_os = "macos", target_os = "windows")
))]
mod native {
    use keyring::Entry;

    const SERVICE: &str = "com.uasier.gp-ladder";
    const ACCOUNT: &str = "deepseek_api_key";

    fn entry() -> Result<Entry, String> {
        Entry::new(SERVICE, ACCOUNT).map_err(|e| format!("无法访问系统密钥链: {e}"))
    }

    pub fn is_enabled() -> bool {
        true
    }

    pub fn load_api_key() -> Result<Option<String>, String> {
        match entry()?.get_password() {
            Ok(secret) => {
                let trimmed = secret.trim().to_string();
                Ok((!trimmed.is_empty()).then_some(trimmed))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(format!("读取系统密钥链失败: {err}")),
        }
    }

    pub fn store_api_key(key: &str) -> Result<(), String> {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return delete_api_key();
        }
        entry()?
            .set_password(trimmed)
            .map_err(|e| format!("写入系统密钥链失败: {e}"))
    }

    pub fn delete_api_key() -> Result<(), String> {
        match entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(format!("清理系统密钥链失败: {err}")),
        }
    }
}

#[cfg(not(all(
    feature = "desktop",
    not(test),
    any(target_os = "macos", target_os = "windows")
)))]
mod native {
    pub fn is_enabled() -> bool {
        false
    }

    pub fn load_api_key() -> Result<Option<String>, String> {
        Ok(None)
    }

    pub fn store_api_key(_key: &str) -> Result<(), String> {
        Ok(())
    }

    pub fn delete_api_key() -> Result<(), String> {
        Ok(())
    }
}

pub fn is_enabled() -> bool {
    native::is_enabled()
}

pub fn load_api_key() -> Result<Option<String>, String> {
    native::load_api_key()
}

pub fn store_api_key(key: &str) -> Result<(), String> {
    native::store_api_key(key)
}

pub fn delete_api_key() -> Result<(), String> {
    native::delete_api_key()
}
