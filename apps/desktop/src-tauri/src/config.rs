//! The desktop app's own settings: where NEXORA runs and how the window behaves.
//!
//! Stored as JSON in the app's config folder (e.g. ~/.config/app.nexora.desktop/connection.json).
//! It holds addresses and switches only: no passwords, keys or session cookies (the sign-in cookie
//! lives in the web view's own storage, like in a browser).

use std::{fs, io, path::Path};

use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// A server (VPS) that runs around the clock.
    Vps,
    /// This computer: runs only while it is on and awake.
    Local,
}

pub const DEFAULT_LOCAL_URL: &str = "http://127.0.0.1:4000";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopConfig {
    pub active: Option<Mode>,
    pub vps_url: String,
    pub local_url: String,
    pub close_to_tray: bool,
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self { active: None, vps_url: String::new(), local_url: DEFAULT_LOCAL_URL.into(), close_to_tray: false }
    }
}

pub fn is_loopback(host: &str) -> bool {
    let h = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") || h == "::1" {
        return true;
    }
    let parts: Vec<&str> = h.split('.').collect();
    parts.len() == 4 && parts[0] == "127" && parts.iter().all(|p| !p.is_empty() && p.len() <= 3 && p.chars().all(|c| c.is_ascii_digit()))
}

/// Checks an address and reduces it to its origin, with the same rules as the connection screen
/// (apps/web/src/lib/serverUrl.ts): a server must use https; local mode is this computer only.
pub fn normalize(mode: Mode, raw: &str) -> Result<Url, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("Enter an address.".into());
    }
    let with_scheme = if text.contains("://") { text.to_string() } else { format!("{}://{text}", if mode == Mode::Vps { "https" } else { "http" }) };
    let u = Url::parse(&with_scheme).map_err(|_| "That doesn’t look like a web address.".to_string())?;
    if !u.username().is_empty() || u.password().is_some() {
        return Err("Leave the user name and password out of the address.".into());
    }
    let host = u.host_str().ok_or("That doesn’t look like a web address.")?.to_string();
    match mode {
        Mode::Vps => {
            if u.scheme() != "https" {
                return Err("Your server must use https:// so your sign-in and data are encrypted.".into());
            }
            if is_loopback(&host) {
                return Err("That is this computer’s own address. Choose “This computer” for it.".into());
            }
        }
        Mode::Local => {
            if u.scheme() != "http" && u.scheme() != "https" {
                return Err("Use an http:// address.".into());
            }
            if !is_loopback(&host) {
                return Err("Local mode only connects to this computer (127.0.0.1 or localhost).".into());
            }
        }
    }
    Url::parse(&format!("{}/", u.origin().ascii_serialization())).map_err(|e| e.to_string())
}

/// For checking an address before it is saved: a server address or this computer's.
pub fn normalize_any(raw: &str) -> Result<Url, String> {
    normalize(Mode::Vps, raw).or_else(|vps_err| normalize(Mode::Local, raw).map_err(|_| vps_err))
}

impl DesktopConfig {
    /// The same settings with every address checked and reduced to its origin.
    pub fn validated(&self) -> Result<Self, String> {
        let clean = |mode: Mode, raw: &str| -> Result<String, String> {
            if raw.trim().is_empty() {
                return Ok(String::new());
            }
            Ok(normalize(mode, raw)?.as_str().trim_end_matches('/').to_string())
        };
        let next = Self {
            active: self.active,
            vps_url: clean(Mode::Vps, &self.vps_url)?,
            local_url: clean(Mode::Local, &self.local_url)?,
            close_to_tray: self.close_to_tray,
        };
        if next.active.is_some() && next.active_url().is_none() {
            return Err("Enter the address first.".into());
        }
        Ok(next)
    }

    pub fn active_url(&self) -> Option<Url> {
        let mode = self.active?;
        let raw = match mode {
            Mode::Vps => &self.vps_url,
            Mode::Local => &self.local_url,
        };
        if raw.is_empty() {
            return None;
        }
        normalize(mode, raw).ok()
    }
}

/// Reads the settings; a missing or damaged file gives the defaults (the connection screen).
pub fn load(path: &Path) -> DesktopConfig {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<DesktopConfig>(&s).ok())
        .and_then(|c| c.validated().ok())
        .unwrap_or_default()
}

/// Writes the settings atomically, readable by this user only.
pub fn save(path: &Path, config: &DesktopConfig) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(config).map_err(io::Error::other)?)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn server_addresses_need_https_and_become_origins() {
        assert_eq!(normalize(Mode::Vps, " https://nexora.example.com/orders/ ").unwrap().as_str(), "https://nexora.example.com/");
        assert_eq!(normalize(Mode::Vps, "nexora.example.com").unwrap().as_str(), "https://nexora.example.com/");
        assert!(normalize(Mode::Vps, "http://nexora.example.com").unwrap_err().contains("https"));
        assert!(normalize(Mode::Vps, "https://127.0.0.1").unwrap_err().contains("This computer"));
        assert!(normalize(Mode::Vps, "https://me:pw@nexora.example.com").is_err());
        assert!(normalize(Mode::Vps, "").is_err());
    }

    #[test]
    fn local_mode_is_this_computer_only() {
        assert_eq!(normalize(Mode::Local, "127.0.0.1:4000").unwrap().as_str(), "http://127.0.0.1:4000/");
        assert_eq!(normalize(Mode::Local, "http://localhost:4000/x").unwrap().as_str(), "http://localhost:4000/");
        assert_eq!(normalize(Mode::Local, "http://[::1]:4000").unwrap().as_str(), "http://[::1]:4000/");
        assert!(normalize(Mode::Local, "http://192.168.1.20:4000").is_err());
        assert!(normalize(Mode::Local, "http://127.0.0.1.evil.example").is_err());
        assert!(normalize(Mode::Local, "file:///etc/passwd").is_err());
        assert!(normalize_any("http://example.com").is_err());
        assert!(normalize_any("http://127.0.0.1:4000").is_ok());
    }

    #[test]
    fn validated_settings_keep_only_clean_addresses() {
        let c = DesktopConfig { active: Some(Mode::Vps), vps_url: "nexora.example.com/".into(), local_url: "".into(), close_to_tray: true };
        let v = c.validated().unwrap();
        assert_eq!(v.vps_url, "https://nexora.example.com");
        assert_eq!(v.active_url().unwrap().as_str(), "https://nexora.example.com/");
        let bad = DesktopConfig { active: Some(Mode::Local), local_url: "".into(), ..DesktopConfig::default() };
        assert!(bad.validated().is_err());
        let evil = DesktopConfig { vps_url: "http://plain.example.com".into(), ..DesktopConfig::default() };
        assert!(evil.validated().is_err());
    }

    #[test]
    fn saves_and_loads_and_survives_a_damaged_file() {
        let dir = std::env::temp_dir().join(format!("nexora-desktop-test-{}", std::process::id()));
        let path = dir.join("connection.json");
        let c = DesktopConfig { active: Some(Mode::Local), local_url: "http://127.0.0.1:4100".into(), ..DesktopConfig::default() };
        save(&path, &c).unwrap();
        assert_eq!(load(&path), c);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::write(&path, "{ not json").unwrap();
        assert_eq!(load(&path), DesktopConfig::default());
        fs::write(&path, r#"{"active":"vps","vpsUrl":"http://plain.example.com"}"#).unwrap();
        assert_eq!(load(&path), DesktopConfig::default());
        fs::remove_dir_all(&dir).unwrap();
    }
}
