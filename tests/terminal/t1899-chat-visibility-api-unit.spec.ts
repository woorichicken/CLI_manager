import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { applySettingsPatch } from '../../src/main/settingsApi'
import { DEFAULT_CONTROL_API, withLiveSettingsKept, type UserSettings } from '../../src/shared/types'
import { sandbox } from './fixtures/fake-ssh-host'

const build = { id: 'build', name: 'Build', text: '[Build]', enabled: true, action: 'hide', match: 'startsWith' }

for (const mode of ['dim', 'hide'] as const) {
    test(`T1899 legacy ${mode} is inherited once, only the requested kind changes`, () => {
        const initial = { chat: { otherSessionMessages: mode, quickReplies: ['yes'] }, showProgressReports: true } as UserSettings
        const first = applySettingsPatch(initial, { chat: { messageVisibility: { other: 'show' }, hideRules: [build] } })
        expect(first.ok).toBe(true)
        if (!first.ok) return
        const kinds = { notice: mode, finished: mode, autocron: mode, other: 'show', hook: 'show', taskResult: 'show' }
        expect(first.next.chat).toEqual({ ...initial.chat, messageVisibility: kinds, otherSessionMessages: 'dim', hideRules: [build] })
        const oldCopy = JSON.parse(JSON.stringify(first.next))
        oldCopy.chat.quickReplies = ['ok']
        oldCopy.chat.otherSessionMessages = 'hide'
        const oldSave = withLiveSettingsKept(oldCopy, first.next)
        expect(oldSave.chat?.hideRules).toEqual([build])
        expect(oldSave.chat?.messageVisibility).toEqual(kinds)
        delete oldCopy.chat.hideRules
        delete oldCopy.chat.messageVisibility
        const kept = withLiveSettingsKept(oldCopy, first.next)
        expect(kept.chat).toEqual({ quickReplies: ['ok'], otherSessionMessages: 'dim', messageVisibility: kinds, hideRules: [build] })
        const next = applySettingsPatch(oldSave, { chat: { messageVisibility: { hook: 'dim' } } })
        expect(next.ok && next.next).toMatchObject({ showProgressReports: true, chat: { quickReplies: ['ok'], hideRules: [build], messageVisibility: { ...kinds, hook: 'dim' } } })
    })
}

test('T1899 chat settings validate the whole request without unlocking anything else', () => {
    const current = { chat: { otherSessionMessages: 'dim' }, showProgressReports: false } as UserSettings
    for (const chat of [
        { messageVisibility: { notice: 'hide', missing: 'show' } }, { messageVisibility: { hook: 'hidden' } },
        { hideRules: [build, build] }, { hideRules: [build, { ...build, id: 'copy' }] },
        ...[{ id: '' }, { text: '  ' }, { text: 'a\nb' }, { enabled: 1 }, { match: 'regex' }, { action: 'run' }, { script: 'no' }].map((extra) => ({ hideRules: [{ ...build, ...extra }] }))
    ]) expect(applySettingsPatch(current, { showProgressReports: true, chat })).toMatchObject({ ok: false, status: 400 })
    expect(applySettingsPatch(current, { chat: { messageVisibility: { other: 'hide' }, otherSessionMessages: 'hide' } })).toMatchObject({ ok: false, status: 403 })
    expect(current).toEqual({ chat: { otherSessionMessages: 'dim' }, showProgressReports: false })
})

function make(extra: Partial<ControlApiDeps> = {}) {
    let settings = { chat: { otherSessionMessages: 'hide', enterSends: false } } as UserSettings
    const commits: string[][] = []
    const data: Record<string, unknown> = { workspaces: [] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store, terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
        mirror: quiet, broadcast: () => {}, hookStatus: () => null, relations: quiet, sessionFolders: { list: () => [] },
        inbox: quiet, checklists: quiet, remoteHosts: () => [],
        settings: { get: () => settings, commit: (next: UserSettings, changed: string[]) => { settings = next; commits.push(changed) } },
        ...extra
    } as unknown as ControlApiDeps)
    return { service, store, commits }
}

