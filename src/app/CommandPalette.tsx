import { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePaletteStore, type PaletteCommand } from "@/app/palette";
import { cn } from "@/lib/utils";

/**
 * Cmd/Ctrl+K command palette. Fuzzy-filters commands across all registered
 * groups and runs the selected one on Enter.
 */
export function CommandPalette() {
  const { t } = useTranslation();
  const { open, setOpen, commands } = usePaletteStore();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset on each open.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      // Focus the input on next tick so the overlay is mounted.
      const id = requestAnimationFrame(() => inputRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
  }, [open]);

  const filtered = useMemo<PaletteCommand[]>(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((c) =>
      [c.label, c.hint, c.group, c.shortcut]
        .filter(Boolean)
        .some((s) => s!.toLowerCase().includes(q)),
    );
  }, [commands, query]);

  // Clamp active index when filter changes.
  useEffect(() => {
    setActive((i) => Math.min(Math.max(0, i), Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  // Group filtered commands by group while preserving original order.
  const grouped = useMemo(() => {
    const out: Array<{ group: string; items: PaletteCommand[] }> = [];
    for (const cmd of filtered) {
      const last = out[out.length - 1];
      if (last && last.group === cmd.group) last.items.push(cmd);
      else out.push({ group: cmd.group, items: [cmd] });
    }
    return out;
  }, [filtered]);

  async function run(cmd: PaletteCommand) {
    setOpen(false);
    try {
      await cmd.perform();
    } catch {
      // Errors should be surfaced by the command itself via toast.
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const cmd = filtered[active];
      if (cmd) void run(cmd);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[60] flex items-start justify-center pt-32"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setOpen(false)}
        >
          <div className="absolute inset-0 bg-background/60 backdrop-blur-sm" />
          <motion.div
            className="relative w-full max-w-xl overflow-hidden rounded-xl border bg-popover shadow-2xl"
            initial={{ y: -10, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: -10, opacity: 0, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.2, bounce: 0.1 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b px-4 py-3">
              <Search className="size-4 text-muted-foreground" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={t("palette.placeholder", "Type a command…")}
                className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
              <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                Esc
              </kbd>
            </div>
            <ul className="max-h-80 overflow-y-auto p-1 scrollbar-thin">
              {filtered.length === 0 ? (
                <li className="px-3 py-6 text-center text-sm text-muted-foreground">
                  {t("palette.noResults", "No matching commands")}
                </li>
              ) : (
                grouped.map((g) => (
                  <li key={g.group}>
                    <div className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {g.group}
                    </div>
                    <ul>
                      {g.items.map((cmd) => {
                        const idx = filtered.indexOf(cmd);
                        const isActive = idx === active;
                        return (
                          <li key={cmd.id}>
                            <button
                              onMouseEnter={() => setActive(idx)}
                              onClick={() => run(cmd)}
                              className={cn(
                                "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                                isActive && "bg-accent text-accent-foreground",
                              )}
                            >
                              <span className="flex-1 truncate">{cmd.label}</span>
                              {cmd.shortcut && (
                                <kbd className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                                  {cmd.shortcut}
                                </kbd>
                              )}
                              {cmd.hint && (
                                <span className="truncate text-xs text-muted-foreground">
                                  {cmd.hint}
                                </span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))
              )}
            </ul>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
