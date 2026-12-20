import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Props {
  children: (compact: boolean) => ReactNode;
  className?: string;
  wrap?: boolean;
  justify?: "start" | "between";
}

export function AdaptiveToolbar({ children, className, wrap = true, justify = "between" }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;
    const update = () => {
      const style = getComputedStyle(container);
      const available =
        container.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      setCompact(measure.offsetWidth > available);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(measure);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={containerRef}
      className={cn("relative min-w-0 shrink-0", className)}
    >
      <div className={cn("flex items-center gap-x-2 gap-y-1.5", justify === "between" ? "justify-between" : "justify-start", wrap && "flex-wrap")}>
        {children(compact)}
      </div>
      <div
        aria-hidden="true"
        inert
        className="pointer-events-none invisible absolute left-0 top-0 size-0 overflow-hidden"
      >
        <div
          ref={measureRef}
          className="flex w-max flex-nowrap items-center gap-2 whitespace-nowrap"
        >
          {children(false)}
        </div>
      </div>
    </div>
  );
}
