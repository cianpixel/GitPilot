import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  UserCircle2,
  ChevronDown,
  Plus,
  X,
  Bookmark,
  GitBranch,
  Star,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useGitIdentityStore } from "@/features/identities/store";
import { cn } from "@/lib/utils";

/** Identity read from `git config user.name/email` for the active repo. */
export interface RepoIdentity {
  name: string;
  email: string;
}

interface Props {
  /** Currently selected identity id, or null = "ad-hoc from form". */
  value: string | null;
  /** Fallback name/email when no curated identity is selected. */
  fallbackName: string;
  fallbackEmail: string;
  /** Notified when the user picks (or deselects) an identity. */
  onChange: (next: {
    id: string | null;
    name: string;
    email: string;
  }) => void;
  /** Optional callback to open the full add/edit form. */
  onAddNew?: () => void;
  /**
   * Identity currently set in `git config` for this repo. Rendered as an
   * implicit row at the top of the picker when it differs from every
   * curated identity (and is non-empty). Allows the user to either commit
   * with it or promote it to a curated identity.
   */
  repoIdentity?: RepoIdentity | null;
}

export function GitIdentityPicker({
  value,
  fallbackName,
  fallbackEmail,
  onChange,
  onAddNew,
  repoIdentity,
}: Props) {
  const { t } = useTranslation();
  const { identities, load, upsert } = useGitIdentityStore();
  const [open, setOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (identities.length === 0) load();
  }, [identities.length, load]);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  // Only show the implicit row if name+email are set in the repo AND no
  // curated identity already matches (case-insensitive email compare).
  const implicit: RepoIdentity | null =
    repoIdentity &&
    repoIdentity.name.trim() &&
    repoIdentity.email.trim() &&
    !identities.some(
      (i) =>
        i.email.toLowerCase() === repoIdentity.email.trim().toLowerCase(),
    )
      ? {
          name: repoIdentity.name.trim(),
          email: repoIdentity.email.trim(),
        }
      : null;

  // Resolve what the chip button should display.
  // Priority: curated row matching `value` > caller-supplied current
  // selection (selected) > repo implicit identity > fallback chain.
  const curated = identities.find((i) => i.id === value);
  const effectiveName =
    curated?.name ||
    (value === null ? fallbackName : "") ||
    implicit?.name ||
    (repoIdentity?.name ?? "");
  const effectiveEmail =
    curated?.email ||
    (value === null ? fallbackEmail : "") ||
    implicit?.email ||
    (repoIdentity?.email ?? "");

  const displayName = effectiveName.trim() || "—";
  const displayEmail = effectiveEmail.trim();

  function pick(i: ipc.GitIdentityView) {
    onChange({ id: i.id, name: i.name, email: i.email });
    setOpen(false);
  }

  function pickImplicit() {
    if (!implicit) return;
    onChange({ id: null, name: implicit.name, email: implicit.email });
    setOpen(false);
  }

  async function saveImplicit() {
    if (!implicit) return;
    const saved = await upsert({
      id: null,
      name: implicit.name,
      email: implicit.email,
      avatar_url: null,
      provider: null,
      linked_account_id: null,
    });
    // Promote: select the now-curated row.
    onChange({ id: saved.id, name: saved.name, email: saved.email });
    setOpen(false);
  }

  function clear() {
    // "Clear" = reset to a blank ad-hoc state. Caller controls fallback
    // chain and may repopulate on its own.
    onChange({ id: null, name: "", email: "" });
    setOpen(false);
  }

  return (
    <div className="relative min-w-0 w-full" ref={popoverRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn(
          "inline-flex w-full max-w-full min-w-0 items-start gap-1.5 rounded-md border bg-background px-2 py-1 text-xs transition-colors hover:bg-accent",
          open && "bg-accent",
        )}
        title={
          implicit
            ? t(
                "identities.repoAuthorHint",
                `From repo config: ${implicit.name} <${implicit.email}>`,
                { name: implicit.name, email: implicit.email },
              )
            : displayEmail ? `${displayName} <${displayEmail}>` : displayName
        }
      >
        <UserCircle2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-left text-xs leading-tight">
          <span className="block min-w-0 max-w-full shrink-0 truncate font-medium" title={displayName}>
            {displayName}
          </span>
          {displayEmail && (
            <span className="block min-w-0 max-w-full shrink-0 truncate text-muted-foreground" title={displayEmail}>
              &lt;{displayEmail}&gt;
            </span>
          )}
        </span>
        <ChevronDown className="size-3 shrink-0 self-start text-muted-foreground" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.12 }}
            className="absolute right-0 top-full z-30 mt-1 w-80 rounded-md border bg-popover p-1 shadow-md"
          >
            {implicit && (
              <>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={pickImplicit}
                  className={cn(
                    "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent",
                    value === null &&
                      displayEmail === implicit.email &&
                      "bg-accent",
                  )}
                >
                  <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">
                      {implicit.name}
                    </div>
                    <div className="truncate text-muted-foreground">
                      {implicit.email}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      saveImplicit();
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] hover:bg-background/40 cursor-pointer"
                    title={t(
                      "identities.saveImplicit",
                      "Save as a curated identity",
                    )}
                  >
                    <Bookmark className="size-3" />
                    {t("actions.save", "Save")}
                  </button>
                </div>
                <div className="mx-2 my-1 border-b" />
              </>
            )}

            {identities.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-muted-foreground">
                {t(
                  "identities.empty",
                  "No saved identities yet. Add one to switch author quickly.",
                )}
              </div>
            ) : (
              <ul className="max-h-72 space-y-0.5 overflow-y-auto">
                {identities.map((i) => (
                  <li
                    key={i.id}
                    onClick={() => pick(i)}
                    className={cn(
                      "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-xs hover:bg-accent",
                      value === i.id && "bg-accent",
                    )}
                  >
                    {i.avatar_url ? (
                      <img
                        src={i.avatar_url}
                        alt=""
                        className="size-5 shrink-0 rounded-full"
                      />
                    ) : (
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-mono text-[10px]">
                        {i.name[0]?.toUpperCase()}
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 truncate">
                        <span className="truncate font-medium">{i.name}</span>
                        {i.is_default && (
                          <Star className="size-2.5 shrink-0 fill-amber-500 text-amber-500" />
                        )}
                      </div>
                      <div className="truncate text-muted-foreground">
                        {i.email}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-1 flex items-center justify-between border-t px-1 pt-1">
              {value !== null && (
                <button
                  type="button"
                  onClick={clear}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground cursor-pointer"
                  title={t("identities.useFallback", "Use current account")}
                >
                  <X className="size-3" />
                  {t("common.clear", "Clear")}
                </button>
              )}
              {onAddNew && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onAddNew();
                  }}
                  className="ml-auto inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] hover:bg-accent"
                >
                  <Plus className="size-3" />
                  {t("identities.addNew", "Add identity")}
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
