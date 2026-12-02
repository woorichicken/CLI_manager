/**
 * Remote sessions: a session whose terminal runs on another machine over ssh, kept alive there by tmux.
 * It sits in the same lists as every other session and only carries a host mark (decision 0018).
 *
 * The session keeps the target ({ host, cwd, command }); the launch script is rebuilt from it each
 * time the terminal starts, so a fix here reaches sessions made before it. Pure — no Node APIs —
 * so the renderer can validate and label with the same rules main uses.
 */

export interface RemoteTarget {
    /** An ssh destination as the person's ssh config knows it: an alias (`macmini`) or `user@host`. */
    host: string
    /** Folder on the host to start in. Unset or `~` = the home folder there. */
    cwd?: string
    /** What runs in it (a template's command, `claude`). Unset = a plain shell. */
    command?: string
}

/** The tmux server we use on the host. A socket of our own keeps the person's tmux and its config out of it. */
export const REMOTE_TMUX_SOCKET = 'climanager'

/** ssh's exit code when the connection itself failed — the only code the launcher reconnects on. */
export const SSH_CONNECTION_FAILED = 255

/** Seconds between reconnect attempts after the connection drops. */
export const RECONNECT_DELAY_SECONDS = 3

/** Session ids are uuids; the first 8 hex digits name its tmux session on the host. */
export function remoteTmuxSessionName(sessionId: string): string {
    return `clim-${sessionId.replace(/[^0-9a-zA-Z]/g, '').slice(0, 8)}`
}

/**
 * An ssh destination we are willing to pass to ssh: letters, digits, `.`, `_`, `-`, `@`, not starting with `-`.
 * A leading `-` would turn into an ssh option (`-oProxyCommand=…` runs a local command), and anything
 * else is either a typo or a shell metacharacter. Ports and options belong in ~/.ssh/config.
 */
export function isValidRemoteHost(host: unknown): host is string {
    return typeof host === 'string' && host.length <= 255 && /^[A-Za-z0-9_][A-Za-z0-9._@-]*$/.test(host)
}

/** A one-line folder path on the host: no newlines or NULs. */
export function isValidRemoteCwd(cwd: unknown): cwd is string {
    return typeof cwd === 'string' && cwd.length <= 1024 && !/[\0\n\r]/.test(cwd)
}

/** A one-line command: no newlines or NULs (a newline would submit half of it). */
export function isValidRemoteCommand(command: unknown): command is string {
    return typeof command === 'string' && command.length <= 4096 && !/[\0\n\r]/.test(command)
}

/** Reads a target from untrusted input (IPC, the Control API). Returns null when it is not one. */
export function normalizeRemoteTarget(value: unknown): RemoteTarget | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    const host = typeof raw.host === 'string' ? raw.host.trim() : raw.host
    if (!isValidRemoteHost(host)) return null
    const target: RemoteTarget = { host }
    if (raw.cwd !== undefined && raw.cwd !== null && raw.cwd !== '') {
        const cwd = typeof raw.cwd === 'string' ? raw.cwd.trim() : raw.cwd
        if (!isValidRemoteCwd(cwd)) return null
        if (cwd && cwd !== '~') target.cwd = cwd
    }
    if (raw.command !== undefined && raw.command !== null && raw.command !== '') {
        const command = typeof raw.command === 'string' ? raw.command.trim() : raw.command
        if (!isValidRemoteCommand(command)) return null
        if (command) target.command = command
    }
    return target
}

