import type { CronRun, CronView } from './autocron'
import type { SharedItem, SharedKind } from './sharedWork'

/** Another Mac whose jobs, checklists, loops or requests this one knows (decision 0034), as a list says it. */
export interface OwnerMac {
    id: string
    name: string
    /** Its Remote hosts entry here. */
    hostId?: string
    /** The ssh destination its sessions shown here carry. */
    target?: string
    /** It is in Remote hosts here, so it can be asked to change something; else its items are only looked at. */
    direct: boolean
    reachable: boolean
    /** While it does not answer: when it last did (ms), or null. */
    asOf: number | null
}

export interface SharedWorkState<K extends SharedKind> {
    macs: OwnerMac[]
    items: Array<{ owner: string; item: Extract<SharedItem, { kind: K }> }>
}

export type OwnerAnswer<T> = { ok: true; value: T } | { ok: false; message: string }

export type OwnerCronAction = 'run' | 'pause' | 'resume' | 'remove'

/** A job read from its own Mac: whole, with its runs. `rev` goes back with an edit. */
export interface OwnerCronDetail {
    cron: CronView
    runs: CronRun[]
    rev: string
}

/** What a job can be made of on another Mac. */
export interface OwnerCronChoices {
    folders: Array<{ name: string; path: string }>
    bots: string[]
    loops: Array<{ id: string; name: string }>
}
