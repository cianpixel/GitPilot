/**
 * Centralized toast helpers. Wraps `sonner` with i18n-friendly defaults
 * so callers don't need to remember the library's surface.
 */
import { toast } from "sonner";
import { humanize as humanizeErr } from "@/lib/humanize";

export const notify = {
  success: (
    msg: string,
    opts?: {
      description?: string;
      action?: {
        label: string;
        onClick: (event?: unknown) => void;
      };
      duration?: number;
    },
  ) => toast.success(msg, opts),
  error: (msgOrErr: unknown, opts?: { description?: string }) => {
    const raw = typeof msgOrErr === "string" ? msgOrErr : notify.fromError(msgOrErr);
    return toast.error(humanizeErr(raw), opts);
  },
  info: (msg: string, opts?: { description?: string }) =>
    toast.info(msg, opts),
  warning: (msg: string, opts?: { description?: string }) =>
    toast.warning(msg, opts),

  /** Humanize and format any thrown error or message into a clean string */
  getErrorMessage: (e: unknown): string => humanizeErr(notify.fromError(e)),

  /**
   * Promise wrapper that surfaces the actual error message on failure.
   *
   * Why custom: sonner's `toast.promise` only accepts a string return from
   * the error handler, so users only see the static "Push failed" title and
   * never the real reason (e.g. "Authentication failed", "Could not resolve
   * host", "No upstream configured"). We build the toast manually so we can
   * pass the exception's text as the *description*, which is the
   * second-line field beneath the title.
   *
   * - `success` / `error` may be plain strings or `(value) => string` /
   *   `(error) => string` functions.
   * - On failure, the toast shows `<title>: <reason>` as the title and
   *   the full error text as the description, so the user knows exactly
   *   what went wrong.
   */
  promise: <T,>(
    p: Promise<T> | (() => Promise<T>),
    msgs: {
      loading: string;
      success: string | ((value: T) => string);
      error: string | ((error: unknown) => string);
      cancelled?: string;
    },
    onProgressSetup?: (
      updateLoading: (text: string, description?: string) => void,
    ) => Promise<(() => void) | void> | (() => void) | void,
    loadingOptions?: { action: { label: string; onClick: (event: { preventDefault: () => void }) => void } },
  ) => {
    const id = toast.loading(msgs.loading, loadingOptions);
    let unlisten: (() => void) | void | undefined;
    let settled = false;
    const setup = Promise.resolve().then(async () => {
      if (!onProgressSetup) return;
      const cleanup = await onProgressSetup((text, description) => {
        if (settled) return;
        toast.loading(text, { id, description, ...loadingOptions });
      });
      if (typeof cleanup === "function") {
        if (settled) cleanup();
        else unlisten = cleanup;
      }
    }).catch(() => {
      // Progress is best-effort; a listener failure must not block the operation.
    });
    // Factories subscribe before invoking Git, so short operations lose no events.
    const operation = typeof p === "function" ? setup.then(p) : p;
    return operation
      .then((value) => {
        settled = true;
        if (typeof unlisten === "function") unlisten();
        const title =
          typeof msgs.success === "function" ? msgs.success(value) : msgs.success;
        toast.success(title, { id, description: undefined, action: undefined });
        return value;
      })
      .catch((err) => {
        settled = true;
        if (typeof unlisten === "function") unlisten();
        if (msgs.cancelled && typeof err === "object" && err !== null && "kind" in err && err.kind === "Cancelled") {
          toast.info(msgs.cancelled, { id, description: undefined, action: undefined });
          throw err;
        }
        const reason = notify.getErrorMessage(err);
        const errVal =
          typeof msgs.error === "function" ? msgs.error(err) : msgs.error;
        const title = errVal.includes(reason) ? errVal : `${errVal}: ${reason}`;
        toast.error(title, {
          id,
          description: reason,
          action: undefined,
        });
        throw err;
      });
  },

  /** Best-effort: turn an unknown thrown value into a short user message. */
  fromError: (e: unknown): string => {
    if (typeof e === "string") return e;
    if (e instanceof Error) return e.message;
    // Tauri command errors often come through as plain objects with a
    // `message` field — try that first.
    if (e && typeof e === "object" && "message" in e) {
      const m = (e as { message: unknown }).message;
      if (typeof m === "string") return m;
    }
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  },

  /**
   * Translate raw backend errors into user-friendly messages before
   * surfacing them in a toast. Delegates to the shared `humanize`
   * helper so `RepoToolbar` and the rest of the app see identical
   * output for the same error string.
   */
  humanize: (raw: string): string => humanizeErr(raw),
};
