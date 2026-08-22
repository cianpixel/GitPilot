//! GitHub provider implementation.
//!
//! GitHub supports OAuth Device Flow since 2022. The flow:
//!   1. POST /login/device/code  with client_id + scope
//!   2. Show `user_code` to the user; they paste it at github.com/login/device
//!   3. POST /login/oauth/access_token  with device_code; poll until authorized
//!   4. Use the access token with `whoami` to populate the local account.

use async_trait::async_trait;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use std::time::Duration;

use crate::{
    CreateRepoInput, DeviceFlowPoll, DeviceFlowStart, Provider, ProviderError, ProviderResult,
    PullRequestRef, PullRequestRequest, RemoteRepo, UserIdentity,
};

const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const ACCESS_TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const USER_URL: &str = "https://api.github.com/user";
const EMAILS_URL: &str = "https://api.github.com/user/emails";

pub struct GitHubProvider {
    http: reqwest::Client,
}

impl GitHubProvider {
    pub fn new() -> Self {
        Self {
            http: reqwest::Client::builder()
                .user_agent("GitPilot/0.1")
                .timeout(Duration::from_secs(30))
                .build()
                .expect("reqwest client should build"),
        }
    }
}

impl Default for GitHubProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Serialize)]
struct DeviceCodeReq<'a> {
    client_id: &'a str,
    scope: &'a str,
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct DeviceCodeResp {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Debug, Serialize)]
struct AccessTokenReq<'a> {
    client_id: &'a str,
    device_code: &'a str,
    grant_type: &'a str,
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct AccessTokenResp {
    #[serde(default)]
    access_token: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UserResp {
    login: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    avatar_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct EmailResp {
    email: String,
    primary: bool,
    #[allow(dead_code)]
    visibility: Option<String>,
}

#[async_trait]
impl Provider for GitHubProvider {
    fn name(&self) -> &'static str {
        "github"
    }

    async fn start_device_flow(
        &self,
        client_id: &str,
        scopes: &[&str],
    ) -> ProviderResult<DeviceFlowStart> {
        let scope = scopes.join(" ");
        let resp: DeviceCodeResp = self
            .http
            .post(DEVICE_CODE_URL)
            .header("Accept", "application/json")
            .form(&DeviceCodeReq {
                client_id,
                scope: &scope,
            })
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(DeviceFlowStart {
            user_code: resp.user_code,
            verification_url: resp.verification_uri,
            poll_interval: resp.interval,
            device_code: resp.device_code,
        })
    }

    async fn poll_device_flow(
        &self,
        device_code: &str,
        _poll_interval: Duration,
    ) -> ProviderResult<DeviceFlowPoll> {
        let resp: AccessTokenResp = self
            .http
            .post(ACCESS_TOKEN_URL)
            .header("Accept", "application/json")
            .form(&AccessTokenReq {
                client_id: "gitpilot", // public client id; set per app
                device_code,
                grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            })
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(match resp.error.as_deref() {
            Some("authorization_pending") | None if resp.access_token.is_none() => {
                DeviceFlowPoll::Pending
            }
            Some("slow_down") => DeviceFlowPoll::SlowDown { extra_secs: 5 },
            Some("expired_token") => DeviceFlowPoll::Denied {
                message: "device code expired; please restart the flow".into(),
            },
            Some("access_denied") => DeviceFlowPoll::Denied {
                message: "user denied the request".into(),
            },
            Some(other) => return Err(ProviderError::Auth(other.to_string())),
            None => DeviceFlowPoll::Authorized {
                access_token: resp.access_token.unwrap_or_default(),
                scope: resp.scope.unwrap_or_default(),
            },
        })
    }

    async fn login_with_pat(&self, pat: SecretString) -> ProviderResult<SecretString> {
        // Validate by hitting /user.
        let _ = self.whoami(&pat).await?;
        Ok(pat)
    }

    async fn whoami(&self, token: &SecretString) -> ProviderResult<UserIdentity> {
        let user: UserResp = self
            .http
            .get(USER_URL)
            .bearer_auth(token.expose_secret())
            .header("Accept", "application/vnd.github+json")
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        let display_name = user.name.clone().unwrap_or_else(|| user.login.clone());
        let email = match user.email.clone() {
            Some(e) if !e.is_empty() => e,
            _ => {
                // Fallback to primary verified email.
                let emails: Vec<EmailResp> = self
                    .http
                    .get(EMAILS_URL)
                    .bearer_auth(token.expose_secret())
                    .send()
                    .await?
                    .error_for_status()?
                    .json()
                    .await?;
                emails
                    .into_iter()
                    .find(|e| e.primary)
                    .map(|e| e.email)
                    .unwrap_or_default()
            }
        };

        Ok(UserIdentity {
            username: user.login,
            display_name,
            email,
            avatar_url: user.avatar_url,
        })
    }

    async fn open_pull_request(
        &self,
        token: &SecretString,
        req: PullRequestRequest,
    ) -> ProviderResult<PullRequestRef> {
        #[derive(Serialize)]
        struct CreatePrReq<'a> {
            title: &'a str,
            body: &'a str,
            head: &'a str,
            base: &'a str,
        }
        #[derive(Deserialize)]
        struct CreatePrResp {
            number: u64,
            html_url: String,
        }

        let url = format!(
            "https://api.github.com/repos/{}/{}/pulls",
            req.owner, req.repo
        );
        let resp: CreatePrResp = self
            .http
            .post(&url)
            .bearer_auth(token.expose_secret())
            .header("Accept", "application/vnd.github+json")
            .json(&CreatePrReq {
                title: &req.title,
                body: &req.body,
                head: &req.head,
                base: &req.base,
            })
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(PullRequestRef {
            number: resp.number,
            html_url: resp.html_url,
        })
    }

    async fn list_repos(&self, token: &SecretString) -> ProviderResult<Vec<RemoteRepo>> {
        #[derive(Deserialize)]
        struct RepoResp {
            id: u64,
            name: String,
            full_name: String,
            #[serde(default)]
            description: Option<String>,
            #[serde(default)]
            private: bool,
            #[serde(default = "default_branch")]
            default_branch: String,
            html_url: String,
        }
        fn default_branch() -> String {
            "main".to_string()
        }

        let repos: Vec<RepoResp> = self
            .http
            .get("https://api.github.com/user/repos?per_page=100&sort=updated")
            .bearer_auth(token.expose_secret())
            .header("Accept", "application/vnd.github+json")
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
                full_name: r.full_name,
                description: r.description,
                is_private: r.private,
                default_branch: r.default_branch,
                html_url: r.html_url,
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
            #[serde(rename = "private")]
            is_private: bool,
        }
        #[derive(Deserialize)]
        struct CreateResp {
            id: u64,
            name: String,
            full_name: String,
            #[serde(default)]
            description: Option<String>,
            #[serde(default)]
            private: bool,
            #[serde(default = "default_branch")]
            default_branch: String,
            html_url: String,
        }
        fn default_branch() -> String {
            "main".to_string()
        }

        let resp = self
            .http
            .post("https://api.github.com/user/repos")
            .bearer_auth(token.expose_secret())
            .header("Accept", "application/vnd.github+json")
            .json(&CreateReq {
                name: &input.name,
                description: input.description.as_deref(),
                is_private: input.private,
            })
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            #[derive(Deserialize)]
            struct GhError {
                message: Option<String>,
                errors: Option<Vec<GhErrorItem>>,
            }
            #[derive(Deserialize)]
            struct GhErrorItem {
                message: Option<String>,
            }
            if let Ok(err_json) = serde_json::from_str::<GhError>(&body) {
                if let Some(errs) = err_json.errors {
                    let details: Vec<String> = errs.into_iter().filter_map(|e| e.message).collect();
                    if !details.is_empty() {
                        return Err(ProviderError::Provider(format!(
                            "{}: {}",
                            err_json.message.unwrap_or_else(|| "GitHub error".into()),
                            details.join(", ")
                        )));
                    }
                }
                if let Some(msg) = err_json.message {
                    return Err(ProviderError::Provider(format!("{msg} ({status})")));
                }
            }
            return Err(ProviderError::Provider(format!(
                "GitHub returned {status}: {body}"
            )));
        }

        let resp: CreateResp = resp.json().await?;

        Ok(RemoteRepo {
            id: resp.id.to_string(),
            name: resp.name,
            full_name: resp.full_name,
            description: resp.description,
            is_private: resp.private,
            default_branch: resp.default_branch,
            html_url: resp.html_url,
        })
    }
}
