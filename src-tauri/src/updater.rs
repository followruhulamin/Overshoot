//! In-app updates from GitHub Releases, with Minisign verification and a manual download fallback.

use crate::os;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};

pub const GITHUB_REPO: &str = "followruhulamin/Overshoot";
pub const RELEASES_URL: &str = "https://github.com/followruhulamin/Overshoot/releases";
/// The person who made Overshoot, for the About window.
const AUTHOR_URL: &str = "https://www.ruhulamin.net";
/// On a Mac the newest release counts. The ones for Windows come out apart from it.
const RELEASES_API: &str = if cfg!(windows) {
    "https://api.github.com/repos/followruhulamin/Overshoot/releases?per_page=30"
} else {
    "https://api.github.com/repos/followruhulamin/Overshoot/releases/latest"
};

fn default_true() -> bool {
    true
}

fn default_frequency() -> String {
    "daily".to_string()
}

/// Persisted user preferences for update checks and automatic updates.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct UpdateSettings {
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default = "default_frequency")]
    pub update_check_frequency: String,
    #[serde(default = "default_true")]
    pub auto_update: bool,
    #[serde(default)]
    pub last_update_check: Option<String>,
}

impl Default for UpdateSettings {
    fn default() -> Self {
        Self {
            auto_check_updates: true,
            update_check_frequency: default_frequency(),
            auto_update: true,
            last_update_check: None,
        }
    }
}

/// Holds the latest verified `Update` returned by `tauri-plugin-updater`.
#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

impl PendingUpdate {
    fn lock(&self) -> MutexGuard<'_, Option<Update>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum UpdateCheckResult {
    Available {
        version: String,
        current_version: String,
        body: Option<String>,
        date: Option<String>,
        manual_download_url: String,
        release_url: String,
    },
    GithubOnly {
        version: String,
        current_version: String,
        body: Option<String>,
        date: Option<String>,
        manual_download_url: String,
        release_url: String,
    },
    UpToDate {
        current_version: String,
    },
}

#[derive(Serialize, Clone)]
struct UpdateProgress {
    stage: &'static str,
    downloaded: u64,
    total: Option<u64>,
    percent: Option<u8>,
}

pub fn clean_version(raw: &str) -> String {
    raw.trim().trim_start_matches('v').to_string()
}

pub fn compare_versions(v1: &str, v2: &str) -> Ordering {
    let parse = |raw: &str| -> Vec<u64> {
        raw.trim()
            .trim_start_matches('v')
            .split('-')
            .next()
            .unwrap_or("")
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect()
    };
    let p1 = parse(v1);
    let p2 = parse(v2);
    let len = p1.len().max(p2.len());
    for i in 0..len {
        let a = *p1.get(i).unwrap_or(&0);
        let b = *p2.get(i).unwrap_or(&0);
        match a.cmp(&b) {
            Ordering::Equal => continue,
            other => return other,
        }
    }
    Ordering::Equal
}

/// The file that somebody installs by hand.
fn download_name(version: &str) -> String {
    if cfg!(windows) {
        format!("Overshoot_{version}_x64-setup.exe")
    } else {
        format!("Overshoot_v{version}.zip")
    }
}

pub fn manual_download_url(version: &str) -> String {
    let ver = clean_version(version);
    format!("https://github.com/{GITHUB_REPO}/releases/download/v{ver}/{}", download_name(&ver))
}

pub fn release_url(version: &str) -> String {
    let ver = clean_version(version);
    format!("https://github.com/{GITHUB_REPO}/releases/tag/v{ver}")
}

pub fn is_allowed_url(url: &str) -> bool {
    url == RELEASES_URL || url == AUTHOR_URL || url.starts_with(&format!("https://github.com/{GITHUB_REPO}/"))
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("update-settings.json"))
}

fn load_settings_from(path: &Path) -> UpdateSettings {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn save_settings_to(path: &Path, settings: &UpdateSettings) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    fs::rename(tmp, path)
}

