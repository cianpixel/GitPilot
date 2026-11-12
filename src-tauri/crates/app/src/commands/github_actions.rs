use crate::commands::{blocking, CommandError, CommandResult};
use crate::state::AppState;
use gitpilot_accounts::{KeyringStore, Provider};
use gitpilot_git_providers::github_actions::{self as actions, GitHubActions};
use serde::{Deserialize, Serialize};
use tauri::State;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
pub struct ActionsContext {
    pub repo_path: String,
    pub account_id: String,
    pub remote_name: String,
}

async fn client(
    state: &AppState,
    context: ActionsContext,
) -> CommandResult<(String, GitHubActions)> {
    let db = state.db.clone();
    blocking(move || {
        let id = Uuid::parse_str(&context.account_id)
            .map_err(|_| CommandError::Invalid("Invalid account id".into()))?;
        let account = gitpilot_db::accounts::get(&db, id)?.ok_or(CommandError::NotFound)?;
        if account.provider != Provider::Github {
            return Err(CommandError::Invalid(
                "Choose a GitHub account for GitHub Actions".into(),
            ));
        }
        let repo = gitpilot_git_core::RepoHandle::open(&context.repo_path)?;
        let remotes = gitpilot_git_core::list_remotes(&repo)?;
        let remote = remotes
            .iter()
            .find(|remote| remote.name == context.remote_name)
            .ok_or_else(|| CommandError::Invalid("Remote no longer exists".into()))?;
        let repository = actions::repository_from_remote(&remote.url)?;
        let token = KeyringStore::new().get(&account.keyring_key).map_err(|_| {
            CommandError::Auth("Reconnect your GitHub account to access Actions".into())
        })?;
        let client = GitHubActions::new(&repository, token)?;
        Ok((repository, client))
    })
    .await
}

#[derive(Serialize)]
pub struct ActionsOverview {
    repository: String,
    workflows: Vec<actions::Workflow>,
}

#[tauri::command]
pub async fn github_actions_overview(
    state: State<'_, AppState>,
    context: ActionsContext,
) -> CommandResult<ActionsOverview> {
    let (repository, client) = client(&state, context).await?;
    let mut workflows = Vec::new();
    let mut page = 1;
    loop {
        let result = client.workflows(page).await?;
        let count = result.workflows.len();
        workflows.extend(result.workflows);
        if count == 0 || workflows.len() as u64 >= result.total_count {
            break;
        }
        page += 1;
    }
    Ok(ActionsOverview {
        repository,
        workflows,
    })
}

#[tauri::command]
pub async fn github_actions_runs(
    state: State<'_, AppState>,
    context: ActionsContext,
    workflow_id: Option<u64>,
    page: u32,
) -> CommandResult<actions::WorkflowRuns> {
    let (_, client) = client(&state, context).await?;
    Ok(client.runs(workflow_id, page).await?)
}

#[tauri::command]
pub async fn github_actions_jobs(
    state: State<'_, AppState>,
    context: ActionsContext,
    run_id: u64,
) -> CommandResult<Vec<actions::WorkflowJob>> {
    let (_, client) = client(&state, context).await?;
    let mut jobs = Vec::new();
    let mut page = 1;
    loop {
        let result = client.jobs(run_id, page).await?;
        let count = result.jobs.len();
        jobs.extend(result.jobs);
        if count == 0 || jobs.len() as u64 >= result.total_count {
            break;
        }
        page += 1;
    }
    Ok(jobs)
}

#[tauri::command]
pub async fn github_actions_logs(
    state: State<'_, AppState>,
    context: ActionsContext,
    job_id: u64,
) -> CommandResult<actions::JobLog> {
    let (_, client) = client(&state, context).await?;
    Ok(client.logs(job_id).await?)
}

#[tauri::command]
pub async fn github_actions_mutate(
    state: State<'_, AppState>,
    context: ActionsContext,
    mutation: actions::ActionsMutation,
) -> CommandResult<()> {
    let (_, client) = client(&state, context).await?;
    Ok(client.mutate(mutation).await?)
}
