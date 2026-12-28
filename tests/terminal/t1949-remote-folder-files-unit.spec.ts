import { expect, test } from '@playwright/test'
import fs from 'fs'
import { join } from 'path'
import { RemoteFiles } from '../../src/main/RemoteFiles'
import { sandbox } from './fixtures/fake-ssh-host'

test('T1949 the host folder resolves links without disclosing it or keeping a stale grant', async () => {
    const box = sandbox()
    const session = { host: 'peer', hostOwned: true, cwd: join(box.home, 'first') }
    let move = false
    const files = new RemoteFiles({
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'ctl'), sshBinary: join(box.bin, 'ssh'),
        session: () => ({ ...session }),
        mentioned: async (_, folder) => {
            if (move) session.cwd = join(box.home, 'second')
            return new Set([join(folder!, 'report.md')])
        }
    })
    for (const folder of ['first', 'second']) {
        fs.mkdirSync(join(box.home, folder))
        fs.writeFileSync(join(box.home, folder, 'report.md'), folder)
    }
    const read = () => files.fetch('session', 'report.md')
    const first = await read()
    expect(first.status).toBe('ok')
    expect.soft(JSON.stringify(first)).not.toContain(session.cwd)
    const phone = await files.fetchPhone('session', 'report.md', new AbortController().signal)
    expect(phone.ok && phone.bytes.toString()).toBe('first')
    move = true
    expect.soft(await read()).toMatchObject({ status: 'refused' })
    move = false
    const second = await read()
    expect(second.status === 'ok' && fs.readFileSync(second.path, 'utf8')).toBe('second')
    expect(await files.fetch('session', 'other.md')).toMatchObject({ reason: 'not_mentioned' })
})

test('T1949 a folder update keeps the same file and rejects a different destination on desktop and phone', async () => {
    const box = sandbox()
    const absolute = join(box.home, 'report.md')
    fs.writeFileSync(absolute, 'report')
    let current = { host: 'peer', cwd: box.home }
    let next = current
    const files = new RemoteFiles({
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'ctl'), sshBinary: join(box.bin, 'ssh'),
        session: () => ({ ...current, hostOwned: true }),
        mentioned: async () => {
            current = next
            return new Set([absolute, '~/report.md'])
        }
    })
    for (const raw of [absolute, '~/report.md', '../report.md', 'report.md']) {
        const original = { host: 'peer', cwd: raw === '../report.md' ? join(box.home, 'before') : box.home }
        next = { host: 'peer', cwd: join(box.home, 'after') }
        current = original
        const desktop = await files.fetch('session', raw)
        current = original
        const phone = await files.fetchPhone('session', raw, new AbortController().signal)
        expect.soft(desktop.status, raw).toBe(raw === 'report.md' ? 'refused' : 'ok')
        expect.soft(phone.ok, raw).toBe(raw !== 'report.md')
    }
    next = { ...current, host: 'other' }
    expect((await files.fetch('session', absolute)).status).toBe('refused')
})