fn fetch_latest_release_json() -> Result<Value, String> {
    let output = os::quiet(os::CURL)
        .args([
            "-fsSL",
            "-H",
            "Accept: application/vnd.github.v3+json",
            "-H",
            "User-Agent: Overshoot",
            "--max-time",
            "10",
            RELEASES_API,
        ])
        .output()
        .map_err(|e| format!("Failed to run curl: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let answer = serde_json::from_slice(&output.stdout).map_err(|e| format!("Invalid GitHub API response: {e}"))?;
    Ok(match answer {
        Value::Array(releases) => newest_with_installer(releases),
        one => one,
    })
}

/// The newest release that has something to install on this computer.
fn newest_with_installer(releases: Vec<Value>) -> Value {
    let version = |release: &Value| clean_version(release["tag_name"].as_str().unwrap_or_default());
    let fits = |release: &Value| {
        let name = download_name(&version(release));
        release["draft"] != true && release["prerelease"] != true && release["assets"].as_array().is_some_and(|assets| assets.iter().any(|asset| asset["name"] == name.as_str()))
    };
    releases.into_iter().filter(fits).max_by(|a, b| compare_versions(&version(a), &version(b))).unwrap_or(Value::Null)
}

#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
pub fn get_update_settings(app: AppHandle) -> UpdateSettings {
    settings_path(&app).map(|path| load_settings_from(&path)).unwrap_or_default()
}

#[tauri::command]
pub fn save_update_settings(settings: UpdateSettings, app: AppHandle) -> Result<UpdateSettings, String> {
    let path = settings_path(&app)?;
    save_settings_to(&path, &settings).map_err(|e| format!("Could not save update settings: {e}"))?;
    Ok(settings)
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle, pending: State<'_, PendingUpdate>) -> Result<UpdateCheckResult, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let updater = app.updater().map_err(|e| format!("Could not initialize updater: {e}"))?;

    // The signed updates are for Macs only. On Windows the list of releases on GitHub tells what is new,
    // and the person downloads the installer.
    let found = if cfg!(windows) { Err("The releases on GitHub could not be read.".to_string()) } else { updater.check().await.map_err(|error| error.to_string()) };

    match found {
        Ok(Some(update)) => {
            let version = clean_version(&update.version);
            let body = update.body.clone();
            let date = update.raw_json.get("pub_date").and_then(|v| v.as_str()).map(String::from);
            *pending.lock() = Some(update);

            // Best-effort native notification.
            let _ = app
                .notification()
                .builder()
                .title("Overshoot Update Available")
                .body(format!("Overshoot v{version} is now available to download and install."))
                .show();

            Ok(UpdateCheckResult::Available {
                manual_download_url: manual_download_url(&version),
                release_url: release_url(&version),
                version,
                current_version,
                body,
                date,
            })
        }
        Ok(None) => {
            *pending.lock() = None;
            Ok(UpdateCheckResult::UpToDate { current_version })
        }
        Err(updater_err) => {
            *pending.lock() = None;

            // Fallback: query the GitHub Releases API to distinguish "no release yet / latest.json missing"
            // from an actual network outage.
            let fallback = tauri::async_runtime::spawn_blocking(fetch_latest_release_json)
                .await
                .map_err(|e| e.to_string())?;

            if let Ok(gh_data) = fallback {
                if let Some(tag_name) = gh_data.get("tag_name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    let version = clean_version(tag_name);
                    if compare_versions(&version, &current_version).is_le() {
                        return Ok(UpdateCheckResult::UpToDate { current_version });
                    }
                    let body = gh_data.get("body").and_then(|v| v.as_str()).map(String::from);
                    let date = gh_data.get("published_at").and_then(|v| v.as_str()).map(String::from);
                    let html_url = gh_data
                        .get("html_url")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                        .unwrap_or_else(|| release_url(&version));
                    return Ok(UpdateCheckResult::GithubOnly {
                        manual_download_url: manual_download_url(&version),
                        release_url: html_url,
                        version,
                        current_version,
                        body,
                        date,
                    });
                }
            }

            Err(format!("Could not reach update server: {updater_err}"))
        }
    }
}

#[tauri::command]
pub async fn install_update(app: AppHandle, pending: State<'_, PendingUpdate>) -> Result<(), String> {
    let update = {
        let taken = pending.lock().take();
        taken
    };

    let update = match update {
        Some(u) => u,
        None => {
            let updater = app.updater().map_err(|e| format!("Could not initialize updater: {e}"))?;
            updater
                .check()
                .await
                .map_err(|e| format!("Could not check for update: {e}"))?
                .ok_or_else(|| "No update is currently available.".to_string())?
        }
    };

    let _ = app.emit(
        "update-progress",
        UpdateProgress {
            stage: "started",
            downloaded: 0,
            total: None,
            percent: Some(0),
        },
    );

    let mut downloaded: u64 = 0;
    let mut total: Option<u64> = None;
    let progress_app = app.clone();
    let finish_app = app.clone();

    let result = update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                if let Some(len) = content_len {
                    total = Some(len);
                }
                let percent = total
                    .filter(|&t| t > 0)
                    .map(|t| (downloaded.saturating_mul(100) / t).min(100) as u8);
                let _ = progress_app.emit(
                    "update-progress",
                    UpdateProgress {
                        stage: "progress",
                        downloaded,
                        total,
                        percent,
                    },
                );
            },
            move || {
                let _ = finish_app.emit(
                    "update-progress",
                    UpdateProgress {
                        stage: "verifying",
                        downloaded: 0,
                        total: None,
                        percent: Some(100),
                    },
                );
            },
        )
        .await;

    if let Err(err) = result {
        *pending.lock() = Some(update);
        return Err(err.to_string());
    }

    let _ = app.emit(
        "update-progress",
        UpdateProgress {
            stage: "restarting",
            downloaded: 0,
            total: None,
            percent: Some(100),
        },
    );
    app.restart();
}

