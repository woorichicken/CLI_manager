import { groupSshArgs, sshControlPath } from './group/groupFiles'
import { endSsh } from './endSsh'
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync } from 'fs'
import type { ChatCommand } from '../shared/conversation'
import { cutText } from '../shared/cutText'
import { isValidRemoteHost, remoteHostLabel, shQuote } from '../shared/remoteSession'
import { descriptionOf, frontmatterFields, isUserInvocable } from './chatCommands'
import { maskSecretLines } from './maskSecrets'
import { FIND_PYTHON, remoteCodexSkillsProbe } from './remoteCodexSkillsProbe'

/**
 * A remote session's `/` menu (decision 0018, 2026-12-04): the skills and command files on the host,
 * read there the way this Mac reads its own (chatCommands.ts) — `<config>/skills/<name>/SKILL.md` one
 * level down, `<config>/commands/**.md` three levels down as `a:b:c`, only regular files (a broken link
 * or a FIFO is skipped), only the first 16 KB of each, `user-invocable: false` left out. The host sends
 * each file's frontmatter and the body's first line, not the whole head: one ssh over the kept
 * connection (RemoteTranscripts' ControlPath), once per host when the menu first opens, kept 10 minutes.
 *
 * A Codex session's `$` skills come another way: remoteCodexSkillsProbe finds them with the host's Python and sends their
 * heads, which are read here. Without a Python there is no Codex conversation to list for either (RemoteTranscripts).
 *
 * Host text is not trusted: names with spaces or control characters are dropped, descriptions are
 * stripped to printable text, cut short, and pass the feedback masks (keys, the host's and this Mac's
 * home folders). When the host does not answer, the menu keeps the agent's own commands and says so.
 */

/** A host's list is asked for again after this. */
export const REMOTE_COMMANDS_CACHE_MS = 10 * 60_000
/** After a failure (offline, timeout): try again on the next menu after this, not every keystroke. */
export const REMOTE_COMMANDS_RETRY_MS = 30_000
/**
 * The menu waits this long for the host. The macmini (12-04): 1.5 s over the kept connection the Chat's sync
 * holds open, 5.7 s on a cold one — its login shell alone takes 4 s.
 */
export const REMOTE_COMMANDS_TIMEOUT_MS = 15_000
/** Same as this Mac's lister: a SKILL.md or command file is read up to here. */
const HEAD_BYTES = 16 * 1024
/** What the host sends of one file (frontmatter + first body line). */
const FRAME_BYTES = 8 * 1024
/** Folders looked into on the host, as on this Mac (chatCommands MAX_FOLDERS). */
const MAX_FOLDERS = 600
/** The whole answer: 600 frames of 8 KB plus headers. A longer answer is not this script's. */
const MAX_ANSWER_BYTES = MAX_FOLDERS * (FRAME_BYTES + 256) * 2
const MAX_NAME = 100
const MAX_DESCRIPTION = 300
const ROLLOUT_CWD_HEAD_BYTES = 256 * 1024
/** Where the look for Codex skills on a host ends. `seconds` leaves room for a slow login shell inside REMOTE_COMMANDS_TIMEOUT_MS. */
export const CODEX_SKILL_LIMITS = { depth: 6, entries: 5_000, skills: 2_000, head: HEAD_BYTES, bytes: 4 * 1024 * 1024, seconds: 6 }
/** A name the composer will type after `/`: no space, no control character, nothing a shell or tmux reads as more. */
const NAME = /^[^\s\x00-\x1f\x7f]{1,100}$/

export interface RemoteCommandsOptions {
    /** OpenCode when absent; no options at all: Claude */
    agent?: 'codex'
    cwd?: string
    /** Codex: the session's own, when known (RemoteTranscripts.codexHomeOf); else the login shell's */
    codexHome?: string
}

/** A folder as a host's own log names it; anything else is not passed on to a shell there. */
export function hostFolder(cwd: unknown): string | undefined {
    if (typeof cwd !== 'string' || cwd.includes('\0')) return undefined
    return cwd.startsWith('/') || cwd === '~' || cwd.startsWith('~/') ? cwd : undefined
}

