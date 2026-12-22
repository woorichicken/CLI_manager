---
description: When changing which bots a webhook can wake, its separate listener, secrets, delivery limits or external access
authority: Rationale for opt-in local webhook delivery and its trust boundary
status: proposed
owner: maintainer
last-reviewed: 2026-12-22
---

# 0031. A webhook can wake one explicitly chosen local bot

## Context

A build or other external service can tell a bot something happened. It needs no access to terminal
output, session management or phone routes. The person wants the app to receive these events while
keeping the choice to expose a port. This proposal covers incoming webhooks. Agent events still use
the [file spool](0001-hook-delivery-via-file-spool.md).

## Decision

Settings › Bots controls a separate HTTP server in main. It starts disabled, binds only to
`127.0.0.1` and accepts only `POST /hooks/<id>`. It declines the configured Control API and Phone
ports. No tunnel starts in the app. When listening, Settings shows commands the person can run.
Stop forwarding before moving or closing the listener, since another service may later take the port.

Each hook has an opaque ID, an independently generated 32-byte secret, one authentication method
and one local bot. The receiver checks either the [GitHub signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
over the original bytes or the dedicated secret header. Use HTTPS outside loopback. A changed bot
root or replaced home folder must not silently inherit access. Compare the real path, device, inode
and birth time on delivery and again when the wake reaches its turn. Recreate the hook if the folder
changed. Hiding a bot in the sidebar has no effect on delivery.

Only the main window gets the new secret, once, on creation or rotation in Settings. Store settings
outside UserSettings in `<userData>/bot-webhooks/settings.json` (0600, directory 0700), written by
rename. A malformed file leaves the listener off. The [management API](../architecture/control-api.md#bot-webhooks)
and MCP return only public fields. An API-created hook needs a rotation in Settings for the sender
to learn a usable key. Someone with local file access as this user can still read these plaintext
secrets. The existing Control API can drive shells, so protecting its token remains critical.

The server sends a labeled, single-line JSON string or a path to a private file through
[BotService.wake](0027-a-bot-is-its-home-folder.md). Escape Unicode format characters, including
directional overrides, in text typed into the terminal. Keep file contents byte-for-byte.
Check the foreground program after the last mirror flush, immediately before typing.
Require the same PID and start time before each Enter. Accept the expected Claude or Codex process, or for a custom launcher a recognized
agent or the named executable. This can reject wrappers, and process names cannot authenticate a
program. A foreground change after the check can still race the write. A waiting question, draft, missing program or superseded wake can block it. Turning the
server off, deleting the hook or rotating its secret invalidates queued deliveries before typing.
A prompt already typed cannot be recalled.

## Consequences

- **Prompt injection remains possible.** A signed event can carry an outsider's comment or a
  misleading file. The label and escaped terminal controls help distinguish data. They cannot
  guarantee how the model will act. Use a low-privilege bot and avoid unreviewed side effects.
- Count authentication failures and authenticated deliveries separately per hook in memory.
  In a rolling minute the first 60 authentication failures return 401, further failures return
  429. Valid requests still have their own limit of 10 deliveries. Authentication still runs
  on each in-bounds request, even when the failure limit has been reached.
  The app accepts at most 64 hooks and 256 KiB per request. Signed retries can deliver twice.
  No persistent queue, deduplication or automatic retry. A disconnected sender may miss the response.
- Bodies over 4 KiB and non-UTF-8 bytes stay in private `body-<random>.txt` files alongside the
  settings. At 128 files across all hooks, remove the oldest by modification time to make room.
  Files expire after 24 hours and can disappear sooner, even before a busy bot reads them.
  Check expiry at startup, hourly and before another file. Conversation transcripts may outlive these
  files and may contain message text or information the bot read.
- Roll back by stopping any manual forwarding, switching off the receiver and removing hooks in
  Settings. Reverting the code leaves the private directory on disk. After shutdown its owner can
  remove that directory if the secrets and bodies are no longer needed. No user config migration.
- The listener holds at most 32 connections. Once forwarded to the internet, stalled senders without a key
  can fill them and hold real deliveries out for a while.

## Decisions by the owner

Both taken as recommended (2026-12-22): one bot chosen per hook, and this Mac only unless a person runs a tunnel.

1. Which bots are eligible by default? Recommend no grants until an existing local bot is selected
   for a specific hook. An explicit per-bot allowlist would add a second approval step.
2. How should events arrive from outside? Recommend loopback by default and manual Tailscale Serve
   for trusted devices. Consider public Funnel only for senders that need internet access. It exposes
   every hook on this listener and increases the risk of unwanted traffic.

## Reversal

Revisit the design if delivery must survive app downtime, public traffic needs durable replay
protection, or a bot must process untrusted text without access to the user's shell. Those
requirements call for a durable receiver or an isolated worker with narrower permissions.
