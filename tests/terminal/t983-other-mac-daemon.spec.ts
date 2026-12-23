import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote as q } from '../../src/shared/remoteSession'

/**
 * T983 (the host's CLI Manager runs the sessions, decision 0024) — `&Mini …` and the line beside the Map when the other
 * Mac's own terminal host holds the shell. Two real apps as T481: the «Mini» and the «MacBook», whose host entry says
 * «Open new sessions in CLI Manager»; the bridge is the built one run by `sh -c`, and a file turns it into a Mac that
 * does not answer or an older CLI Manager.
 *
 * The task goes in once, with its relation and no AI mark, and waits in the new session's Chat when the agent asks first.
 * A Mac that starts nothing gives the words back and says why. A line reaches the shell there; a password is hidden; words
 * typed on either Mac are shown before anything runs together. `T983_SHOTS=<dir>` keeps `<T983_LABEL>-daemon-*.png`.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const CHAT = 't983d-chat'
const CLAUDE_ID = '00000000-0000-4000-8000-0000000d983a'
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOTS = process.env.T983_SHOTS
const LABEL = process.env.T983_LABEL ?? 'after'

const apps: LaunchResult[] = []
const temps: string[] = []
const pids: number[] = []
const temp = (name: string): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), `t983d-${name}-`))
    temps.push(made)
    return made
}
test.afterEach(async () => {
    for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
    for (const pid of pids.splice(0)) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(300)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-daemon-${name}.png`) })
}

const config = (ctx: LaunchResult): any => JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf-8'))
const sessionsOf = (ctx: LaunchResult): any[] => config(ctx).workspaces.flatMap((w: any) => w.sessions ?? [])
const named = (ctx: LaunchResult, name: string): any => sessionsOf(ctx).find((s) => s.name === name)

type Mode = 'ok' | 'silent' | 'old'
interface Link { command: string; set: (mode: Mode) => void; /** seconds before that Mac refuses */ slow: (seconds: number) => void }

/** The MacBook's way to the other Mac; `mini` is the user data of the app there. */
function link(host: Sandbox, mini: string | null, first: Mode): Link {
    const file = path.join(host.root, 'link-mode')
    const wait = path.join(host.root, 'link-wait')
    fs.writeFileSync(file, first)
    fs.writeFileSync(wait, '0')
    const refused = JSON.stringify({ t: 'hello', ok: false, protocol: 0, pid: 0, generation: '', error: 'daemon-too-old' })
    return {
        command: `case "$(cat ${q(file)})" in silent) sleep "$(cat ${q(wait)})"; echo 'ssh: connect to host mini-host port 22: Operation timed out' >&2; exit 255;; `
            + `old) sleep "$(cat ${q(wait)})"; printf '%s\\n' ${q(refused)}; exit 2;; `
            + `*) HOME=${q(host.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini ?? host.root)};; esac`,
        set: (mode) => fs.writeFileSync(file, mode),
        slow: (seconds) => fs.writeFileSync(wait, String(seconds))
    }
}

/** The other Mac: its home has a quiet prompt and, first on its PATH, the `claude` the test writes. */
function otherHome(): Sandbox {
    const host = sandbox({ tmux: false, apiForward: true })
    temps.push(host.root)
    fs.mkdirSync(path.join(host.home, 'bin'))
    fs.mkdirSync(path.join(host.home, 'shop'))
    fs.writeFileSync(path.join(host.home, '.zshrc'), `PS1='%1~ %% '\nunsetopt PROMPT_SP\nexport PATH=${q(path.join(host.home, 'bin'))}:$PATH\n`)
    return host
}

