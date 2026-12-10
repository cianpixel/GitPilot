# Development Setup

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Rust | ≥ 1.77 | Install via [rustup](https://rustup.rs) |
| Node.js | 22.13+ (22.x) or 24+ | Install via [fnm](https://github.com/Schniz/fnm) or nvm |
| Tauri CLI | 2.x | Installed as dev dep (`npm i`) |
| OS deps | varies | See below |

### Linux

```bash
sudo apt-get update
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev \
  librsvg2-dev libssl-dev libdbus-1-dev
```

### macOS

```bash
xcode-select --install
```

### Windows

WebView2 runtime is preinstalled on Windows 11. For Windows 10 use the
[Evergreen Bootstrapper](https://developer.microsoft.com/en-us/microsoft-edge/webview2/).

## First run

```bash
git clone https://github.com/gitpilot/gitpilot
cd gitpilot
npm install
npm run tauri:dev
```

The dev server boots on port `1420` and the Tauri window opens
automatically. Frontend edits use Vite hot reload. The current `tauri:dev`
script disables the Rust watcher; restart it after changing Rust code.

## Project commands

| Command | Effect |
|---|---|
| `npm run dev` | Frontend only (Vite dev server) |
| `npm run tauri:dev` | Full app with frontend hot reload |
| `npm run build` | Build the frontend to `dist/` |
| `npm run build:fast` | Typecheck and build local assets without minification, sourcemaps or gzip statistics |
| `npm run tauri:build:fast` | Build a local executable using the existing Rust dev cache, without installers |
| `npm run tauri:build:debug` | Alias for `tauri:build:fast` |
| `npm run tauri:build` | Build the full release bundle |
| `npm run rust:fast-check` | Check all Rust targets using the normal dev cache |
| `npm run rust:warm-cache` | Compile the dev executable and its dependencies |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `cargo test --workspace` | Run Rust tests (run from `src-tauri/`) |
| `cargo clippy --workspace` | Rust lints |
| `cargo fmt --all` | Format Rust code |

The fast executable is `src-tauri/target/debug/gitpilot.exe` on Windows.
Use `tauri:build` when producing installers; it retains release optimization,
ThinLTO and minified frontend assets. Fast assets favor build time and are
larger than release assets.

Build frontend assets before compiling the app crate. Tauri embeds `dist/`
during compilation, so do not run Vite builds and Cargo app builds concurrently
against the same output directory. CI builds frontend assets once, shares
them as an artifact, and disables the frontend hook with `tauri.ci.conf.json`.
That override is for builds where `dist/` has already been prepared.

`npm run release` pushes a version commit and tag. The `main` workflow checks
and builds both installers. The tag workflow looks for a successful `main` run
of the same commit and reuses its unexpired, version-matched artifact. If the
run is missing, unsuccessful, timed out, or its artifact expired, the tag run
performs all checks and builds the installers itself. Both installers are
verified before publication. Only version tags publish GitHub Releases.

To retry a release, run the CI workflow manually with an existing `vX.Y.Z`
tag in `release_tag`. The tag must match the package, Tauri and Cargo workspace
versions. Leave the input empty to run CI without publishing a release.

Keep `src-tauri/target/` between development builds. Workspace crates use
Cargo incremental compilation; sccache caches eligible dependency/release
compilations. `rust:fast-check` deliberately uses the same profile rather than
creating a separate dependency cache. Set `CARGO_BUILD_JOBS` or pass `cargo -j`
to limit parallelism on memory-constrained machines.

## Working with the Rust workspace

```bash
cd src-tauri
cargo build -p gitpilot-app     # build just the app
cargo test -p gitpilot-git-core # test just one crate
cargo watch -x run              # hot-restart backend
```

## Adding a new Tauri command

1. Add the handler in `crates/app/src/commands/<area>.rs`.
2. Register it in `crates/app/src/main.rs` `invoke_handler!`.
3. Add a typed wrapper in `src/lib/ipc.ts`.

## Adding a new AI provider

1. Implement `LlmProvider` in a new file under `crates/ai-engine/src/`.
2. Register the provider kind in `crates/app/src/state.rs`.
3. Expose it in the AI settings UI (`src/features/settings/`).
