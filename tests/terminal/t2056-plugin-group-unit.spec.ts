import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PluginInstaller } from '../../src/main/plugins/pluginInstall'
import { PluginManager } from '../../src/main/plugins/PluginManager'
import type { PluginGroupInstall } from '../../src/main/plugins/PluginGroupInstall'
import { ComponentRunner, loadComponent } from './fixtures/component-runner'
import { PLUGIN_MANIFEST_FILE, type PluginRecord, type PluginInstallProgress } from '../../src/shared/plugins'

const pin = { id: 'sample', repo: 'example/plugin', commit: 'a'.repeat(40) }
const client = 'plugin-install@peer'
const keyLifetime = 15 * 60_000
let root: string
test.beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'plugin-group-')) })
test.afterEach(() => rmSync(root, { recursive: true, force: true }))

type Packet = { kind: string; from: string; to: string; groupId: string; key: string }

function setup(ids = ['first', 'second'], installed: Record<string, PluginRecord[]> = {}) {
    const peers = new Map<string, PluginGroupInstall>()
    const wire: Packet[] = []
    const answers: unknown[] = []
    const offline = new Set<string>()
    const old = new Set<string>()
    const control = {
        now: 1000,
        before: async (_packet: Packet) => {},
        lose: (_packet: Packet) => false
    }
    function mac(id: string) {
        const group = { id: 'group', members: [...ids] }
        const route = { changed: false, unavailable: false }
        const settings = { enabled: false, list: installed[id] ?? [] }
        const clones = { count: 0, fail: false, server: false, exits: false, before: async () => {} }
        const listeners = new Set<() => void>()
        const changed = () => listeners.forEach(listener => listener())
        const stagingRoot = join(root, 'run.noindex', id, 'staging')
        const installer = new PluginInstaller({
            stagingRoot, pluginsRoot: join(root, 'run.noindex', id, 'plugins'),
            now: () => control.now,
            git: async (args, cwd) => {
                if (args[0] === 'clone') {
                    clones.count++
                    if (clones.fail) throw Error('Repository not found')
                    mkdirSync(args.at(-1)!)
                    await clones.before()
                }
                if (args[0] === 'checkout') writeFileSync(join(cwd, PLUGIN_MANIFEST_FILE), JSON.stringify({
                    id: pin.id, version: '1.0', name: 'Example', requires: { climanager: '>=1.0.0' },
                    ...(clones.server && { server: 'absent.js' }),
                    ...(clones.exits && { server: 'server.js' })
                }))
                if (args[0] === 'checkout' && clones.exits) writeFileSync(join(cwd, 'server.js'), 'process.exit(1)')
                return pin.commit
            }
        })
        const manager = new PluginManager({
            installer, appVersion: id === 'early' ? '0.5.0' : '1.0.0', dataRoot: join(root, id, 'private'),
            store: { get: () => settings, set: (_, value) => Object.assign(settings, structuredClone(value)) },
            onChange: changed,
            group: {
                now: () => control.now,
                me: () => id, group: () => group, apiOn: () => !offline.has(id), nameOf: () => 'Desk',
                isAt: (other, target) => target === (route.changed ? other + '-new' : other),
                hostOf: other => ({ host: { target: route.changed ? other + '-new' : other, hostId: other, name: 'Desk' }, reachable: !route.unavailable && !offline.has(other), older: false }),
                call: async (host, request) => {
                    const packet: Packet = JSON.parse(request.body!.toString())
                    wire.push(packet)
                    await control.before(packet)
                    if (old.has(host.target)) return { status: 404, body: Buffer.alloc(0) }
                    const answer = await peers.get(host.hostId)!.handle(packet, request.client + '@' + id, true)
                    answers.push(answer)
                    if (control.lose(packet)) throw Error('Disconnected')
                    return { status: answer ? 200 : 403, body: Buffer.from(JSON.stringify(answer)) }
                }
            }
        })
        const service = manager.groupInstall!
        peers.set(id, service)
        const preview = async () => {
            const result = await manager.previewGithub(pin.repo)
            if (result.status !== 'ok') throw Error(result.status)
            const { token } = result.preview
            const rows = await service.macs(token)
            if (!rows) throw Error('Group changed during preview')
            return { token, rows, send: (dest = 'second', turnOn = false) => service.approve(token, [{ id: dest, turnOn }]) }
        }
        return { service, manager, preview, group, clones, settings, stagingRoot, route, listeners, changed }
    }
    const [first, second, ...others] = ids.map(mac)
    return { first, second, others, control, wire, answers, offline, old }
}