export function codexRolloutCwd(file: string): string | undefined {
    let fd: number | null = null
    try {
        fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0))
        if (!fstatSync(fd).isFile()) return undefined
        const buffer = Buffer.alloc(ROLLOUT_CWD_HEAD_BYTES)
        let length = 0
        while (length < buffer.length) {
            const read = readSync(fd, buffer, length, buffer.length - length, null)
            if (read <= 0) break
            length += read
            if (buffer.subarray(0, length).includes(0x0a)) break
        }
        if (length === 0) return undefined
        const nl = buffer.subarray(0, length).indexOf(0x0a)
        const head = buffer.subarray(0, nl === -1 ? length : nl).toString('utf8')
        let cwd: unknown
        try {
            const parsed = JSON.parse(head) as { type?: unknown; payload?: { cwd?: unknown } }
            if (parsed?.type !== 'session_meta') return undefined
            cwd = parsed.payload?.cwd
        } catch {
            if (!/"type"\s*:\s*"session_meta"/.test(head)) return undefined
            const match = /"cwd"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head)
            if (!match) return undefined
            cwd = JSON.parse(`"${match[1]}"`)
        }
        return hostFolder(cwd)
    } catch {
        return undefined
    } finally {
        if (fd !== null) closeSync(fd)
    }
}

export interface RemoteCommandsResult {
    /** the host's skills, then its command files (no built-ins: the caller has those) */
    commands: ChatCommand[]
    /** set when the host's list, or part of it, could not be read — the menu shows it as one line */
    unavailable?: string
}

/**
 * One awk for every file (a process per file took 6 s for 300 files on the macmini, 12-04): each input line is
 * `kind<TAB>name<TAB>path`; the file's first HEAD_BYTES are read, and its frontmatter block and the body's first
 * non-empty line are framed. LC_ALL=C makes length() count bytes, as the frame header says.
 */
const FRAME_AWK = [
    'BEGIN { FS = "\\t" }',
    '{',
    '  kind = $1; name = $2; path = $3; out = ""; used = 0; state = 0; n = 0',
    '  while ((getline line < path) > 0) {',
    `    if (used >= ${HEAD_BYTES}) break`,
    `    if (used + length(line) + 1 > ${HEAD_BYTES}) line = substr(line, 1, ${HEAD_BYTES} - used)`,
    '    used += length(line) + 1; n++',
    '    if (n == 1 && line ~ /^---\\r?$/) { state = 1; out = out line "\\n"; continue }',
    '    if (state == 1) { out = out line "\\n"; if (line ~ /^---/) state = 2; continue }',
    '    if (line ~ /[^ \\t\\r]/) { out = out line "\\n"; break }',
    '  }',
    '  close(path)',
    `  if (length(out) > ${FRAME_BYTES}) out = substr(out, 1, ${FRAME_BYTES})`,
    '  printf "@@ %s %d %s\\n%s", kind, length(out), name, out',
    '}'
].join('\n')

/**
 * The host's script (POSIX sh, macOS and Linux, run by /bin/sh under the login shell): a sentinel line,
 * the host's home (`H <home>`), then a frame per file — `@@ S|C <bytes> <name>` and exactly that many bytes.
 * The shell only finds the files (tests, no reads); FRAME_AWK reads them.
 */
