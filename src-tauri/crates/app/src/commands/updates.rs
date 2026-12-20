use std::time::Duration;

use semver::Version;
use serde::{Deserialize, Serialize};

use super::{CommandError, CommandResult};

const LATEST_RELEASE_API: &str = "https://api.github.com/repos/cianpixel/GitPilot/releases/latest";
const RELEASE_PAGE: &str = "https://github.com/cianpixel/GitPilot/releases/latest";

#[derive(Debug, Serialize)]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: &'static str,
    pub release_notes: Option<String>,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    body: Option<String>,
    draft: bool,
    prerelease: bool,
}

fn release_info(current: &Version, release: Option<GitHubRelease>) -> CommandResult<AppUpdateInfo> {
    let mut info = AppUpdateInfo {
        current_version: current.to_string(),
        latest_version: None,
        update_available: false,
        release_url: RELEASE_PAGE,
        release_notes: None,
    };
    let Some(release) = release else {
        return Ok(info);
    };
    let tag = release.tag_name.trim();
    let latest = Version::parse(
        tag.strip_prefix('v')
            .or_else(|| tag.strip_prefix('V'))
            .unwrap_or(tag),
    )
    .map_err(|_| CommandError::Invalid("The release tag is not a valid version".into()))?;
    if release.draft || release.prerelease || !latest.pre.is_empty() {
        return Err(CommandError::Invalid(
            "Expected a published stable release".into(),
        ));
    }
    info.update_available = latest.cmp_precedence(current).is_gt();
    info.latest_version = Some(latest.to_string());
    info.release_notes = release.body.filter(|body| !body.trim().is_empty());
    Ok(info)
}

/// Check public stable releases without using the user's repository credentials.
#[tauri::command]
pub async fn check_app_update(app: tauri::AppHandle) -> CommandResult<AppUpdateInfo> {
    let current = app.package_info().version.clone();
    let client = reqwest::Client::builder()
        .user_agent(format!("GitPilot/{current}"))
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| CommandError::Io(error.to_string()))?;
    let response = client
        .get(LATEST_RELEASE_API)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| CommandError::Io(error.to_string()))?;

    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return release_info(&current, None);
    }
    if matches!(response.status().as_u16(), 403 | 429) {
        return Err(CommandError::Io(
            "GitHub limited the update request. Try again later.".into(),
        ));
    }
    let release = response
        .error_for_status()
        .map_err(|error| CommandError::Io(error.to_string()))?
        .json::<GitHubRelease>()
        .await
        .map_err(|error| CommandError::Io(error.to_string()))?;
    release_info(&current, Some(release))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str) -> GitHubRelease {
        GitHubRelease {
            tag_name: tag.into(),
            body: Some("Release notes".into()),
            draft: false,
            prerelease: false,
        }
    }

    #[test]
    fn compares_versions_numerically_and_accepts_tag_prefixes() {
        let current = Version::parse("0.1.9").unwrap();
        for tag in ["v0.1.10", "V0.1.10", "0.1.10"] {
            let info = release_info(&current, Some(release(tag))).unwrap();
            assert!(info.update_available);
            assert_eq!(info.latest_version.as_deref(), Some("0.1.10"));
        }
    }

    #[test]
    fn never_offers_equal_versions_or_downgrades() {
        let current = Version::parse("1.2.3+local").unwrap();
        for tag in ["v1.2.3", "v1.2.3+release", "v1.2.2", "v0.9.9"] {
            assert!(
                !release_info(&current, Some(release(tag)))
                    .unwrap()
                    .update_available
            );
        }
    }

    #[test]
    fn stable_release_updates_a_prerelease_install() {
        assert!(
            release_info(
                &Version::parse("1.0.0-rc.1").unwrap(),
                Some(release("v1.0.0"))
            )
            .unwrap()
            .update_available
        );
    }

    #[test]
    fn missing_releases_are_distinct_from_up_to_date() {
        let info = release_info(&Version::parse("0.1.18").unwrap(), None).unwrap();
        assert!(info.latest_version.is_none());
        assert!(!info.update_available);
    }

    #[test]
    fn invalid_draft_and_prerelease_tags_are_rejected() {
        let current = Version::parse("0.1.18").unwrap();
        for tag in ["latest", "v1.0.0-beta.1"] {
            assert!(release_info(&current, Some(release(tag))).is_err());
        }
        let mut draft = release("v1.0.0");
        draft.draft = true;
        assert!(release_info(&current, Some(draft)).is_err());
        let mut prerelease = release("v1.0.0");
        prerelease.prerelease = true;
        assert!(release_info(&current, Some(prerelease)).is_err());
    }
}
