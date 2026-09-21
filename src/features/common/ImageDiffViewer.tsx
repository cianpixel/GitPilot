import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Plus } from "lucide-react";
import { cn, formatBytes } from "@/lib/utils";

export interface ImageDiffViewerProps {
  originalDataUrl: string | null;
  modifiedDataUrl: string | null;
  originalSize: number;
  modifiedSize: number;
  isSideBySide?: boolean;
  baseLabel: string;
  modifiedLabel: string;
}

export function ImageDiffViewer({
  originalDataUrl,
  modifiedDataUrl,
  originalSize,
  modifiedSize,
  baseLabel,
  modifiedLabel,
}: ImageDiffViewerProps) {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState<number>(100);
  const [diffMode, setDiffMode] = useState<"side-by-side" | "swipe" | "onion">("side-by-side");
  const [swipePercent, setSwipePercent] = useState<number>(50);
  const [onionOpacity, setOnionOpacity] = useState<number>(50);

  const [origDim, setOrigDim] = useState<{ w: number; h: number } | null>(null);
  const [modDim, setModDim] = useState<{ w: number; h: number } | null>(null);

  const hasBoth = Boolean(originalDataUrl && modifiedDataUrl);

  const checkerboardStyle: React.CSSProperties = {
    backgroundImage: `
      linear-gradient(45deg, rgba(128,128,128,0.15) 25%, transparent 25%),
      linear-gradient(-45deg, rgba(128,128,128,0.15) 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, rgba(128,128,128,0.15) 75%),
      linear-gradient(-45deg, transparent 75%, rgba(128,128,128,0.15) 75%)
    `,
    backgroundSize: "16px 16px",
    backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
  };

  return (
    <div className="flex flex-col flex-1 min-h-0 w-full bg-background overflow-hidden">
      {/* Image diff toolbar */}
      <div className="flex items-center justify-between border-b border-border/50 bg-muted/20 px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          {hasBoth && (
            <div className="flex items-center rounded border border-border/60 bg-muted/40 p-0.5">
              <button
                onClick={() => setDiffMode("side-by-side")}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer",
                  diffMode === "side-by-side"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                2-Up (Side-by-side)
              </button>
              <button
                onClick={() => setDiffMode("swipe")}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer",
                  diffMode === "swipe"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Swipe
              </button>
              <button
                onClick={() => setDiffMode("onion")}
                className={cn(
                  "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer",
                  diffMode === "onion"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Onion Skin
              </button>
            </div>
          )}

          {/* Swipe / Onion Slider */}
          {hasBoth && diffMode === "swipe" && (
            <div className="flex items-center gap-2 pl-2">
              <span className="text-[10px] text-muted-foreground">Swipe:</span>
              <input
                type="range"
                min="0"
                max="100"
                value={swipePercent}
                onChange={(e) => setSwipePercent(Number(e.target.value))}
                className="w-24 h-1.5 accent-primary cursor-pointer"
              />
              <span className="font-mono text-[10px] text-muted-foreground">{swipePercent}%</span>
            </div>
          )}

          {hasBoth && diffMode === "onion" && (
            <div className="flex items-center gap-2 pl-2">
              <span className="text-[10px] text-muted-foreground">Opacity:</span>
              <input
                type="range"
                min="0"
                max="100"
                value={onionOpacity}
                onChange={(e) => setOnionOpacity(Number(e.target.value))}
                className="w-24 h-1.5 accent-primary cursor-pointer"
              />
              <span className="font-mono text-[10px] text-muted-foreground">{onionOpacity}%</span>
            </div>
          )}
        </div>

        {/* Zoom controls */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => setZoom((z) => Math.max(25, z - 25))}
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
            title={t("imageDiff.zoomOut", "Zoom out")}
            aria-label={t("imageDiff.zoomOut", "Zoom out")}
          >
            <Minus className="size-3.5" />
          </button>
          <span
            onClick={() => setZoom(100)}
            className="font-mono text-[11px] min-w-[40px] text-center cursor-pointer hover:text-primary transition-colors"
            title={t("imageDiff.resetZoom", "Click to reset zoom")}
          >
            {zoom}%
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(400, z + 25))}
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-accent transition-colors cursor-pointer"
            title={t("imageDiff.zoomIn", "Zoom in")}
            aria-label={t("imageDiff.zoomIn", "Zoom in")}
          >
            <Plus className="size-3.5" />
          </button>
          <button
            onClick={() => setZoom(100)}
            className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-border/50 text-muted-foreground hover:text-foreground transition-colors ml-1 cursor-pointer"
          >
            Fit / 100%
          </button>
        </div>
      </div>

      {/* Image Content View */}
      <div className="flex-1 min-h-0 overflow-auto p-4 flex items-center justify-center">
        {hasBoth && diffMode === "side-by-side" ? (
          <div className="grid grid-cols-2 gap-4 w-full h-full">
            {/* Left: Original */}
            <div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-muted/10 p-3 relative overflow-hidden">
              <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 bg-background/80 backdrop-blur-xs px-2 py-0.5 rounded border border-border/60 text-[10px] font-mono">
                <span className="font-semibold text-foreground">{baseLabel}</span>
                {origDim && <span>{origDim.w}×{origDim.h}</span>}
                {originalSize > 0 && <span className="text-muted-foreground">({formatBytes(originalSize)})</span>}
              </div>
              <div
                style={checkerboardStyle}
                className="flex items-center justify-center p-4 rounded border border-border/40 overflow-hidden max-w-full max-h-full"
              >
                <img
                  src={originalDataUrl!}
                  alt="Original"
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setOrigDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setOrigDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  }}
                  style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                  className="max-h-[60vh] max-w-full min-w-[48px] min-h-[48px] object-contain transition-transform duration-150"
                />
              </div>
            </div>

            {/* Right: Modified */}
            <div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-muted/10 p-3 relative overflow-hidden">
              <div className="absolute top-2 left-2 z-10 flex items-center gap-1.5 bg-background/80 backdrop-blur-xs px-2 py-0.5 rounded border border-border/60 text-[10px] font-mono">
                <span className="font-semibold text-foreground">{modifiedLabel}</span>
                {modDim && <span>{modDim.w}×{modDim.h}</span>}
                {modifiedSize > 0 && <span className="text-muted-foreground">({formatBytes(modifiedSize)})</span>}
              </div>
              <div
                style={checkerboardStyle}
                className="flex items-center justify-center p-4 rounded border border-border/40 overflow-hidden max-w-full max-h-full"
              >
                <img
                  src={modifiedDataUrl!}
                  alt="Modified"
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setModDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setModDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  }}
                  style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                  className="max-h-[60vh] max-w-full min-w-[48px] min-h-[48px] object-contain transition-transform duration-150"
                />
              </div>
            </div>
          </div>
        ) : hasBoth && diffMode === "swipe" ? (
          <div className="flex flex-col items-center justify-center relative w-full h-full">
            <div
              style={checkerboardStyle}
              className="relative rounded-lg border border-border/60 p-4 overflow-hidden flex items-center justify-center"
            >
              {/* Modified (Base Layer) */}
              <img
                src={modifiedDataUrl!}
                alt="Modified"
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
              />
              {/* Original (Clipped Overlay Layer) */}
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none flex items-center justify-center"
                style={{ clipPath: `inset(0 ${100 - swipePercent}% 0 0)` }}
              >
                <img
                  src={originalDataUrl!}
                  alt="Original"
                  style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                  className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
                />
              </div>
              {/* Vertical Swipe Divider Line */}
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-primary pointer-events-none shadow-md"
                style={{ left: `${swipePercent}%` }}
              />
            </div>
            <div className="mt-3 flex items-center gap-4 text-xs font-mono text-muted-foreground">
              <span>◀ {baseLabel} ({origDim ? `${origDim.w}×${origDim.h}` : ""})</span>
              <span>|</span>
              <span>{modifiedLabel} ({modDim ? `${modDim.w}×${modDim.h}` : ""}) ▶</span>
            </div>
          </div>
        ) : hasBoth && diffMode === "onion" ? (
          <div className="flex flex-col items-center justify-center relative w-full h-full">
            <div
              style={checkerboardStyle}
              className="relative rounded-lg border border-border/60 p-4 overflow-hidden flex items-center justify-center"
            >
              {/* Base original image */}
              <img
                src={originalDataUrl!}
                alt="Original"
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
              />
              {/* Overlay modified image with opacity */}
              <div className="absolute inset-0 flex items-center justify-center">
                <img
                  src={modifiedDataUrl!}
                  alt="Modified"
                  style={{
                    transform: `scale(${zoom / 100})`,
                    transformOrigin: "center center",
                    opacity: onionOpacity / 100,
                  }}
                  className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain"
                />
              </div>
            </div>
            <div className="mt-3 flex items-center gap-3 text-xs font-mono text-muted-foreground">
              <span>{baseLabel} ({100 - onionOpacity}%)</span>
              <span>↔</span>
              <span>{modifiedLabel} ({onionOpacity}%)</span>
            </div>
          </div>
        ) : (
          /* Single Image View */
          <div className="flex flex-col items-center justify-center w-full h-full relative">
            <div
              style={checkerboardStyle}
              className="rounded-lg border border-border/60 p-4 overflow-hidden flex items-center justify-center max-w-full max-h-full"
            >
              <img
                src={modifiedDataUrl ?? originalDataUrl!}
                alt="Preview"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (modifiedDataUrl) {
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setModDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setModDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  } else {
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setOrigDim({ w: img.naturalWidth, h: img.naturalHeight });
                    } else if (img.clientWidth > 0 && img.clientHeight > 0) {
                      setOrigDim({ w: Math.round(img.clientWidth), h: Math.round(img.clientHeight) });
                    }
                  }
                }}
                style={{ transform: `scale(${zoom / 100})`, transformOrigin: "center center" }}
                className="max-h-[70vh] max-w-full min-w-[48px] min-h-[48px] object-contain transition-transform duration-150"
              />
            </div>
            <div className="mt-3 flex items-center gap-3 text-xs font-mono text-muted-foreground bg-muted/40 px-3 py-1 rounded border border-border/40">
              {modDim || origDim ? (
                <span className="font-semibold text-foreground">
                  {(modDim ?? origDim)!.w} × {(modDim ?? origDim)!.h} px
                </span>
              ) : null}
              {modifiedSize > 0 || originalSize > 0 ? (
                <span>{formatBytes(modifiedSize || originalSize)}</span>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