/** `asks`: it asks whether to trust the folder before it takes anything. Every start is a new conversation. */
function claudeThere(host: Sandbox, asks: boolean): void {
    fs.writeFileSync(path.join(host.home, 'bin', 'claude'), `#!/bin/bash
echo start >> "$HOME/starts"
N=$(wc -l < "$HOME/starts" | tr -d ' ')
ID=83983983-0000-4000-8000-00000000000$N
${asks ? `printf 'Do you trust the files in this folder?\\n\\n❯ 1. Yes, proceed\\n  2. No, exit\\n\\n Enter to confirm · Esc to cancel\\n'
stty -echo; IFS= read -r answer; stty echo; printf '%s' "$answer" > "$HOME/typed-at-question"; clear` : ''}
P="$HOME/.claude/projects/-shop"; mkdir -p "$P" "$HOME/.claude/sessions"
printf '{"pid":%s,"sessionId":"%s","kind":"interactive","entrypoint":"cli"}' $$ "$ID" > "$HOME/.claude/sessions/$$.json"
exec ${q(process.execPath)} ${q(MOCK)} --transcript "$P/$ID.jsonl"
`, { mode: 0o755 })
}

const turnsThere = (host: Sandbox): string => {
    const dir = path.join(host.home, '.claude/projects/-shop')
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('') : ''
}
const personTurns = (host: Sandbox, words: string): number =>
    turnsThere(host).split('\n').filter((row) => row.includes('"type":"user"') && row.includes(words)).length

