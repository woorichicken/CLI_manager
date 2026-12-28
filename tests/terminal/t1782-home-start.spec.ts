import { expect, test } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { closeApp, fakeAgentShell, launchAppWithWorkspaces, writeToTerminal } from './helpers'
import { newRoot } from './fixtures/git-shapes'

const conversation = '11111111-2222-4333-8444-555555551782'

const cases = ['available', 'missing', 'back', 'slow', 'switch', 'ordinary tab', 'changed in split view', 'interrupted'] as const
for (const { state, showHomeWorkspace } of [
    ...cases.map(state => ({ state, showHomeWorkspace: true })),
    ...cases.filter(state => state === 'missing' || state === 'slow').map(state => ({ state, showHomeWorkspace: false }))
]) {
    test(`the Home shell and its saved conversation start in the checked folder when the custom home is ${state}${showHomeWorkspace ? '' : ' with Home off'}`, async () => {
        const root = newRoot()
        const custom = path.join(root, 'custom-home')
        const ordinary = path.join(root, 'ordinary')
        const slow = state === 'slow' || state === 'switch' || state === 'ordinary tab'
        const live = state === 'changed in split view'
        const initial = live ? root : custom
        const tabs = {
            ids: ['home-first', 'fast-shell', 'home-shell'],
            activeId: state === 'ordinary tab' ? 'fast-shell' : 'home-shell',
            previewIds: state === 'ordinary tab' ? ['fast-shell'] : []
        }
        const saved = state === 'back' ? root : initial
        const expected = state === 'missing' ? root : initial
        const file = (name: string) => path.join(root, name)
        const read = (name: string) => fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').trim() : ''
        fs.mkdirSync(ordinary)
        if (state !== 'missing') fs.mkdirSync(custom)

        const { bin, env } = fakeAgentShell(root)
        // Record the first shell cwd even if the app later rewrites the session or replaces its shell.
        fs.appendFileSync(path.join(env.ZDOTDIR, '.zshrc'), `
if [ "$CLIMANAGER_SESSION_ID" = home-shell ]; then pwd -P >> "${file('starts')}"; fi
`)
        fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
printf '%s %s\\n' "$(pwd -P)" "$*" >> "${file('resumes')}"
`, { mode: 0o755 })
        const project = path.join(root, 'claude', 'projects', saved.replace(/[^A-Za-z0-9]/g, '-'))
        fs.mkdirSync(project, { recursive: true })
        fs.copyFileSync(path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl'), path.join(project, `${conversation}.jsonl`))

        if (slow || live || state === 'interrupted') {
            const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
            fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1" = -C ] && [ "$2" = "${custom}" ] && [ "$3" = rev-parse ]; then
    echo $$ >> "${file('probes')}"
    if [ "${state}" = interrupted ]; then
        if [ ! -f "${file('interrupted')}" ]; then
            touch "${file('interrupted')}"
            kill -TERM $$
        fi
    else
        while [ -d "${root}" ] && [ ! -f "${file('ready')}" ]; do sleep 0.05; done
    fi
fi
exec "${git}" "$@"
`, { mode: 0o755 })
        }

        const ctx = await launchAppWithWorkspaces([
            { id: 'other', name: 'Ordinary project', path: ordinary, sessions: [
                { id: 'fast-shell', name: 'Fast', initialCommand: `pwd -P > "${file('fast')}"` }
            ] },
            { id: 'home', isHome: true, name: 'Home', path: saved, sessions: [
                { id: 'home-first', name: 'First' },
                { id: 'home-shell', name: 'Saved', cliSessionId: conversation, cliToolName: 'claude', cliCommand: 'claude' }
            ] }
        ], {
            config: { sessionTabs: tabs },
            noTerminals: true, // The helper must not wait for the Home terminal.
            settings: { showWorktrees: false, showHomeWorkspace, homeWorkspacePath: live ? undefined : initial, controlApi: { enabled: live, port: 0 } },
            env: {
                ...env, PATH: `${env.PATH}:/usr/local/bin`, HOME: root, SHELL: '/bin/zsh',
                CLIMANAGER_HOME: file('manager'), CODEX_HOME: file('codex'), CLAUDE_CONFIG_DIR: file('claude'),
                CLIMANAGER_TEST_FOLDER_TIMEOUT_MS: '4000', CLIMANAGER_TEST_FOLDER_KILL_MS: '30000', CLIMANAGER_TEST_FOLDER_RETRY_MS: '500'
            }
        })
        const savedTabs = () => JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf8')).sessionTabs
        const { page } = ctx
        const checkTabs = async (activeId: string) => {
            await expect(page.locator('[data-session-tab][data-active="true"]')).toHaveAttribute('data-session-tab', activeId)
            const order = (selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(n => n.getAttribute('data-session-tab')))
            expect(await order('[data-session-tab]')).toEqual(tabs.ids)
            expect(await order('[data-session-tab][data-preview="true"]')).toEqual(tabs.previewIds)
            await expect.poll(savedTabs).toEqual({ ...tabs, activeId })
            const rows = page.locator('[data-workspace-item="home"] [data-session-item]')
            await expect.poll(() => rows.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-session-item'))))
                .toEqual(['home-first', 'home-shell'])
        }
        const checkSplit = async () => {
            await expect(page.locator('[data-split-grid] [data-pane-header]')).toHaveCount(2)
            for (const id of ['home-shell', 'fast-shell']) {
                await expect(page.locator(`[data-pane-header="${id}"]`)).toBeVisible()
                await expect(page.locator(`[data-session-id="${id}"]`)).toBeVisible()
            }
            await checkTabs('home-shell')
        }
        const waiting = page.getByRole('status').filter({ hasText: 'custom-home' }).first()
        try {
            if (slow) {
                await expect.poll(() => read('fast'), { timeout: 3000 }).toBe(ordinary)
                await expect.poll(() => read('probes')).toMatch(/^\d+$/)
                await expect(waiting).toBeVisible({ timeout: 6000 })
                expect(read('starts')).toBe('')
                expect(read('resumes')).toBe('')
                await checkTabs(tabs.activeId)
                if (state === 'switch') {
                    await page.locator('[data-session-tab="fast-shell"]').click()
                    await checkTabs('fast-shell')
                }
                fs.writeFileSync(file('ready'), '')
            }
            await expect.poll(() => read('starts'), { timeout: 8000 }).toBe(expected)
            await expect.poll(() => read('resumes'), { timeout: 8000 }).toBe(`${expected} --resume ${conversation}`)
            await writeToTerminal(ctx.page, 'home-shell', `pwd -P > "${file('shell')}"\r`)
            await expect.poll(() => read('shell')).toBe(expected)
            const home = await ctx.page.evaluate(async () => (await window.api.getWorkspaces(true)).find(w => w.isHome))
            expect(home?.path).toBe(expected)
            expect(home?.sessions.map(session => session.cwd)).toEqual([expected, expected])
            const selected = state === 'switch' ? 'fast-shell' : tabs.activeId
            await checkTabs(selected)
            await expect(page.locator(`[data-session-id="${selected}"]`)).toBeVisible()
            if (state === 'interrupted') expect(read('probes').split('\n').length).toBeGreaterThanOrEqual(2)

            if (live) {
                await page.locator('[data-session-tab="fast-shell"]').click({ button: 'right' })
                await page.locator('[data-tab-menu-item="side-by-side"]').click()
                await page.locator('[data-pane-header="home-shell"]').click({ position: { x: 2, y: 2 } })
                await checkSplit()
                const discovery = JSON.parse(fs.readFileSync(file('manager/control-api.json'), 'utf8'))
                expect(discovery.pid).toBe(ctx.app.process().pid)
                const response = await fetch(discovery.url + '/v1/settings', {
                    method: 'PATCH', headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ homeWorkspacePath: custom })
                })
                expect(response.status).toBe(200)
                await expect(waiting).toBeVisible({ timeout: 7000 })
                await checkSplit()
                await writeToTerminal(page, 'home-shell', `pwd -P > "${file('running')}"\r`)
                await expect.poll(() => read('running')).toBe(initial)
                fs.writeFileSync(file('ready'), '')
                await expect.poll(() => page.evaluate(async () => (await window.api.getWorkspaces(true)).find(w => w.isHome)?.path))
                    .toBe(custom)
                await checkSplit()
                expect(read('starts')).toBe(initial)
                expect(read('resumes')).toBe(`${initial} --resume ${conversation}`)
            }
        } finally {
            fs.writeFileSync(file('ready'), '')
            await closeApp(ctx)
            fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    })
}
