import { test } from '@playwright/test'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { closeApp, launchAppWithWorkspaces, writeToTerminal } from './helpers'
import { checkCapture, Gold, until } from './opencode-gold/live'
import { provider, reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

test('T1835 OpenCode sessions in the same project', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-pair-')))
    const server = await provider(text => text.includes('same-title') ? 'Matching titles' : reply(text))
    const gold = new Gold(root, server.config)
    const left = 't1830'
    const right = 't1835'
    const sessions = [left, right].map(id => ({ id, name: 'Gold ' + id, initialCommand: id === left ? 'opencode --standalone' : undefined }))
    const screens: Record<string, string[]> = {}
    const readJson = (file: string) => JSON.parse(readFileSync(file, 'utf8'))
    const records = () => {
        const db = new DatabaseSync(gold.database, { readOnly: true })
        try {
            return db.prepare('SELECT id, title FROM session_v2 WHERE directory=? AND parent_id IS NULL').all(gold.project).map(({ id, title }) => {
                gold.id = String(id)
                const rows = gold.rows()
                const prompts = rows.filter(r => r.type === 'user').map(r => r.text!)
                return { id: gold.id, title, rows, prompts }
            })
        } finally {
            db.close()
        }
    }
    try {
        gold.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold project', path: gold.project, sessions }],
            { env: gold.env, settings: { controlApi: { enabled: true, port: 0 } } })
        const { page, userDataDir } = gold.app
        page.setDefaultTimeout(3500)
        const saved = (id: string) => readJson(join(userDataDir, 'config.json')).workspaces.find((w: { id: string }) =>
            w.id === 'gold').sessions.find((s: { id: string }) => s.id === id).cliSessionId
        const { url, token } = readJson(join(gold.env.CLIMANAGER_HOME, 'control-api.json'))
        const lines = async (id: string): Promise<string[]> => {
            const response = await fetch(url + '/v1/sessions/' + id + '/output', { headers: { Authorization: 'Bearer ' + token, 'X-Client-Name': 'gold' } })
            if (!response.ok) throw new Error('Cannot read terminal')
            return (await response.json()).lines
        }
        const capture = async (id: string, label: string) => {
            screens[label] = (await lines(id)).map(line => line.replaceAll(root, '<home>').replaceAll('~/project', '<project>').trimEnd()).filter(Boolean)
        }
        const chat = (id: string) => page.locator(`[data-testid="chat-view"][data-session-id="${id}"]:visible`)
        const show = async (id: string, view: 'chat' | 'terminal') => {
            await page.getByText('Gold ' + id, { exact: true }).first().click()
            if ((view === 'chat') !== await chat(id).isVisible()) await page.getByTestId('view-toggle-' + view).click()
        }
        const terminal = async (id: string, input: string) => {
            await writeToTerminal(page, id, input)
            await delay(250)
            await writeToTerminal(page, id, '\r')
        }
        const fresh = async (id: string) => {
            await show(id, 'terminal')
            await terminal(id, '/new')
            if (!await until(async () => (await lines(id)).some(line => line.includes('Ask anything')))) throw new Error('No OpenCode home after /new')
        }
        const seed = async (id: string, input: string) => {
            await show(id, 'terminal')
            if (!await until(async () => (await lines(id)).some(line => line.includes('Alpha Gold')), 12000)) throw new Error('Missing OpenCode footer ' + id + ': ' + (await lines(id)).filter(Boolean).slice(-6).join(' '))
            await terminal(id, input)
            if (!await until(async () => (await lines(id)).some(line => line.includes(reply(input))), 6000)) throw new Error('No first reply for ' + input)
            await capture(id, input)
            const record = records().find(r => r.prompts[0] === input)
            if (!record) throw new Error('First turn missing from SQLite')
            return record.id
        }
        const matches = async (id: string, owner: string, prompts: string[]) => {
            await show(id, 'chat')
            return until(async () => {
                const record = records().find(r => r.id === owner)
                if (saved(id) !== owner || !record || JSON.stringify(record.prompts) !== JSON.stringify(prompts)) return false
                const users = await chat(id).locator('[data-role="user"]').allTextContents()
                const answers = await chat(id).getByTestId('chat-answer').allTextContents()
                const texts = record.rows.flatMap(r => r.parts.filter(p => p.type === 'text').map(p => p.text!))
                return users.length === prompts.length && answers.length === prompts.length && texts.length === answers.length &&
                    prompts.every((p, i) => users[i].includes(p) && answers[i].includes(texts[i]) && texts[i] === reply(p))
            }, 6000)
        }
        const send = async (id: string, input: string) => {
            await show(id, 'chat')
            await gold.send(input)
            await until(async () => (await lines(id)).some(line => line.includes(reply(input))))
            await capture(id, input)
        }
        const first = await seed(left, 'left-first')
        await show(right, 'terminal')
        await terminal(right, 'opencode --standalone')
        const second = await seed(right, 'right-first')
        const pair = first !== second && await matches(left, first, ['left-first']) && await matches(right, second, ['right-first'])
        gold.score('pair-view', 'left-first, right-first', 'Each Chat shows only its own SQLite conversation', pair, 'separate=' + pair)
        await send(left, 'left-chat')
        await send(right, 'right-chat')
        const separate = await matches(left, first, ['left-first', 'left-chat']) && await matches(right, second, ['right-first', 'right-chat'])
        gold.score('pair-send', 'left-chat, right-chat', 'Each Chat submission goes once to the correct conversation', separate, 'routed=' + separate)
        await fresh(left)
        await capture(left, 'new-home')
        await show(left, 'chat')
        const blank = async (id: string) => !saved(id) && await chat(id).getByTestId('chat-composer').isVisible() &&
            await chat(id).getByTestId('chat-turn').count() === 0
        const empty = await until(() => blank(left))
        gold.score('new-empty', '/new', 'The new blank conversation does not show the previous session', empty, 'empty=' + empty + ', old link=' + (saved(left) === first))
        const third = await seed(left, 'new-first')
        await send(left, 'new-chat')
        await send(right, 'neighbor-chat')
        const tracked = third !== first && third !== second && await matches(left, third, ['new-first', 'new-chat']) &&
            await matches(right, second, ['right-first', 'right-chat', 'neighbor-chat']) &&
            records().find(r => r.id === first)?.prompts.join() === 'left-first,left-chat'
        gold.score('new-track', 'new-first, new-chat, neighbor-chat', 'Both Chats follow their own sessions after /new and leave the old one intact', tracked, 'tracked=' + tracked)
        await fresh(left)
        const collision = await seed(left, 'same-title-left')
        const firstBound = await matches(left, collision, ['same-title-left'])
        await fresh(right)
        const other = await seed(right, 'same-title-right')
        const both = await until(() => records().filter(r => r.title === 'Matching titles').length === 2)
        const safe = async (id: string, own: string, prompt: string) => {
            await show(id, 'chat')
            if (!await until(async () => saved(id) === own || await blank(id))) return false
            return await blank(id) || (saved(id) === own && await matches(id, own, [prompt]))
        }
        const isolated = firstBound && both && collision !== other && await safe(left, collision, 'same-title-left') && await safe(right, other, 'same-title-right')
        gold.score('same-title', 'same-title-left and same-title-right', 'Ambiguous titles never show the neighboring or previous conversation', isolated, 'isolated=' + isolated + ', previous retained=' + (saved(right) === second))
    } finally {
        try {
            if (gold.app && gold.id) {
                await gold.finish('multi')
                const file = join(process.env.GOLD_OUT!, 'multi.json')
                const rows = records().flatMap(({ title, rows, prompts }) => rows.map(row => ({ conversation: prompts[0], title, ...row })))
                const data = JSON.stringify({ ...readJson(file), screens, rows }, null, 2)
                checkCapture(data)
                writeFileSync(file, data + '\n')
            }
        } finally {
            if (gold.app) await closeApp(gold.app)
            server.close()
            rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
})
