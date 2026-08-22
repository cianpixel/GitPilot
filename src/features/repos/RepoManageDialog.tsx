import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  FolderCog,
  FolderOpen,
  X,
  UserCircle2,
  Link2,
  Plus,
  Trash2,
  Pencil,
  Check,
  RotateCcw,
  Github,
  ChevronRight,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useAccountStore, useAccountForRepo } from "@/features/accounts/store";
import { useRepoStore } from "@/features/repos/store";
import { useGitIdentityStore } from "@/features/identities/store";
import { GitIdentityManagerDialog } from "@/features/identities/GitIdentityManagerDialog";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { confirmAction } from "@/lib/confirm";

interface Props {
  open: boolean;
  onClose: () => void;
  /** UUID of the repo being managed — used to subscribe to the store
   *  so the dialog re-renders after a preferred-account switch. */
  repoId: string | null;
  repoPath: string | null;
  repoName: string | null;
  onMutated?: () => void;
}

export function RepoManageDialog({
  open,
  onClose,
  repoId,
  repoPath,
  repoName,
  onMutated,
}: Props) {
  const { t } = useTranslation();
  const accounts = useAccountStore((s) => s.accounts);
  // Subscribe by repoId so the selector re-evaluates whenever the store
  // is reloaded (e.g. after a preferred-account switch).
  const activeRepo = useRepoStore((s) =>
    repoId ? s.repos.find((r) => r.id === repoId) : undefined,
  );
  const currentAccount = useAccountForRepo(repoId);

  const identities = useGitIdentityStore((s) => s.identities);
  const loadIdentities = useGitIdentityStore((s) => s.load);
  const loadAccounts = useAccountStore((s) => s.load);

  // Identity state (per-repo .git/config).
  const [identity, setIdentity] = useState<ipc.GitIdentity>({
    name: null,
    email: null,
  });
  const [nameDraft, setNameDraft] = useState("");
  const [emailDraft, setEmailDraft] = useState("");
  const [dirty, setDirty] = useState(false);
  const [savingIdentity, setSavingIdentity] = useState(false);

  // Manager dialog state.
  const [managerOpen, setManagerOpen] = useState(false);

  // Remotes state.
  const [remotes, setRemotes] = useState<ipc.RemoteInfo[]>([]);
  const [loadingRemotes, setLoadingRemotes] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [addingBusy, setAddingBusy] = useState(false);
  const [editingRemote, setEditingRemote] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState("");
  const [editPushUrl, setEditPushUrl] = useState("");
  const [editBusy, setEditBusy] = useState(false);

  useEffect(() => {
    if (!open || !repoPath) return;

    setDirty(false);
    setEditingRemote(null);
    setAdding(false);
    setNewName("");
    setNewUrl("");

    // Ensure accounts list is fresh — the dialog reads from useAccountStore
    // which may be empty if the user opened the manage dialog before ever
    // opening the account switcher.
    loadAccounts();

    ipc.git
      .identity(repoPath)
      .then((id) => {
        setIdentity(id);
        setNameDraft(id.name ?? "");
        setEmailDraft(id.email ?? "");
      })
      .catch((e) => notify.error(notify.humanize(notify.fromError(e))));

    setLoadingRemotes(true);
    ipc.git
      .remotes(repoPath)
      .then(setRemotes)
      .catch((e) => notify.error(notify.humanize(notify.fromError(e))))
      .finally(() => setLoadingRemotes(false));

    loadIdentities();
  }, [open, repoPath, loadIdentities]);

  // Apply a curated identity to the .git/config drafts.
  function applyCurated(id: string | null) {
    if (id === null) {
      // No curated identity; reset to whatever is currently in .git/config.
      setNameDraft(identity.name ?? "");
      setEmailDraft(identity.email ?? "");
      setDirty(false);
      return;
    }
    const i = identities.find((x) => x.id === id);
    if (!i) return;
    setNameDraft(i.name);
    setEmailDraft(i.email);
    setDirty(true);
  }

  function resetIdentity() {
    setNameDraft(identity.name ?? "");
    setEmailDraft(identity.email ?? "");
    setDirty(false);
  }

  async function saveIdentity() {
    if (!repoPath) return;
    setSavingIdentity(true);
    try {
      await ipc.git.setIdentity(
        repoPath,
        nameDraft.trim() || null,
        emailDraft.trim() || null,
      );
      setIdentity({
        name: nameDraft.trim() || null,
        email: emailDraft.trim() || null,
      });
      setDirty(false);
      notify.success(t("repoManage.identitySaved", "Identity saved"));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setSavingIdentity(false);
    }
  }

  async function clearIdentity() {
    if (!repoPath) return;
    setSavingIdentity(true);
    try {
      await ipc.git.setIdentity(repoPath, null, null);
      setIdentity({ name: null, email: null });
      setNameDraft("");
      setEmailDraft("");
      setDirty(false);
      notify.info(t("repoManage.identityCleared", "Identity cleared"));
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setSavingIdentity(false);
    }
  }

  function switchToAccount(id: string) {
    const acc = accounts.find((a) => a.id === id);
    if (!acc) return;
    // Repo-scoped dialog: pin the chosen account to this repo only.
    if (!activeRepo) return;
    useAccountStore.getState().setForRepo(activeRepo.id, acc);
    notify.success(
      t("repoManage.accountSwitched", "Switched to {{name}}", {
        name: acc.username,
      }),
    );
  }

  async function refreshRemotes() {
    if (!repoPath) return;
    setLoadingRemotes(true);
    try {
      const next = await ipc.git.remotes(repoPath);
      setRemotes(next);
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setLoadingRemotes(false);
    }
  }

  async function addRemote() {
    if (!repoPath) return;
    const n = newName.trim();
    const u = newUrl.trim();
    if (!n || !u) {
      notify.warning(
        t("repoManage.remoteRequired", "Name and URL are required"),
      );
      return;
    }
    setAddingBusy(true);
    try {
      await ipc.git.addRemote(repoPath, n, u);
      notify.success(t("repoManage.remoteAdded", "Remote added"), {
        description: n,
      });
      setAdding(false);
      setNewName("");
      setNewUrl("");
      await refreshRemotes();
      onMutated?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setAddingBusy(false);
    }
  }

  function startEdit(r: ipc.RemoteInfo) {
    setEditingRemote(r.name);
    setEditUrl(r.url);
    setEditPushUrl(r.push_url ?? "");
  }

  async function saveEdit() {
    if (!repoPath || editingRemote === null) return;
    setEditBusy(true);
    try {
      await ipc.git.setRemoteUrl(
        repoPath,
        editingRemote,
        editUrl.trim(),
        editPushUrl.trim() || null,
      );
      notify.success(t("repoManage.remoteUpdated", "Remote updated"));
      setEditingRemote(null);
      await refreshRemotes();
      onMutated?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setEditBusy(false);
    }
  }

  async function deleteRemote(name: string) {
    if (!repoPath) return;
    const ok = await confirmAction({
      title: t("repoManage.removeRemoteTitle", "Remove Remote"),
      description: t("repoManage.confirmRemoveRemote", {
        defaultValue: `Remove remote "${name}"? This only removes it from this repo.`,
        name,
      }).replace("{{name}}", name),
      confirmText: t("common.remove", "Remove"),
      variant: "danger",
    });
    if (!ok) return;
    try {
      await ipc.git.removeRemote(repoPath, name);
      notify.success(
        t("repoManage.remoteRemoved", "Remote removed"),
        { description: name },
      );
      await refreshRemotes();
      onMutated?.();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    }
  }

  if (!repoPath) return null;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="repo-manage-backdrop"
          className="fixed inset-0 z-50 flex items-center justify-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" />
          <motion.div
            key="repo-manage-panel"
            className="relative flex max-h-[88vh] w-full max-w-2xl flex-col rounded-xl border bg-card shadow-2xl"
            initial={{ y: 16, opacity: 0, scale: 0.97 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 8, opacity: 0, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.1 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b px-5 py-3">
              <div className="flex items-center gap-3">
                <h2 className="flex items-center gap-2 font-semibold">
                  <FolderCog className="size-4 text-primary" />
                  {t("repoManage.title", "Manage repository")}
                  {repoName && (
                    <span className="font-mono text-xs text-muted-foreground">
                      ({repoName})
                    </span>
                  )}
                </h2>
                {repoPath && (
                  <button
                    onClick={async () => {
                      try {
                        await ipc.repos.openInFileManager(repoPath, null);
                      } catch (err) {
                        notify.error(notify.humanize(notify.fromError(err)));
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                    title={t("actions.revealInExplorer", "Reveal in File Explorer")}
                  >
                    <FolderOpen className="size-3 text-amber-500" />
                    <span>{t("actions.revealInExplorer", "Reveal in File Explorer")}</span>
                  </button>
                )}
              </div>
              <button
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent cursor-pointer"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </header>

            <div className="flex-1 space-y-6 overflow-y-auto p-5 scrollbar-thin">
              {/* Account section (GitHub/GitLab) */}
              <Section
                icon={<Github className="size-3.5" />}
                title={t("repoManage.accountTitle", "Account")}
                description={t(
                  "repoManage.accountHint",
                  "The active GitHub/GitLab account used for fetch, push, and pull requests on this repo.",
                )}
              >
                {accounts.length === 0 ? (
                  <div className="rounded-md border bg-muted/30 px-3 py-4 text-center text-xs text-muted-foreground">
                    {t(
                      "repoManage.noAccounts",
                      "No GitHub or GitLab accounts added yet. Use ⌘⇧A to add one.",
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {accounts.map((a) => {
                      const isCurrent = currentAccount?.id === a.id;
                      return (
                        <button
                          key={a.id}
                          onClick={() => switchToAccount(a.id)}
                          className={cn(
                            "group flex w-full items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors",
                            isCurrent
                              ? "border-primary bg-primary/5"
                              : "bg-background hover:bg-accent",
                          )}
                        >
                          {a.avatar_url ? (
                            <img
                              src={a.avatar_url}
                              alt=""
                              className="size-7 shrink-0 rounded-full"
                            />
                          ) : (
                            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted border border-border/60 font-mono text-xs font-semibold">
                              {a.username[0]?.toUpperCase()}
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">
                                {a.display_name || a.username}
                              </span>
                              <span
                                className={cn(
                                  "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] border",
                                  a.provider === "github"
                                    ? "border-border/70 bg-muted/70 text-foreground"
                                    : "border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400",
                                )}
                              >
                                {a.provider === "github" ? "GitHub" : "GitLab"}
                              </span>
                            </div>
                            <div className="truncate font-mono text-xs text-muted-foreground">
                              {a.email}
                            </div>
                          </div>
                          {isCurrent ? (
                            <span className="shrink-0 rounded-md bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                              {t("repoManage.active", "active")}
                            </span>
                          ) : (
                            <span className="shrink-0 text-[11px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                              {t("repoManage.useAccount", "Use")}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </Section>

              {/* Identity section (per-repo git config) */}
              <Section
                icon={<UserCircle2 className="size-3.5" />}
                title={t("repoManage.identityTitle", "Git identity")}
                description={t(
                  "repoManage.identityHint",
                  "Per-repo user.name and user.email. Stored in .git/config — never global.",
                )}
                actions={
                  <button
                    onClick={() => setManagerOpen(true)}
                    className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-accent"
                    title={t(
                      "identities.managerOpenTooltip",
                      "Open the git identities manager",
                    )}
                  >
                    {t("identities.managerAction", "Manage identities")}
                    <ChevronRight className="size-3" />
                  </button>
                }
              >
                {identities.length > 0 && (
                  <div className="mb-3">
                    <div className="mb-1 text-xs font-medium text-muted-foreground">
                      {t(
                        "repoManage.useCurated",
                        "Apply a saved identity:",
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {identities.map((i) => {
                        // Highlight if its name+email matches the drafts.
                        const isApplied =
                          nameDraft === i.name &&
                          emailDraft === i.email;
                        return (
                          <button
                            key={i.id}
                            onClick={() => applyCurated(i.id)}
                            className={cn(
                              "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors",
                              isApplied
                                ? "border-primary bg-primary/10 text-primary"
                                : "bg-background hover:bg-accent",
                            )}
                            title={i.email}
                          >
                            {i.avatar_url ? (
                              <img
                                src={i.avatar_url}
                                alt=""
                                className="size-3.5 rounded-full"
                              />
                            ) : (
                              <span
                                className={cn(
                                  "size-1.5 rounded-full",
                                  i.provider === "github"
                                    ? "bg-provider-github"
                                    : i.provider === "gitlab"
                                      ? "bg-provider-gitlab"
                                      : "bg-muted-foreground",
                                )}
                              />
                            )}
                            {i.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field
                    label={t("repoManage.name", "Name")}
                    value={nameDraft}
                    onChange={(v) => {
                      setNameDraft(v);
                      setDirty(true);
                    }}
                    placeholder="Ada Lovelace"
                  />
                  <Field
                    label={t("repoManage.email", "Email")}
                    value={emailDraft}
                    onChange={(v) => {
                      setEmailDraft(v);
                      setDirty(true);
                    }}
                    placeholder="ada@example.com"
                    type="email"
                  />
                </div>

                <div className="mt-4 flex items-center justify-end gap-2">
                  <button
                    onClick={clearIdentity}
                    disabled={savingIdentity}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                    title={t(
                      "repoManage.clearIdentity",
                      "Remove user.name and user.email from this repo",
                    )}
                  >
                    <RotateCcw className="size-3" />
                    {t("repoManage.clear", "Clear")}
                  </button>
                  <button
                    onClick={resetIdentity}
                    disabled={!dirty || savingIdentity}
                    className="rounded-md px-3 py-1.5 text-xs hover:bg-accent disabled:opacity-50"
                  >
                    {t("actions.cancel")}
                  </button>
                  <button
                    onClick={saveIdentity}
                    disabled={!dirty || savingIdentity}
                    className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  >
                    {savingIdentity ? (
                      t("common.saving", "Saving…")
                    ) : (
                      <>
                        <Check className="size-3" />
                        {t("actions.save")}
                      </>
                    )}
                  </button>
                </div>
              </Section>

              {/* Remotes section */}
              <Section
                icon={<Link2 className="size-3.5" />}
                title={t("repoManage.remotesTitle", "Remotes")}
                description={t(
                  "repoManage.remotesHint",
                  "Add, edit, or remove git remotes for this repository.",
                )}
                actions={
                  <button
                    onClick={() => setAdding((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs hover:bg-accent"
                  >
                    <Plus className="size-3" />
                    {t("repoManage.addRemote", "Add remote")}
                  </button>
                }
              >
                {adding && (
                  <div className="mb-3 rounded-md border bg-muted/30 p-3">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-[160px_1fr]">
                      <input
                        autoFocus
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="origin"
                        className="rounded-md border bg-background px-2 py-1.5 font-mono text-xs"
                      />
                      <input
                        value={newUrl}
                        onChange={(e) => setNewUrl(e.target.value)}
                        placeholder="https://github.com/owner/repo.git"
                        className="rounded-md border bg-background px-2 py-1.5 font-mono text-xs"
                      />
                    </div>
                    <div className="mt-2 flex justify-end gap-2">
                      <button
                        onClick={() => {
                          setAdding(false);
                          setNewName("");
                          setNewUrl("");
                        }}
                        className="rounded-md px-2 py-1 text-xs hover:bg-accent"
                      >
                        {t("actions.cancel")}
                      </button>
                      <button
                        onClick={addRemote}
                        disabled={addingBusy}
                        className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                      >
                        {addingBusy
                          ? t("common.saving", "Saving…")
                          : t("actions.add")}
                      </button>
                    </div>
                  </div>
                )}

                {loadingRemotes && remotes.length === 0 ? (
                  <Skeleton />
                ) : remotes.length === 0 ? (
                  <div className="rounded-md border bg-muted/30 px-3 py-6 text-center text-xs text-muted-foreground">
                    {t("repoManage.noRemotes", "No remotes configured.")}
                  </div>
                ) : (
                  <ul className="space-y-1.5">
                    {remotes.map((r) =>
                      editingRemote === r.name ? (
                        <li
                          key={r.name}
                          className="rounded-md border bg-muted/30 p-2"
                        >
                          <div className="mb-1 font-mono text-xs font-medium">
                            {r.name}
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <input
                              autoFocus
                              value={editUrl}
                              onChange={(e) => setEditUrl(e.target.value)}
                              placeholder="Fetch URL"
                              className="rounded-md border bg-background px-2 py-1 font-mono text-xs"
                            />
                            <input
                              value={editPushUrl}
                              onChange={(e) =>
                                setEditPushUrl(e.target.value)
                              }
                              placeholder="Push URL (optional)"
                              className="rounded-md border bg-background px-2 py-1 font-mono text-xs"
                            />
                          </div>
                          <div className="mt-2 flex justify-end gap-2">
                            <button
                              onClick={() => setEditingRemote(null)}
                              className="rounded-md px-2 py-1 text-xs hover:bg-accent"
                            >
                              {t("actions.cancel")}
                            </button>
                            <button
                              onClick={saveEdit}
                              disabled={editBusy}
                              className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                            >
                              {editBusy
                                ? t("common.saving", "Saving…")
                                : t("actions.save")}
                            </button>
                          </div>
                        </li>
                      ) : (
                        <li
                          key={r.name}
                          className="group flex items-start gap-2 rounded-md border bg-background px-3 py-2"
                        >
                          <Link2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          <div className="min-w-0 flex-1">
                            <div className="font-mono text-xs font-medium">
                              {r.name}
                            </div>
                            <div className="truncate font-mono text-[11px] text-muted-foreground">
                              {r.url}
                            </div>
                            {r.push_url && r.push_url !== r.url && (
                              <div className="truncate font-mono text-[11px] text-muted-foreground/70">
                                push → {r.push_url}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              onClick={() => startEdit(r)}
                              className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover:opacity-100"
                              title={t("actions.edit", "Edit")}
                              aria-label="Edit remote"
                            >
                              <Pencil className="size-3" />
                            </button>
                            <button
                              onClick={() => deleteRemote(r.name)}
                              className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-destructive group-hover:opacity-100"
                              title={t("actions.remove", "Remove")}
                              aria-label="Remove remote"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        </li>
                      ),
                    )}
                  </ul>
                )}
              </Section>
            </div>

            <footer className="flex items-center justify-end border-t bg-muted/30 px-5 py-3">
              <button
                onClick={onClose}
                className="rounded-md px-3 py-1.5 text-sm hover:bg-accent"
              >
                {t("actions.close")}
              </button>
            </footer>
          </motion.div>
        </motion.div>
      )}

      <GitIdentityManagerDialog
        open={managerOpen}
        onClose={() => setManagerOpen(false)}
      />
    </AnimatePresence>
  );
}

function Section({
  icon,
  title,
  description,
  actions,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  description?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            {icon}
            {title}
          </h3>
          {description && (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="shrink-0">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        type={type}
        className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
      />
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-1.5">
      {Array.from({ length: 2 }).map((_, i) => (
        <div
          key={i}
          className="h-10 animate-pulse rounded-md border bg-muted/30"
        />
      ))}
    </div>
  );
}