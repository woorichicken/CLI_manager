import { remoteCodeCheck, remoteCodeCommand } from './remoteCodeRun'
import type { ChatAgent } from './conversation'

export interface RemoteCodePreview {
    commit: string
    changes: number
    id: string
    excluded: string[]
    problem?: string
}

export interface NewRemoteSessionRequest {
    host?: string
    hostId?: string
    cwd?: string
    tmux?: RemoteTmuxRef
    sendCode?: Pick<RemoteCodePreview, 'commit' | 'id'>
}

export interface RemoteCode extends Omit<RemoteCodePreview, 'changes' | 'problem'> {
    owner: string
    exitCode?: number
}

export function remoteCodeFolder(id: string): string {
    return `~/.climanager/work/${id}/project`
}

export function remoteCodeLog(id: string): string {
    return `~/.climanager/work/${id}/run.log`
}

export function validCodeId(id: unknown): id is string {
    return typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
}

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
    /** The committed snapshot prepared for this session, never taken from an incoming target. */
    code?: RemoteCode
    /**
     * Attach to a tmux session that already runs on the host instead of starting this session's own
     * (New session › Where › a host › Attach to). `climanager`: one on our socket no stored session
     * holds (left by another Mac, or a reset); `default`: one of the person's own tmux sessions — only
     * attached, never given our options, never killed when this session ends.
     */
    tmux?: RemoteTmuxRef
    /**
     * The agent conversation running there, found on the host (main's RemoteTranscripts) — the Chat
     * reads its transcript through a copy on this Mac. Never `cliSessionId`: that field switches on
     * local-only paths (resume, the startup check, Reply in thread) that would act on this Mac.
     */
    conversation?: RemoteConversation
    /**
     * The Settings › Remote hosts entry it was opened from (decision 0021). Only a note: `host` is what ssh is
     * given, so editing, turning off or deleting the entry never changes this session. Unset for v1.43.0 sessions.
     */
    hostId?: string
    /**
     * The Claude account its agent logs in as (decision 0021): decided once, when the session is made, from
     * the host entry (a fixed name, or the account agent-swap has active on this Mac). Only the name: the token
     * is a file on the host (`~/.config/climanager-tokens/token-<name>`) the host's shell reads inside the
     * tmux session's command — or, for a daemon session (0024), inside the pty before it becomes the login shell —
     * so its value is never in the app, the launcher, a daemon message, an argv or a log. Reattaching
     * runs no command, so a session keeps the account it started with.
     */
    claudeAccount?: RemoteClaudeAccount
    /**
     * `daemon`: the session runs in CLI Manager's terminal daemon on the host, reached with `ssh <host> <bridge>`
     * (decision 0024), not in tmux. Decided once when the session is made, from the host entry; unset = tmux (0018).
     */
    via?: 'daemon'
    /**
     * With `via: 'daemon'`: the host's own session — its app opened it — shown here from the host's daemon (0024 slice 3b).
     * This Mac reads and types into it; closing it here, or quitting, only lets go of it. It is ended on the host.
     */
    hostOwned?: true
}

/** Why a session that should follow agent-swap started without an account — the app's side; the host's is a line in the pane. */
export type RemoteClaudeAccountNote = 'aswap_missing' | 'aswap_failed' | 'no_active_alias'

export interface RemoteClaudeAccount {
    /** How the entry chose it: agent-swap's active account, or a name typed in Settings. */
    via: 'aswap' | 'fixed'
    /** The token file's name (`token-<name>` on the host); unset when none could be chosen (see `note`). */
    name?: string
    note?: RemoteClaudeAccountNote
}

/** What the pane says for each app-side reason — fixed text, so nothing from aswap's output reaches the host's shell. */
export const REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT: Record<RemoteClaudeAccountNote, string> = {
    aswap_missing: 'agent-swap (aswap) is not installed on this Mac',
    aswap_failed: 'agent-swap did not answer',
    no_active_alias: 'agent-swap has no active account with a name'
}

/** Where the host keeps setup tokens, under its user's home. */
export const REMOTE_CLAUDE_TOKEN_DIR = '.config/climanager-tokens'

/** A token name: what follows `token-` in the file name, and agent-swap's alias. Plain, so it can sit in a shell line. */
export function isValidClaudeAccountName(name: unknown): name is string {
    return typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name)
}