export function remoteCommandsScript(sentinel: string, openCode?: RemoteCommandsOptions): string {
    return [
        `printf '%s\\n' ${shQuote(sentinel)}`,
        'printf \'H %s\\n\' "$HOME"',
        'd=${CLAUDE_CONFIG_DIR:-$HOME/.claude}',
        'tab=$(printf \'\\t\')',
        'folders=0',
        'list() {',
        // a name or path with a tab or a newline would break the line: no command name has one
        '  case "$2$3" in *"$tab"*|*"',
        '"*) return ;; esac',
        '  printf \'%s\\t%s\\t%s\\n\' "$1" "$2" "$3"',
        '}',
        'files() {',
        // skills: one level, a folder (a link to one counts) holding a regular SKILL.md; dot folders and `synced` are not skills
        '  for s in "$d"/skills/*; do',
        '    [ -d "$s" ] || continue',
        `    folders=$((folders + 1)); [ "$folders" -gt ${MAX_FOLDERS} ] && break`,
        '    b=${s##*/}',
        '    [ "$(printf \'%s\' "$b" | tr \'A-Z\' \'a-z\')" = synced ] && continue',
        '    [ -f "$s/SKILL.md" ] && list S "$b" "$s/SKILL.md"',
        '  done',
        ...(openCode ? [] : ['  [ -d "$d/commands" ] && cmds "$d/commands" "" 0']),
        '  return 0',
        '}',
        // command files: `a/b.md` is `a:b`, three folder levels at most; a subshell per folder keeps its variables
        'cmds() {',
        '  for e in "$1"/*; do',
        '    b=${e##*/}',
        '    case "$b" in',
        '      *.md) if [ ! -d "$e" ]; then [ -f "$e" ] && list C "$2${b%.md}" "$e"; continue; fi ;;',
        '    esac',
        `    [ "$3" -lt 3 ] && [ -d "$e" ] && ( cmds "$e" "$2$b${openCode ? '/' : ':'}" $(($3 + 1)) )`,
        '  done',
        '  return 0',
        '}',
        ...(openCode ? [
            'commands() {',
            '  for folder in "$1/command" "$1/commands"; do [ ! -d "$folder" ] || cmds "$folder" "" 0; done',
            '}',
            'roots() {',
            `  project=${shQuote(openCode.cwd ?? '')}`,
            '  case "$project" in "~/"*) project="$HOME/${project#??}" ;; esac',
            // As in ancestorsToRepoRoot, stop at the closest repository. Outside one use only the current folder.
            '  case "$project" in /*)',
            '    base="$project"; depth=0',
            '    while [ ! -e "$base/.git" ] && [ "$base" != "$HOME" ] && [ "$base" != "/" ] && [ "$depth" -lt 19 ]; do',
            '      base=${base%/*}; base=${base:-/}; depth=$((depth + 1))',
            '    done',
            '    [ -e "$base/.git" ] || base="$project"',
            '    while :; do',
            '      commands "$project/.opencode"',
            '      for d in "$project/.opencode" "$project/.agents" "$project/.claude"; do files; done',
            '      [ "$project" != "$base" ] || break',
            '      project=${project%/*}; project=${project:-/}',
            '    done ;;',
            '  esac',
            '  config="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"',
            '  commands "$config"',
            '  [ "$project" = "$HOME" ] || commands "$HOME/.opencode"',
            '  for d in "$config" "$HOME/.opencode" "$HOME/.agents" "$HOME/.claude"; do files; done',
            '}'
        ] : []),
        `${openCode ? 'roots' : 'files'} | LC_ALL=C awk ${shQuote(FRAME_AWK)}`,
        'exit 0'
    ].join('\n')
}

/** What ssh runs: the login shell (its CLAUDE_CONFIG_DIR, its PATH), handing the script to /bin/sh. */
export function remoteCommandsCommand(script: string): string {
    return `exec "$SHELL" -lc ${shQuote(`exec /bin/sh -c ${shQuote(script)}`)}`
}

/** One line of printable text, masked, short. */
function cleanDescription(text: string, homes: string[]): string {
    let line = text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
    for (const home of homes) {
        if (home.length > 1) line = maskSecretLines([line], { homeDir: home, joinLines: false }).lines[0] ?? ''
    }
    line = maskSecretLines([line], { joinLines: false }).lines[0] ?? ''
    return line.length > MAX_DESCRIPTION ? `${cutText(line, MAX_DESCRIPTION - 1)}…` : line
}

/**
 * Reads the host's answer. What precedes the sentinel is the login profile's; a frame cut short ends
 * the list there. `macHome` is masked too: a host skill's text may name this Mac's folder.
 */
