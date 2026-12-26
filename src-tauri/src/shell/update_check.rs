use std::time::Duration;

use semver::Version;
use serde::Serialize;
use serde_json::Value;

use crate::shell::error::{AppError, AppResult};

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/KrayZerld/Grid21/releases/latest";
const ALLOWED_RELEASE_URL_PREFIX: &str = "https://github.com/KrayZerld/Grid21/releases";
const ALLOWED_RELEASE_PATH_PREFIX: &str = "/KrayZerld/Grid21/releases";
const MAX_RELEASE_BODY_BYTES: usize = 256 * 1024;
const DEFAULT_TIMEOUT_SECS: u64 = 10;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub published_at: Option<String>,
}

fn parse_strict_semver(raw: &str) -> Option<Version> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Version::parse(stripped).ok()
}

#[cfg(test)]
fn is_newer_semver(current: &str, latest: &str) -> bool {
    match (parse_strict_semver(current), parse_strict_semver(latest)) {
        (Some(cur), Some(lat)) => lat.cmp_precedence(&cur).is_gt(),
        _ => false,
    }
}

fn is_valid_release_tag(tag: &str) -> bool {
    !tag.is_empty()
        && !tag.contains('/')
        && !tag.contains('\\')
        && !tag.contains("..")
        && parse_strict_semver(tag).is_some()
}

/// Strictly validates that a URL points to one of the official Grid21 GitHub Releases pages:
/// - `https://github.com/KrayZerld/Grid21/releases`
/// - `https://github.com/KrayZerld/Grid21/releases/latest`
/// - `https://github.com/KrayZerld/Grid21/releases/tag/{valid_semver_tag}`
///
/// Rejects download asset paths (`/releases/download/...`), query strings, fragments,
/// custom ports, userinfo, backslashes, or encoded path separators.
pub fn normalize_allowed_release_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.contains('\\') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("%2f") || lower.contains("%5c") {
        return None;
    }

    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str() != Some("github.com") {
        return None;
    }
    if parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return None;
    }

    let path = parsed.path().trim_end_matches('/');
    if path == ALLOWED_RELEASE_PATH_PREFIX {
        return Some(ALLOWED_RELEASE_URL_PREFIX.to_string());
    }
    if path == format!("{ALLOWED_RELEASE_PATH_PREFIX}/latest") {
        return Some(format!("{ALLOWED_RELEASE_URL_PREFIX}/latest"));
    }
    if let Some(tag) = path.strip_prefix(&format!("{ALLOWED_RELEASE_PATH_PREFIX}/tag/")) {
        if is_valid_release_tag(tag) {
            return Some(format!("{ALLOWED_RELEASE_URL_PREFIX}/tag/{tag}"));
        }
    }
    None
}

fn check_release_status(status: reqwest::StatusCode) -> AppResult<()> {
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(AppError::Network(
            "GitHub 暂无公开发行版或无法获取版本信息（HTTP 404）".into(),
        ));
    }
    if status == reqwest::StatusCode::FORBIDDEN || status == reqwest::StatusCode::TOO_MANY_REQUESTS
    {
        return Err(AppError::Network(format!(
            "GitHub API 访问受限，请稍后重试（HTTP {}）",
            status.as_u16()
        )));
    }
    if !status.is_success() {
        return Err(AppError::Network(format!(
            "检查更新失败: GitHub 返回 HTTP {}",
            status.as_u16()
        )));
    }
    Ok(())
}

/// Manually checks GitHub Releases for a newer Grid21 version (never auto-runs
/// in background and never self-replaces binaries).
pub async fn check_app_update(current_version: &str) -> AppResult<AppUpdateInfo> {
    let current_parsed = parse_strict_semver(current_version)
        .ok_or_else(|| AppError::InvalidInput(format!("当前版本号格式无效: {current_version}")))?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(format!("Grid21/{current_version}"))
        .build()
        .map_err(|err| AppError::Network(format!("初始化更新请求失败: {err}")))?;

    let mut resp = client
        .get(GITHUB_LATEST_RELEASE_API)
        .timeout(Duration::from_secs(DEFAULT_TIMEOUT_SECS))
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|err| {
            let msg = if err.is_timeout() {
                "检查更新超时，请检查网络连接或代理设置".to_string()
            } else {
                format!("检查更新失败: {}", err.without_url())
            };
            AppError::Network(msg)
        })?;

    check_release_status(resp.status())?;

    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|err| {
        let msg = if err.is_timeout() {
            "读取版本响应超时，请稍后重试".to_string()
        } else {
            format!("读取版本响应失败: {}", err.without_url())
        };
        AppError::Network(msg)
    })? {
        if body.len().saturating_add(chunk.len()) > MAX_RELEASE_BODY_BYTES {
            return Err(AppError::Network("版本响应体过大，已中止解析".into()));
        }
        body.extend_from_slice(&chunk);
    }

    let json: Value = serde_json::from_slice(&body)?;

    let tag = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Network("GitHub Release 缺少 tag_name 字段".into()))?;

    let latest_parsed = parse_strict_semver(tag)
        .ok_or_else(|| AppError::Network(format!("GitHub Release 版本号格式无效: {tag}")))?;
    let latest_version = latest_parsed.to_string();

    let raw_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("");
    let release_url = normalize_allowed_release_url(raw_url)
        .unwrap_or_else(|| ALLOWED_RELEASE_URL_PREFIX.to_string());
    let published_at = json
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let has_update = latest_parsed.cmp_precedence(&current_parsed).is_gt();
    Ok(AppUpdateInfo {
        current_version: current_parsed.to_string(),
        latest_version,
        has_update,
        release_url,
        published_at,
    })
}

