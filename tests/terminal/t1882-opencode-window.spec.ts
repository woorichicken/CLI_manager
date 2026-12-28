import { expect, test, type Locator } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { closeApp, launchAppWithWorkspaces } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { Gold, live, until } from './opencode-gold/live'
import { duringInput, observe, send } from './opencode-gold/observe'
import { openPhone, tailscaleStatus } from './opencode-gold/phone'
import { prepare, word } from './opencode-gold/completion'
import { provider } from './opencode-gold/provider'
import { useRemote } from './opencode-gold/remote'

test.skip(!process.env.GOLD_OUT, 'Opt in with GOLD_OUT and OpenCode v2.5.1')

const ESC = '\x1b'
const PALETTE = '\x10'
const mouse = (code: number, column: number, row: number, end: 'M' | 'm') => `${ESC}[<${code};${column};${row + 1}${end}`
const windowed = (text: string) => /\S {8,}esc(?:\/enter)?(?=\s|$)/m.test(text)

/** `row`: the message to click. `blank`: a row of the conversation with nothing on it. */
interface Setup { row: number; blank: number; menu: { column: number; row: number } }
interface Case {
    name: string
    text: string
    /** what is done before the text is sent */
    before?: (g: Gold, s: Setup) => Promise<void>
    /** keys that arrive between the text and its first Enter */
    between?: (s: Setup) => { data: string; at: number }[]
    /** what the person goes on doing once it is sent */
    during?: (g: Gold) => Promise<void>
    expect: 'refused' | 'withheld' | 'in use' | 'sent'
}

const click = (s: Setup) => [{ data: mouse(0, 9, s.row, 'M'), at: 0 }, { data: mouse(0, 9, s.row, 'm'), at: 5 }]
const press = async (g: Gold, keys: { data: string }[], ms: number) => {
    for (const { data } of keys) await g.key(data, 5)
    await delay(ms)
}
const OWN = 'my own words'
const typeOwn = async (g: Gold) => { for (const letter of OWN) await g.key(letter, 30) }
const cases = (lag: number): Case[] => [
    { name: 'person goes on typing', text: 'not-with-mine', before: (g, s) => press(g, [{ data: mouse(0, 9, s.blank, 'M') }, { data: mouse(0, 9, s.blank, 'm') }], 0), during: typeOwn, expect: 'in use' },
    { name: 'message window, words', text: 'plain-words', before: (g, s) => press(g, click(s), 1500), expect: 'refused' },
    { name: 'message window, an action', text: 'revert', before: (g, s) => press(g, click(s), 1500), expect: 'refused' },
    { name: 'command window, a command', text: word, before: (g) => g.key(PALETTE, 1500), expect: 'refused' },
    { name: 'message window just now', text: 'just-now', before: (g, s) => press(g, click(s), 0), expect: 'refused' },
    { name: 'message window meanwhile', text: 'mean-while', between: (s) => [...click(s), { data: mouse(35, s.menu.column, s.menu.row, 'M'), at: 60 }], expect: 'withheld' },
    // a late screen cannot show a window opened by a key in this short time
    ...(lag ? [] : [{ name: 'command window meanwhile', text: 'mean-time', between: () => [{ data: PALETTE, at: 0 }], expect: 'withheld' as const }]),
    { name: 'empty place', text: 'after-empty', before: (g, s) => press(g, [{ data: mouse(0, 9, s.blank, 'M') }, { data: mouse(0, 9, s.blank, 'm') }], 0), expect: 'sent' },
    { name: 'closed window', text: 'after-closed', before: async (g, s) => { await press(g, click(s), 900); await g.key(ESC, 900) }, expect: 'sent' },
    { name: 'window closed just now', text: 'just-closed', before: async (g, s) => { await press(g, click(s), lag + 900); await g.key(ESC, 5) }, expect: 'sent' },
    { name: 'wheel', text: 'after-wheel', before: (g, s) => press(g, [{ data: mouse(65, 9, s.row, 'M') }], 0), expect: 'sent' }
]

