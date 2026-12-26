import type { SftpProfile } from "@/lib/ipc";
import { cleanPath, getEffectiveLocalPath, joinPath } from "@/lib/path";

type ProfilePaths = Pick<SftpProfile, "local_path" | "remote_path">;

function normalizeSegments(path: string) {
  const clean = cleanPath(path);
  const prefix = clean.startsWith("//") ? "//" : clean.startsWith("/") ? "/" : "";
  const parts: string[] = [];
  for (const part of clean.slice(prefix.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== ".." && !/^[a-z]:$/i.test(parts.at(-1)!)) {
      parts.pop();
    } else if (part !== ".." || (!prefix && !/^[a-z]:$/i.test(parts.at(-1) ?? ""))) {
      parts.push(part);
    }
  }
  const normalized = prefix + parts.join("/");
  return /^[a-z]:$/i.test(normalized) ? `${normalized}/` : normalized;
}

function relativeWithin(path: string, root: string, ignoreCase: boolean): string | null {
  if (!root) return null;
  const candidate = ignoreCase ? path.toLowerCase() : path;
  const base = ignoreCase ? root.toLowerCase() : root;
  if (candidate === base) return "";
  const prefix = base.endsWith("/") ? base : `${base}/`;
  return candidate.startsWith(prefix) ? path.slice(prefix.length) : null;
}

function isWindowsPath(path: string) {
  const normalized = cleanPath(path);
  return /^[a-z]:\//i.test(normalized) || normalized.startsWith("//");
}

function isAbsoluteLocalPath(path: string) {
  return isWindowsPath(path) || path.startsWith("/");
}

export function getSftpLocalBase(repoPath: string, localPath?: string | null) {
  return normalizeSegments(getEffectiveLocalPath(repoPath, localPath));
}

export function normalizeSftpLocalPath(repoPath: string, value: string): string | null {
  const clean = cleanPath(value);
  if (!clean || clean === "." || clean === "/") return null;
  if (isWindowsPath(clean) || (clean.startsWith("/") && (!repoPath || cleanPath(repoPath).startsWith("/")))) {
    return normalizeSegments(clean);
  }
  return normalizeSegments(clean.replace(/^\/+/, "")) || null;
}

export function getSftpRemoteRelativePath(remoteBase: string, remotePath: string): string | null {
  const root = normalizeSegments(remoteBase || "/") || ".";
  const path = normalizeSegments(remotePath);
  if (root === ".") {
    return !path.startsWith("/") && path !== ".." && !path.startsWith("../") ? path : null;
  }
  return relativeWithin(path, root, false);
}

export function normalizeSftpRelativePath(path: string): string | null {
  const clean = cleanPath(path);
  if (!clean || clean.startsWith("/") || /^[a-z]:/i.test(clean)) return null;
  const relative = normalizeSegments(clean);
  return relative === ".." || relative.startsWith("../") ? null : relative || ".";
}

export function getSftpLocalEditorPath(repoPath: string, localBase: string, relativePath: string) {
  const fullPath = normalizeSegments(joinPath(localBase, relativePath));
  return relativeWithin(fullPath, normalizeSegments(repoPath), isWindowsPath(repoPath)) ?? fullPath;
}

export function getSftpGitignoreTarget(repoPath: string, localBase: string, relativePath: string) {
  const relative = normalizeSftpRelativePath(relativePath);
  if (!repoPath || !relative) return null;
  const pattern = relativeWithin(normalizeSegments(joinPath(localBase, relative)), normalizeSegments(repoPath), isWindowsPath(repoPath));
  return pattern ? { repoPath, pattern } : null;
}

/** Translate an editor tab into the profile's local/remote coordinate system. */
export function getSftpEditorTarget(
  repoPath: string,
  profile: ProfilePaths,
  filePath: string,
  source: "local" | "remote",
  allowRoot = false,
) {
  const localBase = getSftpLocalBase(repoPath, profile.local_path);
  const remoteBase = normalizeSegments(profile.remote_path || "/") || ".";
  if (!localBase || !remoteBase) return null;
  const cleanFile = cleanPath(filePath);
  const relativePath = source === "remote"
    ? getSftpRemoteRelativePath(remoteBase, cleanFile)
    : relativeWithin(
      normalizeSegments(isAbsoluteLocalPath(cleanFile) ? cleanFile : joinPath(repoPath, cleanFile)),
      localBase,
      isWindowsPath(localBase),
    );
  // A file outside the mapping must never be uploaded under a guessed path.
  if (relativePath === null || (!relativePath && !allowRoot)) return null;
  return {
    localBase,
    relativePath: relativePath || ".",
    localPath: joinPath(localBase, relativePath),
    remotePath: joinPath(remoteBase, relativePath),
  };
}

export function getSftpUploadSelection(repoPath: string, profile: ProfilePaths, paths: string[]) {
  const mappings = paths.map((path) => getSftpEditorTarget(repoPath, profile, path, "local", true));
  if (!mappings.length || mappings.some((mapping) => !mapping)) return null;
  return {
    localBase: mappings[0]!.localBase,
    relativePaths: [...new Set(mappings.map((mapping) => mapping!.relativePath))],
  };
}

export function getSftpProfileContext(profile: SftpProfile | null | undefined, repoPath: string) {
  if (!profile) return null;
  return JSON.stringify([
    profile.id, profile.server_id, profile.repo_id, profile.host, profile.port, profile.username,
    getSftpLocalBase(repoPath, profile.local_path), normalizeSegments(profile.remote_path || "/") || ".",
  ]);
}

export function getSftpTransferRoot(repoPath: string, profile: ProfilePaths, suppliedBase: string) {
  const expected = getSftpLocalBase(repoPath, profile.local_path);
  const supplied = normalizeSegments(suppliedBase);
  return expected && relativeWithin(supplied, expected, isWindowsPath(expected)) === "" ? expected : null;
}
