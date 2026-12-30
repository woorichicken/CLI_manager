import { expect, test, type Page } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { PHONE_API, PHONE_IMAGE_PREVIEW_BYTES } from '../../src/shared/phone'
import { shQuote } from '../../src/shared/remoteSession'
import { openComponentPage } from './fixtures/component-page'
import { sandbox } from './fixtures/fake-ssh-host'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT } from './helpers'

const SESSION = 'river'
const CONVERSATION = '00000000-0000-4000-8000-000000002066'

async function shot(page: Page, name: string) {
    const dir = process.env.T2066_SHOTS
    if (dir) await page.screenshot({ path: path.join(dir, `${process.env.T2066_LABEL ?? 'after'}-chat-${name}.png`) })
}

async function paired({ app, page }: LaunchResult, role: 'drive' | 'watch') {
    const state = await page.evaluate((access) => window.api.startPhonePairing(access), role)
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow }, args) => {
        const win = new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true, webPreferences: { partition: args.role, backgroundThrottling: false } })
        void win.loadURL(args.url)
    }, { role, url: `http://127.0.0.1:${state.port}/?session=${SESSION}&view=chat` })
    const phone = await opened
    let remoteReads = 0
    phone.on('request', request => {
        if (new URL(request.url()).pathname.startsWith(PHONE_API.remoteFile)) remoteReads++
    })
    await phone.getByTestId('phone-pair-code').fill(state.pairing!.code)
    await phone.getByTestId('phone-pair-submit').click()
    await expect(phone.getByTestId('chat-answer').last()).toContainText('River walk', { timeout: 20_000 })
    return { phone, remoteReads: () => remoteReads }
}

test('T2066 a pasted @ picture opens from the Mac bubble and the phone link', () => checkPictures('picture'))
test('T2066 a link selection keeps the original words on the Mac and phone', () => checkPictures('selection'))
test('T2066 remote uploads open in the Mac preview and temporary attachments stay chips', () => checkPictures('multiple'))
test('T2066 a picture that grows after the size check stays a link', () => checkPictures('grow'))
test('T2066 a delayed automatic read leaves the clicked preview and its copy alone', () => checkPictures('late'))
test('T2066 a picture removed from the conversation during a read is not returned', () => checkPictures('removed'))

