import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, test } from '@playwright/test'
import { RemoteFiles } from '../../src/main/RemoteFiles'

/** An «ssh» that runs the script on this machine, with a home of its own; a copy waits until `go` is there. */
function setup() {
    const root = mkdtempSync(path.join(tmpdir(), 't1308-'))
    const home = path.join(root, 'home')
    mkdirSync(home)
    writeFileSync(path.join(home, 'report.md'), 'the report')
    const ssh = path.join(root, 'ssh')
    writeFileSync(ssh, `#!/bin/sh
for last; do :; done
case "$last" in *"exec cat --"*) : > "${root}/copying"; while [ ! -e "${root}/go" ]; do sleep 0.05; done ;; esac
HOME="${home}" SHELL=/bin/sh exec /bin/sh -c "$last"
`)
    chmodSync(ssh, 0o755)
    let open = true
    const dir = path.join(root, 'copies')
    const files = new RemoteFiles({
        dir, controlDir: path.join(root, 'control'), sshBinary: ssh,
        session: () => (open ? { host: 'fakehost' } : null),
        mentioned: async () => new Set(['~/report.md'])
    })
    return {
        dir, files,
        copying: () => existsSync(path.join(root, 'copying')),
        letGo: () => writeFileSync(path.join(root, 'go'), ''),
        close: () => { open = false; files.forget('s-1') },
        showAgain: () => { open = true }
    }
}

test('T1308 a file still being copied when its session closes is not left on this Mac', async () => {
    const { files, dir, copying, letGo, close } = setup()
    const asked = files.fetch('s-1', '~/report.md')
    await expect.poll(copying, { timeout: 10_000 }).toBe(true)
    close()
    letGo()
    expect(await asked).toMatchObject({ status: 'refused' })
    expect(existsSync(path.join(dir, 's-1'))).toBe(false)
})

test('T1308 an open session gets its copy, and closing takes it away', async () => {
    const { files, dir, letGo, close } = setup()
    letGo()
    const got = await files.fetch('s-1', '~/report.md')
    if (got.status !== 'ok') throw new Error(JSON.stringify(got))
    expect(readFileSync(got.path, 'utf8')).toBe('the report')
    close()
    expect(existsSync(path.join(dir, 's-1'))).toBe(false)
})

test('T1308 closed and shown again under its id meanwhile: the copy comes, and goes with the session', async () => {
    const { files, dir, copying, letGo, close, showAgain } = setup()
    const asked = files.fetch('s-1', '~/report.md')
    await expect.poll(copying, { timeout: 10_000 }).toBe(true)
    close()
    showAgain()
    letGo()
    expect(await asked).toMatchObject({ status: 'ok' })
    close()
    expect(existsSync(path.join(dir, 's-1'))).toBe(false)
})