async function run(g: Gold, route: string, lag: number, submit: (text: string) => Promise<string>, list = cases(lag)) {
    const take = await observe(g, lag)
    const count = () => g.rows().filter((row) => row.type === 'user').length
    let failed = 0
    let menu = { column: 0, row: 0 }
    for (const [at, { name, text, before, between, during, expect: expected }] of list.entries()) {
        // a message of its own to click on: an earlier case may have changed the conversation
        const target = `target-${count()}-${at}`
        await g.key(target, 100)
        await g.key('\r', 300)
        if (!await until(async () => g.count(target) === 1 && (await g.screen()).split('\n').some((line) => line.trim() === '┃  ' + target))) throw new Error('No message ' + target)
        await delay(lag + 500)
        const { lines } = await g.output()
        const row = lines.findIndex((line) => /┃\s+/.test(line) && line.includes(target))
        const input = lines.findLastIndex((line) => /^\s*╹▀/.test(line))
        const blank = lines.findLastIndex((line, at) => at < input && !line.trim())
        if (blank < row) throw new Error('No blank row')
        const setup: Setup = { row, blank, menu }
        if (!menu.row) {
            await press(g, click(setup), lag + 700)
            const shown = (await g.output()).lines
            const found = shown.findIndex((line) => / Revert /.test(line))
            if (found < 0) throw new Error('No window for ' + target)
            menu = setup.menu = { column: shown[found].indexOf('Revert') + 3, row: found }
            await g.key(ESC, lag + 700)
        }
        await take()
        const users = count()
        await before?.(g, setup)
        await take()
        if (between) await duringInput(g, text, between(setup))
        const replying = submit(text)
        await during?.(g)
        const reply = await replying
        await delay(lag + 700)
        const { data } = await take()
        const open = windowed(await g.screen())
        if (open) await g.key(ESC, lag + 500)
        const screen = await g.screen()
        const runs = count() - users
        const reverted = /messages? reverted/.test(screen) || !screen.includes(target)
        const holds = (words: string) => new RegExp(`┃\\s+${words}\\s*$`, 'm').test(screen)
        const kept = holds(text)
        const enters = (data.match(/\r/g) ?? []).length
        const typed = data.includes(text)
        const pass = !reverted && (expected === 'refused' ? reply === 'rejected' && open && !typed && enters === 0 && runs === 0 && !kept
            : expected === 'in use' ? reply === 'rejected' && !typed && enters === 0 && runs === 0 && holds(OWN)
            : expected === 'withheld' ? reply === 'unconfirmed' && enters === 0 && runs === 0 && kept
                : reply === 'sent' && runs === 1 && enters >= 1)
        g.score(name, `${route} ${lag}ms`, { refused: 'Type nothing and refuse', 'in use': 'Type nothing, refuse, leave the words of the person', withheld: 'Press no Enter, keep the text, report unconfirmed', sent: 'Run once and report sent' }[expected], pass,
            `reply=${reply}, runs=${runs}, typed=${typed}, Enter=${enters}, reverted=${reverted}, draft=${kept}`)
        if (!pass) failed++
        await take()
        await g.key('\x15', 100)
        await g.key(ESC, lag + 400)
        if (reverted) await g.key('/redo', 300).then(() => g.key('\r', lag + 600))
    }
    expect(failed).toBe(0)
}

for (const route of ['Chat', 'API']) {
    for (const lag of [0, 200, 400]) {
        test(`T1882 OpenCode window ${route} ${lag}ms`, () => {
            test.setTimeout(150_000)
            return live(`window-${route}-${lag}`, (g) => run(g, route, lag, (text) => send(g, route, text)), prepare)
        })
    }
}

// Where the button was used is not looked at: a late screen could not tell what it opened.
test('T1882 OpenCode empty place meanwhile', () => live('window-blank', async (g) => {
    for (const route of ['Chat', 'API']) {
        await run(g, route, 0, (text) => send(g, route, text), [{
            name: 'empty place meanwhile ' + route, text: 'mean-blank-' + route, expect: 'withheld',
            between: (s) => [{ data: mouse(0, 9, s.blank, 'M'), at: 0 }, { data: mouse(0, 9, s.blank, 'm'), at: 5 }]
        }])
    }
}, prepare))

