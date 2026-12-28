import { isBotName } from './bots'
import { shQuote } from './remoteSession'
import { normalizeTag, parseSessionWorkRole, SESSION_WORK_ROLE_LABELS, type SessionWorkRole } from './sessionLabels'

/**
 * Text hooks (decision 0040): words the person or an agent set down once, added to a Claude Code conversation when the
 * session starts and again right after a compaction, where rules said earlier are lost.
 */
export type TextHookWhen = 'start' | 'compact'

export const TEXT_HOOK_WHENS: readonly TextHookWhen[] = ['start', 'compact']

/** Claude Code keeps only a preview of what a hook prints past about 10,000 characters (2.1.358: 8,000 whole, 12,000 cut). */
export const TEXT_HOOK_MAX_CHARACTERS = 8000
/**
 * All the hooks a session gets at once, headings included: one that does not fit is left out whole. Claude Code cuts from
 * 10,000 on (2.1.358); the line that names what was left out stands in what is free above this.
 */
export const TEXT_HOOK_SESSION_CHARACTERS = 9000
export const TEXT_HOOK_NAME_MAX = 60
export const TEXT_HOOKS_MAX = 50
const TEXT_HOOK_FILES_MAX = 10
const TARGET_LIST_MAX = 50

export const TEXT_HOOK_SCRIPT_NAME = 'climanager-text-hooks.sh'

/** The command in the person's settings. Quiet when the script is gone: the line outlives an app deleted with its folder. */
export function textHookCommand(script: string, when: TextHookWhen): string {
    return `[ ! -x ${shQuote(script)} ] || ${shQuote(script)} ${when}`
}

const OUR_COMMAND = /^\[ ! -x ('.+\/climanager-text-hooks\.sh') \] \|\| (.+) (?:start|compact)$/

/** Whether a command, as the conversation's record holds it, is the app's: one that only names the script is not. */
export function isTextHookCommand(command: string): boolean {
    const match = OUR_COMMAND.exec(command)
    return match !== null && match[1] === match[2]
}

export const TEXT_HOOKS_CHANNEL = 'text-hooks-changed'

export interface TextHookTarget {
    all?: true
    sessionIds?: string[]
    bots?: string[]
    tags?: string[]
    roles?: SessionWorkRole[]
}

export type TextHookMacs = 'local' | 'group' | string[]

export interface HookRequest {
    change: 'create' | 'update' | 'remove' | 'undo' | 'mute' | 'receive' | 'recover'
    id?: string
    ownerId?: string
    rev?: string
    input: Record<string, unknown>
}

export interface TextHookContent {
    macs?: TextHookMacs
    groupId?: string
    name: string
    enabled: boolean
    when: TextHookWhen[]
    target: TextHookTarget
    /** As written: `@~/notes.md` names a file, read each time the text is added. */
    text: string
}

export interface TextHookChange {
    macId?: string
    what: 'added' | 'changed' | 'removed' | 'undone'
    via: 'app' | 'api'
    /** The session or client that asked over the API. */
    by?: string
    at: number
}

export interface TextHook extends TextHookContent {
    rev?: string
    createdBy?: TextHookChange
    id: string
    createdAt: number
    change: TextHookChange
    /** What the last change replaced: Undo puts it back. */
    before?: TextHookContent
}

export interface TextHookFile {
    /** As written, without the `@`. */
    path: string
    characters?: number
    problem?: string
}

export interface TextHookView extends TextHook {
    ownerId?: string
    muted?: boolean
    delivery?: { id: string; status: 'Added' | 'Waiting' | 'Update needed' }[]
    offline?: boolean
    checkedAt?: number
    files: TextHookFile[]
    /** The words and the files together, as they would be added now. */
    characters: number
    /** It does not fit even alone: it is left out until it is shorter. */
    tooLong: boolean
    /** Open sessions it does not fit in now, after the hooks before it. */
    leftOut: number
    /** Sessions open now that it is for. */
    sessions: number
    added: { week: number; last?: { at: number; when: TextHookWhen; session?: string } }
    canUndo: boolean
}

export interface TextHooksState {
    recovery?: { token: string; count: number }
    group?: { id: string; me: string; macs: { id: string; name: string }[] }
    receiving?: boolean
    hooks: TextHookView[]
    /** Why nothing is added now although a hook is on. */
    problem?: string
}

