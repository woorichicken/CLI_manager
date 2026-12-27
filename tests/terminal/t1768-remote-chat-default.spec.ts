import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Workspace, TerminalTemplate } from '../../src/shared/types'
import { APP_ROOT, REPO_ROOT, closeApp, launchAppWithWorkspaces, termText, chooseSidebarView } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { agent, controlApi } from './fixtures/two-macs'

const views = (page: Page): Promise<Record<string, string>> =>
    page.evaluate(() => JSON.parse(localStorage.getItem('session-view-modes') ?? '{}'))
const row = (page: Page, id: string) => page.locator(`[data-session-item="${id}"]`).first()
const terminal = (page: Page, id: string) => page.locator(`[data-session-id="${id}"] .xterm-helper-textarea`)
const config = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { workspaces: Workspace[] }

test('T1768 upgrade: a saved remote conversation opens once, without taking the active tab or keyboard', async () => {
    const box = sandbox()
    const host = 'fakehost'
    const seed = ['claude', 'codex', 'agy', 'opencode'].map((agent, index) => ({
        id: 'old-' + agent, name: 'Old ' + agent, remote: {
            host, conversation: { agent, id: randomUUID() },
            ...(index === 1 ? { via: 'daemon' } : {})
        }
    }))
    const active = { id: 'old-active', name: 'My shell' }
    const noCopy = { id: 'no-copy', name: 'Missing', remote: { host, conversation: { agent: 'claude', id: randomUUID() } } }
    const sessions = [active, ...seed, noCopy, { id: 'shell', name: 'Remote shell', remote: { host } }]
    fs.writeFileSync(path.join(box.root, 'fail-hosts'), host)
    const env = { HOME: box.root, CLIMANAGER_HOME: path.join(box.root, 'api'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: 'exit 1' }
    const ctx = await launchAppWithWorkspaces([{ id: 'old', name: 'Upgrade', path: box.root, sessions }], {
        env,
        settings: { showHomeWorkspace: false, newSessionView: undefined },
        config: { sessionTabs: { ids: [active.id], activeId: active.id } },
        userDataFiles: Object.fromEntries(seed.map(s => [`remote-transcripts/${s.id}.jsonl`, JSON.stringify({ type: 'user', message: { role: 'user', content: 'Saved' } }) + '\n']))
    })
    try {
        const { page } = ctx
        await expect(page.locator('[data-session-tab][data-active=true]')).toHaveAttribute('data-session-tab', active.id)
        await expect(terminal(page, active.id)).toBeFocused()
        await expect.poll(() => views(page)).toEqual(Object.fromEntries(seed.map(s => [s.id, 'chat'])))
        await expect(page.locator('[data-session-tab]')).toHaveCount(1)
        await expect(terminal(page, active.id)).toBeFocused()
        await chooseSidebarView(page, 'list')
        await row(page, seed[0].id).click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')
        await page.getByTestId('view-toggle-terminal').click()
        await page.evaluate(() => {
            const key = 'session-view-modes'
            const old = Object.entries(JSON.parse(localStorage.getItem(key) ?? '{}')).filter(([, value]) => value === 'chat')
            localStorage.setItem(key, JSON.stringify({ ...Object.fromEntries(old), oldAppSession: 'chat' }))
        })
        await ctx.app.close()
        ctx.app = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, ...env, CLIMANGER_TEST_USERDATA: ctx.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' } as Record<string, string>
        })
        const reopened = await ctx.app.firstWindow()
        await chooseSidebarView(reopened, 'list')
        await row(reopened, seed[0].id).click()
        await expect(reopened.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
        await reopened.reload()
        await expect(reopened.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
    } finally {
        await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T1768 ssh + tmux: wait for the transcript, keep a visible draft and an approval, respect both Terminal settings', async () => {
    test.setTimeout(70_000)
    const box = sandbox()
    const apiHome = path.join(box.root, 'api')
    const host = 'fakehost'
    const makeAgent = (name: string) => {
        const conversation = randomUUID()
        const command = path.join(box.home, name)
        fs.renameSync(agent(box.home, conversation), command)
        return { command, conversation, file: path.join(box.home, '.claude', 'projects', '-h', conversation + '.jsonl') }
    }
    const draft = makeAgent('draft')
    const approval = makeAgent('approval')
    const plain = makeAgent('plain')
    const hostDraft = path.join(box.home, 'host-draft')
    fs.writeFileSync(hostDraft, 'left on the Mini')
    fs.writeFileSync(plain.command, fs.readFileSync(plain.command, 'utf8').replace('exec ', 'export CHAT_MOCK_DRAFT_FILE="' + hostDraft + '"\nexec '))
    const hidden = makeAgent('hidden')
    const search = makeAgent('search')
    const ask = makeAgent('ask')
    const prompt = path.join(box.home, 'first-prompt')
    fs.writeFileSync(prompt, 'ASK')
    fs.writeFileSync(ask.command, fs.readFileSync(ask.command, 'utf8').trimEnd() + ' < "' + prompt + '"\n')
    const delayed = new Set([draft, approval, plain, hidden, search, ask])
    for (const mock of delayed) {
        fs.writeFileSync(mock.command, fs.readFileSync(mock.command, 'utf8').replace('.json"', '.waiting"'))
    }
    const byApp = makeAgent('by-app')
    const byTemplate = makeAgent('by-template')
    const template: TerminalTemplate = { id: 'tpl-term', name: 'Only terminal', command: byTemplate.command, openIn: 'terminal', icon: 'terminal', description: '' }
    const chat: TerminalTemplate = { ...template, id: 'tpl-chat', name: 'Chat', command: byApp.command, openIn: 'chat' }
    const ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Remote tests', path: box.root, sessions: [{ id: 'local', name: 'Local shell' }] }], {
        settings: { showHomeWorkspace: false, newSessionView: undefined, controlApi: { enabled: true, port: 0 } },
        env: { HOME: box.root, CLIMANAGER_HOME: apiHome, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
        customTemplates: [template, chat]
    })
    try {
        const { page, userDataDir } = ctx
        await chooseSidebarView(page, 'list')
        const api = await controlApi(apiHome)
        const registry = path.join(box.home, '.claude', 'sessions')
        const open = async (mock: typeof draft, template?: string) => {
            const result = await api('POST', '/v1/sessions', { workspaceId: 'ws', host, focus: false, name: path.basename(mock.command), ...(template ? { template } : { command: mock.command }) })
            expect(result.status).toBe(200)
            const id = result.json.session.id as string
            const conversation = () => config(userDataDir).workspaces.flatMap(w => w.sessions).find(s => s.id === id)?.remote?.conversation?.id
            const register = async () => {
                if (delayed.has(mock)) {
                    const waiting = fs.readdirSync(registry).find(name => name.endsWith('.waiting') && fs.readFileSync(path.join(registry, name), 'utf8').includes(mock.conversation))!
                    fs.renameSync(path.join(registry, waiting), path.join(registry, waiting.replace('.waiting', '.json')))
                }
                await expect.poll(conversation, { timeout: 15_000 }).toBe(mock.conversation)
            }
            if (!delayed.has(mock)) await register()
            else await expect.poll(() => termText(page, id), { timeout: 15_000 }).toContain('Claude Code (mock)')
            return { id, conversation, register }
        }
        const publish = (mock: typeof draft) => fs.appendFileSync(mock.file, JSON.stringify({ type: 'user', uuid: randomUUID(), message: { role: 'user', content: 'Saved' } }) + '\n')
        const stored = (id: string, mode: string) => expect.poll(async () => (await views(page))[id], { timeout: 10_000 }).toBe(mode)
        const checkLeft = async (id: string, words: string) => {
            await stored(id, 'chat')
            await row(page, id).click()
            const box = page.getByTestId('chat-composer')
            await expect(box).toHaveValue('')
            const different = 'send from Chat'
            await box.fill(different)
            await box.press('Enter')
            await expect(page.getByTestId('chat-input-busy-draft')).toHaveText(words)
            await expect(box).toHaveValue(different)
            const text = await termText(page, id)
            expect(text).toContain(words)
            expect(text).not.toContain(different)
            expect(text).not.toContain('ANSWER[')
            await page.getByTestId('chat-input-busy-dismiss').click()
            await box.fill('')
        }
        const idle = await open(search)
        await row(page, idle.id).click()
        await page.getByTestId('sidebar-search-toggle').click()
        const field = page.getByTestId('sidebar-search-input')
        await expect(field).toBeFocused()
        await idle.register()
        publish(search)
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')
        await expect(field).toBeFocused()
        await field.press('Escape')
        await row(page, 'local').click()
        const first = await open(draft)
        await row(page, first.id).click()
        await expect(page.getByTestId('chat-view')).toHaveCount(0)
        await terminal(page, first.id).focus()
        const words = 'still typing'
        await page.keyboard.type(words)
        await expect.poll(() => termText(page, first.id)).toContain(words)
        await first.register()
        publish(draft)
        await stored(first.id, 'chat')
        await expect(terminal(page, first.id)).toBeFocused()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
        await row(page, 'local').click()
        await checkLeft(first.id, words)
        await page.getByTestId('view-toggle-terminal').click()
        await stored(first.id, 'terminal')
        const second = await open(approval)
        await row(page, second.id).click()
        await terminal(page, second.id).focus()
        await page.keyboard.type('ASK')
        await page.keyboard.press('Enter')
        await expect.poll(() => termText(page, second.id)).toContain('Do you want to proceed?')
        await second.register()
        await stored(second.id, 'chat')
        await expect(terminal(page, second.id)).toBeFocused()
        await page.getByTestId('view-toggle-terminal').click()
        await row(page, 'local').click()
        await row(page, second.id).click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
        expect(await termText(page, second.id)).toContain('Do you want to proceed?')
        const third = await open(plain)
        await expect.poll(() => termText(page, third.id)).toContain('left on the Mini')
        await row(page, third.id).click()
        await terminal(page, third.id).focus()
        await page.keyboard.press('ArrowRight')
        await third.register()
        publish(plain)
        await stored(third.id, 'chat')
        await expect(terminal(page, third.id)).toBeFocused()
        await row(page, 'local').click()
        await checkLeft(third.id, 'left on the Mini')
        const away = await open(hidden)
        await row(page, away.id).click()
        await terminal(page, away.id).focus()
        await page.keyboard.type('left on the MacBook')
        await expect.poll(() => termText(page, away.id)).toContain('left on the MacBook')
        await row(page, 'local').click()
        await away.register()
        publish(hidden)
        await checkLeft(away.id, 'left on the MacBook')
        const fourth = await open(byTemplate, template.id)
        publish(byTemplate)
        await stored(fourth.id, 'terminal')
        expect((await api('PATCH', '/v1/settings', { newSessionView: 'terminal' })).status).toBe(200)
        const last = await open(byApp, chat.id)
        publish(byApp)
        await stored(last.id, 'chat')
        const appOnly = makeAgent('app-only')
        const standard = await open(appOnly)
        publish(appOnly)
        await stored(standard.id, 'terminal')
        expect((await api('PATCH', '/v1/settings', { newSessionView: 'chat' })).status).toBe(200)
        const question = await open(ask)
        await row(page, question.id).click()
        await expect.poll(() => termText(page, question.id)).toContain('Do you want to proceed?')
        await question.register()
        await stored(question.id, 'chat')
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
        expect(await termText(page, question.id)).toContain('Do you want to proceed?')
        await row(page, third.id).click()
        expect(await termText(page, third.id)).toContain('left on the Mini')
        await expect(page.getByTestId('chat-composer')).toHaveValue('')
        const registration = (mock: typeof draft) => path.join(registry,
            fs.readdirSync(registry).find(file => fs.readFileSync(path.join(registry, file), 'utf8').includes(mock.conversation))!)
        const files = [registration(draft), registration(search)]
        await row(page, idle.id).click()
        const composer = page.getByTestId('chat-composer')
        for (const choice of ['default', 'manual', 'search', 'blur']) {
            if (choice === 'manual') {
                await page.getByTestId('view-toggle-terminal').click()
                await page.getByTestId('view-toggle-chat').click()
            }
            const unsent = 'keep this draft ' + choice
            await composer.fill(unsent)
            await expect(composer).toBeFocused()
            fs.renameSync(files[1], files[1] + '-offline')
            await expect(page.getByTestId('chat-view')).toHaveCount(0, { timeout: 15_000 })
            if (choice === 'search' || choice === 'blur') {
                await page.getByTestId('sidebar-search-toggle').click()
                await expect(field).toBeFocused()
                if (choice === 'blur') await field.blur()
            }
            fs.renameSync(files[1] + '-offline', files[1])
            await expect.poll(idle.conversation, { timeout: 10_000 }).toBe(search.conversation)
            await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')
            await expect(composer).toHaveValue(unsent)
            if (choice === 'blur') {
                await page.waitForTimeout(300)
                await expect(composer).not.toBeFocused()
            } else await expect(choice === 'search' ? field : composer).toBeFocused()
            if (choice === 'search' || choice === 'blur') await field.press('Escape')
            await composer.fill('')
        }
        for (const file of files) fs.renameSync(file, file + '-offline')
        await expect.poll(first.conversation, { timeout: 30_000 }).toBeUndefined()
        await expect.poll(idle.conversation, { timeout: 30_000 }).toBeUndefined()
        await expect(page.getByTestId('chat-view')).toHaveCount(0)
        await terminal(page, idle.id).focus()
        await page.keyboard.type('typing in the ')
        for (const file of files) fs.renameSync(file + '-offline', file)
        await expect.poll(first.conversation, { timeout: 10_000 }).toBe(draft.conversation)
        await expect.poll(idle.conversation, { timeout: 10_000 }).toBe(search.conversation)
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
        await expect(terminal(page, idle.id)).toBeFocused()
        await page.keyboard.type('terminal')
        await expect.poll(() => termText(page, idle.id)).toContain('typing in the terminal')
        await row(page, first.id).click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'terminal')
        await checkLeft(idle.id, 'typing in the terminal')
        await row(page, third.id).click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')

        await page.reload()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat')
        expect(await views(page)).toMatchObject({ [fourth.id]: 'terminal', [last.id]: 'chat', [standard.id]: 'terminal', [first.id]: 'terminal', [second.id]: 'terminal' })
    } finally {
        await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T1768 one renderer batch for 73 remote conversations', async () => {
    const box = sandbox()
    const sessions = Array.from({ length: 73 }, (_, n) => ({
        id: 'bulk-' + n, name: 'Agent ' + n, type: 'regular', cwd: box.root, remote: { host: 'fakehost' }
    }))
    const workspace = { id: 'bulk', name: 'Batch', path: box.root, sessions, createdAt: 1, pendingHomePath: box.root }
    const ctx = await launchAppWithWorkspaces([workspace], {
        config: { workspaces: [workspace] }, noTerminals: true,
        env: { HOME: box.root, CLIMANAGER_HOME: path.join(box.root, 'api'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
        settings: { showHomeWorkspace: false, newSessionView: undefined }
    })
    try {
        const { page, app } = ctx
        await app.context().addInitScript(`(() => {
            const counts = window.batchCounts = { writes: 0, commits: 0, chats: 0 }
            const original = Storage.prototype.setItem
            Storage.prototype.setItem = function(key, value) {
                if (key === 'session-view-modes' || key === 'session-terminal-view-ids') counts.writes++
                return original.call(this, key, value)
            }
            window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
                supportsFiber: true, renderers: new Map(),
                inject(renderer) { this.renderers.set(1, renderer); return 1 },
                onScheduleFiberRoot() {}, onPostCommitFiberRoot() {}, onCommitFiberUnmount() {}, checkDCE() {},
                onCommitFiberRoot(_id, root) {
                    const stack = [root.current]
                    let chats = 0
                    while (stack.length) {
                        const node = stack.pop()
                        const p = node.memoizedProps
                        if (p?.sessionId?.startsWith('bulk-') && p.enabled && p.shouldFocusOnShow) {
                            for (let hook = node.memoizedState; hook; hook = hook.next) {
                                if (hook.memoizedState === 'chat') { chats++; break }
                            }
                        }
                        if (node.child) stack.push(node.child)
                        if (node.sibling) stack.push(node.sibling)
                    }
                    if (chats !== counts.chats) {
                        counts.commits++
                        counts.chats = chats
                    }
                }
            }
        })()`)
        await page.reload()
        await page.getByText(workspace.name).first().waitFor()
        const changes = sessions.map(s => ({ sessionId: s.id, conversation: { agent: 'claude', id: randomUUID() }, defaultView: 'chat' }))
        await app.evaluate(({ BrowserWindow }, updates) => BrowserWindow.getAllWindows()[0].webContents.send('remote-conversation', updates), changes)
        await expect.poll(async () => Object.values(await views(page)).filter(v => v === 'chat').length).toBe(sessions.length)
        const read = () => page.evaluate(() => (window as unknown as { batchCounts: { writes: number; commits: number; chats: number } }).batchCounts)
        await expect.poll(async () => (await read()).chats).toBe(sessions.length)
        const counts = await read()
        console.log('T1768 renderer', counts)
        expect(counts).toEqual({ writes: 1, commits: 1, chats: sessions.length })
    } finally {
        await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T1768 New session on another Mac opens Codex in Chat before the first prompt', async () => {
    const box = sandbox()
    const id = randomUUID()
    const timestamp = new Date().toISOString()
    const folder = path.join(box.home, '.codex', 'sessions', ...timestamp.slice(0, 10).split('-'))
    const file = path.join(folder, `rollout-${timestamp.slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`)
    const payload = { id, timestamp, cwd: fs.realpathSync(box.home), source: 'cli', originator: 'codex-tui' }
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ timestamp, type: 'session_meta', payload }) + '\n')
    if (fs.existsSync('/usr/sbin/lsof')) fs.symlinkSync('/usr/sbin/lsof', path.join(box.bin, 'lsof'))
    fs.writeFileSync(path.join(box.bin, 'codex'), [
        '#!' + process.execPath,
        `require('fs').openSync(${JSON.stringify(file)}, 'a')`,
        `process.argv.push('--agent', 'codex', '--work-ms', '200', '--transcript', ${JSON.stringify(file)})`,
        `require(${JSON.stringify(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))})`
    ].join('\n'), { mode: 0o755 })
    const ctx = await launchAppWithWorkspaces([{ id: 'work', name: 'Codex project', path: box.root, sessions: [{ id: 'shell', name: 'My shell' }] }], {
        env: { HOME: box.root, CLIMANAGER_HOME: path.join(box.root, 'api'), CODEX_HOME: '', CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh') },
        settings: { showHomeWorkspace: false, newSessionView: undefined },
        config: { remoteHosts: [{ id: 'mini', name: 'Mini', target: 'fakehost', enabled: true, createdAt: 1 }] }
    })
    try {
        const { page } = ctx
        await chooseSidebarView(page, 'list')
        await page.getByTestId('all-sessions-new-session').click()
        await page.locator('[data-new-session-host]').selectOption('mini')
        const run = page.locator('[data-related-new-template]')
        await run.selectOption('builtin-codex')
        await page.locator('[data-related-new-name]').fill('Remote Codex')
        await page.locator('[data-related-new-create]').click()
        await expect(page.getByTestId('view-toggle')).toHaveAttribute('data-mode', 'chat', { timeout: 20_000 })
        const composer = page.getByTestId('chat-composer')
        await expect(composer).toBeFocused()
        await composer.fill('Read the status')
        await composer.press('Enter')
        await expect(page.getByTestId('chat-answer')).toContainText('Echo: Read the status', { timeout: 15_000 })
    } finally {
        await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})
