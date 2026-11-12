import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  CheckCircle2,
  Circle,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  X,
  XCircle,
} from "lucide-react";
import * as ipc from "@/lib/ipc";
import { useAccountStore } from "@/features/accounts/store";
import { confirmAction, useConfirmStore } from "@/lib/confirm";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useActionsQuery } from "./useActionsQuery";

const buttonClass =
  "inline-flex items-center justify-center gap-1.5 rounded border border-border px-2 py-1.5 text-xs hover:bg-accent disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const inputClass =
  "rounded border border-border bg-background px-2 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary";

function isGitHubRemote(remote: ipc.RemoteInfo): boolean {
  try {
    return (
      new URL(remote.url.replace(/^git@github\.com:/, "https://github.com/"))
        .hostname === "github.com"
    );
  } catch {
    return false;
  }
}

async function openGitHub(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com")
      return;
    const { open } = await import("@tauri-apps/plugin-shell");
    await open(url);
  } catch (error) {
    notify.error(error);
  }
}

function Status({
  status,
  conclusion,
}: {
  status: string;
  conclusion: string | null;
}) {
  const { t } = useTranslation();
  const value = conclusion ?? status;
  const success = value === "success";
  const failed = [
    "failure",
    "timed_out",
    "startup_failure",
    "action_required",
  ].includes(value);
  const running = status === "in_progress";
  const Icon = success
    ? CheckCircle2
    : failed
      ? XCircle
      : running
        ? Loader2
        : Circle;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[11px]",
        success
          ? "text-emerald-500"
          : failed
            ? "text-red-500"
            : running
              ? "text-amber-500"
              : "text-muted-foreground",
      )}
    >
      <Icon className={cn("size-3.5 shrink-0", running && "animate-spin")} />
      {t(`githubActions.status.${value}`, value.replaceAll("_", " "))}
    </span>
  );
}

export function GitHubActionsDialog({
  repoPath,
  accountId,
  branchName,
  onClose,
}: {
  repoPath: string;
  accountId: string | null;
  branchName?: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accounts = useAccountStore((state) => state.accounts);
  const githubAccounts = accounts.filter(
    (account) => account.provider === "github",
  );
  const [selectedAccount, setSelectedAccount] = useState(
    () =>
      githubAccounts.find((account) => account.id === accountId)?.id ??
      githubAccounts[0]?.id ??
      "",
  );
  const [remotes, setRemotes] = useState<ipc.RemoteInfo[]>([]);
  const [remoteName, setRemoteName] = useState("");
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const dialogRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const context = useMemo(
    () => ({
      repo_path: repoPath,
      account_id: selectedAccount,
      remote_name: remoteName,
    }),
    [repoPath, selectedAccount, remoteName],
  );
  useEffect(() => {
    let cancelled = false;
    ipc.git
      .remotes(repoPath)
      .then((items) => {
        if (cancelled) return;
        const github = items.filter(isGitHubRemote);
        setRemotes(github);
        setRemoteName(
          github.find((remote) => remote.name === "origin")?.name ??
            github[0]?.name ??
            "",
        );
      })
      .catch((error) => {
        if (!cancelled) setRemoteError(notify.fromError(error));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repoPath]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      // Confirm dialogs use Escape themselves; let their handler take precedence.
      if (useConfirmStore.getState().open) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
      if (event.key !== "Tab") return;
      const items = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), select:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
        ) ?? [],
      ).filter((item) => item.getClientRects().length);
      const first = items[0];
      const last = items[items.length - 1];
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === dialogRef.current)
      ) {
        event.preventDefault();
        last?.focus();
      }
      if (
        !event.shiftKey &&
        (document.activeElement === last ||
          document.activeElement === dialogRef.current)
      ) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => {
      window.removeEventListener("keydown", keydown);
      previous?.focus();
    };
  }, []);
  const accountExists = githubAccounts.some(
    (account) => account.id === selectedAccount,
  );
  return createPortal(
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="github-actions-title"
        onClick={(event) => event.stopPropagation()}
        className="flex h-[85vh] max-h-[900px] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-2xl outline-none"
      >
        <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <Play className="size-4 text-primary" />
          <h2
            id="github-actions-title"
            className="mr-auto text-sm font-semibold"
          >
            GitHub Actions
          </h2>
          <select
            aria-label={t("githubActions.account", "GitHub account")}
            value={accountExists ? selectedAccount : ""}
            onChange={(event) => setSelectedAccount(event.target.value)}
            className={inputClass}
          >
            {!accountExists && (
              <option value="">
                {t("githubActions.chooseAccount", "Choose a GitHub account")}
              </option>
            )}
            {githubAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.username}
              </option>
            ))}
          </select>
          {remotes.length > 0 && (
            <select
              aria-label={t("githubActions.remote", "Remote")}
              className={inputClass}
              value={remoteName}
              onChange={(event) => setRemoteName(event.target.value)}
            >
              {remotes.map((remote) => (
                <option key={remote.name} value={remote.name}>
                  {remote.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close", "Close")}
            className="rounded p-1 hover:bg-accent"
          >
            <X className="size-4" />
          </button>
        </header>
        {loading ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t("common.loading", "Loading...")}
          </p>
        ) : remoteError ? (
          <p role="alert" className="p-6 text-sm text-destructive">
            {remoteError}
          </p>
        ) : !remoteName ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t(
              "githubActions.noRemote",
              "Add a github.com remote to this repository to use GitHub Actions.",
            )}
          </p>
        ) : !accountExists ? (
          <p className="p-6 text-sm text-muted-foreground">
            {t(
              "githubActions.noAccount",
              "Connect a GitHub account in Accounts, then reopen this panel.",
            )}
          </p>
        ) : (
          <ActionsContent
            key={`${repoPath}:${remoteName}:${selectedAccount}`}
            context={context}
            initialRef={branchName ?? ""}
          />
        )}
      </section>
    </div>,
    document.body,
  );
}

