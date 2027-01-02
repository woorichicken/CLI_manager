import {
    MEMO_PAPERS,
    DEFAULT_CONTROL_API,
    DEFAULT_LOOP_DETECTION,
    DEFAULT_USAGE_ALERTS,
    HEADER_BUTTONS,
    type EditorType,
    type UserSettings
} from '../shared/types'
import { MAC_MENTION_TRIGGERS } from '../shared/macMention'
import { normalizeLinkScheme } from '../renderer/src/utils/terminalLinks'
import { cleanQuickReplies, DEFAULT_QUICK_REPLIES, keepQuickReplyColors, type ChatPreferences, type QuickReplyColor } from '../shared/conversation'
import { BOTS_FOLDER_MAX, HIDDEN_BOTS_MAX, isBotsFolder, isHiddenBotEntry } from '../shared/bots'
import { validRules, visibilityPatch } from '../shared/chatVisibility'
import { isMessageKind } from './chatVisibilityApi'
import { checkQuickReplyColor, checkQuickReplyText, tooManyQuickReplies } from './quickReplyApi'
import { changeShortcuts, type SavedShortcuts } from './shortcutApi'

export type SettingAccess = 'open' | 'locked' | 'read-only'

type Checked = { ok: true; value: unknown } | { ok: false; message: string }
type Check = (value: unknown, current: unknown) => Checked

interface OpenRule {
    access: 'open'
    check: Check
    /** Fields of an object setting the API may not change; the rest of the object is open. */
    lockedFields?: Record<string, string>
    /** The type says the key is always there: null may not delete it. */
    required?: boolean
}

interface ClosedRule {
    access: 'locked' | 'read-only'
    reason: string
}

export type SettingRule = OpenRule | ClosedRule

const MAX_TEXT = 2000
const MAX_LIST = 200
const MIN_PORT = 1
const MAX_PORT = 65535
const SIDEBAR_FONT_MIN = 10
const SIDEBAR_FONT_MAX = 18
const PREVIEW_LINES_MIN = 1
const PREVIEW_LINES_MAX = 10
const LOOP_MS_MAX = 24 * 60 * 60 * 1000
const LOOP_STOPPED_MIN_MS = 10_000
const MAX_PATTERN = 500
const EDITORS: EditorType[] = ['vscode', 'cursor', 'antigravity', 'custom']
const HEADER_BUTTON_IDS = new Set<string>(HEADER_BUTTONS.map((button) => button.id))
const PLUGIN_HEADER_BUTTON = /^plugin:[A-Za-z0-9._-]{1,100}$/

const good = (value: unknown): Checked => ({ ok: true, value })
const bad = (message: string): Checked => ({ ok: false, message })

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const boolean: Check = (value) => (typeof value === 'boolean' ? good(value) : bad('must be true or false'))

type EmptyText = 'clears' | 'kept' | 'refused'

function text(max = MAX_TEXT, { empty = 'clears' as EmptyText, trim = true } = {}): Check {
    return (value) => {
        if (typeof value !== 'string') return bad('must be a string')
        if (/[\r\n\0]/.test(value)) return bad('must be one line')
        const next = trim ? value.trim() : value
        if (next.length > max) return bad(`must be at most ${max} characters`)
        if (!next && empty === 'refused') return bad('must not be empty')
        if (!next && empty === 'clears') return good(undefined)
        return good(next)
    }
}

function integer(min: number, max: number): Check {
    return (value) =>
        typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
            ? good(value)
            : bad(`must be a whole number from ${min} to ${max}`)
}

function oneOf<T extends string>(choices: readonly T[], why?: string): Check {
    return (value) =>
        typeof value === 'string' && (choices as readonly string[]).includes(value)
            ? good(value)
            : bad(why ?? `must be one of ${choices.map((c) => `"${c}"`).join(', ')}`)
}

function list(item: Check): Check {
    return (value) => {
        if (!Array.isArray(value)) return bad('must be a list')
        if (value.length > MAX_LIST) return bad(`must have at most ${MAX_LIST} entries`)
        const out: unknown[] = []
        for (const [index, entry] of value.entries()) {
            const result = item(entry, undefined)
            if (!result.ok) return bad(`entry ${index}: ${result.message}`)
            if (result.value !== undefined && !out.includes(result.value)) out.push(result.value)
        }
        return good(out)
    }
}

