use std::cmp::Ordering;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;

use crate::shell::error::{AppError, AppResult};

const GITHUB_LATEST_RELEASE_API: &str =
    "https://api.github.com/repos/KrayZerld/Grid21/releases/latest";
const ALLOWED_RELEASE_URL_PREFIX: &str = "https://github.com/KrayZerld/Grid21/releases";
const ALLOWED_RELEASE_PATH_PREFIX: &str = "/KrayZerld/Grid21/releases";
const MAX_RELEASE_BODY_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub published_at: Option<String>,
}

/// Parses, normalizes, and strictly validates that a URL points to the official
/// `https://github.com/KrayZerld/Grid21/releases` path (preventing path traversal,
/// non-HTTPS schemes, custom ports, or userinfo).
pub fn normalize_allowed_release_url(raw: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    if parsed.host_str() != Some("github.com") {
        return None;
    }
    if parsed.port().is_some() || !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let path = parsed.path();
    let path_ok = path == ALLOWED_RELEASE_PATH_PREFIX
        || path.starts_with(&format!("{ALLOWED_RELEASE_PATH_PREFIX}/"));
    if !path_ok {
        return None;
    }
    Some(parsed.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct StrictSemver {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Vec<String>,
}

fn parse_semver_num_no_leading_zero(seg: &str) -> Option<u64> {
    if seg.is_empty() || !seg.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if seg.len() > 1 && seg.starts_with('0') {
        return None;
    }
    seg.parse::<u64>().ok()
}

fn is_valid_semver_ident(seg: &str) -> bool {
    !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn parse_strict_semver(raw: &str) -> Option<StrictSemver> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let (without_build, build_meta) = match stripped.split_once('+') {
        Some((rest, build)) => (rest, Some(build)),
        None => (stripped, None),
    };
    if let Some(build) = build_meta {
        if build.is_empty() || !build.split('.').all(is_valid_semver_ident) {
            return None;
        }
    }
    let (core, pre_raw) = match without_build.split_once('-') {
        Some((c, p)) if !p.is_empty() => (c, Some(p)),
        Some(_) => return None,
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parse_semver_num_no_leading_zero(parts.next()?)?;
    let minor = parse_semver_num_no_leading_zero(parts.next()?)?;
    let patch = parse_semver_num_no_leading_zero(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    let prerelease = match pre_raw {
        Some(p) => {
            let mut segs = Vec::new();
            for s in p.split('.') {
                if !is_valid_semver_ident(s) {
                    return None;
                }
                if s.bytes().all(|b| b.is_ascii_digit()) && s.len() > 1 && s.starts_with('0') {
                    return None;
                }
                segs.push(s.to_string());
            }
            segs
        }
        None => Vec::new(),
    };
    Some(StrictSemver {
        major,
        minor,
        patch,
        prerelease,
    })
}

fn cmp_semver_precedence(a: &StrictSemver, b: &StrictSemver) -> Ordering {
    match (a.major, a.minor, a.patch).cmp(&(b.major, b.minor, b.patch)) {
        Ordering::Equal => {}
        ord => return ord,
    }
    match (a.prerelease.is_empty(), b.prerelease.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            for (sa, sb) in a.prerelease.iter().zip(b.prerelease.iter()) {
                let ord = match (sa.parse::<u64>(), sb.parse::<u64>()) {
                    (Ok(na), Ok(nb)) => na.cmp(&nb),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => sa.cmp(sb),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            a.prerelease.len().cmp(&b.prerelease.len())
        }
    }
}

fn is_newer_semver(current: &str, latest: &str) -> bool {
    match (parse_strict_semver(current), parse_strict_semver(latest)) {
        (Some(cur), Some(lat)) => cmp_semver_precedence(&lat, &cur) == Ordering::Greater,
        _ => false,
    }
}

fn check_release_status(status: reqwest::StatusCode) -> AppResult<()> {
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(AppError::Network(
            "GitHub 暂无公开发行版或无法获取版本信息（HTTP 404）".into(),
        ));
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
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent(format!("Grid21/{current_version}"))
        .build()
        .map_err(|err| AppError::Network(format!("初始化更新请求失败: {err}")))?;

    let mut resp = client
        .get(GITHUB_LATEST_RELEASE_API)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|err| AppError::Network(format!("检查更新失败: {}", err.without_url())))?;

    check_release_status(resp.status())?;

    let mut body = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|err| AppError::Network(format!("读取版本响应失败: {}", err.without_url())))?
    {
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

    if parse_strict_semver(tag).is_none() {
        return Err(AppError::Network(format!(
            "GitHub Release 版本号格式无效: {tag}"
        )));
    }

    let latest_version = tag
        .strip_prefix('v')
        .or_else(|| tag.strip_prefix('V'))
        .unwrap_or(tag)
        .to_string();

    let raw_url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or(ALLOWED_RELEASE_URL_PREFIX);
    let release_url = normalize_allowed_release_url(raw_url)
        .unwrap_or_else(|| ALLOWED_RELEASE_URL_PREFIX.to_string());
    let published_at = json
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let has_update = is_newer_semver(current_version, &latest_version);
    Ok(AppUpdateInfo {
        current_version: current_version.to_string(),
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
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &normalized])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|err| AppError::Internal(format!("无法打开浏览器: {err}")))?;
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
        assert!(normalize_allowed_release_url(
            "https://github.com/KrayZerld/Grid21/releases/../issues"
        )
        .is_none());
        assert!(normalize_allowed_release_url(
            "http://github.com/KrayZerld/Grid21/releases/tag/v0.4.0"
        )
        .is_none());
        assert!(normalize_allowed_release_url(
            "https://github.com/KrayZerld/Tide07/releases/tag/v0.4.1"
        )
        .is_none());
    }

    #[test]
    fn compares_semver_precedence_correctly() {
        assert!(is_newer_semver("0.3.2", "v0.4.0"));
        assert!(is_newer_semver("0.3.2-rc.1", "0.3.2"));
        assert!(!is_newer_semver("0.3.2", "0.3.2"));
        assert!(!is_newer_semver("0.3.2", "0.3.2-beta.1"));
        assert!(!is_newer_semver("0.3.2", "not-a-semver"));
    }

    #[test]
    fn rejects_non_success_release_status() {
        assert!(check_release_status(reqwest::StatusCode::NOT_FOUND)
            .unwrap_err()
            .to_string()
            .contains("暂无公开发行版"));
        assert!(check_release_status(reqwest::StatusCode::OK).is_ok());
    }
}
