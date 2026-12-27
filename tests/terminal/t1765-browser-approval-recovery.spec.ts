import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ExtensionStorage } from '../../src/main/browser/extensionStorage'
import { PRIVATE_BROWSER_PARTITION } from '../../src/shared/browser'

for (const failure of ['truncated JSON', 'invalid record']) {
    test('T1765 — recover ' + failure + ' without loading earlier approvals or reusing stores', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-approval-recovery-'))
        const name = 'browser-extensions-enabled.json'
        const file = path.join(root, name)
        const copy = randomUUID()
        const source = 'Chrome · Default'
        const extensionId = 'a'.repeat(32)
        const pending = 'b'.repeat(32)
        const settings = path.join(root, 'Partitions', PRIVATE_BROWSER_PARTITION.slice('persist:'.length), 'Local Extension Settings', pending)
        const damaged = failure === 'truncated JSON' ? '{"' : JSON.stringify({
            [copy]: { extensionId, source, digest: '1'.repeat(64) },
            [randomUUID()]: { extensionId: pending, source, removing: true },
            [randomUUID()]: { extensionId: '../bad', source }
        })
        try {
            fs.mkdirSync(settings, { recursive: true })
            fs.writeFileSync(file, damaged)
            const storage = new ExtensionStorage(root, root)
            expect(storage.enabled()).toEqual([])
            expect(fs.existsSync(settings)).toBe(true)
            storage.keepLegacy(copy, extensionId)
            const missing = storage.missingCopies(new Set([copy]))
            expect(missing.map(([, entry]) => entry.extensionId)).toEqual([pending])
            expect(storage.block(copy, extensionId, source)).toMatch(/remove/i)
            expect(storage.block(randomUUID(), pending, source)).toMatch(/remove/i)
            expect(storage.block(randomUUID(), 'c'.repeat(32), source)).toBeUndefined()
            const [orphan, entry] = missing[0]
            storage.save(orphan, { ...entry, removing: true })
            expect(storage.block(randomUUID(), pending, source)).toMatch(/restart/i)
            const backup = fs.readdirSync(root).filter(item => item.startsWith(name + '.'))
            expect(backup).toHaveLength(1)
            expect(fs.readFileSync(path.join(root, backup[0]), 'utf8')).toBe(damaged)
            const restarted = new ExtensionStorage(root, root)
            expect(restarted.enabled()).toEqual([])
            expect(fs.existsSync(settings)).toBe(false)
            expect(restarted.block(randomUUID(), pending, source)).toMatch(/restart/i)
            const wiped: string[] = []
            await restarted.finishRemovals({
                clearStorageData: async ({ origin }: { origin: string }) => { wiped.push(origin) }
            } as unknown as Electron.Session, path.join(root, 'browser-extensions'))
            expect(wiped).toEqual(['chrome-extension://' + pending])
            expect(restarted.block(randomUUID(), pending, source)).toBeUndefined()
            expect(restarted.block(copy, extensionId, source)).toMatch(/remove/i)
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
}