export interface RemoteTmuxRef {
    socket: 'climanager' | 'default'
    name: string
}

export interface RemoteConversationChange {
    sessionId: string
    conversation: RemoteConversation | null
    defaultView?: 'chat' | 'terminal'
    openNow?: boolean
}

export interface RemoteConversation {
    agent: ChatAgent
    id: string
}

/** Turns off every mouse and focus report a terminal program can ask for (X10/normal/button/any, SGR, urxvt, focus). */
const MOUSE_REPORTING_OFF = ['1000', '1002', '1003', '1004', '1006', '1015'].map((mode) => `\\033[?${mode}l`).join('')

/** The tmux server we use on the host. A socket of our own keeps the person's tmux and its config out of it. */
export const REMOTE_TMUX_SOCKET = 'climanager'

/** ssh's exit code when the connection itself failed — the only code the launcher reconnects on. */
export const SSH_CONNECTION_FAILED = 255

export const SSH_FAILURE_MESSAGE = {
    'changed-host-key': 'Host key changed. Verify the new fingerprint with the host owner before reconnecting.',
    'unknown-host-key': 'Unknown host key. Connect with ssh in Terminal and verify the fingerprint first.',
    'permission-denied': 'SSH could not sign in with a key. Check the user and key in Terminal.',
    'unknown-host': 'Name lookup failed. Check the network and host name.',
    unreachable: 'Host unreachable. Check the network and ssh port.'
}

export type SshFailure = keyof typeof SSH_FAILURE_MESSAGE

const SSH_FAILURE_PATTERNS: [SshFailure, string[]][] = [
    ['changed-host-key', ['REMOTE HOST IDENTIFICATION HAS CHANGED', 'has changed and you have requested strict checking']],
    ['unknown-host-key', ['Host key verification failed', 'host key is known for']],
    ['permission-denied', ['Permission denied (', 'Too many authentication failures', 'Permission denied, please try again']],
    ['unreachable', ['Temporary failure in name resolution', 'Connection refused', 'Connection timed out', 'Operation timed out', 'No route to host', 'Network is unreachable', 'Host is down', 'Connection reset by peer']],
    ['unknown-host', ['Could not resolve hostname', 'Name or service not known', 'nodename nor servname provided']]
]

export function classifySshFailure(stderr: string): SshFailure | undefined {
    return SSH_FAILURE_PATTERNS.find(([, fragments]) => fragments.some((fragment) => stderr.includes(fragment)))?.[0]
}

/**
 * ssh ended by main's SIGINT (RemoteSessions.retryNow) before its connection was up — measured on macOS:
 * SIGINT ends an ssh that is still connecting with 130 and no line, a connected one with 255; SIGTERM gives
 * 143 and makes /bin/sh print «Terminated» with the whole command. The launcher reconnects on both.
 */
export const SSH_INTERRUPTED = 130

/**
 * Seconds before each reconnect attempt after the connection drops: quick at first, then every 30 s
 * (Orca's ladder, measured 2026-12-02: 1, 2, 5, 5, 10, 10, 10, 30 …). Back to the first step once a
 * connection held (`RECONNECT_HELD_SECONDS`), or when main asks for a retry now (wake, network back).
 */
export const RECONNECT_DELAYS_SECONDS = [1, 2, 5, 5, 10, 10, 10, 30] as const

/**
 * An ssh that ran this long before ending had connected: the next drop starts the ladder again. A slow
 * failure (a dead host's TCP timeout) also restarts it — harmless, its tries are already far apart. No
 * `ConnectTimeout` of ours: on the command line it would beat the person's own (a slow bastion's) in ssh config.
 */
export const RECONNECT_HELD_SECONDS = 20

/**
 * ssh's own keepalive: a probe every 15 s, given up after 3 unanswered — a dead network (a sleeping
 * Wi‑Fi, a pulled cable) ends ssh in about 45 s with 255, so the launcher reconnects instead of the
 * terminal hanging until TCP gives up minutes later.
 */
export const REMOTE_KEEPALIVE_SECONDS = 15
export const REMOTE_KEEPALIVE_COUNT = 3

