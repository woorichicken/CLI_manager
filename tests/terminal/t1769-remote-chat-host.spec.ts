import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import type { Workspace } from '../../src/shared/types'
import { agent, withTwoMacs } from './fixtures/two-macs'
import { chooseSidebarView, termText, writeToTerminal } from './helpers'

test('T1769 the first click on the Mini’s agent opens Chat and the MacBook remembers Terminal', async () => {
    test.setTimeout(90_000)
    await withTwoMacs(undefined, async ({ mac, mini, miniSession, miniCall, macCall, miniHome }) => {
        const { page, userDataDir } = mac
        const remote = (id = miniSession) => {
            const { workspaces } = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')) as { workspaces: Workspace[] }
            return workspaces.flatMap(w => w.sessions).find(s => s.id === id)?.remote
        }
        const row = page.locator(`[data-session-item="${miniSession}"]`).first()
        const toggle = page.getByTestId('view-toggle')
        const chat = page.locator(`[data-testid="chat-view"][data-session-id="${miniSession}"]:visible`)
        const askMini = async (text: string) => {
            const sent = await miniCall('POST', `/v1/sessions/${miniSession}/input`, { text, submit: true })
            expect(sent.status).toBe(200)
        }

        await chooseSidebarView(page, 'list')
        await expect.poll(() => remote(), { timeout: 25_000 }).toMatchObject({ hostOwned: true, via: 'daemon', conversation: { agent: 'claude' } })
        const first = 'Check the build on the Mini'
        await askMini(first)
        const copy = path.join(userDataDir, 'remote-transcripts', `${miniSession}.jsonl`)
        await expect.poll(() => fs.existsSync(copy) && fs.readFileSync(copy, 'utf8').includes(`Echo: ${first}`), { timeout: 15_000 }).toBe(true)
        const pending = 'unsent on the Mini'
        await writeToTerminal(mini.page, miniSession, pending)
        await expect.poll(() => termText(page, miniSession)).toContain(pending)
        await row.click()
        await page.mouse.move(0, 0)
        try {
            await expect(toggle).toHaveAttribute('data-mode', 'chat')
            await expect(chat.getByTestId('chat-answer')).toContainText(`Echo: ${first}`, { timeout: 10_000 })
        } finally {
            if (process.env.T1769_SHOT) {
                await page.waitForTimeout(1200)
                await page.screenshot({ path: process.env.T1769_SHOT, scale: 'css', animations: 'disabled' })
            }
        }

        const box = chat.getByTestId('chat-composer')
        await expect(box).toHaveValue('')
        await box.fill('unsent on the MacBook')
        await box.press('Enter')
        await expect(chat.getByTestId('chat-input-busy-draft')).toHaveText(pending)
        await expect(box).toHaveValue('unsent on the MacBook')
        const hostText = await termText(mini.page, miniSession)
        expect(hostText).toContain(pending)
        expect(hostText).not.toContain('unsent on the MacBook')
        await chat.getByTestId('chat-input-busy-dismiss').click()
        await box.fill('')
        await writeToTerminal(mini.page, miniSession, '\x15')
        await expect.poll(() => termText(page, miniSession)).not.toContain(pending)

        const registry = path.join(miniHome, '.claude/sessions')
        const lead = path.join(registry, fs.readdirSync(registry).find(file => file.endsWith('.json'))!)
        const miniId = JSON.parse(fs.readFileSync(path.join(mini.userDataDir, 'host-catalog', 'store.json'), 'utf8')).store.me.id as string
        expect((await macCall('DELETE', `/v1/sessions/${miniSession}`)).status).toBe(200)
        await expect(row).toHaveCount(0)
        await expect.poll(() => remote()).toBeUndefined()
        fs.renameSync(lead, lead + '-offline')
        const shown = await page.evaluate(([mac, id]) => window.api.openInboxElsewhere(mac, id), [miniId, miniSession])
        expect(shown).toEqual({ ok: true, value: miniSession })
        await row.click()
        expect(remote()).toMatchObject({ hostOwned: true })
        expect(remote()?.conversation).toBeUndefined()
        await expect(chat).toHaveCount(0)
        fs.renameSync(lead + '-offline', lead)
        await expect(chat.getByTestId('chat-answer')).toContainText(`Echo: ${first}`, { timeout: 15_000 })
        await expect(toggle).toHaveAttribute('data-mode', 'chat')

        await page.getByTestId('view-toggle-terminal').click()
        await expect(toggle).toHaveAttribute('data-mode', 'terminal')
        await page.reload()
        await chooseSidebarView(page, 'list')
        await row.click()
        const next = 'Check again'
        await askMini(next)
        await expect.poll(() => termText(page, miniSession), { timeout: 15_000 }).toContain(next)
        expect(remote()?.conversation?.agent).toBe('claude')
        await expect(toggle).toHaveAttribute('data-mode', 'terminal')
        await expect(chat).toHaveCount(0)

        const command = agent(miniHome, '88588588-0000-4000-8000-000000000003')
        fs.writeFileSync(command, fs.readFileSync(command, 'utf8').replace('.json"', '.waiting"'))
        const opened = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: 'Mini worker', command, focus: true })
        expect(opened.status).toBe(200)
        const id = opened.json.session.id as string
        const input = page.locator(`[data-session-id="${id}"] .xterm-helper-textarea`)
        await expect.poll(() => termText(page, id), { timeout: 15_000 }).toContain('Claude Code (mock)')
        await input.focus()
        await expect(input).toBeFocused()
        await page.evaluate(id => {
            const mounted = new MutationObserver(() => {
                const composer = document.querySelector(`[data-testid="chat-view"][data-session-id="${id}"] [data-testid="chat-composer"]`)
                if (!composer) return
                mounted.disconnect()
                composer.setAttribute('data-focused-at-mount', String(composer === document.activeElement))
            })
            mounted.observe(document.body, { subtree: true, childList: true })
        }, id)
        const waiting = fs.readdirSync(registry).find(name => name.endsWith('.waiting'))!
        fs.renameSync(path.join(registry, waiting), path.join(registry, waiting.replace('.waiting', '.json')))
        await expect.poll(() => remote(id), { timeout: 20_000 }).toMatchObject({ via: 'daemon', conversation: { agent: 'claude' } })
        expect(remote(id)?.hostOwned).toBeUndefined()
        const emptyCopy = path.join(userDataDir, 'remote-transcripts', id + '.jsonl')
        expect(fs.statSync(emptyCopy).size).toBe(0)
        await expect(toggle).toHaveAttribute('data-mode', 'chat')
        const worker = page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        await expect(worker).toContainText('No conversation yet')
        const composer = worker.getByTestId('chat-composer')
        await expect(composer).toHaveAttribute('data-focused-at-mount', 'true')
        await expect(composer).toBeFocused()
        const prompt = 'Check the worker'
        await page.keyboard.type(prompt)
        await expect(composer).toHaveValue(prompt)
        await page.keyboard.press('Enter')
        await expect(worker.getByTestId('chat-answer')).toContainText('Echo: ' + prompt, { timeout: 15_000 })
        await expect.poll(() => termText(page, id)).toContain('ANSWER[1]: ' + prompt)
        const records = fs.readFileSync(emptyCopy, 'utf8').trim().split('\n').map(line => JSON.parse(line))
        expect(records.filter(record => record.type === 'user' && record.message.content === prompt)).toHaveLength(1)
        expect(records.filter(record => record.type === 'assistant')).toHaveLength(1)
        await expect(worker.getByTestId('chat-answer')).toHaveCount(1)
        const draft = 'next question for the worker'
        await composer.fill(draft)
        await expect(composer).toBeFocused()
        const registration = path.join(registry, waiting.replace('.waiting', '.json'))
        fs.renameSync(registration, registration + '-offline')
        await expect(worker).toHaveCount(0, { timeout: 30_000 })
        fs.renameSync(registration + '-offline', registration)
        await expect(composer).toBeVisible({ timeout: 10_000 })
        await expect(composer).toBeFocused()
        await expect(composer).toHaveValue(draft)
        expect((await macCall('DELETE', `/v1/sessions/${id}`)).status).toBe(200)
        await expect.poll(() => remote(id)).toBeUndefined()
    }, { macSettings: { newSessionView: undefined, showHomeWorkspace: false } })
})