/**
 * An object setting is merged one level deep: the fields sent replace the saved ones, the rest stay. Each field has
 * its own check; a field not in `fields` is refused, so a typo is not saved quietly.
 */
function object(fields: Record<string, Check>, defaults: Record<string, unknown> = {}, whole?: (merged: Record<string, unknown>) => string | null): Check {
    return (value, current) => {
        if (!isRecord(value)) return bad('must be an object')
        const merged: Record<string, unknown> = { ...defaults, ...(isRecord(current) ? current : {}) }
        for (const [field, fieldValue] of Object.entries(value)) {
            const check = Object.prototype.hasOwnProperty.call(fields, field) ? fields[field] : undefined
            if (!check) return bad(`has no field "${field}" (fields: ${Object.keys(fields).join(', ')})`)
            if (fieldValue === null) {
                if (field in defaults) merged[field] = defaults[field]
                else delete merged[field]
                continue
            }
            const result = check(fieldValue, merged[field])
            if (!result.ok) return bad(`${field} ${result.message}`)
            if (result.value === undefined) delete merged[field]
            else merged[field] = result.value
        }
        const problem = whole?.(merged)
        return problem ? bad(problem) : good(merged)
    }
}

const port = integer(MIN_PORT, MAX_PORT)

const linkSchemes: Check = (value) => {
    if (!Array.isArray(value)) return bad('must be a list')
    const out: string[] = []
    for (const entry of value) {
        if (typeof entry !== 'string') return bad('must be a list of strings')
        const result = normalizeLinkScheme(entry, out)
        if (result.error !== undefined) {
            if (out.includes(entry.trim().toLowerCase().replace(/:(\/\/)?$/, ''))) continue
            return bad(`"${entry}": ${result.error}`)
        }
        out.push(result.scheme)
    }
    return good(out)
}

/** Header buttons that are gone (the Bots tab's, 2026-12-18): a list read back from GET still saves — the id is dropped. */
const RETIRED_HEADER_BUTTONS: ReadonlySet<string> = new Set(['bots'])

const headerButton: Check = (value) => {
    if (typeof value === 'string' && RETIRED_HEADER_BUTTONS.has(value)) return good(undefined)
    return typeof value === 'string' && (HEADER_BUTTON_IDS.has(value) || PLUGIN_HEADER_BUTTON.test(value))
        ? good(value)
        : bad(`must be one of ${[...HEADER_BUTTON_IDS].join(', ')} or plugin:<id>`)
}

const hiddenBots: Check = (value) => {
    if (!Array.isArray(value)) return bad('must be a list')
    if (value.length > HIDDEN_BOTS_MAX) return bad(`must have at most ${HIDDEN_BOTS_MAX} entries`)
    const out: string[] = []
    for (const [index, entry] of value.entries()) {
        if (!isHiddenBotEntry(entry)) return bad(`entry ${index}: must be a bot name (lowercase letters, digits and dashes, up to 32), or <host id>/<bot name> for a bot on another Mac`)
        if (!out.includes(entry)) out.push(entry)
    }
    return good(out)
}

const regex: Check = (value) => {
    const checked = text(MAX_PATTERN, { trim: false })(value, undefined)
    if (!checked.ok || checked.value === undefined) return checked
    try {
        new RegExp(checked.value as string)
        return checked
    } catch {
        return bad('is not a valid regular expression')
    }
}

const botsFolder: Check = (value, current) => {
    const checked = text(BOTS_FOLDER_MAX)(value, current)
    if (!checked.ok || checked.value === undefined) return checked
    return isBotsFolder(checked.value) ? checked : bad('must be an absolute path, ~ or ~/… (a relative path has no fixed place)')
}

const email: Check = (value) => {
    const checked = text(320)(value, undefined)
    if (!checked.ok || checked.value === undefined) return checked
    return /^[^\s@]+@[^\s@]+$/.test(checked.value as string) ? checked : bad('must be an email address')
}