/** Another Mac's hooks, as it answered just now. `unread`: how many of them this version cannot show. */
export type OtherMacTextHooksAnswer = { ok: true; hooks: TextHookView[]; unread: number; problem?: string } | { ok: false; message: string }

export interface TextHookSession {
    id: string
    name: string
    bot?: string
    tags?: string[]
    role?: SessionWorkRole
}

/** What the form and the API send: `for` is the target. */
export interface TextHookInput extends Partial<Omit<TextHookContent, 'target' | 'groupId'>> {
    for?: TextHookTarget
}

export type TextHookResult = { ok: true; id: string; hook?: TextHookView; scope?: { id: string; ownerId: string; rev?: string; macs: TextHookMacs } } | { ok: false; message: string; status?: number }

/** The line above a hook's words in the conversation: Chat finds the hook's name in it. */
export function textHookHeading(name: string): string {
    return `[CLI Manager hook «${name}»]`
}

const HEADING = /^\[CLI Manager hook «([^\n]+)»\]$/gm

export function textHookNamesIn(text: string): string[] {
    return [...text.matchAll(HEADING)].map((match) => match[1])
}

export type TextHookPart = { text: string } | { file: string }

/** `@~/…`, `@/…`, or `@"~/a b.md"`, at the start or after a space. Any other `@word` is only words. */
const FILE_MENTION = /(^|\s)@(?:"((?:~\/|\/)[^"\n]+)"|((?:~\/|\/)[^\s"]+))/g

export function textHookParts(text: string): TextHookPart[] {
    const parts: TextHookPart[] = []
    let from = 0
    for (const match of text.matchAll(FILE_MENTION)) {
        const at = match.index + match[1].length
        if (at > from) parts.push({ text: text.slice(from, at) })
        parts.push({ file: match[2] ?? match[3] })
        from = match.index + match[0].length
    }
    if (from < text.length) parts.push({ text: text.slice(from) })
    return parts
}

export function textHookFiles(text: string): string[] {
    return [...new Set(textHookParts(text).flatMap((part) => ('file' in part ? [part.file] : [])))]
}

/** What is typed after an `@`, as a path: words that are none are looked for in the home folder. */
export function typedFilePath(typed: string): string {
    return typed.startsWith('/') || typed.startsWith('~/') ? typed : `~/${typed.replace(/^~/, '')}`
}

const OPEN_QUOTE = /(?:^|\s)@"(?:~\/|\/)[^"\n]*$/m

/** Asked when a text is saved, never when saved hooks are read back: a check there would drop them. */
export function hasUnclosedFile(text: string): boolean {
    return OPEN_QUOTE.test(text)
}

export function mentionFile(path: string): string {
    return /\s/.test(path) ? `@"${path}"` : `@${path}`
}

export function textHookIsFor(target: TextHookTarget, session: TextHookSession): boolean {
    if (target.all || target.sessionIds?.includes(session.id)) return true
    if (session.bot && target.bots?.includes(session.bot)) return true
    if (session.role && target.roles?.includes(session.role)) return true
    const tags = new Set(session.tags?.map((tag) => tag.toLowerCase()))
    return target.tags?.some((tag) => tags.has(tag.toLowerCase())) ?? false
}

export function textHookTargetLabels(target: TextHookTarget, sessionName: (id: string) => string | undefined = () => undefined): string[] {
    if (target.all) return ['All sessions']
    return [
        ...(target.bots ?? []).map((bot) => `${bot} (bot)`),
        ...(target.roles ?? []).map((role) => `${SESSION_WORK_ROLE_LABELS[role]} (role)`),
        ...(target.tags ?? []).map((tag) => `#${tag}`),
        ...(target.sessionIds ?? []).map((id) => sessionName(id) ?? `session ${id.slice(0, 8)}`)
    ]
}

type Checked<T> = { ok: true; value: T } | { ok: false; message: string }

const refuse = (message: string): { ok: false; message: string } => ({ ok: false, message })

function checkName(value: unknown): Checked<string> {
    const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
    if (!name) return refuse('name is required')
    if (name.length > TEXT_HOOK_NAME_MAX) return refuse(`name is limited to ${TEXT_HOOK_NAME_MAX} characters`)
    if (/[«»\u0000-\u001f\u007f]/.test(name)) return refuse('name may not hold « or »')
    return { ok: true, value: name }
}

