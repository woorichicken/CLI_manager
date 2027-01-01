import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PluginInstaller } from '../../src/main/plugins/pluginInstall'
import { PluginManager } from '../../src/main/plugins/PluginManager'
import { PLUGIN_MANIFEST_FILE, type PluginRecord } from '../../src/shared/plugins'

const id = 'sample'
const repo = 'example/tools'
const subdir = 'plugins/sample'
const update = 'Update CLI Manager there — not installed'
const different = 'Has another folder — left as is'
let root: string

test.beforeEach(() => { root = join(mkdtempSync(join(tmpdir(), 'plugin-group-')), 'run.noindex') })
test.afterEach(() => rmSync(join(root, '..'), { recursive: true, force: true }))

function pair(folder = subdir, existing?: string) {
    const gitRoot = join(root, repo)
    const git = (...args: string[]) => execFileSync('git', [
        '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args
    ], { cwd: gitRoot, encoding: 'utf8' }).trim()
    for (const dir of ['', subdir, 'another']) {
        mkdirSync(join(gitRoot, dir), { recursive: true })
        writeFileSync(join(gitRoot, dir, PLUGIN_MANIFEST_FILE), JSON.stringify({ id, name: dir || 'Root', version: '1.0' }))
    }
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-qm', 'Plugins')
    const commit = git('rev-parse', 'HEAD')
    const pin = { id, repo, commit, ...(folder && { subdir: folder }) }
    const record = (dir: string): PluginRecord => ({
        id, enabled: true, installedAt: 1, dir: join(gitRoot, dir),
        source: { kind: 'github', repo, commit, ...(dir && { subdir: dir, tree: git('rev-parse', 'HEAD:' + dir) }) }
    })
    const peers = new Map<string, PluginManager>()
    const sent: string[] = []
    const approvals: unknown[] = []
    const mode = { older: false, legacySender: false, lose: false, checkLegacyTake: false, stripFolder: false }
    const legacyAnswers: unknown[] = []
    function mac(me: string, list: PluginRecord[]) {
        const settings = { enabled: false, list }
        const installer = new PluginInstaller({
            pluginsRoot: join(root, me, 'plugins'), stagingRoot: join(root, me, 'staging'), cloneUrl: name => join(root, name)
        })
        const manager = new PluginManager({
            installer, appVersion: '1.0.0', dataRoot: join(root, me, 'private'), onChange: () => {},
            store: { get: () => settings, set: (_, value) => Object.assign(settings, value) },
            group: {
                me: () => me, group: () => ({ id: 'group', members: ['first', 'second'] }),
                nameOf: peer => peer, apiOn: () => true, isAt: (peer, target) => peer === target,
                hostOf: peer => ({ host: { target: peer, hostId: peer, name: peer }, reachable: true, older: false }),
                call: async (host, request) => {
                    const packet = JSON.parse(request.body!.toString())
                    sent.push(packet.kind)
                    if (mode.legacySender && packet.kind === 'hello') Reflect.deleteProperty(packet, 'subfolders')
                    const peer = peers.get(host.hostId)!
                    const handle = (kind: string) => peer.groupInstall!.handle({ ...packet, kind }, 'plugin-install@' + me, true)
                    if (mode.checkLegacyTake && packet.kind === 'take-subdir') legacyAnswers.push(await handle('take'))
                    const answer = mode.older && host.hostId === 'second' && !['hello', 'offer', 'status'].includes(packet.kind)
                        ? null : await handle(packet.kind)
                    if (mode.older && packet.kind === 'hello' && answer) Reflect.deleteProperty(answer, 'subfolders')
                    if (mode.legacySender && packet.kind === 'hello' && answer?.info) Reflect.deleteProperty(answer.info, 'subdir')
                    if (answer?.approval) {
                        approvals.push(structuredClone(answer.approval))
                        if (mode.stripFolder) Reflect.deleteProperty(answer.approval.pin, 'subdir')
                    }
                    if (mode.lose && packet.kind === 'status') throw Error('Disconnected')
                    return { status: answer ? 200 : 403, body: Buffer.from(JSON.stringify(answer)) }
                }
            }
        })
        peers.set(me, manager)
        return { manager, service: manager.groupInstall!, settings }
    }
    const first = mac('first', [record(folder)])
    const second = mac('second', existing === undefined ? [] : [record(existing)])
    const preview = async () => {
        const answer = await first.manager.previewOtherMacs(id)
        if (answer.status !== 'ok') throw Error(answer.status)
        const { token } = answer.preview
        const rows = await first.service.macs(token)
        return {
            row: rows?.[1],
            approve: () => first.service.approve(token, [{ id: 'second', turnOn: false }]),
            check: () => first.service.check(token, 'second')
        }
    }
    return { first, second, preview, pin, sent, approvals, legacyAnswers, mode, record }
}

