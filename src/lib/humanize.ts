/**
 * Translate raw backend/git errors into user-friendly messages.
 *
 * Specifically tailored to libgit2 + HTTP remote error strings. The
 * mapping is intentionally narrow: broad substring matching (e.g.
 * "not found" alone) caused false positives on empty repos where
 * libgit2 reports "reference 'refs/heads/main' not found" for an
 * unborn HEAD. That was misclassified as "this folder is not a git
 * repo" and produced a confusing toast. Each branch now requires a
 * specific phrase that only the intended error class contains.
 */
import { t } from "i18next";


/**
 * Match errors that mean "this folder is not a git repository at all".
 *
 * We deliberately exclude generic "not found" — that's how libgit2
 * talks about missing refs, branches, and remotes too. Use the more
 * specific phrases that only libgit2 / our IPC layer emit when the
 * `.git` directory is missing or the path is wrong.
 */
export const humanizeNotRepo = (raw: string): string => {
  const lower = raw.toLowerCase();
  if (
    lower.includes("not a git repo") ||
    lower.includes("not a git repository") ||
    lower.includes("could not find repository") ||
    lower.includes("class=repository") ||
    lower.includes("no git") ||
    // The error from libgit2 when something walks the repo before any
    // commit. Class+code pair is the unambiguous signal — never match
    // on the message text alone, because the same phrase appears in
    // empty-repo errors from non-repository commands (e.g. `log`).
    (lower.includes("class=reference") && lower.includes("unbornbranch"))
  ) {
    return t(
      "err.notGitRepo",
      "This folder is not a Git repository. Click \"Initialize Git Repository\" in the Changes pane to start tracking changes.",
    );
  }
  return raw;
};

/**
 * Extract clean, informative error message from an AI provider error without guessing.
 */
export const humanizeAi = (raw: string): string => {
  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      const msg =
        (typeof parsed?.error?.message === "string" && parsed.error.message) ||
        (typeof parsed?.error === "string" && parsed.error) ||
        (typeof parsed?.message === "string" && parsed.message);
      if (msg) {
        const prefix = raw.slice(0, jsonMatch.index).trim().replace(/[:\s]+$/, "");
        return prefix ? `${prefix}: ${msg}` : msg;
      }
    }
  } catch {
    // fallback to cleaned string
  }

  return raw
    .replace(/^ai error:\s*/i, "")
    .replace(/^provider error:\s*/i, "")
    .trim() || raw;
};

/**
 * Recognise remote / network errors and explain next step in plain English.
 * Falls back to the raw string when the cause is unknown so we never
 * swallow information.
 *
 *  - 401 / Unauthorized → PAT missing scope / expired / revoked
 *  - 403 / Forbidden    → rate-limited or repo blocked
 *  - 404                → wrong remote URL or no access
 *  - "resolve host"     → offline / DNS
 */
export const humanizeRemote = (raw: string): string => {
  const lower = raw.toLowerCase();

  // If this is an AI / LLM engine error, do not misclassify as a Git remote error
  // and do not swallow the provider's actual message with generic assumptions.
  if (
    lower.includes("gemini") ||
    lower.includes("ollama") ||
    lower.includes("openai") ||
    lower.includes("anthropic") ||
    lower.includes("llm") ||
    lower.includes("ai_engine") ||
    lower.startsWith("ai error:") ||
    lower.includes("provider error:")
  ) {
    return humanizeAi(raw);
  }

  if (lower.includes("401") || lower.includes("unauthorized")) {
    return t(
      "err.401",
      "GitHub rejected the token (401). The personal access token may be expired, revoked, or missing the 'repo' scope. Re-add it from Settings → Accounts.",
    );
  }
  if (lower.includes("403") || lower.includes("forbidden")) {
    return t(
      "err.403",
      "Access forbidden (403). Rate-limited, SSO-restricted, or the token lacks required scopes.",
    );
  }
  if (lower.includes("404")) {
    return t(
      "err.404",
      "Remote not found (404). Check the remote URL and that the account has access to the repository.",
    );
  }
  if (
    lower.includes("notfastforward") ||
    lower.includes("non-fast-forward") ||
    lower.includes("not present locally") ||
    lower.includes("push rejected")
  ) {
    return t(
      "err.notFastForward",
      "Push rejected (Non-fast-forward): Remote repository contains commits that are not present locally. Pull/Fetch first, or use Force Push to overwrite.",
    );
  }
  if (lower.includes("resolve host") || lower.includes("network")) {
    return t(
      "err.net",
      "Network error — cannot reach the remote host. Check your internet connection.",
    );
  }
  return raw;
};

/** Match database constraint errors and map them to friendly explanations. */
export const humanizeDb = (raw: string): string => {
  const lower = raw.toLowerCase();
  if (lower.includes("unique constraint") && lower.includes("repos.path")) {
    return t("err.repoAlreadyExists", "This repository is already in your list.");
  }

  return raw;
};

/** Convenience: chain all, since call sites often want the union. */
export const humanize = (raw: string): string =>
  humanizeDb(humanizeRemote(humanizeNotRepo(raw)));