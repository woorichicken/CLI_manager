<div align="center">
  <img src="resources/logo-final.png" alt="CLI Manager" width="80" />
  <h1>CLI Manager</h1>
  <p><strong>Your CLI agents, all in one place.</strong></p>
  <p>A macOS app for running Claude Code, Codex, Antigravity and OpenCode side by side, in terminals you can watch and take over.</p>

  [![MIT License](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)
  [![macOS](https://img.shields.io/badge/platform-macOS-blue.svg)](https://github.com/woorichicken/CLI_manager/releases)
  [![Open Source](https://img.shields.io/badge/open%20source-%E2%9D%A4-red.svg)](https://github.com/woorichicken/CLI_manager)
  [![GitHub release](https://img.shields.io/github/v/release/woorichicken/CLI_manager)](https://github.com/woorichicken/CLI_manager/releases/latest)

  [**Download for macOS**](https://github.com/woorichicken/CLI_manager/releases/latest) · [Website](https://climanager.solhun.com) · [Docs](https://climanager.solhun.com/docs) · [Report a Bug](https://github.com/woorichicken/CLI_manager/issues)
</div>

---

## Demo

![Two agents ask for you, you open the one that wants a review, read its diff and tick it off the release checklist](docs/assets/demo.gif)

---

## What it does

You run several coding agents at once, in several projects. CLI Manager keeps each one in a named session under its project, shows which one is waiting for you, and lets you answer from the terminal, from a chat view or from your phone.

Features marked *Preview* work, but may still change.

---

## Features

### Sessions, terminal or chat
Every session is a real terminal. For Claude Code, Codex, Antigravity (*Preview*) and OpenCode (*Preview*) you can also open the same conversation as a chat, with your messages, the answers and the files it changed. Split the window to see up to four sessions at once.

![A session in Chat view, with the projects in the sidebar](docs/assets/chat.webp)

### See who is waiting for you
A dot beside each session shows whether its agent is working, asking you something, finished while you were away, or stopped by an error. The **Work** tab (*Preview*) puts the questions and finished turns from every session in one list, and you can answer there.

![The Work tab, with one question waiting and two bots below it](docs/assets/work.webp)

### Inbox
An agent can send you a request when it needs a sign-in, a review or a decision. Pick a request and its session opens beside it.

![The Inbox tab, with three requests and the picked session on the right](docs/assets/inbox.webp)

### Bots and leads (*Preview*)
A bot is an agent with its own folder, memory and one ongoing conversation. Click it in the sidebar to talk; it picks up where it left off. **Leads** lists the sessions that opened other sessions for their work.

### Autocron
Run a prompt on a schedule: in a new session, in a loop that is already open, or by waking a bot. Each job keeps a record of its runs. The app has to be open.

### Checklists
Keep the steps of a job next to the sessions that do them. You or an agent can add items, tick them off, set a due date and hand an item to a bot.

![The Checklists tab, with a release list two of five done](docs/assets/checklists.webp)

### Your phone
Read and answer your sessions from your phone over [Tailscale](https://tailscale.com), and get a notification when an agent asks you something. Turn it on in **Settings › Phone**.

### Let an agent drive the app
The AI Control API lets an agent open sessions here, type into them and read the result, while you watch. It listens on this Mac only and needs a token. You can turn it off in **Settings › Agents**. To teach your agent how to use it:

```bash
npx skills add woorichicken/skills@climanager-session -g
```

The full API is in the [docs](https://climanager.solhun.com/docs/ai-control-api).

### Git and GitHub
Open a worktree as its own workspace, review a diff and send your comments to the agent, commit, push, and open a pull request with your own `gh` login.

### And also
- **Map** (*Preview*): which session opened which, as a picture
- **Browser** tab that you and your agents can both use
- **Memos** on every session
- **Hooks** (*Preview*): add your own text when a Claude Code conversation starts or is compacted
- **Plugins** (*Preview*): add your own tab, or a list to the message box
- **Ports**: the local servers that are running, and a way to stop them
- **Templates**, shortcuts you can change, and usage alerts for Claude Code and Codex

---

## More than one Mac

Install CLI Manager on each Mac and put them in one group in **Settings › Remote hosts › My Macs** (*Preview*). Each Mac then shows the others' sessions, and shares notices, jobs, checklists and the inbox. See [Your Macs](https://climanager.solhun.com/docs/your-macs).

### Remote hosts (*Preview*)
Run a session on any machine you reach over ssh. It lives in tmux there, or in the CLI Manager on that Mac, so a dropped connection does not end it. Add hosts in **Settings › Remote hosts** (an ssh alias, `user@host` or `user@host:port`), press **Check** to see tmux, Claude Code and its login there, and pick the host under **Where** in New session.

**Claude account on a host.** Over ssh a Mac's keychain is locked, so Claude Code on the host needs a setup token. On each host:

1. Run `claude setup-token` (on any machine you are logged in on) and copy the token it prints.
2. On the host, save it as `~/.config/climanager-tokens/token-<name>` and make it private: `mkdir -p ~/.config/climanager-tokens && chmod 700 ~/.config/climanager-tokens`, paste the token into the file, then `chmod 600 ~/.config/climanager-tokens/token-<name>`.
3. In Settings › Remote hosts › Edit, set **Claude account** to **One account** (`<name>`) or **Follow aswap on this Mac** — then `<name>` is the [agent-swap](https://github.com/woorichicken/agent-swap) alias (`aswap list`), one file per account.

The token never leaves the host: the session reads the file there when it starts, and CLI Manager keeps only the name. With «Follow aswap», each **new** session uses the account agent-swap has active at that moment; sessions already open keep the account they started with. If the file is missing or agent-swap cannot answer, the session starts without an account and says so in its first line. **Check** lists the tokens on the host and whether each one logs in.

---

## Download

Get the latest version from [GitHub Releases](https://github.com/woorichicken/CLI_manager/releases/latest) and pick the file for your Mac:

| Platform | File |
|----------|------|
| macOS Apple Silicon (arm64) | `cli-manager-<version>-arm64.dmg` |
| macOS Intel (x64) | `cli-manager-<version>-x64.dmg` |

The app checks for updates on its own after that.

---

## Build from Source

### Prerequisites

- [Node.js](https://nodejs.org/) 22
- [pnpm](https://pnpm.io/)
- [Git](https://git-scm.com/)
- [gh CLI](https://cli.github.com/) *(optional — required for GitHub integration)*

### Install & Run

```bash
git clone https://github.com/woorichicken/CLI_manager.git
cd CLI_manager
pnpm install
pnpm dev
```

### Build

```bash
pnpm build        # Build for current platform
pnpm build:mac    # Build signed macOS DMG
```

### Type Check

```bash
pnpm typecheck
```

---

## Project Structure

```
src/
  main/         # Electron main process: terminals, sessions, Control API, phone server
  preload/      # Context bridge (main ↔ renderer)
  renderer/     # React frontend
    components/ # UI components (Sidebar, TerminalView, GitPanel, …)
    hooks/      # Custom React hooks
    utils/      # Utilities (terminalResizeManager, …)
  shared/       # Shared TypeScript types
```

---

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

---

## License

MIT — see [LICENSE](./LICENSE) for details.
