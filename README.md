# GitPilot

> Git with a co-pilot.

A cross-platform Git GUI built with **Tauri v2** and **Rust**, designed for developers who manage multiple repositories and multiple git identities.

![screenshot placeholder](docs/screenshot.png)

## ✨ Features

- 🗂️ **Multi-repo workspace** — scan, stage, commit, push, pull, and diff from a single calm UI
- 👥 **Multi-account** — save many GitHub / GitLab identities (username + email) and switch with a single keystroke (`⌘⇧A` / `Ctrl+Shift+A`)
- 🤖 **AI commit messages** — generate Conventional-Commits-style messages from your staged diff. Supports OpenAI, Anthropic, and local Ollama
- 🔐 **Secure by default** — tokens stored in the OS keyring (Windows Credential Manager / macOS Keychain / Linux Secret Service). Never written to disk in plaintext
- ⌨️ **Keyboard-first** — every action has a shortcut. Built for speed
- 🌍 **Bilingual UI** — English + Vietnamese out of the box

## 🧱 Architecture

```
┌─────────────────────────────────────────────────────────────�
│                Frontend (React + TS)                        │
│  shadcn/ui · Tailwind · Zustand · framer-motion · i18next   │
├─────────────────────────────────────────────────────────────┤
│            IPC (Tauri commands + events)                    │
├─────────────────────────────────────────────────────────────┤
│                     Backend (Rust)                          │
│  ┌──────────┬──────────────┬──────────┬──────────┬───────┐  │
│  │git-core  │git-providers │ai-engine │accounts  │  db   │  │
│  │ (libgit2)│ (GitHub/GitLab)│ (multi-LLM)│(keyring)│(sqlite)│ │
│  └──────────┴──────────────┴──────────┴──────────┴───────┘  │
└─────────────────────────────────────────────────────────────┘
```

| Crate | Responsibility |
|---|---|
| `gitpilot-git-core` | Pure git operations via libgit2 (status, log, diff, commit) |
| `gitpilot-git-providers` | GitHub OAuth Device Flow + GitLab PAT |
| `gitpilot-ai-engine` | LLM abstraction; OpenAI / Anthropic / Ollama providers |
| `gitpilot-accounts` | Multi-account model + OS keyring secrets |
| `gitpilot-db` | SQLite persistence (accounts, repos, AI settings) |
| `gitpilot-app` | Tauri wiring: commands, state, plugins |

## 🚀 Quickstart

### Prerequisites

- Rust ≥ 1.77 (`rustup default stable`)
- Node.js ≥ 20
- Platform deps:
  - **Windows**: WebView2 runtime (preinstalled on Windows 11)
  - **macOS**: Xcode command-line tools
  - **Linux**: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libssl-dev`, `libdbus-1-dev`

### Install

```bash
npm install
```

### Develop

```bash
npm run tauri:dev
```

### Build

```bash
npm run tauri:build
```

## 🤖 AI Providers

GitPilot can generate commit messages with three providers. Pick one in Settings → AI commit messages.

| Provider | Cost | Privacy | Notes |
|---|---|---|---|
| OpenAI (`gpt-4o-mini`) | Pay-as-you-go | Cloud | Default. Fast, cheap, accurate |
| Anthropic (`claude-3-5-sonnet`) | Pay-as-you-go | Cloud | Best writing quality |
| Ollama (`qwen2.5-coder:7b`) | Free | 100% local | Requires Ollama running on `localhost:11434` |

## 🗺️ Roadmap

- [ ] v0.1 — MVP: open repo, stage/commit/push, multi-account, AI commit
- [ ] v0.2 — Interactive rebase UI, stashes, conflict resolution helper
- [ ] v0.3 — Workspace tabs, file watcher, jump-to-file via fuzzy search
- [ ] v0.4 — Plugin API: let users script their own commit-message templates
- [ ] v1.0 — Self-update, telemetry opt-in, macOS notarized builds

See `docs/roadmap.md` for the full plan.

Use the repository toolbar's **Actions** button to view GitHub workflow runs,
jobs and logs, dispatch workflows, re-run jobs, and cancel runs. See
[GitHub Actions setup and permissions](docs/github-actions.md).

## 📦 License

Licensed under the MIT License. See `LICENSE`. Third-party dependencies are
subject to their respective licenses.
