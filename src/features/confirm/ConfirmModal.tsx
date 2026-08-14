import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { motion, AnimatePresence } from "framer-motion";
import { AlertTriangle, HelpCircle, X } from "lucide-react";
import { useConfirmStore } from "@/lib/confirm";
import { cn } from "@/lib/utils";

export function ConfirmModal() {
  const { t } = useTranslation();
  const { open, options, handleConfirm, handleCancel } = useConfirmStore();

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleCancel();
      } else if (e.key === "Enter") {
        e.preventDefault();
        handleConfirm();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, handleConfirm, handleCancel]);

  if (!open || !options) return null;

  const variant = options.variant ?? "default";
  const title = options.title ?? t("common.confirmTitle", "GitPilot");
  const confirmText = options.confirmText ?? t("common.confirmBtn", "Confirm");
  const cancelText = options.cancelText ?? t("common.cancel", "Cancel");

  const Icon =
    variant === "danger"
      ? AlertTriangle
      : variant === "warning"
        ? AlertTriangle
        : HelpCircle;

  return (
    <AnimatePresence>
      <motion.div
        key="confirm-modal"
        className="fixed inset-0 z-[200] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={handleCancel}
      >
        <motion.div
          className="relative w-full max-w-md overflow-hidden rounded-xl border border-border bg-card shadow-2xl text-card-foreground p-5"
          initial={{ scale: 0.95, opacity: 0, y: 10 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 10 }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header & Close Button */}
          <button
            onClick={handleCancel}
            className="absolute right-3.5 top-3.5 rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
          >
            <X className="size-4" />
          </button>

          <div className="flex items-start gap-3.5">
            {/* Icon Halo */}
            <div
              className={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-xl",
                variant === "danger"
                  ? "bg-red-500/10 text-red-500 border border-red-500/20"
                  : variant === "warning"
                    ? "bg-amber-500/10 text-amber-500 border border-amber-500/20"
                    : "bg-primary/10 text-primary border border-primary/20",
              )}
            >
              <Icon className="size-5" />
            </div>

            <div className="flex-1 min-w-0 pr-4">
              <h3 className="font-semibold text-base leading-snug text-foreground">
                {title}
              </h3>
              <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap">
                {options.description}
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="mt-5 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-md border border-input bg-background px-3.5 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors"
            >
              {cancelText}
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className={cn(
                "rounded-md px-4 py-1.5 text-xs font-semibold shadow-xs transition-all",
                variant === "danger"
                  ? "bg-red-600 text-white hover:bg-red-700 focus:ring-2 focus:ring-red-500/50"
                  : variant === "warning"
                    ? "bg-amber-600 text-white hover:bg-amber-700 focus:ring-2 focus:ring-amber-500/50"
                    : "bg-primary text-primary-foreground hover:bg-primary/90 focus:ring-2 focus:ring-primary/50",
              )}
            >
              {confirmText}
            </button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