#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !is_allowed_url(&url) {
        return Err("URL is not allowed.".to_string());
    }
    if !os::browse(&url).map_err(|e| format!("Could not open link: {e}"))? {
        return Err("Could not open link in browser.".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_version_prefix() {
        assert_eq!(clean_version("v0.1.0"), "0.1.0");
        assert_eq!(clean_version("0.2.3"), "0.2.3");
        assert_eq!(clean_version(" v1.0.0 "), "1.0.0");
    }

    #[test]
    fn compares_semantic_versions() {
        assert_eq!(compare_versions("v0.1.0", "0.1.0"), Ordering::Equal);
        assert_eq!(compare_versions("0.1.10", "0.1.2"), Ordering::Greater);
        assert_eq!(compare_versions("0.1.0", "0.2.0"), Ordering::Less);
        assert_eq!(compare_versions("1.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_versions("v1.2.3-beta.1", "1.2.3"), Ordering::Equal);
    }

    #[test]
    fn builds_expected_github_urls() {
        assert_eq!(
            manual_download_url("v0.1.0"),
            format!("https://github.com/followruhulamin/Overshoot/releases/download/v0.1.0/{}", if cfg!(windows) { "Overshoot_0.1.0_x64-setup.exe" } else { "Overshoot_v0.1.0.zip" })
        );
        assert_eq!(
            release_url("0.1.2"),
            "https://github.com/followruhulamin/Overshoot/releases/tag/v0.1.2"
        );
    }

    #[test]
    fn finds_the_newest_release_with_an_installer() {
        let release = |tag: &str, asset: String| serde_json::json!({ "tag_name": tag, "draft": false, "prerelease": false, "assets": [{ "name": asset }] });
        let list = vec![release("v0.9.0", "other.txt".into()), release("v0.5.2", download_name("0.5.2")), release("v0.5.10", download_name("0.5.10"))];
        assert_eq!(newest_with_installer(list)["tag_name"], "v0.5.10");
        assert_eq!(newest_with_installer(Vec::new()), Value::Null);
    }

    #[test]
    fn allows_only_overshoot_github_urls() {
        assert!(is_allowed_url("https://github.com/followruhulamin/Overshoot/releases"));
        assert!(is_allowed_url("https://github.com/followruhulamin/Overshoot/releases/latest"));
        assert!(is_allowed_url(
            "https://github.com/followruhulamin/Overshoot/releases/download/v0.1.0/Overshoot_v0.1.0.zip"
        ));
        assert!(!is_allowed_url("https://github.com/followruhulamin/Spark/releases"));
        assert!(is_allowed_url("https://www.ruhulamin.net"));
        assert!(!is_allowed_url("https://www.ruhulamin.net.example.com"));
        assert!(!is_allowed_url("https://example.com"));
        assert!(!is_allowed_url("file:///etc/passwd"));
    }

    #[test]
    fn settings_round_trip_and_defaults() {
        let dir = std::env::temp_dir().join(format!("overshoot-updater-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let path = dir.join("update-settings.json");

        assert_eq!(load_settings_from(&path), UpdateSettings::default());

        let settings = UpdateSettings {
            auto_check_updates: false,
            update_check_frequency: "weekly".to_string(),
            auto_update: false,
            last_update_check: Some("2026-12-28T06:00:00Z".to_string()),
        };
        save_settings_to(&path, &settings).unwrap();
        assert_eq!(load_settings_from(&path), settings);

        let _ = fs::remove_dir_all(&dir);
    }
}