/**
 * How a remote session's connection stands, as main reads it from the terminal's own output:
 * `connecting` (the launcher started ssh, nothing from the host yet), `connected` (the host's script
 * ran), `waiting` (it was connected and dropped — the launcher retries, the host keeps running:
 * 대기), `failing` (ssh never got through — a wrong alias, a refused key, a host that is off).
 */
export type RemoteConnectionState = 'connecting' | 'connected' | 'waiting' | 'failing'

/** A connection as the app shows it: its state, since when (ms), and when the launcher tries again (`waiting`/`failing`). */
export interface RemoteConnectionInfo {
    state: RemoteConnectionState
    since: number
    retryAt?: number
    failure?: SshFailure
    /**
     * When a reconnect found the session gone on the host (its tmux session ended, the host restarted)
     * and started it anew — what ran there is gone. Only seen within one run of the app.
     */
    restartedAt?: number
}

/**
 * The launcher (here) and the host's script (there) print an OSC no terminal draws — xterm ignores
 * unknown OSC numbers — so the state arrives in order with the output and needs no second channel.
 */
const REMOTE_STATE_OSC = '6973;climanager-remote;'
const REMOTE_STATE_PATTERN = /\x1b\]6973;climanager-remote;(connecting|connected|waiting|fresh)(?::(\d{1,4}))?\x07/g
/** The longest marker (`waiting` carries the seconds to the next try), so a scan can keep that much of a chunk's tail. */
const REMOTE_STATE_MARKER_MAX = `\x1b]${REMOTE_STATE_OSC}connecting:9999\x07`.length

/** A marker as the scanner reads it: `retryIn` — the seconds until the launcher tries again (`waiting` only). */
export interface RemoteStateMarker {
    /** `fresh`: the host's script is about to start this session's tmux session anew — it was not running */
    state: 'connecting' | 'connected' | 'waiting' | 'fresh'
    retryIn?: number
}

/** A `printf` that prints a state marker, for a POSIX sh script. `retryIn`: a shell word (`$d`) for `waiting`. */
function stateMarkerPrintf(state: RemoteStateMarker['state'], retryIn?: string): string {
    return retryIn === undefined
        ? `printf '\\033]${REMOTE_STATE_OSC}${state}\\007'`
        : `printf '\\033]${REMOTE_STATE_OSC}${state}:%s\\007' ${retryIn}`
}

/**
 * Reads the markers out of a terminal's output, chunk by chunk — a marker split across two chunks is
 * still found once. Returns the markers in order.
 */
export class RemoteStateScanner {
    private carry = ''

    feed(data: string): Array<'connecting' | 'connected' | 'waiting'> {
        return this.feedMarkers(data).flatMap((marker) => (marker.state === 'fresh' ? [] : [marker.state]))
    }

    feedMarkers(data: string): RemoteStateMarker[] {
        const text = this.carry + data
        const found: RemoteStateMarker[] = []
        let lastEnd = 0
        for (const match of text.matchAll(REMOTE_STATE_PATTERN)) {
            const state = match[1] as RemoteStateMarker['state']
            found.push(match[2] !== undefined && state === 'waiting' ? { state, retryIn: Number(match[2]) } : { state })
            lastEnd = (match.index ?? 0) + match[0].length
        }
        // keep only a tail that could be the start of a marker cut by the chunk boundary
        const tail = text.slice(Math.max(lastEnd, text.length - REMOTE_STATE_MARKER_MAX + 1))
        const start = tail.lastIndexOf('\x1b')
        this.carry = start >= 0 ? tail.slice(start) : ''
        return found
    }
}

/**
 * The next state after a marker. `waiting` before any successful connect is `failing` — ssh's 255 is
 * also an unknown alias or a refused key, and that must not sit as 대기 forever. A `connecting` while
 * it waits keeps the wait shown: the retry is part of it.
 */
export function nextRemoteState(
    current: RemoteConnectionState | undefined,
    marker: 'connecting' | 'connected' | 'waiting',
    everConnected: boolean
): RemoteConnectionState {
    if (marker === 'connected') return 'connected'
    if (marker === 'waiting') return everConnected ? 'waiting' : 'failing'
    return current === 'waiting' || current === 'failing' ? current : 'connecting'
}

/** A tmux session name we will put into a script: what tmux itself allows, minus anything a shell reads. */
export function isValidTmuxName(name: unknown): name is string {
    return typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name)
}