pub fn open_allowed_release_url(url: &str) -> AppResult<()> {
    let normalized = normalize_allowed_release_url(url)
        .ok_or_else(|| AppError::InvalidInput("仅允许打开官方 GitHub Release 页面".to_string()))?;

    #[cfg(windows)]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;

        const SW_SHOWNORMAL: i32 = 1;

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }

        let op: Vec<u16> = OsStr::new("open")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let target: Vec<u16> = OsStr::new(&normalized)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();

        // SAFETY: `op` and `target` are valid NUL-terminated UTF-16 strings; `ShellExecuteW`
        // returns an HINSTANCE > 32 on success.
        let rc = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                target.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if rc <= 32 {
            return Err(AppError::Internal(format!(
                "无法打开浏览器 (ShellExecuteW code={rc})"
            )));
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&normalized)
            .spawn()
            .map_err(|err| AppError::Internal(format!("无法打开浏览器: {err}")))?;
        Ok(())
    }

    #[cfg(all(
        unix,
        not(target_os = "macos"),
        not(target_os = "android"),
        not(target_os = "ios")
    ))]
    {
        std::process::Command::new("xdg-open")
            .arg(&normalized)
            .spawn()
            .map_err(|err| AppError::Internal(format!("无法打开浏览器: {err}")))?;
        Ok(())
    }

    #[cfg(not(any(
        windows,
        target_os = "macos",
        all(
            unix,
            not(target_os = "macos"),
            not(target_os = "android"),
            not(target_os = "ios")
        )
    )))]
    {
        let _ = normalized;
        Err(AppError::InvalidInput(
            "当前平台不支持直接打开链接".to_string(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_official_grid21_release_urls_strictly() {
        assert_eq!(
            normalize_allowed_release_url(
                "https://github.com/KrayZerld/Grid21/releases/tag/v0.4.0"
            )
            .as_deref(),
            Some("https://github.com/KrayZerld/Grid21/releases/tag/v0.4.0")
        );
        assert_eq!(
            normalize_allowed_release_url("https://github.com/KrayZerld/Grid21/releases/latest")
                .as_deref(),
            Some("https://github.com/KrayZerld/Grid21/releases/latest")
        );
        for bad in [
            "https://github.com/KrayZerld/Grid21/releases/download/v0.4.0/Grid21.zip",
            "https://github.com/KrayZerld/Grid21/releases/../issues",
            "https://github.com/KrayZerld/Grid21/releases?foo=bar",
            "http://github.com/KrayZerld/Grid21/releases/tag/v0.4.0",
            "https://github.com/KrayZerld/Tide07/releases/tag/v0.4.1",
        ] {
            assert!(
                normalize_allowed_release_url(bad).is_none(),
                "expected rejection for {bad}"
            );
        }
    }

    #[test]
    fn compares_semver_precedence_correctly() {
        assert!(is_newer_semver("0.3.2", "v0.4.0"));
        assert!(is_newer_semver("0.3.2-rc.1", "0.3.2"));
        assert!(is_newer_semver("1.0.0-rc.2", "1.0.0-rc.10"));
        assert!(!is_newer_semver("0.3.2", "0.3.2"));
        assert!(!is_newer_semver("0.3.2", "0.3.2-beta.1"));
        assert!(!is_newer_semver("1.0.0+abc", "1.0.0+xyz"));
        assert!(!is_newer_semver("0.3.2", "not-a-semver"));
    }

    #[test]
    fn rejects_non_success_release_status() {
        assert!(check_release_status(reqwest::StatusCode::NOT_FOUND)
            .unwrap_err()
            .to_string()
            .contains("暂无公开发行版"));
        assert!(check_release_status(reqwest::StatusCode::TOO_MANY_REQUESTS)
            .unwrap_err()
            .to_string()
            .contains("访问受限"));
        assert!(check_release_status(reqwest::StatusCode::OK).is_ok());
    }
}
