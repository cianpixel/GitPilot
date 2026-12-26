/**
 * Centralized file and folder path utilities for GitPilot.
 *
 * Normalizes differences between Windows (backslashes `\`, drive letters, case-insensitivity)
 * and Unix/SFTP (forward slashes `/`), eliminating repetitive regex-based string replacements.
 */

/**
 * Standardizes a file or directory path:
 * - Trims surrounding whitespace.
 * - Converts all backslashes `\` to forward slashes `/`.
 * - Strips redundant trailing slashes (preserves root `/`).
 * - Preserves character casing.
 *
 * @example
 * cleanPath("C:\\Users\\User\\Repo\\") // => "C:/Users/User/Repo"
 * cleanPath("/var/www/html/")          // => "/var/www/html"
 * cleanPath("/")                       // => "/"
 * cleanPath("")                        // => ""
 */
export function cleanPath(p?: string | null): string {
  if (!p) return "";
  const trimmed = p.trim().replace(/\\/g, "/");
  if (trimmed === "/" || !trimmed) return trimmed;
  if (/^[a-z]:\/+$/i.test(trimmed)) return `${trimmed.slice(0, 2)}/`;
  return trimmed.replace(/\/+$/, "");
}

/**
 * Standardizes a relative path within a workspace or directory:
 * - Converts backslashes `\` to forward slashes `/`.
 * - Strips leading slashes (`^/+`) and trailing slashes (`/+$`).
 * - Preserves character casing.
 *
 * @example
 * cleanRelPath("\\src\\features\\index.ts") // => "src/features/index.ts"
 * cleanRelPath("/assets/images/")           // => "assets/images"
 */
export function cleanRelPath(p?: string | null): string {
  if (!p) return "";
  let res = p.trim().replace(/\\/g, "/");
  while (res.startsWith("./") || res.startsWith("/")) {
    res = res.replace(/^(\.\/|\/)+/, "");
  }
  return res.replace(/\/+$/, "");
}

/**
 * Safely joins a base directory with one or more relative path segments using forward slashes.
 *
 * @example
 * joinPath("C:/repo", "src/foo.ts")    // => "C:/repo/src/foo.ts"
 * joinPath("C:\\repo\\", "\\src\\")    // => "C:/repo/src"
 */
export function joinPath(
  base?: string | null,
  ...segments: (string | null | undefined)[]
): string {
  const cleanBase = cleanPath(base);
  const cleanSegments = segments.map((s) => cleanRelPath(s)).filter(Boolean);

  if (!cleanBase) {
    return cleanSegments.join("/");
  }
  if (cleanSegments.length === 0) {
    return cleanBase;
  }
  if (cleanBase.endsWith("/")) {
    return `${cleanBase}${cleanSegments.join("/")}`;
  }
  return `${cleanBase}/${cleanSegments.join("/")}`;
}

/**
 * Normalizes file paths for reliable cross-platform comparison:
 * - Standardizes slashes and removes trailing slashes.
 * - Lowercases for case-insensitive matching on Windows.
 *
 * @example
 * normalizePath("C:\\Users\\User\\Repo\\") // => "c:/users/user/repo"
 */
export function normalizePath(p?: string | null): string {
  return cleanPath(p).toLowerCase();
}

/**
 * Normalizes relative paths for reliable cross-platform comparison:
 * - Standardizes slashes and removes leading/trailing slashes.
 * - Lowercases for case-insensitive matching.
 *
 * @example
 * normalizeRelPath("\\src\\features\\index.ts") // => "src/features/index.ts"
 */
export function normalizeRelPath(p?: string | null): string {
  return cleanRelPath(p).toLowerCase();
}

/**
 * Checks if two paths are equivalent under cross-platform comparison rules.
 *
 * @example
 * pathsEqual("C:\\Repo", "c:/repo/") // => true
 */
export function pathsEqual(a?: string | null, b?: string | null): boolean {
  return normalizePath(a) === normalizePath(b);
}

/**
 * Strips a base prefix from a path and returns the clean relative path.
 * Ensures the prefix is matched as a complete directory segment.
 *
 * @example
 * stripPrefix("/var/www/html/index.php", "/var/www/html") // => "index.php"
 * stripPrefix("/var/www_backup", "/var/www")             // => "var/www_backup" (no match)
 */
export function stripPrefix(fullPath?: string | null, prefix?: string | null): string {
  const cleanFull = cleanPath(fullPath);
  const cleanPref = cleanPath(prefix);
  if (!cleanFull) return "";
  if (!cleanPref) return cleanRelPath(cleanFull);

  const fullLower = cleanFull.toLowerCase();
  const prefLower = cleanPref.toLowerCase();

  if (prefLower === "/") {
    return cleanRelPath(cleanFull);
  }

  if (fullLower === prefLower) {
    return "";
  }

  if (fullLower.startsWith(prefLower + "/")) {
    return cleanRelPath(cleanFull.slice(cleanPref.length + 1));
  }

  return cleanRelPath(cleanFull);
}

/**
 * Extracts the trailing file or directory name from a path.
 *
 * @example
 * getFileName("C:/repo/src/App.tsx") // => "App.tsx"
 * getFileName("/var/www/html/")      // => "html"
 */
export function getFileName(p?: string | null): string {
  if (!p) return "";
  const clean = cleanPath(p);
  const parts = clean.split("/").filter(Boolean);
  return parts.pop() || clean;
}