async function checkPictures(mode: 'picture' | 'selection' | 'multiple' | 'grow' | 'late' | 'removed') {
    const pasted = mode !== 'multiple'
    const box = sandbox()
    let ctx: LaunchResult | undefined
    try {
        const folder = path.join(box.home, '.climanager/chat-attachments/2026-12-30')
        fs.mkdirSync(folder, { recursive: true })
        const [picture, missing, large, broken] = Array.from({ length: 4 }, (_, i) => path.join(folder, `1798589000000-abcdef0${i}.png`))
        fs.copyFileSync(path.join(REPO_ROOT, 'build/icons/256x256.png'), picture)
        const stored = path.join(box.home, 'tmp/climanager-chat/2026-12-30', '1798589000000-abcdef05.png')
        const tall = path.join(folder, '1798589000000-abcdef06.png')
        const notes = path.join(folder, 'notes.txt')
        const quoted = picture.replace('/.climanager/', '/remote team/.climanager/')
        fs.mkdirSync(path.dirname(stored), { recursive: true })
        fs.copyFileSync(picture, stored)
        fs.writeFileSync(notes, 'River walk')
        fs.writeFileSync(large, '')
        fs.truncateSync(large, PHONE_IMAGE_PREVIEW_BYTES + 1)
        fs.writeFileSync(broken, 'unreadable picture')
        const project = path.join(box.home, 'proj')
        fs.mkdirSync(project)
        const transcript = path.join(box.home, '.claude/projects/-h-proj', CONVERSATION + '.jsonl')
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        const upload = picture.replace(box.home, '/Users/test')
        // In the removal case the test calls the picture IPC itself, without a second read from the bubble.
        const message = `${mode === 'removed' ? '' : '@'}${upload}\nWhich route follows the river?` + (mode === 'selection' ? `\nsee @${upload} please` : '')
        if (mode === 'selection') fs.unlinkSync(picture)
        // Pause the first automatic response after the host has measured (grow) or read (late) the picture.
        const ssh = path.join(box.bin, 'host-ssh')
        const host = shQuote(path.join(box.bin, 'ssh'))
        const gate = path.join(box.root, 'response')
        fs.writeFileSync(ssh, [
            '#!/bin/bash',
            `from=${shQuote(upload)}`, `to=${shQuote(picture)}`,
            'set -- "${@//$from/$to}"',
            ...(mode === 'grow' || mode === 'late' || mode === 'removed' ? [
                `gate=${shQuote(gate)}`,
                'if [[ "$*" == *"$to"* && ( "$*" == *CLIM-RF-* || "$*" == *CLIM-PHONE-* ) ]]; then',
                mode === 'grow' ? '  mkdir "$gate.probe" 2>/dev/null && {' : '  mkdir "$gate.probe" 2>/dev/null || {',
                '    if mkdir "$gate" 2>/dev/null; then',
                `      ${host} "$@" > "$gate/data" || exit 1`,
                mode === 'grow' ? '      printf x >> "$to"' : '      touch "$gate/ready"; for i in {1..300}; do [ -f "$gate/go" ] && break; sleep 0.05; done',
                '      exec cat "$gate/data"',
                '    fi',
                '  }',
                'fi'
            ] : []),
            `exec ${host} "$@"`
        ].join('\n') + '\n', { mode: 0o755 })
        const turns = pasted ? [message, 'River walk follows the water.'] : [`@${picture} @${stored} @${tall} Compare the two routes.\n@${missing} @${large} @${broken}\n@"${quoted}"`, `River walk\n\n${picture}\n${notes}`]
        fs.writeFileSync(transcript, turns.map((text, i) => {
            const role = i ? 'assistant' : 'user'
            return JSON.stringify({ type: role, uuid: 'turn-' + i, parentUuid: i ? 'turn-0' : null, timestamp: new Date().toISOString(),
                sessionId: CONVERSATION, cwd: project, message: { role, content: [{ type: 'text', text }] } })
        }).join('\n') + '\n')
        const agent = path.join(box.home, 'agent.sh')
        fs.writeFileSync(agent, [
            '#!/bin/sh',
            'mkdir -p "$HOME/.claude/sessions"',
            `printf '{"pid":%s,"sessionId":"%s"}' $$ ${CONVERSATION} > "$HOME/.claude/sessions/$$.json"`,
            `exec ${shQuote(process.execPath)} ${shQuote(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript ${shQuote(transcript)} --continue`
        ].join('\n') + '\n', { mode: 0o755 })
        const statusFile = path.join(box.root, 'status.json')
        fs.writeFileSync(statusFile, '{}')
        ctx = await launchAppWithWorkspaces(
            [{ id: 'walks', name: 'Walks', path: box.root, sessions: [{ id: SESSION, name: 'River walk', remote: { host: 'studio', cwd: '~/proj', command: agent } }] }],
            {
                settings: { showHomeWorkspace: false, phone: { enabled: true, port: 0 }, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } },
                env: { CLIMANAGER_TEST_SSH: ssh, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(box.root, 'climanager') }
            }
        )
        const { app, page } = ctx
        const png = await page.evaluate(() => {
            const canvas = document.createElement('canvas')
            canvas.width = 120
            canvas.height = 3600
            const paint = canvas.getContext('2d')!
            paint.fillStyle = 'steelblue'
            paint.fillRect(0, 0, canvas.width, canvas.height)
            return canvas.toDataURL().split(',')[1]
        })
        fs.writeFileSync(tall, Buffer.from(png, 'base64'))
        await page.locator(`[data-session-item="${SESSION}"]`).first().click()
        await page.getByTestId('view-toggle-chat').click()
        const bubble = (p: Page) => p.getByTestId('chat-user-text').filter({ hasText: pasted ? 'Which route' : 'Compare the two routes.' }).first()
        const pictures = (p: Page) => bubble(p).locator('img')
        await expect(bubble(page)).toBeVisible({ timeout: 25_000 })
        const copies = path.join(ctx.userDataDir, 'remote-files', SESSION)
        if (mode === 'removed') {
            await expect(bubble(page).getByTestId('chat-file-link')).toHaveText(upload)
            const read = page.evaluate(([id, path]) => window.api.readRemoteChatPicture(id, path).then(value => value === null), [SESSION, upload])
            try {
                await expect.poll(() => fs.existsSync(path.join(gate, 'ready')), { timeout: 7000 }).toBe(true)
                fs.writeFileSync(transcript, fs.readFileSync(transcript, 'utf8').replace(upload, 'Removed'))
                await expect(bubble(page)).toContainText('Removed', { timeout: 10000 })
            } finally {
                fs.writeFileSync(path.join(gate, 'go'), '')
            }
            expect(await read, 'the conversation no longer names the picture').toBe(true)
            return
        }
        if (mode === 'grow') {
            await expect.poll(() => fs.existsSync(path.join(gate, 'data'))).toBe(true)
            await expect(bubble(page).getByTestId('chat-file-link')).toHaveText(upload, { timeout: 5000 })
            expect(fs.existsSync(copies)).toBe(false)
            return
        }
        if (mode === 'late') {
            await expect.poll(() => fs.existsSync(path.join(gate, 'ready')), { timeout: 7000 }).toBe(true)
            fs.copyFileSync(tall, picture)
            await bubble(page).getByTestId('chat-attachment-image').click()
            const preview = page.getByTestId('chat-file-preview')
            const opened = preview.locator('img').first()
            await expect(opened).toHaveJSProperty('naturalHeight', 3600)
            const local = (await preview.getAttribute('data-path'))!
            fs.writeFileSync(path.join(gate, 'go'), '')
            await expect(pictures(page)).toHaveJSProperty('naturalHeight', 256)
            await expect(opened).toHaveJSProperty('naturalHeight', 3600)
            expect(fs.readFileSync(local).equals(fs.readFileSync(tall))).toBe(true)
            return
        }
        await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then(state => state.running))).toBe(true)
        const phones = [await paired(ctx, 'watch'), await paired(ctx, 'drive')]
        if (pasted) {
            for (const { phone } of phones) {
                await expect(bubble(phone)).toHaveText(message)
                await expect(pictures(phone)).toHaveCount(0)
            }
            const { phone } = phones[1]
            await expect.poll(() => phone.evaluate(() => innerWidth)).toBe(390)
            if (mode === 'selection') {
                for (const [name, screen] of [['mac', page], ['390', phone]] as const) {
                    const words = bubble(screen).locator('[data-chat-message-words]')
                    await expect(words.getByTestId('chat-file-link')).toHaveCount(2)
                    const selected = await words.evaluate(el => {
                        const selection = getSelection()!
                        selection.selectAllChildren(el)
                        const text = selection.toString()
                        selection.removeAllRanges()
                        return text
                    })
                    if (process.env.T2066_SHOTS) console.log(name, JSON.stringify(selected))
                    expect.soft(selected, name).toBe(message)
                    await shot(screen, name + '-selection')
                }
                return
            }
            await shot(phone, '390')
            await expect.soft(pictures(page)).toHaveCount(1, { timeout: 7000 })
            expect(fs.existsSync(copies), 'automatic picture leaves no disk copy').toBe(false)
            for (const width of [1440, 900]) {
                await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html'))!.setSize(width, 830), width)
                await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
                await shot(page, String(width))
            }
            for (const { remoteReads } of phones) expect(remoteReads()).toBe(0)
            const link = bubble(phone).getByTestId('chat-file-link')
            await expect(link).toHaveText(upload)
            await link.click()
            const opened = phone.getByTestId('phone-file-image')
            await expect(opened).toBeVisible({ timeout: 10000 })
            await expect(opened).toHaveJSProperty('naturalWidth', 256)
            await expect(phone.getByTestId('phone-file-name')).toHaveText(path.basename(upload))
            await shot(phone, '390-open')
            const selected = await bubble(page).locator('[data-chat-message-words]').evaluate(el => {
                const selection = getSelection()!
                selection.selectAllChildren(el)
                const text = selection.toString()
                selection.removeAllRanges()
                Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true,
                    value: async (value: string) => { document.body.dataset.testClipboard = value } })
                return text
            })
            expect(selected).toBe(message)
            await page.getByTestId('chat-copy-mine').first().click()
            await expect(page.locator('body')).toHaveAttribute('data-test-clipboard', message)
            await pictures(page).click()
            const preview = page.getByTestId('chat-file-preview')
            await expect(preview.locator('img').first()).toHaveJSProperty('naturalWidth', 256, { timeout: 10000 })
            await expect(preview).toHaveAttribute('data-path', new RegExp(path.basename(upload) + '$'))
            await shot(page, '900-open')
            return
        }
        for (const { phone } of phones) {
            await expect(bubble(phone)).toContainText(picture)
            await expect(bubble(phone)).toContainText(`@"${quoted}"`)
            await expect(bubble(phone).getByTestId('chat-attachment-chip')).toHaveCount(1)
            await expect(pictures(phone)).toHaveCount(0)
        }
        await expect.poll(() => phones[1].phone.evaluate(() => innerWidth)).toBe(390)
        await bubble(phones[1].phone).evaluate(el => el.scrollIntoView({ block: 'start' }))
        await expect(bubble(phones[1].phone).getByTestId('chat-attachment-chip')).toBeInViewport()
        await shot(phones[1].phone, '390-multiple')
        await expect(bubble(page)).toContainText(`@"${quoted}"`)
        await expect(pictures(page)).toHaveCount(2, { timeout: 10000 })
        const chip = bubble(page).getByTestId('chat-attachment-chip')
        await expect(chip).toBeVisible()
        for (const path of [missing, large, broken]) await expect(bubble(page).getByTestId('chat-file-link').filter({ hasText: path })).toHaveText(path)
        await expect(page.getByTestId('chat-answer').last()).toContainText(picture)
        await expect(page.getByTestId('chat-answer').last().locator('img')).toHaveCount(0)
        for (const target of [notes, large]) {
            expect(await page.evaluate(([id, path]) => window.api.readRemoteChatPicture(id, path), [SESSION, target])).toBeNull()
        }
        expect(fs.existsSync(copies)).toBe(false)
        for (const { remoteReads } of phones) expect(remoteReads()).toBe(0)
        for (const width of [1440, 900]) {
            await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().includes('index.html'))!.setSize(width, 830), width)
            await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width)
            await shot(page, width + '-multiple')
        }
        await expect.poll(() => pictures(page).last().evaluate((img: HTMLImageElement) => img.naturalHeight, undefined, { timeout: 1000 })).toBe(3600)
        expect((await pictures(page).last().boundingBox())!.height).toBeLessThanOrEqual(90)
        await chip.press('Enter')
        await expect(page.getByTestId('chat-file-preview').locator('img').first()).toBeVisible({ timeout: 10000 })
        const preview = page.getByTestId('chat-file-preview')
        await expect(preview).toHaveAttribute('data-path', new RegExp(path.basename(stored) + '$'))
        await preview.locator('button[title^="Close"]').first().click()
        await expect(preview).toHaveCount(0)
        await pictures(page).first().click()
        await expect(preview.locator('img').first()).toBeVisible({ timeout: 10000 })
        await expect(preview).toHaveAttribute('data-path', new RegExp(path.basename(picture) + '$'))
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
}

