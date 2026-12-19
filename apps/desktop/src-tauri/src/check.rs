//! "Is NEXORA there?": asks a server's /api/v1/health and explains the answer in plain words.
//! Done here rather than in the page, so no cross-origin request is needed.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use url::Url;

use crate::config::{is_loopback, Mode};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ServerCheck {
    pub ok: bool,
    /// The mode the server reports about itself, when it answered as NEXORA.
    pub mode: Option<Mode>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Health {
    pub ok: bool,
    pub app: Option<String>,
    pub mode: Option<Mode>,
}

fn fail(error: impl Into<String>) -> ServerCheck {
    ServerCheck { ok: false, mode: None, error: Some(error.into()) }
}

/// What a health answer means.
pub fn interpret(status: u16, body: Option<Health>) -> ServerCheck {
    match body {
        Some(h) if h.app.as_deref() == Some("nexora") => {
            if h.ok {
                ServerCheck { ok: true, mode: h.mode, error: None }
            } else {
                ServerCheck {
                    ok: false,
                    mode: h.mode,
                    error: Some("NEXORA answers, but its database doesn’t. It usually recovers by itself within a minute; if not, restart NEXORA.".into()),
                }
            }
        }
        _ if (300..400).contains(&status) => fail("That address sends you somewhere else. Enter the address NEXORA itself uses."),
        _ => fail("Something answers at that address, but it isn’t NEXORA. Check the address."),
    }
}

/// Why a request failed, in words; `detail` is the error with its causes.
pub fn describe_error(url: &Url, detail: &str, timeout: bool, connect: bool) -> String {
    let host = url.host_str().unwrap_or_default();
    let local = is_loopback(host);
    let d = detail.to_ascii_lowercase();
    if timeout {
        return format!("{} took too long to answer. Try again in a moment.", if local { "NEXORA on this computer" } else { host });
    }
    if local && connect {
        return "NEXORA isn’t running on this computer. Start it (see the local setup guide), wait a minute, then try again.".into();
    }
    if d.contains("certificate") || d.contains("tls") || d.contains("handshake") {
        return format!("The secure connection to {host} couldn’t be verified. If you just set up the server, wait a few minutes for its certificate, then try again.");
    }
    if d.contains("dns") || d.contains("failed to lookup") || d.contains("name or service not known") || d.contains("no such host") {
        return format!("{host} can’t be found. Check the address, and that its DNS record points to your server.");
    }
    format!("{host} can’t be reached. Check your internet connection and that the server is running.")
}

pub async fn check_server(url: &Url) -> ServerCheck {
    // The same TLS setup as the updater: rustls with the system's trusted certificates.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // ring, as tauri-plugin-updater installs it (the post-quantum note doesn't matter here).
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let client = match reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!("NEXORA-desktop/", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(c) => c,
        Err(e) => return fail(e.to_string()),
    };
    let Ok(health) = url.join("api/v1/health") else { return fail("That doesn’t look like a web address.") };
    match client.get(health).send().await {
        Err(e) => {
            let mut detail = e.to_string();
            let mut source = std::error::Error::source(&e);
            while let Some(s) = source {
                detail.push_str(": ");
                detail.push_str(&s.to_string());
                source = s.source();
            }
            fail(describe_error(url, &detail, e.is_timeout(), e.is_connect()))
        }
        Ok(res) => {
            let status = res.status().as_u16();
            interpret(status, res.json::<Health>().await.ok())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn h(ok: bool, app: Option<&str>, mode: Option<Mode>) -> Option<Health> {
        Some(Health { ok, app: app.map(String::from), mode })
    }

    #[test]
    fn reads_health_answers() {
        assert_eq!(interpret(200, h(true, Some("nexora"), Some(Mode::Vps))), ServerCheck { ok: true, mode: Some(Mode::Vps), error: None });
        let db = interpret(503, h(false, Some("nexora"), Some(Mode::Local)));
        assert!(!db.ok && db.mode == Some(Mode::Local) && db.error.unwrap().contains("database"));
        assert!(interpret(200, h(true, None, None)).error.unwrap().contains("isn’t NEXORA"));
        assert!(interpret(200, None).error.unwrap().contains("isn’t NEXORA"));
        assert!(interpret(301, None).error.unwrap().contains("somewhere else"));
    }

    #[test]
    fn explains_failures_in_words() {
        let local = Url::parse("http://127.0.0.1:4000/").unwrap();
        let vps = Url::parse("https://nexora.example.com/").unwrap();
        assert!(describe_error(&local, "connection refused", false, true).contains("isn’t running on this computer"));
        assert!(describe_error(&vps, "error trying to connect: dns error: failed to lookup address", false, true).contains("can’t be found"));
        assert!(describe_error(&vps, "invalid peer certificate: UnknownIssuer", false, true).contains("couldn’t be verified"));
        assert!(describe_error(&vps, "operation timed out", true, false).contains("too long"));
        assert!(describe_error(&vps, "connection reset", false, true).contains("can’t be reached"));
    }
}
