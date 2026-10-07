import { useState, useEffect, useMemo, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Globe, Lock, LockOpen, Search, X, GitBranch, AlertCircle, Loader2, CheckCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { useRepoStore } from "@/features/repos/store";
import { notify } from "@/lib/toast";
import { cn, formatBytes, cleanPath } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  /** If provided, use this repo instead of active repo. */
  initialRepoPath?: string;
  onPushed?: () => void;
}

export function ShareDialog({ open, onClose, repoPath, initialRepoPath, onPushed }: Props) {
  const { t } = useTranslation();
  const effectiveRepoPath = initialRepoPath ?? repoPath;
  const { accounts } = useAccountStore();
  const { repos } = useRepoStore();
  const activeRepoId = useRepoStore((s) => s.activeRepoId);
  const activeRepo = repos.find((r) => r.id === activeRepoId);
  const activeAccount = useAccountForRepo(activeRepoId);
  const currentAccount = accounts.find((a) => a.id === activeAccount?.id) ?? accounts[0] ?? null;

  const [step, setStep] = useState<"account" | "select" | "create">("account");
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [remoteRepos, setRemoteRepos] = useState<ipc.RemoteRepoView[]>([]);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingRepos, setLoadingRepos] = useState(false);
  // Cache remote repos by accountId - persists across tab/account switches
  const [cachedRepos, setCachedRepos] = useState<Record<string, ipc.RemoteRepoView[]>>({});

  // Form for creating new repo
  const [newRepoName, setNewRepoName] = useState("");
  const [newRepoDesc, setNewRepoDesc] = useState("");
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);

  // Check existing remotes
  const [hasRemote, setHasRemote] = useState(false);

  const loadRemoteRepos = useCallback(() => {
    if (!selectedAccountId) return;
    if (cachedRepos[selectedAccountId]) {
      setRemoteRepos(cachedRepos[selectedAccountId]);
      return;
    }
    setLoadingRepos(true);
    ipc.share.listRemoteRepos(selectedAccountId)
      .then((repos) => {
        setRemoteRepos(repos);
        setCachedRepos((prev) => ({ ...prev, [selectedAccountId]: repos }));
      })
      .catch((e) => {
        notify.error(notify.humanize(notify.fromError(e)));
      })
      .finally(() => {
        setLoadingRepos(false);
      });
  }, [selectedAccountId, cachedRepos]);

  // Derive repository default name directly from activeRepo or folder name
  const repoDefaultName = useMemo(() => {
    if (activeRepo?.name) return activeRepo.name;
    if (!effectiveRepoPath) return "";
    const parts = cleanPath(effectiveRepoPath).split("/").filter(Boolean);
    return parts[parts.length - 1] || "";
  }, [activeRepo?.name, effectiveRepoPath]);

  // Reset state on open, clear cache on close
  useEffect(() => {
    if (open) {
      setStep(currentAccount ? "create" : "account");
      setSelectedAccountId(currentAccount?.id ?? null);
      setFilter("");
      setBusy(false);
      setRemoteRepos([]);
      setNewRepoName(repoDefaultName);
      setNewRepoDesc("");
      setNewRepoPrivate(true);
      ipc.git.remotes(effectiveRepoPath).then((remotes) => {
        setHasRemote(remotes.length > 0);
      }).catch(() => {
        setHasRemote(false);
      });
    } else {
      setCachedRepos({});
      setRemoteRepos([]);
    }
  }, [open, effectiveRepoPath, currentAccount, repoDefaultName]);

  // Load remote repos in background as soon as dialog is open and account is selected
  useEffect(() => {
    if (open && selectedAccountId) {
      loadRemoteRepos();
    }
  }, [open, selectedAccountId, loadRemoteRepos]);

  const filteredRepos = useMemo(() => {
    if (!filter) return remoteRepos;
    const q = filter.toLowerCase();
    return remoteRepos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.full_name.toLowerCase().includes(q) ||
        (r.description?.toLowerCase().includes(q) ?? false),
    );
  }, [remoteRepos, filter]);

  async function handleSelectExisting(repo: ipc.RemoteRepoView) {
    if (!selectedAccountId) return;

    // Close modal immediately so user returns to workspace while push progresses
    onClose();

    useRepoStore.getState().setIsPushing(true);
    try {
      const remoteUrl = repo.html_url.endsWith(".git")
        ? repo.html_url
        : `${repo.html_url}.git`;

      const remotes = await ipc.git.remotes(effectiveRepoPath).catch(() => []);
      if (!remotes.some((r) => r.name === "origin")) {
        await ipc.git.addRemote(effectiveRepoPath, "origin", remoteUrl).catch(() => {});
      } else {
        await ipc.git.setRemoteUrl(effectiveRepoPath, "origin", remoteUrl, null).catch(() => {});
      }

      const branchInfo = await ipc.repos.branchInfo(effectiveRepoPath).catch(() => null);
      const branchName = branchInfo?.name || "main";

      await notify.promise(
        ipc.remote.push({
          repo_path: effectiveRepoPath,
          remote: "origin",
          branch: branchName,
          force: false,
          account_id: selectedAccountId,
        }),
        {
          loading: t("toolbar.pushing", { defaultValue: "Pushing…" }),
          success: t("share.pushed", `Pushed to ${repo.full_name}`),
          error: (err) =>
            `${t("toolbar.pushFailed", { defaultValue: "Push failed" })}: ${notify.humanize(notify.fromError(err))}`,
        },
      );
      onPushed?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      useRepoStore.getState().setIsPushing(false);
    }
  }

  async function handleCreateAndPush() {
    if (!selectedAccountId || !newRepoName.trim()) return;
    const account = accounts.find((a) => a.id === selectedAccountId);
    const repoName = newRepoName.trim();
    const providerLabel = account?.provider === "gitlab" ? "GitLab" : "GitHub";

    // Phase 1: Create remote repository
    setBusy(true);
    try {
      await notify.promise(
        ipc.share.createRemoteRepo({
          account_id: selectedAccountId,
          name: repoName,
          description: newRepoDesc.trim() || null,
          private: newRepoPrivate,
        }),
        {
          loading: t("share.creatingRepo", `Creating repository '${repoName}' on ${providerLabel}...`),
          success: t("share.createdRepoSuccess", `Repository '${repoName}' created on ${providerLabel}`),
          error: (err) => `${t("share.createRepoFailed", "Failed to create repository")}: ${notify.humanize(notify.fromError(err))}`,
        },
      );
    } catch {
      setBusy(false);
      return;
    }

    // Close modal immediately so user returns to workspace while push progresses
    onClose();

    // Phase 2: Add remote & push via push progress toast
    useRepoStore.getState().setIsPushing(true);
    try {
      const remoteUrl =
        account?.provider === "gitlab"
          ? `https://gitlab.com/${account.username}/${repoName}.git`
          : `https://github.com/${account?.username || ""}/${repoName}.git`;

      const remotes = await ipc.git.remotes(effectiveRepoPath).catch(() => []);
      if (!remotes.some((r) => r.name === "origin")) {
        await ipc.git.addRemote(effectiveRepoPath, "origin", remoteUrl).catch(() => {});
      } else {
        await ipc.git.setRemoteUrl(effectiveRepoPath, "origin", remoteUrl, null).catch(() => {});
      }

      const branchInfo = await ipc.repos.branchInfo(effectiveRepoPath).catch(() => null);
      const branchName = branchInfo?.name || "main";

      await notify.promise(
        ipc.remote.push({
          repo_path: effectiveRepoPath,
          remote: "origin",
          branch: branchName,
          force: false,
          account_id: selectedAccountId,
        }),
        {
          loading: t("toolbar.pushing", { defaultValue: "Pushing…" }),
          success: t("toolbar.pushed", { defaultValue: "Pushed to origin", remote: "origin" }).replace("{{remote}}", "origin"),
          error: (err) => `${t("toolbar.pushFailed", { defaultValue: "Push failed" })}: ${notify.humanize(notify.fromError(err))}`,
        },
        (updateLoading) =>
          ipc.onPushProgress((evt) => {
            if (evt.repo_path !== effectiveRepoPath) return;
            const stageName = evt.stage || "Writing objects";
            const pctStr = `${evt.percentage}%`;
            const countStr = evt.total > 0 ? ` (${evt.current}/${evt.total})` : "";
            const sizeStr = evt.bytes > 0 ? formatBytes(evt.bytes) : "";
            const detailStr = `${stageName}: ${pctStr}${countStr}${sizeStr ? ` • ${sizeStr}` : ""}`;
            updateLoading(
              t("toolbar.pushing", { defaultValue: "Pushing…" }),
              detailStr,
            );
          }),
      );
      onPushed?.();
    } catch {
      /* error toasted by promise */
    } finally {
      useRepoStore.getState().setIsPushing(false);
      setBusy(false);
    }
  }

  async function handlePushExisting() {
    if (!selectedAccountId) return;
    const branchInfo = await ipc.repos.branchInfo(effectiveRepoPath).catch(() => null);
    const branchName = branchInfo?.name || "main";

    // Close modal immediately so user returns to workspace while push progresses
    onClose();

    try {
      await notify.promise(
        ipc.remote.push({
          repo_path: effectiveRepoPath,
          remote: "origin",
          branch: branchName,
          force: false,
          account_id: selectedAccountId,
        }),
        {
          loading: t("toolbar.pushing", "Pushing…"),
          success: t("toolbar.pushed", "Pushed to origin"),
          error: (err) => `${t("toolbar.pushFailed", "Push failed")}: ${notify.humanize(notify.fromError(err))}`,
        },
        (updateLoading) =>
          ipc.onPushProgress((evt) => {
            if (evt.repo_path !== effectiveRepoPath) return;
            const pctStr = `${evt.percentage}%`;
            const sizeStr = evt.bytes > 0 ? formatBytes(evt.bytes) : "";
            const detailStr =
              evt.total > 0
                ? `${evt.current}/${evt.total} objects${sizeStr ? ` (${sizeStr})` : ""}`
                : sizeStr;
            updateLoading(
              `${t("toolbar.pushing", "Pushing…")} ${pctStr}`,
              detailStr || undefined,
            );
          }),
      );
      onPushed?.();
    } catch {
      /* error toasted */
    }
  }

  const account = accounts.find((a) => a.id === selectedAccountId);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="share-dialog"
          className="fixed inset-0 z-50 flex items-start justify-center pt-24"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" />
          <motion.div
            className="relative w-full max-w-2xl rounded-xl border bg-card shadow-2xl"
            initial={{ y: -20, opacity: 0, scale: 0.96 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: -10, opacity: 0, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.3, bounce: 0.15 }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <header className="flex items-center justify-between border-b px-5 py-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <Globe className="size-4" />
                {t("share.title", "Share to Remote")}
              </h2>
              <button
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </header>

            {/* Account selector (if multiple accounts) */}
            {accounts.length > 1 && step !== "account" && (
              <div className="border-b bg-muted/30 px-5 py-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t("share.account", "Account")}:
                  </span>
                  <select
                    value={selectedAccountId ?? ""}
                    onChange={(e) => setSelectedAccountId(e.target.value || null)}
                    className="flex-1 rounded-md border bg-background px-2 py-1 text-sm"
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.display_name} ({a.provider})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {/* Tabs */}
            <div className="flex gap-1 border-b bg-muted/30 px-5 pt-3">
              <button
                onClick={() => setStep("create")}
                className={cn(
                  "rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  step === "create"
                    ? "border-b-2 border-primary text-foreground font-semibold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("share.tabCreate", "Create New")}
              </button>
              <button
                onClick={() => setStep("select")}
                className={cn(
                  "rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                  step === "select"
                    ? "border-b-2 border-primary text-foreground font-semibold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("share.tabExisting", "Existing Repository")}
              </button>
              {hasRemote && (
                <button
                  onClick={() => {
                    setStep("account");
                    setHasRemote(false);
                  }}
                  className={cn(
                    "rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer",
                    "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("share.tabPush", "Push to Origin")}
                </button>
              )}
            </div>

            <div className="p-5">
              {/* Create new repo form */}
              {step === "create" && (
                <div className="space-y-4">
                  {account && (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{t("share.pushingWith", "Pushing with")}:</span>
                      <span className="font-medium text-foreground">
                        {account.display_name} ({account.provider})
                      </span>
                    </div>
                  )}

                  <div className="space-y-2">
                    <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {t("share.repoName", "Repository name")}
                    </label>
                    <input
                      value={newRepoName}
                      onChange={(e) => setNewRepoName(e.target.value)}
                      placeholder="my-awesome-project"
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                    />
                    {loadingRepos ? (
                      <p className="text-xs text-muted-foreground flex items-center gap-1.5 animate-pulse font-mono">
                        <Loader2 className="size-3 animate-spin text-primary" />
                        <span>{t("share.checkingRepo", "Checking repository availability...")}</span>
                      </p>
                    ) : newRepoName.trim() ? (
                      remoteRepos.some(
                        (r) => r.name.toLowerCase() === newRepoName.trim().toLowerCase()
                      ) ? (
                        <p className="text-xs text-destructive flex items-center gap-1 font-mono">
                          <AlertCircle className="size-3" />
                          <span>{t("share.repoExists", "A repository with this name already exists")}</span>
                        </p>
                      ) : (
                        <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-mono">
                          <CheckCircle className="size-3" />
                          <span>{t("share.repoAvailable", "Repository name is available")}</span>
                        </p>
                      )
                    ) : null}
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {t("share.description", "Description")} ({t("optional", "optional")})
                    </label>
                    <textarea
                      value={newRepoDesc}
                      onChange={(e) => setNewRepoDesc(e.target.value)}
                      placeholder={t("share.descPlaceholder", "A short description of your project")}
                      rows={3}
                      className="w-full rounded-md border bg-background px-3 py-2 text-sm outline-none ring-ring focus:ring-2 resize-none"
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setNewRepoPrivate(!newRepoPrivate)}
                      className={cn(
                        "flex items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors",
                        newRepoPrivate
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-muted-foreground/30 text-muted-foreground hover:border-primary/50",
                      )}
                    >
                      {newRepoPrivate ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
                      {newRepoPrivate
                        ? t("share.private", "Private")
                        : t("share.public", "Public")}
                    </button>
                    <span className="text-xs text-muted-foreground">
                      {newRepoPrivate
                        ? t("share.privateDesc", "Only you can see this repo")
                        : t("share.publicDesc", "Anyone can see this repo")}
                    </span>
                  </div>
                </div>
              )}

              {/* Select existing repo */}
              {step === "select" && (
                <div className="space-y-4">
                  {account && (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{t("share.pushingWith", "Pushing with")}:</span>
                      <span className="font-medium text-foreground">
                        {account.display_name} ({account.provider})
                      </span>
                    </div>
                  )}

                  {/* Search */}
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <input
                      value={filter}
                      onChange={(e) => setFilter(e.target.value)}
                      placeholder={t("share.searchPlaceholder", "Search repositories...")}
                      className="w-full rounded-md border bg-background pl-9 pr-3 py-2 text-sm outline-none ring-ring focus:ring-2"
                    />
                  </div>

                  {/* Repo list */}
                  <div className="max-h-64 overflow-y-auto rounded-md border">
                    {loadingRepos ? (
                      <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
                        {t("share.loading", "Loading repositories...")}
                      </div>
                    ) : filteredRepos.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-8 text-sm text-muted-foreground">
                        <AlertCircle className="mb-2 size-6" />
                        {filter
                          ? t("share.noResults", "No repositories match your search")
                          : t("share.noRepos", "No repositories found on this account")}
                      </div>
                    ) : (
                      <div className="divide-y">
                        {filteredRepos.map((repo) => (
                          <button
                            key={repo.id}
                            onClick={() => handleSelectExisting(repo)}
                            disabled={busy}
                            className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-accent disabled:opacity-50"
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-medium truncate">{repo.name}</span>
                                {repo.is_private ? (
                                  <Lock className="size-3 shrink-0 text-muted-foreground" />
                                ) : (
                                  <Globe className="size-3 shrink-0 text-muted-foreground" />
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground truncate">
                                {repo.full_name}
                              </div>
                              {repo.description && (
                                <div className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                                  {repo.description}
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1 text-xs text-muted-foreground shrink-0">
                              <GitBranch className="size-3" />
                              {repo.default_branch}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {t("share.selectHint", "Select a repository above, or create a new one")}
                  </p>
                </div>
              )}

              {/* Push to existing remote */}
              {step === "account" && hasRemote && (
                <div className="space-y-4">
                  <div className="flex items-center gap-3 rounded-md border border-primary/30 bg-primary/5 p-4">
                    <GitBranch className="size-6 text-primary" />
                    <div>
                      <p className="font-medium">{t("share.remoteExists", "Remote already configured")}</p>
                      <p className="text-sm text-muted-foreground">
                        {t("share.remoteHint", "This repository already has a remote. You can push directly.")}
                      </p>
                    </div>
                  </div>

                  {account && (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{t("share.pushingWith", "Pushing with")}:</span>
                      <span className="font-medium text-foreground">
                        {account.display_name} ({account.provider})
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* No account */}
              {step === "account" && !currentAccount && (
                <div className="space-y-4">
                  <div className="flex flex-col items-center justify-center py-8 text-sm text-muted-foreground">
                    <AlertCircle className="mb-2 size-6" />
                    <p>{t("share.noAccount", "No account configured")}</p>
                    <p className="text-xs mt-1">
                      {t("share.addAccountHint", "Add a GitHub or GitLab account in settings first")}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Footer */}
            <footer className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-3">
              <button
                onClick={onClose}
                className="rounded-md px-3 py-1.5 text-sm hover:bg-accent"
              >
                {t("actions.cancel")}
              </button>
              {step === "create" && (
                <button
                  onClick={handleCreateAndPush}
                  disabled={
                    busy ||
                    !selectedAccountId ||
                    !newRepoName.trim() ||
                    remoteRepos.some(
                      (r) => r.name.toLowerCase() === newRepoName.trim().toLowerCase()
                    )
                  }
                  className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {busy
                    ? t("share.creating", "Creating...")
                    : t("share.createAndPush", "Create & Push")}
                </button>
              )}
              {step === "account" && hasRemote && (
                <button
                  onClick={handlePushExisting}
                  disabled={busy || !selectedAccountId}
                  className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {busy
                    ? t("share.pushing", "Pushing...")
                    : t("share.push", "Push")}
                </button>
              )}
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