test('T2056 a direct request needs an approval held by the other Mac', async () => {
    const { first, second, wire } = setup()
    const body = { kind: 'offer', from: 'first', to: 'second', groupId: 'group', key: randomUUID(), pin }
    expect(await second.service.handle(body, client, false)).toBeNull()
    expect(await second.service.handle(body, 'other', true)).toBeNull()
    expect(await second.service.handle({ ...body, groupId: 'elsewhere' }, client, true)).toBeNull()
    expect(wire).toHaveLength(0)
    expect(await second.service.handle(body, client, true)).toBeNull()
    expect(wire.map(packet => packet.kind)).toEqual(['take'])
    expect(first.settings.list).toHaveLength(0)
    expect(second.clones.count).toBe(0)
})

test('T2056 destinations and receipts stay separate even for identical names', async () => {
    const { first, second, others, answers, control, wire } = setup(['first', 'second', 'third'])
    const { token, rows } = await first.preview()
    expect(new Set(rows.map(row => row.name)).size).toBe(3)
    let wrong = 0
    control.before = async packet => {
        if (packet.kind !== 'offer') return
        const from = packet.to === 'second' ? 'third' : 'second'
        const answer = await first.service.handle({ ...packet, kind: 'take', to: 'first', from }, client, true)
        if (answer === null) wrong++
    }
    const result = await first.service.approve(token, [{ id: 'second', turnOn: false }, { id: 'third', turnOn: true }])
    expect(wrong).toBe(2)
    expect(result).toMatchObject({ status: 'ok', results: [
        { id: 'first' }, { id: 'second', message: 'Installed · Plugins are off there' }, { id: 'third', message: 'Installed · Ready' }
    ] })
    expect(second.settings.enabled).toBe(false)
    expect(others[0].settings.enabled).toBe(true)
    const offers = wire.filter(packet => packet.kind === 'offer')
    expect(new Set(offers.map(packet => packet.key)).size).toBe(2)
    for (const packet of offers) expect(Object.keys(packet).sort()).toEqual(['from', 'groupId', 'key', 'kind', 'to'])
    const take = wire.find(packet => packet.kind === 'take')!
    expect(await first.service.handle(take, client, true)).toBeNull()
    expect(await second.service.handle(offers.find(packet => packet.to === 'second')!, client, true)).toBeNull()
    expect(second.clones.count).toBe(1)
    const approvals = answers.flatMap(answer => (answer as { approval?: unknown })?.approval ?? [])
    expect(approvals).toEqual(expect.arrayContaining([{ pin, turnOn: false }, { pin, turnOn: true }]))
    expect(JSON.stringify([wire, answers])).not.toContain(token)
    expect(JSON.stringify([wire, answers])).not.toContain(root)
    expect(JSON.stringify([wire, answers])).not.toContain('plugin-data')
})

for (const event of ['expiry', 'different group', 'member removed', 'group changed', 'app closed']) {
    test(`T2056 no install after ${event}`, async () => {
        const { first, second, control, wire } = setup()
        const { send } = await first.preview()
        control.before = async packet => {
            if (packet.kind !== 'offer') return
            if (event === 'expiry') control.now += keyLifetime
            if (event === 'different group') first.group.id = 'new'
            if (event === 'member removed') first.group.members.pop()
            if (event === 'group changed') first.service.rangeChanged()
            if (event === 'app closed') first.service.stop()
        }
        await send()
        expect(wire.some(p => p.kind === 'offer')).toBe(true)
        expect(second.settings.list).toHaveLength(0)
        expect(second.clones.count).toBe(0)
    })
}

