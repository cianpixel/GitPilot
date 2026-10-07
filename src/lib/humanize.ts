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
import { t as tr } from "i18next";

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
    return tr(
      "err.notGitRepo",
      "This folder is not a Git repository. Click \"Initialize Git Repository\" in the Changes pane to start tracking changes.",
    );
  }
  return raw;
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

  // If this is an AI / LLM engine error, do not misclassify as a Git remote error.
  if (
    lower.includes("gemini") ||
    lower.includes("ollama") ||
    lower.includes("openai") ||
    lower.includes("anthropic") ||
    lower.includes("llm") ||
    lower.includes("ai_engine")
  ) {
    if (lower.includes("404")) {
      return tr(
        "err.ai404",
        "AI model or endpoint not found (404). Please verify your model name and provider in Settings → AI.",
      );
    }
    if (
      lower.includes("401") ||
      lower.includes("403") ||
      lower.includes("unauthorized") ||
      lower.includes("api key")
    ) {
      return tr(
        "err.aiAuth",
        "AI API key invalid or unauthorized. Please check your API key in Settings → AI.",
      );
    }
    return raw;
  }

  if (lower.includes("401") || lower.includes("unauthorized")) {
    return tr(
      "err.401",
      "GitHub rejected the token (401). The personal access token may be expired, revoked, or missing the 'repo' scope. Re-add it from Settings → Accounts.",
    );
  }
  if (lower.includes("403") || lower.includes("forbidden")) {
    return tr(
      "err.403",
      "Access forbidden (403). Rate-limited, SSO-restricted, or the token lacks required scopes.",
    );
  }
  if (lower.includes("404")) {
    return tr(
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
    return tr(
      "err.notFastForward",
      "Push rejected (Non-fast-forward): Remote repository contains commits that are not present locally. Pull/Fetch first, or use Force Push to overwrite.",
    );
  }
  if (lower.includes("resolve host") || lower.includes("network")) {
    return tr(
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
    return tr("err.repoAlreadyExists", "This repository is already in your list.");
  }
  return raw;
};

/** Convenience: chain all, since call sites often want the union. */
export const humanize = (raw: string): string =>
  humanizeDb(humanizeRemote(humanizeNotRepo(raw)));