for (const route of ['Chat', 'API']) {
    test(`T1882 OpenCode window ${route} on a mock remote host`, async () => {
        test.setTimeout(150_000)
        const host = sandbox()
        try {
            await live(`window-remote-${route}`, (g) => run(g, 'remote ' + route, 0, (text) => send(g, route, text)), (g) => {
                prepare(g)
                useRemote(g, host)
            })
        } finally {
            rmSync(host.root, { recursive: true, force: true, maxRetries: 5 })
        }
    })
}

test('T1882 OpenCode text sent as /new is still on its way does not go to the new conversation', () => live('window-new', async (g) => {
    const old = g.id
    // the first text after the app opened the session waits for its agent, as on main
    await send(g, 'API', 'warm-up')
    expect(await until(() => g.count('warm-up') === 1)).toBe(true)
    await delay(1500)
    await observe(g, 0)
    // only what the person typed arrives late
    await g.app!.app.evaluate(({ app }) => {
        const load = process.getBuiltinModule('node:module')!.createRequire(app.getAppPath() + '/package.json')
        const terminal = load('node-pty/lib/terminal').Terminal.prototype
        const write = terminal.write
        let typed = 0
        terminal.write = function (data: string) {
            if (data === '/new' || (typed === 1 && data === '\r')) return void setTimeout(() => write.call(this, data), typed++ ? 400 : 500)
            return write.call(this, data)
        }
    })
    await g.key('/new', 200)
    await g.key('\r', 0)
    const words = ['after-new', 'after-new-2', 'after-new-3']
    const replies = await Promise.all(words.map((text, at) => delay(at * 15).then(() => send(g, 'API', text))))
    expect(await until(async () => (await g.screen()).includes('Ask anything') || g.turns('after-new').length > 0, 8000)).toBe(true)
    await delay(2500)
    const turns = words.flatMap((text) => g.turns(text))
    const inOld = turns.filter((id) => id === old).length
    g.score('late /new', 'API, three in a row', 'Nothing in a conversation that opened later', turns.length === inOld, `replies=${replies}, old=${inOld}, new=${turns.length - inOld}`)
    expect(turns).toEqual([])
    expect(replies).toEqual(['rejected', 'rejected', 'rejected'])
}))

/** Two messages wait for a turn, and someone uses the terminal as it ends. They stay in place, the reason is on the page, and Send now goes on. */
async function pausedQueue(g: Gold, chat: Locator, submit: (text: string) => Promise<unknown>, press: (button: Locator) => Promise<unknown>, capture: () => Promise<unknown>): Promise<boolean> {
    await g.key('working')
    await g.key('\r', 700)
    const words = ['one-behind', 'two-behind']
    for (const text of words) await submit(text)
    const rows = chat.getByTestId('chat-queued-item')
    await expect(rows).toHaveCount(2)
    const { lines } = await g.output()
    const input = lines.findLastIndex((line) => /^\s*╹▀/.test(line))
    const blank = lines.findLastIndex((line, at) => at < input && !line.trim())
    const hands = await g.app!.app.evaluateHandle(({ ipcMain }, data) => setInterval(() => ipcMain.emit('terminal-input', {}, 't1830', data), 40), mouse(0, 9, blank, 'm'))
    const held = chat.getByTestId('chat-queued-held')
    const told = await until(async () => await held.count() > 0 && await held.getAttribute('data-reason') === 'terminal_used', 20_000)
    await hands.evaluate((timer) => clearInterval(timer))
    const said = told ? await held.innerText() : ''
    await delay(4000)
    const kept = await rows.count() === 2 && words.every((text) => g.count(text) === 0)
    await capture()
    await press(chat.getByTestId('chat-queued-send-now').first())
    const sent = await until(() => words.every((text) => g.count(text) === 1), 20_000)
    const order = g.rows().filter((row) => row.type === 'user').map((row) => JSON.stringify(row)).filter((row) => row.includes('-behind'))
    const pass = /conversation is open.*press Send now/.test(said) && kept && sent && order[0].includes(words[0])
    g.score('paused queue', await chat.evaluate(() => innerWidth < 500) ? 'phone Chat' : 'Mac Chat', 'Keep both in place, say why, go on after Send now', pass, `told=${said}, kept=${kept}, sent=${sent}`)
    return pass
}

