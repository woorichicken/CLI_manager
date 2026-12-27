import type { CronRun, CronView } from './autocron'
import type { SharedItem, SharedKind } from './sharedWork'

/** Another Mac whose jobs, checklists, loops or requests this one knows (decision 0034), as a list says it. */
export interface OwnerMac {
    id: string
    name: string
    displayName?: string
    /** Its Remote hosts entries here: one Mac can be listed under two names. */
    hostIds: string[]
    /** It is in Remote hosts here, so it can be asked to change something; else its items are only looked at. */
    direct: boolean
    reachable: boolean
    /** Its app is from before decision 0034: it lists nothing here and takes no change from here. */
    older: boolean
    /** While it does not answer: when it last did (ms), or null. */
    asOf: number | null
}

export function ownerMacName(mac: Pick<OwnerMac, 'name' | 'displayName'>): string {
    return mac.displayName ?? mac.name
}

export interface SharedWorkState<K extends SharedKind> {
    macs: OwnerMac[]
    items: Array<{ owner: string; item: Extract<SharedItem, { kind: K }> }>
}

export type OwnerAnswer<T> = { ok: true; value: T } | { ok: false; message: string; /** The item is not the one that was looked at. */ changed?: true; /** Sent, and no answer came back: it may have been done. */ unknown?: true }

export type OwnerCronAction = 'run' | 'pause' | 'resume' | 'remove'

/** A job read from its own Mac: whole, with its runs. `rev` goes back with an edit. */
export interface OwnerCronDetail {
    cron: CronView
    /** Null: the job was read and its runs were not. */
    runs: CronRun[] | null
    rev: string
}

/** What a job can be made of on another Mac. */
export interface OwnerCronChoices {
    folders: Array<{ name: string; path: string }>
    /** Null: that Mac did not say. */
    bots: string[] | null
    loops: Array<{ id: string; name: string }> | null
}
