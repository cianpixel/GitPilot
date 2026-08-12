/**
 * Command palette state — driven by Cmd/Ctrl+K and a store so any component
 * can open it or contribute commands.
 */
import { create } from "zustand";

export interface PaletteCommand {
  id: string;
  label: string;
  hint?: string;
  shortcut?: string;
  group: string;
  perform: () => void | Promise<void>;
}

interface PaletteState {
  open: boolean;
  commands: PaletteCommand[];
  setOpen: (open: boolean) => void;
  toggle: () => void;
  register: (cmd: PaletteCommand) => () => void;
}

export const usePaletteStore = create<PaletteState>((set, get) => ({
  open: false,
  commands: [],
  setOpen: (open) => set({ open }),
  toggle: () => set({ open: !get().open }),
  register: (cmd) => {
    set((s) => ({ commands: [...s.commands, cmd] }));
    return () =>
      set((s) => ({ commands: s.commands.filter((c) => c.id !== cmd.id) }));
  },
}));
