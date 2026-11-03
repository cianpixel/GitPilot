/**
 * Tailwind-aware `clsx` helper.
 */
import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatRelativeTime(timestampMs: number): string {
  const now = Date.now();
  const diff = now - timestampMs;
  if (diff < 5_000) return "just now";
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return new Date(timestampMs).toLocaleDateString();
}

export function formatBytes(bytes?: number | null, fallback = "0 B"): string {
  if (bytes === null || bytes === undefined || isNaN(bytes)) return "-";
  if (bytes <= 0) return fallback;
  const k = 1024;
  const sizes = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

export function formatPushProgressDetail(evt: {
  stage?: string;
  percentage: number;
  current: number;
  total: number;
  bytes: number;
}): string {
  const stageName = evt.stage || "Writing objects";
  const pctStr = `${evt.percentage}%`;
  const countStr = evt.total > 0 ? ` (${evt.current}/${evt.total})` : "";
  const sizeStr = evt.bytes > 0 ? formatBytes(evt.bytes) : "";
  return `${stageName}: ${pctStr}${countStr}${sizeStr ? ` • ${sizeStr}` : ""}`;
}

export {
  areContentsEqual,
  cleanPath,
  cleanRelPath,
  detectLineEnding,
  getDirName,
  getEffectiveLocalPath,
  getFileExt,
  getFileName,
  getImageMimeType,
  isImagePath,
  isLineEndingsDiffOnly,
  isRemotePath,
  joinPath,
  normalizeLineEndings,
  normalizePath,
  normalizeRelPath,
  pathsEqual,
  stripPrefix,
  toImageDataUrl,
} from "./path";