test('T2056 the preview lists the Macs it must leave alone', async () => {
    const record = { id: pin.id, installedAt: 1, dir: root, enabled: true }
    const folder = { ...record, source: { kind: 'folder' as const, path: root } }
    const { first, second, old, offline } = setup(['first', 'second', 'early', 'folder', 'same', 'different', 'old', 'asleep'], {
        second: [{ ...folder, id: 'another' }],
        folder: [folder],
        same: [{ ...record, source: { kind: 'github', repo: pin.repo, commit: pin.commit } }],
        different: [{ ...record, source: { kind: 'github', repo: pin.repo, commit: 'b'.repeat(40) } }]
    })
    offline.add('asleep')
    old.add('old')
    const { rows, send } = await first.preview()
    expect(rows[1]).toMatchObject({ eligible: true, enable: 'there' })
    expect(rows.slice(2).map(row => row.message)).toEqual([
        'Needs CLI Manager >=1.0.0 — not installed', 'Used from a folder there — left as is', 'Already installed',
        'Has another commit — left as is', 'Update CLI Manager there — not installed', 'Not answering — not installed'
    ])
    expect(rows.slice(2).every(row => !row.eligible)).toBe(true)
    expect((await send('second', true)).status).toBe('refused')
    expect(second.settings.enabled).toBe(false)
    expect(first.settings.list).toHaveLength(0)
})

test('T2056 a second enabled plugin keeps the global switch off even if it appears during installation', async () => {
    const { first, second } = setup()
    const { send, rows } = await first.preview()
    expect(rows[1].enable).toBe('ask')
    second.clones.before = async () => {
        const folder = join(root, 'another')
        mkdirSync(folder)
        writeFileSync(join(folder, PLUGIN_MANIFEST_FILE), JSON.stringify({ id: 'another', name: 'Other', version: '1' }))
        const another = await second.manager.previewFolder(folder)
        if (another.status !== 'ok') throw Error(another.status)
        await second.manager.approve(another.preview.token)
    }
    await send('second', true)
    expect(second.settings.enabled).toBe(false)
    expect(second.settings.list).toHaveLength(2)
})

test('T2056 Check again reads a result without another install', async () => {
    const { first, second, wire, control } = setup()
    const { send, token } = await first.preview()
    control.lose = packet => packet.kind === 'offer'
    expect(await send()).toMatchObject({ results: [{}, { message: 'Answer lost — it may be installed', check: true }] })
    await expect.poll(async () => (await first.service.check(token, 'second')).message).toBe('Installed · Plugins are off there')
    expect(second.clones.count).toBe(1)
    expect(wire.filter(row => row.kind === 'offer')).toHaveLength(1)
})

test('T2056 clone failure and a stopped server report separate results', async () => {
    const { first, second, others } = setup(['first', 'second', 'third'])
    second.clones.fail = true
    others[0].clones.server = true
    const { token } = await first.preview()
    const result = await first.service.approve(token, [{ id: 'second', turnOn: false }, { id: 'third', turnOn: true }])
    expect(result).toMatchObject({ results: [{}, { message: 'Could not clone — Repository not found' }, { message: 'Installed · Stopped — server file is missing' }] })
    expect(second.settings.list).toHaveLength(0)
    expect(others[0].settings.list).toHaveLength(1)
})

test('T2056 closing the receiving app during a clone leaves no install or second copy', async () => {
    const { first, second } = setup()
    const { send } = await first.preview()
    let secondTry = ''
    second.clones.before = async () => {
        secondTry = await second.manager.receiveInstall(pin, false, () => null)
        second.service.stop()
    }
    await send()
    await expect.poll(() => readdirSync(second.stagingRoot)).toEqual([])
    expect(secondTry).toBe('Another installation is in progress')
    expect(second.clones.count).toBe(1)
    expect(second.settings.list).toHaveLength(0)
})

