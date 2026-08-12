# Contributing

Thanks for your interest in GitPilot! This project is in early-stage
development; the surface area is small and the maintainers are
responsive.

## Code of conduct

Be kind. We're all here to ship a better Git client.

## Filing issues

- Search first; the bug may already be tracked.
- Include your OS, app version (Settings → About), and reproduction steps.
- For UI bugs, attach a screenshot or short screen recording.

## Pull requests

1. Fork and create a feature branch off `main`.
2. Run `cargo fmt --all` and `cargo clippy --workspace -- -D warnings`.
3. Run `npm run typecheck && npm run lint`.
4. Add a test for any new logic in a Rust crate (`#[cfg(test)] mod tests`).
5. Update `docs/` if you changed public APIs.
6. Reference the issue with `Closes #N` in the PR body.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/) —
the same style GitPilot itself generates. Examples:

```
feat(ai): add Anthropic Claude 3.5 Sonnet provider
fix(ui): close commit dialog on Esc key
docs(readme): clarify Ollama setup
chore(deps): bump tauri to 2.1.2
```

## Architecture rules

- No `unsafe` in any crate (enforced via `#![forbid(unsafe_code)]`).
- No token or secret may be persisted to SQLite — use the keyring.
- No new dependency may exceed 1 MB compiled size without justification
  in the PR description.
- Frontend talks to backend **only** through the typed wrappers in
  `src/lib/ipc.ts`. No `invoke()` calls scattered through components.

## Localization

- English: `src/lib/i18n/en.ts`
- Vietnamese: `src/lib/i18n/vi.ts`

To add a new locale, copy one of these files, translate, then add the
import in `src/lib/i18n.ts`.
