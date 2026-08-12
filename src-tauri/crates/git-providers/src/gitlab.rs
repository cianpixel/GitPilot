//! GitLab provider. Uses PAT primarily; Device Flow is available on
//! self-hosted GitLab 15.0+ but is not exercised here — we lean on PAT and
//! OAuth Web Flow for self-hosted via a redirect URI configured at app
//! creation time. This module ships the PAT-first path; OAuth can be
//! plugged in later without changing the trait shape.

use async_trait::async_trait;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use std::time::Duration;

use crate::{
    CreateRepoInput, DeviceFlowPoll, DeviceFlowStart, Provider, ProviderError, ProviderResult,
    PullRequestRef, PullRequestRequest, RemoteRepo, UserIdentity,
};

pub struct GitLabProvider {
    base_url: String,
    http: reqwest::Client,
}

impl GitLabProvider {
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into().trim_end_matches('/').to_string(),
            http: reqwest::Client::builder()
                .user_agent("GitPilot/0.1")
                .timeout(Duration::from_secs(30))
                .build()
                .expect("reqwest client should build"),
        }
    }

    pub fn gitlab_com() -> Self {
        Self::new("https://gitlab.com")
    }
}

impl Default for GitLabProvider {
    fn default() -> Self {
        Self::gitlab_com()
    }
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct UserResp {
    id: u64,
    username: String,
    name: String,
    email: String,
    #[serde(default)]
    avatar_url: Option<String>,
}

#[derive(Debug, Serialize)]
struct CreateMrReq<'a> {
    source_branch: &'a str,
    target_branch: &'a str,
    title: &'a str,
    description: &'a str,
}

#[derive(Debug, Deserialize)]
struct CreateMrResp {
    iid: u64,
    web_url: String,
}

#[async_trait]
impl Provider for GitLabProvider {
    fn name(&self) -> &'static str {
        "gitlab"
    }

    async fn start_device_flow(
        &self,
        _client_id: &str,
        _scopes: &[&str],
    ) -> ProviderResult<DeviceFlowStart> {
        // GitLab OAuth uses a web-redirect flow, not Device Flow on gitlab.com.
        // For self-hosted GitLab 15.0+ we could implement device flow here,
        // but we keep the surface narrow for v1 and recommend PAT.
        Err(ProviderError::NotImplemented)
    }

    async fn poll_device_flow(
        &self,
        _device_code: &str,
        _poll_interval: Duration,
    ) -> ProviderResult<DeviceFlowPoll> {
        Err(ProviderError::NotImplemented)
    }

    async fn login_with_pat(&self, pat: SecretString) -> ProviderResult<SecretString> {
        // Validate by fetching /user/v4 (PAT needs `api` or `read_user` scope).
        let url = format!("{}/api/v4/user", self.base_url);
        let resp = self
            .http
            .get(&url)
            .header("PRIVATE-TOKEN", pat.expose_secret())
            .send()
            .await?;
        if !resp.status().is_success() {
            return Err(ProviderError::Auth(format!(
                "gitlab /user returned {}",
                resp.status()
            )));
        }
        Ok(pat)
    }

    async fn whoami(&self, token: &SecretString) -> ProviderResult<UserIdentity> {
        let url = format!("{}/api/v4/user", self.base_url);
        let resp: UserResp = self
            .http
            .get(&url)
            .header("PRIVATE-TOKEN", token.expose_secret())
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(UserIdentity {
            username: resp.username,
            display_name: resp.name,
            email: resp.email,
            avatar_url: resp.avatar_url,
        })
    }

    async fn open_pull_request(
        &self,
        token: &SecretString,
        req: PullRequestRequest,
    ) -> ProviderResult<PullRequestRef> {
        // GitLab calls them "merge requests". Project ID is path-encoded.
        let url = format!(
            "{}/api/v4/projects/{}/merge_requests",
            self.base_url,
            urlencode(&format!("{}/{}", req.owner, req.repo))
        );
        let resp: CreateMrResp = self
            .http
            .post(&url)
            .header("PRIVATE-TOKEN", token.expose_secret())
            .json(&CreateMrReq {
                source_branch: &req.head,
                target_branch: &req.base,
                title: &req.title,
                description: &req.body,
            })
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(PullRequestRef {
            number: resp.iid,
            html_url: resp.web_url,
        })
    }

    async fn list_repos(&self, token: &SecretString) -> ProviderResult<Vec<RemoteRepo>> {
        #[derive(Deserialize)]
        struct RepoResp {
            id: u64,
            name: String,
            path_with_namespace: String,
            #[serde(default)]
            description: Option<String>,
            #[serde(default)]
            visibility: String,
            #[serde(default = "default_branch")]
            default_branch: String,
            web_url: String,
        }
        fn default_branch() -> String {
            "main".to_string()
        }

        let url = format!(
            "{}/api/v4/projects?membership=true&per_page=100&order_by=updated_at",
            self.base_url
        );
        let repos: Vec<RepoResp> = self
            .http
            .get(&url)
            .header("PRIVATE-TOKEN", token.expose_secret())
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        Ok(repos
            .into_iter()
            .map(|r| RemoteRepo {
                id: r.id.to_string(),
                name: r.name,
                full_name: r.path_with_namespace,
                description: r.description,
                is_private: r.visibility == "private",
                default_branch: r.default_branch,
                html_url: r.web_url,
            })
            .collect())
    }

    async fn create_repo(
        &self,
        token: &SecretString,
        input: CreateRepoInput,
    ) -> ProviderResult<RemoteRepo> {
        #[derive(Serialize)]
        struct CreateReq<'a> {
            name: &'a str,
            description: Option<&'a str>,
            #[serde(rename = "visibility")]
            visibility: &'a str,
        }
        #[derive(Deserialize)]
        struct CreateResp {
            id: u64,
            name: String,
            path_with_namespace: String,
            #[serde(default)]
            description: Option<String>,
            #[serde(default)]
            visibility: String,
            #[serde(default = "default_branch")]
            default_branch: String,
            web_url: String,
        }
        fn default_branch() -> String {
            "main".to_string()
        }

        let resp: CreateResp = self
            .http
            .post(format!("{}/api/v4/projects", self.base_url))
            .header("PRIVATE-TOKEN", token.expose_secret())
            .json(&CreateReq {
                name: &input.name,
                description: input.description.as_deref(),
                visibility: if input.private { "private" } else { "public" },
            })
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        Ok(RemoteRepo {
            id: resp.id.to_string(),
            name: resp.name,
            full_name: resp.path_with_namespace,
            description: resp.description,
            is_private: resp.visibility == "private",
            default_branch: resp.default_branch,
            html_url: resp.web_url,
        })
    }
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .flat_map(|b| {
            if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b == b'.' || b == b'~' {
                vec![b as char].into_iter().collect::<Vec<_>>()
            } else {
                format!("%{:02X}", b).chars().collect::<Vec<_>>()
            }
        })
        .collect()
}
