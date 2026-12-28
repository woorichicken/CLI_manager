import { expect, type ElectronApplication, type Locator } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkCapture } from './live'

const owner = 'phone@example.invalid'

export function tailscaleStatus(root: string): string {
    const status = join(root, 'tailscale-status.json')
    writeFileSync(status, JSON.stringify({
        BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] },
        User: { '42': { LoginName: owner } }
    }))
    return status
}

// Same isolated owner and mobile viewport as T212, with the real phone server and Chat page.
export async function openPhone(app: ElectronApplication, port: number) {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, { owner, port }) => {
        const partition = 't1853-phone'
        session.fromPartition(partition).webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1/*'] }, (details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({
            width: 390, height: 844, useContentSize: true, show: false,
            webPreferences: { partition, backgroundThrottling: false }
        })
        void win.loadURL('http://127.0.0.1:' + port + '/')
    }, { owner, port })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 }
    })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    async function tap(target: Locator) {
        await expect(target).toBeInViewport()
        await expect(target).toBeEnabled()
        const box = await target.boundingBox()
        if (!box) throw new Error('Missing touch target')
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    async function capture(name: string) {
        checkCapture(await phone.locator('body').innerText())
        await phone.screenshot({ path: join(process.env.GOLD_OUT!, name + '.png'), animations: 'disabled' })
    }
    return { phone, tap, capture }
}
