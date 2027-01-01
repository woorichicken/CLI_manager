import { expect, test } from '@playwright/test'
import fs from 'fs'
import { dirname, join } from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow } from './helpers'
import { shQuote } from '../../src/shared/remoteSession'

test('T1951 a missing host document waits for Open and checks the local file again', async () => {
    const box = sandbox()
    const id = 't1951-remote'
    const conversation = '00000000-0000-4000-8000-000000001951'
    const folder = join(box.root, 'viewer')
    const report = join(folder, 'review.html')
    const notes = join(folder, 'notes.md')
    const html = '<!doctype html><title>Review</title><p>Local review</p>'
    fs.mkdirSync(folder)
    fs.writeFileSync(report, html)
    fs.writeFileSync(notes, '# Notes\n\nLocal review notes')
    fs.mkdirSync(join(box.home, 'proj'))
    const shell = join(box.bin, 'fakeshell')
    fs.writeFileSync(shell, fs.readFileSync(shell, 'utf8').replace('shift; exec', `shift; set -- "$(printf %s "$1" | sed 's|/viewer/|/host/|g')"; exec`))
    const agent = join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        `ID=${conversation}`,
        'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
        'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
        `exec ${shQuote(process.execPath)} ${shQuote(join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl" --says ${shQuote(`The review is ready. Open [review.html](${report}) or [notes.md](${notes}).`)}`,
        ''
    ].join('\n'), { mode: 0o755 })
    const ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t1951', name: 'Review', path: folder, sessions: [{ id, name: 'Document review', remote: { host: 'studio', cwd: '~/proj', command: agent } }] }],
        { settings: { showHomeWorkspace: false, chat: { openFilesInApp: false } }, env: { CLIMANAGER_TEST_SSH: join(box.bin, 'ssh'), CLIMANAGER_HOME: join(box.root, 'climanager') } }
    )
    try {
        const { app, page, userDataDir } = ctx
        await expect.poll(() => fs.readFileSync(join(userDataDir, 'config.json'), 'utf8').includes(conversation), { timeout: 25_000 }).toBe(true)
        await page.locator(`[data-session-item="${id}"]`).first().click()
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        await view.getByTestId('chat-composer').fill('Where can I read the review?')
        await view.getByTestId('chat-composer').press('Enter')
        const link = view.getByTestId('chat-answer').getByRole('button', { name: 'review.html' })
        await expect(link).toBeVisible({ timeout: 20_000 })
        const notice = view.locator('[data-remote-file-notice]')
        const open = notice.getByRole('button', { name: 'Open', exact: true })
        const preview = page.getByTestId('chat-file-preview')
        for (const width of [1280, 900]) {
            await resizeMainWindow(app, width, 760)
            await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width)
            await link.click()
            await expect(notice).toContainText('studio', { timeout: 10_000 })
            await expect(open).toBeVisible()
            await expect(preview).toHaveCount(0)
            expect(await open.evaluate(el => {
                const rect = el.getBoundingClientRect()
                return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
            })).toBe(true)
            if (process.env.T1951_SHOTS) await page.screenshot({ path: join(process.env.T1951_SHOTS, `offer-${width}.png`), scale: 'css' })
            if (width === 1280) {
                fs.unlinkSync(report)
                fs.writeFileSync(join(folder, '.env'), 'private')
                fs.symlinkSync(join(folder, '.env'), report)
                await open.click()
                await expect(notice).toHaveText(`${report} is not on studio. This Mac has nothing to show there either.×`)
                await expect(preview).toHaveCount(0)
                fs.unlinkSync(report)
                fs.writeFileSync(report, html)
                await notice.getByRole('button', { name: 'Dismiss' }).click()
            }
        }
        await open.click()
        await expect(preview).toHaveAttribute('data-path', report)
        await expect(preview.frameLocator('iframe').locator('p')).toHaveText('Local review')
        if (process.env.T1951_SHOTS) await page.screenshot({ path: join(process.env.T1951_SHOTS, 'opened-900.png'), scale: 'css' })
        await page.keyboard.press('Escape')
        await expect(preview).toHaveCount(0)
        await expect(link).toBeFocused()

        await view.getByTestId('chat-answer').getByRole('button', { name: 'notes.md' }).click()
        await expect(open).toBeVisible()
        const composer = view.getByTestId('chat-composer')
        const hold = join(box.root, 'ssh-hold')
        fs.writeFileSync(hold, '')
        try {
            await open.click()
            await composer.fill('Draft in progress')
            await expect(composer).toBeFocused()
        } finally {
            fs.unlinkSync(hold)
        }
        await expect(preview).toHaveAttribute('data-path', notes)
        await preview.getByText('Local review notes').click({ clickCount: 3 })
        await expect(preview.getByTestId('file-preview-copy')).toBeVisible()
        expect.soft(await preview.getByTestId('file-preview-comment').count()).toBe(0)
        if (process.env.T1951_SHOTS) await page.screenshot({ path: join(process.env.T1951_SHOTS, 'selection-900.png'), scale: 'css' })
        await page.keyboard.press('Escape')
        await expect(preview).toHaveCount(0)
        await expect(composer).toHaveValue('Draft in progress')
        await expect(composer).toBeFocused()
    } finally {
        await closeApp(ctx)
    }
})

