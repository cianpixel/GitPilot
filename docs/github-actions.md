# GitHub Actions in GitPilot

Open a repository and click **Actions** in the repository toolbar. Choose a
GitHub account and remote. The panel supports github.com HTTPS and SSH remotes.
GitLab and GitHub Enterprise remotes are not supported by this panel.

- Filter runs by workflow and page through run history.
- Select a run to inspect jobs and individual step statuses.
- Expand a completed job and choose **View logs**. The preview includes up to
  2 MB; use **Open on GitHub** for complete or live logs.
- Select an active workflow and choose **Run workflow**. Enter a branch or tag
  and a JSON object containing any required inputs. The workflow must declare
  `workflow_dispatch` on GitHub; otherwise GitHub rejects the request.
- Completed runs can be re-run, including only failed jobs. Unfinished runs
  can be cancelled. GitPilot asks for confirmation before each action.

Run status refreshes every 15 seconds while the app is visible, after the
previous request completes. Retries back off to at most once every two minutes
on errors. Workflow metadata and completed jobs refresh only when needed or
when you click Refresh. API errors are
shown in the panel, including permission and rate-limit errors. A successful
request may take a few seconds to appear in GitHub's run list.

Use an account that has access to the selected repository. Fine-grained tokens
need **Actions: read** to view runs and logs, or **Actions: write** to dispatch,
re-run and cancel. Classic tokens need the `repo` scope for private repositories.
If access is denied, update the token through GitPilot's account settings.
Tokens are read from the OS keyring in Rust and are not sent to the frontend.

API references: [workflows](https://docs.github.com/en/rest/actions/workflows),
[workflow runs](https://docs.github.com/en/rest/actions/workflow-runs), and
[workflow jobs and logs](https://docs.github.com/en/rest/actions/workflow-jobs).
