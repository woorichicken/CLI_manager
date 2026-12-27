import { readTextHooks, TEXT_HOOK_WHENS, type OtherMacTextHooksAnswer, type TextHookFile, type TextHookView, type TextHookWhen } from '../shared/textHooks'
import { maskSecretLines } from './maskSecrets'
import type { OwnerCallResult } from './OwnerCalls'

const TEXT_MAX = 2_000

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const masked = (text: string): string => maskSecretLines(text.split('\n'), { joinLines: false }).lines.join('\n')
/** Masked before it is cut: a key cut short is not known for one. */
const words = (value: unknown): string | undefined => (typeof value === 'string' && value ? masked(value).slice(0, TEXT_MAX) : undefined)

function fileOf(value: unknown): TextHookFile[] {
    const { path, characters, problem } = record(value)
    const said = words(path)
    if (!said) return []
    return [{ path: said, ...(typeof characters === 'number' ? { characters: count(characters) } : {}), ...(words(problem) ? { problem: words(problem) } : {}) }]
}

/** null: not a hook this version can read. */
function viewOf(raw: unknown): TextHookView | null {
    const [hook] = readTextHooks([raw])
    const { enabled: isOn, when: whens, files, characters, tooLong, leftOut, sessions, added } = record(raw)
    // saved hooks get these filled in; what another Mac leaves out would be shown as on, at both times
    if (!hook || typeof isOn !== 'boolean' || !Array.isArray(whens)) return null
    const { week, last } = record(added)
    const { at, when, session } = record(last)
    const wasAdded = typeof at === 'number' && TEXT_HOOK_WHENS.includes(when as TextHookWhen)
    return {
        id: hook.id,
        createdAt: hook.createdAt,
        name: masked(hook.name),
        enabled: hook.enabled,
        when: hook.when,
        target: { ...hook.target, ...(hook.target.tags ? { tags: hook.target.tags.map(masked) } : {}) },
        text: masked(hook.text),
        change: { ...hook.change, ...(hook.change.by === undefined ? {} : { by: masked(hook.change.by) }) },
        files: Array.isArray(files) ? files.flatMap(fileOf) : [],
        characters: count(characters),
        tooLong: tooLong === true,
        leftOut: count(leftOut),
        sessions: count(sessions),
        added: { week: count(week), ...(wasAdded ? { last: { at: count(at), when: when as TextHookWhen, ...(words(session) ? { session: words(session) } : {}) } } : {}) },
        canUndo: false
    }
}

export interface OtherMacTextHooksDeps {
    read(macId: string, path: string): Promise<OwnerCallResult>
    nameOf(macId: string): string
}

/** Another Mac's hooks (decision 0040), asked of its own Control API and only looked at here: every word is masked before a window gets it, and none is kept. */
export class OtherMacTextHooks {
    constructor(private readonly deps: OtherMacTextHooksDeps) {}

    async list(macId: string): Promise<OtherMacTextHooksAnswer> {
        const name = this.deps.nameOf(macId)
        const answer = await this.deps.read(macId, '/v1/hooks')
        if (!answer.ok) return { ok: false, message: answer.code === 'no_route' ? `CLI Manager on ${name} is from before hooks — update it there.` : masked(answer.message) }
        const { hooks, problem } = record(answer.body)
        if (!Array.isArray(hooks)) return { ok: false, message: `${name} answered something this version cannot read.` }
        const views = hooks.map(viewOf).filter((view): view is TextHookView => view !== null)
        return { ok: true, hooks: views, unread: hooks.length - views.length, ...(words(problem) ? { problem: words(problem) } : {}) }
    }
}
