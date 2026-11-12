# Development Setup

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Rust | ≥ 1.77 | Install via [rustup](https://rustup.rs) |
| Node.js | ≥ 20 | Install via [fnm](https://github.com/Schniz/fnm) or nvm |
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
automatically. Hot reload is enabled for both frontend (`vite`) and
backend (`cargo`).

## Project commands

| Command | Effect |
|---|---|
| `npm run dev` | Frontend only (Vite dev server) |
| `npm run tauri:dev` | Full app with hot reload |
| `npm run build` | Build the frontend to `dist/` |
| `npm run tauri:build` | Build the full release bundle |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `cargo test --workspace` | Run Rust tests (run from `src-tauri/`) |
| `cargo clippy --workspace` | Rust lints |
| `cargo fmt --all` | Format Rust code |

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