/** Session ids are uuids; the first 8 hex digits name its tmux session on the host. */
export function remoteTmuxSessionName(sessionId: string): string {
    return `clim-${sessionId.replace(/[^0-9a-zA-Z]/g, '').slice(0, 8)}`
}

/**
 * ssh's URI destination with a port (`ssh://[user@]host:port`) — how a remote host entry's `host:port`
 * reaches ssh (decision 0021): every ssh the app runs passes the destination as is, so the port needs no
 * second field. User and host start with a letter, digit or `_` (never `-`); the port is 1–65535.
 */
const SSH_URI_PATTERN = /^ssh:\/\/(?:([A-Za-z0-9_][A-Za-z0-9._-]{0,63})@)?([A-Za-z0-9_][A-Za-z0-9._-]{0,252}):([0-9]{1,5})$/

/** The parts of an `ssh://[user@]host:port` destination, or null when it is not exactly that. */
export function parseSshUri(value: string): { user?: string; host: string; port: number } | null {
    const match = SSH_URI_PATTERN.exec(value)
    if (!match) return null
    const port = Number(match[3])
    if (!Number.isInteger(port) || port < 1 || port > 65535 || match[3].startsWith('0')) return null
    return { ...(match[1] ? { user: match[1] } : {}), host: match[2], port }
}

/**
 * An ssh destination we are willing to pass to ssh: letters, digits, `.`, `_`, `-`, `@`, not starting with `-` —
 * or ssh's URI form with a port (`ssh://user@host:2222`, decision 0021). A leading `-` would turn into an ssh
 * option (`-oProxyCommand=…` runs a local command), and anything else is either a typo or a shell
 * metacharacter. Keys and other options belong in ~/.ssh/config.
 */
export function isValidRemoteHost(host: unknown): host is string {
    if (typeof host !== 'string' || host.length > 255) return false
    return /^[A-Za-z0-9_][A-Za-z0-9._@-]*$/.test(host) || parseSshUri(host) !== null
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
    if (typeof raw.hostId === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(raw.hostId)) target.hostId = raw.hostId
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
    const account = normalizeClaudeAccount(raw.claudeAccount)
    if (account) target.claudeAccount = account
    if (raw.via === 'daemon') target.via = 'daemon'
    if (target.via === 'daemon' && raw.hostOwned === true) target.hostOwned = true
    if (raw.tmux !== undefined && raw.tmux !== null) {
        const tmux = raw.tmux as Record<string, unknown>
        if (typeof tmux !== 'object' || (tmux.socket !== 'climanager' && tmux.socket !== 'default') || !isValidTmuxName(tmux.name)) return null
        target.tmux = { socket: tmux.socket, name: tmux.name }
        // attaching runs nothing of ours there: a folder, a command or an account would be silently ignored
        delete target.cwd
        delete target.command
        delete target.claudeAccount
        delete target.via
        delete target.hostOwned
    }
    return target
}

/** Reads a session's account (config.json can be edited by hand): a bad name is dropped, never quoted into a script. */
function normalizeClaudeAccount(value: unknown): RemoteClaudeAccount | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    if (raw.via !== 'aswap' && raw.via !== 'fixed') return undefined
    const account: RemoteClaudeAccount = { via: raw.via }
    if (isValidClaudeAccountName(raw.name)) account.name = raw.name
    else if (typeof raw.note === 'string' && raw.note in REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT) account.note = raw.note as RemoteClaudeAccountNote
    return account
}

/**
 * The lines a new tmux session runs before its command so the agent logs in as the session's account. The token
 * is read here, on the host, inside the pane — never in the outer script, where it would be in tmux's argv and,
 * for a tmux server that starts now, in the server's environment every later session inherits. `export`, not a
 * `VAR=… cmd` prefix: a template like `glm-on && cldy` and the shell left when the agent exits keep it too.
 * A missing file, or no account the app could choose, is a line in the pane; the session starts anyway.
 */
