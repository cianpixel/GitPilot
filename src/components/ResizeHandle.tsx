import { useState, useRef, useEffect, useCallback } from "react";
import { cn } from "@/lib/utils";

interface ResizeHandleProps {
  onResize: (delta: number) => void;
  orientation?: "vertical" | "horizontal";
  className?: string;
  style?: React.CSSProperties;
  title?: string;
}

export function ResizeHandle({
  onResize,
  orientation = "vertical",
  className,
  style,
  title,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const startPosRef = useRef<number>(0);
  const pendingDeltaRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;

  const isVertical = orientation === "vertical";

  const flushDelta = useCallback(() => {
    if (pendingDeltaRef.current !== 0) {
      const delta = pendingDeltaRef.current;
      pendingDeltaRef.current = 0;
      onResizeRef.current(delta);
    }
  }, []);

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
    startPosRef.current = isVertical ? e.clientX : e.clientY;
    pendingDeltaRef.current = 0;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const current = isVertical ? e.clientX : e.clientY;
    const delta = current - startPosRef.current;
    if (delta === 0) return;
    startPosRef.current = current;
    pendingDeltaRef.current += delta;

    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        flushDelta();
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragging) return;
    setDragging(false);
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flushDelta();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  // Prevent text selection and cursor jitter during fast drag
  useEffect(() => {
    if (!dragging) return;
    const originalUserSelect = document.body.style.userSelect;
    const originalCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = isVertical ? "col-resize" : "row-resize";

    return () => {
      document.body.style.userSelect = originalUserSelect;
      document.body.style.cursor = originalCursor;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [dragging, isVertical]);

  return (
    <>
      {/* Global transparent drag overlay prevents hover events on Monaco/Terminal/SVG from eating CPU */}
      {dragging && (
        <div
          className={cn(
            "fixed inset-0 z-50 select-none pointer-events-none",
            isVertical ? "cursor-col-resize" : "cursor-row-resize",
          )}
        />
      )}
      <div
        style={style}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={cn(
          "group relative z-20 select-none shrink-0 transition-colors touch-none",
          isVertical
            ? "w-1.5 cursor-col-resize hover:bg-primary/40 active:bg-primary"
            : "h-1.5 w-full cursor-row-resize hover:bg-primary/40 active:bg-primary",
          dragging && "bg-primary",
          className,
        )}
        title={title ?? (isVertical ? "Drag to resize width" : "Drag to resize height")}
      >
        {/* Visual line marker */}
        <div
          className={cn(
            "absolute bg-border/60 transition-colors group-hover:bg-primary/80",
            isVertical
              ? "inset-y-0 left-1/2 w-px -translate-x-1/2"
              : "inset-x-0 top-1/2 h-px -translate-y-1/2",
            dragging && "bg-primary-foreground",
          )}
        />
      </div>
    </>
  );
}
