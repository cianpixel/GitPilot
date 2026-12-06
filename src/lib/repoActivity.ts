import { normalizePath } from "./path";

const activeOperations = new Map<string, number>();
const activePushes = new Map<string, Set<string>>();
const pushListeners = new Set<() => void>();

export function subscribePushOperations(listener: () => void): () => void {
  pushListeners.add(listener);
  return () => {
    pushListeners.delete(listener);
  };
}

export function hasActivePush(repoPath: string): boolean {
  return (activePushes.get(normalizePath(repoPath))?.size ?? 0) > 0;
}

export function getSingleActivePush(repoPath: string): string | null {
  const ids = activePushes.get(normalizePath(repoPath));
  return ids?.size === 1 ? (ids.values().next().value ?? null) : null;
}

export async function withPushOperation<T>(
  repoPath: string,
  operationId: string,
  run: () => Promise<T>,
): Promise<T> {
  const key = normalizePath(repoPath);
  const ids = activePushes.get(key) ?? new Set<string>();
  if (ids.has(operationId))
    throw new Error("Push operation is already running");
  ids.add(operationId);
  activePushes.set(key, ids);
  pushListeners.forEach((listener) => listener());
  try {
    return await withRepoOperation(repoPath, run);
  } finally {
    ids.delete(operationId);
    if (!ids.size) activePushes.delete(key);
    pushListeners.forEach((listener) => listener());
  }
}

export function isRepoOperationActive(repoPath: string): boolean {
  return (activeOperations.get(normalizePath(repoPath)) ?? 0) > 0;
}

/** Track the whole IPC operation, including rejected or synchronously thrown calls. */
export async function withRepoOperation<T>(
  repoPath: string,
  run: () => Promise<T>,
): Promise<T> {
  const key = normalizePath(repoPath);
  activeOperations.set(key, (activeOperations.get(key) ?? 0) + 1);
  try {
    return await run();
  } finally {
    const remaining = (activeOperations.get(key) ?? 1) - 1;
    if (remaining > 0) activeOperations.set(key, remaining);
    else activeOperations.delete(key);
  }
}

/** Coalesce watcher events until Git has finished updating refs and the working tree. */
export function createRepoRefreshQueue({
  repoPath,
  isActionEcho,
  refresh,
}: {
  repoPath: string;
  isActionEcho: () => boolean;
  refresh: () => void;
}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const flush = () => {
    timer = null;
    if (disposed) return;
    if (isRepoOperationActive(repoPath)) {
      timer = setTimeout(flush, 200);
    } else if (!isActionEcho()) {
      refresh();
    }
  };

  return {
    request() {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (!isRepoOperationActive(repoPath) && isActionEcho()) return;
      timer = setTimeout(flush, 200);
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
