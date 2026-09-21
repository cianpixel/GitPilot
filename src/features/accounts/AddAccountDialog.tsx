import { useState, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Github, KeyRound, X, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAccountStore } from "@/features/accounts/store";
import type { AddAccountInput, Provider, AccountView, UpdateAccountInput } from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { confirmAction } from "@/lib/confirm";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  /** When provided, the dialog opens in edit mode for that account. */
  account?: AccountView | null;
}

export function AddAccountDialog({ open, onClose, account }: Props) {
  const { t } = useTranslation();
  const add = useAccountStore((s) => s.add);
  const update = useAccountStore((s) => s.update);
  const remove = useAccountStore((s) => s.remove);

  const isEdit = !!account;

  const [provider, setProvider] = useState<Provider>(account?.provider ?? "github");
  const [username, setUsername] = useState(account?.username ?? "");
  const [email, setEmail] = useState(account?.email ?? "");
  const [displayName, setDisplayName] = useState(account?.display_name ?? "");
  const [isDefault, setIsDefault] = useState(account?.is_default ?? false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (account) {
      setProvider(account.provider);
      setUsername(account.username);
      setEmail(account.email);
      setDisplayName(account.display_name);
      setIsDefault(account.is_default);
    } else {
      setProvider("github");
      setUsername("");
      setEmail("");
      setDisplayName("");
      setIsDefault(false);
    }
    setToken("");
  }, [account]);

  function reset() {
    setProvider(account?.provider ?? "github");
    setUsername(account?.username ?? "");
    setEmail(account?.email ?? "");
    setDisplayName(account?.display_name ?? "");
    setIsDefault(account?.is_default ?? false);
    setToken("");
  }

  async function submit() {
    if (!username.trim() || !email.trim()) {
      notify.warning(
        t("accounts.requiredHint", "Username and email are required"),
      );
      return;
    }
    if (!isEdit && !token.trim()) {
      notify.warning(t("accounts.tokenRequired", "Token is required"));
      return;
    }
    setBusy(true);
    try {
      if (isEdit) {
        const input: UpdateAccountInput = {
          username: username.trim(),
          email: email.trim(),
          display_name: displayName.trim() || username.trim(),
          avatar_url: account.avatar_url,
          is_default: isDefault,
          ...(token.trim() ? { token: token.trim() } : {}),
        };
        await update(account.id, input);
        notify.success(t("accounts.updated", "Account updated"));
      } else {
        const input: AddAccountInput = {
          provider,
          username: username.trim(),
          email: email.trim(),
          display_name: displayName.trim() || username.trim(),
          avatar_url: null,
          token: token.trim(),
          is_default: isDefault,
        };
        await add(input);
        notify.success(t("accounts.added", "Account added"));
      }
      reset();
      onClose();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function del() {
    if (!account) return;
    const ok = await confirmAction({
      title: t("accounts.confirmDeleteTitle", "Remove account"),
      description: t(
        "accounts.confirmDelete",
        `Remove account "${account.display_name || account.username}"? Stored credentials in OS keyring will also be deleted.`,
        { name: account.display_name || account.username },
      ),
      confirmText: t("actions.remove", "Remove"),
      cancelText: t("actions.cancel", "Cancel"),
      variant: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await remove(account.id);
      notify.success(t("accounts.removed", "Account removed"));
      onClose();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[60] flex items-center justify-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" />
          <motion.div
            className="relative w-full max-w-lg rounded-xl border bg-card shadow-2xl"
            initial={{ y: 16, opacity: 0, scale: 0.97 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 8, opacity: 0, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.1 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b px-5 py-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <KeyRound className="size-4" />
                {isEdit
                  ? t("accounts.editTitle", "Edit account")
                  : t("accounts.addPatTitle", "Add account with PAT")}
              </h2>
              <button
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </header>

            <div className="space-y-4 p-5">
              {/* Provider tabs - hidden in edit mode */}
              {!isEdit && (
                <div className="flex gap-1 border-b bg-muted/30 -mx-5 px-5 pt-1">
                  {(["github", "gitlab"] as const).map((p) => (
                    <button
                      key={p}
                      onClick={() => setProvider(p)}
                      className={cn(
                        "rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors",
                        provider === p
                          ? "border-b-2 border-primary text-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {p === "github" ? (
                        <span className="inline-flex items-center gap-1">
                          <Github className="size-3" />
                          GitHub
                        </span>
                      ) : (
                        "GitLab"
                      )}
                    </button>
                  ))}
                </div>
              )}

              <Field
                label={t("accounts.username", "Username")}
                value={username}
                onChange={setUsername}
                placeholder="octocat"
                autoFocus
              />
              <Field
                label={t("accounts.email", "Email")}
                value={email}
                onChange={setEmail}
                placeholder="octocat@example.com"
                type="email"
              />
              <Field
                label={t("accounts.displayName", "Display name")}
                value={displayName}
                onChange={setDisplayName}
                placeholder="The Octocat"
              />
              <Field
                label={
                  isEdit
                    ? t("accounts.newToken", "New Personal Access Token")
                    : t("accounts.token", "Personal Access Token")
                }
                value={token}
                onChange={setToken}
                placeholder={
                  isEdit
                    ? t("accounts.tokenPlaceholderEdit", "Leave blank to keep existing token")
                    : (provider === "github" ? "ghp_…" : "glpat-…")
                }
                type="password"
                hint={t(
                  "accounts.tokenHint",
                  "Stored in OS keyring; never persisted to SQLite.",
                )}
              />

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="rounded border-border size-3.5 accent-foreground cursor-pointer"
                />
                <span className="text-xs font-medium text-foreground">
                  {t("accounts.setAsDefault", "Set as default account")}
                </span>
              </label>
            </div>

            <footer className="flex items-center justify-between border-t bg-muted/30 px-5 py-3">
              <div>
                {isEdit && (
                  <button
                    type="button"
                    onClick={del}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="size-3.5" />
                    {t("actions.remove", "Remove")}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={onClose}
                  className="rounded-md px-3 py-1.5 text-sm hover:bg-accent"
                >
                  {t("actions.cancel")}
                </button>
                <button
                  onClick={submit}
                  disabled={busy}
                  className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {isEdit ? t("actions.save") : t("actions.add")}
                </button>
              </div>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface FieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  autoFocus?: boolean;
  hint?: string;
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = "text",
  autoFocus,
  hint,
}: FieldProps) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </label>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        type={type}
        autoFocus={autoFocus}
        className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}