export function remoteClaudeAccountLines(account: RemoteClaudeAccount | undefined, place = 'this host'): string[] {
    if (!account) return []
    const say = (text: string): string => `printf '%s\r\n' ${shQuote(`[CLI Manager] ${text}`)}`
    if (!isValidClaudeAccountName(account.name)) {
        const why = account.note ? REMOTE_CLAUDE_ACCOUNT_NOTE_TEXT[account.note] : 'no account was chosen'
        return [say(`Claude account: ${why} — this session has none.`)]
    }
    const file = `"$HOME"/${REMOTE_CLAUDE_TOKEN_DIR}/token-${account.name}`
    return [
        `if [ -r ${file} ]; then export CLAUDE_CODE_OAUTH_TOKEN="$(cat ${file})"; else ${say(`Claude account: no ~/${REMOTE_CLAUDE_TOKEN_DIR}/token-${account.name} on ${place} — this session has none.`)}; fi`
    ]
}

/**
 * What a daemon session (decision 0024) asks the host to start when it has an account: a shell that runs the same
 * lines as a tmux session's command (remoteClaudeAccountLines — the token is read in the pty, on the host) and then
 * becomes the host's login shell, keeping its pid. No account: null — the bridge starts the login shell itself.
 */
export function remoteDaemonAccountShell(account: RemoteClaudeAccount | undefined): { file: string; args: string[] } | null {
    const lines = remoteClaudeAccountLines(account)
    if (lines.length === 0) return null
    return { file: '/bin/sh', args: ['-c', [...lines, 'exec "${SHELL:-/bin/zsh}" -l'].join('\n')] }
}

/** The tmux session a remote session shows: its own (`clim-<id8>` on our socket) or the one it attached to. */
export function remoteTmuxSessionFor(target: RemoteTarget, sessionId: string): RemoteTmuxRef {
    return target.tmux ?? { socket: REMOTE_TMUX_SOCKET, name: remoteTmuxSessionName(sessionId) }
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
 *  - `mouse off` — tmux's default turned on in 3.8 (12-04, macmini). With it on, tmux takes the wheel: a
 *    wheel up over a pane that did not ask for the mouse (a shell, an agent between screens) opened copy-mode,
 *    where every key the app sent went to tmux's cursor, not the agent, and nothing in the app said so. Off,
 *    tmux passes the mouse through only when the pane asks for it, as a local terminal does.
 *  - `prefix None` — Ctrl-B is the agent's (Claude Code's «run in background»), not tmux's: with the
 *    prefix, Ctrl-B then `[` opened copy-mode and Ctrl-B then `d` detached, which ended the session.
 *  - a pane left in copy-mode is let go of on every (re)attach, so a session stuck before this fix frees itself.
 * The three are this session's options (no `-g`): set after `new-session`, they touch no other session on our socket.
 */
export function remoteInnerScript(target: RemoteTarget, sessionId: string): string {
    if (target.tmux) return remoteAttachScript(target.tmux)
    const name = remoteTmuxSessionName(sessionId)
    const account = remoteClaudeAccountLines(target.claudeAccount)
    if (target.code && (!validCodeId(target.code.id) || !validCodeId(target.code.owner) || target.cwd !== remoteCodeFolder(target.code.id))) {
        throw new Error('Invalid remote project folder')
    }
    const command = target.code ? remoteCodeCommand(target.code, target.command, shQuote) : target.command
    const inTmux = command || account.length ? [...account, ...(command ? [command] : []), 'exec "$SHELL" -l'].join('; ') : ''
    const tmuxArgs = [
        'tmux', '-L', REMOTE_TMUX_SOCKET, '-f', '/dev/null',
        'start-server', '\\;',
        'set-option', '-s', 'escape-time', '0', '\\;',
        'set-option', '-g', 'terminal-overrides', shQuote(',*:smcup@:rmcup@'), '\\;',
        'new-session', '-A', '-s', name, ...(inTmux ? [shQuote(inTmux)] : []), '\\;',
        'set-option', 'status', 'off', '\\;',
        'set-option', 'mouse', 'off', '\\;',
        'set-option', 'prefix', 'None', '\\;',
        'if-shell', '-F', shQuote('#{pane_in_mode}'), shQuote('send-keys -X cancel')
    ].join(' ')
    return [
        // this session's tmux session is not running there (the first start, or the host restarted — main tells
        // the two apart by whether it was connected before): said before `connected`, so main reads it first
        `if command -v tmux >/dev/null 2>&1; then tmux -L ${REMOTE_TMUX_SOCKET} has-session -t ${shQuote(`=${name}`)} 2>/dev/null || ${stateMarkerPrintf('fresh')}; else ${stateMarkerPrintf('fresh')}; fi`,
        // the host's script runs: the connection stands (main's RemoteSessions reads this from the output)
        stateMarkerPrintf('connected'),
        ...(target.code ? [remoteCodeCheck(target.code, shQuote)] : []),
        `cd ${remoteCdArgument(target.cwd)} || exit 1`,
        `if command -v tmux >/dev/null 2>&1; then exec ${tmuxArgs}; fi`,
        `printf '%s\\r\\n' ${shQuote('[CLI Manager] tmux is not installed here, so this session ends if the connection drops.')}`,
        // A sent command must run only inside tmux, even if tmux disappeared after upload.
        ...(target.code ? ['exit 1'] : [...account, ...(target.command ? [target.command] : []), 'exec "$SHELL" -l'])
    ].join('\n')
}

