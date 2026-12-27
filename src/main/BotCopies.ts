import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { BOT_COPIES_MAX, readBotCopy, type BotCopy } from '../shared/botCopies'
import { isBotName } from '../shared/bots'
import { HOST_CATALOG_FORGET_MAC_MS, HOST_CATALOG_MESSAGE_BYTES } from '../shared/hostCatalog'
import type { KeptBotCopy } from './botCopyApi'
import { maskBotText, type OwnBots } from './botCopyRows'
import { isCount } from './hostCatalogStore'
import type { HostSessionsHost } from './HostSessions'

/** In `HostCatalog`'s folder: an app from before decision 0041 removes it as it starts. */
export const BOT_COPIES_FILE = 'bot-copies.json'
export const BOT_COPIES_ANSWER_BYTES = 2 * 1024 * 1024
/** What the bots' part of a message takes beside the notes: the names, or the marks held. */
const FRAME_BYTES = 4096
/** When only the times moved, the file is written this often. */
const SAVE_TIMES_MS = 60_000

/** A bot with its owner's fingerprint of it: another one means other notes. */
interface MarkedBot {
    mark: string
    bot: BotCopy
}

/** What a Mac asks another for: that one's own bots, but for the ones it has as they are. */
interface BotsAsked {
    owner: string
    have: string[]
    /** The asker's clock, for itself: an answer can take long, and says how old the notes were when it left. */
    askedAt: number
}

interface BotsGiven {
    /** Every bot there is now, also one that could not be read or does not fit here: the asker lacks its mark and asks again. */
    names: string[]
    changed: MarkedBot[]
    /** How long ago the homes were read, in ms (no clock is compared); absent while anything is missing here. */
    age?: number
}

interface KeptMac {
    name: string
    /** By Remote hosts entry, the address this Mac answered at. */
    at: Record<string, string>
    /** The copies are what its homes held then (this Mac's clock); null: they never came whole. */
    asOf: number | null
    heardAt: number
    bots: MarkedBot[]
}

export interface BotCopiesDeps {
    dir: string
    hosts(): HostSessionsHost[]
    /** This Mac's bots as the group's other Macs keep them; null: they could not be read now. */
    ownBots?(): OwnBots | null
    group?: {
        members(): string[]
        /** `target` is the address the group knows that member by. */
        isAt?(macId: string, target: string): boolean
    }
    now?: () => number
}

const isMark = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{22}$/.test(value)
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value.slice(0, BOT_COPIES_MAX) : [])
const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})

const markOf = (bot: BotCopy): string => createHash('sha256').update(JSON.stringify(bot)).digest('base64url').slice(0, 22)

function readMarkedBots(value: unknown): MarkedBot[] {
    return listOf(value).flatMap((entry) => {
        const { mark, bot } = objectOf(entry)
        const read = readBotCopy(bot, maskBotText)
        return isMark(mark) && read ? [{ mark, bot: read }] : []
    })
}

function readBotsGiven(value: unknown): BotsGiven | null {
    const raw = objectOf(value)
    if (!Array.isArray(raw.names) || !Array.isArray(raw.changed)) return null
    const changed = readMarkedBots(raw.changed)
    const isWhole = isCount(raw.age) && changed.length === raw.changed.length
    return { names: [...new Set(listOf(raw.names).filter(isBotName))], changed, ...(isWhole ? { age: raw.age as number } : {}) }
}

