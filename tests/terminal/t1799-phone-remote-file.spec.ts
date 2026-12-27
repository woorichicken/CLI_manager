import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'

const SESSION = 's-t1799-remote'
const CONVERSATION = '00000000-0000-4000-8000-000000001799'
const SHOTS = process.env.T1799_SHOTS
const COMMENT = 'Please add a stop at the tea house.'
const REPORT = `<!doctype html><meta charset="utf-8"><title>River walk</title>
<style>
body { margin: 28px 22px; color: #263d34; background: #f7f6ee; font: 16px/1.55 system-ui }
h1 { font: 36px Georgia; margin: 8px 0 22px } small { color: #52775c; letter-spacing: .12em }
p { padding: 16px 0; margin: 0; border-top: 1px solid #c6d3c4 }
button { background: #305d4c; color: white; font: inherit; border: 0; padding: 10px 16px; border-radius: 8px }
</style>
<small>WALKING NOTES &nbsp; / &nbsp; 3 KM</small><h1>Along the river</h1>
<p><b>09:00 &nbsp; North gate</b><br>Follow the path beside the willows.</p>
<p><b>09:20 &nbsp; Stone bridge</b><br>Cross the bridge and turn left.</p>
<p><b>09:45 &nbsp; Garden</b><br>Take the steps back to the square.</p>
<button onclick="navigator.clipboard.writeText('${COMMENT}')">Suggest a tea stop</button><img hidden src="map.png">
<script>window.addEventListener('load', () => parent.postMessage({type: 'doc-open', path: '/map.png'}, '*'))</script>`

function seed(box: Sandbox) {
    const project = path.join(box.home, 'proj')
    const transcript = path.join(box.home, '.claude/projects/-h-proj', CONVERSATION + '.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.mkdirSync(path.join(project, 'walk'), { recursive: true })
    fs.writeFileSync(path.join(project, 'walk/report.html'), REPORT)
    fs.copyFileSync(path.join(REPO_ROOT, 'tests/fixtures/phone-doc/a.png'), path.join(project, 'walk/map.png'))
    fs.writeFileSync(path.join(project, 'walk/route.txt'), 'North gate → Stone bridge → Garden\nAPI_TOKEN=abcdefghijklmnop\n')
    fs.writeFileSync(path.join(project, 'walk/private.pem'), 'private')
    const large = path.join(project, 'walk/large.txt')
    fs.writeFileSync(large, '')
    fs.truncateSync(large, 64 * 1024 * 1024 + 1)
    const notes = Array.from({ length: 24 }, (_, i) => `Day ${i + 1} · Walk from the garden to the bridge.`)
    const answer = [
        ...notes.slice(0, 12),
        'Here is the plan for Saturday morning.',
        '[report.html](walk/report.html) and [route.txt](walk/route.txt)',
        '[private.pem](walk/private.pem) · [missing.txt](walk/missing.txt) · [large.txt](walk/large.txt)',
        '[map.png](walk/map.png)',
        ...notes.slice(12)
    ].join('\n\n')
    const entries = ['Plan a walk by the river.', answer].map((text, i) => {
        const role = i ? 'assistant' : 'user'
        return JSON.stringify({
            type: role, uuid: 'turn-' + i, parentUuid: i ? 'turn-0' : null, timestamp: new Date().toISOString(), sessionId: CONVERSATION, cwd: project,
            message: { role, content: i ? [{ type: 'text', text }] : text }
        })
    })
    fs.writeFileSync(transcript, entries.join('\n') + '\n')
    const agent = path.join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        'mkdir -p "$HOME/.claude/sessions"',
        `printf '{"pid":%s,"sessionId":"%s"}' $$ ${CONVERSATION} > "$HOME/.claude/sessions/$$.json"`,
        `exec ${shQuote(process.execPath)} ${shQuote(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript ${shQuote(transcript)} --continue --work-ms 300`
    ].join('\n') + '\n', { mode: 0o755 })
    return { agent, transcript }
}

async function paired({ app, page }: LaunchResult, role: 'drive' | 'watch') {
    const state = await page.evaluate((access) => window.api.startPhonePairing(access), role)
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }, args) => {
        const win = new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true, webPreferences: { partition: args.role, backgroundThrottling: false } })
        void win.loadURL(args.url)
    }, { role, url: `http://127.0.0.1:${state.port}/?session=${SESSION}&view=chat` })
    const phone = await opened
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.getByTestId('phone-pair-code').fill(state.pairing!.code)
    await phone.getByTestId('phone-pair-submit').click()
    await expect(phone.getByTestId('chat-answer').last()).toContainText('report.html', { timeout: 20_000 })
    return { phone, cdp }
}