const CHAT_LOCKED = 'Only quick replies, message visibility and text rules in Settings › Chat are open to the API.'
const DICTATION_LOCKED = 'The dictation log keeps microphone text and sound (decision 0012) — only the person turns it on or off.'
const CHAT_LOCKED_FIELDS: Record<Exclude<keyof ChatPreferences, 'quickReplies' | 'quickReplyColors' | 'showQuickReplies' | 'messageVisibility' | 'hideRules'>, string> = {
    enterSends: CHAT_LOCKED,
    returnSendsOnTouch: CHAT_LOCKED,
    pinLastMessage: CHAT_LOCKED,
    openFilesInApp: CHAT_LOCKED,
    foldWork: CHAT_LOCKED,
    progressReports: 'Not kept here — the setting is showProgressReports.',
    macMention: 'Not kept here — the setting is macMention.',
    inlineDocuments: 'Not kept here — the setting is showDocumentsInChat.',
    otherSessionMessages: 'Use chat.messageVisibility to set the display of each kind of message.',
    dictationLocale: CHAT_LOCKED,
    dictationLog: DICTATION_LOCKED,
    dictationLogAudio: DICTATION_LOCKED
}

const quickReplies: Check = (value) => {
    const checked = list(checkQuickReplyText)(value, undefined)
    if (!checked.ok) return checked
    const problem = tooManyQuickReplies((checked.value as string[]).length)
    return problem ? bad(problem) : checked
}

const quickReplyColors: Check = (value) => {
    if (!isRecord(value)) return bad('must be an object of { "<reply>": "<colour>" }')
    const out: [string, unknown][] = []
    for (const [reply, color] of Object.entries(value)) {
        const checked = checkQuickReplyColor(color)
        if (!checked.ok) return bad(`"${reply}": ${checked.message}`)
        if (checked.value !== null) out.push([reply.trim(), checked.value])
    }
    return good(Object.fromEntries(out))
}

const chatFields = object({
    quickReplies,
    quickReplyColors,
    showQuickReplies: boolean,
    messageVisibility: (value) => {
        if (!isRecord(value)) return bad('must be an object')
        for (const [kind, action] of Object.entries(value)) {
            if (!isMessageKind(kind) || (action !== 'dim' && action !== 'show' && action !== 'hide')) return bad('must pair each known kind with show, dim or hide')
        }
        return good(value)
    },
    hideRules: (value) => validRules(value) ? good(value) : bad('must be a list of up to 100 valid rules with unique ids and match texts'),
    ...Object.fromEntries(Object.keys(CHAT_LOCKED_FIELDS).map((field) => [field, good]))
})

/** Colours are kept by reply: one sent for a reply that is not on the list is refused, one left from a removed reply goes. */
const chat: Check = (value, current) => {
    const checked = chatFields(value, current)
    if (!checked.ok) return checked
    const { quickReplyColors: colors, ...rest } = checked.value as ChatPreferences
    if (isRecord(value) && isRecord(value.messageVisibility) && rest.messageVisibility) {
        Object.assign(rest, visibilityPatch(isRecord(current) ? current : {}, rest.messageVisibility))
    }
    const replies = cleanQuickReplies(rest.quickReplies ?? DEFAULT_QUICK_REPLIES)
    const sent = isRecord(value) && isRecord(value.quickReplyColors) ? Object.keys(value.quickReplyColors).map((reply) => reply.trim()) : []
    const stray = sent.find((reply) => !replies.includes(reply))
    if (stray !== undefined) return bad(`quickReplyColors names "${stray}", which is not one of the quick replies`)
    const kept: Record<string, QuickReplyColor> | undefined = keepQuickReplyColors(colors, replies)
    return good(kept ? { ...rest, quickReplyColors: kept } : rest)
}

/** Merged action by action, unlike other object settings: two callers that set different actions both keep theirs. */
const shortcuts: Check = (value, current) => {
    if (!isRecord(value)) return bad('must be an object of { "<action>": { modifiers, code } }')
    const changed = changeShortcuts(current as SavedShortcuts | undefined, value)
    return changed.ok ? good(changed.shortcuts) : bad(`"${changed.action}": ${changed.message}`)
}