function checkWhen(value: unknown): Checked<TextHookWhen[]> {
    const given = Array.isArray(value) ? value : [value]
    if (given.length === 0 || given.some((when) => !TEXT_HOOK_WHENS.includes(when as TextHookWhen))) return refuse('when must be a list of "start" and "compact"')
    return { ok: true, value: TEXT_HOOK_WHENS.filter((when) => given.includes(when)) }
}

function checkTarget(value: unknown): Checked<TextHookTarget> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return refuse('for must be an object: { all: true } or bots, tags, roles, sessionIds')
    const input = value as Record<string, unknown>
    const unknown = Object.keys(input).find((key) => !['all', 'bots', 'tags', 'roles', 'sessionIds'].includes(key))
    if (unknown) return refuse(`Unknown target "${unknown}": use all, bots, tags, roles or sessionIds`)
    if (input.all === true) return { ok: true, value: { all: true } }
    const target: TextHookTarget = {}
    for (const key of ['bots', 'tags', 'roles', 'sessionIds'] as const) {
        const list = input[key]
        if (list === undefined || list === null) continue
        if (!Array.isArray(list) || list.some((entry) => typeof entry !== 'string')) return refuse(`${key} must be a list of words`)
        if (list.length > TARGET_LIST_MAX) return refuse(`${key} is limited to ${TARGET_LIST_MAX}`)
        const values = [...new Set(list as string[])]
        if (values.length === 0) continue
        if (key === 'bots') {
            const bad = values.find((bot) => !isBotName(bot))
            if (bad !== undefined) return refuse(`"${bad}" is not a bot's name`)
            target.bots = values
        } else if (key === 'tags') {
            const tags = values.map(normalizeTag)
            if (tags.some((tag) => !tag)) return refuse('A tag has no words in it')
            target.tags = [...new Set(tags as string[])]
        } else if (key === 'roles') {
            const roles = values.map(parseSessionWorkRole)
            const bad = roles.findIndex((role) => !role || role === 'invalid')
            if (bad !== -1) return refuse(`"${values[bad]}" is not a role: use lead, work, talk or watch`)
            target.roles = [...new Set(roles as SessionWorkRole[])]
        } else {
            if (values.some((id) => !/^[A-Za-z0-9-]{1,64}$/.test(id))) return refuse('sessionIds must be whole session ids')
            target.sessionIds = values
        }
    }
    if (Object.keys(target).length === 0) return refuse('Say who it is for: all, bots, tags, roles or sessionIds')
    return { ok: true, value: target }
}

function checkText(value: unknown): Checked<string> {
    if (typeof value !== 'string' || !value.trim()) return refuse('text is required')
    const text = value.replace(/\r\n?/g, '\n').trim()
    if (text.includes('\u0000')) return refuse('text may not hold a NUL')
    if (text.length > TEXT_HOOK_MAX_CHARACTERS) return refuse(`text is limited to ${TEXT_HOOK_MAX_CHARACTERS} characters`)
    if (textHookFiles(text).length > TEXT_HOOK_FILES_MAX) return refuse(`At most ${TEXT_HOOK_FILES_MAX} files in one hook`)
    return { ok: true, value: text }
}

/** What a caller sent, over what is there (`current`), or as a new hook without it. */
export function checkTextHook(input: Record<string, unknown>, current?: TextHookContent): Checked<TextHookContent> {
    const known = ['name', 'enabled', 'when', 'for', 'text']
    const unknown = Object.keys(input).find((key) => !known.includes(key))
    if (unknown) return refuse(`Unknown field "${unknown}": use ${known.join(', ')}`)
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') return refuse('enabled must be true or false')
    const name = input.name === undefined && current ? { ok: true as const, value: current.name } : checkName(input.name)
    if (!name.ok) return name
    const when = input.when === undefined ? { ok: true as const, value: current?.when ?? [...TEXT_HOOK_WHENS] } : checkWhen(input.when)
    if (!when.ok) return when
    const target = input.for === undefined && current ? { ok: true as const, value: current.target } : checkTarget(input.for)
    if (!target.ok) return target
    const text = input.text === undefined && current ? { ok: true as const, value: current.text } : checkText(input.text)
    if (!text.ok) return text
    return { ok: true, value: { name: name.value, enabled: (input.enabled as boolean | undefined) ?? current?.enabled ?? true, when: when.value, target: target.value, text: text.value } }
}

