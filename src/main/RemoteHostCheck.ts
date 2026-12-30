import { groupSshArgs } from './group/groupFiles'
import { spawn } from 'child_process'
import type { CliManagerSessions, RemoteHostCheckResult } from '../shared/remoteHosts'
import { classifySshFailure, SSH_FAILURE_MESSAGE, REMOTE_CLAUDE_TOKEN_DIR, isValidClaudeAccountName, isValidRemoteHost, shQuote } from '../shared/remoteSession'
import { bridgeExecShell, locateAppShell, maskSshLine } from './ptyDaemon/remoteTransport'

/** ssh gives up on a host that does not answer within this (only for the Check — never the launcher, decision 0018). */
export const CHECK_CONNECT_TIMEOUT_SECONDS = 10
/** The whole Check, the host's login profile and `claude auth status` included. */
export const CHECK_TIMEOUT_MS = 25_000
/** Give ssh time to report the macOS TCP connect timeout (about 75 seconds) on a silent host. */
const SESSION_PROBE_TIMEOUT_MS = 90_000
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
        'if [ "$(uname -s 2>/dev/null)" = Linux ]; then',
        "  echo 'system=Linux'",
        '  if [ "$(id -u)" = 0 ]; then echo root=yes; fi',
        "  sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | head -n 1 | sed 's/^/distribution=/'",
        '  printf "cores=%s\\n" "$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null)"',
        "  awk '/^MemTotal:/ {print \"memoryKiB=\" $2; exit}' /proc/meminfo 2>/dev/null",
        "  LC_ALL=C df -Pk \"$HOME\" 2>/dev/null | awk 'NR==2 {print \"freeDiskKiB=\" $4}'",
        "  for pm in apt-get dnf yum apk pacman zypper; do",
        '    if command -v "$pm" >/dev/null 2>&1; then echo "packageManager=$pm"; break; fi',
        '  done',
        version('git', 'git', '--version'),
        'fi',
        // CLI Manager there (decision 0024): its version, and what a session from this Mac would get from its daemon —
        // the bridge's own probe, in a subshell so its `exec` ends only that
        locateAppShell(productName),
        'if [ -d "$A" ]; then',
        `  v=$(plutil -extract CFBundleShortVersionString raw -o - "$A/Contents/Info.plist" 2>/dev/null) || v=`,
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

const PACKAGE_INSTALL = new Map([
    ['apt-get', 'apt-get install'], ['dnf', 'dnf install'], ['yum', 'yum install'],
    ['apk', 'apk add'], ['pacman', 'pacman -S'], ['zypper', 'zypper install']
])

function linuxCheck(values: Map<string, string>): Pick<RemoteHostCheckResult, 'system' | 'installCommands' | 'git'> {
    if (values.get('system') !== 'Linux') return {}
    const count = (key: string, scale = 1): number | undefined => {
        const raw = values.get(key)
        if (!raw || !/^\d+$/.test(raw)) return undefined
        const value = Number(raw) * scale
        return Number.isSafeInteger(value) ? value : undefined
    }
    const system = {
        os: 'Linux' as const,
        name: values.get('distribution')?.replace(/^"|"$/g, '') || 'Linux',
        cores: count('cores') || undefined,
        memoryBytes: count('memoryKiB', 1024) || undefined,
        freeDiskBytes: count('freeDiskKiB', 1024)
    }
    const manager = PACKAGE_INSTALL.get(values.get('packageManager') ?? '')
    const install = manager && (values.get('root') === 'yes' ? manager : 'sudo ' + manager)
    const commands: RemoteHostCheckResult['installCommands'] = {}
    if (install && values.get('git') === '-') commands.git = install + ' git'
    if (install && values.get('tmux') === '-') commands.tmux = install + ' tmux'
    if (values.get('claude') === '-') commands.claude = 'curl -fsSL https://claude.ai/install.sh | bash'
    if (values.get('codex') === '-') commands.codex = 'curl -fsSL https://chatgpt.com/codex/install.sh | sh'
    const git = values.get('git')
    return { system, git: git === '-' ? null : git || undefined, ...(Object.keys(commands).length ? { installCommands: commands } : {}) }
}