async function tap(cdp: CDPSession, target: Locator, count = 1) {
    await target.scrollIntoViewIfNeeded()
    const box = (await target.boundingBox())!
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    for (let i = 0; i < count; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
}

async function screen(phone: Page, cdp: CDPSession, width: number, theme: string) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 2, mobile: true })
    await phone.evaluate((value) => localStorage.setItem('phone-theme', value), theme)
    await phone.reload()
    await expect(phone.locator('html')).toHaveAttribute('data-phone-theme', theme)
    const shot = async (state: string) => {
        if (!SHOTS) return
        fs.mkdirSync(SHOTS, { recursive: true })
        await phone.screenshot({ path: path.join(SHOTS, `${theme}-${width}-${state}.png`) })
    }
    await expect(phone.getByTestId('chat-file-link').first()).toBeVisible({ timeout: 7000 })
    return shot
}

async function checkPanel(phone: Page, cdp: CDPSession, box: Sandbox, width: number, theme: string) {
    const shot = await screen(phone, cdp, width, theme)
    const link = (name: string) => phone.getByTestId('chat-file-link').filter({ hasText: name }).first()
    const report = link('report.html')
    await expect(report).toBeVisible({ timeout: 7000 })
    const composer = phone.getByTestId('chat-composer')
    const draft = 'Can we start a little later?'
    await composer.fill(draft)
    await composer.blur()
    await report.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    await phone.waitForTimeout(250)
    const scroll = () => phone.locator('.chat-scroll').first().evaluate((el) => el.scrollTop)
    const before = await scroll()
    expect(before).toBeGreaterThan(0)
    await shot('link')
    const hold = path.join(box.root, 'ssh-hold')
    const offline = path.join(box.root, 'fail-hosts')
    fs.writeFileSync(hold, '')
    fs.writeFileSync(offline, 'june\n')
    let opens = 0
    const countOpen = (req: import('@playwright/test').Request) => {
        if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/phone/remote-file') opens++
    }
    phone.on('request', countOpen)
    try {
        await tap(cdp, report, 2)
        await expect(phone.getByTestId('phone-doc-loading')).toContainText('june')
        await shot('loading')
        fs.unlinkSync(hold)
        await expect(phone.getByTestId('phone-doc-offline')).toContainText('june')
        expect(opens).toBe(1)
        await shot('offline')
    } finally {
        fs.rmSync(hold, { force: true })
        fs.rmSync(offline, { force: true })
    }
    await tap(cdp, phone.getByTestId('phone-doc-retry'))
    const doc = phone.frameLocator('[data-testid="phone-doc-frame"]')
    await expect(doc.locator('h1')).toHaveText('Along the river', { timeout: 10_000 })
    expect(opens).toBe(2)
    phone.off('request', countOpen)
    await expect(phone.getByTestId('phone-file-host')).toContainText('june')
    expect(await phone.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
    await expect(phone.getByTestId('phone-doc-missing')).toContainText(/image/i)
    expect(await doc.locator('body').evaluate(() => self.origin)).toBe('null')
    await expect.poll(() => doc.locator('img').evaluate((img: HTMLImageElement) => img.complete && !img.naturalWidth)).toBe(true)
    await shot('doc')
    await tap(cdp, phone.getByTestId('phone-doc-close'))
    await expect(phone.getByTestId('phone-doc-panel')).toHaveCount(0)
    await expect(composer).toHaveValue(draft)
    expect(await scroll()).toBe(before)
    await tap(cdp, link('route.txt'))
    await expect(phone.getByTestId('phone-file-code')).toContainText('North gate')
    await expect(phone.getByTestId('phone-file-code')).not.toContainText('abcdefghijklmnop')
    await expect(phone.getByTestId('phone-file-masked')).toBeVisible()
    await expect(phone.getByTestId('phone-file-host')).toContainText('june')
    expect(await phone.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
    await shot('file')
    await phone.evaluate(() => history.back())
    await expect(phone.getByTestId('phone-file-panel')).toHaveCount(0)
    await expect(composer).toHaveValue(draft)
    expect(await scroll()).toBe(before)
    for (const [file, reason] of [['private.pem', 'protected'], ['missing.txt', 'not_found'], ['large.txt', 'too_large']]) {
        await tap(cdp, link(file))
        await expect(phone.getByTestId('phone-file-refused')).toHaveAttribute('data-reason', reason)
        await expect(phone.getByTestId('phone-file-retry')).toHaveCount(0)
        await shot(reason)
        await tap(cdp, phone.getByTestId('phone-file-close'))
        await expect(phone.getByTestId('phone-file-panel')).toHaveCount(0)
    }
}

async function withHost(run: (ctx: LaunchResult, box: Sandbox, transcript: string) => Promise<void>, cwd: string | null = '~/proj') {
    test.setTimeout(100_000)
    const box = sandbox()
    let ctx: LaunchResult | undefined
    try {
        const { agent, transcript } = seed(box)
        const local = path.join(box.root, 'local')
        fs.mkdirSync(local)
        const statusFile = path.join(box.root, 'tailscale-status.json')
        fs.writeFileSync(statusFile, '{}')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'w-t1799', name: 'Walks', path: local, sessions: [{ id: SESSION, name: 'River walk', remote: { host: 'june', ...(cwd ? { cwd } : {}), command: agent } }] }],
            {
                settings: { showHomeWorkspace: false, phone: { enabled: true, port: 0 } },
                env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(box.root, 'climanager') }
            }
        )
        const { page, userDataDir } = ctx
        await expect.poll(() => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).workspaces
            .flatMap((w: { sessions: unknown[] }) => w.sessions).find((s: { id: string }) => s.id === SESSION)?.remote?.conversation?.id, { timeout: 25_000 }).toBe(CONVERSATION)
        await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((state) => state.running))).toBe(true)
        await run(ctx, box, transcript)
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
}

