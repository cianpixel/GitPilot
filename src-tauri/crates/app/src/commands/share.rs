//! Share commands: list remote repos, create new remote repo, push to remote.

use crate::commands::{CommandError, CommandResult};
use crate::state::AppState;
use gitpilot_accounts::{KeyringStore, Provider as AccountProvider};
use gitpilot_db as db;
use gitpilot_git_core as gc;
use gitpilot_git_providers::{CreateRepoInput, Provider as GitProvider, RemoteRepo};
use secrecy::ExposeSecret;
use serde::Deserialize;
use tauri::State;
use uuid::Uuid;

/// Resolve the token for a given account.
fn resolve_token(
    state: &AppState,
    account_id: &str,
) -> CommandResult<(gitpilot_accounts::Account, String)> {
    let id = Uuid::parse_str(account_id)
        .map_err(|_| CommandError::Invalid("invalid account id".into()))?;
    let acct = db::accounts::get(&state.db, id)?.ok_or(CommandError::NotFound)?;
    let store = KeyringStore::new();
    // Dual-key fallback (commented out):
    // let secret = match store.get(&acct.keyring_key) {
    //     Ok(s) => s,
    //     Err(_) => {
    //         let alt_key = if acct.keyring_key.starts_with("gitpilot:") {
    //             acct.keyring_key.strip_prefix("gitpilot:").unwrap_or(&acct.keyring_key).to_string()
    //         } else {
    //             format!("gitpilot:{}", acct.keyring_key)
    //         };
    //         store
    //             .get(&alt_key)
    //             .map_err(|e| CommandError::Auth(format!("keyring error: {e}")))?
    //     }
    // };
    let secret = store
        .get(&acct.keyring_key)
        .map_err(|e| CommandError::Auth(format!("keyring error: {e}")))?;
    Ok((acct, secret.expose_secret().to_string()))
}

#[derive(Debug, Deserialize)]
pub struct ListRemoteReposInput {
    pub account_id: String,
}

#[tauri::command]
pub async fn list_remote_repos(
    state: State<'_, AppState>,
    input: ListRemoteReposInput,
) -> CommandResult<Vec<RemoteRepo>> {
    let (acct, token) = resolve_token(&state, &input.account_id)?;
    let secret = secrecy::SecretString::from(token);

    let result = match acct.provider {
        AccountProvider::Github => {
            let provider = gitpilot_git_providers::GitHubProvider::new();
            provider.list_repos(&secret).await
        }
        AccountProvider::Gitlab => {
            let provider = gitpilot_git_providers::GitLabProvider::gitlab_com();
            provider.list_repos(&secret).await
        }
    };
    result.map_err(|e| CommandError::Auth(e.to_string()))
}

#[derive(Debug, Deserialize)]
pub struct CreateRemoteRepoInput {
    pub account_id: String,
    pub name: String,
    pub description: Option<String>,
    #[serde(default = "default_true")]
    pub private: bool,
}

fn default_true() -> bool {
    true
}

#[tauri::command]
pub async fn create_remote_repo(
    state: State<'_, AppState>,
    input: CreateRemoteRepoInput,
) -> CommandResult<RemoteRepo> {
    let (acct, token) = resolve_token(&state, &input.account_id)?;
    let secret = secrecy::SecretString::from(token);
    let create_input = CreateRepoInput {
        name: input.name,
        description: input.description,
        private: input.private,
    };

    let result = match acct.provider {
        AccountProvider::Github => {
            let provider = gitpilot_git_providers::GitHubProvider::new();
            provider.create_repo(&secret, create_input).await
        }
        AccountProvider::Gitlab => {
            let provider = gitpilot_git_providers::GitLabProvider::gitlab_com();
            provider.create_repo(&secret, create_input).await
        }
    };
    result.map_err(|e| CommandError::Auth(e.to_string()))
}

#[derive(Debug, Deserialize)]
pub struct ShareRepoInput {
    pub repo_path: String,
    pub account_id: String,
    pub remote_name: Option<String>,
    pub new_repo_name: Option<String>,
    pub new_repo_description: Option<String>,
    #[serde(default = "default_true")]
    pub new_repo_private: bool,
}

