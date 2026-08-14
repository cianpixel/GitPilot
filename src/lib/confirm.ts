import { create } from "zustand";

export interface ConfirmOptions {
  title?: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "default" | "danger" | "warning";
}

interface ConfirmState {
  open: boolean;
  options: ConfirmOptions | null;
  resolver: ((value: boolean) => void) | null;
  confirm: (options: ConfirmOptions | string) => Promise<boolean>;
  handleConfirm: () => void;
  handleCancel: () => void;
}

export const useConfirmStore = create<ConfirmState>((set, get) => ({
  open: false,
  options: null,
  resolver: null,
  confirm: (opts) => {
    const options: ConfirmOptions =
      typeof opts === "string" ? { description: opts } : opts;

    return new Promise<boolean>((resolve) => {
      set({
        open: true,
        options,
        resolver: resolve,
      });
    });
  },
  handleConfirm: () => {
    const { resolver } = get();
    resolver?.(true);
    set({ open: false, options: null, resolver: null });
  },
  handleCancel: () => {
    const { resolver } = get();
    resolver?.(false);
    set({ open: false, options: null, resolver: null });
  },
}));

export function confirmAction(
  options: ConfirmOptions | string,
): Promise<boolean> {
  return useConfirmStore.getState().confirm(options);
}
