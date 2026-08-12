import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Github, KeyRound, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAccountStore } from "@/features/accounts/store";
import type { AddAccountInput, Provider } from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function AddAccountDialog({ open, onClose }: Props) {
  const { t } = useTranslation();
  const add = useAccountStore((s) => s.add);

  const [provider, setProvider] = useState<Provider>("github");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  function reset() {
    setProvider("github");
    setUsername("");
    setEmail("");
    setDisplayName("");
    setToken("");
  }

  async function submit() {
    if (!username.trim() || !email.trim() || !token.trim()) {
      notify.warning(
        t("accounts.requiredHint", "Username, email, and token are required"),
      );
      return;
    }
    setBusy(true);
    try {
      const input: AddAccountInput = {
        provider,
        username: username.trim(),
        email: email.trim(),
        display_name: displayName.trim() || username.trim(),
        avatar_url: null,
        token: token.trim(),
      };
      await add(input);
      notify.success(t("accounts.added", "Account added"));
      reset();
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
                {t("accounts.addPatTitle", "Add account with PAT")}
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
              {/* Provider tabs */}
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
                label={t("accounts.token", "Personal Access Token")}
                value={token}
                onChange={setToken}
                placeholder={provider === "github" ? "ghp_…" : "glpat-…"}
                type="password"
                hint={t(
                  "accounts.tokenHint",
                  "Stored in OS keyring; never persisted to SQLite.",
                )}
              />
            </div>

            <footer className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-3">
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
                {t("actions.add")}
              </button>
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