#[allow(dead_code)]
fn default_true_share() -> bool {
    true
}

#[tauri::command]
pub async fn share_repo(
    state: State<'_, AppState>,
    input: ShareRepoInput,
) -> CommandResult<gc::PushResult> {
    let (acct, token) = resolve_token(&state, &input.account_id)?;
    let _secret = secrecy::SecretString::from(token.clone());

    // Get current branch
    let handle = gc::RepoHandle::open(&input.repo_path)?;
    let branch = gc::branch::current(&handle)?;

    // Determine remote URL and name
    let remote_name = input.remote_name.unwrap_or_else(|| "origin".to_string());

    // Check if remote exists
    let remotes = gc::list_remotes(&handle)?;
    let remote_exists = remotes.iter().any(|r| r.name == remote_name);

    if remote_exists {
        // Remote exists, just push
        let branch_name = branch
            .name
            .ok_or_else(|| CommandError::Invalid("no current branch".into()))?;
        let creds = gc::Credentials {
            ssh_agent: false,
            ssh_username: None,
            https_username: Some(match acct.provider {
                AccountProvider::Github => "x-access-token".to_string(),
                AccountProvider::Gitlab => "oauth2".to_string(),
            }),
            https_password: Some(token.clone()),
        };
        let opts = gc::PushOpts {
            remote: remote_name.clone(),
            branch: branch_name.clone(),
            force: false,
            set_upstream: true,
        };
        return Ok(
            tokio::task::spawn_blocking(move || gc::ops::push(&handle, opts, &creds))
                .await
                .map_err(|e| CommandError::Internal(e.to_string()))??,
        );
    }

    // Remote doesn't exist - create new repo on provider
    let repo_name = input.new_repo_name.ok_or_else(|| {
        CommandError::Invalid("new_repo_name is required when remote doesn't exist".into())
    })?;

    let secret_for_api = secrecy::SecretString::from(token.clone());
    let create_input = CreateRepoInput {
        name: repo_name.clone(),
        description: input.new_repo_description.clone(),
        private: input.new_repo_private,
    };

    // Try to create repo on the provider (if it doesn't already exist)
    let _ = match acct.provider {
        AccountProvider::Github => {
            gitpilot_git_providers::GitHubProvider::new()
                .create_repo(&secret_for_api, create_input)
                .await
        }
        AccountProvider::Gitlab => {
            gitpilot_git_providers::GitLabProvider::gitlab_com()
                .create_repo(&secret_for_api, create_input)
                .await
        }
    };

    // Construct remote URL
    let remote_url = match acct.provider {
        AccountProvider::Github => {
            format!("https://github.com/{}/{}.git", acct.username, repo_name)
        }
        AccountProvider::Gitlab => {
            format!("https://gitlab.com/{}/{}.git", acct.username, repo_name)
        }
    };

    // Add remote
    gc::add_remote(&handle, &remote_name, &remote_url)?;

    // Push
    let branch_name = branch
        .name
        .ok_or_else(|| CommandError::Invalid("no current branch".into()))?;
    let creds = gc::Credentials {
        ssh_agent: false,
        ssh_username: None,
        https_username: Some(match acct.provider {
            AccountProvider::Github => "x-access-token".to_string(),
            AccountProvider::Gitlab => "oauth2".to_string(),
        }),
        https_password: Some(token.clone()),
    };
    let opts = gc::PushOpts {
        remote: remote_name,
        branch: branch_name,
        force: false,
        set_upstream: true,
    };
    let result: gc::PushResult =
        tokio::task::spawn_blocking(move || gc::ops::push(&handle, opts, &creds))
            .await
            .map_err(|e| CommandError::Internal(e.to_string()))??;

    // Validate push result
    if result.updated_refs.iter().any(|r| r.rejection.is_some()) {
        let failures: Vec<String> = result
            .updated_refs
            .iter()
            .filter_map(|r| r.rejection.clone())
            .collect();
        return Err(CommandError::Push(format!(
            "Push rejected: {}",
            failures.join("; ")
        )));
    }

    Ok(result)
}