/**
 * Extracts the parent directory path from a path.
 *
 * @example
 * getDirName("C:/repo/src/App.tsx") // => "C:/repo/src"
 * getDirName("/var/www/html")       // => "/var/www"
 * getDirName("/var")                // => "/"
 */
export function getDirName(p?: string | null): string {
  if (!p) return "";
  const clean = cleanPath(p);
  const lastSlash = clean.lastIndexOf("/");
  if (lastSlash === -1) return "";
  if (lastSlash === 0) return "/";
  return clean.slice(0, lastSlash);
}

/**
 * Checks if a path is a Unix/remote absolute path (starts with `/` or `\`, not a drive letter like `C:`).
 */
export function isRemotePath(p?: string | null): boolean {
  if (!p) return false;
  const trimmed = p.trim();
  return trimmed.startsWith("/") || trimmed.startsWith("\\");
}

/**
 * Extracts the file extension (lowercase, without leading dot) from a path.
 *
 * @example
 * getFileExt("src/App.tsx")     // => "tsx"
 * getFileExt("archive.tar.gz")  // => "gz"
 * getFileExt("Dockerfile")      // => ""
 */
export function getFileExt(p?: string | null): string {
  if (!p) return "";
  const name = getFileName(p);
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex <= 0) return "";
  return name.slice(dotIndex + 1).toLowerCase();
}

/**
 * Common image file extensions.
 */
const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "bmp",
  "avif",
  "tiff",
  "tif",
]);

/**
 * Checks whether a file path or extension corresponds to a viewable image.
 *
 * @example
 * isImagePath("assets/logo.png") // => true
 * isImagePath("src/main.rs")     // => false
 */
export function isImagePath(p?: string | null): boolean {
  if (!p) return false;
  const ext = getFileExt(p);
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Returns standard MIME type for an image path or extension.
 *
 * @example
 * getImageMimeType("photo.jpg") // => "image/jpeg"
 * getImageMimeType("logo.svg")  // => "image/svg+xml"
 */
export function getImageMimeType(pathOrExt?: string | null): string {
  const ext = (pathOrExt?.includes(".") ? getFileExt(pathOrExt) : pathOrExt?.toLowerCase()) || "png";
  switch (ext) {
    case "svg":
      return "image/svg+xml";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "ico":
      return "image/x-icon";
    case "bmp":
      return "image/bmp";
    case "avif":
      return "image/avif";
    case "tif":
    case "tiff":
      return "image/tiff";
    default:
      return "image/png";
  }
}

/**
 * Formats base64 content into a standard Data URL with appropriate MIME type.
 *
 * @example
 * toImageDataUrl("iVBOR...", "photo.png") // => "data:image/png;base64,iVBOR..."
 */
export function toImageDataUrl(base64Content: string, pathOrExt?: string | null): string {
  if (!base64Content || base64Content.startsWith("data:")) return base64Content;
  const mime = getImageMimeType(pathOrExt);
  return `data:${mime};base64,${base64Content}`;
}

/**
 * Normalizes text line endings to Unix LF (`\n`), stripping Windows CRLF (`\r\n`).
 */
export function normalizeLineEndings(text?: string | null): string {
  return (text ?? "").replace(/\r\n/g, "\n");
}

/**
 * Checks if two text contents are functionally identical disregarding CRLF vs LF differences.
 */
export function areContentsEqual(a?: string | null, b?: string | null): boolean {
  return normalizeLineEndings(a) === normalizeLineEndings(b);
}

/**
 * Detects whether a string uses CRLF or LF line endings.
 * Samples at most the first 8 KB so large files are checked in O(1) time.
 */
export function detectLineEnding(text?: string | null): "CRLF" | "LF" | null {
  if (!text) return null;
  const sample = text.length > 8192 ? text.slice(0, 8192) : text;
  return sample.includes("\r\n") ? "CRLF" : sample.includes("\n") ? "LF" : null;
}

/**
 * Checks whether two non-empty text contents differ only in line endings (CRLF vs LF).
 * Skips expensive full-string normalization when lengths are too far apart or files are huge (> 512 KB).
 */
export function isLineEndingsDiffOnly(a?: string | null, b?: string | null): boolean {
  if (!a || !b || a === b) return false;
  if (a.length > 524_288 || b.length > 524_288) return false;
  return areContentsEqual(a, b);
}

/**
 * Resolves the effective local path for an SFTP profile given a repository's root path and an optional local subfolder/path.
 * - If localPath is empty, ".", or "/", returns cleanPath(repoPath).
 * - If localPath is an absolute path (Windows drive letter or leading root slash), returns cleanPath(localPath).
 * - Otherwise, joins repoPath with cleanRelPath(localPath).
 */
export function getEffectiveLocalPath(repoPath?: string | null, localPath?: string | null): string {
  const cleanBase = cleanPath(repoPath);
  const trimmed = (localPath || "").trim();
  if (!trimmed || trimmed === "." || trimmed === "/") {
    return cleanBase;
  }
  const normalizedSlashes = trimmed.replace(/\\/g, "/");
  // Check for absolute path (e.g. "C:/...", "D:/..." or starting with "/" on Unix when repoPath starts with "/")
  const isAbsolute =
    /^[a-zA-Z]:/.test(normalizedSlashes) ||
    normalizedSlashes.startsWith("//") ||
    (normalizedSlashes.startsWith("/") && (!cleanBase || cleanBase.startsWith("/")));

  if (isAbsolute) {
    return cleanPath(normalizedSlashes);
  }
  return joinPath(cleanBase, cleanRelPath(normalizedSlashes));
}