function ActionsContent({
  context,
  initialRef,
}: {
  context: ipc.GitHubActionsContext;
  initialRef: string;
}) {
  const { t } = useTranslation();
  const [workflowId, setWorkflowId] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const mutationPending = useRef(false);
  const [manualRefresh, setManualRefresh] = useState(0);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [gitRef, setGitRef] = useState(initialRef);
  const [inputs, setInputs] = useState("{}");
  const [formError, setFormError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const loadOverview = useCallback(
    () => ipc.githubActions.overview(context),
    [context],
  );
  const overviewQuery = useActionsQuery(loadOverview);
  const overview = overviewQuery.data;
  const loadRuns = useCallback(
    () => ipc.githubActions.runs(context, workflowId, page),
    [context, workflowId, page],
  );
  const runsQuery = useActionsQuery(loadRuns, {
    pollInterval: 15000,
    paused: busy,
  });
  const runs = runsQuery.data?.workflow_runs ?? [];
  const total = runsQuery.data?.total_count ?? 0;
  const loading = runsQuery.loading;
  const error = overviewQuery.error ?? runsQuery.error;
  const selectedRunId = runs.some((run) => run.id === selectedId)
    ? selectedId
    : runs[0]?.id;
  function refreshAll() {
    setManualRefresh((value) => value + 1);
    overviewQuery.reload();
    runsQuery.reload();
  }
  const selectedRun = runs.find((run) => run.id === selectedRunId);
  const selectedWorkflow = overview?.workflows.find(
    (workflow) => workflow.id === workflowId,
  );
  async function mutate(
    mutation: ipc.GitHubActionsMutation,
    description: string,
  ) {
    if (mutationPending.current) return;
    mutationPending.current = true;
    setBusy(true);
    try {
      if (
        !(await confirmAction({
          description,
          variant: mutation.kind === "cancel" ? "warning" : "default",
        }))
      )
        return;
      if (!alive.current) return;
      await ipc.githubActions.mutate(context, mutation);
      if (!alive.current) return;
      notify.success(
        t(
          "githubActions.requestAccepted",
          "GitHub accepted the request. Status may take a few seconds to update.",
        ),
      );
      setDispatchOpen(false);
      runsQuery.reload();
    } catch (reason) {
      if (alive.current) notify.error(reason);
    } finally {
      mutationPending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function dispatch(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);
    try {
      const parsed: unknown = JSON.parse(inputs);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error(
          t("githubActions.invalidInputs", "Inputs must be a JSON object."),
        );
      if (Object.keys(parsed).length > 25)
        throw new Error(
          t("githubActions.tooManyInputs", "Use at most 25 workflow inputs."),
        );
      if (!workflowId || !gitRef.trim()) return;
      void mutate(
        {
          kind: "dispatch",
          workflow_id: workflowId,
          git_ref: gitRef.trim(),
          inputs: parsed as Record<string, unknown>,
        },
        t("githubActions.confirmDispatch", "Run {{workflow}} on {{ref}}?", {
          workflow: selectedWorkflow?.name,
          ref: gitRef.trim(),
        }),
      );
    } catch (reason) {
      setFormError(notify.fromError(reason));
    }
  }
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-3">
        <span className="mr-auto truncate text-xs text-muted-foreground">
          {overview?.repository ?? context.remote_name}
        </span>
        <select
          disabled={busy}
          aria-label={t("githubActions.workflow", "Workflow")}
          value={workflowId ?? ""}
          className={cn(inputClass, "max-w-64")}
          onChange={(event) => {
            setWorkflowId(
              event.target.value ? Number(event.target.value) : null,
            );
            setPage(1);
            setSelectedId(null);
            setDispatchOpen(false);
          }}
        >
          <option value="">
            {t("githubActions.allWorkflows", "All workflows")}
          </option>
          {overview?.workflows.map((workflow) => (
            <option key={workflow.id} value={workflow.id}>
              {workflow.name}
              {workflow.state === "active" ? "" : ` (${workflow.state})`}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={buttonClass}
          disabled={
            !selectedWorkflow || selectedWorkflow.state !== "active" || busy
          }
          onClick={() => setDispatchOpen((value) => !value)}
        >
          <Play className="size-3.5" />
          {t("githubActions.runWorkflow", "Run workflow")}
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={runsQuery.refreshing || overviewQuery.refreshing || busy}
          onClick={refreshAll}
          aria-label={t("actions.refresh", "Refresh")}
        >
          <RefreshCw
            className={cn("size-3.5", runsQuery.refreshing && "animate-spin")}
          />
        </button>
      </div>
      {dispatchOpen && (
        <form
          onSubmit={dispatch}
          className="shrink-0 space-y-2 border-b border-border bg-muted/20 p-3"
        >
          <p className="text-xs text-muted-foreground">
            {t(
              "githubActions.dispatchHint",
              "The workflow must enable workflow_dispatch. Use a branch or tag and provide any required inputs.",
            )}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs">
              {t("githubActions.ref", "Branch / tag")}
              <input
                required
                value={gitRef}
                onChange={(event) => setGitRef(event.target.value)}
                className={inputClass}
                placeholder="main"
                disabled={busy}
              />
            </label>
            <label className="flex min-w-56 flex-1 flex-col gap-1 text-xs">
              {t("githubActions.inputs", "Workflow inputs (JSON)")}
              <textarea
                rows={2}
                value={inputs}
                onChange={(event) => setInputs(event.target.value)}
                className={cn(inputClass, "font-mono")}
                disabled={busy}
              />
            </label>
            <button
              type="submit"
              className={buttonClass}
              disabled={busy || !gitRef.trim()}
            >
              {busy ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <Play className="size-3" />
              )}
              {t("githubActions.runWorkflow", "Run workflow")}
            </button>
          </div>
          {formError && (
            <p role="alert" className="text-xs text-destructive">
              {formError}
            </p>
          )}
        </form>
      )}
      {error && (
        <p
          role="alert"
          className="shrink-0 border-b border-border p-3 text-xs text-destructive"
        >
          {error}
        </p>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="flex h-1/2 min-h-0 w-full flex-col border-b border-border md:h-auto md:w-[42%] md:border-b-0 md:border-r">
          <div className="min-h-0 flex-1 overflow-auto">
            {!runs.length && !error && (
              <p className="p-6 text-xs text-muted-foreground">
                {loading
                  ? t("common.loading", "Loading...")
                  : t("githubActions.noRuns", "No workflow runs found.")}
              </p>
            )}
            {runs.map((run) => (
              <button
                type="button"
                key={run.id}
                aria-pressed={selectedRunId === run.id}
                onClick={() => setSelectedId(run.id)}
                className={cn(
                  "block w-full border-b border-border/50 px-3 py-3 text-left hover:bg-accent",
                  selectedRunId === run.id && "bg-accent",
                )}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium">
                    {run.display_title || run.name}
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    #{run.run_number}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Status status={run.status} conclusion={run.conclusion} />
                  <span className="truncate text-[11px] text-muted-foreground">
                    {run.name} · {run.head_branch ?? run.head_sha.slice(0, 7)} ·{" "}
                    {run.event}
                  </span>
                </div>
                <time className="mt-1 block text-[10px] text-muted-foreground">
                  {new Date(run.created_at).toLocaleString()}
                </time>
              </button>
            ))}
          </div>
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border p-2 text-xs">
            <button
              type="button"
              className={buttonClass}
              disabled={page <= 1 || runsQuery.refreshing}
              onClick={() => setPage((value) => value - 1)}
            >
              {t("githubActions.previous", "Previous")}
            </button>
            <span>
              {page} / {Math.max(1, Math.ceil(total / 30))}
            </span>
            <button
              type="button"
              className={buttonClass}
              disabled={page * 30 >= total || runsQuery.refreshing}
              onClick={() => setPage((value) => value + 1)}
            >
              {t("githubActions.next", "Next")}
            </button>
          </div>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selectedRun ? (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border p-3">
                <span className="mr-auto text-xs">
                  #{selectedRun.run_number} · {selectedRun.head_sha.slice(0, 7)}{" "}
                  · {t("githubActions.attempt", "Attempt")}{" "}
                  {selectedRun.run_attempt}
                </span>
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => {
                    void openGitHub(selectedRun.html_url);
                  }}
                  title={t("githubActions.openGitHub", "Open on GitHub")}
                  aria-label={t("githubActions.openGitHub", "Open on GitHub")}
                >
                  <ExternalLink className="size-3" />
                </button>
                {selectedRun.status === "completed" ? (
                  <>
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => {
                        void mutate(
                          { kind: "rerun", run_id: selectedRun.id },
                          t(
                            "githubActions.confirmRerun",
                            "Re-run all jobs in run #{{number}}?",
                            { number: selectedRun.run_number },
                          ),
                        );
                      }}
                    >
                      <RotateCcw className="size-3" />
                      {t("githubActions.rerun", "Re-run")}
                    </button>
                    {["failure", "timed_out", "cancelled"].includes(
                      selectedRun.conclusion ?? "",
                    ) && (
                      <button
                        type="button"
                        className={buttonClass}
                        disabled={busy}
                        onClick={() => {
                          void mutate(
                            { kind: "rerun_failed", run_id: selectedRun.id },
                            t(
                              "githubActions.confirmRerunFailed",
                              "Re-run failed jobs in run #{{number}}?",
                              { number: selectedRun.run_number },
                            ),
                          );
                        }}
                      >
                        {t("githubActions.failedJobs", "Re-run failed jobs")}
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    className={cn(
                      buttonClass,
                      "text-red-600 dark:text-red-400 hover:bg-red-500/10",
                    )}
                    disabled={busy}
                    onClick={() => {
                      void mutate(
                        { kind: "cancel", run_id: selectedRun.id },
                        t(
                          "githubActions.confirmCancel",
                          "Cancel run #{{number}}?",
                          { number: selectedRun.run_number },
                        ),
                      );
                    }}
                  >
                    <Square className="size-3" />
                    {t("githubActions.cancelRun", "Cancel run")}
                  </button>
                )}
              </div>
              <RunJobs
                key={`${selectedRun.id}:${selectedRun.run_attempt}`}
                context={context}
                run={selectedRun}
                refresh={runsQuery.data}
                manualRefresh={manualRefresh}
              />
            </>
          ) : (
            <p className="p-6 text-xs text-muted-foreground">
              {t(
                "githubActions.selectRun",
                "Select a workflow run to view jobs and logs.",
              )}
            </p>
          )}
        </div>
      </div>
      <p className="shrink-0 border-t border-border px-3 py-2 text-[10px] text-muted-foreground">
        {t(
          "githubActions.permissionHint",
          "Refreshes every 15 seconds. Token permissions: Actions read to view; Actions write to run, re-run or cancel.",
        )}
      </p>
    </>
  );
}

function RunJobs({
  context,
  run,
  refresh,
  manualRefresh,
}: {
  context: ipc.GitHubActionsContext;
  run: ipc.GitHubWorkflowRun;
  refresh: unknown;
  manualRefresh: number;
}) {
  const { t } = useTranslation();
  const [selectedJob, setSelectedJob] = useState<number | null>(null);
  // A finished run is immutable. Load its jobs once, or when explicitly refreshed.
  const loadJobs = useCallback(
    () => ipc.githubActions.jobs(context, run.id),
    [context, run.id],
  );
  const {
    data: jobs,
    error,
    loading,
    reload: reloadJobs,
  } = useActionsQuery(loadJobs);
  const previous = useRef({ refresh, manualRefresh, status: run.status });
  useEffect(() => {
    const before = previous.current;
    const runUpdated = before.refresh !== refresh;
    if (
      before.manualRefresh !== manualRefresh ||
      (runUpdated &&
        (before.status !== "completed" || run.status !== "completed" || error))
    )
      reloadJobs();
    previous.current = { refresh, manualRefresh, status: run.status };
  }, [refresh, manualRefresh, run.status, error, reloadJobs]);
  const loadLog = useCallback(
    () =>
      selectedJob
        ? ipc.githubActions.logs(context, selectedJob)
        : Promise.resolve(null),
    [context, selectedJob],
  );
  const logQuery = useActionsQuery(loadLog);
  const log = logQuery.data;
  const logError = logQuery.error;
  const logLoading = logQuery.loading;
  const job = jobs?.find((item) => item.id === selectedJob);
  return (
    <div className="min-h-0 flex-1 overflow-auto p-3">
      {error && (
        <p role="alert" className="mb-3 text-xs text-destructive">
          {error}
        </p>
      )}
      {!jobs?.length && !error && (
        <p className="text-xs text-muted-foreground">
          {loading
            ? t("common.loading", "Loading...")
            : t("githubActions.noJobs", "Jobs have not been created yet.")}
        </p>
      )}
      <div className="space-y-2">
        {jobs?.map((item) => (
          <details key={item.id} className="rounded border border-border">
            <summary className="cursor-pointer p-2 text-xs">
              <span className="mr-2 font-medium">{item.name}</span>
              <Status status={item.status} conclusion={item.conclusion} />
            </summary>
            <div className="space-y-2 border-t border-border p-2">
              {item.steps.map((step) => (
                <div
                  key={step.number}
                  className="flex items-center justify-between gap-3 text-xs"
                >
                  <span>
                    {step.number}. {step.name}
                  </span>
                  <Status status={step.status} conclusion={step.conclusion} />
                </div>
              ))}
              <button
                type="button"
                className={buttonClass}
                disabled={
                  item.status !== "completed" ||
                  (item.id === selectedJob && logQuery.refreshing)
                }
                onClick={() => {
                  if (selectedJob === item.id) logQuery.reload();
                  else setSelectedJob(item.id);
                }}
              >
                {t("githubActions.viewLogs", "View logs")}
              </button>
              {item.status !== "completed" && (
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    "githubActions.logsAfterJob",
                    "Logs are available after the job finishes. Open GitHub for live logs.",
                  )}
                </p>
              )}
            </div>
          </details>
        ))}
      </div>
      {selectedJob && (
        <div className="mt-4 rounded border border-border">
          <div className="flex items-center justify-between gap-2 border-b border-border p-2 text-xs">
            <span className="truncate font-medium">
              {job?.name} · {t("githubActions.logs", "Logs")}
            </span>
            <button
              type="button"
              className={buttonClass}
              disabled={logQuery.refreshing}
              aria-label={t("githubActions.refreshLogs", "Refresh logs")}
              onClick={logQuery.reload}
            >
              <RefreshCw
                className={cn("size-3", logQuery.refreshing && "animate-spin")}
              />
            </button>
          </div>
          {logError && (
            <p role="alert" className="p-3 text-xs text-destructive">
              {logError}
            </p>
          )}
          {logLoading ? (
            <p className="p-3 text-xs text-muted-foreground">
              {t("common.loading", "Loading...")}
            </p>
          ) : (
            log && (
              <>
                {log.truncated && (
                  <p className="p-2 text-xs text-amber-500">
                    {t(
                      "githubActions.logTruncated",
                      "Showing the first 2 MB. Open GitHub to view the complete log.",
                    )}
                  </p>
                )}
                <pre
                  tabIndex={0}
                  className="max-h-96 overflow-auto whitespace-pre p-3 font-mono text-[11px] select-text"
                >
                  {log.text ||
                    t("githubActions.emptyLog", "This job has no log output.")}
                </pre>
              </>
            )
          )}
        </div>
      )}
    </div>
  );
}