/**
 * Every top-level key of UserSettings, and what the Control API may do with it (rule 2026-12-16: what a person can
 * change in Settings, the API can read and change too). The mapped type makes a new key a type error until it has a
 * row here; t488-settings-api-unit counts the rows against the interface as well.
 */
export const SETTING_RULES: { [K in keyof Required<UserSettings>]: SettingRule } = {
    theme: { access: 'read-only', reason: 'Only Dark exists for now: Settings shows Light as «not ready».' },
    fontSize: { access: 'open', required: true, check: integer(SIDEBAR_FONT_MIN, SIDEBAR_FONT_MAX) },
    fontFamily: { access: 'read-only', reason: 'Deprecated — nothing reads it. The terminal font is terminalFontFamily.' },
    terminalFontFamily: { access: 'open', check: text(200) },
    defaultShell: { access: 'open', required: true, check: text(500, { empty: 'refused' }) },
    defaultEditor: { access: 'open', required: true, check: oneOf(EDITORS) },
    customEditorPath: { access: 'open', check: text(1000) },
    terminalFileLinks: { access: 'open', check: boolean },
    terminalLinkSchemes: { access: 'open', check: linkSchemes },
    optionalUpdates: { access: 'open', check: boolean },
    keepSessionsAcrossRestarts: { access: 'open', check: boolean },
    newSessionView: { access: 'open', check: oneOf(['chat', 'terminal'] as const) },
    memoPaper: { access: 'open', check: oneOf(MEMO_PAPERS) },
    showProgressReports: { access: 'open', check: boolean },
    showDocumentsInChat: { access: 'locked', reason: 'It draws pages an answer names, scripts and all, without a click (decision 0013) — only the person turns it on or off.' },
    statusCommand: { access: 'open', check: text() },
    statusActionCommand: { access: 'open', check: text() },
    resourceHistory: { access: 'open', check: boolean },
    portFilter: {
        access: 'open',
        required: true,
        check: object({ enabled: boolean, minPort: port, maxPort: port }, { enabled: true, minPort: 3000, maxPort: 9000 }, (merged) =>
            (merged.minPort as number) > (merged.maxPort as number) ? 'minPort must not be above maxPort' : null
        )
    },
    portMonitorEnabled: { access: 'open', check: boolean },
    github: {
        access: 'read-only',
        reason: 'Filled in by Settings › GitHub «Check Git Config» from git config — not a choice a person makes. Change git config instead.'
    },
    notifications: { access: 'read-only', reason: 'No Settings control: the Notifications panel was removed. A saved `enabled: false` still turns approval alerts off.' },
    ignoredPorts: { access: 'open', check: list(port) },
    ignoredProcesses: { access: 'open', check: list(text(200)) },
    portActionLogs: { access: 'read-only', reason: 'A log the status bar writes when a port is killed or ignored.' },
    worktreePath: { access: 'open', check: text(1000) },
    botsFolder: { access: 'open', check: botsFolder },
    showWorktrees: { access: 'open', check: boolean },
    showPlayground: { access: 'open', check: boolean },
    tellParentWhenDone: { access: 'open', check: boolean },
    tellWhenMacStops: { access: 'open', check: boolean },
    showBots: { access: 'open', check: boolean },
    showAsleepBots: { access: 'open', check: boolean },
    hiddenBots: { access: 'open', check: hiddenBots },
    showSourceControl: { access: 'open', check: boolean },
    hiddenHeaderButtons: { access: 'open', check: list(headerButton) },
    showAiBadge: { access: 'open', check: boolean },
    showSessionTree: { access: 'open', check: boolean },
    showSessionTabs: { access: 'open', check: boolean },
    previewSessionTabs: { access: 'open', check: boolean },
    undoSessionEnd: { access: 'open', check: boolean },
    showSessionStatus: { access: 'open', check: boolean },
    markUnseenDone: { access: 'open', check: boolean },
    statusSummary: { access: 'open', check: boolean },
    summarizeCollapsedBranches: { access: 'open', check: boolean },
    hasCompletedOnboarding: {
        access: 'read-only',
        reason: 'The first-run record. Settings › General «Show Again» is an action that replays the intro, not a value.'
    },
    showHomeWorkspace: { access: 'open', check: boolean },
    homeWorkspacePath: { access: 'open', check: text(1000) },
    keyboard: {
        access: 'open',
        check: object({ scrollShortcuts: boolean, showScrollButtons: boolean, shortcuts }, { scrollShortcuts: true, showScrollButtons: true })
    },
    showSessionCount: { access: 'open', check: boolean },
    terminalPreview: {
        access: 'open',
        check: object({ enabled: boolean, lineCount: integer(PREVIEW_LINES_MIN, PREVIEW_LINES_MAX) }, { enabled: false, lineCount: 5 })
    },
    hooks: {
        access: 'locked',
        reason: 'Settings › Agents › Session Monitoring — kept for later with the agent hooks (person, 2026-12-16).'
    },
    agentHooks: {
        access: 'locked',
        reason: "Installing agent hooks edits files the person owns (~/.claude/settings.json, ~/.codex/config.toml) — decision 0002."
    },
    usageAlerts: {
        access: 'open',
        check: object(
            { enabled: boolean, claudeThresholdPercent: integer(0, 100), codexThresholdPercent: integer(0, 100) },
            { ...DEFAULT_USAGE_ALERTS }
        )
    },
    feedbackEmail: { access: 'open', check: email },
    appLog: { access: 'open', check: boolean },
    loopDetection: {
        access: 'open',
        check: object(
            {
                countMode: oneOf(['settle', 'start'] as const),
                debounceMs: integer(0, LOOP_MS_MAX),
                customPattern: regex,
                stoppedIdleMs: integer(LOOP_STOPPED_MIN_MS, LOOP_MS_MAX)
            },
            { ...DEFAULT_LOOP_DETECTION }
        )
    },
    controlApi: {
        access: 'open',
        check: object({ enabled: boolean, port: integer(0, MAX_PORT), aiFolderName: text(200, { empty: 'kept' }) }, { ...DEFAULT_CONTROL_API }),
        lockedFields: {
            enabled: 'The API would turn itself off — Settings › Agents does that.',
            port: 'The API would move itself to another port — Settings › Agents does that.'
        }
    },
    macMention: { access: 'open', check: object({ enabled: boolean, trigger: oneOf(MAC_MENTION_TRIGGERS) }) },
    chat: { access: 'open', check: chat, lockedFields: CHAT_LOCKED_FIELDS },
    phone: { access: 'locked', reason: 'Turns on a server that listens beyond this Mac — decision 0009.' }
}