test('T2056 a pending install has no final result until its Mac confirms it', async () => {
    const { first, second, control, wire } = setup()
    const { send, token } = await first.preview()
    control.lose = packet => packet.kind === 'offer' || packet.kind === 'status'
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    second.clones.before = async () => gate
    try {
        await send()
        expect((await first.service.check(token, 'second')).check).toBe(true)
        control.lose = () => false
        expect((await first.service.check(token, 'second')).message).toBe('Installing…')
    } finally {
        finish()
    }
    await expect.poll(async () => (await first.service.check(token, 'second')).message).toBe('Installed · Plugins are off there')
    await second.manager.setGlobal(true)
    expect((await first.service.check(token, 'second')).message).toBe('Installed · Ready')
    control.now += keyLifetime
    expect((await first.service.check(token, 'second')).check).toBeFalsy()
    expect(wire.filter(packet => packet.kind === 'offer')).toHaveLength(1)
})

test('T2056 closing the dialog stops polling after the last read', async () => {
    const { first, second, control, wire } = setup()
    const { send, token } = await first.preview()
    control.before = async packet => {
        if (packet.kind === 'status') await first.service.cancel(token)
    }
    await send()
    await expect.poll(() => second.settings.list.length).toBe(1)
    expect(wire.filter(packet => packet.kind === 'status')).toHaveLength(1)
    expect((await first.service.check(token, 'second')).check).toBeFalsy()
})

for (const condition of ['changed', 'unavailable'] as const) {
    test(`T2056 a received approval survives a route that is ${condition}`, async () => {
        const { first, second } = setup()
        const { send, token } = await first.preview()
        second.clones.before = async () => { second.route[condition] = true }
        const answer = await send()
        await expect.poll(() => second.settings.list.length).toBe(1)
        if (condition === 'unavailable') {
            second.route.unavailable = false
            expect((await first.service.check(token, 'second')).message).toBe('Installed · Plugins are off there')
        } else {
            expect(answer).toMatchObject({ results: [{}, { message: 'Installed · Plugins are off there' }] })
        }
        expect(second.clones.count).toBe(1)
    })
}

test('T2056 a busy local install leaves the selection available for a second click', async () => {
    const { first, second } = setup()
    const { send } = await first.preview()
    first.clones.fail = true
    const busy = first.manager.receiveInstall(pin, false, () => null)
    expect(await send()).toMatchObject({ status: 'refused', message: 'Another installation is in progress' })
    await busy
    expect(await send()).toMatchObject({ status: 'ok' })
    expect(second.settings.list).toHaveLength(1)
})

test('T2056 a change during a lookup returns a fresh list without installing', async () => {
    const { first, second, control, wire } = setup()
    let changed = false
    control.before = async packet => {
        if (!changed && packet.kind === 'hello') {
            changed = true
            first.service.rangeChanged()
        }
    }
    const preview = await first.manager.previewGithub(pin.repo)
    if (preview.status !== 'ok') throw Error(preview.status)
    const { token } = preview.preview
    expect(await first.service.macs(token)).toBeNull()
    expect((await first.service.macs(token))?.[1]).toMatchObject({ id: 'second', eligible: true })
    expect(wire.map(row => row.kind)).toEqual(['hello', 'hello'])
    expect(second.clones.count).toBe(0)
})

test('T2056 the local API switch explains why no Mac was asked', async () => {
    const { first, offline, wire } = setup()
    offline.add('first')
    const { rows } = await first.preview()
    expect(wire).toHaveLength(0)
    expect(rows[0].message).toContain('Control API on this Mac')
    expect(rows[1].eligible).toBe(false)
    expect(rows[1].message).not.toContain('Not answering')
})

test('T2056 a refusal differs from an unanswered request', async () => {
    const { first, second } = setup()
    second.route.unavailable = true
    expect((await first.preview()).rows[1]).toMatchObject({ eligible: false, message: 'Request refused — not installed' })
    second.route.unavailable = false
    const { send } = await first.preview()
    second.route.unavailable = true
    expect(await send()).toMatchObject({ results: [{}, { message: 'Request refused — not installed' }] })
    expect(second.clones.count).toBe(0)
})

