import { randomUUID } from 'crypto'
import { checkRemoteHostInput, cliManagerReadyToTurnOn, readRemoteHosts, remoteHostDestination, type RemoteHost, type RemoteHostCheckResult, type RemoteHostInput, type RemoteHostInputError } from '../shared/remoteHosts'

export const REMOTE_HOSTS_KEY = 'remoteHosts'
/** Main → every window when the list changes, so Settings and an open New session dialog follow it. */
export const REMOTE_HOSTS_CHANNEL = 'remote-hosts-changed'

/** The slice of electron-store this needs; a plain object stands in for it in unit tests. */
export interface RemoteHostKeyStore {
    get(key: string): unknown
    set(key: string, value: unknown): void
}

export type RemoteHostResult = { ok: true; host: RemoteHost } | { ok: false; error: RemoteHostInputError | 'not_found' }

/**
 * Settings › Remote hosts (decision 0021): the app's own list of hosts for remote sessions. It is saved
 * through its own calls, never through the Settings window's Save (that window writes `settings` whole).
 * Editing, turning off or deleting an entry never touches a session: a session keeps its own destination.
 */
export class RemoteHostStore {
    constructor(
        private readonly store: RemoteHostKeyStore,
        private readonly onChange?: (hosts: RemoteHost[]) => void
    ) {}

    list(): RemoteHost[] {
        return readRemoteHosts(this.store.get(REMOTE_HOSTS_KEY))
    }

    /** `addedBy: 'api'` marks an entry the Control API added — it may later edit or delete only those. */
    add(input: RemoteHostInput, now = Date.now(), addedBy?: 'api'): RemoteHostResult {
        const hosts = this.list()
        const checked = checkRemoteHostInput(input, hosts)
        if (!checked.ok) return checked
        const host: RemoteHost = { id: randomUUID(), ...checked.fields, createdAt: now, ...(addedBy ? { addedBy } : {}) }
        this.write([...hosts, host])
        return { ok: true, host }
    }

    /** Fields left out keep their value; `defaultCwd: ''` clears the folder. */
    update(id: string, input: RemoteHostInput, now = Date.now()): RemoteHostResult {
        const hosts = this.list()
        const current = hosts.find((host) => host.id === id)
        if (!current) return { ok: false, error: 'not_found' }
        const checked = checkRemoteHostInput(input, hosts, current)
        if (!checked.ok) return checked
        const host: RemoteHost = {
            id,
            ...checked.fields,
            createdAt: current.createdAt,
            updatedAt: now,
            ...(current.addedBy ? { addedBy: current.addedBy } : {})
        }
        this.write(hosts.map((entry) => (entry.id === id ? host : entry)))
        return { ok: true, host }
    }

    /**
     * A ready Check's «Open new sessions in CLI Manager» (decision 0024, 2026-12-15): on only while nobody has chosen
     * and the entry still points where the Check went — an edit during the Check wins.
     */
    turnOnCliManager(id: string, checkedDestination: string, now = Date.now()): boolean {
        const hosts = this.list()
        const current = hosts.find((host) => host.id === id)
        if (!current || current.runsCliManager !== undefined || remoteHostDestination(current.target) !== checkedDestination) return false
        this.write(hosts.map((entry) => (entry.id === id ? { ...entry, runsCliManager: true, updatedAt: now } : entry)))
        return true
    }

    remove(id: string): boolean {
        const hosts = this.list()
        const next = hosts.filter((host) => host.id !== id)
        if (next.length === hosts.length) return false
        this.write(next)
        return true
    }

    private write(hosts: RemoteHost[]): void {
        this.store.set(REMOTE_HOSTS_KEY, hosts)
        this.onChange?.(hosts)
    }
}

/**
 * Runs a Check for an entry and applies what it may change: a ready host turns «Open new sessions in CLI Manager» on
 * when nobody chose (decision 0024, 2026-12-15). Settings' Check and the Control API's check both come through here.
 */
export async function checkHostEntry(
    entry: RemoteHost,
    store: Pick<RemoteHostStore, 'turnOnCliManager'> | undefined,
    run: (destination: string) => Promise<RemoteHostCheckResult>
): Promise<RemoteHostCheckResult> {
    const destination = remoteHostDestination(entry.target)
    if (!destination) return { connected: false, error: 'Not a valid ssh destination.', tookMs: 0 }
    const result = await run(destination)
    if (store && cliManagerReadyToTurnOn(entry, result) && store.turnOnCliManager(entry.id, destination)) return { ...result, turnedOnCliManager: true }
    return result
}