test('T2066 a late picture keeps the reading position and the focused draft', async () => {
    const png = fs.readFileSync(path.join(REPO_ROOT, 'tests/fixtures/phone-doc/a.png')).toString('base64')
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import { ChatActionsContext } from '@r/components/ChatView/chatContext'
        import { UserParts } from '@r/components/ChatView/TurnParts'
        import '@r/components/ChatView/chat.css'
        const image = new Promise(resolve => window.finish = () => resolve('data:image/png;base64,${png}'))
        const actions = { sessionId: 'river', remoteHost: 'studio', canOpenPaths: true, openTitle: path => path,
            remoteAttachmentUrl: () => image, transport: { remoteAttachmentUrl: () => image } }
        const text = '@/home/test/.climanager/chat-attachments/2026-12-30/1798589000000-abcdef00.png'
        createRoot(document.getElementById('root')).render(
            <ChatActionsContext.Provider value={actions}>
                <div className="chat-view">
                    <div className="chat-scroll">
                        <div style={{height: 500}} />
                        <UserParts parts={[{kind:'text',text}]} />
                        <p>Current paragraph</p>
                        <div style={{height: 1200}} />
                    </div>
                    <textarea />
                </div>
            </ChatActionsContext.Provider>
        )
    `, { appStyles: true })
    try {
        const { page } = view
        const paragraph = page.getByText('Current paragraph')
        const draft = page.getByRole('textbox')
        await draft.fill('Stay here')
        await paragraph.evaluate(el => el.scrollIntoView({ block: 'center' }))
        const before = (await paragraph.boundingBox())!
        await page.evaluate(() => (window as unknown as { finish(): void }).finish())
        await expect(page.locator('img')).toBeVisible()
        expect((await paragraph.boundingBox())!.y).toBe(before.y)
        await expect(draft).toHaveValue('Stay here')
        await expect(draft).toBeFocused()
    } finally {
        await view.close()
    }
})
