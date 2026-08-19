import { useState, useRef } from "react";
import { cn } from "@/lib/utils";

interface ResizeHandleProps {
  onResize: (delta: number) => void;
  orientation?: "vertical" | "horizontal";
  className?: string;
  style?: React.CSSProperties;
}

export function ResizeHandle({
  onResize,
  orientation = "vertical",
  className,
  style,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const startPosRef = useRef<number>(0);

  const isVertical = orientation === "vertical";

  const handlePointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(true);
    startPosRef.current = isVertical ? e.clientX : e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return;
    const current = isVertical ? e.clientX : e.clientY;
    const delta = current - startPosRef.current;
    startPosRef.current = current;
    onResize(delta);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!dragging) return;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  return (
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
      title={isVertical ? "Drag to resize width" : "Drag to resize height"}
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
  );
}
