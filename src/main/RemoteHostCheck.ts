import { groupSshArgs } from './group/groupFiles'
import { spawn } from 'child_process'
import type { CliManagerSessions, RemoteHostCheckResult } from '../shared/remoteHosts'
import { REMOTE_CLAUDE_TOKEN_DIR, isValidClaudeAccountName, isValidRemoteHost, shQuote } from '../shared/remoteSession'
import { bridgeExecShell, locateAppShell, maskSshLine } from './ptyDaemon/remoteTransport'

/** ssh gives up on a host that does not answer within this (only for the Check — never the launcher, decision 0018). */
export const CHECK_CONNECT_TIMEOUT_SECONDS = 10
/** The whole Check, the host's login profile and `claude auth status` included. */
export const CHECK_TIMEOUT_MS = 25_000
/** The host prints its answer after this line: a login profile may print first. */
export const CHECK_SENTINEL = '__CLIM_HOST_CHECK__'

const MAX_VALUE = 120
/** The bridge probe's words (ptyDaemonBridge `--probe`). */
const CLI_MANAGER_SESSIONS = new Set<string>(['ok', 'no-daemon', 'daemon-too-old', 'refused', 'no-answer'])
/** At most this many setup tokens are tried (each is one `claude auth status`). */
export const CHECK_MAX_TOKENS = 12

/**
 * The script the host's login shell runs for a Check: one `key=value` line each, `-` when a program is not
 * there. From `claude auth status` only `loggedIn` and `authMethod` are printed — its email and org stay on
 * the host (decision 0021).
 */
export function remoteHostCheckScript(productName?: string): string {
    const version = (key: string, program: string, args: string): string =>
        `if command -v ${program} >/dev/null 2>&1; then printf '${key}=%s\\n' "$(${program} ${args} 2>&1 | head -n 1)"; else echo '${key}=-'; fi`
    return [
        `printf '%s\\n' '${CHECK_SENTINEL}'`,
        // CLI Manager there (decision 0024): its version, and what a session from this Mac would get from its daemon —
        // the bridge's own probe, in a subshell so its `exec` ends only that
        locateAppShell(productName),
        'if [ -d "$A" ]; then',
        `  v=$(plutil -extract CFBundleShortVersionString raw -o - "$A/Contents/Info.plist" 2>/dev/null)`,
        `  printf 'cliManager=%s\\n' "\${v:-?}"`,
        `  printf 'cliManagerSessions=%s\\n' "$( (${bridgeExecShell(productName, '--probe')}) </dev/null 2>/dev/null | head -n 1)"`,
        "else echo 'cliManager=-'; fi",
        version('tmux', 'tmux', '-V'),
        version('claude', 'claude', '--version'),
        version('codex', 'codex', '--version'),
        'if command -v claude >/dev/null 2>&1; then',
        `  s=$(claude auth status --json 2>/dev/null)`,
        `  printf 'claudeLogin=%s\\n' "$(printf '%s' "$s" | grep -o '"loggedIn": *[a-z]*' | head -n 1 | sed 's/.*: *//')"`,
        `  printf 'claudeAuth=%s\\n' "$(printf '%s' "$s" | grep -o '"authMethod": *"[A-Za-z0-9._-]*"' | head -n 1 | sed 's/.*: *"//; s/"$//')"`,
        'fi',
        // setup tokens (decision 0021): each one's name and whether Claude logs in with it. The value goes into
        // claude's environment only; nothing of it is printed. `ls` and not a glob: zsh fails a glob that matches nothing.
        `if [ -d "$HOME"/${REMOTE_CLAUDE_TOKEN_DIR} ]; then`,
        `  ls -1 "$HOME"/${REMOTE_CLAUDE_TOKEN_DIR} 2>/dev/null | grep '^token-' | head -n ${CHECK_MAX_TOKENS} | while IFS= read -r b; do`,
        '    n=${b#token-}',
        `    case "$n" in ''|*[!A-Za-z0-9_-]*) continue ;; esac`,
        `    f="$HOME"/${REMOTE_CLAUDE_TOKEN_DIR}/"$b"`,
        '    [ -f "$f" ] || continue',
        '    l=',
        `    command -v claude >/dev/null 2>&1 && l=$(CLAUDE_CODE_OAUTH_TOKEN="$(cat "$f")" claude auth status --json 2>/dev/null | grep -o '"loggedIn": *[a-z]*' | head -n 1 | sed 's/.*: *//')`,
        `    printf 'token.%s=%s\\n' "$n" "$l"`,
        '  done',
        'fi',
        'exit 0'
    ].join('\n')
}

/** What ssh is asked to run: the host user's login shell, given the check script (as a session's launcher does). */
export function remoteHostCheckCommand(productName?: string): string {
    return `exec "$SHELL" -lc ${shQuote(remoteHostCheckScript(productName))}`
}

/** Printable ASCII only, one line, short — a host's output is not trusted. */
function cleanValue(value: string): string {
    return value.replace(/[^\x20-\x7e]/g, '').trim().slice(0, MAX_VALUE)
}

