import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  FolderGit2,
  X,
  Globe,
  Lock,
  Search,
  RefreshCw,
  GitBranch,
  Loader2,
  Plus,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  User,
} from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { useAccountStore } from "@/features/accounts/store";
import { AddAccountDialog } from "@/features/accounts/AddAccountDialog";
import { notify } from "@/lib/toast";
import {
  cn,
  normalizePath,
  cleanPath,
  pathsEqual,
  getFileName,
  joinPath,
} from "@/lib/utils";
import { useSettingsStore } from "@/app/settings";

interface Props {
  open: boolean;
  onClose: () => void;
  onAdded?: () => void;
  initialTab?: "local" | "clone" | "account";
  initialAccountId?: string | null;
}

export function AddRepoDialog({
  open,
  onClose,
  onAdded,
  initialTab,
  initialAccountId,
}: Props) {
  const { t } = useTranslation();
  const addRepo = useRepoStore((s) => s.addRepo);
  const addRepos = useRepoStore((s) => s.addRepos);
  const selectRepo = useRepoStore((s) => s.selectRepo);
  const repos = useRepoStore((s) => s.repos);
  const accounts = useAccountStore((s) => s.accounts);
  const globalCurrent = useAccountStore((s) => s.globalCurrent);
  const loadAccounts = useAccountStore((s) => s.load);

  const [tab, setTab] = useState<"local" | "clone" | "account">(
    initialTab ?? "local",
  );
  const [busy, setBusy] = useState(false);

  // Clone progress state. We surface a thin progress bar inside the
  // dialog footer whenever a clone is in flight; the user can press
  // the Cancel button next to it to abort the operation. The libgit2
  // transfer callback polls our cancellation flag and bails out on
  // the next progress event, so cancellation feels snappy even for
  // large repos.
  const [cloneProgress, setCloneProgress] = useState<{
    token: number;
    receivedObjects: number;
    totalObjects: number;
    receivedBytes: number;
    stage: string;
    percent: number;
  } | null>(null);

  // Local folder tab state
  const [dest, setDest] = useState("");

  // Clone URL tab state
  const [url, setUrl] = useState("");
  const [cloneUrlAccountId, setCloneUrlAccountId] = useState<string | null>(null);
  const [cloneDestCheck, setCloneDestCheck] = useState<ipc.CloneDestCheck | null>(null);
  const [checkingCloneDest, setCheckingCloneDest] = useState(false);

  // Account tab state
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [remoteRepos, setRemoteRepos] = useState<ipc.RemoteRepoView[]>([]);
  const cachedReposRef = useRef<Record<string, ipc.RemoteRepoView[]>>({});
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");
  const [visibilityFilter, setVisibilityFilter] = useState<
    "all" | "public" | "private"
  >("all");
  const [selectedRepo, setSelectedRepo] = useState<ipc.RemoteRepoView | null>(
    null,
  );
  const baseDir = useSettingsStore((s) => s.cloneBaseDir);
  const setBaseDir = useSettingsStore((s) => s.setCloneBaseDir);
  const [accountDest, setAccountDest] = useState("");
  const [accountDestCheck, setAccountDestCheck] = useState<ipc.CloneDestCheck | null>(null);
  const [checkingAccountDest, setCheckingAccountDest] = useState(false);
  const [setAsPreferred, setSetAsPreferred] = useState(true);
  const [addAccountOpen, setAddAccountOpen] = useState(false);

  // Initialize state when modal opens
  useEffect(() => {
    if (open) {
      loadAccounts();
      if (initialTab) {
        setTab(initialTab);
      }
      const initialAcc =
        initialAccountId ??
        globalCurrent?.id ??
        accounts[0]?.id ??
        null;
      setSelectedAccountId(initialAcc);
      setCloneUrlAccountId(initialAcc);
      setSearchFilter("");
      setSelectedRepo(null);
      setAccountDest("");
      setCloneDestCheck(null);
      setAccountDestCheck(null);
      setBusy(false);
      setCloneProgress(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Form state is reset only when dialog opens
  }, [open, initialTab, initialAccountId]);

  // Keep selectedAccountId valid if accounts list loads after modal open
  useEffect(() => {
    if (open && !selectedAccountId && accounts.length > 0) {
      const defaultId = globalCurrent?.id ?? accounts[0]?.id ?? null;
      setSelectedAccountId(defaultId);
      setCloneUrlAccountId(defaultId);
    }
  }, [open, selectedAccountId, accounts, globalCurrent?.id]);

  // Fetch remote repos for the active account
  const fetchRemoteRepos = useCallback(
    async (accountId: string, force = false) => {
      if (!accountId) return;
      if (!force && cachedReposRef.current[accountId]) {
        setRemoteRepos(cachedReposRef.current[accountId]!);
        return;
      }

      setLoadingRepos(true);
      try {
        const list = await ipc.share.listRemoteRepos(accountId);
        cachedReposRef.current[accountId] = list;
        setRemoteRepos(list);
      } catch (err) {
        notify.error(err);
      } finally {
        setLoadingRepos(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (open && tab === "account" && selectedAccountId) {
      fetchRemoteRepos(selectedAccountId);
    }
  }, [open, tab, selectedAccountId, fetchRemoteRepos]);

  // Filtered repositories based on search and visibility
  const filteredRepos = useMemo(() => {
    let result = remoteRepos;
    if (visibilityFilter === "public") {
      result = result.filter((r) => !r.is_private);
    } else if (visibilityFilter === "private") {
      result = result.filter((r) => r.is_private);
    }

    const q = searchFilter.trim().toLowerCase();
    if (q) {
      result = result.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.full_name.toLowerCase().includes(q) ||
          (r.description?.toLowerCase().includes(q) ?? false),
      );
    }
    return result;
  }, [remoteRepos, visibilityFilter, searchFilter]);

  // Helpers for path construction
  const buildTargetPath = (parent: string, repoName: string) => {
    if (!parent) return repoName;
    return joinPath(parent, repoName);
  };

  const extractRepoNameFromUrl = (rawUrl: string): string => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return "";
    const withoutGit = trimmed.replace(/\/+$/, "").replace(/\.git$/i, "");
    const parts = withoutGit.split(/[/:]/);
    const last = parts[parts.length - 1];
    return last ? last.trim() : "";
  };

  const handleUrlChange = (newUrl: string) => {
    const oldRepoName = extractRepoNameFromUrl(url);
    const newRepoName = extractRepoNameFromUrl(newUrl);
    setUrl(newUrl);

    if (newRepoName) {
      if (!dest.trim()) {
        if (baseDir) {
          setDest(buildTargetPath(baseDir, newRepoName));
        }
      } else {
        const clean = cleanPath(dest);
        if (oldRepoName && clean.endsWith(oldRepoName)) {
          const parent = clean.slice(0, clean.length - oldRepoName.length).replace(/[/\\]+$/, "");
          setDest(buildTargetPath(parent, newRepoName));
        }
      }
    }
  };

  const handleSelectRepo = (repo: ipc.RemoteRepoView) => {
    setSelectedRepo(repo);
    if (baseDir) {
      setAccountDest(buildTargetPath(baseDir, repo.name));
    } else if (!accountDest) {
      setAccountDest(repo.name);
    } else {
      const clean = cleanPath(accountDest);
      const lastSlash = clean.lastIndexOf("/");
      if (lastSlash > -1) {
        const parent = clean.substring(0, lastSlash);
        setAccountDest(buildTargetPath(parent, repo.name));
      } else {
        setAccountDest(repo.name);
      }
    }
  };

  // Directory pickers
  async function pickLocalFolder() {
    const picked = await openDialog({ directory: true, multiple: true });
    if (typeof picked === "string") {
      setDest(cleanPath(picked));
    } else if (Array.isArray(picked)) {
      const arr = (picked as string[]).filter(Boolean).map(cleanPath);
      if (arr.length === 1) {
        setDest(arr[0]!);
      } else if (arr.length > 1) {
        setDest(arr.join("; "));
      }
    }
  }

  async function pickCloneUrlFolder() {
    const picked = await openDialog({ directory: true });
    if (typeof picked === "string") {
      const cleanPicked = cleanPath(picked);
      const repoName = extractRepoNameFromUrl(url);
      if (repoName) {
        setDest(buildTargetPath(cleanPicked, repoName));
      } else {
        setDest(cleanPicked);
      }
    }
  }

  async function pickAccountCloneFolder() {
    const picked = await openDialog({ directory: true });
    if (typeof picked === "string") {
      const cleanPicked = cleanPath(picked);
      setBaseDir(cleanPicked);
      if (selectedRepo) {
        setAccountDest(buildTargetPath(cleanPicked, selectedRepo.name));
      } else {
        setAccountDest(cleanPicked);
      }
    }
  }

  // Pre-validate clone destination safety (debounce 250ms)
  useEffect(() => {
    if (tab !== "clone") return;
    const trimmed = dest.trim();
    if (!trimmed) {
      setCloneDestCheck(null);
      setCheckingCloneDest(false);
      return;
    }
    setCheckingCloneDest(true);
    const timer = setTimeout(async () => {
      try {
        const res = await ipc.repos.checkCloneDestination(trimmed);
        setCloneDestCheck(res);
      } catch (e) {
        console.error("Failed to check clone destination:", e);
      } finally {
        setCheckingCloneDest(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [dest, tab]);

  useEffect(() => {
    if (tab !== "account") return;
    const trimmed = accountDest.trim();
    if (!trimmed) {
      setAccountDestCheck(null);
      setCheckingAccountDest(false);
      return;
    }
    setCheckingAccountDest(true);
    const timer = setTimeout(async () => {
      try {
        const res = await ipc.repos.checkCloneDestination(trimmed);
        setAccountDestCheck(res);
      } catch (e) {
        console.error("Failed to check account destination:", e);
      } finally {
        setCheckingAccountDest(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [accountDest, tab]);

  function handleExistingRepo(existing: (typeof repos)[number]) {
    notify.warning(
      t(
        "addRepo.alreadyExists",
        "Repository '{{name}}' is already in your list",
        { name: existing.name },
      ),
    );
    selectRepo(existing.id);
    onClose();
    setDest("");
  }

  async function associateAccountWithRepo(repoId?: string, accountId?: string | null) {
    if (!repoId || !accountId) return;
    const account = accounts.find((a) => a.id === accountId);
    if (account) {
      await useAccountStore.getState().setForRepo(repoId, account);
    }
  }

  // Action handlers
  async function addLocal() {
    const raw = dest.trim();
    if (!raw) {
      notify.warning(t("empty.destHint", "Pick a folder first"));
      return;
    }

    const paths = raw
      .split(/[;\n]/)
      .map((p) => p.trim())
      .filter(Boolean);

    // Pre-check against already added repositories
    const existingMap = new Map(repos.map((r) => [normalizePath(r.path), r]));

    if (paths.length === 1) {
      const existing = existingMap.get(normalizePath(paths[0]!));
      if (existing) {
        handleExistingRepo(existing);
        return;
      }
    } else if (paths.length > 1) {

      const newPaths: string[] = [];
      const alreadyPresent: typeof repos = [];
      for (const p of paths) {
        const found = existingMap.get(normalizePath(p));
        if (found) {
          alreadyPresent.push(found);
        } else {
          newPaths.push(p);
        }
      }

      if (newPaths.length === 0) {
        notify.warning(
          t(
            "addRepo.allAlreadyExist",
            "All selected repositories are already in your list",
          ),
        );
        if (alreadyPresent[0]) {
          selectRepo(alreadyPresent[0].id);
        }
        onClose();
        setDest("");
        return;
      }

      setBusy(true);
      try {
        const added = await addRepos(newPaths);
        if (added.length > 0) {
          notify.success(
            t("repos.multipleAddedSuccess", "Added {{count}} repositories", { count: added.length }),
          );
        }
        if (alreadyPresent.length > 0) {
          notify.info(
            t(
              "addRepo.someSkipped",
              "Skipped {{count}} repository(ies) that were already added",
              { count: alreadyPresent.length },
            ),
          );
        }
        onAdded?.();
        onClose();
        setDest("");
      } catch (e) {
        notify.error(e);
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    try {
      await addRepo(paths[0]!);
      notify.success(t("repos.addedSuccess", "Repository added"));
      onAdded?.();
      onClose();
      setDest("");
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  }

  async function cloneUrl() {
    if (!url.trim() || !dest.trim()) {
      notify.warning(t("empty.cloneHint", "URL and destination are required"));
      return;
    }
    const cleanDest = cleanPath(dest);
    const existing = repos.find((r) => pathsEqual(r.path, cleanDest));
    if (existing) {
      handleExistingRepo(existing);
      return;
    }

    try {
      const check = await ipc.repos.checkCloneDestination(cleanDest);
      if (!check.can_clone) {
        notify.error(
          check.reason ||
            t(
              "addRepo.destNotEmpty",
              "Destination folder already exists and is not empty. Please choose an empty folder or subfolder.",
            ),
        );
        return;
      }
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
      return;
    }

    const rawName =
      getFileName(cleanDest) ||
      getFileName(url.trim().replace(/\.git$/i, "")) ||
      "";

    await runCloneWithProgress({
      url: url.trim(),
      dest: dest.trim(),
      accountId: cloneUrlAccountId || undefined,
      successToastKey: rawName ? "addRepo.cloneSuccess" : "repos.clonedSuccess",
      successToastFallback: rawName
        ? `Repository '${rawName}' cloned successfully`
        : "Repository cloned",
      successToastParams: rawName ? { name: rawName } : undefined,
      onSuccess: async (finalDest) => {
        const record = await addRepo(finalDest);
        await associateAccountWithRepo(record?.id, cloneUrlAccountId);
        setUrl("");
        setDest("");
      },
    });
  }

  async function cloneFromAccount() {
    if (!selectedRepo) {
      notify.warning(
        t("addRepo.selectRepoFirst", "Please select a repository to clone"),
      );
      return;
    }
    const finalDest = accountDest.trim();
    if (!finalDest) {
      notify.warning(
        t("addRepo.destRequired", "Please specify a destination folder"),
      );
      return;
    }
    const existing = repos.find((r) => pathsEqual(r.path, finalDest));
    if (existing) {
      handleExistingRepo(existing);
      return;
    }

    try {
      const check = await ipc.repos.checkCloneDestination(finalDest);
      if (!check.can_clone) {
        notify.error(
          check.reason ||
            t(
              "addRepo.destNotEmpty",
              "Destination folder already exists and is not empty. Please choose an empty folder or subfolder.",
            ),
        );
        return;
      }
    } catch (e) {
      notify.error(e instanceof Error ? e.message : String(e));
      return;
    }

    const cloneUrl = selectedRepo.html_url.endsWith(".git")
      ? selectedRepo.html_url
      : `${selectedRepo.html_url}.git`;

    await runCloneWithProgress({
      url: cloneUrl,
      dest: finalDest,
      accountId: selectedAccountId ?? undefined,
      successToastKey: "addRepo.cloneSuccess",
      successToastFallback: `Repository '${selectedRepo.name}' cloned successfully`,
      successToastParams: { name: selectedRepo.name },
      onSuccess: async (d) => {
        const record = await addRepo(d);
        if (setAsPreferred) {
          await associateAccountWithRepo(record?.id, selectedAccountId);
        }
      },
    });
  }

  /**
   * Shared clone helper used by both the URL tab and the "From
   * Account" tab. It wires up the `repo://clone-progress` event
   * listener, drives the `cloneProgress` state, and exposes a
   * `cancelClone` button. On success it invokes the caller's
   * `onSuccess` callback so each tab can record the new repo and
   * close the dialog.
   *
   * Centralising the wiring here keeps the two tab handlers above
   * free of event-listener boilerplate and ensures both paths behave
   * identically if we tweak the progress UX later.
   */
  async function runCloneWithProgress(args: {
    url: string;
    dest: string;
    accountId?: string;
    successToastKey: string;
    successToastFallback: string;
    successToastParams?: Record<string, unknown>;
    onSuccess: (dest: string) => Promise<void> | void;
  }) {
    setBusy(true);
    let unlisten: UnlistenFn | null = null;
    let wasCancelled = false;

    try {
      // Subscribe BEFORE invoking the command so we don't miss the
      // first progress event — libgit2's transfer callback can fire
      // very quickly after the clone starts.
      unlisten = await listen<{
        token: number;
        received_objects: number;
        total_objects: number;
        received_bytes: number;
        indexed_objects: number;
        total_deltas: number;
        indexed_deltas: number;
        stage: string;
        percent: number;
      }>("repo://clone-progress", (e) => {
        const p = e.payload;
        setCloneProgress({
          token: p.token,
          receivedObjects: p.received_objects,
          totalObjects: p.total_objects,
          receivedBytes: p.received_bytes,
          stage: p.stage,
          percent: p.percent,
        });
      });

      const token = await ipc.repos.cloneWithProgress(
        args.url,
        args.dest,
        args.accountId ?? null,
      );
      // Prime the progress UI with stage "Cloning…" so the bar
      // appears immediately, even if the first progress event is
      // still in flight.
      setCloneProgress((prev) =>
        prev
          ? prev
          : {
              token,
              receivedObjects: 0,
              totalObjects: 0,
              receivedBytes: 0,
              stage: "Cloning…",
              percent: 0,
            },
      );

      // After the command returns, the clone has finished (success
      // or error). The Rust side removes its cancel flag for us.
      await args.onSuccess(args.dest);
      notify.success(
        t(args.successToastKey, args.successToastFallback, args.successToastParams ?? {}),
      );
      onAdded?.();
      onClose();
    } catch (e: unknown) {
      // The Rust side returns a tagged error string when the user
      // cancels (matches "Clone cancelled by user"). Treat that as a
      // soft outcome: a warning toast, no error notification, and we
      // leave the dialog open so the user can retry.
      const msg = notify.fromError(e);
      if (/cancel/i.test(msg)) {
        wasCancelled = true;
        notify.info(
          t("addRepo.cloneCancelled", "Clone cancelled. Partial files removed."),
        );
      } else {
        notify.error(notify.humanize(msg));
      }
    } finally {
      if (unlisten) unlisten();
      setCloneProgress(null);
      setBusy(false);
      // Silence the unused warning while preserving the flag for
      // future analytics or telemetry wiring.
      void wasCancelled;
    }
  }

  async function cancelCurrentClone() {
    if (!cloneProgress) return;
    try {
      await ipc.repos.cancelClone(cloneProgress.token);
    } catch (e) {
      // Best-effort: cancellation failures shouldn't crash the
      // dialog. The Rust side will still tear down the clone via
      // its own cleanup on the next error path.
      console.error("Failed to cancel clone:", e);
    }
  }

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            key="add-repo-backdrop"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={() => !busy && onClose()}
          >
            <motion.div
              key="add-repo-panel"
              className={cn(
                "relative flex w-full flex-col rounded-xl border border-border bg-card shadow-2xl overflow-hidden max-h-[90vh]",
                tab === "account" ? "max-w-2xl" : "max-w-lg",
              )}
              initial={{ scale: 0.97, opacity: 0, y: 6 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.97, opacity: 0, y: 6 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <header className="flex items-center justify-between border-b px-5 py-3 shrink-0">
                <h2 className="flex items-center gap-2 font-semibold text-base">
                  <FolderGit2 className="size-4 text-primary" />
                  {t("addRepo.title", "Add repository")}
                </h2>
                <button
                  onClick={onClose}
                  className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer transition-colors"
                  aria-label="Close"
                >
                  <X className="size-4" />
                </button>
              </header>

              {/* Navigation Tabs */}
              <div className="flex gap-1 border-b bg-muted/30 px-5 pt-2.5 shrink-0">
                {(
                  [
                    { id: "local", label: t("addRepo.tabLocal", "Local folder") },
                    { id: "clone", label: t("addRepo.tabClone", "Clone URL") },
                    {
                      id: "account",
                      label: t("addRepo.tabAccount", "From Account"),
                    },
                  ] as const
                ).map((k) => (
                  <button
                    key={k.id}
                    onClick={() => setTab(k.id)}
                    className={cn(
                      "rounded-t-md px-3.5 py-2 text-xs font-medium transition-colors cursor-pointer relative",
                      tab === k.id
                        ? "border-b-2 border-primary text-foreground font-semibold"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {k.label}
                  </button>
                ))}
              </div>

              {/* Tab Contents */}
              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {/* TAB 1: Local Folder */}
                {tab === "local" && (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t("addRepo.path", "Folder path")}
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={dest}
                          onChange={(e) => setDest(e.target.value)}
                          placeholder="C:\path\to\repo"
                          className="flex-1 rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                        />
                        <button
                          onClick={pickLocalFolder}
                          className="rounded-md border bg-background px-3 py-2 text-sm hover:bg-accent cursor-pointer transition-colors"
                        >
                          {t("actions.browse", "Browse…")}
                        </button>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          "addRepo.localHint",
                          "You can select multiple folders or paste multiple paths separated by semicolons.",
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {/* TAB 2: Clone URL */}
                {tab === "clone" && (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t("addRepo.url", "Repository URL")}
                      </label>
                      <input
                        value={url}
                        onChange={(e) => handleUrlChange(e.target.value)}
                        placeholder="https://github.com/owner/repo.git"
                        className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {t("addRepo.dest", "Destination folder")}
                      </label>
                      <div className="flex gap-2">
                        <input
                          value={dest}
                          onChange={(e) => setDest(e.target.value)}
                          placeholder="C:\path\to\target-folder"
                          className={cn(
                            "flex-1 rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2",
                            cloneDestCheck &&
                              !cloneDestCheck.can_clone &&
                              "border-amber-500/60 focus:border-amber-500 focus:ring-amber-500/20",
                            cloneDestCheck &&
                              cloneDestCheck.can_clone &&
                              cloneDestCheck.exists &&
                              "border-emerald-500/60",
                          )}
                        />
                        <button
                          onClick={pickCloneUrlFolder}
                          className="rounded-md border bg-background px-3 py-2 text-sm hover:bg-accent cursor-pointer transition-colors"
                        >
                          {t("actions.browse", "Browse…")}
                        </button>
                      </div>

                      {/* Destination Validation Feedback */}
                      {dest.trim() && (
                        <div className="pt-1">
                          {checkingCloneDest ? (
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                              <Loader2 className="size-3.5 animate-spin" />
                              <span>{t("addRepo.checkingDest", "Checking destination...")}</span>
                            </div>
                          ) : cloneDestCheck?.exists && !cloneDestCheck.is_empty ? (
                            <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                              <AlertTriangle className="size-4 shrink-0 mt-0.5 text-amber-500" />
                              <div className="flex-1 space-y-1.5">
                                <p className="leading-relaxed">
                                  {cloneDestCheck.is_dir
                                    ? t(
                                        "addRepo.destNotEmpty",
                                        "Destination folder already exists and is not empty. Please choose an empty folder or subfolder.",
                                      )
                                    : t(
                                        "addRepo.destIsFile",
                                        "Destination path already exists and is a file.",
                                      )}
                                </p>
                                {(() => {
                                  const rName = extractRepoNameFromUrl(url);
                                  const canAppend =
                                    Boolean(rName) &&
                                    getFileName(dest).toLowerCase() !== rName.toLowerCase();
                                  if (!canAppend) return null;
                                  return (
                                    <div>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setDest(buildTargetPath(dest, rName));
                                        }}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-[11px] font-medium text-amber-950 dark:text-amber-100 transition-colors cursor-pointer shadow-2xs"
                                      >
                                        <Plus className="size-3" />
                                        <span>
                                          {t(
                                            "addRepo.appendSubfolder",
                                            "Append '{{name}}' subfolder",
                                            { name: rName },
                                          )}
                                        </span>
                                      </button>
                                    </div>
                                  );
                                })()}
                              </div>
                            </div>
                          ) : cloneDestCheck?.exists && cloneDestCheck.is_empty ? (
                            <div className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                              <CheckCircle2 className="size-3.5" />
                              <span>{t("addRepo.destEmptyReady", "Folder is empty and ready for clone")}</span>
                            </div>
                          ) : cloneDestCheck && !cloneDestCheck.exists ? (
                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                              <span className="size-1.5 rounded-full bg-emerald-500/70 inline-block" />
                              <span>{t("addRepo.destWillBeCreated", "New folder will be created")}</span>
                            </div>
                          ) : null}
                        </div>
                      )}
                    </div>

                    {/* Optional Auth Account Selector */}
                    {accounts.length > 0 && (
                      <div className="rounded-lg border border-border/70 bg-muted/20 p-3 space-y-1.5">
                        <label className="text-xs font-medium text-muted-foreground flex items-center justify-between">
                          <span>
                            {t("addRepo.authAccount", "Authentication account")}{" "}
                            ({t("common.optional", "optional")})
                          </span>
                        </label>
                        <select
                          value={cloneUrlAccountId ?? ""}
                          onChange={(e) =>
                            setCloneUrlAccountId(e.target.value || null)
                          }
                          className="w-full rounded-md border bg-background px-2.5 py-1.5 text-xs outline-none ring-ring focus:ring-2"
                        >
                          <option value="">
                            {t(
                              "addRepo.noAccountAuth",
                              "None (Public repository / SSH keys)",
                            )}
                          </option>
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.display_name} (@{a.username} - {a.provider})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 3: From Account */}
                {tab === "account" && (
                  <div className="space-y-4">
                    {/* No accounts configured state */}
                    {accounts.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-10 px-4 text-center rounded-xl border border-dashed bg-muted/10 space-y-3">
                        <div className="size-12 rounded-full bg-primary/10 flex items-center justify-center text-primary">
                          <User className="size-6" />
                        </div>
                        <div className="space-y-1 max-w-sm">
                          <h3 className="font-semibold text-sm">
                            {t(
                              "addRepo.noAccountsForClone",
                              "No GitHub or GitLab accounts configured",
                            )}
                          </h3>
                          <p className="text-xs text-muted-foreground">
                            {t(
                              "addRepo.noAccountsForCloneDesc",
                              "Connect a GitHub or GitLab account to easily browse and clone your repositories.",
                            )}
                          </p>
                        </div>
                        <button
                          onClick={() => setAddAccountOpen(true)}
                          className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 cursor-pointer shadow-xs transition-all"
                        >
                          <Plus className="size-3.5" />
                          {t("addRepo.connectAccount", "Connect account")}
                        </button>
                      </div>
                    ) : (
                      <>
                        {/* Account Selector Bar */}
                        <div className="flex items-center gap-3">
                          <div className="flex-1 space-y-1">
                            <label className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                              {t("addRepo.selectAccount", "Account")}
                            </label>
                            <div className="flex items-center gap-2">
                              <select
                                value={selectedAccountId ?? ""}
                                onChange={(e) => {
                                  const val = e.target.value || null;
                                  setSelectedAccountId(val);
                                  setSelectedRepo(null);
                                  setAccountDest("");
                                }}
                                className="flex-1 rounded-md border bg-background px-3 py-1.5 text-xs font-medium outline-none ring-ring focus:ring-2"
                              >
                                {accounts.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.display_name} (@{a.username}) •{" "}
                                    {a.provider === "gitlab"
                                      ? "GitLab"
                                      : "GitHub"}
                                    {a.is_default
                                      ? ` [${t("accounts.defaultBadge", "Default")}]`
                                      : ""}
                                  </option>
                                ))}
                              </select>
                              <button
                                onClick={() =>
                                  selectedAccountId &&
                                  fetchRemoteRepos(selectedAccountId, true)
                                }
                                disabled={loadingRepos || !selectedAccountId}
                                className="rounded-md border bg-background p-2 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50 cursor-pointer transition-colors"
                                title={t("actions.refresh", "Refresh repositories")}
                              >
                                <RefreshCw
                                  className={cn(
                                    "size-3.5",
                                    loadingRepos && "animate-spin text-primary",
                                  )}
                                />
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Search and Filters Bar */}
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                            <input
                              value={searchFilter}
                              onChange={(e) => setSearchFilter(e.target.value)}
                              placeholder={t(
                                "addRepo.searchRepos",
                                "Search repositories...",
                              )}
                              className="w-full rounded-md border bg-background pl-8 pr-3 py-1.5 text-xs outline-none ring-ring focus:ring-2 placeholder:text-muted-foreground"
                            />
                            {searchFilter && (
                              <button
                                onClick={() => setSearchFilter("")}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                              >
                                <X className="size-3" />
                              </button>
                            )}
                          </div>
                          <div className="flex rounded-md border bg-muted/40 p-0.5 text-[11px] shrink-0 font-medium">
                            {(
                              [
                                {
                                  id: "all",
                                  label: t("addRepo.filterAll", "All"),
                                },
                                {
                                  id: "public",
                                  label: t("addRepo.filterPublic", "Public"),
                                },
                                {
                                  id: "private",
                                  label: t("addRepo.filterPrivate", "Private"),
                                },
                              ] as const
                            ).map((f) => (
                              <button
                                key={f.id}
                                onClick={() => setVisibilityFilter(f.id)}
                                className={cn(
                                  "rounded px-2.5 py-1 transition-colors cursor-pointer",
                                  visibilityFilter === f.id
                                    ? "bg-background text-foreground shadow-xs font-semibold"
                                    : "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                {f.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Repositories Scrollable List */}
                        <div className="rounded-lg border bg-card/60 divide-y overflow-hidden">
                          <div className="max-h-52 min-h-36 overflow-y-auto divide-y scrollbar-thin">
                            {loadingRepos ? (
                              <div className="flex flex-col items-center justify-center py-10 text-muted-foreground space-y-2">
                                <Loader2 className="size-5 animate-spin text-primary" />
                                <span className="text-xs">
                                  {t(
                                    "addRepo.loadingRepos",
                                    "Loading repositories...",
                                  )}
                                </span>
                              </div>
                            ) : filteredRepos.length === 0 ? (
                              <div className="flex flex-col items-center justify-center py-10 px-4 text-center text-muted-foreground space-y-1.5">
                                <AlertCircle className="size-5 opacity-60" />
                                <span className="text-xs font-medium">
                                  {searchFilter
                                    ? t(
                                        "addRepo.noMatchingRepos",
                                        "No repositories match your search",
                                      )
                                    : t(
                                        "addRepo.noReposAccount",
                                        "No repositories found for this account",
                                      )}
                                </span>
                              </div>
                            ) : (
                              filteredRepos.map((repo) => {
                                const isSelected =
                                  selectedRepo?.id === repo.id;
                                return (
                                  <button
                                    key={repo.id}
                                    type="button"
                                    onClick={() => handleSelectRepo(repo)}
                                    className={cn(
                                      "flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-all cursor-pointer",
                                      isSelected
                                        ? "bg-primary/10 border-l-4 border-l-primary shadow-xs font-medium"
                                        : "hover:bg-accent/60",
                                    )}
                                  >
                                    <div className="mt-0.5 shrink-0 text-muted-foreground">
                                      {isSelected ? (
                                        <CheckCircle2 className="size-4 text-primary fill-primary/20" />
                                      ) : repo.is_private ? (
                                        <Lock className="size-4 text-muted-foreground/70" />
                                      ) : (
                                        <Globe className="size-4 text-muted-foreground/70" />
                                      )}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center gap-1.5 flex-wrap">
                                        <span
                                          className={cn(
                                            "text-xs truncate",
                                            isSelected
                                              ? "font-semibold text-primary"
                                              : "font-medium text-foreground",
                                          )}
                                        >
                                          {repo.name}
                                        </span>
                                        <span className="text-[11px] text-muted-foreground truncate">
                                          ({repo.full_name})
                                        </span>
                                        <span
                                          className={cn(
                                            "inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 text-[10px] font-mono border ml-auto shrink-0",
                                            repo.is_private
                                              ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                                              : "border-border/70 bg-muted/60 text-muted-foreground",
                                          )}
                                        >
                                          {repo.is_private ? (
                                            <Lock className="size-2.5" />
                                          ) : (
                                            <Globe className="size-2.5" />
                                          )}
                                          {repo.is_private
                                            ? t("addRepo.private", "Private")
                                            : t("addRepo.public", "Public")}
                                        </span>
                                      </div>
                                      {repo.description && (
                                        <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">
                                          {repo.description}
                                        </p>
                                      )}
                                      <div className="flex items-center gap-1 text-[10px] text-muted-foreground mt-1 font-mono">
                                        <GitBranch className="size-2.5" />
                                        <span>{repo.default_branch}</span>
                                      </div>
                                    </div>
                                  </button>
                                );
                              })
                            )}
                          </div>
                        </div>

                        {/* Destination and Repo Settings (shown when a repo is selected) */}
                        {selectedRepo && (
                          <motion.div
                            key="selected-repo-dest-settings"
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="rounded-lg border border-primary/30 bg-primary/5 p-3.5 space-y-3"
                          >
                            <div className="space-y-1.5">
                              <label className="text-[11px] font-semibold uppercase tracking-wide text-foreground flex items-center gap-1.5">
                                <FolderGit2 className="size-3.5 text-primary" />
                                {t("addRepo.dest", "Destination folder")}:
                              </label>
                              <div className="flex gap-2">
                                <input
                                  value={accountDest}
                                  onChange={(e) =>
                                    setAccountDest(e.target.value)
                                  }
                                  placeholder="C:\Users\username\Projects\repo-name"
                                  className={cn(
                                    "flex-1 rounded-md border bg-background px-3 py-1.5 font-mono text-xs outline-none ring-ring focus:ring-2",
                                    accountDestCheck &&
                                      !accountDestCheck.can_clone &&
                                      "border-amber-500/60 focus:border-amber-500 focus:ring-amber-500/20",
                                    accountDestCheck &&
                                      accountDestCheck.can_clone &&
                                      accountDestCheck.exists &&
                                      "border-emerald-500/60",
                                  )}
                                />
                                <button
                                  type="button"
                                  onClick={pickAccountCloneFolder}
                                  className="rounded-md border bg-background px-3 py-1.5 text-xs hover:bg-accent cursor-pointer transition-colors font-medium shadow-xs"
                                >
                                  {t("actions.browse", "Browse…")}
                                </button>
                              </div>

                              {/* Destination Validation Feedback */}
                              {accountDest.trim() && (
                                <div className="pt-1">
                                  {checkingAccountDest ? (
                                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                      <Loader2 className="size-3 animate-spin" />
                                      <span>{t("addRepo.checkingDest", "Checking destination...")}</span>
                                    </div>
                                  ) : accountDestCheck?.exists && !accountDestCheck.is_empty ? (
                                    <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                                      <AlertTriangle className="size-3.5 shrink-0 mt-0.5 text-amber-500" />
                                      <div className="flex-1 space-y-1.5">
                                        <p className="leading-relaxed">
                                          {accountDestCheck.is_dir
                                            ? t(
                                                "addRepo.destNotEmpty",
                                                "Destination folder already exists and is not empty. Please choose an empty folder or subfolder.",
                                              )
                                            : t(
                                                "addRepo.destIsFile",
                                                "Destination path already exists and is a file.",
                                              )}
                                        </p>
                                        {(() => {
                                          if (!selectedRepo) return null;
                                          const canAppend =
                                            getFileName(accountDest).toLowerCase() !==
                                            selectedRepo.name.toLowerCase();
                                          if (!canAppend) return null;
                                          return (
                                            <div>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setAccountDest(
                                                    buildTargetPath(
                                                      accountDest,
                                                      selectedRepo.name,
                                                    ),
                                                  );
                                                }}
                                                className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-[11px] font-medium text-amber-950 dark:text-amber-100 transition-colors cursor-pointer shadow-2xs"
                                              >
                                                <Plus className="size-3" />
                                                <span>
                                                  {t(
                                                    "addRepo.appendSubfolder",
                                                    "Append '{{name}}' subfolder",
                                                    { name: selectedRepo.name },
                                                  )}
                                                </span>
                                              </button>
                                            </div>
                                          );
                                        })()}
                                      </div>
                                    </div>
                                  ) : accountDestCheck?.exists && accountDestCheck.is_empty ? (
                                    <div className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                                      <CheckCircle2 className="size-3" />
                                      <span>{t("addRepo.destEmptyReady", "Folder is empty and ready for clone")}</span>
                                    </div>
                                  ) : accountDestCheck && !accountDestCheck.exists ? (
                                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                      <span className="size-1.5 rounded-full bg-emerald-500/70 inline-block" />
                                      <span>{t("addRepo.destWillBeCreated", "New folder will be created")}</span>
                                    </div>
                                  ) : null}
                                </div>
                              )}
                            </div>

                            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={setAsPreferred}
                                onChange={(e) =>
                                  setSetAsPreferred(e.target.checked)
                                }
                                className="rounded border-border accent-foreground cursor-pointer size-3.5"
                              />
                              <span>
                                {t(
                                  "addRepo.setAsPreferred",
                                  "Set this account as preferred for this repository",
                                )}
                              </span>
                            </label>
                          </motion.div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>

              {/* Footer */}
              <footer className="flex flex-col gap-2 border-t bg-muted/30 px-5 py-3 shrink-0">
                {/* Inline clone progress bar — only rendered while a clone
                    is in flight. Sits above the action buttons so users
                    can monitor transfer speed and the object count as
                    they watch. Mirrors the SFTP transfer overlay in
                    ExplorerPane so users get the same affordance in
                    both places. */}
                <AnimatePresence>
                  {cloneProgress && (
                    <motion.div
                      key="clone-progress-panel"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden"
                    >
                      <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 min-w-0 font-mono">
                            <Loader2 className="size-3 animate-spin text-primary shrink-0" />
                            <span className="font-semibold text-primary shrink-0">
                              {cloneProgress.stage}
                            </span>
                            <span className="text-muted-foreground truncate">
                              {cloneProgress.totalObjects > 0
                                ? `${cloneProgress.receivedObjects.toLocaleString()}/${cloneProgress.totalObjects.toLocaleString()} objects`
                                : "Connecting…"}
                              {cloneProgress.receivedBytes > 0 &&
                                ` • ${(cloneProgress.receivedBytes / 1024).toFixed(1)} KB`}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono font-semibold text-primary tabular-nums">
                              {cloneProgress.percent}%
                            </span>
                            <button
                              type="button"
                              onClick={cancelCurrentClone}
                              className="inline-flex items-center gap-1 rounded border border-destructive/40 bg-background px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/10 cursor-pointer transition-colors"
                              title={t(
                                "addRepo.cancelClone",
                                "Cancel clone",
                              )}
                            >
                              <X className="size-3" />
                              {t("actions.cancel", "Cancel")}
                            </button>
                          </div>
                        </div>
                        <div className="w-full h-1 rounded-full bg-primary/20 overflow-hidden">
                          <div
                            className="h-full bg-primary transition-all duration-200 rounded-full"
                            style={{
                              width: `${Math.max(5, cloneProgress.percent)}%`,
                            }}
                          />
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                <div className="flex items-center justify-between gap-2">
                  <div>
                    {tab === "account" && accounts.length === 0 && (
                      <span className="text-xs text-muted-foreground">
                        {t("empty.noAccounts", "No accounts configured")}
                      </span>
                    )}
                    {tab === "account" && selectedRepo && (
                      <span className="text-xs font-medium text-muted-foreground">
                        Selected:{" "}
                        <span className="font-semibold text-foreground">
                          {selectedRepo.name}
                        </span>
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={onClose}
                      disabled={busy && !!cloneProgress}
                      className="rounded-md px-3 py-1.5 text-xs font-medium hover:bg-accent disabled:opacity-50 cursor-pointer transition-colors"
                    >
                      {t("actions.cancel", "Cancel")}
                    </button>
                    <button
                      onClick={
                        tab === "local"
                          ? addLocal
                          : tab === "clone"
                            ? cloneUrl
                            : cloneFromAccount
                      }
                      disabled={
                        busy ||
                        (tab === "local" && !dest.trim()) ||
                        (tab === "clone" &&
                          (!url.trim() ||
                            !dest.trim() ||
                            checkingCloneDest ||
                            cloneDestCheck?.can_clone === false)) ||
                        (tab === "account" &&
                          (!selectedRepo ||
                            !accountDest.trim() ||
                            checkingAccountDest ||
                            accountDestCheck?.can_clone === false))
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 cursor-pointer shadow-xs transition-all"
                    >
                      {busy && !cloneProgress && (
                        <Loader2 className="size-3.5 animate-spin" />
                      )}
                      {tab === "local"
                        ? t("actions.add", "Add")
                        : tab === "clone"
                          ? t("actions.clone", "Clone")
                          : t("addRepo.cloneAction", "Clone repository")}
                    </button>
                  </div>
                </div>
              </footer>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AddAccountDialog
        open={addAccountOpen}
        onClose={() => {
          setAddAccountOpen(false);
          loadAccounts();
        }}
      />
    </>
  );
}
