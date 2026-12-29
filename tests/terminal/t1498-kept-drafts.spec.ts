import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T1498 — words written in a small box stay until they are sent: an inbox reply when the Inbox tab or the row is left, a
 * bot's Wake line when another bot is looked at, and a name being typed when an earlier rename ends late. No agent runs:
 * main's handlers for the three sends are replaced, and answer when the test says so.
 */

const [ASKS, OTHER] = ['s-t1498-asks', 's-t1498-other']
const REQUEST = 'r-t1498'

test.describe('T1498 written words are kept', () => {
    let app: LaunchResult | undefined
    let home: string

    test.beforeEach(async () => {
        test.setTimeout(120_000)
        home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1498-')))
        for (const bot of ['keeper', 'scout']) {
            fs.mkdirSync(path.join(home, 'bots', bot), { recursive: true })
            fs.writeFileSync(path.join(home, 'bots', bot, 'SOUL.md'), `You are ${bot}.\n`)
        }
        const at = Date.now() - 60_000
        app = await launchAppWithWorkspaces(
            [{ id: 'ws-t1498', name: 'T1498 project', path: home, sessions: [{ id: ASKS, name: 'T1498 asks', cliToolName: 'claude' }, { id: OTHER, name: 'T1498 other' }] }],
            {
                settings: { showHomeWorkspace: false },
                env: { CLIMANAGER_HOME: home },
                config: { inbox: [{ id: REQUEST, sessionId: ASKS, kind: 'question', text: 'Which one?', at, createdAt: at, client: 't1498' }] }
            }
        )
        await resizeMainWindow(app.app, 1280, 800)
    })
    test.afterEach(async () => {
        if (app) await closeApp(app)
        app = undefined
        fs.rmSync(home, { recursive: true, force: true })
    })

    /** `channel` now waits; the returned call ends the oldest one with `answer`. */
    async function hold(channel: string): Promise<(answer: unknown) => Promise<void>> {
        await app!.app.evaluate(({ ipcMain }, name) => {
            const held = ((globalThis as any).__t1498 ??= {}) as Record<string, ((answer: unknown) => void)[]>
            held[name] = []
            ipcMain.removeHandler(name)
            ipcMain.handle(name, () => new Promise((resolve) => held[name].push(resolve)))
        }, channel)
        return async (answer) => {
            const waiting = () => app!.app.evaluate((_electron, name) => (globalThis as any).__t1498[name].length as number, channel)
            await expect.poll(waiting).toBeGreaterThan(0)
            await app!.app.evaluate((_electron, [name, given]) => (globalThis as any).__t1498[name as string].shift()(given), [channel, answer] as [string, unknown])
        }
    }

    const inboxPage = (page: Page) => page.getByTestId('inbox-page')
    const reply = (page: Page) => inboxPage(page).getByTestId('inbox-reply-input')
    async function openInbox(page: Page): Promise<void> {
        await page.getByTestId('inbox-button').click()
        await expect(inboxPage(page)).toBeVisible()
    }
    async function startInWork(page: Page): Promise<void> {
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
        await page.locator('[data-work-scope="all"]').click()
        const row = page.locator(`[data-work-turn="${ASKS}"][data-turn-kind="request"]`)
        await row.locator('[data-work-turn-reply]').click()
        await row.getByTestId('inbox-reply-input').fill('the blue one')
        await openReply(page)
        await expect(reply(page)).toHaveValue('the blue one')
    }
    async function openReply(page: Page): Promise<void> {
        await openInbox(page)
        await inboxPage(page).getByTestId('inbox-reply-kept').click()
        await expect(reply(page)).toBeFocused()
    }

    test('an inbox reply: outside the Inbox tab, on its row, on its check', async () => {
        const { page } = app!
        await startInWork(page)
        await page.getByTestId('inbox-button').click()
        await expect(inboxPage(page)).toHaveCount(0)

        await openReply(page)
        await expect(reply(page)).toHaveValue('the blue one')
        await inboxPage(page).getByTestId('chat-thread-open-session').click()
        await expect(inboxPage(page)).toHaveCount(0)

        await openInbox(page)
        await expect(inboxPage(page).getByTestId('inbox-reply-kept')).toHaveText('Unsent reply: the blue one')
        await inboxPage(page).getByTestId('inbox-reply-kept').click()
        await expect(reply(page)).toHaveValue('the blue one')
        await page.getByTestId('inbox-mark-read').click()
        await expect(page.locator(`[data-inbox-request="${REQUEST}"]`)).toHaveAttribute('data-read', 'true')
        await expect(reply(page)).toHaveValue('the blue one')
        await inboxPage(page).getByRole('button', { name: 'Discard' }).click()
        await expect(reply(page)).toHaveCount(0)
        await expect(inboxPage(page).getByTestId('inbox-reply-kept')).toHaveCount(0)
        await page.locator('[data-page-tab="app:board"]').click()
        await expect(page.locator('[data-board-page]').getByTestId('inbox-reply-input')).toHaveValue('')
    })

    test('an inbox reply refused after the Inbox tab closed: the words are there, and that they did not go', async () => {
        const { page } = app!
        const answer = await hold('chat-send')
        await startInWork(page)
        await reply(page).press('Enter')
        await page.getByTestId('inbox-button').click()
        await expect(inboxPage(page)).toHaveCount(0)
        await answer({ status: 'rejected', reason: 'awaiting_input', message: 'It asks a question first.' })
        await expect(page.getByTestId('inbox-reply-not-sent')).toBeVisible()
        await openInbox(page)
        await expect(inboxPage(page).getByTestId('inbox-reply-kept')).toHaveText('Reply not sent — It asks a question first.')
        await inboxPage(page).getByTestId('inbox-reply-kept').click()
        await expect(reply(page)).toHaveValue('the blue one')
        await expect(inboxPage(page).getByTestId('inbox-reply-status')).toHaveText('It asks a question first.')

        // sent at last: nothing is left of it
        await reply(page).press('Enter')
        await answer({ status: 'sent' })
        await expect(inboxPage(page).getByTestId('inbox-reply-status')).toHaveText('Sent')
        await expect(reply(page)).toHaveValue('')
        await expect(page.getByTestId('inbox-reply-not-sent')).toHaveCount(0)
        await page.getByTestId('inbox-button').click()
        await openInbox(page)
        await expect(inboxPage(page).getByTestId('inbox-reply-kept')).toHaveCount(0)
    })

    test('a Work reply with uncertain delivery still shows on a read request after closing Inbox', async () => {
        const { page } = app!
        const answer = await hold('chat-send')
        await startInWork(page)
        await page.getByTestId('inbox-mark-read').click()
        await expect(page.getByTestId('inbox-button')).toHaveAttribute('data-unread', '0')
        await reply(page).press('Enter')
        await page.locator('[data-page-tab-close="app:inbox"]').click()
        await expect(inboxPage(page)).toHaveCount(0)
        await answer({ status: 'sent', notice: 'Check the other Mac.' })
        await expect(page.getByTestId('inbox-reply-not-sent')).toBeVisible()
        await openInbox(page)
        await expect(inboxPage(page).getByTestId('inbox-read-toggle')).toHaveAttribute('aria-expanded', 'true')
        const kept = inboxPage(page).getByTestId('inbox-reply-kept')
        await expect(kept).toHaveText('Check whether your reply went — Check the other Mac.')
        await kept.click()
        await expect(inboxPage(page).getByTestId('inbox-reply-status')).toHaveText('Check the other Mac.')
        await reply(page).press('Escape')
        await expect(page.getByTestId('inbox-reply-not-sent')).toHaveCount(0)
        await expect(kept).toHaveCount(0)
    })

    async function showBot(page: Page, bot: string): Promise<void> {
        await page.locator(`[data-sidebar-bot="${bot}"] [data-sidebar-bot-row]`).click({ button: 'right' })
        await page.locator(`[data-sidebar-bot-menu="${bot}"]`).getByText('Bot settings…').click()
        await expect(page.locator('[data-bot-wake-input]')).toHaveAttribute('aria-label', `Wake ${bot}`)
    }

    test('a wake on its way stays so when an earlier Talk is answered: it is not sent twice', async () => {
        const { page } = app!
        const [answerTalk, answerWake] = [await hold('open-bot'), await hold('wake-bot')]
        const send = page.locator('[data-bot-wake-send]')
        await showBot(page, 'scout')
        await page.locator('[data-bot-talk]').click()
        await showBot(page, 'keeper')
        await showBot(page, 'scout')
        await page.locator('[data-bot-wake-input]').fill('look at the queue')
        await send.click()
        await expect(send).toHaveText('Waking…')
        await answerTalk({ ok: false, message: 'Its terminal did not start.' })
        await expect(page.locator('[data-bot-detail-message]')).toHaveText('Its terminal did not start.')
        await expect(send).toHaveText('Waking…')
        await expect(send).toBeDisabled()
        await answerWake({ ok: true, sessionId: 'x', status: 'typed' })
        await expect(page.locator('[data-bot-detail-message]')).toContainText('Woke scout')
        await expect(send).toHaveText('Wake')
        await expect(page.locator('[data-bot-wake-input]')).toHaveValue('')
    })

    test('a bot’s Wake line: each bot its own, through a wake that fails while another is on screen', async () => {
        const { page } = app!
        const answer = await hold('wake-bot')
        const line = page.locator('[data-bot-wake-input]')
        const show = (bot: string): Promise<void> => showBot(page, bot)
        await show('scout')
        await line.fill('look at the queue')
        await show('keeper')
        await expect(line).toHaveValue('')
        await line.fill('tidy the notes')
        await show('scout')
        await expect(line).toHaveValue('look at the queue')

        await page.locator('[data-bot-wake-send]').click()
        await show('keeper')
        await expect(line).toHaveValue('tidy the notes')
        await answer({ ok: false, message: 'Text is in its input line.' })
        await show('scout')
        await expect(line).toHaveValue('look at the queue')
        await expect(page.locator('[data-bot-detail-message]')).toHaveText('Text is in its input line.')

        // what is typed while a wake is on its way is the next line
        await page.locator('[data-bot-wake-send]').click()
        await line.press('End')
        await line.pressSequentially('and then the logs')
        await answer({ ok: true, sessionId: 'x', status: 'typed' })
        await expect(page.locator('[data-bot-detail-message]')).toContainText('Woke scout')
        await expect(line).toHaveValue('and then the logs')
    })

    test('a rename that ends late leaves the name box opened since', async () => {
        const { page } = app!
        const answer = await hold('rename-session')
        const name = page.locator('[data-page-rename-input]')
        const rename = async (id: string): Promise<void> => {
            // at the row's start: the name box opened from the first row's middle lies over the rows under it
            await page.locator(`[data-board-card="${id}"]`).click({ button: 'right', position: { x: id === OTHER ? 20 : 500, y: 12 } })
            await page.locator('[data-sidebar-menu="session"]').getByRole('button', { name: 'Rename' }).click()
            await expect(name).toBeFocused()
        }
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="board"]').click()
        await page.locator('[data-work-scope="all"]').click()
        await rename(ASKS)
        await name.fill('asked')
        await name.press('Enter')
        await rename(OTHER)
        await name.fill('half a na')
        await answer(true)
        await page.waitForTimeout(500)
        await expect(name).toHaveValue('half a na')
        await expect(name).toBeFocused()

        // its own save still closes it
        await name.press('Enter')
        await answer(true)
        await expect(name).toHaveCount(0)
    })
})
