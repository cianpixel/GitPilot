import type { AppUpdateInfo } from "./ipc";

const DAY_MS = 24 * 60 * 60 * 1000;

interface Attempt {
  version: string;
  checkedAt: number;
}

interface Options {
  check: () => Promise<AppUpdateInfo>;
  storage: () => Pick<Storage, "getItem" | "setItem">;
  storageKey: string;
  now?: () => number;
}

export function createUpdateChecker({
  check,
  storage,
  storageKey,
  now = Date.now,
}: Options) {
  let lastAttempt: Attempt | null = null;
  let inFlight: Promise<AppUpdateInfo> | null = null;

  function readAttempt(): Attempt | null {
    try {
      const saved: unknown = JSON.parse(
        storage().getItem(storageKey) ?? "null",
      );
      if (
        saved &&
        typeof saved === "object" &&
        "version" in saved &&
        "checkedAt" in saved &&
        typeof saved.version === "string" &&
        typeof saved.checkedAt === "number" &&
        Number.isFinite(saved.checkedAt) &&
        saved.checkedAt >= 0
      ) {
        const attempt = saved as Attempt;
        if (!lastAttempt || attempt.checkedAt > lastAttempt.checkedAt)
          lastAttempt = attempt;
      }
    } catch {
      // An unavailable or corrupt storage record must not break startup.
    }
    return lastAttempt;
  }

  function saveAttempt(attempt: Attempt) {
    lastAttempt = attempt;
    try {
      storage().setItem(storageKey, JSON.stringify(attempt));
    } catch {
      // In-memory throttling still prevents duplicate checks during this session.
    }
  }

  function request(version: string): Promise<AppUpdateInfo> {
    if (inFlight) return inFlight;
    const checkedAt = now();
    // Record attempts before networking, including failures, to avoid retry loops on startup.
    saveAttempt({ version, checkedAt });
    inFlight = Promise.resolve()
      .then(check)
      .then((info) => {
        saveAttempt({ version: info.current_version, checkedAt });
        return info;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  return {
    checkManually: request,
    checkAutomatically(version: string): Promise<AppUpdateInfo | null> {
      if (inFlight) return Promise.resolve(null);
      const attempt = readAttempt();
      const elapsed = attempt ? now() - attempt.checkedAt : Infinity;
      if (attempt?.version === version && elapsed >= 0 && elapsed < DAY_MS) {
        return Promise.resolve(null);
      }
      return request(version);
    },
  };
}