/**
 * Attaching to a tmux session that already runs there (④): nothing of ours is set on it — not our
 * options, not on the person's own server. A session that is gone ends the terminal with a line saying so.
 */
function remoteAttachScript(ref: RemoteTmuxRef): string {
    const tmux = ref.socket === 'default' ? 'tmux' : `tmux -L ${REMOTE_TMUX_SOCKET}`
    const missing = `[CLI Manager] The tmux session ${ref.name} is not running on this host any more.`
    return [
        stateMarkerPrintf('connected'),
        `if ! command -v tmux >/dev/null 2>&1 || ! ${tmux} has-session -t ${shQuote(`=${ref.name}`)} 2>/dev/null; then`,
        `  printf '%s\\r\\n' ${shQuote(missing)}`,
        '  exit 1',
        'fi',
        `exec ${tmux} attach-session -t ${shQuote(`=${ref.name}`)}`
    ].join('\n')
}

/** What ssh asks the host to run: the host user's login shell, given the inner script. */
/** Session ids the app makes (UUIDs) and the tests use: letters, digits and dashes only. */
export function isValidRemoteSessionId(sessionId: string): boolean {
    return /^[A-Za-z0-9-]{1,64}$/.test(sessionId)
}

export function remoteSshCommand(target: RemoteTarget, sessionId: string): string {
    return `exec "$SHELL" -lc ${shQuote(remoteInnerScript(target, sessionId))}`
}

/**
 * The local launcher (/bin/sh): ssh in, and reconnect when the connection drops (exit 255) — the
 * remote tmux session is still there to reattach to. Any other exit means the remote side ended,
 * so the launcher ends too, and with it the terminal: it never falls back to a shell on this Mac
 * that would still carry the host's mark.
 */
