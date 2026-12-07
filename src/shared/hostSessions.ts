import { REMOTE_TMUX_SOCKET, hostSessionLabelPath, isValidRemoteSessionId, isValidTmuxName, shQuote } from './remoteSession'

/**
 * Sessions another Mac started on this one (decision 0024). The remote launcher (0018) leaves a small label on the
 * host; a host that runs CLI Manager itself adopts those tmux sessions as local sessions, so its phone server and
 * Control API keep reaching them when the other Mac is off. Pure parts — no fs, no exec — so they are tested as tables.
 */

/** The folder under CLIMANAGER_HOME (default `~/.climanager`) the labels go in, on the host. */
export const HOST_SESSIONS_DIR = 'host-sessions'

/** Bump when a label changes shape; an unknown version is read as «no label» (the tmux name is shown). */
export const HOST_SESSION_LABEL_VERSION = 1

/** The session folder adopted sessions go in, on the host's sidebar. */
export const HOST_SESSIONS_FOLDER_NAME = 'From other Macs'

/** How often the host's app looks at its tmux sessions while the switch is on. */
export const HOST_SESSIONS_POLL_MS = 10_000

const MAX_LABEL_NAME = 120
const MAX_LABEL_TEXT = 500

/** What the launcher writes about one remote session — names only, never a token or a transcript. */
export interface HostSessionLabel {
    v: number
    sessionId: string
    name: string
    /** the Mac that started it, as that Mac calls itself */
    from: string
    cwd?: string
    command?: string
    /** epoch ms of the (re)connect that wrote it */
    at: number
}

/** What a session adopted on the host remembers (`TerminalSession.hostTmux`). */
export interface HostTmuxRef {
    /** the tmux session on this Mac's `climanager` socket */
    name: string
    /** the Mac that started it, when its label said */
    from?: string
}

/** `config.json` `hostSessions` — the switch and the tmux sessions a person ended here by hand. */
export interface HostSessionsSettings {
    enabled: boolean
    dismissed: string[]
}

export function readHostSessionsSettings(value: unknown): HostSessionsSettings {
    const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const dismissed = Array.isArray(raw.dismissed) ? raw.dismissed.filter(isValidTmuxName) : []
    return { enabled: raw.enabled === true, dismissed: [...new Set(dismissed)] }
}

function oneLine(value: string, max: number): string {
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max)
}

/** The Mac's own name for the label: the hostname without `.local`. */
export function macLabelName(hostname: string): string {
    return oneLine(hostname.replace(/\.local$/i, ''), 64) || 'Mac'
}

/**
 * Shell lines (the host's login shell, inside the launcher's inner script) that write the label for a session.
 * The JSON is made here and passed as one quoted word, so a name with quotes, `$( )` or Korean reaches the file as is.
 */
export function hostSessionLabelLines(sessionId: string, label: Omit<HostSessionLabel, 'v' | 'sessionId' | 'at'>, at: number): string[] {
    if (!isValidRemoteSessionId(sessionId)) return []
    const body: HostSessionLabel = {
        v: HOST_SESSION_LABEL_VERSION,
        sessionId,
        name: oneLine(label.name, MAX_LABEL_NAME) || 'Session',
        from: oneLine(label.from, 64) || 'Mac',
        ...(label.cwd ? { cwd: oneLine(label.cwd, MAX_LABEL_TEXT) } : {}),
        ...(label.command ? { command: oneLine(label.command, MAX_LABEL_TEXT) } : {}),
        at
    }
    const file = hostSessionLabelPath(sessionId)
    const dir = file.slice(0, file.lastIndexOf('/'))
    // a subshell: umask and a failed write stay inside it, and never stop the session from starting
    return [`( umask 077; mkdir -p ${dir} && printf '%s\\n' ${shQuote(JSON.stringify(body))} > ${file} ) 2>/dev/null || true`]
}

