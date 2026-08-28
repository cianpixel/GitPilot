import {
  FileText,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileImage,
  Folder,
  FolderOpen,
  Settings,
  Flame,
  FileTerminal,
  Database,
  Lock,
  GitBranch,
} from "lucide-react";

interface FileIconProps {
  name: string;
  isDir?: boolean;
  isOpen?: boolean;
  className?: string;
}

export function FileIcon({ name, isDir, isOpen, className = "size-3.5" }: FileIconProps) {
  if (isDir) {
    if (isOpen) {
      return <FolderOpen className={`${className} text-amber-500 shrink-0`} />;
    }
    return <Folder className={`${className} text-amber-500 shrink-0`} />;
  }

  const lower = name.toLowerCase();

  // Specific file names
  if (lower === "package.json" || lower === "tsconfig.json" || lower.endsWith(".config.js") || lower.endsWith(".config.ts")) {
    return <Settings className={`${className} text-emerald-500 shrink-0`} />;
  }
  if (lower.startsWith(".env")) {
    return <Lock className={`${className} text-amber-600 shrink-0`} />;
  }
  if (lower.startsWith(".git")) {
    return <GitBranch className={`${className} text-red-500 shrink-0`} />;
  }
  if (lower === "cargo.toml" || lower === "cargo.lock") {
    return <Flame className={`${className} text-orange-500 shrink-0`} />;
  }

  // Extensions
  if (lower.endsWith(".ts") || lower.endsWith(".mts")) {
    return (
      <span className="flex items-center justify-center font-bold text-[9px] text-blue-500 bg-blue-500/10 rounded px-0.5 leading-none shrink-0 font-mono">
        TS
      </span>
    );
  }
  if (lower.endsWith(".tsx")) {
    return (
      <span className="flex items-center justify-center font-bold text-[9px] text-cyan-500 bg-cyan-500/10 rounded px-0.5 leading-none shrink-0 font-mono">
        TSX
      </span>
    );
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
    return (
      <span className="flex items-center justify-center font-bold text-[9px] text-yellow-500 bg-yellow-500/10 rounded px-0.5 leading-none shrink-0 font-mono">
        JS
      </span>
    );
  }
  if (lower.endsWith(".jsx")) {
    return (
      <span className="flex items-center justify-center font-bold text-[9px] text-cyan-400 bg-cyan-400/10 rounded px-0.5 leading-none shrink-0 font-mono">
        JSX
      </span>
    );
  }
  if (lower.endsWith(".rs")) {
    return <Flame className={`${className} text-orange-500 shrink-0`} />;
  }
  if (lower.endsWith(".json")) {
    return <FileJson className={`${className} text-yellow-500 shrink-0`} />;
  }
  if (lower.endsWith(".css") || lower.endsWith(".scss") || lower.endsWith(".sass") || lower.endsWith(".less")) {
    return <FileCode2 className={`${className} text-sky-400 shrink-0`} />;
  }
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    return <FileCode2 className={`${className} text-orange-600 shrink-0`} />;
  }
  if (lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".txt")) {
    return <FileText className={`${className} text-slate-400 shrink-0`} />;
  }
  if (
    lower.endsWith(".png") ||
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".gif") ||
    lower.endsWith(".webp") ||
    lower.endsWith(".svg") ||
    lower.endsWith(".ico")
  ) {
    return <FileImage className={`${className} text-purple-400 shrink-0`} />;
  }
  if (lower.endsWith(".sh") || lower.endsWith(".bash") || lower.endsWith(".bat") || lower.endsWith(".ps1") || lower.endsWith(".cmd")) {
    return <FileTerminal className={`${className} text-emerald-400 shrink-0`} />;
  }
  if (lower.endsWith(".sql") || lower.endsWith(".db") || lower.endsWith(".sqlite")) {
    return <Database className={`${className} text-sky-500 shrink-0`} />;
  }
  if (lower.endsWith(".csv") || lower.endsWith(".xlsx")) {
    return <FileSpreadsheet className={`${className} text-emerald-600 shrink-0`} />;
  }

  return <FileText className={`${className} text-muted-foreground shrink-0`} />;
}
