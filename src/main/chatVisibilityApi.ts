import { createHash } from 'crypto'
import { messageKinds, validRule, validRules, type HideRule, type MessageKind } from '../shared/chatVisibility'

export function isMessageKind(value: unknown): value is MessageKind {
    return messageKinds.some((kind) => kind === value)
}

type RuleRow = HideRule & { index: number; rev: string }
type Change = { ok: true; rules: HideRule[]; id?: string; created?: boolean } | { ok: false; status: number; code: string; message: string }

function digest(...parts: unknown[]): string {
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
}

export function ruleRow(rule: HideRule, index: number): RuleRow {
    const { id, name, text, match, action, enabled } = rule
    return { ...rule, index, rev: digest(id, name, text, match, action, enabled, index) }
}

const invalid = (message: string): Change => ({ ok: false, status: 400, code: 'bad_request', message })
const conflict = (): Change => ({ ok: false, status: 409, code: 'hide_rule_changed', message: 'The rule changed. Read it again before editing.' })

export function changeHideRule(
    current: HideRule[],
    operation: 'add' | 'update' | 'remove',
    id: string | undefined,
    input: Record<string, unknown>
): Change {
    const rules = [...current]
    const { index, rev, ...values } = input
    const adding = operation === 'add'
    const at = adding ? rules.length : rules.findIndex((row) => row.id === id)
    if (at < 0) return { ok: false, status: 404, code: 'hide_rule_not_found', message: 'No such rule. Read the list again.' }
    if (!adding) {
        if (typeof rev !== 'string' || !rev) return invalid('Send rev from the rule you read.')
        if (rev !== ruleRow(rules[at], at).rev) return conflict()
        if (operation === 'remove') {
            rules.splice(at, 1)
            return { ok: true, rules }
        }
        if ('id' in values || (index === undefined && !Object.keys(values).length)) return invalid('Change the name, text, match, action, enabled or index.')
    } else if (rev !== undefined) return invalid('Use PATCH with rev to edit a rule.')
    if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > (adding ? rules.length : rules.length - 1))) {
        return invalid('index must be a position in the list, starting at 0.')
    }
    const rule = adding
        ? { id: digest(values.match === 'contains' ? 'contains' : 'startsWith', typeof values.text === 'string' ? values.text : ''), match: 'startsWith', enabled: true, action: 'hide', ...values }
        : { ...rules[at], ...values }
    if (!validRule(rule)) return invalid('Send a valid rule. A name and single-line text are required. Use startsWith or contains, and hide or dim.')
    const duplicate = rules.findIndex((other, i) => i !== at && (other.id === rule.id || (other.match === rule.match && other.text === rule.text)))
    if (duplicate >= 0) {
        const existing = rules[duplicate]
        if (adding && (index === undefined || duplicate === index) && (!('id' in values) || existing.id === rule.id)
            && existing.name === rule.name && existing.text === rule.text && existing.match === rule.match
            && existing.action === rule.action && existing.enabled === rule.enabled) {
            return { ok: true, rules, id: existing.id, created: false }
        }
        return conflict()
    }
    if (!adding) rules.splice(at, 1)
    rules.splice(index ?? at, 0, rule)
    if (!validRules(rules)) return invalid('The list must contain at most 100 rules, each with its own id and match text.')
    return { ok: true, rules, id: rule.id, ...(adding ? { created: true } : {}) }
}
