#!/usr/bin/env node
// Incremental build reset.
//
// Default (`npm run clean`):
//   * Wipes Vite/dist/TypeScript build artifacts only. sccache and the
//     cargo target/ tree are kept so the next build remains warm —
//     typically 5-10x faster than a cold build.
//   * Runs `cargo clean` ONLY if the explicit `--cargo` flag is given,
//     because throwing away the target/ tree also throws away sccache's
//     hits in the target dir for many crates.
//
// `--all`:
//   * Also blows away node_modules cache and the npm cache.
//
// `--cargo`:
//   * Also runs `cargo clean` (forces a full Rust recompile on the next
//     build — slow, only when you really need it).
import { existsSync, rmSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import process from "node:process";

const dirs = ["dist", "dist-node", "node_modules/.cache", "node_modules/.vite"];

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

const wantCargo = process.argv.includes("--cargo") || process.argv.includes("--all");

if (wantCargo) {
  const cargo = spawnSync("cargo", ["clean"], {
    cwd: "src-tauri",
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  if (cargo.status !== 0) {
    console.error("cargo clean failed");
    process.exit(cargo.status ?? 1);
  }

  // Wipe the sccache so a full re-warm can be measured.
  const sccacheReset = spawnSync("sccache", ["--zero-stats"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (sccacheReset.status !== 0) {
    console.warn("sccache --zero-stats failed (is sccache on PATH?)");
  }
} else {
  console.log(
    "kept src-tauri/target/ + sccache cache — pass --cargo to also run `cargo clean`",
  );
}

if (process.argv.includes("--all")) {
  const cache = spawnSync("npm", ["cache", "clean", "--force"], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  process.exit(cache.status ?? 0);
}