test('T2056 the first result is visible while another Mac is still installing', async () => {
    const { first, second, others } = setup(['first', 'second', 'third'])
    const { token } = await first.preview()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    second.clones.before = () => gate
    others[0].clones.fail = true
    const snapshots: string[][] = []
    const approval = first.service.approve(token, [{ id: 'second', turnOn: false }, { id: 'third', turnOn: false }],
        rows => snapshots.push(rows.map(row => row.message)))
    const local = 'Installed · Plugins are off there'
    const failure = 'Could not clone — Repository not found'
    try {
        await expect.poll(() => snapshots).toEqual([
            [local, 'Installing…', 'Installing…'],
            [local, 'Installing…', failure]
        ])
        expect(second.settings.list).toHaveLength(0)
    } finally {
        release()
        await approval
    }
    expect(snapshots.at(-1)).toEqual([local, local, failure])
    expect(second.clones.count).toBe(1)
})

for (const condition of ['membership ends', 'group changes', 'approval expires']) {
    test(`T2056 the receiver discards a pending copy when ${condition}`, async () => {
        const { first, second, control } = setup()
        const { send } = await first.preview()
        second.clones.before = async () => {
            if (condition === 'membership ends') second.group.members.shift()
            if (condition === 'group changes') second.service.rangeChanged()
            if (condition === 'approval expires') control.now += keyLifetime
        }
        await send()
        expect(second.clones.count).toBe(1)
        await expect.poll(() => readdirSync(second.stagingRoot)).toEqual([])
        expect(second.settings.list).toEqual([])
    })
}

async function withDialog(mac: ReturnType<typeof setup>['first'], otherMacs: boolean, run: (ui: ComponentRunner) => Promise<void>) {
    const { PluginInstallDialog } = await loadComponent<typeof import('../../src/renderer/src/components/Plugins/PluginInstallDialog')>(
        'src/renderer/src/components/Plugins/PluginInstallDialog.tsx')
    const { service, manager } = mac
    const preview = otherMacs ? await manager.previewOtherMacs(pin.id) : await manager.previewGithub(pin.repo)
    if (preview.status !== 'ok') throw Error(preview.status)
    let notify: ((event: PluginInstallProgress) => void) | undefined
    const api: Partial<Window['api']> = {
        pluginInstallMacs: token => service.macs(token),
        onPluginsChanged: listener => {
            mac.listeners.add(listener)
            return () => mac.listeners.delete(listener)
        },
        onPluginInstallProgress: callback => {
            notify = callback
            return () => { notify = undefined }
        },
        approvePluginInstall: (token, choices) => service.approve(token, choices, results => notify?.({ token, results })),
        checkPluginInstall: (token, id) => service.check(token, id)
    }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
    Object.assign(globalThis, { window: { api } })
    let ui: ComponentRunner | undefined
    try {
        ui = new ComponentRunner(PluginInstallDialog, { preview: preview.preview, onClose: () => {} }, () => null)
        const current = ui
        await expect.poll(async () => {
            await draw(current)
            return otherMacs ? current.all(row => row.props.type === 'checkbox').length : radios(current).length
        }).toBeGreaterThan(0)
        await run(ui)
    } finally {
        ui?.unmount()
        if (before) Object.defineProperty(globalThis, 'window', before)
        else Reflect.deleteProperty(globalThis, 'window')
    }
}

async function draw(ui: ComponentRunner) {
    await new Promise<void>(resolve => setImmediate(resolve))
    ui.act(() => {})
}

const radios = (ui: ComponentRunner) => ui.all(row => row.props.type === 'radio')
const rowText = (ui: ComponentRunner) => ui.all(() => true).flatMap(row => [row.props.children].flat().filter(v => typeof v === 'string')).join(' ')

