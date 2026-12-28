import type { ChatPreferences } from './conversation'

export const messageKinds = ['notice', 'hook', 'other', 'finished', 'autocron', 'taskResult'] as const
export type MessageKind = typeof messageKinds[number]
export type Visibility = 'show' | 'dim' | 'hide'
export type MessageVisibility = Record<MessageKind, Visibility>
export interface HideRule {
    id: string
    name: string
    text: string
    enabled: boolean
    match: 'startsWith' | 'contains'
    action: 'hide' | 'dim'
}

export function effectiveVisibility(chat: ChatPreferences = {}): MessageVisibility {
    const api = chat.otherSessionMessages === 'hide' ? 'hide' : 'dim'
    const modes: MessageVisibility = { notice: api, hook: 'show', other: api, finished: api, autocron: api, taskResult: 'show' }
    for (const kind of messageKinds) {
        const mode = chat.messageVisibility?.[kind]
        if (mode === 'dim' || mode === 'show' || mode === 'hide') modes[kind] = mode
    }
    return modes
}

export function visibilityPatch(chat: ChatPreferences, change: Partial<MessageVisibility>) {
    const messageVisibility = { ...effectiveVisibility(chat), ...change }
    const otherSessionMessages = messageVisibility.other === 'hide' ? 'hide' : 'dim'
    return { messageVisibility, otherSessionMessages } as const
}

function singleLine(value: unknown, limit: number): value is string {
    return typeof value === 'string' && value.length <= limit && value.trim() !== '' && !/[\r\n\u2028\u2029]/.test(value)
}

export function validRule(value: unknown): value is HideRule {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const rule = value as Partial<HideRule>
    return Object.keys(rule).every(key => ['id', 'name', 'text', 'enabled', 'action', 'match'].includes(key))
        && typeof rule.id === 'string' && /^[\w-]{1,80}$/.test(rule.id)
        && singleLine(rule.name, 80) && rule.name.trim() === rule.name && singleLine(rule.text, 256)
        && typeof rule.enabled === 'boolean' && (rule.match === 'startsWith' || rule.match === 'contains')
        && (rule.action === 'dim' || rule.action === 'hide')
}

export function validRules(value: unknown): value is HideRule[] {
    return Array.isArray(value) && value.length <= 100 && value.every(validRule)
        && new Set(value.map(rule => rule.id)).size === value.length
        && new Set(value.map(rule => rule.match + ':' + rule.text)).size === value.length
}

export interface MessageDecision {
    action: Visibility
    rule?: HideRule
    kind?: MessageKind
}

export function messageMatcher(chat: ChatPreferences) {
    const modes = effectiveVisibility(chat)
    const rules = (Array.isArray(chat.hideRules) ? chat.hideRules : []).filter(rule => validRule(rule) && rule.enabled)
        .sort((a, b) => b.text.length - a.text.length)
    return (text: string, kind?: MessageKind): MessageDecision => {
        const rule = rules.find(candidate => candidate.match === 'contains' ? text.includes(candidate.text) : text.startsWith(candidate.text))
        if (rule) return { action: rule.action, rule }
        return kind ? { action: modes[kind], kind } : { action: 'show' }
    }
}

export function previewMessage(chat: ChatPreferences, text: string, kind?: MessageKind): MessageDecision {
    return messageMatcher(chat)(text, kind)
}

export function mergeVisibility(edited: ChatPreferences, saved: ChatPreferences, before: ChatPreferences): ChatPreferences {
    const patch: ChatPreferences = {}
    if (saved.messageVisibility && edited.messageVisibility) {
        const current = effectiveVisibility(saved)
        const previous = effectiveVisibility(before)
        const changes: Partial<MessageVisibility> = {}
        for (const kind of messageKinds) {
            if (current[kind] !== previous[kind]) changes[kind] = current[kind]
        }
        Object.assign(patch, visibilityPatch(edited, changes))
    }
    if (saved.hideRules && edited.hideRules && JSON.stringify(saved.hideRules) !== JSON.stringify(before.hideRules)) {
        const original = new Map(before.hideRules?.map(rule => [rule.id, rule]))
        const local = new Map(edited.hideRules.map(rule => [rule.id, rule]))
        const rules = saved.hideRules.flatMap(rule => {
            if (JSON.stringify(original.get(rule.id)) !== JSON.stringify(rule)) return [rule]
            return local.get(rule.id) ?? []
        })
        for (const rule of edited.hideRules) {
            if (!original.has(rule.id) && validRules([...rules, rule])) rules.push(rule)
        }
        patch.hideRules = validRules(rules) ? rules : saved.hideRules
    }
    return patch
}

export function preserveVisibility(edited: ChatPreferences | undefined, saved: ChatPreferences | undefined): ChatPreferences | undefined {
    if (!saved?.hideRules && !saved?.messageVisibility) return edited
    return {
        ...edited,
        ...(saved.hideRules && !validRules(edited?.hideRules) ? { hideRules: saved.hideRules } : {}),
        ...(saved.messageVisibility && !edited?.messageVisibility ? visibilityPatch(saved, {}) : {})
    }
}