/** `T1951_SHOTS=<folder>` keeps the notices (`T1951_LABEL`, default «after»); `T1951_BEFORE=1` only takes them, of an older build. */
test('T1951 a ~/ document copied to this Mac\'s home is offered under the name the chat gives it', async () => {
    const box = sandbox()
    const id = 't1951-home'
    const conversation = '00000000-0000-4000-8000-000000011951'
    const viewerHome = join(box.root, 'viewer-home')
    const named = '~/Downloads/garden-press/spring-catalogue/review/index.html'
    const local = join(viewerHome, named.slice(2))
    const absent = '~/Downloads/garden-press/spring-catalogue/review/notes.md'
    fs.mkdirSync(dirname(local), { recursive: true })
    fs.writeFileSync(local, '<!doctype html><title>Review</title><p>The copy for the reader</p>')
    fs.mkdirSync(join(box.home, 'proj'))
    const agent = join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        `ID=${conversation}`,
        'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
        'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
        `exec ${shQuote(process.execPath)} ${shQuote(join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl" --says ${shQuote(`The review is at \`${named}\`, my notes at \`${absent}\`.`)}`,
        ''
    ].join('\n'), { mode: 0o755 })
    const ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t1951', name: 'Review', path: viewerHome, sessions: [{ id, name: 'Document review', remote: { host: 'studio', cwd: '~/proj', command: agent } }] }],
        { settings: { showHomeWorkspace: false }, env: { HOME: viewerHome, CLIMANAGER_TEST_SSH: join(box.bin, 'ssh'), CLIMANAGER_HOME: join(box.root, 'climanager') } }
    )
    try {
        const { app, page, userDataDir } = ctx
        await expect.poll(() => fs.readFileSync(join(userDataDir, 'config.json'), 'utf8').includes(conversation), { timeout: 25_000 }).toBe(true)
        await page.locator(`[data-session-item="${id}"]`).first().click()
        await page.getByTestId('view-toggle-chat').click()
        const view = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        await view.getByTestId('chat-composer').fill('Where can I read the review?')
        await view.getByTestId('chat-composer').press('Enter')
        const link = (name: string) => view.getByTestId('chat-answer').getByRole('button', { name })
        await expect(link('index.html')).toBeVisible({ timeout: 20_000 })
        const notice = view.locator('[data-remote-file-notice]')
        const open = notice.getByRole('button', { name: 'Open', exact: true })
        const preview = page.getByTestId('chat-file-preview')
        const before = !!process.env.T1951_BEFORE
        const shot = async (name: string): Promise<void> => {
            const dir = process.env.T1951_SHOTS
            if (dir) await page.screenshot({
                path: join(dir, `${name}-${process.env.T1951_LABEL ?? 'after'}.png`), scale: 'css',
                mask: [page.getByText('Active Ports:', { exact: true }).locator('../..')], maskColor: '#1e1e20'
            })
        }
        const inSight = async () => {
            const box = (await notice.boundingBox())!
            const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
            expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height).toBe(true)
            expect(await notice.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        }
        for (const [width, height] of [[1200, 800], [900, 500]]) {
            await resizeMainWindow(app, width, height)
            await expect.poll(() => page.evaluate(() => `${innerWidth}x${innerHeight}`)).toBe(`${width}x${height}`)
            await link('notes.md').click()
            await expect(notice).toContainText('notes.md is not on studio.', { timeout: 10_000 })
            await shot(`nowhere-${width}x${height}`)
            if (!before) {
                await expect(notice).toHaveText(`${absent} is not on studio. This Mac has nothing to show there either.×`)
                await expect(open).toHaveCount(0)
                await inSight()
            }
            await link('index.html').click()
            await expect(notice).toContainText('index.html is not on studio.', { timeout: 10_000 })
            await shot(`offer-${width}x${height}`)
            if (!before) {
                await expect(notice).toContainText(`${named} is not on studio. It is on this Mac.`)
                await expect(notice).not.toContainText(viewerHome)
                await expect(open).toBeVisible()
                await inSight()
            }
            await expect(preview).toHaveCount(0)
        }
        if (before) return
        await open.click()
        await expect(preview).toHaveAttribute('data-path', local)
        await expect(preview.frameLocator('iframe').locator('p')).toHaveText('The copy for the reader')
        await page.keyboard.press('Escape')
        await expect(preview).toHaveCount(0)

        await link('index.html').click()
        await expect(open).toBeVisible()
        fs.unlinkSync(local)
        await open.click()
        await expect(notice).toHaveText(`${named} is not on studio. This Mac has nothing to show there either.×`)
        await expect(preview).toHaveCount(0)
    } finally {
        await closeApp(ctx)
    }
})