export function hookScope(value: unknown): TextHookMacs | null {
    if (value === undefined || value === 'local') return 'local'
    if (value === 'group') return 'group'
    if (!Array.isArray(value) || !value.length || value.some((id) => typeof id !== 'string' || !id)) return null
    return [...new Set<string>(value)].sort()
}

function savedContent(row: Record<string, unknown>): TextHookContent | null {
    const { name, enabled, when, target, text, groupId } = row
    const content = checkTextHook({ name, enabled, when, for: target, text })
    const macs = hookScope(row.macs)
    if (!content.ok || !macs) return null
    if (macs === 'local') return groupId === undefined ? { ...content.value, macs } : null
    if (typeof groupId !== 'string' || !groupId || content.value.target.sessionIds) return null
    return { ...content.value, macs, groupId }
}

function savedChange(value: unknown): TextHookChange {
    const said = (value && typeof value === 'object' ? value : {}) as Partial<TextHookChange>
    return {
        what: said.what === 'changed' || said.what === 'removed' || said.what === 'undone' ? said.what : 'added',
        via: said.via === 'api' ? 'api' : 'app',
        ...(typeof said.by === 'string' ? { by: said.by } : {}),
        ...(typeof said.macId === 'string' ? { macId: said.macId } : {}),
        at: typeof said.at === 'number' ? said.at : 0
    }
}

export function readTextHooks(value: unknown): TextHook[] {
    if (!Array.isArray(value)) return []
    return value.flatMap((raw): TextHook[] => {
        if (!raw || typeof raw !== 'object') return []
        const { id, createdAt, change, before, rev, createdBy } = raw
        const content = savedContent(raw)
        if (!content || typeof id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(id)) return []
        const previous = before && typeof before === 'object' ? savedContent(before) : null
        const author = createdBy ?? (change?.what === 'added' ? change : null)
        return [{
            ...content, id, createdAt: typeof createdAt === 'number' ? createdAt : 0,
            change: savedChange(change),
            ...(author ? { createdBy: savedChange(author) } : {}),
            ...(typeof rev === 'string' && rev ? { rev } : {}),
            ...(previous ? { before: previous } : {})
        }]
    })
}

/** How an agent sets hooks: what «Copy for agent» puts on the clipboard. */
export const TEXT_HOOKS_FOR_AGENT = [
    'CLI Manager hooks add a text to Claude Code conversations when a session starts and right after a compaction.',
    'Address and token: ~/.climanager/control-api.json (url, token). Send Authorization: Bearer <token> and X-Caller-Session: $CLIMANAGER_SESSION_ID.',
    'List: GET /v1/hooks',
    'Add: POST /v1/hooks {"name":"Before asking","when":["start","compact"],"for":{"bots":["cli"],"tags":["lead"],"roles":["lead"]},"text":"Read this first.\\n@~/notes/rules.md"}',
    'Change: PATCH /v1/hooks/<id> with the fields to change (enabled, name, when, for, text, macs)',
    'Remove: DELETE /v1/hooks/<id> · take back the last change: POST /v1/hooks/<id>/undo',
    `"for" is {"all":true} or any of bots, tags, roles, sessionIds. "@~/path" names a file: it is read again each time. ${TEXT_HOOK_MAX_CHARACTERS} characters at most, files included.`,
    'macs: "local" (default on create), "group", or an array of Mac ids from group.macs. Shared hooks use @~/ paths and no sessionIds.',
    'For a shared change, removal or undo append ?ownerId=<ownerId>&rev=<rev> from the list. On conflict read again. Never retry a lost response blindly.',
    'Pause here: POST /v1/hooks/<id>/mute {"muted":true}. Receive copies here: POST /v1/hooks/receive {"receiving":true}.',
    'Recovery replaces group copies with this Mac’s list. Only after confirmation send its current recovery.token to POST /v1/hooks/recover or recover_hooks.',
    'Over MCP: list_hooks, add_hook, update_hook, remove_hook, undo_hook, mute_hook, set_hook_receiving. Every change is shown to the person with your session\'s name.'
].join('\n')