for (const scope of ['local', 'group', 'other']) {
    test(`T2056 a spent preview preserves the Mac list after refusal (${scope})`, async () => {
        const { first, second } = setup()
        if (scope === 'other') await first.manager.approve((await first.preview()).token)
        await withDialog(first, scope === 'other', async ui => {
            if (scope === 'other') {
                ui.act(() => ui.all(row => row.props.type === 'checkbox' && !row.props.disabled)[0].props.onChange({ target: { checked: true } }))
                await first.manager.remove(pin.id)
            } else {
                if (scope === 'group') ui.act(() => radios(ui)[1].props.onChange())
                const folder = join(first.stagingRoot, '..', 'plugins')
                mkdirSync(folder, { recursive: true })
                writeFileSync(join(folder, pin.id), '')
            }
            const approve = () => ui.byTestId('plugin-install-approve')[0].props
            const label = approve().children
            const install = approve().onClick()
            ui.act(() => {})
            await install
            await draw(ui)
            await draw(ui)
            expect(ui.byTestId('plugin-install-removed')).toHaveLength(0)
            expect(rowText(ui)).not.toMatch(/Mac list changed|Could not check other Macs/)
            expect(rowText(ui)).toContain(scope === 'other' ? 'The plugin changed' : 'Could not copy')
            expect(rowText(ui)).toMatch(/again/i)
            expect(approve()).toMatchObject({ disabled: true, children: label })
            if (scope === 'other') expect(ui.all(row => row.props['data-plugin-mac'] === 'second')).toHaveLength(1)
            else expect(radios(ui)[scope === 'group' ? 1 : 0].props.checked).toBe(true)
            expect(second.clones.count).toBe(0)
        })
    })
}

test('T2056 Check again works while a different Mac installs and keeps the checked answer', async () => {
    const { first, second, others, control } = setup(['first', 'second', 'third'])
    const slow = Promise.withResolvers<void>()
    others[0].clones.before = () => slow.promise
    control.lose = packet => packet.to === 'second' && packet.kind === 'status'
    await withDialog(first, false, async ui => {
        ui.act(() => radios(ui)[1].props.onChange())
        const install = ui.byTestId('plugin-install-approve')[0].props.onClick()
        const check = () => ui.byTestId('plugin-install-check-again')[0]?.props
        const checking = Promise.withResolvers<void>()
        try {
            await expect.poll(async () => { await draw(ui); return !!check() && second.settings.list.length === 1 }).toBe(true)
            expect(check()).toMatchObject({ disabled: false, children: 'Check again' })
            control.lose = () => false
            control.before = packet => packet.kind === 'status' && packet.to === 'second' ? checking.promise : Promise.resolve()
            const read = check().onClick()
            await draw(ui)
            expect(check()).toMatchObject({ disabled: true, children: 'Checking…' })
            checking.resolve()
            await read
            await draw(ui)
            expect(check()).toBeUndefined()
            expect(rowText(ui)).toContain('Installing…')
        } finally {
            checking.resolve()
            slow.resolve()
            await install
        }
        await draw(ui)
        expect(rowText(ui)).not.toContain('Answer lost')
        expect(check()).toBeUndefined()
        expect(second.clones.count).toBe(1)
    })
})

for (const reply of ['Not answering', 'Request refused', 'Already installed']) {
    test(`T2056 This Mac follows server exits after a fast reply (${reply})`, async () => {
        const { first, second, offline } = setup()
        first.clones.exits = true
        await first.manager.setGlobal(true)
        try {
            await withDialog(first, false, async ui => {
                ui.act(() => radios(ui)[1].props.onChange())
                if (reply === 'Not answering') offline.add('second')
                if (reply === 'Request refused') second.group.members.shift()
                if (reply === 'Already installed') await second.manager.approve((await second.preview()).token)
                const install = ui.byTestId('plugin-install-approve')[0].props.onClick()
                ui.act(() => {})
                await install
                await draw(ui)
                expect(rowText(ui)).toContain(reply)
                await expect.poll(async () => (await first.manager.statusById(pin.id))?.state).toBe('crashed')
                await draw(ui)
                expect(rowText(ui)).toContain('Installed · Stopped — server repeatedly exited')
                expect(rowText(ui)).toContain(reply)
            })
        } finally {
            first.manager.stopAll(true)
        }
    })
}

