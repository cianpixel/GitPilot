import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";

/**
 * Build-time version embedded by Vite from package.json
 */
export const APP_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "0.1.6";

/**
 * Hook to retrieve the current app version.
 * Defaults immediately to the build-time version, and updates from Tauri runtime if available.
 */
export function useAppVersion(): string {
  const [version, setVersion] = useState<string>(APP_VERSION);

  useEffect(() => {
    let mounted = true;
    getVersion()
      .then((v) => {
        if (mounted && v) {
          setVersion(v);
        }
      })
      .catch(() => {
        // Fallback silently to APP_VERSION if outside Tauri or permission missing
      });

    return () => {
      mounted = false;
    };
  }, []);

  return version;
}
