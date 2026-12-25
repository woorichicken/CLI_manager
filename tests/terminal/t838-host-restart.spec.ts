import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, termText, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'

/**
 * T838 — fb-1222: the other Mac's terminal host restarts (SIGKILL). On this Mac, what its sessions hung under comes
 * back with them, and a session this Mac had started there goes on with its conversation — on Enter, and when this app
 * starts again. Two real apps as T481; the agent there is chat-mock under the name `claude`. T838_SHOTS · T838_LABEL.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const flat = (text: string): string => text.replace(/·/g, ' ').replace(/\n/g, '')

const CONVERSATION = '83883883-0000-0000-0000-000000000001'

test('T838 relations and conversations survive the other Mac\'s terminal host restarting', async () => {
    test.setTimeout(240_000)
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const pids = new Set<number>()
    let again: ElectronApplication | null = null
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    try {
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        // a zsh that is ending does not write its history into the folder while it is being deleted
        fs.writeFileSync(path.join(box.home, '.zshrc'), 'unset HISTFILE\n')
        // The Mini's `claude`: a new conversation has a new id, --resume keeps the one it names, and it says how it was started.
        const agent = path.join(box.home, 'claude')
        fs.writeFileSync(agent, `#!/bin/sh
echo "$*" >> "$HOME/starts"
ID=
while [ $# -gt 0 ]; do [ "$1" = --resume ] && ID=$2; shift; done
if [ -z "$ID" ]; then if [ -e "$HOME/first" ]; then ID=83883883-0000-0000-0000-0000000000ff; else ID=${CONVERSATION}; touch "$HOME/first"; fi; fi
P="$HOME/.claude/projects/-h"; mkdir -p "$P" "$HOME/.claude/sessions"
printf '{"pid":%s,"sessionId":"%s","kind":"interactive","entrypoint":"cli"}' $$ "$ID" > "$HOME/.claude/sessions/$$.json"
exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"
`, { mode: 0o755 })
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t838-mini-'), name: 'Mini work', sessions: [{ id: 'mini-lead', name: 'Mini lead' }] }], {
            env: { HOME: box.home, CLIMANAGER_HOME: path.join(box.home, '.climanager'), CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        const daemonPid = (): number => { try { return Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]) } catch { return 0 } }
        await expect.poll(daemonPid, { timeout: 15_000 }).toBeGreaterThan(0)
        pids.add(daemonPid())
        const restartHost = async (): Promise<void> => {
            const old = daemonPid()
            process.kill(old, 'SIGKILL')
            await expect.poll(daemonPid, { timeout: 20_000 }).not.toBe(old)
            await expect.poll(daemonPid, { timeout: 20_000 }).toBeGreaterThan(0)
            pids.add(daemonPid())
        }

        const macApi = temp('climanager-t838-api-')
        const env = {
            HOME: temp('climanager-t838-home-'), CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500',
            CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        }
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t838-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-boss', name: 'Boss' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } }, env,
            config: {
                remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }]
            }
        })
        apps.push(mac)
        const config = (): any => JSON.parse(fs.readFileSync(path.join(mac.userDataDir, 'config.json'), 'utf8'))
        const session = (id: string): any => config().workspaces.flatMap((w: any) => w.sessions ?? []).find((s: any) => s.id === id)
        await expect.poll(() => fs.existsSync(path.join(macApi, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const discovery = JSON.parse(fs.readFileSync(path.join(macApi, 'control-api.json'), 'utf8'))
        const api = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
            const res = await fetch(discovery.url + route, { method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
            const text = await res.text()
            return { status: res.status, json: text ? JSON.parse(text) : null }
        }

        // the Mini's own session hangs under one of this Mac's, and one this Mac starts there talks
        await expect.poll(() => session('mini-lead')?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)
        expect((await api('POST', '/v1/sessions/mac-boss/relations', { child: 'mini-lead' })).status).toBe(201)
        const pair = config().sessionRelations.find((r: any) => r.to === 'mini-lead')
        const miniIn = config().workspaces.find((w: any) => w.sessions.some((s: any) => s.id === 'mini-lead')).id
        await mac.page.evaluate((workspaceId) => window.api.updateSessionMemo(workspaceId, 'mini-lead', 'written here', ['page two']), miniIn)
        const opened = await api('POST', '/v1/sessions', { workspaceId: 'ws-mac', host: 'Mini', name: 'Mini worker', command: `${agent} --model haiku`, focus: true })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)
        const id = opened.json.session.id as string
        await expect.poll(() => session(id)?.remote?.conversation?.id, { timeout: 30_000 }).toBe(CONVERSATION)
        // asked again now that a conversation was found after the command was made ready: nothing may be typed into it
        expect.soft((await mac.page.evaluate((sid) => window.api.getRemoteLaunchCommand(sid), id)) ?? null, 'the command after the conversation changed').toBeNull()
        expect((await api('POST', `/v1/sessions/${id}/input`, { text: 'remember blue' })).status).toBe(200)
        const copy = path.join(mac.userDataDir, 'remote-transcripts', `${id}.jsonl`)
        await expect.poll(() => (fs.existsSync(copy) ? fs.readFileSync(copy, 'utf8') : ''), { timeout: 20_000 }).toContain('remember blue')
        const screen = async (page: Page): Promise<string> => flat(await termText(page, id))
        // read from a file: the agent clears the screen as it starts
        const starts = (): string[] => fs.readFileSync(path.join(box.home, 'starts'), 'utf8').trim().split('\n')
        expect(starts()).toEqual(['--model haiku'])

        await restartHost()
        await expect.poll(() => session('mini-lead') ?? null, { timeout: 20_000 }).toBeNull()
        expect(config().sessionRelations.filter((r: any) => r.to === 'mini-lead')).toEqual([])
        expect.soft(config().closedMemos?.map((m: any) => m.pages), 'its memo is kept meanwhile').toEqual([['written here', 'page two']])
        // the Mini's person presses Enter there: the same session has a shell again
        await mini.page.evaluate(() => window.api.writeTerminal('mini-lead', '\r'))
        await expect.poll(() => session('mini-lead')?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)
        expect.soft(session('mini-lead')?.memo, 'it is never here without its memo').toBe('written here')
        await mac.page.waitForTimeout(3000)
        expect.soft(config().sessionRelations.find((r: any) => r.to === 'mini-lead') ?? null, 'the pair is back as it was').toEqual(pair)
        expect.soft(session('mini-lead'), 'its memo came back with it').toMatchObject({ memo: 'written here', memoPages: ['page two'] })
        expect.soft(config().closedMemos).toEqual([])
        await chooseSidebarView(mac.page, 'tree')
        await expect.soft(mac.page.locator('[data-session-item="mini-lead"]').first()).toBeVisible()
        await mac.page.waitForTimeout(1000)
        if (process.env.T838_SHOTS) await mac.page.screenshot({ path: path.join(process.env.T838_SHOTS, `add1-tree-${process.env.T838_LABEL ?? 'after'}.png`) })

        // Enter in the lost session goes on with the conversation it had
        await expect.poll(() => screen(mac.page), { timeout: 20_000 }).toMatch(/Press Enter/)
        await mac.page.evaluate((sid) => window.api.writeTerminal(sid, '\r'), id)
        await mac.page.waitForTimeout(8000)
        expect.soft(starts().slice(1), 'what Enter started').toEqual([`--model haiku --resume ${CONVERSATION}`])
        expect.soft(session(id)?.remote?.conversation?.id, 'the saved id is not lost').toBe(CONVERSATION)
        await mac.page.getByTestId('view-toggle-chat').click()
        await mac.page.waitForTimeout(3000)
        await expect.soft(mac.page.locator('.chat-view').getByText('remember blue').first(), 'the Chat still has it').toBeVisible()
        if (process.env.T838_SHOTS) await mac.page.screenshot({ path: path.join(process.env.T838_SHOTS, `add1-worker-${process.env.T838_LABEL ?? 'after'}.png`) })

        // the host's login profile opens a program of its own: nothing is typed into it, and the conversation is still the
        // one to go on with when the host is gone again before any agent was seen
        await mac.page.getByTestId('view-toggle-terminal').click()
        // with the Memos tab open all along: a memo deleted while its session was away is not back with the session
        await mac.page.keyboard.press('Meta+6')
        const memoCard = mac.page.locator('[data-memo-card="mini-lead"]')
        await expect(memoCard).toHaveCount(1)
        await restartHost()
        await expect.poll(() => session('mini-lead') ?? null, { timeout: 20_000 }).toBeNull()
        const closedToggle = mac.page.locator('[data-memos-closed-toggle]')
        if (await closedToggle.getAttribute('aria-expanded') !== 'true') await closedToggle.click()
        await memoCard.hover()
        await memoCard.locator('[data-memo-delete]').click()
        await memoCard.locator('[data-memo-delete]').click()
        await expect(memoCard).toHaveCount(0)
        await mini.page.evaluate(() => window.api.writeTerminal('mini-lead', '\r'))
        await expect.poll(() => session('mini-lead')?.remote?.hostOwned ?? null, { timeout: 20_000 }).toBe(true)
        await mac.page.waitForTimeout(1000)
        await expect.soft(memoCard, 'the deleted memo').toHaveCount(0)
        await mac.page.keyboard.press('Escape')
        await mac.page.waitForTimeout(1000)
        fs.writeFileSync(path.join(box.home, '.zshrc'), 'unset HISTFILE\nsleep 0.7\ncat > "$HOME/typed"\n')
        await expect.poll(() => screen(mac.page), { timeout: 20_000 }).toMatch(/Press Enter/)
        await mac.page.evaluate((sid) => window.api.writeTerminal(sid, '\r'), id)
        await expect.poll(() => fs.existsSync(path.join(box.home, 'typed')), { timeout: 15_000 }).toBe(true)
        await mac.page.waitForTimeout(6000)
        const settled = starts().length
        fs.writeFileSync(path.join(box.home, '.zshrc'), 'unset HISTFILE\n')

        // the host restarts while this app is closed: it starts again on the same conversation
        const kept = mac.userDataDir
        const count = settled
        temps.push(kept)
        await mac.app.close()
        apps.splice(apps.indexOf(mac), 1)
        await restartHost()
        expect.soft(fs.readFileSync(path.join(box.home, 'typed'), 'utf8'), 'typed into the program the profile opened').toBe('')

        await mini.page.evaluate(() => window.api.writeTerminal('mini-lead', '\r'))
        // the same as this app starts
        const launch = (): Promise<ElectronApplication> => electron.launch({ args: [path.join(APP_ROOT, 'out/main/index.js')], env: { ...process.env, ...env, CLIMANGER_TEST_USERDATA: kept, CLIMANGER_TEST_HEADLESS: '1', CLIMANGER_TERM_DEBUG: '1' } as Record<string, string> })
        fs.writeFileSync(path.join(box.home, '.zshrc'), 'unset HISTFILE\nsleep 0.3\ncat > "$HOME/typed-at-start"\n')
        again = await launch()
        await (await again.firstWindow()).locator(`[data-session-item="${id}"]`).first().click({ timeout: 30_000 })
        await expect.poll(() => fs.existsSync(path.join(box.home, 'typed-at-start')), { timeout: 20_000 }).toBe(true)
        await (await again.firstWindow()).waitForTimeout(4000)
        expect.soft(fs.readFileSync(path.join(box.home, 'typed-at-start'), 'utf8'), 'typed into it as the app started').toBe('')
        await again.close()
        fs.writeFileSync(path.join(box.home, '.zshrc'), 'unset HISTFILE\n')
        await restartHost()
        again = await launch()
        const page: Page = await again.firstWindow()
        await page.locator(`[data-session-item="${id}"]`).first().click({ timeout: 30_000 })
        await expect.poll(() => starts().slice(count), { timeout: 30_000 }).toEqual([`--model haiku --resume ${CONVERSATION}`])
        await page.waitForTimeout(4000)
        expect(session(id)?.remote?.conversation?.id).toBe(CONVERSATION)
        await expect.poll(() => (fs.existsSync(copy) ? fs.readFileSync(copy, 'utf8') : ''), { timeout: 20_000 }).toContain('remember blue')
    } finally {
        await again?.close().catch(() => undefined)
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