test('T2056 This Mac reads on subscribe and keeps its latest answer across progress and completion', async () => {
    const { first, second } = setup()
    const started = Promise.withResolvers<void>()
    const slow = Promise.withResolvers<void>()
    second.clones.before = () => { started.resolve(); return slow.promise }
    const running = 'Installed · Running'
    const stopped = 'Installed · Stopped — server is restarting'
    const final = 'Installed · Stopped — server repeatedly exited'
    let local = Promise.resolve(running)
    first.manager.installedMessage = () => local
    await withDialog(first, false, async ui => {
        ui.act(() => radios(ui)[1].props.onChange())
        const install = ui.byTestId('plugin-install-approve')[0].props.onClick()
        ui.act(() => {})
        const older = Promise.withResolvers<string>()
        try {
            await started.promise
            // Change after the first snapshot, before the result component starts listening.
            local = Promise.resolve(stopped)
            first.changed()
            await draw(ui)
            await draw(ui)
            expect(rowText(ui)).toContain(stopped)
            local = older.promise
            first.changed()
            local = Promise.resolve(final)
            first.changed()
            await draw(ui)
            expect(rowText(ui)).toContain(final)
            older.resolve(running)
            await draw(ui)
            expect(rowText(ui)).toContain(final)
        } finally {
            older.resolve(running)
            slow.resolve()
            await install
        }
        await draw(ui)
        expect(rowText(ui)).toContain(final)
        expect(rowText(ui)).not.toContain('Installing…')
    })
    expect(first.listeners.size).toBe(0)
})

test('T2056 This Mac stays readable across group changes until the dialog closes', async () => {
    const { first, wire } = setup()
    const { token, send } = await first.preview()
    first.listeners.add(() => first.service.rangeChanged())
    await send()
    const sent = wire.length
    expect(await first.service.check(token, 'first')).toMatchObject({
        id: 'first', name: 'Desk (1) · This Mac', message: 'Installed · Plugins are off there'
    })
    await first.service.cancel(token)
    expect((await first.service.check(token, 'first')).message).toContain('Check expired')
    expect(wire).toHaveLength(sent)
})

test('T2056 Other Macs results never check a local row', async () => {
    const { first, offline } = setup()
    await first.manager.approve((await first.preview()).token)
    await withDialog(first, true, async ui => {
        ui.act(() => ui.all(row => row.props.type === 'checkbox' && !row.props.disabled)[0].props.onChange({ target: { checked: true } }))
        offline.add('second')
        const install = ui.byTestId('plugin-install-approve')[0].props.onClick()
        ui.act(() => {})
        await install
        await draw(ui)
        first.changed()
        await draw(ui)
        expect(first.listeners.size).toBe(0)
        expect(rowText(ui)).toContain('Not answering')
        expect(rowText(ui)).not.toContain('This Mac')
    })
})

test('T2056 a Mac that has finished without keeping the plugin reports it is not installed', async () => {
    const { first, second, control } = setup()
    const { send, token } = await first.preview()
    second.clones.fail = true
    control.lose = packet => packet.kind === 'offer'
    await send()
    await expect.poll(() => second.manager.installInfo(pin.id).installing).toBe(false)
    second.service.rangeChanged()
    expect(await first.service.check(token, 'second')).toMatchObject({ message: 'Not installed' })
    expect(second.clones.count).toBe(1)
})

test('T2056 an early check stays uncertain until the receiver gets its confirmation', async () => {
    const { first, second } = setup()
    const { token, send } = await first.preview()
    const taken = Promise.withResolvers<void>()
    const deliver = Promise.withResolvers<void>()
    const from = first.service.handle.bind(first.service)
    const to = second.service.handle.bind(second.service)
    first.service.handle = async (...args) => {
        const answer = await from(...args)
        if (args[0].kind === 'take') {
            taken.resolve()
            await deliver.promise
        }
        return answer
    }
    second.service.handle = async (...args) => {
        if (args[0].kind !== 'offer') return to(...args)
        void to(...args)
        await taken.promise
        throw Error('Disconnected')
    }
    try {
        await send()
        expect(await first.service.check(token, 'second')).toMatchObject({ check: true, message: 'Answer lost — it may be installed' })
        expect(second.clones.count).toBe(0)
    } finally {
        deliver.resolve()
    }
    await expect.poll(async () => (await first.service.check(token, 'second')).message).toBe('Installed · Plugins are off there')
    expect(second.clones.count).toBe(1)
})

test('T2056 a missing preview is distinct from an empty group', async () => {
    const { first } = setup()
    const { token } = await first.preview()
    first.group.members.pop()
    expect(await first.service.macs(token)).toEqual([])
    await first.service.cancel(token)
    expect(await first.service.macs(token)).toBeNull()
})
