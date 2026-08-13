#!/usr/bin/env node
import { existsSync, rmSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import process from "node:process";

const dirs = ["dist", "dist-node", "node_modules/.cache", "node_modules/.vite"];
const tsBuildInfo = "tsconfig.*.tsbuildinfo";

for (const dir of dirs) {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
    console.log(`removed ${dir}`);
  }
}

for (const entry of readdirSync(".")) {
  const stat = statSync(entry, { throwIfNoEntry: false });
  if (!stat?.isFile()) continue;
  if (entry === "tsconfig.tsbuildinfo") {
    rmSync(entry);
    console.log(`removed ${entry}`);
  } else if (entry.startsWith("tsconfig.") && entry.endsWith(".tsbuildinfo")) {
    rmSync(entry);
    console.log(`removed ${entry}`);
  }
}

const cargo = spawnSync("cargo", ["clean"], {
  cwd: "src-tauri",
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (cargo.status !== 0) {
  console.error("cargo clean failed");
  process.exit(cargo.status ?? 1);
}

if (process.argv.includes("--all")) {
  const cache = spawnSync("npm", ["cache", "clean", "--force"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  process.exit(cache.status ?? 0);
}