/** A label file's text, or null when it is not one we wrote (another version, a hand edit, a half write). */
export function parseHostSessionLabel(text: string): HostSessionLabel | null {
    let raw: unknown
    try {
        raw = JSON.parse(text)
    } catch {
        return null
    }
    if (!raw || typeof raw !== 'object') return null
    const value = raw as Record<string, unknown>
    if (value.v !== HOST_SESSION_LABEL_VERSION) return null
    if (typeof value.sessionId !== 'string' || !isValidRemoteSessionId(value.sessionId)) return null
    if (typeof value.name !== 'string' || typeof value.from !== 'string') return null
    return {
        v: HOST_SESSION_LABEL_VERSION,
        sessionId: value.sessionId,
        name: oneLine(value.name, MAX_LABEL_NAME) || 'Session',
        from: oneLine(value.from, 64) || 'Mac',
        ...(typeof value.cwd === 'string' && value.cwd ? { cwd: oneLine(value.cwd, MAX_LABEL_TEXT) } : {}),
        ...(typeof value.command === 'string' && value.command ? { command: oneLine(value.command, MAX_LABEL_TEXT) } : {}),
        at: typeof value.at === 'number' && Number.isFinite(value.at) ? value.at : 0
    }
}

/** The format `listHostTmux` asks tmux for: name · clients attached · created (epoch s). */
export const HOST_TMUX_LIST_FORMAT = '#{session_name}\t#{session_attached}\t#{session_created}'

export interface HostTmuxSession {
    name: string
    attached: number
    created: number
}

/** `tmux -L climanager ls -F <format>` output → our sessions (`clim-…`) with plain names; anything else is left out. */
export function parseHostTmuxList(text: string): HostTmuxSession[] {
    const sessions: HostTmuxSession[] = []
    for (const line of text.split('\n')) {
        const [name, attached, created] = line.split('\t')
        if (!isValidTmuxName(name) || !name.startsWith('clim-')) continue
        sessions.push({ name, attached: Number(attached) || 0, created: Number(created) || 0 })
    }
    return sessions
}

/** What the host's shell types to show an adopted session: never resizes it while the other Mac is attached. */
export function hostAttachCommand(name: string, tmux = 'tmux'): string {
    if (!isValidTmuxName(name)) throw new Error('Not a valid tmux session name')
    const binary = tmux === 'tmux' ? 'tmux' : shQuote(tmux)
    return `exec ${binary} -L ${REMOTE_TMUX_SOCKET} attach-session -f ignore-size -t ${shQuote(`=${name}`)}`
}

export interface HostSessionsPlanInput {
    /** our tmux sessions running on this Mac */
    live: HostTmuxSession[]
    /** labels found, by tmux name */
    labels: Map<string, HostSessionLabel>
    /** sessions this app already adopted: session id → tmux name */
    adopted: Map<string, string>
    /** tmux names a person ended here by hand */
    dismissed: string[]
    /** tmux names this app's own remote sessions use on *this* Mac (a session opened to itself) — never adopted */
    own: Set<string>
}

export interface HostSessionsPlan {
    adopt: { name: string; label: HostSessionLabel | null }[]
    /** adopted sessions whose tmux session is gone */
    drop: string[]
    /** dismissed names whose tmux session is gone — forget them */
    forget: string[]
}

/** What to adopt, what to close and which dismissals to forget, from one look at tmux. */
export function planHostSessions(input: HostSessionsPlanInput): HostSessionsPlan {
    const liveNames = new Set(input.live.map((session) => session.name))
    const adoptedNames = new Set(input.adopted.values())
    const dismissed = new Set(input.dismissed)
    const adopt = input.live
        .filter((session) => !adoptedNames.has(session.name) && !dismissed.has(session.name) && !input.own.has(session.name))
        .sort((a, b) => a.created - b.created || a.name.localeCompare(b.name))
        .map((session) => ({ name: session.name, label: input.labels.get(session.name) ?? null }))
    const drop = [...input.adopted].filter(([, name]) => !liveNames.has(name)).map(([id]) => id)
    const forget = input.dismissed.filter((name) => !liveNames.has(name))
    return { adopt, drop, forget }
}

/** The adopted session's name in the sidebar: the label's name, or the tmux name when there is none. */
export function adoptedSessionName(name: string, label: HostSessionLabel | null): string {
    return label ? label.name : name
}