async function launchMini(host: Sandbox): Promise<LaunchResult> {
    const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: path.join(host.home, 'shop'), name: 'shop', sessions: [{ id: 'mini-shell', name: 'Mini shell' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false },
        env: { HOME: host.home, CLIMANAGER_HOME: path.join(host.home, '.climanager'), CODEX_HOME: path.join(host.home, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
        config: { sessionsFromOtherMacs: { enabled: true } }
    })
    apps.push(mini)
    const file = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    pids.push(Number(fs.readFileSync(file, 'utf8').split('\n')[0]))
    return mini
}

async function launchMacBook(host: Sandbox, way: Link): Promise<LaunchResult> {
    const home = temp('mac')
    const project = path.join(home, 'shop')
    fs.mkdirSync(project)
    fs.writeFileSync(path.join(home, '.zshrc'), "PS1='%1~ %% '\nunsetopt PROMPT_SP\n")
    const claudeDir = path.join(home, '.claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CLAUDE_ID}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), transcript)
    const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', name: 'shop', path: project, sessions: [
        { id: CHAT, name: 'Shop lead', cliSessionId: CLAUDE_ID, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` }
    ] }], {
        settings: { showSessionStatus: false, showHomeWorkspace: false, portMonitorEnabled: false, controlApi: { enabled: true, port: 0 } },
        // no CLAUDE_CONFIG_DIR: the fake ssh would hand it to the Mini
        env: {
            HOME: home, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'),
            CLIMANAGER_TEST_SSH: path.join(host.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: way.command, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500'
        },
        config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', defaultCwd: '~/shop', enabled: true, runsCliManager: true, createdAt: 1 }] }
    })
    apps.push(mac)
    await resizeMainWindow(mac.app, 1280, 800)
    await waitForBufferText(mac.page, CHAT, 'Claude Code (mock)', 20_000)
    return mac
}

const box = (page: Page) => page.getByTestId('chat-composer')
const said = (page: Page) => page.getByTestId('chat-composer-note')

async function openChat(page: Page): Promise<void> {
    await page.locator(`[data-session-item="${CHAT}"]`).first().click()
    await page.getByTestId('view-toggle-chat').click()
    await expect(box(page)).toBeVisible()
}

async function sendToMini(page: Page, task: string): Promise<void> {
    await box(page).fill(`&Mini ${task}`)
    await expect(page.getByTestId('chat-mac-note')).toContainText('Opens Claude Code on Mini')
    await box(page).press('Enter')
}

test('T983 daemon: &Mac puts the task in once, under this session, and keeps it when the agent asks first', async () => {
    test.setTimeout(240_000)
    const host = otherHome()
    claudeThere(host, false)
    const mini = await launchMini(host)
    const mac = await launchMacBook(host, link(host, mini.userDataDir, 'ok'))
    const { page } = mac
    await openChat(page)

    await sendToMini(page, 'fix the login test')
    await expect(said(page)).toContainText('Opened «fix the login test» on Mini; the message went in.', { timeout: 60_000 })
    await shot(page, 'sent')
    const made = named(mac, 'fix the login test')
    expect(made.remote).toMatchObject({ host: 'mini-host', hostId: 'h-mini', via: 'daemon', cwd: '~/shop', command: 'claude' })
    expect(made.aiControl).toBeUndefined()
    expect(config(mac).sessionRelations.filter((r: any) => r.to === made.id)).toMatchObject([{ from: CHAT, kind: 'opened' }])
    await expect.poll(() => personTurns(host, 'fix the login test'), { timeout: 15_000 }).toBe(1)
    // the Mini shows the same session, as the MacBook's and nobody's AI
    await expect.poll(() => sessionsOf(mini).find((s) => s.id === made.id)?.fromOtherMac?.from ?? null, { timeout: 15_000 }).not.toBeNull()
    const there = sessionsOf(mini).find((s) => s.id === made.id)
    expect(there.name).toBe('fix the login test')
    expect(there.aiControl).toBeUndefined()
    // long enough for a second typing, a second look at the host and a second row
    await page.waitForTimeout(6000)
    expect(personTurns(host, 'fix the login test'), 'the task went in once').toBe(1)
    expect(fs.readFileSync(path.join(host.home, 'starts'), 'utf8').trim().split('\n')).toHaveLength(1)
    expect(sessionsOf(mac).filter((s) => s.name === 'fix the login test')).toHaveLength(1)
    // its Chat here: the person's words, not another session's
    await page.getByTestId('chat-composer-show-session').click()
    await expect(page.getByTestId('view-toggle-chat')).toBeVisible({ timeout: 20_000 })
    await page.getByTestId('view-toggle-chat').click()
    await expect(page.locator('.chat-view').getByText('fix the login test').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('[data-other-session]')).toHaveCount(0)

    // the agent asks first: nothing is typed over the question; once answered, the words are in its box
    claudeThere(host, true)
    await openChat(page)
    await sendToMini(page, 'update the docs')
    await expect(said(page)).toContainText('the message did not go in', { timeout: 60_000 })
    await shot(page, 'asks')
    const asked = named(mac, 'update the docs')
    expect(await termText(page, asked.id)).not.toContain('update the docs')
    await page.getByTestId('chat-composer-show-session').click()
    await writeToTerminal(page, asked.id, '\r')
    await expect.poll(() => fs.existsSync(path.join(host.home, 'typed-at-question')), { timeout: 10_000 }).toBe(true)
    expect(fs.readFileSync(path.join(host.home, 'typed-at-question'), 'utf8')).toBe('')
    await expect(page.getByTestId('view-toggle-chat')).toBeVisible({ timeout: 20_000 })
    if (!(await box(page).isVisible())) await page.getByTestId('view-toggle-chat').click()
    await expect(box(page)).toHaveValue('update the docs')
    await box(page).press('Enter')
    await expect.poll(() => personTurns(host, 'update the docs'), { timeout: 20_000 }).toBe(1)
})

for (const { mode, why } of [
    { mode: 'silent' as const, why: 'could not reach mini-host (ssh: connect to host mini-host port 22: Operation timed out)' },
    { mode: 'old' as const, why: 'CLI Manager on mini-host was updated, but the part that holds its terminals (its daemon) is still the older version' }
]) {
    test(`T983 daemon: a Mac that starts nothing (${mode}) gives the words back and says why`, async () => {
        test.setTimeout(150_000)
        const host = otherHome()
        claudeThere(host, false)
        const way = link(host, null, mode)
        const mac = await launchMacBook(host, way)
        const { page } = mac
        await openChat(page)
        const asked = Date.now()
        await sendToMini(page, 'fix the login test')
        await expect(said(page)).toContainText(/Nothing opened|did not go in/, { timeout: 60_000 })
        const took = Date.now() - asked
        await shot(page, mode)
        await expect.soft(said(page)).toContainText('Nothing opened on Mini')
        await expect.soft(said(page)).toContainText(why)
        await expect.soft(box(page)).toHaveValue('&Mini fix the login test')
        // words written while it was tried stay, after the ones that came back
        way.slow(1.5)
        await sendToMini(page, 'try again')
        await expect(box(page)).toHaveValue('')
        await box(page).fill('and this')
        await expect.soft(box(page)).toHaveValue('&Mini try again\nand this', { timeout: 20_000 })
        await expect.poll(() => sessionsOf(mac).length).toBe(1)
        expect.soft(named(mac, 'fix the login test'), 'no empty session is left').toBeUndefined()
        expect.soft(config(mac).sessionRelations ?? [], 'nor a relation to one').toEqual([])
        expect.soft(took, 'said when it is known, not after the wait for a slow start').toBeLessThan(12_000)
        expect(fs.existsSync(path.join(host.home, 'starts'))).toBe(false)

        // a shell that never started, beside the Map: why, not «ended»
        const discovery = JSON.parse(fs.readFileSync(await apiFile(mac), 'utf8'))
        const opened = await fetch(discovery.url + '/v1/sessions', {
            method: 'POST', headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ workspaceId: 'ws-mac', host: 'Mini', name: 'Mini dev' })
        }).then((r) => r.json()) as any
        expect.soft(opened.terminalStarted).toBe(false)
        expect.soft(opened.note, 'the Control API says why too').toContain(why)
        const front = await page.evaluate(async (id) => (await window.api.shellPeek(id) as any).front, opened.session.id)
        expect.soft(front).toMatchObject({ kind: 'closed' })
        expect.soft(front.reason).toContain(why)
    })
}

const apiFile = async (ctx: LaunchResult): Promise<string> => ctx.app.evaluate(() => `${process.env.CLIMANAGER_HOME}/control-api.json`)

test('T983 daemon: one line for a shell in the other Mac\'s terminal host', async () => {
    test.setTimeout(240_000)
    const host = otherHome()
    const shop = path.join(host.home, 'shop')
    fs.writeFileSync(path.join(shop, 'README.md'), '')
    fs.writeFileSync(path.join(shop, 'ask.sh'), 'printf "Password: "\nread -rs word\necho\necho "got ${#word} letters"\n')
    fs.writeFileSync(path.join(shop, 'serve.sh'), 'echo "ready on 5173"\nwhile read -r l; do echo "heard: $l"; done\n')
    const mini = await launchMini(host)
    const way = link(host, mini.userDataDir, 'ok')
    const mac = await launchMacBook(host, way)
    const { page } = mac
    const discovery = JSON.parse(fs.readFileSync(await apiFile(mac), 'utf8'))
    const opened = await fetch(discovery.url + '/v1/sessions', {
        method: 'POST', headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: 'ws-mac', host: 'Mini', name: 'Mini dev' })
    }).then((r) => r.json()) as any
    const id = opened.session.id as string
    expect(opened.session.remote.runsIn).toBe('cli-manager')
    await expect.poll(() => sessionsOf(mini).some((s) => s.id === id), { timeout: 15_000 }).toBe(true)
    await expect.poll(() => sessionsOf(mac).find((s) => s.id === 'mini-shell')?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)

    const line = page.locator(`[data-shell-line="${id}"]`)
    const field = line.locator('input')
    const tail = page.locator(`[data-session-peek-tail="${id}"]`)
    const enter = async (words: string): Promise<void> => { await field.fill(words); await field.press('Enter') }
    const size = (): Promise<string> => page.evaluate(async (sid) => JSON.stringify((await window.api.feedbackTerminalContext(sid)).terminal?.size), id)
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await page.locator(`[data-map-page] [data-map-node="${id}"]`).click()
    await expect(line).toHaveAttribute('data-front', 'unknown', { timeout: 10_000 })
    const before = await size()

    await enter('echo THERE-$((6*7)) in ${PWD##*/}')
    await expect(tail).toContainText('THERE-42 in shop', { timeout: 5000 })
    await shot(page, 'shell-ran')

    // a program there: the line is its input, ⌃C ends it
    await enter('sh serve.sh')
    await expect(tail).toContainText('ready on 5173', { timeout: 5000 })
    await enter('hello there')
    await expect(tail).toContainText('heard: hello there', { timeout: 5000 })
    await line.locator('[data-shell-interrupt]').click()
    await enter('echo BACK-$((1+1))')
    await expect(tail).toContainText('BACK-2', { timeout: 5000 })

    // a password there
    await enter('sh ask.sh')
    await expect(line).toHaveAttribute('data-front', 'secret', { timeout: 6000 })
    await expect(field).toHaveAttribute('type', 'password')
    await shot(page, 'shell-password')
    await enter('hunter22')
    await expect(tail).toContainText('got 8 letters', { timeout: 5000 })
    await expect(tail).not.toContainText('hunter22')
    await expect(line).toHaveAttribute('data-front', 'unknown', { timeout: 6000 })

    // words left on its line — typed on the Mini, then here
    const refused = line.locator('[data-shell-line-refused="line_busy"]')
    for (const [where, type] of [
        ['the Mini', () => mini.page.evaluate((sid) => window.api.writeTerminal(sid, 'echo LEFT-'), id)],
        ['the MacBook', () => writeToTerminal(page, id, 'echo LEFT-')]
    ] as const) {
        await type()
        await expect(tail).toContainText('% echo LEFT-', { timeout: 8000 })
        await enter(`echo MINE-${where.length}`)
        await expect.soft(refused, `words typed on ${where}`).toContainText('echo LEFT-', { timeout: 4000 })
        if (where === 'the Mini') await shot(page, 'shell-held')
        if (await refused.isVisible()) await refused.getByRole('button').click()
        await expect.soft(tail, `after words typed on ${where}`).toContainText(`\nMINE-${where.length}`, { useInnerText: true, timeout: 5000 })
        await expect.soft(tail).not.toContainText('LEFT-echo')
        await enter('clear')
        await expect(tail).not.toContainText('LEFT', { timeout: 5000 })
    }
    expect(await size(), 'its size stays').toBe(before)

    // the other way round: the Mini's own shell, where the MacBook left words
    const sendOn = (ctx: LaunchResult, sid: string, front: string, text: string): Promise<any> =>
        ctx.page.evaluate(([s, kind, words]) => window.api.sendShellLine(s, { text: words, front: { kind } as any }), [sid, front, text] as const)
    await page.evaluate(() => window.api.shellPeek('mini-shell'))
    await writeToTerminal(page, 'mini-shell', 'echo FROM-MAC-')
    await waitForBufferText(mini.page, 'mini-shell', 'echo FROM-MAC-', 10_000)
    expect.soft(await sendOn(mini, 'mini-shell', 'shell', 'echo MINI')).toMatchObject({ status: 'rejected', reason: 'line_busy', held: expect.stringContaining('echo FROM-MAC-') })
    await writeToTerminal(page, 'mini-shell', '\x15')

    // the way there breaks: the box closes and says so; back again, the same shell takes a line
    way.set('silent')
    const bridges = execFileSync('pgrep', ['-f', `ptyDaemonBridge.js --user-data ${mini.userDataDir}`]).toString().trim().split('\n').map(Number)
    for (const pid of bridges) process.kill(pid, 'SIGTERM')
    await expect(line).toHaveAttribute('data-front', 'closed', { timeout: 10_000 })
    await expect.soft(line).not.toContainText('has ended')
    await shot(page, 'shell-away')
    way.set('ok')
    await expect(line).toHaveAttribute('data-front', 'unknown', { timeout: 45_000 })
    await enter('echo AGAIN-$((2+2))')
    await expect(tail).toContainText('AGAIN-4', { timeout: 8000 })
})
