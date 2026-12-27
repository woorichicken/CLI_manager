import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PRIVATE_BROWSER_PARTITION } from '../../shared/browser'

export const EXTENSION_COPY = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export const EXTENSION_ID = /^[a-p]{32}$/
const EXTENSION_STORES = ['Local Extension Settings', 'Sync Extension Settings', 'Managed Extension Settings']
const LEGACY_SOURCE = 'Earlier copy (source unknown)'

type Approval = {
    extensionId: string
    source: string
    digest?: string
    removing?: boolean
}

export function extensionIdFor(key: unknown, folder: string): string {
    let input: Buffer
    if (key === undefined) {
        input = process.platform === 'win32'
            ? Buffer.from(folder.replace(/^[a-z]:/, drive => drive.toUpperCase()), 'utf16le')
            : Buffer.from(folder)
    } else {
        if (typeof key !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(key)) throw new Error('Invalid extension key')
        input = Buffer.from(key, 'base64')
        if (input.length === 0 || input.toString('base64').replace(/=+$/, '') !== key.replace(/=+$/, '')) throw new Error('Invalid extension key')
    }
    return createHash('sha256').update(input).digest('hex').slice(0, 32)
        .replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)))
}

function extensionStores(partitions: string): string[] {
    const partition = join(partitions, PRIVATE_BROWSER_PARTITION.slice('persist:'.length))
    for (const parent of [partitions, partition]) {
        const info = lstatSync(parent, { throwIfNoEntry: false })
        if (info && !info.isDirectory()) throw new Error('Invalid partition directory')
    }
    return EXTENSION_STORES.flatMap(store => {
        const parent = join(partition, store)
        const info = lstatSync(parent, { throwIfNoEntry: false })
        if (!info) return []
        if (!info.isDirectory()) throw new Error('Invalid extension store')
        return [parent]
    })
}

export async function clearExtensionOrigin(partition: Electron.Session, id: string): Promise<void> {
    if (!EXTENSION_ID.test(id)) throw new Error('Invalid extension ID')
    await partition.clearStorageData({ origin: 'chrome-extension://' + id })
}

export class ExtensionStorage {
    private approvals = new Map<string, Approval>()
    private readonly cleaned = new Set<string>()
    private readonly file: string
    private readonly partitions: string
    private invalid = false

    constructor(userData: string, sessionData: string) {
        this.file = join(userData, 'browser-extensions-enabled.json')
        this.partitions = join(sessionData, 'Partitions')
        let raw: string
        try {
            raw = readFileSync(this.file, 'utf8')
        } catch (error) {
            this.invalid = (error as NodeJS.ErrnoException).code !== 'ENOENT'
            return
        }
        try {
            const saved = JSON.parse(raw)
            if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error()
            for (const [id, row] of Object.entries(saved) as [string, Approval | string][]) {
                if (!EXTENSION_COPY.test(id)) throw new Error()
                if (typeof row === 'string') continue
                if (!row || typeof row.extensionId !== 'string' || !EXTENSION_ID.test(row.extensionId) ||
                    typeof row.source !== 'string' || !row.source.trim() ||
                    (row.removing !== undefined && typeof row.removing !== 'boolean') ||
                    (row.digest !== undefined && (row.removing || typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest)))) throw new Error()
                this.approvals.set(id, row)
            }
        } catch {
            this.approvals.clear()
            try {
                renameSync(this.file, this.file + '.corrupt-' + randomUUID())
            } catch {
                this.invalid = true
            }
            return
        }
        for (const [id, row] of this.approvals) {
            if (!row.removing) continue
            try {
                for (const parent of extensionStores(this.partitions)) {
                    rmSync(join(parent, row.extensionId), { recursive: true, force: true })
                }
                this.cleaned.add(id)
            } catch {
                continue
            }
        }
    }

    async finishRemovals(partition: Electron.Session, root: string): Promise<void> {
        for (const id of this.cleaned) {
            const row = this.approvals.get(id)!
            try {
                await clearExtensionOrigin(partition, row.extensionId)
                rmSync(join(root, id), { recursive: true, force: true })
                this.save(id)
            } catch {
                continue
            }
        }
    }

    enabled(): [string, Approval][] {
        return Array.from(this.approvals).filter(([, row]) => row.digest && !row.removing)
    }

    get(id: string): Approval | undefined {
        return this.approvals.get(id)
    }

    keepLegacy(id: string, extensionId: string): void {
        if (!this.approvals.has(id)) this.approvals.set(id, { extensionId, source: LEGACY_SOURCE })
    }

    recognized(extensionId: string): boolean {
        return Array.from(this.approvals.values()).some(row => row.extensionId === extensionId)
    }

    missingCopies(installed: Set<string>): [string, Approval][] {
        for (const parent of extensionStores(this.partitions)) {
            for (const id of readdirSync(parent)) {
                if (EXTENSION_ID.test(id) && !this.recognized(id)) this.keepLegacy(randomUUID(), id)
            }
        }
        return Array.from(this.approvals).filter(([id, row]) => !row.removing && !installed.has(id))
    }

    block(id: string, extensionId: string, source: string): string | undefined {
        if (this.invalid || !EXTENSION_ID.test(extensionId)) return 'Unable to verify extension data. Check the approvals file.'
        const current = this.get(id)
        if (current?.source === LEGACY_SOURCE) return 'Remove the earlier copy before enabling an extension from a known source.'
        if (current && current.extensionId !== extensionId) return 'The extension ID changed. Remove the earlier copy first.'
        for (const [copy, row] of this.approvals) {
            if (row.extensionId !== extensionId) continue
            if (row.removing) return 'Restart CLI Manager to finish removing this extension’s data.'
            if (copy !== id && row.source !== source) return 'Remove the copy from the other source before enabling this extension.'
        }
        if (!this.recognized(extensionId) && extensionStores(this.partitions).some(parent =>
            lstatSync(join(parent, extensionId), { throwIfNoEntry: false })
        )) return 'Remove the earlier extension data first.'
    }

    save(id: string, row?: Approval): void {
        if (this.invalid || !EXTENSION_COPY.test(id) || (row && !EXTENSION_ID.test(row.extensionId))) throw new Error('Invalid extension record')
        const updated = new Map(this.approvals)
        if (row) updated.set(id, row)
        else updated.delete(id)
        const temporary = this.file + '.' + process.pid + '.tmp'
        writeFileSync(temporary, JSON.stringify(Object.fromEntries(updated)), { mode: 0o600 })
        renameSync(temporary, this.file)
        this.approvals = updated
    }
}