test('T2057 Other Macs installs the approved folder at the approved commit', async () => {
    const { second, preview, pin, sent, approvals, legacyAnswers, mode } = pair()
    mode.checkLegacyTake = true
    const dialog = await preview()
    expect(dialog.row?.eligible).toBe(true)
    expect(await dialog.approve()).toMatchObject({ results: [{ message: 'Installed · Plugins are off there' }] })
    expect(sent.slice(0, 3)).toEqual(['hello', 'offer-subdir', 'take-subdir'])
    expect(legacyAnswers).toEqual([null])
    expect(approvals).toStrictEqual([{ pin, turnOn: false }])
    const [installed] = second.settings.list
    expect(installed.source).toMatchObject({ commit: pin.commit, subdir })
    expect(JSON.parse(readFileSync(join(installed.dir, PLUGIN_MANIFEST_FILE), 'utf8')).name).toBe(subdir)
    expect((await preview()).row).toMatchObject({ eligible: false, message: 'Already installed' })
})

for (const when of ['preview', 'approval']) {
    test(`T2057 a Mac without subfolder support at ${when} leaves the repository alone`, async () => {
        const { second, preview, sent, mode } = pair()
        mode.older = when === 'preview'
        const dialog = await preview()
        if (mode.older) {
            expect(dialog.row).toMatchObject({ eligible: false, message: update })
            expect(await dialog.approve()).toMatchObject({ status: 'refused' })
        } else {
            expect(dialog.row?.eligible).toBe(true)
            mode.older = true
            expect(await dialog.approve()).toMatchObject({ results: [{ message: update }] })
        }
        expect(sent).not.toContain('offer')
        expect(second.settings.list).toEqual([])
    })
}

test('T2057 the original group protocol still installs a root plugin', async () => {
    const { second, preview, sent, mode } = pair('')
    mode.older = true
    const dialog = await preview()
    expect(dialog.row?.eligible).toBe(true)
    await dialog.approve()
    expect(sent.slice(0, 3)).toEqual(['hello', 'offer', 'take'])
    expect(second.settings.list).toHaveLength(1)
    expect(second.settings.list[0].source).not.toHaveProperty('subdir')
})

test('T2057 a root-only sender sees a subfolder as a different install', async () => {
    const { mode, preview, second, record } = pair('', subdir)
    mode.legacySender = true
    expect((await preview()).row).toMatchObject({ eligible: false, message: 'Has another commit — left as is' })
    mode.legacySender = false
    expect((await preview()).row).toMatchObject({ eligible: false, message: different })
    second.settings.list[0].source = record('').source
    mode.legacySender = true
    expect((await preview()).row).toMatchObject({ eligible: false, message: 'Already installed' })
})

test('T2057 the receiver needs a folder in a subfolder approval', async () => {
    const { second, mode, preview } = pair()
    mode.stripFolder = true
    await (await preview()).approve()
    expect(second.settings.list).toEqual([])
})

for (const [folder, existing] of [[subdir, ''], ['', subdir], [subdir, 'another']]) {
    test(`T2057 a different folder at the same commit stays in place (${folder || 'root'} to ${existing || 'root'})`, async () => {
        const { second, preview, pin, record } = pair(folder, existing)
        expect((await preview()).row).toMatchObject({ eligible: false, message: different })
        expect(await second.manager.receiveInstall(pin, true, () => null)).toBe(different)
        expect(second.settings.list).toEqual([record(existing)])
        expect(second.settings.enabled).toBe(false)
    })
}

test('T2057 changing the source folder invalidates an open Other Macs preview', async () => {
    const { first, second, preview, record } = pair()
    const dialog = await preview()
    first.settings.list[0].source = record('another').source
    expect(await dialog.approve()).toMatchObject({ status: 'refused', restart: true })
    expect(second.settings.list).toEqual([])
})

test('T2057 Check again compares the installed folder even after the job is gone', async () => {
    const { second, preview, record, mode } = pair()
    const dialog = await preview()
    mode.lose = true
    expect(await dialog.approve()).toMatchObject({ results: [{ check: true }] })
    mode.lose = false
    await expect.poll(async () => (await dialog.check()).message).toBe('Installed · Plugins are off there')
    second.settings.list[0].source = record('another').source
    expect((await dialog.check()).message).toBe('The plugin changed — check that Mac')
    second.service.rangeChanged()
    expect((await dialog.check()).message).toBe(different)
})
