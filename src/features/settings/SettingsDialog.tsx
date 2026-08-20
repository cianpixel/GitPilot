import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Settings,
  X,
  Sparkles,
  Eye,
  EyeOff,
  UserCircle2,
  ChevronRight,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useThemeStore } from "@/app/theme";
import { useGitIdentityStore } from "@/features/identities/store";
import { useRepoStore } from "@/features/repos/store";
import { GitIdentityManagerDialog } from "@/features/identities/GitIdentityManagerDialog";
import { BackupSettingsSection } from "@/features/settings/BackupSettingsSection";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";

interface Props {
  open: boolean;
  onClose: () => void;
}

interface ProviderConfig {
  id: string;
  label: string;
  defaultModel: string;
  defaultBaseUrl: string;
  keyPlaceholder: string;
  /** True if the provider has a no-cost tier suitable for personal use. */
  free: boolean;
  /** Short human-readable note shown under the selected free option,
   *  pointing at where to grab an API key and what the limits are. */
  freeNote?: string;
}

const PROVIDERS: readonly ProviderConfig[] = [
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "sk-…",
    free: false,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    defaultModel: "claude-3-5-sonnet-20241022",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    keyPlaceholder: "sk-ant-…",
    free: false,
  },
  {
    id: "gemini",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-flash",
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    keyPlaceholder: "AIza…",
    free: true,
    freeNote: "aistudio.google.com — 15 RPM, 1M TPM, 1.5K RPD",
  },
  {
    id: "groq",
    label: "Groq (free tier)",
    defaultModel: "llama-3.3-70b-versatile",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    keyPlaceholder: "gsk_…",
    free: true,
    freeNote: "console.groq.com — 30 RPM, no credit card",
  },
  {
    id: "openrouter",
    label: "OpenRouter (free models)",
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-…",
    free: true,
    freeNote: "openrouter.ai — 50 free req/day",
  },
  {
    id: "cerebras",
    label: "Cerebras (free trial)",
    defaultModel: "gpt-oss-120b",
    defaultBaseUrl: "https://api.cerebras.ai/v1",
    keyPlaceholder: "csk-…",
    free: true,
    freeNote: "cloud.cerebras.ai — $5 credit, 30 days",
  },
  {
    id: "mistral",
    label: "Mistral (experimental)",
    defaultModel: "mistral-small-latest",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    keyPlaceholder: "ms-…",
    free: true,
    freeNote: "console.mistral.ai — experimental tier, limits vary",
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM (free tier)",
    defaultModel: "meta/llama-3.1-70b-instruct",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    keyPlaceholder: "nvapi-…",
    free: true,
    freeNote: "build.nvidia.com — 40 RPM",
  },
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI (free)",
    defaultModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    // The trailing /v1 is required for OpenAI-compatible mode. The
    // account id is filled in by the user via Base URL on first save.
    defaultBaseUrl:
      "https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1",
    keyPlaceholder: "cf-…",
    free: true,
    freeNote: "dash.cloudflare.com — 10K neurons/day",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    defaultModel: "qwen2.5-coder:7b",
    defaultBaseUrl: "http://localhost:11434",
    keyPlaceholder: "",
    free: true,
    freeNote: "local — no limits",
  },
];

// Per-provider UI state. We keep one entry per provider the user has
// visited during this dialog session so switching tabs never overwrites
// values the user just typed. Without this, switching from OpenAI to
// Gemini would clobber the model name, base URL, and key field the user
// had typed for OpenAI — which is exactly the "data resets on tab
// switch" symptom we want to fix.
interface ProviderFormState {
  model: string;
  baseUrl: string;
  apiKey: string;
  hasApiKey: boolean;
  // Whether this entry came from the persisted DB row, vs. being
  // typed-and-not-yet-saved. Once the user hits Save, we flip this on
  // so a subsequent tab switch + switch-back preserves the saved values
  // verbatim instead of treating them as unsaved.
  fromDb: boolean;
}

