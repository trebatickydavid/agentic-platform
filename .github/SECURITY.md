# Security

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Report them privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**. Include what you found, how to reproduce it and what an attacker could do with it.

You can expect a first reply within about a week. Fixes ship in the next release and are noted in [CHANGELOG.md](../CHANGELOG.md). Only the latest release is supported.

## How Agentic Platform is designed to stay safe

Agentic Platform runs AI agents (Claude Code) that can read and change files on your computer. Its safety model:

- **Local only.** The server listens on `127.0.0.1:4747` and is not reachable from other devices. Do not expose it to a network or the internet.
- **Lock on macOS.** The app unlocks with Touch ID or the Mac password and locks after 8 minutes without activity. It needs the Command Line Tools (`xcode-select --install`); without them it stays off and the log says so. **On Linux and Windows there is no lock:** anyone who can sign in to that computer can open the app and control the agents. Do not run it on a shared computer.
- **Your own Claude account.** Agents run on your own Claude subscription through the official Claude Agent SDK. The app never asks for or stores an API key.
- **You approve actions.** In Ask mode (the default for new conversations since 0.4.2) tool calls that change things (writing files, running commands) need your click. Without a card go: reading and read-only commands (`ls`, `git status`), what you allowed with "Always", and what your Claude Code settings allow (`permissions.allow` in `~/.claude/settings.json` and in the project's `.claude/settings*.json`; the app uses them like the terminal does). In Edits without asking and Auto agents do some or most of it without a card. A conversation keeps the mode it was started with.
- **Built-in guards.** In every mode a hook stops agents from writing the app's own `data/`, from reading its keys and tokens, from editing `CLAUDE.md` and `.claude/agents/` with their file tools, from stopping the server, from pushing to the hosts you list in `guards.bannedPush` (empty until you fill it in) and from approving their own actions through the API. The guards recognize files and commands. They catch mistakes, they are not a sandbox and do not stop a determined attacker.
- **What agents can read.** An agent starts in the folder of its floor, but like in Claude Code its read and search tools run without a card and are not limited to that folder. It can also read files such as `.env`. Pictures, videos and pages from the internet that an agent puts into its answer load only after your click.

## Your responsibility

Review what agents propose before you approve it, keep `world.json` (or the original `svet.json`) and the `data/` folder private, and keep Node.js and Claude Code up to date. The software is provided without warranty; see [LICENSE](../LICENSE).
