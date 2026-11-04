import { useState, useLayoutEffect, useRef } from "react";

export interface ContextMenuTriggerCoord {
  x: number;
  y: number;
}

/**
 * Automatically adjusts context menu coordinates based on its actual rendered
 * bounding rect so it never overflows the viewport edges (bottom, right, top, left).
 */
export function useContextMenuAutoPosition<T extends HTMLElement = HTMLDivElement>(
  trigger: ContextMenuTriggerCoord | null | undefined,
  padding = 8,
) {
  const menuRef = useRef<T>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!trigger) {
      setPos(null);
      return;
    }
    if (!menuRef.current) return;

    const rect = menuRef.current.getBoundingClientRect();
    let x = trigger.x;
    let y = trigger.y;

    // Flip or clamp if menu overflows right edge
    if (x + rect.width > window.innerWidth - padding) {
      x = Math.max(padding, window.innerWidth - rect.width - padding);
    }

    // Flip or clamp if menu overflows bottom edge
    if (y + rect.height > window.innerHeight - padding) {
      y = Math.max(padding, window.innerHeight - rect.height - padding);
    }

    setPos({ x, y });
  }, [trigger, trigger?.x, trigger?.y, padding]);

  const style = trigger
    ? {
        left: pos ? pos.x : Math.max(padding, Math.min(trigger.x, window.innerWidth - 220)),
        top: pos ? pos.y : Math.max(padding, Math.min(trigger.y, window.innerHeight - 420)),
        visibility: (pos ? "visible" : "hidden") as "visible" | "hidden",
      }
    : undefined;

  return { menuRef, style };
}

