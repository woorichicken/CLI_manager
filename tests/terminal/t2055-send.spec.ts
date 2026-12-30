import { test, expect } from '@playwright/test'
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { controlApi } from './fixtures/control-api'
import { sentProjectHost } from './fixtures/sent-project-host'
import { sandbox } from './fixtures/fake-ssh-host'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

test('T2055 REST and MCP run the commit once, report exit codes and leave the project and full log', async () => {
    const box = sentProjectHost()
    const local = join(box.root, 'local')
    const project = join(local, "Project's files")
    mkdirSync(project, { recursive: true })
    const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: local } }).trim()
    let app: LaunchResult | undefined
    try {
        git('init', '-q')
        writeFileSync(join(project, 'readme'), 'committed')
        writeFileSync(join(project, '.env.local'), 'fixture')
        git('add', '-f', '.env.local', 'readme')
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Project')
        const commit = git('rev-parse', 'HEAD')
        writeFileSync(join(project, 'readme'), 'edited')
        writeFileSync(join(project, 'draft'), 'unsaved')
        app = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: project, sessions: [] }], {
            noTerminals: true, settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { HOME: local, CLIMANAGER_HOME: local, CLIMANAGER_TEST_SSH: join(box.bin, 'ssh') }
        })
        const api = await controlApi(local)
        const rpc = async (method: string, params: unknown) =>
            (await api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params })).json.result
        const tools = (await rpc('tools/list', {})).tools
        expect(tools.find((t: { name: string }) => t.name === 'open_session').inputSchema.properties).toMatchObject({
            host: { type: 'string' }, send_code: { type: 'boolean' }
        })
        const host = 'Linux'
        await api('POST', '/v1/hosts', { name: host, target: 'test-linux', defaultCwd: '~/elsewhere' })
        for (const input of [{}, { host, remoteCwd: '~/custom' }]) {
            expect((await api('POST', '/v1/sessions', { path: project, sendCode: true, ...input })).status).toBe(400)
        }
        const folders = new Set<string>()
        for (const status of [0, 1]) {
            const command = `test "$(cat readme)" = committed || exit 2; seq 1 1000; echo token count; echo 'done & ready'; exit ${status}`
            const args = { path: project, host, command, focus: true }
            const opened = status === 0
                ? (await api('POST', '/v1/sessions', { ...args, sendCode: true })).json
                : JSON.parse((await rpc('tools/call', { name: 'open_session', arguments: { ...args, send_code: true } })).content[0].text)
            expect(opened.session?.remote).toMatchObject({ commit, excluded: ['.env.local'], runsIn: 'tmux' })
            const { id, remote } = opened.session
            expect(remote.cwd).toMatch(/^~\/\.climanager\/work\/[a-f0-9-]{36}\/project$/)
            expect(remote).not.toHaveProperty('skipped')
            folders.add(remote.cwd)
            const path = join(box.home, remote.cwd.slice(2))
            for (const name of ['.git', '.env.local', 'draft']) expect(existsSync(join(path, name))).toBe(false)
            const session = `/v1/sessions/${id}`
            await expect.poll(async () => (await api('GET', session + '/output?mode=tail')).json.lines.join('\n'),
                { timeout: 12_000 }).toContain(`Finished · exit ${status}`)
            await expect.poll(async () => (await api('GET', session)).json.remote.exitCode, { timeout: 15_000 }).toBe(status)
            const list = JSON.parse((await rpc('tools/call', { name: 'list_sessions', arguments: { scope: 'all' } })).content[0].text)
            expect(list.find((s: { id: string }) => s.id === id).remote).toMatchObject({ commit, exitCode: status, logPath: remote.logPath })
            writeFileSync(join(path, 'artifact'), 'result')
            await api('DELETE', session)
            expect(readFileSync(join(path, 'artifact'), 'utf8')).toBe('result')
            const log = readFileSync(join(box.home, remote.logPath.slice(2)), 'utf8')
            expect(log).toContain(`Finished · exit ${status} · ${remote.logPath}`)
            expect(log.split('Finished · exit')[0].trim().split(/\r*\n/)).toEqual([...Array.from({ length: 1000 }, (_, i) => String(i + 1)), 'token count', 'done & ready'])
        }
        expect(folders.size).toBe(2)
        expect(app.pageErrors).toEqual([])
    } finally {
        if (app) await closeApp(app)
        box.stop()
        rmSync(box.root, { force: true, recursive: true })
    }
})

test('T2055 disconnecting a REST or MCP caller stops its transfer before a session opens', async () => {
    const box = sandbox()
    const project = join(box.root, 'source')
    const ssh = join(box.bin, 'ssh')
    const pidFile = ssh + '.pid'
    let app: LaunchResult | undefined
    try {
        mkdirSync(project)
        const git = (...args: string[]) => execFileSync('git', args, { cwd: project, env: { PATH: process.env.PATH, HOME: box.home } })
        git('init', '-q')
        writeFileSync(join(project, 'source'), 'committed')
        git('add', 'source')
        git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Project')
        writeFileSync(ssh, '#!/bin/sh\necho $$ > "$0.pid"\nexec sleep 30\n')
        app = await launchAppWithWorkspaces([{ id: 'project', name: 'Project', path: project, sessions: [] }], {
            noTerminals: true, settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: box.home, CLIMANAGER_TEST_SSH: ssh }
        })
        const api = await controlApi(box.home)
        const { url, token } = JSON.parse(readFileSync(join(box.home, 'control-api.json'), 'utf8'))
        const args = { path: project, host: 'upload-fixture', command: 'echo started' }
        for (const route of ['/v1/sessions', '/mcp']) {
            rmSync(pidFile, { force: true })
            const body = route === '/mcp'
                ? { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_session', arguments: { ...args, send_code: true } } }
                : { ...args, sendCode: true }
            const controller = new AbortController()
            const request = fetch(url + route, {
                method: 'POST', body: JSON.stringify(body), signal: controller.signal,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
            }).catch(error => error.name)
            try {
                await expect.poll(() => existsSync(pidFile)).toBe(true)
            } finally {
                controller.abort()
            }
            expect(await request).toBe('AbortError')
            const pid = Number(readFileSync(pidFile, 'utf8'))
            expect(pid).toBeGreaterThan(1)
            await expect.poll(() => {
                try { process.kill(pid, 0); return true } catch { return false }
            }, { message: route }).toBe(false)
            expect((await api('GET', '/v1/sessions?scope=all')).json).toEqual([])
        }
    } finally {
        if (app) await closeApp(app)
        rmSync(box.root, { force: true, recursive: true })
    }
})
