import { test, expect } from '@playwright/test'
import { appendFileSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { checkRemoteHost } from '../../src/main/RemoteHostCheck'
import { closeBoxes, ownLogin, sshBox, type SshBox } from './fixtures/ssh-box'

test.describe('T2054 Check over loopback ssh', () => {
    let box: SshBox
    const check = () => checkRemoteHost(box.name, { sshBinary: box.ssh, productName: 'T2054 Test' })
    const knownHosts = () => readFileSync(join(box.home, '.ssh', 'known_hosts'))

    test.beforeEach(async () => {
        box = await sshBox('check-box')
        writeFileSync(join(box.home, '.profile'), 'export PATH=/usr/bin:/bin\n')
    })
    test.afterEach(() => closeBoxes([box]))

    test('Check leaves an unknown host key alone by default and respects the configured policy', async () => {
        ownLogin(box, box, { known: false })
        const before = knownHosts()
        const result = await check()
        expect(knownHosts().equals(before)).toBe(true)
        expect(result).toMatchObject({ connected: false, reason: 'unknown-host-key', error: expect.stringMatching(/^Unknown host key\. .+/) })
        appendFileSync(join(box.root, 'ssh_config'), '  StrictHostKeyChecking accept-new\n')
        expect((await check()).connected).toBe(true)
        expect(knownHosts().equals(before)).toBe(false)
    })

    test('a trusted Mac answers without Linux rows and a changed key stops Check', async () => {
        ownLogin(box, box)
        const before = knownHosts()
        const result = await check()
        expect(result).toMatchObject({ connected: true, cliManager: null })
        if (process.platform === 'linux') expect(result.system?.os).toBe('Linux')
        else {
            expect(result).not.toHaveProperty('git')
            expect(result).not.toHaveProperty('system')
        }
        await box.restart(true)
        expect(await check()).toMatchObject({ connected: false, reason: 'changed-host-key', error: expect.stringMatching(/^Host key changed\. .+/) })
        expect(knownHosts().equals(before)).toBe(true)
    })

    test('the host is known but the login key is refused', async () => {
        ownLogin(box, box)
        writeFileSync(box.keysFile, '')
        expect(await check()).toMatchObject({ connected: false, reason: 'permission-denied', error: expect.stringMatching(/^SSH could not sign in with a key\. .+/) })
    })

    test('a stopped sshd is unreachable', async () => {
        ownLogin(box, box)
        box.stop()
        await expect.poll(check).toMatchObject({ connected: false, reason: 'unreachable', error: expect.stringMatching(/^Host unreachable\. .+/) })
    })
})
