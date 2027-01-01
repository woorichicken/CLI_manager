import type { BotCopyText } from './botCopies'
import type { BotWebhookList } from './botWebhooks'
import type { BotDetails, BotProfile } from './bots'
import type { BotMemoryView } from './botMemoryTidy'
import type { CronMode } from './autocron'

export const REMOTE_BOTS_REFRESH_MS = 20_000

/** A bot that lives on another Mac (a Remote hosts entry that runs CLI Manager), as this app's sidebar shows it. */
export interface RemoteBotView extends BotProfile {
    name: string
    /** Its session on that Mac — shown here under the same id by slice 3b when it runs in that Mac's terminal host. */
    sessionId: string | null
    needsYou: number
    /** Of those, the ones marked read there; absent: none, or its app does not know of it. */
    needsYouRead?: number
    openItems: number
    /** Its session there is a new conversation owing the bot preamble (BotView.preambleOwed). */
    preambleOwed?: true
    /** Its Mac gave no list since this app started: the row is of the copy here (decision 0041), its state is not known. */
    copy?: true
}

/** Which copy of a bot's notes is here (decision 0041): one with another owner or mark is another one. */
export interface RemoteBotCopied {
    /** The Mac the bot runs on, by its id. */
    owner: string
    /** The fingerprint of the notes. */
    mark: string
    /** What they say was true then; null: not known. It moves on while they stay the same. */
    asOf: number | null
}

/** The notes here of a bot whose Mac cannot be read now (decision 0041): a copy, never saved back. */
export interface RemoteBotCopy extends RemoteBotCopied {
    /** It is dropped then unless that Mac is heard of. */
    goesAt: number
    soul: BotCopyText | null
    memory: BotCopyText | null
}

/** One host's bots: the last answer it gave, and why the last read failed when it did. */
export interface RemoteBotHost {
    hostId: string
    /** The entry's name (also the session folder slice 3b shows its sessions in). */
    hostName: string
    /** The ssh destination slice 3b stores on those sessions as `remote.host`. */
    host: string
    bots: RemoteBotView[]
    /** The Mac at that address, once it said who it is: one Mac can be listed under two. */
    macId?: string
    problem: string | null
    /** The copies kept here now of the bots there; absent: none. */
    copied?: Array<RemoteBotCopied & { name: string }>
    /** This Mac's Control API is off: the host was not asked (decision 0005 — no token read). */
    apiOff?: true
}

/**
 * An Autocron job as the bot screen lists it — this Mac's CronView carries these fields, and another Mac's
 * `GET /v1/crons` is read down to them (each field checked again here, the answer comes from another machine).
 */
export interface BotCronView {
    id: string
    name: string
    summary?: string
    about?: string
    enabled: boolean
    schedule: string
    /** `new` and `attach`: put under the bot (`ownerBot`); it is not woken. */
    mode: CronMode
    agent?: string
    template?: string
    task?: 'tidy'
    prompt: string
    nextRunAt: number | null
    createdBy: string
    problem?: string
    stoppedReason?: string
    apiOff?: boolean
    lastRun: BotCronRunView | null
}

export interface BotCronRunView {
    status: 'started' | 'failed' | 'missed'
    at: number
    trigger: 'scheduled' | 'caught-up' | 'manual'
    note?: string
}

/** Another Mac's bot as its bot screen reads it there: each part with why it could not be read. */
export interface RemoteBotDetails {
    memory: BotMemoryView | null
    /** Null when that Mac's app has no `GET /v1/bots/:name` (older) or the read failed — `problems.details` says. */
    details: BotDetails | null
    crons: BotCronView[] | null
    /** The webhooks of that Mac that wake it: names and limits, never a secret or that Mac's port. */
    webhooks: BotWebhookList | null
    problems: { memory?: string; details?: string; crons?: string; webhooks?: string }
    readAt: number
    /** The ssh destination that was asked. */
    host?: string
    /** Only where the bot's own Mac could not be read; null: that Mac is one of the group and no copy of this bot is here. */
    copy?: RemoteBotCopy | null
}

export type RemoteBotActionResult = { ok: true; message?: string } | { ok: false; message: string }

export type RemoteBotOpenResult = { ok: true; sessionId: string; status: string } | { ok: false; message: string }

/** A remote row's key: the same bot name can live on this Mac and on another one. */
export function remoteBotKey(hostId: string, name: string): string {
    return `${hostId}/${name}`
}
