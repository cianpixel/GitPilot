//! GitHub Actions API. Tokens stay in the backend and are never part of responses.
use crate::{ProviderError, ProviderResult};
use reqwest::{Method, Url};
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workflow {
    pub id: u64,
    pub name: String,
    pub path: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowRun {
    pub id: u64,
    pub name: Option<String>,
    pub display_title: String,
    pub head_branch: Option<String>,
    pub head_sha: String,
    pub run_number: u64,
    pub run_attempt: u64,
    pub event: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub created_at: String,
    pub html_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobStep {
    pub name: String,
    pub number: u64,
    pub status: String,
    pub conclusion: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowJob {
    pub id: u64,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub html_url: String,
    #[serde(default)]
    pub steps: Vec<JobStep>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Workflows {
    pub total_count: u64,
    pub workflows: Vec<Workflow>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WorkflowRuns {
    pub total_count: u64,
    pub workflow_runs: Vec<WorkflowRun>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WorkflowJobs {
    pub total_count: u64,
    pub jobs: Vec<WorkflowJob>,
}

#[derive(Debug, Serialize)]
pub struct JobLog {
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ActionsMutation {
    Dispatch {
        workflow_id: u64,
        git_ref: String,
        #[serde(default)]
        inputs: serde_json::Map<String, serde_json::Value>,
    },
    Rerun {
        run_id: u64,
    },
    RerunFailed {
        run_id: u64,
    },
    Cancel {
        run_id: u64,
    },
}

/// Restrict credentials to github.com repositories, accepting common HTTPS/SSH remotes.
pub fn repository_from_remote(remote: &str) -> ProviderResult<String> {
    let normalized = remote
        .trim()
        .strip_prefix("git@github.com:")
        .map(|path| format!("https://github.com/{path}"))
        .unwrap_or_else(|| remote.trim().to_string());
    let url = Url::parse(&normalized)
        .map_err(|_| ProviderError::Provider("Select a github.com remote repository".into()))?;
    if url.host_str() != Some("github.com") || !matches!(url.scheme(), "https" | "ssh" | "git") {
        return Err(ProviderError::Provider(
            "GitHub Actions currently supports github.com remotes".into(),
        ));
    }
    let path = url.path().trim_matches('/').trim_end_matches(".git");
    let parts: Vec<_> = path.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|part| {
            part.is_empty()
                || *part == "."
                || *part == ".."
                || !part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
        })
    {
        return Err(ProviderError::Provider(
            "Invalid GitHub repository owner/name".into(),
        ));
    }
    Ok(path.into())
}

pub struct GitHubActions {
    http: reqwest::Client,
    base: String,
    token: SecretString,
}

impl GitHubActions {
    pub fn new(repository: &str, token: SecretString) -> ProviderResult<Self> {
        // Validate even when called outside the Tauri command layer.
        let repository = repository_from_remote(&format!("https://github.com/{repository}"))?;
        // Reuse connection pools across IPC calls without caching account tokens.
        static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
        let http = match HTTP.get() {
            Some(http) => http.clone(),
            None => {
                let http = reqwest::Client::builder()
                    .user_agent("GitPilot/0.1")
                    .timeout(Duration::from_secs(30))
                    .build()?;
                let _ = HTTP.set(http.clone());
                HTTP.get().cloned().unwrap_or(http)
            }
        };
        Ok(Self {
            http,
            base: format!("https://api.github.com/repos/{repository}/actions"),
            token,
        })
    }

    async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> ProviderResult<reqwest::Response> {
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.base))
            .bearer_auth(self.token.expose_secret())
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2026-03-10");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await?;
        if response.status().is_success() {
            return Ok(response);
        }
        let status = response.status();
        let message = response
            .json::<serde_json::Value>()
            .await
            .ok()
            .and_then(|body| {
                body.get("message")
                    .and_then(|value| value.as_str())
                    .map(str::to_owned)
            })
            .unwrap_or_else(|| "GitHub Actions request failed".into());
        let hint = match status.as_u16() {
            401 => " Reconnect your GitHub account with a valid token.",
            403 => " Check Actions read/write permission, repository access, or API rate limits.",
            404 => " Check the remote, account access, and whether logs are still available.",
            422 => " Check workflow_dispatch, branch/tag, and required workflow inputs.",
            _ => "",
        };
        Err(ProviderError::Provider(format!(
            "{message} ({status}).{hint}"
        )))
    }

    pub async fn workflows(&self, page: u32) -> ProviderResult<Workflows> {
        Ok(self
            .request(
                Method::GET,
                &format!("/workflows?per_page=100&page={}", page.max(1)),
                None,
            )
            .await?
            .json()
            .await?)
    }

    pub async fn runs(&self, workflow_id: Option<u64>, page: u32) -> ProviderResult<WorkflowRuns> {
        let path = workflow_id
            .map(|id| format!("/workflows/{id}/runs"))
            .unwrap_or_else(|| "/runs".into());
        Ok(self
            .request(
                Method::GET,
                &format!("{path}?per_page=30&page={}", page.max(1)),
                None,
            )
            .await?
            .json()
            .await?)
    }

    pub async fn jobs(&self, run_id: u64, page: u32) -> ProviderResult<WorkflowJobs> {
        Ok(self
            .request(
                Method::GET,
                &format!(
                    "/runs/{run_id}/jobs?per_page=100&page={}&filter=latest",
                    page.max(1)
                ),
                None,
            )
            .await?
            .json()
            .await?)
    }

    pub async fn logs(&self, job_id: u64) -> ProviderResult<JobLog> {
        // GitHub redirects to a short-lived text download; reqwest strips Authorization
        // on redirects to another host. Cap the preview to keep large logs responsive.
        let mut response = self
            .request(Method::GET, &format!("/jobs/{job_id}/logs"), None)
            .await?;
        const LIMIT: usize = 2 * 1024 * 1024;
        let mut bytes = Vec::new();
        let mut truncated = false;
        while let Some(chunk) = response.chunk().await? {
            let remaining = LIMIT - bytes.len();
            bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            if chunk.len() > remaining {
                truncated = true;
                break;
            }
        }
        Ok(JobLog {
            text: String::from_utf8_lossy(&bytes).into_owned(),
            truncated,
        })
    }

    pub async fn mutate(&self, mutation: ActionsMutation) -> ProviderResult<()> {
        let (path, body) = match mutation {
            ActionsMutation::Dispatch {
                workflow_id,
                git_ref,
                inputs,
            } => {
                if git_ref.trim().is_empty() || inputs.len() > 25 {
                    return Err(ProviderError::Provider(
                        "Provide a branch/tag and at most 25 workflow inputs".into(),
                    ));
                }
                (
                    format!("/workflows/{workflow_id}/dispatches"),
                    Some(serde_json::json!({ "ref": git_ref.trim(), "inputs": inputs })),
                )
            }
            ActionsMutation::Rerun { run_id } => (format!("/runs/{run_id}/rerun"), None),
            ActionsMutation::RerunFailed { run_id } => {
                (format!("/runs/{run_id}/rerun-failed-jobs"), None)
            }
            ActionsMutation::Cancel { run_id } => (format!("/runs/{run_id}/cancel"), None),
        };
        self.request(Method::POST, &path, body).await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc::{self, Receiver};

    fn server(
        responses: Vec<(u16, String, String)>,
    ) -> (String, Receiver<String>, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = mpsc::channel();
        let thread = std::thread::spawn(move || {
            for (status, headers, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = Vec::new();
                let mut buffer = [0; 4096];
                loop {
                    let count = stream.read(&mut buffer).unwrap();
                    if count == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..count]);
                    if let Some(header_end) =
                        request.windows(4).position(|window| window == b"\r\n\r\n")
                    {
                        let headers =
                            String::from_utf8_lossy(&request[..header_end]).to_lowercase();
                        let length: usize = headers
                            .lines()
                            .find_map(|line| line.strip_prefix("content-length:").map(str::trim))
                            .unwrap_or("0")
                            .parse()
                            .unwrap();
                        if request.len() >= header_end + 4 + length {
                            break;
                        }
                    }
                }
                let _ = tx.send(String::from_utf8(request).unwrap());
                let response = format!("HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}", body.len());
                // A capped log preview may close the connection before the full body.
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (address, rx, thread)
    }

    fn client(base: String) -> GitHubActions {
        GitHubActions {
            http: reqwest::Client::new(),
            base,
            token: SecretString::from("test-token"),
        }
    }

    #[test]
    fn accepts_github_remotes_and_rejects_other_hosts() {
        for remote in [
            "git@github.com:owner/repo.git",
            "https://github.com/owner/repo.git",
            "ssh://git@github.com/owner/repo.git",
            "https://github.com/owner/repo",
        ] {
            assert_eq!(repository_from_remote(remote).unwrap(), "owner/repo");
        }
        for remote in [
            "https://gitlab.com/owner/repo",
            "https://github.com.evil.test/owner/repo",
            "https://github.com@evil.test/owner/repo",
            "https://github.com/owner/repo/tree/main",
            "file:///owner/repo",
            "https://github.com/owner",
        ] {
            assert!(repository_from_remote(remote).is_err(), "{remote}");
        }
    }

    #[tokio::test]
    async fn reads_workflows_runs_and_jobs_with_pagination() {
        let (base, requests, thread) = server(vec![
            (200, String::new(), r#"{"total_count":1,"workflows":[{"id":9,"name":"CI","path":".github/workflows/ci.yml","state":"active"}]}"#.into()),
            (200, String::new(), r#"{"total_count":0,"workflow_runs":[]}"#.into()),
            (200, String::new(), r#"{"total_count":1,"jobs":[{"id":5,"name":"Build","status":"completed","conclusion":"success","html_url":"https://github.com/owner/repo/actions/runs/3","steps":[{"name":"Compile","number":1,"status":"completed","conclusion":"success"}]}]}"#.into()),
        ]);
        let client = client(base);
        assert_eq!(client.workflows(1).await.unwrap().workflows[0].name, "CI");
        assert_eq!(client.runs(Some(9), 2).await.unwrap().total_count, 0);
        assert_eq!(
            client.jobs(3, 1).await.unwrap().jobs[0].steps[0].name,
            "Compile"
        );
        thread.join().unwrap();
        let requests: Vec<_> = requests.try_iter().collect();
        assert!(requests[0].starts_with("GET /workflows?per_page=100&page=1 "));
        assert!(requests[0]
            .to_lowercase()
            .contains("authorization: bearer test-token"));
        assert!(requests[1].starts_with("GET /workflows/9/runs?per_page=30&page=2 "));
        assert!(requests[2].starts_with("GET /runs/3/jobs?per_page=100&page=1&filter=latest "));
    }

    #[tokio::test]
    async fn mutations_use_post_and_preserve_dispatch_inputs() {
        let (base, requests, thread) = server(vec![(204, String::new(), String::new()); 4]);
        let client = client(base);
        let inputs = serde_json::json!({"release": "v1.2.3", "dry_run": true})
            .as_object()
            .unwrap()
            .clone();
        client
            .mutate(ActionsMutation::Dispatch {
                workflow_id: 9,
                git_ref: " main ".into(),
                inputs,
            })
            .await
            .unwrap();
        client
            .mutate(ActionsMutation::Rerun { run_id: 3 })
            .await
            .unwrap();
        client
            .mutate(ActionsMutation::RerunFailed { run_id: 3 })
            .await
            .unwrap();
        client
            .mutate(ActionsMutation::Cancel { run_id: 3 })
            .await
            .unwrap();
        thread.join().unwrap();
        let requests: Vec<_> = requests.try_iter().collect();
        assert!(requests[0].starts_with("POST /workflows/9/dispatches "));
        let body: serde_json::Value =
            serde_json::from_str(requests[0].split("\r\n\r\n").nth(1).unwrap()).unwrap();
        assert_eq!(body["ref"], "main");
        assert_eq!(body["inputs"]["dry_run"], true);
        for (request, path) in requests[1..]
            .iter()
            .zip(["rerun", "rerun-failed-jobs", "cancel"])
        {
            assert!(request.starts_with(&format!("POST /runs/3/{path} ")));
        }
    }

    #[tokio::test]
    async fn surfaces_permission_errors_without_credentials() {
        let (base, _, thread) = server(vec![(
            403,
            String::new(),
            r#"{"message":"Resource not accessible by personal access token"}"#.into(),
        )]);
        let error = client(base).runs(None, 1).await.unwrap_err().to_string();
        thread.join().unwrap();
        assert!(error.contains("Actions read/write permission"));
        assert!(!error.contains("test-token"));
    }

    #[tokio::test]
    async fn log_redirect_does_not_forward_token_and_caps_preview() {
        let (download, download_requests, download_thread) =
            server(vec![(200, String::new(), "x".repeat(2 * 1024 * 1024 + 20))]);
        let (base, _, thread) = server(vec![(
            302,
            format!("Location: {download}/log.txt\r\n"),
            String::new(),
        )]);
        let log = client(base).logs(5).await.unwrap();
        thread.join().unwrap();
        download_thread.join().unwrap();
        assert!(log.truncated);
        assert_eq!(log.text.len(), 2 * 1024 * 1024);
        assert!(!download_requests
            .recv()
            .unwrap()
            .to_lowercase()
            .contains("authorization:"));
    }
}