/** Reads the host's answer (stdout) into the result's fields. In one that broke off, a line that is missing says nothing. Exported for the unit tests. */
export function parseRemoteHostCheck(stdout: string, brokeOff = false): Omit<RemoteHostCheckResult, 'connected' | 'tookMs' | 'error'> | null {
    const lines = stdout.split(/\r?\n/)
    const start = lines.findIndex((line) => line.trim() === CHECK_SENTINEL)
    if (start < 0) return null
    const values = new Map<string, string>()
    for (const line of lines.slice(start + 1)) {
        const match = /^(tmux|claude|codex|claudeLogin|claudeAuth|cliManager|cliManagerSessions)=(.*)$/.exec(line.trim())
        if (match && !values.has(match[1])) values.set(match[1], cleanValue(match[2]))
    }
    const program = (key: string): string | null | undefined => {
        const value = values.get(key)
        if (value === undefined) return undefined
        return value === '-' || value === '' ? null : value
    }
    const tokens: { name: string; loggedIn: boolean | null }[] = []
    for (const line of lines.slice(start + 1)) {
        // names are checked again here: a host's output is not trusted
        const match = /^token\.([^=]+)=(.*)$/.exec(line.trim())
        if (!match || !isValidClaudeAccountName(match[1]) || tokens.some((token) => token.name === match[1])) continue
        tokens.push({ name: match[1], loggedIn: match[2] === 'true' ? true : match[2] === 'false' ? false : null })
        if (tokens.length >= CHECK_MAX_TOKENS) break
    }
    const probed = values.get('cliManagerSessions')
    // the app there speaks a newer protocol than the daemon it left running
    const sessions = probed === 'protocol' ? 'daemon-too-old' : probed
    const login = values.get('claudeLogin')
    const auth = values.get('claudeAuth')
    return {
        ...(values.has('cliManager') ? { cliManager: program('cliManager') } : {}),
        ...(values.has('cliManager') && program('cliManager') && !(brokeOff && probed === undefined)
            ? { cliManagerSessions: sessions && CLI_MANAGER_SESSIONS.has(sessions) ? (sessions as CliManagerSessions) : 'unknown' }
            : {}),
        tmux: program('tmux'),
        claude: program('claude'),
        codex: program('codex'),
        claudeLogin: login === 'true' ? 'logged-in' : login === 'false' ? 'logged-out' : 'unknown',
        ...(auth && /^[A-Za-z0-9._-]+$/.test(auth) ? { claudeAuthMethod: auth } : {}),
        ...(tokens.length ? { claudeTokens: tokens } : {})
    }
}

/** SIGTERM to a Check's process group, then SIGKILL to whatever is left a moment later. */
function endGroup(pid: number | undefined): void {
    if (!pid) return
    const signal = (name: NodeJS.Signals): void => {
        try { process.kill(-pid, name) } catch { /* already gone */ }
    }
    signal('SIGTERM')
    setTimeout(() => signal('SIGKILL'), GROUP_KILL_GRACE_MS).unref()
}

/** How long a timed-out Check's process group has after SIGTERM before SIGKILL. */
const GROUP_KILL_GRACE_MS = 2_000

export interface RemoteHostCheckOptions {
    sshBinary?: string
    timeoutMs?: number
    /** The app looked for on the host (tests: a fake one under the fake host's ~/Applications). */
    productName?: string
    /** An answer that broke off (out of time, or the connection dropped) gives what came, marked `incomplete`. Settings asks for this; the Control API's answer is a public contract and stays without it. */
    keepPartial?: boolean
}

/**
 * Settings' Check (and `/v1/hosts/:host/check`): one ssh, no password prompt (`BatchMode`), its own short
 * connect timeout. Runs only when asked; never part of listing.
 */
export function checkRemoteHost(destination: string, options: RemoteHostCheckOptions = {}): Promise<RemoteHostCheckResult> {
    const started = Date.now()
    if (!isValidRemoteHost(destination)) {
        return Promise.resolve({ connected: false, error: 'Not a valid ssh destination.', tookMs: 0 })
    }
    return new Promise((resolve) => {
        let stdout = ''
        let stderr = ''
        let done = false
        const finish = (result: Omit<RemoteHostCheckResult, 'tookMs'>): void => {
            if (done) return
            done = true
            clearTimeout(timer)
            resolve({ ...result, tookMs: Date.now() - started })
        }
        /** False when the host's shell had not begun to answer. An answer that broke off is read up to its last whole line. */
        const finishWithAnswer = (incomplete: boolean): boolean => {
            const parsed = parseRemoteHostCheck(incomplete ? stdout.slice(0, stdout.lastIndexOf('\n') + 1) : stdout, incomplete)
            if (parsed) finish({ connected: true, ...(incomplete ? { incomplete } : {}), ...parsed })
            return parsed !== null
        }
        const child = spawn(options.sshBinary ?? 'ssh', [
            ...groupSshArgs(destination),
            '-o', 'BatchMode=yes',
            '-o', `ConnectTimeout=${CHECK_CONNECT_TIMEOUT_SECONDS}`,
            destination,
            remoteHostCheckCommand(options.productName)
        ], {
            stdio: ['ignore', 'pipe', 'pipe'],
            // its own process group: on a timeout the whole group ends — ssh and what it started (a ProxyCommand
            // helper outlived a SIGTERM to ssh alone, independent review 2026-12-03)
            detached: true
        })
        const timer = setTimeout(() => {
            endGroup(child.pid)
            if (!(options.keepPartial && finishWithAnswer(true))) finish({ connected: false, error: `No answer within ${Math.round((options.timeoutMs ?? CHECK_TIMEOUT_MS) / 1000)} s.` })
        }, options.timeoutMs ?? CHECK_TIMEOUT_MS)
        child.stdout.on('data', (chunk: Buffer) => { if (stdout.length < 64_000) stdout += chunk.toString('utf8') })
        child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString('utf8') })
        child.on('error', (error) => finish({ connected: false, error: `Could not run ssh: ${cleanValue(error.message)}` }))
        child.on('close', (code) => {
            // the script itself always ends with 0
            if (finishWithAnswer(options.keepPartial === true && code !== 0)) return
            const last = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop()
            const reason = last ? cleanValue(maskSshLine(last)) : code === 255 ? 'ssh could not connect.' : `The host's shell did not run the check (exit ${code ?? 'signal'}).`
            finish({ connected: false, error: reason })
        })
    })
}
