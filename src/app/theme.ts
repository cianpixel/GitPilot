/**
 * Lightweight theme store. Persists to localStorage and toggles `dark` class
 * on `<html>`. Three modes: light, dark, system.
 */
import { create } from "zustand";
import { STORAGE_KEYS } from "@/lib/storageKeys";

export type ThemeMode = "light" | "dark" | "system";

const STORAGE_KEY = STORAGE_KEYS.THEME;

function computeIsDark(mode: ThemeMode): boolean {
  if (typeof window === "undefined") return false;
  return (
    mode === "dark" ||
    (mode === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches)
  );
}

function applyTheme(mode: ThemeMode) {
  const root = document.documentElement;
  const isDark = computeIsDark(mode);
  root.classList.toggle("dark", isDark);
  root.style.colorScheme = isDark ? "dark" : "light";
}

function readStored(): ThemeMode {
  const v = localStorage.getItem(STORAGE_KEY);
  return v === "light" || v === "dark" || v === "system" ? v : "system";
}

interface ThemeState {
  mode: ThemeMode;
  isDark: boolean;
  set: (mode: ThemeMode) => void;
}

export const useThemeStore = create<ThemeState>((set) => ({
  mode: readStored(),
  isDark: computeIsDark(readStored()),
  set: (mode) => {
    localStorage.setItem(STORAGE_KEY, mode);
    applyTheme(mode);
    set({ mode, isDark: computeIsDark(mode) });
  },
}));

export const useIsDark = () => useThemeStore((s) => s.isDark);

// Apply on first import (before React mounts).
applyTheme(readStored());

// React to OS theme changes when in "system" mode.
const mql = window.matchMedia("(prefers-color-scheme: dark)");
mql.addEventListener("change", () => {
  if (useThemeStore.getState().mode === "system") {
    applyTheme("system");
    useThemeStore.setState({ isDark: computeIsDark("system") });
  }
});