export function parseRemoteCommands(output: Buffer, sentinel: string, macHome?: string, openCode = false): ChatCommand[] | null {
    const marker = Buffer.from(`${sentinel}\n`)
    const start = output.indexOf(marker)
    if (start < 0) return null
    let at = start + marker.length
    const homes: string[] = macHome ? [macHome] : []
    const skills: ChatCommand[] = []
    const commands: ChatCommand[] = []
    const seen = new Set<string>()
    while (at < output.length) {
        const newline = output.indexOf(0x0a, at)
        if (newline < 0) break
        const line = output.subarray(at, newline).toString('utf8')
        const home = /^H (.+)$/.exec(line)
        if (home) {
            if (home[1].startsWith('/')) homes.unshift(home[1])
            at = newline + 1
            continue
        }
        const header = /^@@ ([SC]) (\d+) (.+)$/.exec(line)
        if (!header) break
        const count = Number(header[2])
        const end = newline + 1 + count
        if (count > FRAME_BYTES || end > output.length) break
        at = end
        const fields = frontmatterFields(output.subarray(newline + 1, end).toString('utf8'))
        if (!isUserInvocable(fields)) continue
        // a skill is called by its frontmatter name when it has one (as on this Mac); a command by its path
        const name = (header[1] === 'S' ? fields.name || header[3] : header[3]).trim()
        const key = openCode ? header[1] + name : name
        if (!NAME.test(name) || name.length > MAX_NAME || seen.has(key)) continue
        seen.add(key)
        const entry: ChatCommand = { name, description: cleanDescription(descriptionOf(fields), homes), source: header[1] === 'S' ? 'skill' : 'command' }
        if (openCode && header[1] === 'S') entry.trigger = '@'
        ;(header[1] === 'S' ? skills : commands).push(entry)
    }
    return [...skills, ...commands]
}

export function codexSkillsScript(sentinel: string, options: RemoteCommandsOptions, limits = CODEX_SKILL_LIMITS): string {
    const request = JSON.stringify([sentinel, options.cwd ?? '', options.codexHome ?? '', limits])
    return `${FIND_PYTHON}\n[ -n "$py" ] || exit 1\nexec "$py" -I -S -c ${shQuote(remoteCodexSkillsProbe)} ${shQuote(request)}`
}

/** Codex's own rules over the heads the host sent (chatCommands.ts): a description of its own, the first of a name. */
export function parseCodexSkills(output: Buffer, sentinel: string, macHome?: string): { commands: ChatCommand[]; whole: boolean } | null {
    const marker = `${sentinel}\n`
    const start = output.indexOf(marker)
    if (start < 0) return null
    let answer: [home: string, whole: boolean, skills: [folder: string, head: string][]]
    try {
        answer = JSON.parse(output.subarray(start + marker.length).toString('utf8'))
    } catch {
        return null
    }
    const [home, whole, skills] = answer
    const homes = [home, ...(macHome ? [macHome] : [])]
    const commands = new Map<string, ChatCommand>()
    for (const [folder, head] of skills) {
        const fields = frontmatterFields(head)
        const name = (fields.name || folder).trim()
        const description = isUserInvocable(fields) && cleanDescription(fields.description ?? '', homes)
        if (description && NAME.test(name) && !commands.has(name)) commands.set(name, { name, description, source: 'skill', trigger: '$' })
    }
    return { commands: [...commands.values()], whole }
}

export interface RemoteCommandsDeps {
    /** ssh program (tests: a fake one). */
    sshBinary?: string
    /** ssh's ControlPath folder — the one RemoteTranscripts keeps its connections in. */
    controlDir: string
    /** this Mac's home, masked in host text too */
    macHome?: string
    timeoutMs?: number
    now?: () => number
}

function cacheKey(host: string, options?: RemoteCommandsOptions): string {
    return options ? JSON.stringify([host, options.agent ?? 'opencode', options.cwd, options.codexHome]) : host
}

interface Entry {
    at: number
    result: RemoteCommandsResult
}

/** The host lists, one ssh per host at a time, kept 10 minutes (30 s after a failure). */
export class RemoteCommands {
    private readonly cache = new Map<string, Entry>()
    private readonly pending = new Map<string, Promise<RemoteCommandsResult>>()

    constructor(private readonly deps: RemoteCommandsDeps) {}

    /** The list already read for this host (fresh or not), without asking it. */
    peek(host: string, options?: RemoteCommandsOptions): ChatCommand[] {
        return this.cache.get(cacheKey(host, options))?.result.commands ?? []
    }