function readKeptMac(value: unknown): KeptMac | null {
    const raw = objectOf(value)
    if (typeof raw.name !== 'string' || !isCount(raw.heardAt)) return null
    const at = Object.fromEntries(Object.entries(objectOf(raw.at)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    return { name: raw.name, at, asOf: isCount(raw.asOf) ? raw.asOf : null, heardAt: raw.heardAt, bots: readMarkedBots(raw.bots) }
}

/** What the lists of a message leave of it. They come first: past the limit it is refused whole. */
const roomBeside = (lists: object): number => HOST_CATALOG_MESSAGE_BYTES - Buffer.byteLength(JSON.stringify(lists)) - FRAME_BYTES

/**
 * The notes of the bots on the group's other Macs, read only (decision 0041). They travel in the exchange of decision 0030
 * and share nothing else with it: whose they are, where that Mac answered and from when they are stands in one file.
 */
export class BotCopies {
    private macs = new Map<string, KeptMac>()
    private unsaved: 'notes' | 'times' | null = null
    private savedAt = 0

    constructor(private readonly deps: BotCopiesDeps, private readonly write: (value: unknown) => void) {}

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    load(): void {
        try {
            const macs = objectOf(objectOf(JSON.parse(fs.readFileSync(path.join(this.deps.dir, BOT_COPIES_FILE), 'utf8'))).macs)
            this.macs = new Map(Object.entries(macs).flatMap(([id, value]): Array<[string, KeptMac]> => {
                const mac = readKeptMac(value)
                return mac ? [[id, mac]] : []
            }))
        } catch (error) {
            // one that does not read is written anew
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.unsaved = 'notes'
        }
    }

    /** The Mac at `host` is a member of the confirmed group, at the address the group knows it by. */
    private isMemberAt(macId: string, host: HostSessionsHost): boolean {
        const { group } = this.deps
        return !!group?.members().includes(macId) && group.isAt?.(macId, host.target) === true
    }

    private marksOf(macId: string): string[] {
        return this.macs.get(macId)?.bots.map(({ mark }) => mark) ?? []
    }

    /** What goes along with `lists` to the Mac that last answered at `host`. */
    ask(macId: string | null, host: HostSessionsHost, lists: object): { bots?: BotsAsked } {
        return macId && this.isMemberAt(macId, host) && roomBeside(lists) >= 0 ? { bots: { owner: macId, have: this.marksOf(macId), askedAt: this.now() } } : {}
    }

    /**
     * This Mac's bots, for a question in the name of `peer`, beside the `lists` of the answer: for a member of the group.
     * Of a question nothing else is read.
     */
    answer(value: unknown, peer: string | null, me: string, lists: object): { bots?: BotsGiven } {
        const { owner, have } = objectOf(value)
        if (owner !== me || !peer || !this.deps.group?.members().includes(peer)) return {}
        const own = this.ownBots()
        let room = Math.min(BOT_COPIES_ANSWER_BYTES, roomBeside(lists))
        if (!own || room < 0) return {}
        const held = new Set(listOf(have))
        const missing = own.bots.map((bot) => ({ mark: markOf(bot), bot })).filter(({ mark }) => !held.has(mark))
        const changed = missing.filter((entry) => {
            const size = Buffer.byteLength(JSON.stringify(entry)) + 1
            const fits = size <= room
            if (fits) room -= size
            return fits
        })
        const isWhole = !own.unread.length && changed.length === missing.length
        return { bots: { names: [...own.bots.map((bot) => bot.id), ...own.unread], changed, ...(isWhole ? { age: Math.max(0, this.now() - own.readAt) } : {}) } }
    }

    private ownBots(): OwnBots | null {
        try {
            return this.deps.ownBots?.() ?? null
        } catch (error) {
            console.warn('[bot-copies] could not read this Mac\'s bots:', error)
            return null
        }
    }

    /** `mac` answered at `host` to `asked`. */
    take(host: HostSessionsHost, mac: { id: string; name: string }, asked: BotsAsked | undefined, value: unknown): void {
        // the person changed that entry while it was asked
        if (!this.deps.hosts().some((other) => other.hostId === host.hostId && other.target === host.target)) return
        for (const [id, other] of this.macs) {
            if (id === mac.id || !(host.hostId in other.at)) continue
            delete other.at[host.hostId]
            this.unsaved = 'notes'
        }
        if (!this.isMemberAt(mac.id, host)) return
        const kept = this.macs.get(mac.id)
        const isAsked = asked?.owner === mac.id
        // it says what to change in the notes that were here then: beside others the next answer counts
        const given = isAsked && asked.have.join() === this.marksOf(mac.id).join() ? readBotsGiven(value) : null
        if (!kept && !given) return
        const next: KeptMac = { ...(kept ?? { asOf: null, bots: [] }), name: mac.name, at: { ...kept?.at, [host.hostId]: host.target }, heardAt: isAsked ? this.now() : kept!.heardAt }
        if (given) {
            const byName = new Map([...next.bots, ...given.changed].map((entry) => [entry.bot.id, entry]))
            next.bots = given.names.flatMap((name) => byName.get(name) ?? [])
            if (given.age !== undefined && next.bots.length === given.names.length) next.asOf = Math.max(0, asked!.askedAt - given.age)
        }
        this.macs.set(mac.id, next)
        const isSame = kept?.at[host.hostId] === host.target && kept.bots.map(({ mark }) => mark).join() === this.marksOf(mac.id).join()
        if (!isSame) this.unsaved = 'notes'
        else this.unsaved ??= 'times'
    }

    private isKept(id: string, mac: KeptMac): boolean {
        return !!this.deps.group?.members().includes(id) && this.deps.hosts().some((host) => host.hostId in mac.at) && this.now() - mac.heardAt <= HOST_CATALOG_FORGET_MAC_MS
    }

    /** Drops the copies of whoever is out of the group, has no entry left or was not heard of for long, and writes what is due. */
    tidy(): void {
        for (const [id, mac] of [...this.macs]) if (!this.isKept(id, mac) && this.macs.delete(id)) this.unsaved = 'notes'
        const now = this.now()
        if (this.unsaved === 'notes' || now < this.savedAt || now - this.savedAt >= SAVE_TIMES_MS) this.save()
    }

    /** Everything known of a Mac goes in one write, so no time stands beside older words. One that fails is tried again. */
    save(): void {
        if (!this.unsaved) return
        try {
            this.write({ macs: Object.fromEntries(this.macs) })
            this.unsaved = null
            this.savedAt = this.now()
        } catch (error) {
            console.warn('[bot-copies] could not keep the notes of bots:', error)
        }
    }

    /**
     * The copies as last received. `asOf`: what they say was true then, by this Mac's clock; null: never taken whole.
     * `goesAt`: they go then unless that Mac is heard of. None of a Mac whose entry has another address now.
     */
    list(): Array<KeptBotCopy & { hostIds: string[] }> {
        return [...this.macs.keys()].flatMap((owner) => this.of(owner) ?? [])
    }

    /** The ones of the bots at a listed host, with the address the caller means; null: none are kept of it. */
    at(host: Pick<HostSessionsHost, 'hostId' | 'target'>): KeptBotCopy[] | null {
        const owner = [...this.macs].find(([id, mac]) => mac.at[host.hostId] === host.target && this.entriesOf(id).includes(host.hostId))?.[0]
        return owner === undefined ? null : this.of(owner)
    }

    private entriesOf(owner: string): string[] {
        const mac = this.macs.get(owner)!
        return this.isKept(owner, mac) ? this.deps.hosts().filter((host) => mac.at[host.hostId] === host.target).map((host) => host.hostId) : []
    }

    private of(owner: string): Array<KeptBotCopy & { hostIds: string[] }> | null {
        const [mac, hostIds] = [this.macs.get(owner)!, this.entriesOf(owner)]
        return hostIds.length ? mac.bots.map(({ mark, bot }) => ({ owner, ownerName: mac.name, hostIds, asOf: mac.asOf, goesAt: mac.heardAt + HOST_CATALOG_FORGET_MAC_MS, mark, bot })) : null
    }
}