/** Settings that live outside UserSettings and already have their own route — the settings API points at them. */
export const SETTINGS_ELSEWHERE = [
    { name: 'botWebhooks', setting: 'Settings › Bots «Webhooks»', path: '/v1/webhooks', mcp: 'bot_webhooks' },
    { name: 'textHooks', setting: 'Settings › Hooks', path: '/v1/hooks', mcp: 'list_hooks · add_hook · update_hook · remove_hook · undo_hook · mute_hook · set_hook_receiving · recover_hooks' },
    { name: 'remoteHosts', setting: 'Settings › Remote hosts', path: '/v1/hosts', mcp: 'list_hosts · add_host · update_host · remove_host' },
    { name: 'sessionsFromOtherMacs', setting: 'Settings › Remote hosts «Sessions from other Macs»', path: '/v1/sessions-from-other-macs', mcp: 'sessions_from_other_macs' },
    { name: 'claudeAccountOnThisMac', setting: 'Settings › Agents «Claude account on this Mac»', path: '/v1/claude-account', mcp: 'claude_account_on_this_mac' }
] as const

export const SETTING_KEYS = Object.keys(SETTING_RULES) as (keyof UserSettings)[]

export interface SettingKeyView {
    access: SettingAccess
    reason?: string
    lockedFields?: Record<string, string>
}

export function settingKeysView(): Record<string, SettingKeyView> {
    const out: Record<string, SettingKeyView> = {}
    for (const key of SETTING_KEYS) {
        const rule = SETTING_RULES[key]
        out[key] = rule.access === 'open' ? { access: 'open', ...(rule.lockedFields ? { lockedFields: rule.lockedFields } : {}) } : { access: rule.access, reason: rule.reason }
    }
    return out
}

