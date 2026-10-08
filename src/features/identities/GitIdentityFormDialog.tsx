import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useGitIdentityStore } from "@/features/identities/store";
import { useAccountStore } from "@/features/accounts/store";

import { confirmAction } from "@/lib/confirm";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Provided for edit mode. */
  editing?: ipc.GitIdentityView | null;
}

export function GitIdentityFormDialog({ open, onClose, editing }: Props) {
  const { t } = useTranslation();
  const upsert = useGitIdentityStore((s) => s.upsert);
  const remove = useGitIdentityStore((s) => s.remove);
  const accounts = useAccountStore((s) => s.accounts);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [linkedAccountId, setLinkedAccountId] = useState<string | null>(null);
  const [isDefault, setIsDefault] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setEmail(editing?.email ?? "");
    setLinkedAccountId(editing?.linked_account_id ?? null);
    setIsDefault(editing?.is_default ?? false);
  }, [open, editing]);

  async function save() {
    if (!name.trim() || !email.trim()) return;
    setBusy(true);
    try {
      // Infer provider from the linked account if the user picked one.
      const linked = accounts.find((a) => a.id === linkedAccountId);
      const provider = editing?.provider ?? linked?.provider ?? null;
      await upsert({
        id: editing?.id ?? null,
        name: name.trim(),
        email: email.trim(),
        avatar_url: editing?.avatar_url ?? null,
        provider,
        linked_account_id: linkedAccountId,
        is_default: isDefault,
      });
      onClose();
    } finally {
      setBusy(false);
    }
  }

  async function del() {
    if (!editing) return;
    const ok = await confirmAction({
      title: t("identities.deleteTitle", "Remove Identity"),
      description: t(
        "identities.confirmDelete",
        `Remove identity "${editing.name}"?`,
        { name: editing.name },
      ),
      confirmText: t("actions.delete", "Delete"),
      variant: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await remove(editing.id);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={onClose}
        >
          <motion.div
            className="w-[420px] max-w-[92vw] rounded-lg border bg-background p-5 shadow-2xl"
            initial={{ scale: 0.97, opacity: 0, y: 6 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.97, opacity: 0, y: 6 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-3 text-sm font-semibold">
              {editing
                ? t("identities.editTitle", "Edit identity")
                : t("identities.addTitle", "Add git identity")}
            </h3>

            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("identities.name", "Name")}
                </label>
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t("identities.email", "Email")}
                </label>
                <input
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="ada@example.com"
                  type="email"
                  className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                />
              </div>

              {accounts.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted-foreground">
                    {t(
                      "identities.linkedAccount",
                      "Link to GitHub/GitLab account (optional)",
                    )}
                  </label>
                  <select
                    value={linkedAccountId ?? ""}
                    onChange={(e) =>
                      setLinkedAccountId(e.target.value || null)
                    }
                    className="w-full rounded-md border bg-background px-2 py-2 text-sm"
                  >
                    <option value="">
                      {t("identities.noLink", "— No link —")}
                    </option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.provider}/{a.username} ({a.email})
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    {t(
                      "identities.linkedHint",
                      "When you commit with this identity, also switch the active GitHub/GitLab account.",
                    )}
                  </p>
                </div>
              )}

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="rounded border-border size-3.5 accent-foreground cursor-pointer"
                />
                <span className="text-xs font-medium text-foreground">
                  {t("identities.setAsDefault", "Set as default git identity")}
                </span>
              </label>
            </div>

            <div className="mt-5 flex items-center justify-between gap-2">
              <div>
                {editing && (
                  <button
                    type="button"
                    onClick={del}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs text-destructive hover:bg-accent disabled:opacity-50"
                  >
                    <Trash2 className="size-3" />
                    {t("actions.remove")}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md px-3 py-1.5 text-xs hover:bg-accent"
                >
                  {t("actions.cancel")}
                </button>
                <button
                  type="button"
                  onClick={save}
                  disabled={busy || !name.trim() || !email.trim()}
                  className="rounded-md bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {t("actions.save")}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}