/** POSIX single quoting: `it's` → `'it'\''s'`. Safe in sh, bash and zsh. */
export function shQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`
}

/** `~` and `~/x` must expand on the host, so they become `"$HOME"` and `"$HOME"/'x'`; the rest is quoted. */
export function remoteCdArgument(cwd: string | undefined): string {
    if (!cwd || cwd === '~') return '"$HOME"'
    if (cwd.startsWith('~/')) return `"$HOME"/${shQuote(cwd.slice(2))}`
    return shQuote(cwd)
}

/**
 * The script the host's login shell runs. With tmux: start (or reattach to) this session's tmux session
 * on our own socket. The command runs inside it, then a shell, as it would locally — so the agent
 * exiting leaves a prompt, not a closed terminal. Without tmux: run the command directly, after a line
 * saying the session will not survive a dropped connection.
 *
 * tmux options, all on our socket only:
 *  - `escape-time 0` — Esc reaches the agent at once (the Chat view's Stop, the API's Esc).
 *  - `terminal-overrides …smcup@:rmcup@` — no alternate screen, so lines that scroll off reach the
 *    app's own scrollback (bursts tmux redraws instead of scrolling still do not).
 *  - `status off` — no status bar under the agent's input box (screen readers look below the box).
 */
export function remoteInnerScript(target: RemoteTarget, sessionId: string): string {
    const name = remoteTmuxSessionName(sessionId)
    const inTmux = target.command ? `${target.command}; exec "$SHELL" -l` : ''
    const tmuxArgs = [
        'tmux', '-L', REMOTE_TMUX_SOCKET, '-f', '/dev/null',
        'start-server', '\\;',
        'set-option', '-s', 'escape-time', '0', '\\;',
        'set-option', '-g', 'terminal-overrides', shQuote(',*:smcup@:rmcup@'), '\\;',
        'new-session', '-A', '-s', name, ...(inTmux ? [shQuote(inTmux)] : []), '\\;',
        'set-option', 'status', 'off'
    ].join(' ')
    return [
        `cd ${remoteCdArgument(target.cwd)} || exit 1`,
        `if command -v tmux >/dev/null 2>&1; then exec ${tmuxArgs}; fi`,
        `printf '%s\\r\\n' ${shQuote('[CLI Manager] tmux is not installed here, so this session ends if the connection drops.')}`,
        ...(target.command ? [target.command] : []),
        'exec "$SHELL" -l'
    ].join('\n')
}

/** What ssh asks the host to run: the host user's login shell, given the inner script. */
export function remoteSshCommand(target: RemoteTarget, sessionId: string): string {
    return `exec "$SHELL" -lc ${shQuote(remoteInnerScript(target, sessionId))}`
}

/**
 * The local launcher (/bin/sh): ssh in, and reconnect when the connection drops (exit 255) — the
 * remote tmux session is still there to reattach to. Any other exit means the remote side ended,
 * so the launcher ends too, and with it the terminal: it never falls back to a shell on this Mac
 * that would still carry the host's mark.
 */
export function remoteLauncherScript(target: RemoteTarget, sessionId: string, sshBinary = 'ssh'): string {
    const notice = `[CLI Manager] Connection to ${target.host} lost. Reconnecting in ${RECONNECT_DELAY_SECONDS}s (Ctrl-C stops).`
    return [
        '#!/bin/sh',
        `# CLI Manager remote session ${sessionId} on ${target.host}. Rewritten each time the terminal starts.`,
        'while :; do',
        `  ${sshBinary === 'ssh' ? 'ssh' : shQuote(sshBinary)} -t ${shQuote(target.host)} ${shQuote(remoteSshCommand(target, sessionId))}`,
        '  code=$?',
        `  [ "$code" -ne ${SSH_CONNECTION_FAILED} ] && exit "$code"`,
        `  printf '\\r\\n%s\\r\\n' ${shQuote(notice)}`,
        `  sleep ${RECONNECT_DELAY_SECONDS}`,
        'done',
        ''
    ].join('\n')
}

/** What ssh asks the host to run when the session is ended on purpose: stop its tmux session there. */
export function remoteKillCommand(sessionId: string): string {
    const kill = `tmux -L ${REMOTE_TMUX_SOCKET} kill-session -t ${remoteTmuxSessionName(sessionId)} 2>/dev/null; exit 0`
    return `exec "$SHELL" -lc ${shQuote(kill)}`
}

/** The short label the sidebar and tabs show: the alias, without a `user@`. */
export function remoteHostLabel(host: string): string {
    const at = host.lastIndexOf('@')
    return at >= 0 ? host.slice(at + 1) : host
}

/**
 * Host aliases from an ssh config's text: each `Host` line's names, minus patterns (`*`, `?`, `!`).
 * `Include` files are not followed — the list is a convenience, any valid host can still be typed.
 */
export function sshConfigHosts(configText: string): string[] {
    const hosts: string[] = []
    for (const line of configText.split(/\r?\n/)) {
        const match = /^\s*Host\s+(.+?)\s*$/i.exec(line.replace(/\s+#.*$/, ''))
        if (!match) continue
        for (const name of match[1].split(/\s+/)) {
            if (/[*?!]/.test(name) || !isValidRemoteHost(name) || hosts.includes(name)) continue
            hosts.push(name)
        }
    }
    return hosts
}
