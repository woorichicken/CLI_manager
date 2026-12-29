# Security Policy

## Supported versions

Fixes go into the [latest release](https://github.com/woorichicken/CLI_manager/releases/latest) only. The app tells you when a new version is out, so please check that the problem is still there on the latest one before you report it.

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's private form instead: [Report a vulnerability](https://github.com/woorichicken/CLI_manager/security/advisories/new). Only you, the maintainers and people they invite to work on it can see it.

It helps to include:

- the app version (Settings shows it) and your macOS version
- the steps, or a small proof of concept
- what someone could do with it: read files, type into a terminal, get a token

Remove your own tokens, passwords and private paths from logs and screenshots first.

This project is maintained by one person, so there is no promised response time. Please keep the details private until a fixed version is out.

## What matters most here

CLI Manager runs terminals and AI agents with your own permissions, so these are the most useful reports:

- the AI Control API or MCP server accepting a request without the right token, or straight from the network
- a phone or browser getting in that is neither paired nor signed in to your own Tailscale account, or a view-only device being able to type
- a web page, document, plugin or terminal output running commands you did not ask for
- tokens or conversation text ending up in logs, files others can read, or requests to other services
- a tampered app update being installed

An agent running a command because you, or its own permission settings, allowed it is expected behavior. For problems in the agents themselves (Claude Code, Codex, Gemini CLI and others), please report to those projects.