/** Reads the host's answer (stdout) into the result's fields. In one that broke off, a line that is missing says nothing. Exported for the unit tests. */
export function parseRemoteHostCheck(stdout: string, brokeOff = false): Omit<RemoteHostCheckResult, 'connected' | 'tookMs' | 'error'> | null {
    const lines = stdout.split(/\r?\n/)
    const start = lines.findIndex((line) => line.trim() === CHECK_SENTINEL)
    if (start < 0) return null
    const values = new Map<string, string>()
    for (const line of lines.slice(start + 1)) {
        const match = /^(system|root|distribution|cores|memoryKiB|freeDiskKiB|packageManager|git|tmux|claude|codex|claudeLogin|claudeAuth|cliManager|cliManagerSessions)=(.*)$/.exec(line.trim())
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
        ...linuxCheck(values),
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
}

/**
 * Settings' Check (and `/v1/hosts/:host/check`): one ssh, no password prompt (`BatchMode`), its own short
 * connect timeout. Runs only when asked; never part of listing. An answer that broke off (out of time, or the connection
 * dropped) gives what came, marked `incomplete`.
 */
export function checkRemoteHost(destination: string, options: RemoteHostCheckOptions = {}): Promise<RemoteHostCheckResult> {
    return runCheck(destination, options, remoteHostCheckCommand(options.productName))
}

/** Diagnose a failed launcher without running the inventory, login or token checks on the host. */
export async function probeSshFailure(destination: string, sshBinary: string, signal?: AbortSignal): Promise<RemoteHostCheckResult['reason']> {
    return (await runCheck(destination, { sshBinary, timeoutMs: SESSION_PROBE_TIMEOUT_MS }, 'true', signal)).reason
}

function runCheck(destination: string, options: RemoteHostCheckOptions, command: string, signal?: AbortSignal): Promise<RemoteHostCheckResult> {
    const probe = command === 'true'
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
            signal?.removeEventListener('abort', cancel)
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
            // A session can use a slow jump host. Only Settings' Check sets its own connect timeout.
            ...(probe ? [] : ['-o', `ConnectTimeout=${CHECK_CONNECT_TIMEOUT_SECONDS}`]),
            destination,
            command
        ], {
            stdio: ['ignore', 'pipe', 'pipe'],
            // its own process group: on a timeout the whole group ends — ssh and what it started (a ProxyCommand
            // helper outlived a SIGTERM to ssh alone, independent review 2026-12-03)
            detached: true
        })
        const cancel = (): void => {
            endGroup(child.pid)
            finish({ connected: false })
        }
        signal?.addEventListener('abort', cancel, { once: true })
        const timer = setTimeout(() => {
            endGroup(child.pid)
            if (!finishWithAnswer(true)) finish({ connected: false, error: `No answer within ${Math.round((options.timeoutMs ?? CHECK_TIMEOUT_MS) / 1000)} s.` })
        }, options.timeoutMs ?? CHECK_TIMEOUT_MS)
        if (probe) timer.unref()
        child.stdout.on('data', (chunk: Buffer) => { if (stdout.length < 64_000) stdout += chunk.toString('utf8') })
        child.stderr.on('data', (chunk: Buffer) => { if (stderr.length < 64_000) stderr += chunk.toString('utf8') })
        child.on('error', (error) => finish({ connected: false, error: `Could not run ssh: ${cleanValue(error.message)}` }))
        child.on('close', (code) => {
            if (done) return
            if (probe && code === 0) return finish({ connected: true })
            // the script itself always ends with 0
            if (finishWithAnswer(code !== 0)) return
            const failure = code === 255 ? classifySshFailure(stderr) : undefined
            if (failure) return finish({ connected: false, reason: failure, error: SSH_FAILURE_MESSAGE[failure] })
            const last = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop()
            const reason = last ? cleanValue(maskSshLine(last)) : code === 255 ? 'ssh could not connect.' : `The host's shell did not run the check (exit ${code ?? 'signal'}).`
            finish({ connected: false, error: reason })
        })
    })
}
