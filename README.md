# GitPilot

English | [Tiếng Việt](README.vi.md)

A desktop Git client for working across repositories, branches, and accounts. GitPilot brings everyday Git operations, commit history, and developer tools into one workspace.

![GitPilot showing a repository, commit history, diff, and terminal](docs/images/gitpilot-branches.png)

*GitPilot showing a repository, commit history, diff, and integrated terminal.*

## Features

- **Repository workflow:** Open repositories, review changes and diffs, stage files, create commits, and fetch, pull, or push to remotes.
- **Branches and history:** Search local and remote branches, explore commit history, and manage worktrees and stashes.
- **Multiple accounts:** Manage Git identities and connect GitHub or GitLab accounts.
- **GitHub Actions:** View workflow runs, jobs, and logs, and manage runs from the repository toolbar. See the [setup guide](docs/github-actions.md) for permissions and configuration.
- **AI commit messages:** Generate commit messages from staged changes using a configured AI provider, including OpenAI, Anthropic, or a local Ollama instance.
- **Built-in tools:** Work with files, use the integrated terminal, and connect to remote files over SFTP.
- **Language support:** Use the interface in English or Vietnamese.

## Getting started

Download an available installer from [GitHub Releases](https://github.com/cianpixel/GitPilot/releases), or build the application locally using the instructions below.

### Prerequisites

- [Node.js](https://nodejs.org/) 22.13+ (22.x) or 24+ and npm
- A stable [Rust toolchain](https://rustup.rs/)
- Git
- The platform-specific dependencies required by Tauri. On Windows, these include the Microsoft C++ build tools and WebView2; see the [development setup](docs/dev-setup.md) for platform notes.

### Run from source

```bash
git clone https://github.com/cianpixel/GitPilot.git
cd GitPilot
npm install
npm run tauri:dev
```

Frontend changes reload automatically. Restart the development command after changing Rust code, since the Rust watcher is disabled by the current script.

### Build

```bash
# Build a release bundle
npm run tauri:build

# Build a local debug executable without an installer
npm run tauri:build:fast
```

See [development setup](docs/dev-setup.md) for platform dependencies, build options, and additional commands.

## Technology

GitPilot uses React and TypeScript for its interface, Tauri 2 for its desktop shell, and Rust for backend services and Git operations. See the [architecture notes](docs/architecture.md) for more details.

## Contributing

See the [contributing guide](docs/contributing.md) for development and contribution guidance.

## License

GitPilot is licensed under the [MIT License](LICENSE). Third-party dependencies are subject to their respective licenses.