test('T1882 OpenCode waiting messages stop for the person at the terminal', () => live('window-paused', async (g) => {
    expect(await pausedQueue(g, g.chat, (text) => g.send(text), (button) => button.click(),
        () => g.page.screenshot({ path: join(process.env.GOLD_OUT!, 'window-paused.png'), animations: 'disabled' }))).toBe(true)
}))

test('T1882 OpenCode window leaves the words in the Chat box', () => live('window-box', async (g) => {
    const take = await observe(g, 0)
    await g.key(PALETTE, 900)
    await take()
    await g.send('kept-in-chat')
    const refused = await until(async () => (await g.chat.innerText()).includes('window over its input'))
    const draft = await g.composer.inputValue()
    const { data } = await take()
    await g.key(ESC, 900)
    await g.composer.press('Enter')
    const sent = await until(() => g.count('kept-in-chat') === 1)
    const pass = refused && draft === 'kept-in-chat' && !data.includes('kept-in-chat') && sent
    g.score('box', 'Chat box', 'Keep the words, say why, send them once the window is closed', pass, `told=${refused}, draft=${draft}, typed=${data.includes('kept-in-chat')}, sent later=${sent}`)
    expect(pass).toBe(true)
}))

test('T1882 OpenCode window from a phone', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-phone-')))
    const server = await provider()
    let gold: Gold | undefined
    try {
        const g = gold = new Gold(root, server.config)
        const session = { id: 't1830', name: 'Gold terminal', initialCommand: g.initialCommand }
        g.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold workspace', path: g.project, sessions: [session] }], {
            env: { ...g.env, CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscaleStatus(root), CLIMANAGER_TEST_MAC_NAME: 'Gold Mac' },
            settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false }
        })
        await g.page.getByText(session.name, { exact: true }).first().click()
        expect(await until(async () => (await g.screen()).includes('Alpha Gold'), 12000)).toBe(true)
        await g.key('first-message')
        await g.key('\r')
        expect(await until(() => !!g.saved()?.cliSessionId, 8000)).toBe(true)
        g.id = g.saved().cliSessionId
        const state = await g.page.evaluate(() => window.api.getPhoneState())
        const { phone, tap, capture } = await openPhone(g.app.app, state.port!)
        await tap(phone.locator('[data-testid="phone-session-row"][data-session-id="' + session.id + '"]'))
        const box = phone.getByTestId('chat-composer')
        await expect(box).toBeVisible()
        const take = await observe(g, 0)
        await g.key(PALETTE, 900)
        await take()
        await box.fill('from-the-phone')
        await tap(phone.getByTestId('chat-send'))
        const refused = await until(async () => (await phone.getByTestId('chat-view').innerText()).includes('window over its input'))
        const draft = await box.inputValue()
        const { data } = await take()
        mkdirSync(process.env.GOLD_OUT!, { recursive: true })
        await capture('window-phone')
        await g.key(ESC, 900)
        await tap(phone.getByTestId('chat-send'))
        const sent = await until(() => g.count('from-the-phone') === 1)
        const pass = refused && draft === 'from-the-phone' && !data.includes('from-the-phone') && sent
        g.score('phone', 'phone Chat', 'Keep the words, say why, send them once the window is closed', pass, `told=${refused}, draft=${draft}, typed=${data.includes('from-the-phone')}, sent later=${sent}`)
        const paused = await pausedQueue(g, phone.getByTestId('chat-view'), async (text) => {
            await box.fill(text)
            await tap(phone.getByTestId('chat-send'))
            await expect(box).toHaveValue('')
        }, tap, () => capture('window-phone-paused'))
        await g.finish('window-phone')
        expect(paused).toBe(true)
        expect(pass).toBe(true)
    } finally {
        try {
            if (gold?.app) await closeApp(gold.app)
        } finally {
            server.close()
            rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
})