    static keyOf(host: string, options?: RemoteCommandsOptions): string {
        return createHash('sha256').update(cacheKey(host, options)).digest('hex')
    }

    /** The host's list: from the cache while it is fresh, else one ssh (shared by callers that ask at once). */
    forHost(host: string, options?: RemoteCommandsOptions): Promise<RemoteCommandsResult> {
        const key = cacheKey(host, options)
        const now = (this.deps.now ?? Date.now)()
        const hit = this.cache.get(key)
        if (hit && now - hit.at < (hit.result.unavailable ? REMOTE_COMMANDS_RETRY_MS : REMOTE_COMMANDS_CACHE_MS)) return Promise.resolve(hit.result)
        const running = this.pending.get(key)
        if (running) return running
        const asked = this.read(host, options).catch(() => RemoteCommands.unreadable(host)).then((result) => {
            this.cache.set(key, { at: (this.deps.now ?? Date.now)(), result })
            this.pending.delete(key)
            return result
        })
        this.pending.set(key, asked)
        return asked
    }

    /** A host that is not connected now: the menu says so, without an ssh. */
    static notConnected(host: string): RemoteCommandsResult {
        return { commands: [], unavailable: `Host skills unavailable: not connected to ${remoteHostLabel(host)}.` }
    }

    private static unreadable(host: string): RemoteCommandsResult {
        return { commands: [], unavailable: `Host skills unavailable: could not read them on ${remoteHostLabel(host)}.` }
    }

    private async read(host: string, options?: RemoteCommandsOptions): Promise<RemoteCommandsResult> {
        if (!isValidRemoteHost(host)) return { commands: [], unavailable: 'Host skills unavailable.' }
        const sentinel = `__CLIM_CMDS_${Math.random().toString(36).slice(2)}__`
        const codex = options?.agent === 'codex'
        const output = await this.run(host, codex ? codexSkillsScript(sentinel, options) : remoteCommandsScript(sentinel, options))
        if (output === 'timeout') return { commands: [], unavailable: `Host skills unavailable: ${remoteHostLabel(host)} did not answer.` }
        const skills = output && codex ? parseCodexSkills(output, sentinel, this.deps.macHome) : null
        if (skills && !skills.whole) return { commands: skills.commands, unavailable: `Some skills on ${remoteHostLabel(host)} could not be read.` }
        const commands = codex ? skills?.commands : output ? parseRemoteCommands(output, sentinel, this.deps.macHome, !!options) : null
        if (!commands) return RemoteCommands.unreadable(host)
        return { commands }
    }

    private run(host: string, script: string): Promise<Buffer | null | 'timeout'> {
        try {
            mkdirSync(this.deps.controlDir, { recursive: true, mode: 0o700 })
        } catch {
            return Promise.resolve(null)
        }
        return new Promise((resolve) => {
            const chunks: Buffer[] = []
            let size = 0
            let timedOut = false
            const child = spawn(this.deps.sshBinary ?? 'ssh', [
                ...groupSshArgs(host),
                '-o', 'BatchMode=yes',
                '-o', 'ConnectTimeout=5',
                '-o', 'ControlMaster=auto',
                '-o', `ControlPath=${sshControlPath(host, this.deps.controlDir)}`,
                '-o', 'ControlPersist=120',
                '-o', 'ServerAliveInterval=15',
                host,
                remoteCommandsCommand(script)
            ], { stdio: ['ignore', 'pipe', 'ignore'] })
            const timer = setTimeout(() => {
                timedOut = true
                endSsh(child)
            }, this.deps.timeoutMs ?? REMOTE_COMMANDS_TIMEOUT_MS)
            child.stdout.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > MAX_ANSWER_BYTES) endSsh(child)
                else chunks.push(chunk)
            })
            child.on('error', () => {
                clearTimeout(timer)
                resolve(null)
            })
            child.on('close', (code) => {
                clearTimeout(timer)
                resolve(timedOut ? 'timeout' : code === 0 ? Buffer.concat(chunks) : null)
            })
        })
    }
}
