# Architecture

GitPilot is a Tauri v2 application. The split between the Rust backend and
the React frontend is intentionally **wide**: the frontend knows nothing
about libgit2, OAuth, or HTTP; the backend knows nothing about React.

## Crate map

```
src-tauri/crates/
├── app/             ← Tauri binary, command handlers, app state
├── git-core/        ← libgit2 wrapper (status, log, diff, ops) + ai_diff
├── git-providers/   ← GitHub OAuth Device Flow + GitLab PAT
├── ai-engine/       ← LLM provider trait + OpenAI / Anthropic / Gemini / Ollama
├── accounts/        ← Account model + OS keyring wrapper
└── db/              ← SQLite migrations, repos & accounts tables
```

### Why a Cargo workspace?

- Build time: changes to `ai-engine` only rebuild that crate plus its
  dependents; everything else stays cached.
- Test isolation: each crate can have its own `#[cfg(test)]` without
  dragging in Tauri or the Tauri test harness.
- Reusability: `git-core` is intentionally pure (no Tauri dependency).
  Future tooling (a CLI companion, an integration-test harness) can pull
  it in directly.

## Data flow: AI commit message

```
┌────────┐ generateCommitMessage(repo_path,  ┌────────┐
│ React  │   paths, recent_commits)           │ Tauri  │
│ Commit ├───────────────────────────────────►│ Cmd    │
│ Dialog │                                    └────┬───┘
└────┬───┘                                         │ builds the diff
     │   listens on ai://commit-message            │ (git-core::ai_diff)
     │   ◄───────────────────────────  ┌───────────▼──────────┐
     │                                  │ ai-engine            │
     │                                  │ prompt::build_messages│
     │                                  │  └─ provider         │
     │                                  │     (OpenAI/         │
     │                                  │      Anthropic/      │
     │                                  │      Gemini/Ollama)  │
     │                                  └──────────┬───────────┘
     │                                           │ SSE/NDJSON
     │  App::emit("ai://commit-message", chunk)  │
     ▼ ◄─────────────────────────────────────────┘
   UI renders delta chunks
```

Key design choices:

1. **The backend owns diff construction.** The frontend passes the
   repository path and the list of selected files; `git-core::ai_diff`
   produces a unified diff with real hunks and `@@` headers. Building the
   diff in the frontend is not viable: the file-list fast path in
   `git-core::diff` returns empty hunks by design, which left the model
   guessing what changed from file names alone.
2. **Streaming, not blocking.** `LlmProvider::generate` accepts an
   `on_chunk` callback. The provider streams tokens via SSE (OpenAI,
   Anthropic, Gemini) or NDJSON (Ollama) and the `app` crate forwards each
   chunk through `App::emit`. The UI never waits for the full message.
3. **Correlation ID.** The frontend generates a UUID per generation and
   echoes it on every event. This lets us safely cancel and ignore late
   chunks from prior generations.
4. **Cancellation.** When the user closes the dialog, the frontend
   drops its event listener. We plan to add explicit cancellation via a
   `tokio_util::CancellationToken` in v0.2.
5. **Context budget.** The diff is truncated *per file*, never mid-file —
   a half-file diff actively misleads the model. The number of omitted
   files is reported in the prompt so the model can still mention them.
6. **Style learning.** A configurable number of recent commits is sent
   so the model learns how the repository *explains* changes and which
   language it uses. Both the sample size (1–50, default 5) and whether
   commit *bodies* accompany the subjects are user-configurable in
   Settings — a long history with bodies is the largest non-diff cost in
   the prompt, and small-context local models often need it trimmed. The
   backend re-applies the cap, so a client cannot widen the budget. The
   commit-message language can also be pinned explicitly in Settings,
   independent of the UI locale.

## Security model

- **Tokens**: stored in OS keyring (`com.gitpilot.desktop` service). The
  database only stores a reference key (`gitpilot:github:<uuid>`), never
  the token itself.
- **Diff content**: never persisted. It's read from libgit2, sent over
  IPC, optionally forwarded to a third-party LLM, and forgotten.
- **CSP**: the webview's Content-Security-Policy in `tauri.conf.json`
  blocks remote scripts and only allows `self` plus Tauri's IPC bridge.
- **Logging**: tokens are redacted from the log pipeline (TODO: ensure
  `tracing-subscriber` masks `SecretString` fields).

## Why Tauri v2?

Tauri v2 ships stable plugins (dialog, fs, store, updater, os) and a
mature capability system. Compared to Electron:

| | Tauri v2 | Electron |
|---|---|---|
| Bundle size | ~10 MB | ~150 MB |
| RAM at idle | ~60 MB | ~300 MB |
| Native menus / tray | Yes (plugins) | Yes |
| Mobile (iOS/Android) | Yes (Tauri Mobile) | No |
| Cold-start time | ~200 ms | ~1.2 s |

The trade-off is that anything beyond the basic webview (file dialogs,
auto-updater, deep OS integration) requires a Rust plugin. We accept that
trade because the things we *want* (libgit2 performance, OS keyring,
HTTP/2 streaming) all live comfortably in Rust already.
