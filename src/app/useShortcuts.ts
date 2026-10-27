import { useEffect } from "react";
import { useAccountStore } from "@/features/accounts/store";
import { usePaletteStore } from "@/app/palette";
import { useSettingsStore } from "@/app/settings";
import { useSearchStore } from "@/features/search/store";
import { useEditorStore } from "@/features/editor/store";
import { useTerminalStore } from "@/features/terminal/store";

/**
 * Global keyboard shortcuts:
 *   - ⌘/Ctrl + Shift + A  → toggle account switcher
 *   - ⌘/Ctrl + Shift + F  → workspace search
 *   - ⌘/Ctrl + K          → toggle command palette
 *   - ⌘/Ctrl + ,          → open settings
 *   - ⌘/Ctrl + `          → toggle integrated terminal
 *   - Esc                 → close topmost modal/palette
 */
export function useShortcuts() {
  const toggleSwitcher = useAccountStore((s) => s.toggleSwitcher);
  const togglePalette = usePaletteStore((s) => s.toggle);
  const setPaletteOpen = usePaletteStore((s) => s.setOpen);
  const paletteOpen = usePaletteStore((s) => s.open);
  const setSettingsOpen = useSettingsStore((s) => s.setOpen);
  const settingsOpen = useSettingsStore((s) => s.open);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;

      // Esc closes topmost overlay first.
      if (e.key === "Escape") {
        if (paletteOpen) {
          e.preventDefault();
          setPaletteOpen(false);
        } else if (settingsOpen) {
          e.preventDefault();
          setSettingsOpen(false);
        }
        return;
      }

      if (!meta) return;

      if (e.shiftKey && e.key.toLowerCase() === "a") {
        e.preventDefault();
        toggleSwitcher();
      } else if (e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        useEditorStore.getState().setViewMode("search");
        useSearchStore.getState().triggerFocus();
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePalette();
      } else if (e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.key === "`" || e.key === "~" || e.code === "Backquote") {
        e.preventDefault();
        useTerminalStore.getState().toggleTerminalPanel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    toggleSwitcher,
    togglePalette,
    setPaletteOpen,
    paletteOpen,
    setSettingsOpen,
    settingsOpen,
  ]);
}