/** Each key's saved value, null where nothing is saved (the app's default applies). UserSettings holds no secret. */
export function settingValues(settings: UserSettings | undefined): Record<string, unknown> {
    const saved = (settings ?? {}) as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of SETTING_KEYS) out[key] = saved[key] ?? null
    return out
}

export type SettingsPatchResult =
    | { ok: true; next: UserSettings; changed: (keyof UserSettings)[]; previous: Partial<UserSettings> }
    | { ok: false; status: number; code: string; message: string; details: Record<string, unknown> }

function sameValue(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * Checks a whole patch before anything is written: an unknown key, a locked key or a bad value refuses the patch, and
 * nothing in it is saved. `null` deletes an optional key (the app's default applies again).
 */
export function applySettingsPatch(current: UserSettings | undefined, patch: unknown): SettingsPatchResult {
    if (!isRecord(patch)) return refuse(400, 'bad_request', 'Send an object of settings, e.g. { "portMonitorEnabled": false }.', {})
    const keys = Object.keys(patch)
    if (keys.length === 0) return refuse(400, 'bad_request', 'Send at least one setting.', {})
    const saved = { ...((current ?? {}) as Record<string, unknown>) }
    const next = { ...saved }
    for (const key of keys) {
        const elsewhere = SETTINGS_ELSEWHERE.find((entry) => entry.name === key)
        if (elsewhere) {
            return refuse(400, 'other_route', `"${key}" has its own route: ${elsewhere.path} (MCP ${elsewhere.mcp}).`, { key, path: elsewhere.path })
        }
        if (!Object.prototype.hasOwnProperty.call(SETTING_RULES, key)) {
            return refuse(400, 'unknown_setting', `There is no setting "${key}". GET /v1/settings lists them.`, { key })
        }
        const rule = SETTING_RULES[key as keyof UserSettings]
        const value = patch[key]
        if (rule.access !== 'open') {
            return refuse(403, 'setting_locked', `"${key}" can't be changed through the API: ${rule.reason}`, { key, reason: rule.reason })
        }
        if (value === null) {
            if (rule.lockedFields) {
                return refuse(403, 'setting_locked', `"${key}" can't be removed through the API: its defaults would change ${Object.keys(rule.lockedFields).join(' and ')}.`, { key, reason: 'Removing it would reset its locked fields.' })
            }
            if (rule.required) return refuse(400, 'bad_setting', `"${key}" can't be removed — send a value.`, { key })
            delete next[key]
            continue
        }
        const result = rule.check(value, saved[key])
        if (!result.ok) return refuse(400, 'bad_setting', `"${key}" ${result.message}.`, { key })
        if (rule.lockedFields && isRecord(value)) {
            const unchanged = rule.check({}, saved[key])
            const before = unchanged.ok && isRecord(unchanged.value) ? unchanged.value : {}
            for (const [field, reason] of Object.entries(rule.lockedFields)) {
                if (field in value && !sameValue(value[field], before[field])) {
                    return refuse(403, 'setting_locked', `"${key}.${field}" can't be changed through the API: ${reason}`, { key: `${key}.${field}`, reason })
                }
            }
        }
        if (result.value === undefined) delete next[key]
        else next[key] = result.value
    }
    const changed = SETTING_KEYS.filter((key) => !sameValue(saved[key], next[key]))
    const previous: Record<string, unknown> = {}
    for (const key of changed) previous[key] = effectiveValue(key, saved[key])
    return { ok: true, next: next as unknown as UserSettings, changed, previous: previous as Partial<UserSettings> }
}

/** An object setting as the app reads it — its defaults under what is saved — so a window can tell which fields a patch changed. */
function effectiveValue(key: keyof UserSettings, value: unknown): unknown {
    const rule = SETTING_RULES[key]
    if (rule.access === 'open' && (value === undefined || isRecord(value))) {
        const filled = rule.check({}, value)
        if (filled.ok && isRecord(filled.value)) return filled.value
    }
    return value
}

function refuse(status: number, code: string, message: string, details: Record<string, unknown>): SettingsPatchResult {
    return { ok: false, status, code, message, details }
}