test('T1799 a paired phone opens only the tapped remote file and sends comments to its session', async () => {
    await withHost(async (ctx, box, transcript) => {
        const watcher = await paired(ctx, 'watch')
        await expect(watcher.phone.getByTestId('chat-file-link')).toHaveCount(0)
        const { phone, cdp } = await paired(ctx, 'drive')
        await layouts((width, theme) => checkPanel(phone, cdp, box, width, theme))
        await tap(cdp, phone.getByTestId('chat-file-link').filter({ hasText: 'report.html' }).first())
        const button = phone.frameLocator('[data-testid="phone-doc-frame"]').getByRole('button')
        await button.scrollIntoViewIfNeeded()
        const rect = (await button.boundingBox())!
        await cdp.send('Input.synthesizeTapGesture', { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
        await expect(phone.getByTestId('phone-doc-text')).toContainText(COMMENT)
        const send = phone.getByTestId('phone-doc-send')
        await expect(send).toBeEnabled()
        const received = () => fs.readFileSync(transcript, 'utf8')
        expect(received()).not.toContain(COMMENT)
        await tap(cdp, send)
        await expect.poll(() => received().includes(COMMENT), { timeout: 15_000 }).toBe(true)
        expect(received()).toContain('[Phone comment] ~/proj/walk/report.html')
        expect(received()).not.toContain('/doc/')
    })
})

for (const saveOnOpen of [true, false]) {
    test('T1799 paired document reloads ' + (saveOnOpen ? 'with the value kept on opening' : 'from its own button'), async () => {
        await withHost(async (ctx, box) => {
            fs.writeFileSync(path.join(box.home, 'proj/walk/report.html'), `<!doctype html><meta charset="utf-8"><title>Walk</title>
                <h1>River walk</h1><p></p><button onclick="location.reload()">Reload</button>
                <script>
                    const saved = localStorage.getItem('stop')
                    if (${saveOnOpen} && !saved) localStorage.setItem('stop', 'Tea house')
                    document.querySelector('p').textContent = saved || 'Stone bridge'
                </script>`)
            const { phone, cdp } = await paired(ctx, 'drive')
            const shot = await screen(phone, cdp, 390, 'dark')
            const statuses: number[] = []
            phone.on('response', (response) => {
                if (new URL(response.url()).pathname.endsWith('/report.html')) statuses.push(response.status())
            })
            await tap(cdp, phone.getByTestId('chat-file-link').filter({ hasText: 'report.html' }).first())
            const doc = phone.frameLocator('[data-testid="phone-doc-frame"]')
            if (!saveOnOpen) {
                const button = doc.getByRole('button', { name: 'Reload' })
                await button.scrollIntoViewIfNeeded()
                const rect = (await button.boundingBox())!
                await cdp.send('Input.synthesizeTapGesture', { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
            }
            await expect.poll(() => statuses.length).toBe(2)
            expect(statuses).toEqual([200, 200])
            await expect(doc.locator('p')).toHaveText(saveOnOpen ? 'Tea house' : 'Stone bridge')
            expect(await doc.locator('body').evaluate(() => self.origin)).toBe('null')
            await shot(saveOnOpen ? 'saved' : 'reload')
        })
    })
}

async function layouts(run: (width: number, theme: string) => Promise<void>) {
    for (const theme of SHOTS ? ['light', 'dark'] : ['dark']) {
        for (const width of SHOTS ? [344, 390] : [390]) await run(width, theme)
    }
}

test('T1799 the phone cannot reach the serving Mac, then retries the same file', async () => {
    await withHost(async ctx => {
        const { phone, cdp } = await paired(ctx, 'drive')
        const network = (offline: boolean) => cdp.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
        await layouts(async (width, theme) => {
            const shot = await screen(phone, cdp, width, theme)
            await network(true)
            try {
                await tap(cdp, phone.getByTestId('chat-file-link').filter({ hasText: 'route.txt' }).first())
                const status = phone.getByTestId('phone-file-offline')
                await expect(status).toContainText('The Mac is not answering')
                await expect(status).not.toContainText('june')
                await shot('phone-offline')
            } finally {
                await network(false)
            }
            await tap(cdp, phone.getByTestId('phone-file-retry'))
            await expect(phone.getByTestId('phone-file-code')).toContainText('Stone bridge')
            await tap(cdp, phone.getByTestId('phone-file-close'))
            await expect(phone.getByTestId('phone-file-panel')).toHaveCount(0)
        })
    })
})

test('T1799 the remote session has no working folder for a relative link', async () => {
    await withHost(async ctx => {
        const { phone, cdp } = await paired(ctx, 'drive')
        await layouts(async (width, theme) => {
            const shot = await screen(phone, cdp, width, theme)
            await tap(cdp, phone.getByTestId('chat-file-link').filter({ hasText: 'route.txt' }).first())
            await expect(phone.getByTestId('phone-file-refused')).toHaveAttribute('data-reason', 'unknown_cwd')
            await expect(phone.getByTestId('phone-file-refused')).toContainText(/folder.*absolute path/i)
            await shot('unknown-cwd')
        })
    }, null)
})

test('T1799 explains the host requirement, folder boundary and temporary refusals', async () => {
    await withHost(async (ctx, box) => {
        const { phone, cdp } = await paired(ctx, 'drive')
        const route = phone.getByTestId('chat-file-link').filter({ hasText: 'route.txt' }).first()
        const python = path.join(box.bin, 'python3')
        const file = path.join(box.home, 'proj/walk/route.txt')
        fs.unlinkSync(file)
        fs.symlinkSync('/etc/hosts', file)
        await layouts(async (width, theme) => {
            const shot = await screen(phone, cdp, width, theme)
            const check = async (reason: string, message: RegExp) => {
                await tap(cdp, route)
                const status = phone.getByTestId('phone-file-refused').or(phone.getByTestId('phone-file-offline'))
                await expect(status).toBeVisible()
                expect.soft(await status.getAttribute('data-reason'), reason).toBe(reason)
                expect.soft(await status.innerText(), reason).toMatch(message)
                expect.soft(await phone.getByTestId('phone-file-retry').count(), reason).toBe(reason === 'busy' ? 1 : 0)
                await shot(reason)
                await tap(cdp, phone.getByTestId('phone-file-close'))
                await expect(phone.getByTestId('phone-file-panel')).toHaveCount(0)
            }
            fs.writeFileSync(python, '#!/bin/sh\nexit 127\n', { mode: 0o755 })
            await check('no_python', /june.*Python 3/)
            fs.unlinkSync(python)
            await check('outside_roots', /Outside the home folder/)
            for (const [reason, message] of [
                ['busy', 'Another file is being transferred. Try again in a moment.'],
                ['session_changed', 'The session’s Mac or folder changed. Open the file again.'],
                ['unknown_session', 'That session is gone from the Mac.']
            ]) {
                await phone.route('**/api/phone/remote-file', request => request.fulfill({ status: 409, json: { status: 'refused', reason, message } }), { times: 1 })
                await check(reason, new RegExp(message))
            }
        })
    })
})

test('T1799 a busy picture offers Retry and then displays the image', async () => {
    await withHost(async ctx => {
        const { phone, cdp } = await paired(ctx, 'drive')
        await layouts(async (width, theme) => {
            const shot = await screen(phone, cdp, width, theme)
            await phone.route('**/api/phone/remote-file/raw?*', request => request.fulfill({
                status: 429, json: { status: 'refused', reason: 'busy', message: 'Another file is being transferred. Try again in a moment.' }
            }), { times: 1 })
            await tap(cdp, phone.getByTestId('chat-file-link').filter({ hasText: 'map.png' }).first())
            const status = phone.getByTestId('phone-file-refused').or(phone.getByTestId('phone-file-offline'))
            await expect(status).toBeVisible()
            expect(await status.getAttribute('data-reason')).toBe('busy')
            await expect(status).not.toContainText('The Mac is not answering')
            await shot('picture-busy')
            await tap(cdp, phone.getByTestId('phone-file-retry'))
            const image = phone.getByTestId('phone-file-image')
            await expect(image).toBeVisible()
            await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
            await expect(phone.getByTestId('phone-file-save')).toHaveAttribute('href', /&download=1$/)
            await tap(cdp, phone.getByTestId('phone-file-close'))
            await expect(phone.getByTestId('phone-file-panel')).toHaveCount(0)
        })
    })
})