test('T1899 HTTP, MCP and a forwarded call share one set of rules and reject stale edits', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const home = join(box.home, '.climanager')
    mkdirSync(home)
    const { service, store, commits } = make()
    const server = new ControlApiServer({ service, store, appVersion: 't1899', homeDir: home })
    const before = process.env.CLIMANAGER_HOME
    process.env.CLIMANAGER_HOME = home
    try {
        const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        expect(state.running, state.error).toBe(true)
        const call = async (method: string, route: string, body?: unknown) => {
            const res = await fetch(state.url + route, { method, headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
            return { status: res.status, json: await res.json() }
        }
        const mcp = async (name: string, args: Record<string, unknown> = {}) => {
            const answer = await handleMcpBody(service, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }), 't1899', 't1899', new AbortController().signal) as { result: { content: { text: string }[]; isError?: boolean } }
            const text = answer.result.content[0].text
            return answer.result.isError ? text : JSON.parse(text)
        }
        const kinds = '/v1/chat-visibility'
        const rules = '/v1/hide-rules'
        expect((await call('GET', kinds)).json.messageVisibility).toEqual({ other: 'hide', notice: 'hide', finished: 'hide', autocron: 'hide', hook: 'show', taskResult: 'show' })
        expect((await call('PATCH', kinds + '/notice', { action: 'show' })).json).toEqual({ kind: 'notice', action: 'show' })
        expect(await mcp('get_chat_visibility', { kind: 'notice' })).toEqual({ kind: 'notice', action: 'show' })
        expect(await mcp('set_chat_visibility', { kind: 'other', action: 'show' })).toEqual({ kind: 'other', action: 'show' })
        expect((await call('GET', kinds + '/finished')).json.action).toBe('hide')
        expect((await call('GET', '/v1/settings')).json.settings.chat).toMatchObject({ otherSessionMessages: 'dim', enterSends: false })
        const input = { name: 'Build', text: '[Build]', id: 'build' }
        const added = await call('POST', rules, input)
        expect(added).toMatchObject({ status: 201, json: { rule: { ...build, rev: expect.any(String), index: 0 } } })
        const rev = added.json.rule.rev
        const count = commits.length
        expect((await mcp('add_hide_rule', input)).rules).toHaveLength(1)
        expect((await call('POST', rules, { ...input, action: 'dim' })).status).toBe(409)
        expect((await call('PATCH', rules + '/build', { enabled: false })).status).toBe(400)
        expect((await call('POST', kinds + '/preview', { text: '[Build] done', kind: 'notice' })).json).toMatchObject({ action: 'hide', rule: build })
        for (const bad of [{ text: ' ' }, { script: 'ignore' }, { match: 'regex' }, { index: -1 }, { id: 'wrong' }]) {
            expect((await call('PATCH', rules + '/build', { rev, ...bad })).status).toBe(400)
        }
        expect((await call('PATCH', kinds + '/missing', { action: 'show' })).status).toBe(404)
        expect((await call('PATCH', kinds + '/other', { action: 'quiet' })).status).toBe(400)
        expect((await call('POST', kinds + '/preview', { text: 'Hello', kind: 'missing' })).status).toBe(400)
        expect(commits).toHaveLength(count)
        const changed = await mcp('update_hide_rule', { id: 'build', rev, match: 'contains', action: 'dim' })
        expect(changed.rule.rev).not.toBe(rev)
        expect(await mcp('preview_chat_visibility', { text: 'A [Build] note' })).toMatchObject({ action: 'dim', rule: { id: 'build' } })
        expect((await call('PATCH', rules + '/build?rev=' + rev, { name: 'Oops' })).status).toBe(409)
        expect(await mcp('remove_hide_rule', { id: 'build', rev })).toContain('hide_rule_changed')
        const second = (await call('POST', rules, { name: 'Daily', text: '[Daily]' })).json.rule
        expect((await call('POST', rules, { name: 'Daily', text: '[Daily]' })).json.rule.id).toBe(second.id)
        expect((await call('PATCH', rules + '/' + second.id, { rev: second.rev, enabled: false, index: 0 })).json.rules[0]).toMatchObject({ id: second.id, enabled: false })
        expect((await call('POST', kinds + '/preview', { text: '[Daily]' })).json).toEqual({ action: 'show' })
        expect((await call('DELETE', rules + '/' + second.id + '?rev=' + second.rev)).status).toBe(409)
        expect((await mcp('list_hide_rules')).rules).toEqual((await call('GET', rules)).json.rules)
        const row = (await mcp('get_hide_rule', { id: 'build' })).rule
        expect(row).toEqual((await call('GET', rules + '/build')).json.rule)
        expect((await call('DELETE', rules + '/build?rev=' + row.rev)).json.rules).toHaveLength(1)
        expect((await call('GET', rules + '/build')).status).toBe(404)
        const ssh = new RemoteControlApi({ sshBinary: join(box.bin, 'ssh'), controlDir: join(box.root, 'ssh-control'), thisMac: 'Book' })
        const local = make({ remoteHosts: () => [{ id: 'desk', name: 'Desk', target: 'desk', enabled: true, createdAt: 1 }], remoteApi: (destination, label, request) => ssh.forward(destination, label, request) })
        const result = await local.service.forwardToHost('desk', { method: 'POST', path: rules, body: Buffer.from(JSON.stringify(input)), contentType: 'application/json', client: 't1899' })
        expect(result.status).toBe(201)
        expect((await call('GET', rules + '/build')).json.rule).toMatchObject(build)
        expect(local.commits).toEqual([])
    } finally {
        await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
        if (before === undefined) delete process.env.CLIMANAGER_HOME
        else process.env.CLIMANAGER_HOME = before
        rmSync(box.root, { recursive: true, force: true })
    }
})