function freshProviderState(p: ProviderConfig): ProviderFormState {
  return {
    model: p.defaultModel,
    baseUrl: p.defaultBaseUrl,
    apiKey: "",
    hasApiKey: false,
    fromDb: false,
  };
}

export function SettingsDialog({ open, onClose }: Props) {
  const { t } = useTranslation();
  // The provider whose tab is currently visible. Starts empty so the
  // DB-load effect can populate it once we know what's saved.
  const [provider, setProvider] = useState<string>("");
  // Cache of per-provider form state. Lazily filled: when the user
  // switches to a tab that hasn't been visited yet, we seed it from
  // PROVIDERS defaults; when the user hits Save we mark that entry as
  // `fromDb: true` and the entry survives subsequent tab switches.
  const [formByProvider, setFormByProvider] = useState<
    Record<string, ProviderFormState>
  >({});
  // Mirror of `formByProvider` so effects that read the cache from
  // inside their callback don't capture a stale closure. Without this
  // the keyring-probe effect would either have to list `formByProvider`
  // in deps (re-firing on every keystroke) or see stale data when
  // deciding whether to short-circuit.
  const formByProviderRef = useRef(formByProvider);
  formByProviderRef.current = formByProvider;
  // Password visibility toggle. Per-tab so a user opening the eye on
  // Gemini doesn't expose the key on the OpenAI tab they switch to.
  const [showKeyByProvider, setShowKeyByProvider] = useState<
    Record<string, boolean>
  >({});
  const [maxDiffChars, setMaxDiffChars] = useState<number>(8192);
  const [styleLearningEnabled, setStyleLearningEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  // Brief "Saved ✓" flash on the AI Save button so the user gets explicit
  // confirmation that the key actually landed in the keyring without
  // having to close and reopen the dialog. Per-tab so flashing Groq
  // doesn't show a stale "Saved ✓" pill after switching to OpenAI.
  const [justSavedByProvider, setJustSavedByProvider] = useState<
    Record<string, boolean>
  >({});
  // Tracks whether the initial DB load has run for this dialog open.
  // Until then, the Save button stays disabled so we don't persist
  // empty defaults over the user's real saved configuration.
  const [loaded, setLoaded] = useState(false);

  const themeMode = useThemeStore((s) => s.mode);
  const setTheme = useThemeStore((s) => s.set);
  const browseUninitialized = useRepoStore((s) => s.browseUninitialized);
  const setBrowseUninitialized = useRepoStore((s) => s.setBrowseUninitialized);
  const identityCount = useGitIdentityStore((s) => s.identities.length);
  const loadIdentities = useGitIdentityStore((s) => s.load);
  const [managerOpen, setManagerOpen] = useState(false);

  useEffect(() => {
    if (open) loadIdentities();
  }, [open, loadIdentities]);

  // Initial DB load on dialog open. Pulls every persisted provider
  // configuration plus the active provider id in a single IPC call,
  // seeds the per-provider cache for all of them at once, and
  // remembers which provider is "active" (i.e. the one generation
  // uses) so the Save button can promote the current tab to active.
  //
  // We deliberately do NOT wipe the cache when the dialog closes —
  // any in-session unsaved edits would be lost. The next open rebuilds
  // the cache from DB; tabs the user has visited but never saved keep
  // their unsaved values only until that next open.
  useEffect(() => {
    if (!open) {
      // Reset the load guard so the next open is a fresh load.
      setLoaded(false);
      return;
    }
    let cancelled = false;
    ipc.ai
      .listSettings()
      .then((bundle) => {
        if (cancelled) return;
        // Seed the cache for every persisted provider row. We pick the
        // first row as the active provider when the backend doesn't
        // report one — older installs may have rows but no active
        // singleton (the active row is only written by new versions).
        const initialProvider =
          bundle.active_provider ?? bundle.providers[0]?.provider ?? "";
        const next: Record<string, ProviderFormState> = {};
        for (const row of bundle.providers) {
          const match = PROVIDERS.find((p) => p.id === row.provider);
          next[row.provider] = {
            model: row.model || match?.defaultModel || "",
            baseUrl: row.base_url ?? match?.defaultBaseUrl ?? "",
            apiKey: "",
            hasApiKey: row.has_api_key,
            fromDb: true,
          };
        }
        // Pre-seed every other provider with PROVIDERS defaults so
        // switching tabs never shows an empty form for a brand-new
        // configuration. The cache value will be overwritten the
        // moment the user edits anything.
        for (const p of PROVIDERS) {
          if (!next[p.id]) {
            next[p.id] = freshProviderState(p);
          }
        }
        setProvider(initialProvider);
        setFormByProvider(next);
        const activeRow = bundle.providers.find(
          (r) => r.provider === initialProvider,
        );
        if (activeRow) {
          setMaxDiffChars(activeRow.max_diff_chars);
          setStyleLearningEnabled(activeRow.style_learning_enabled);
        }
        setLoaded(true);
      })
      .catch((e) => {
        if (!cancelled) notify.error(notify.humanize(notify.fromError(e)));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Esc closes the dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Safety net: the initial load effect seeds the cache for every
  // provider (with PROVIDERS defaults for those that don't have a
  // persisted row), so this should be a no-op in practice. It exists
  // for the narrow race where a provider id is added to PROVIDERS
  // after the dialog was first opened in a session — in that case
  // `formByProvider` wouldn't have an entry for it yet, and we want
  // to lazily fill it in instead of crashing on `form?.model`.
  useEffect(() => {
    if (!loaded) return;
    if (!provider) return;
    if (formByProviderRef.current[provider]) return;
    const match = PROVIDERS.find((p) => p.id === provider);
    if (!match) return;
    setFormByProvider((prev) => ({
      ...prev,
      [provider]: freshProviderState(match),
    }));
  }, [provider, loaded]);

  // When the user visits a tab for the first time after the initial
  // load (or any time we want to reflect a key saved outside this
  // dialog session — e.g. via keyring import), probe the keyring to
  // update the "saved" pill. We only do this for tabs that don't
  // already know they have a saved key, so the user's typed-but-
  // unsaved values are never overwritten by an IPC probe.
  useEffect(() => {
    if (!loaded) return;
    if (!provider) return;
    // Re-derive from latest state via the ref to avoid the stale-
    // closure trap without listing `formByProvider` in deps (which
    // would re-fire this effect on every keystroke and IPC roundtrip).
    const existing = formByProviderRef.current[provider];
    if (existing && existing.hasApiKey) return;
    let cancelled = false;
    ipc.ai
      .hasApiKey(provider)
      .then((v) => {
        if (cancelled) return;
        setFormByProvider((prev) => {
          const cur = prev[provider];
          if (!cur) return prev;
          // Skip the no-op update so React's identity check doesn't
          // force a re-render of the whole Settings dialog on every
          // probe response.
          if (cur.hasApiKey === v) return prev;
          return { ...prev, [provider]: { ...cur, hasApiKey: v } };
        });
      })
      .catch(() => {
        /* swallow — pill just won't show */
      });
    return () => {
      cancelled = true;
    };
  }, [provider, loaded]);

  // Look up the active provider config and the current tab's form
  // snapshot. Until the initial load completes (provider === "") we
  // fall back to OpenAI as a render-stable default so the UI doesn't
  // flash before data arrives. The form snapshot may not exist yet on
  // the very first render — `null` is fine, the JSX handles it by
  // rendering empty inputs against the provider's defaults.
  const activeProvider =
    PROVIDERS.find((p) => p.id === provider) ?? PROVIDERS[0];
  const form = provider ? formByProvider[provider] : undefined;
  const showKey = provider ? !!showKeyByProvider[provider] : false;
  const justSaved = provider ? !!justSavedByProvider[provider] : false;
  // Convenience setters that route writes through the per-provider
  // cache instead of touching a flat top-level state. Centralizing this
  // here keeps the JSX free of `formByProvider` plumbing and makes it
  // impossible for a setter to forget to update the cache.
  function updateForm(patch: Partial<ProviderFormState>) {
    if (!provider) return;
    setFormByProvider((prev) => {
      const cur =
        prev[provider] ??
        (activeProvider ? freshProviderState(activeProvider) : null);
      if (!cur) return prev;
      return { ...prev, [provider]: { ...cur, ...patch } };
    });
  }
  function setShowKey(v: boolean) {
    if (!provider) return;
    setShowKeyByProvider((prev) => ({ ...prev, [provider]: v }));
  }

  // Whether hitting Save would actually succeed. Ollama doesn't need a
  // key; every other provider requires either a previously-stored key
  // (the "saved" pill is on) or a fresh value in the input. Blocking
  // Save up-front here prevents the user from triggering
  // `OpenAI requires an API key` errors at the backend with no hint
  // about what to do.
  const canSaveAndWarn =
    provider === "ollama" ||
    !!(form?.apiKey.trim() || form?.hasApiKey);

  async function save() {
    // Don't persist before the DB load finishes — we'd otherwise write
    // defaults on top of the user's real saved configuration.
    if (!provider || !loaded || !form) return;
    const trimmedKey = form.apiKey.trim();
    setSaving(true);
    setJustSavedByProvider((prev) => ({ ...prev, [provider]: false }));
    try {
      await ipc.ai.setSettings({
        provider,
        model: form.model.trim(),
        base_url: form.baseUrl.trim() || null,
        api_key: trimmedKey || null,
        style_learning_enabled: styleLearningEnabled,
        max_diff_chars: maxDiffChars,
        // Saving on a tab always promotes that tab to the active
        // generation client. Without this the user would have to
        // (a) save the configuration, then (b) click an "activate"
        // button — two steps where one sufficed for the legacy
        // single-row schema.
        make_active: true,
      });
      notify.success(t("settings.ai.saved"));
      // Update the cache so the values the user just saved are now the
      // baseline for this tab. If they typed a key, clear it from the
      // input (it's in the keyring now) and flip the "saved" pill on.
      // If they didn't type a key, leave the pill state alone — whatever
      // was already stored is still stored.
      updateForm({
        fromDb: true,
        apiKey: trimmedKey ? "" : form.apiKey,
        hasApiKey: trimmedKey ? true : form.hasApiKey,
      });
      setJustSavedByProvider((prev) => ({ ...prev, [provider]: true }));
      // Note: we intentionally do NOT close the dialog here. Closing
      // every time the user hit Save on the AI section made it
      // impossible to verify the key was actually stored (the field is
      // a password input and the keyring is opaque), or to tweak a
      // second provider without reopening the dialog.
      window.setTimeout(
        () =>
          setJustSavedByProvider((prev) => ({
            ...prev,
            [provider]: false,
          })),
        1500,
      );
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            key="settings-dialog"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            className="w-[520px] max-w-[92vw] max-h-[90vh] overflow-y-auto rounded-lg border border-border bg-background p-6 shadow-xl scrollbar-thin"
            initial={{ scale: 0.96, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0.96, opacity: 0 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-5 flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-lg font-semibold">
                <Settings className="h-5 w-5" />
                {t("settings.title", "Settings")}
              </h2>
              <button
                className="rounded p-1 text-muted-foreground hover:bg-muted"
                onClick={onClose}
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Appearance section */}
            <Section title={t("settings.appearance.title", "Appearance")}>
              <Field
                label={t("settings.appearance.theme", "Theme")}
              >
                <div className="grid grid-cols-3 gap-2">
                  {(["light", "dark", "system"] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setTheme(m)}
                      className={cn(
                        "rounded border px-3 py-2 text-sm transition",
                        themeMode === m
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border hover:bg-muted",
                      )}
                    >
                      {m === "light"
                        ? t("settings.appearance.light", "Light")
                        : m === "dark"
                          ? t("settings.appearance.dark", "Dark")
                          : t("settings.appearance.system", "System")}
                    </button>
                  ))}
                </div>
              </Field>
            </Section>

            {/* Git identities section */}
            <Section
              title={t("settings.identities.title", "Git identities")}
            >
              <button
                type="button"
                onClick={() => setManagerOpen(true)}
                className="group flex w-full items-center justify-between rounded-md border bg-background px-3 py-2 text-left text-sm transition-colors hover:bg-accent"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <UserCircle2 className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <div className="truncate font-medium">
                      {t(
                        "settings.identities.manage",
                        "Manage git identities",
                      )}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {t(
                        "settings.identities.manageHint",
                        "Quick-pick author for commits and repos.",
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {t("settings.identities.count", "{{count}} saved", {
                      count: identityCount,
                    })}
                  </span>
                  <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </div>
              </button>
            </Section>

            {/* Workspace & Repositories section */}
            <Section title={t("settings.workspace.title", "Workspace")}>
              <div className="flex items-center justify-between gap-4 rounded-md border bg-background px-3 py-2.5">
                <div className="flex flex-col min-w-0">
                  <span className="text-sm font-medium text-foreground">
                    {t(
                      "settings.workspace.browseUninitialized",
                      "Browse files in uninitialized folders",
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                    {t(
                      "settings.workspace.browseUninitializedDesc",
                      "Show file list and code preview when opening folders that are not yet Git repositories. Turn off to display the classic centered Git init screen.",
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={browseUninitialized}
                  onClick={() => setBrowseUninitialized(!browseUninitialized)}
                  className={cn(
                    "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                    browseUninitialized ? "bg-primary" : "bg-muted",
                  )}
                >
                  <span
                    className={cn(
                      "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                      browseUninitialized ? "translate-x-4" : "translate-x-0",
                    )}
                  />
                </button>
              </div>
            </Section>

            {/* AI section */}
            <Section title={t("settings.ai.title", "AI commit messages")}>
              <Field label={t("settings.ai.provider", "Provider")}>
                <div className="grid grid-cols-2 gap-2">
                  {PROVIDERS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setProvider(p.id)}
                      className={cn(
                        "flex flex-col items-start gap-0.5 rounded border px-3 py-2 text-sm transition text-left",
                        provider === p.id
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border hover:bg-muted",
                      )}
                      title={p.freeNote ?? undefined}
                    >
                      <span className="flex w-full items-center justify-between gap-2">
                        <span>{p.label}</span>
                        {p.free && (
                          <span
                            className={cn(
                              "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                              provider === p.id
                                ? "bg-primary/20 text-primary"
                                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
                            )}
                          >
                            Free
                          </span>
                        )}
                      </span>
                      {p.freeNote && provider === p.id && (
                        <span className="text-[11px] font-normal text-muted-foreground">
                          {p.freeNote}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </Field>

              <Field label={t("settings.ai.model", "Model")}>
                <input
                  className="w-full rounded border border-input bg-background px-3 py-2 text-sm"
                  value={form?.model ?? ""}
                  onChange={(e) => updateForm({ model: e.target.value })}
                  placeholder={activeProvider?.defaultModel}
                />
              </Field>

              <Field
                label={t(
                  "settings.ai.baseUrl",
                  "Base URL (optional)",
                )}
              >
                <input
                  className="w-full rounded border border-input bg-background px-3 py-2 text-sm"
                  value={form?.baseUrl ?? ""}
                  onChange={(e) => updateForm({ baseUrl: e.target.value })}
                  placeholder={activeProvider?.defaultBaseUrl}
                />
              </Field>

              <Field
                label={t(
                  "settings.ai.apiKey",
                  "API key (stored in OS keyring)",
                )}
              >
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    className="w-full rounded border border-input bg-background px-3 py-2 pr-9 text-sm"
                    value={form?.apiKey ?? ""}
                    onChange={(e) => {
                      const next = e.target.value;
                      // Typing clears the "saved" pill until the user
                      // actually saves again — otherwise we'd lie about
                      // which value is currently in the keyring.
                      updateForm({
                        apiKey: next,
                        hasApiKey: next.length > 0 ? false : form?.hasApiKey ?? false,
                      });
                    }}
                    placeholder={
                      form?.hasApiKey
                        ? t(
                            "settings.apiKeySavedPlaceholder",
                            "••• saved — type to replace",
                          )
                        : activeProvider?.keyPlaceholder ?? ""
                    }
                  />
                  <button
                    type="button"
                    className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted"
                    onClick={() => setShowKey(!showKey)}
                    aria-label={showKey ? "Hide key" : "Show key"}
                  >
                    {showKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {form?.hasApiKey
                    ? t(
                        "settings.apiKeySavedHint",
                        "A key for this provider is already stored in the OS keychain. Leave blank to keep it, or type a new value to replace it.",
                      )
                    : t(
                        "settings.apiKeyHint",
                        `Leave blank to keep the previously stored key for ${activeProvider?.label ?? "this provider"}. Keys are saved per-provider in the OS keychain.`,
                      )}
                </p>
              </Field>

              <Field
                label={t(
                  "settings.ai.styleLearning",
                  "Learn style from recent commits",
                )}
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={styleLearningEnabled}
                    onChange={(e) =>
                      setStyleLearningEnabled(e.target.checked)
                    }
                  />
                  {t(
                    "settings.styleLearningHint",
                    "Pass the last 5 commit subjects to the model so it matches the project's style.",
                  )}
                </label>
              </Field>

              <Field
                label={t("settings.ai.maxDiff", "Max diff size (chars)")}
              >
                <input
                  type="number"
                  min={1024}
                  max={65536}
                  step={1024}
                  className="w-32 rounded border border-input bg-background px-3 py-2 text-sm"
                  value={maxDiffChars}
                  onChange={(e) => setMaxDiffChars(Number(e.target.value))}
                />
              </Field>
            </Section>

            {/* Backup & Restore section */}
            <Section title={t("settings.backup.sectionTitle", "Data Backup & Restore")}>
              <BackupSettingsSection />
            </Section>

            <div className="mt-6 flex flex-col items-end gap-1.5">
              {!canSaveAndWarn && (
                <p
                  className="text-xs text-amber-600 dark:text-amber-400"
                  role="status"
                >
                  {t(
                    "settings.ai.missingKey",
                    `Enter an API key for ${activeProvider?.label ?? "this provider"} before saving — otherwise the AI can't run.`,
                  )}
                </p>
              )}
              <div className="flex gap-2">
                <button
                  className="rounded px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted"
                  onClick={onClose}
                >
                  {t("actions.cancel")}
                </button>
                <button
                  className="flex items-center gap-1.5 rounded bg-primary px-4 py-1.5 text-sm text-primary-foreground hover:opacity-90 disabled:opacity-50"
                  onClick={save}
                  disabled={saving || !loaded || !provider || !canSaveAndWarn}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {saving
                    ? t("common.saving", "Saving…")
                    : justSaved
                      ? t("actions.saved", "Saved ✓")
                      : t("actions.save")}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
      </AnimatePresence>
      <GitIdentityManagerDialog
        open={managerOpen}
        onClose={() => setManagerOpen(false)}
      />
    </>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-6">
      <div className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </div>
      <div className="space-y-3">{children}</div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="mb-1 text-xs font-medium text-muted-foreground">
        {label}
      </div>
      {children}
    </div>
  );
}