export function remoteLauncherScript(target: RemoteTarget, sessionId: string, sshBinary = 'ssh', sshArgs: readonly string[] = []): string {
    // config.json can be edited by hand: an id with a newline would be a command line in this script (review)
    if (!isValidRemoteSessionId(sessionId)) throw new Error('Not a valid session id')
    const notice = `[CLI Manager] Connection to ${remoteHostLabel(target.host).replace(/[%\\\p{Cc}]/gu, '')} lost. Reconnecting in %ss (Ctrl-C stops).`
    const ssh = [
        sshBinary === 'ssh' ? 'ssh' : shQuote(sshBinary), ...sshArgs.map(shQuote), '-t',
        '-o', `ServerAliveInterval=${REMOTE_KEEPALIVE_SECONDS}`, '-o', `ServerAliveCountMax=${REMOTE_KEEPALIVE_COUNT}`,
        shQuote(target.host), shQuote(remoteSshCommand(target, sessionId))
    ].join(' ')
    const last = RECONNECT_DELAYS_SECONDS.length
    return [
        '#!/bin/sh',
        '# CLI Manager remote session. Rewritten each time the terminal starts.',
        // main's «retry now» (wake, network back — RemoteSessions.retryNow): this file beside the script. It only
        // ends a wait between tries; whether to reconnect is ssh's exit code alone (255, or 130 when main ended a
        // stale ssh with SIGINT while it was still connecting). A flag that decided it raced with main's later view (review).
        'flag="$0.retry"',
        // ssh's pid beside the script (`$0.ssh`), for main to end a stale connection by pid — not by name, which
        // misses a wrapper that execs ssh or a path with spaces, and can match another job (reviews). A small sh
        // writes its own pid, then execs ssh in place: same pid, still in the foreground, stdin untouched.
        'n=0',
        'while :; do',
        '  rm -f "$flag" "$0.ssh"',
        `  ${stateMarkerPrintf('connecting')}`,
        '  start=$(date +%s)',
        `  /bin/sh -c 'printf %s "$$" > "$0.ssh"; exec "$@"' "$0" ${ssh}`,
        '  code=$?',
        // ssh is gone, but the app's terminal still reports the mouse (and focus) the host's program asked for:
        // a wheel while it waits was echoed as `^[[<64;…M` and sent to the host on the next connect. tmux asks
        // again on attach.
        `  printf '${MOUSE_REPORTING_OFF}'`,
        `  [ "$code" -ne ${SSH_CONNECTION_FAILED} ] && [ "$code" -ne ${SSH_INTERRUPTED} ] && exit "$code"`,
        `  [ $(( $(date +%s) - start )) -ge ${RECONNECT_HELD_SECONDS} ] && n=0`,
        `  d=$(echo ${RECONNECT_DELAYS_SECONDS.join(' ')} | cut -d ' ' -f $((n + 1)))`,
        `  [ "$n" -lt ${last - 1} ] && n=$((n + 1))`,
        `  ${stateMarkerPrintf('waiting', '"$d"')}`,
        `  [ "$d" -gt 0 ] && printf '\\r\\n${notice.replace(/'/g, "'\\''")}\\r\\n' "$d"`,
        // a second at a time, so a retry asked for now does not wait out the rest
        '  i=0',
        '  while [ "$i" -lt "$d" ] && [ ! -e "$flag" ]; do sleep 1; i=$((i + 1)); done',
        '  [ -e "$flag" ] && n=0',
        'done',
        ''
    ].join('\n')
}

/**
 * What ssh asks the host to run when the session is ended on purpose: stop its tmux session there.
 * Null for a session attached to the person's own tmux (④) — that one is theirs, it only detaches.
 */
export function remoteKillCommand(sessionId: string, target?: RemoteTarget): string | null {
    const ref = target ? remoteTmuxSessionFor(target, sessionId) : { socket: REMOTE_TMUX_SOCKET, name: remoteTmuxSessionName(sessionId) }
    if (ref.socket !== REMOTE_TMUX_SOCKET || !isValidTmuxName(ref.name)) return null
    const kill = `tmux -L ${REMOTE_TMUX_SOCKET} kill-session -t ${shQuote(`=${ref.name}`)} 2>/dev/null; exit 0`
    return `exec "$SHELL" -lc ${shQuote(kill)}`
}

const MADE_BY_APP = /^climanager-[A-Za-z0-9-]{8,}$/
const hostNames = new Map<string, string>()
const nameListeners = new Set<() => void>()
let namesRead = 0
/** The names in Settings › Remote hosts, by ssh destination; the first entry of one counts, as where its sessions are listed. */
export function setRemoteHostNames(entries: ReadonlyArray<{ target: string; name: string }>): void {
    hostNames.clear()
    for (const { target, name } of entries) if (!hostNames.has(target)) hostNames.set(target, name)
    namesRead += 1
    for (const listener of nameListeners) listener()
}
export const remoteHostNamesRead = (): number => namesRead
export function onRemoteHostNames(listener: () => void): () => void {
    nameListeners.add(listener)
    return () => void nameListeners.delete(listener)
}

/** What every list, tab and message calls a host: its name in Settings › Remote hosts, or else the alias without a `user@` (or an `ssh://…:port` URI's host). */
export function remoteHostLabel(host: string): string {
    const name = hostNames.get(host)
    if (name) return name
    return MADE_BY_APP.test(host) ? 'another Mac' : remoteHostAlias(host)
}

/** The host whatever it is called, and without the user it is signed in to as. */
export function remoteHostAlias(host: string): string {
    const uri = parseSshUri(host)
    if (uri) return uri.host
    const at = host.lastIndexOf('@')
    return at >= 0 ? host.slice(at + 1) : host
}

/** For a tooltip: the name with the ssh alias it stands for, when the person gave one. */
export function remoteHostInFull(host: string): string {
    if (MADE_BY_APP.test(host)) return remoteHostLabel(host)
    const name = hostNames.get(host)
    return name && name !== host ? `${name} (${host})` : host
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
