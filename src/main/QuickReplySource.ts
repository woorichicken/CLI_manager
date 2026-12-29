import type { UserSettings } from '../shared/types'
import { cleanQuickReplies, keepQuickReplyColors, type ChatPreferences, type QuickReplyColor } from '../shared/conversation'
import { chatInUse, shownName, type QuickReplyList, type QuickReplyMac, type QuickReplySourceView } from '../shared/quickReplySource'
import type { OwnerCallResult } from './OwnerCalls'
import { checkQuickReplyColor } from './quickReplyApi'

/** In config.json beside `settings`, which keep this Mac's own list: an older app reads only those. */
export const QUICK_REPLY_SOURCE_KEY = 'quickReplySource'
export const QUICK_REPLY_SOURCE_PATH = '/v1/quick-reply-source'

interface Chosen { id: string; list?: QuickReplyList }

export interface QuickReplySourceDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    /** The other Macs of the confirmed group (decision 0035), none while it cannot be read. */
    macs(): QuickReplyMac[]
    /** At the address the group knows the Mac by. */
    read(macId: string, path: string): Promise<OwnerCallResult>
    onChange(): void
}

const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})

/** `GET /v1/quick-replies` of 1.61 and later. */
function readList(body: unknown): QuickReplyList | null {
    const { quickReplies: rows } = objectOf(body)
    if (!Array.isArray(rows) || rows.some((row) => typeof objectOf(row).text !== 'string')) return null
    const quickReplies = cleanQuickReplies(rows.map((row) => row.text as string))
    const colors = rows.flatMap((row) => (row.color && checkQuickReplyColor(row.color).ok ? [[(row.text as string).trim(), row.color as QuickReplyColor] as const] : []))
    return { quickReplies, quickReplyColors: keepQuickReplyColors(Object.fromEntries(colors), quickReplies) ?? {} }
}

/** Whose quick replies this Mac uses (decision 0042): its own, or those of one other Mac of the group, only read. */
export class QuickReplySource {
    private chosen: Chosen | null = null
    private problem: string | null = null
    /** Counts the choices: an answer to one from before is dropped. */
    private turn = 0
    private reading: number | null = null
    private isSaved = true
    private told = ''

    constructor(private readonly deps: QuickReplySourceDeps) {}

    start(): void {
        const { id, list } = objectOf(this.deps.store.get(QUICK_REPLY_SOURCE_KEY)) as Partial<Chosen>
        this.chosen = typeof id === 'string' ? { id, ...(Array.isArray(list?.quickReplies) ? { list } : {}) } : null
    }

    /** The chosen Mac while it is in the group, looked at each time: nothing is written when it is not. */
    get from(): QuickReplyMac | null {
        return this.deps.macs().find(({ id }) => id === this.chosen?.id) ?? null
    }

    chat(): ChatPreferences | undefined {
        return chatInUse((this.deps.store.get('settings') as UserSettings | undefined)?.chat, this.from && this.chosen?.list)
    }

    view(): QuickReplySourceView {
        const { from, chosen } = this
        const unsaved = this.isSaved || !chosen !== !from ? null : 'This could not be saved, so it lasts only until the app quits.'
        return { from, macs: this.deps.macs(), list: (from && chosen?.list) ?? null, problem: [from && this.problem, unsaved].filter(Boolean).join(' ') || null }
    }

    /** `ref`: a Mac's id, else its name; null: this Mac's own list, which was never touched. */
    choose(ref: string | null): 'done' | 'unknown' | 'ambiguous' {
        const macs = this.deps.macs()
        const byId = macs.filter((mac) => mac.id === ref)
        const [found, twin] = byId.length ? byId : macs.filter((mac) => shownName(mac.name) === shownName(ref ?? ''))
        if (twin) return 'ambiguous'
        if (ref !== null && !found) return 'unknown'
        this.turn += 1
        if (found?.id !== this.chosen?.id) this.problem = null
        this.save(ref === null ? null : found.id === this.chosen?.id ? this.chosen : { id: found.id })
        this.tell()
        void this.look()
        return 'done'
    }

    /** On a full disk it is in use all the same, and saved with a later look at the other Macs. */
    private save(chosen: Chosen | null): void {
        this.chosen = chosen
        try {
            this.deps.store.set(QUICK_REPLY_SOURCE_KEY, chosen)
            this.isSaved = true
        } catch (error) {
            this.isSaved = false
            console.warn('[quick-replies] could not save whose list is used:', error)
        }
    }

    private tell(): void {
        const now = JSON.stringify(this.view())
        if (now === this.told) return
        this.told = now
        this.deps.onChange()
    }

    /** After every look at the other Macs, and when the group changes. */
    checkGroup(): void {
        if (!this.isSaved) this.save(this.chosen)
        this.tell()
    }

    /** When that Mac was chosen, and with each answer of it to the exchange. What was read last stays in use meanwhile. */
    async look(): Promise<void> {
        const { turn, from } = this
        if (!from || this.reading === turn) return
        this.reading = turn
        const answer = await this.deps.read(from.id, '/v1/quick-replies')
        if (this.reading === turn) this.reading = null
        const name = this.from?.name
        if (turn !== this.turn || !name) return
        const via = answer.ok ? objectOf(objectOf(answer.body).from).name : undefined
        const list = answer.ok ? readList(answer.body) : null
        if (typeof via === 'string') this.problem = `${name} uses the quick replies of ${via}, so there are none of its own to use here.`
        else this.problem = answer.ok ? (list ? null : `${name} answered something this version cannot read.`) : `Last try: ${answer.message}`
        if (list && via === undefined && JSON.stringify(list) !== JSON.stringify(this.chosen!.list)) this.save({ ...this.chosen!, list })
        this.tell()
    }
}
