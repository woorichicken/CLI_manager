import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1320 — the phone's memo pad when the page moves to another session while a save is on its way: a 390×844 touch
 * phone (CDP, scale 3) let in as the Mac's owner. The page is moved as a person does it: ☰, then the other row.
 * Every case first keeps a save waiting, then types more: without the wait, the tap on ☰ takes the caret out of the
 * pad and sends the words itself, and nothing would be shown.
 *
 *  1 what was typed on A after the save left still reaches A (the answer comes before B's pad does)
 *  2 the same, back on A before the answer comes: A's pad shows it too
 *  3 the same on two sessions in a row (A → B → C): each one's words reach its own memo
 *  4 (guard) B's pad is read and on screen before A's answer comes: nothing but A's own words is sent to A —
 *    also when A and B hold the same text, so that their versions are equal and no «changed» answer would stop it
 *  5 (guard) no move: the second save carries what was typed meanwhile
 *  6 (guard) moved, and A's save comes back as «changed»: the Mac's own edit of A stays, B's pad shows nothing of it
 *  7 (guard) moved, and A's save fails (its connection is cut): nothing is sent again, B's pad shows nothing of it
 *  8 (guard) closed with a save on its way: the pad closes once everything typed is on the Mac
 *  9 (guard) × tapped, moved and B's pad opened: A's answer does not close B's pad
 * 10 (guard) the pad of a row's ⋯ → Memo, its drawer closed with a save on its way: everything typed reaches the Mac
 * 11 × tapped, the pad put away and opened again from the header's ⋯: A's answer does not close it
 *
 * Judged by config.json read again and by the requests the page sent, not by the phone's screen alone. What becomes
 * of A's unsent words in 6 and 7 is not asserted. T1320_OUT=<dir> keeps the requests of each case.
 */

const OWNER = 'owner-t1320@example.com'
const WS = 'w-t1320'
const A = 't1320-aaaa-4000-8000-000000000001'
const B = 't1320-bbbb-4000-8000-000000000002'
const C = 't1320-cccc-4000-8000-000000000003'
const START: Record<string, string> = { [A]: 'ALPHA start', [B]: 'BRAVO start', [C]: 'CHARLIE start' }
const ON_THE_MAC = 'ALPHA edited on the Mac'
/** what a case types: the first words leave, the last ones are typed while they are on their way */
const first = (id: string, texts = START): string => `${texts[id]} one`
const more = (id: string, texts = START): string => `${texts[id]} one two`

/** Where a request is kept waiting: before the Mac has it, or after the Mac has answered it. */
type Stage = 'request' | 'answer'
interface MemoCall {
    method: string
    session: string
    pages: string[] | null
    revision: string | null
    /** the Mac's answer, known before the page has it */
    status: number | null
    /** the page has it */
    answered: boolean
}
interface Gate { calls: MemoCall[]; hold: string[]; waiting: Record<string, Array<(cut: boolean) => void>>; byId: Record<number, number> }
type GateGlobal = typeof globalThis & { __memoGate: Gate }
interface Started { app: ElectronApplication; page: Page; phone: Page; cdp: CDPSession; userDataDir: string }

// long enough for a second save at once, for the 800 ms pause before one, and for the pad's 2 s read
const SETTLE_MS = 4_000

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) {
        const done = result
        result = null
        // an answer still waiting would keep the page's request open
        await done.app.evaluate(() => {
            const gate = (globalThis as GateGlobal).__memoGate
            if (!gate) return
            gate.hold = []
            for (const list of Object.values(gate.waiting)) for (const go of list.splice(0)) go(false)
        }).catch(() => undefined)
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** The app with three sessions, and the phone's page on `on`. */
async function start(on = A, texts = START): Promise<Started> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1320-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: WS,
            name: 'T1320 project',
            path: project,
            sessions: [
                { id: A, name: 'T1320 alpha', memo: texts[A] },
                { id: B, name: 'T1320 bravo', memo: texts[B] },
                { id: C, name: 'T1320 charlie', memo: texts[C] }
            ]
        }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    const { app, page, userDataDir } = result
    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)

    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const gate: Gate = { calls: [], hold: [], waiting: {}, byId: {} }
        ;(globalThis as GateGlobal).__memoGate = gate
        const { webRequest } = session.fromPartition(o.partition)
        const sessionOf = (url: string): string | null => {
            const match = /\/api\/phone\/memo\/([^/?#]+)/.exec(url)
            return match ? decodeURIComponent(match[1]) : null
        }
        const wait = (key: string, go: (cut: boolean) => void): void => {
            if (gate.hold.includes(key)) (gate.waiting[key] ??= []).push(go)
            else go(false)
        }
        webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        webRequest.onBeforeRequest((details, callback) => {
            const id = sessionOf(details.url)
            if (!id) return callback({})
            const sent = (details.uploadData ?? []).map((part) => (part.bytes ? part.bytes.toString('utf8') : '')).join('')
            const call: MemoCall = { method: details.method, session: id, pages: null, revision: null, status: null, answered: false }
            if (details.method === 'POST') {
                try {
                    const body = JSON.parse(sent) as { pages: string[]; revision: string }
                    call.pages = body.pages
                    call.revision = body.revision
                } catch {
                    call.pages = [`unreadable body (${sent.length} characters)`]
                }
            }
            gate.byId[details.id] = gate.calls.push(call) - 1
            wait(`request ${details.method} ${id}`, (cut) => callback({ cancel: cut }))
        })
        webRequest.onHeadersReceived((details, callback) => {
            const id = sessionOf(details.url)
            if (!id) return callback({})
            const call = gate.calls[gate.byId[details.id]]
            if (call) call.status = details.statusCode
            wait(`answer ${details.method} ${id}`, (cut) => {
                if (call && !cut) call.answered = true
                callback({ cancel: cut })
            })
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url: `http://127.0.0.1:${state.port}/?session=${on}`, partition: 't1320-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', on, { timeout: 20_000 })
    return { app, page, phone, cdp, userDataDir }
}

async function tapAt(cdp: CDPSession, phone: Page, x: number, y: number): Promise<void> {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await phone.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function tap(cdp: CDPSession, phone: Page, selector: string): Promise<void> {
    const target = phone.locator(selector).first()
    await expect(target).toBeVisible({ timeout: 20_000 })
    // the drawer slides in: a row is tapped once it stands still
    let box = await target.boundingBox()
    await expect.poll(async () => {
        const before = box
        await phone.waitForTimeout(80)
        box = await target.boundingBox()
        return before !== null && box !== null && before.x === box.x && before.y === box.y
    }, { message: `${selector} stands still` }).toBe(true)
    await tapAt(cdp, phone, box!.x + box!.width / 2, box!.y + box!.height / 2)
}

const calls = (app: ElectronApplication): Promise<MemoCall[]> => app.evaluate(() => (globalThis as GateGlobal).__memoGate.calls)

const keyOf = (stage: Stage, method: 'GET' | 'POST', id: string): string => `${stage} ${method} ${id}`

const hold = (app: ElectronApplication, key: string): Promise<void> =>
    app.evaluate((_electron, k) => { (globalThis as GateGlobal).__memoGate.hold.push(k) }, key)

const held = (app: ElectronApplication, key: string): Promise<number> =>
    app.evaluate((_electron, k) => (globalThis as GateGlobal).__memoGate.waiting[k]?.length ?? 0, key)

/** What waits goes through (`cut`: its connection breaks instead), and later ones do not wait. */
const release = (app: ElectronApplication, key: string, cut = false): Promise<void> =>
    app.evaluate((_electron, o) => {
        const gate = (globalThis as GateGlobal).__memoGate
        gate.hold = gate.hold.filter((entry) => entry !== o.key)
        for (const go of (gate.waiting[o.key] ?? []).splice(0)) go(o.cut)
    }, { key, cut })

function stored(userDataDir: string, id: string): string[] {
    const config = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')) as { workspaces: Array<{ sessions: Array<{ id: string; memo?: string; memoPages?: string[] }> }> }
    const session = config.workspaces.flatMap((w) => w.sessions).find((s) => s.id === id)
    return [session?.memo ?? '', ...(session?.memoPages ?? [])]
}

const writesTo = (all: MemoCall[], id: string): MemoCall[] => all.filter((call) => call.method === 'POST' && call.session === id)

async function openPad({ phone, cdp }: Started, id: string, shows: string): Promise<void> {
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', id)
    if ((await phone.getByTestId('phone-memo-panel').count()) === 0) {
        await tap(cdp, phone, '[data-testid="phone-session-more"]')
        await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    }
    await expect(phone.getByTestId('phone-memo-text')).toHaveText(shows, { timeout: 10_000 })
}

/** On the open pad of `id`: its first words have left the phone and wait at `stage`; the last ones are on screen only. */
async function typeWithTheSaveOnItsWay({ app, phone, cdp, userDataDir }: Started, id: string, stage: Stage, texts = START): Promise<void> {
    await hold(app, keyOf(stage, 'POST', id))
    await tap(cdp, phone, '[data-testid="phone-memo-text"]')
    const input = phone.getByTestId('phone-memo-input')
    await expect(input).toBeFocused()
    // the tap puts the caret at the end on the next tick (T256): a fill before it would append
    await phone.waitForTimeout(50)
    await input.fill(first(id, texts))
    await expect.poll(() => held(app, keyOf(stage, 'POST', id)), { message: `the first save waits (${stage})`, timeout: 10_000 }).toBe(1)
    if (stage === 'answer') {
        expect(writesTo(await calls(app), id)[0].status, 'the answer that waits is a stored save').toBe(200)
        expect(stored(userDataDir, id), 'the Mac has the first save').toEqual([first(id, texts)])
    }
    await input.fill(more(id, texts))
    await expect(phone.getByTestId('phone-memo-status')).toHaveAttribute('data-state', 'saving')
    expect(writesTo(await calls(app), id).map((call) => call.pages), 'only the first words have left').toEqual([[first(id, texts)]])
}

/** The version the Mac gave the memo as it stands: the one a held answer carries. */
const versionNow = (phone: Page, id: string): Promise<string> =>
    phone.evaluate(async (session) => ((await (await fetch(`/api/phone/memo/${session}`)).json()) as { revision: string }).revision, id)

/** ☰, then the other session's row. */
async function moveTo({ phone, cdp }: Started, id: string): Promise<void> {
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await tap(cdp, phone, `[data-testid="phone-session-row"][data-session-id="${id}"]`)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', id)
}

/** ☰ → row with the pad open over the session until the page moves, and no word sent on the way. */
async function moveWithThePadOpen(started: Started, from: string, to: string): Promise<void> {
    await expect(started.phone.getByTestId('phone-memo-panel'), 'the pad is open when the page moves').toBeVisible()
    await moveTo(started, to)
    // the page is drawn once with the pad still on it: opened before that one goes, the next pad would not open
    await expect(started.phone.getByTestId('phone-memo-panel'), 'the pad went with the session it was opened on').toHaveCount(0)
    expect(writesTo(await calls(started.app), from), 'the last words had not left when the page moved').toHaveLength(1)
}

/** B's own pad, on screen: its memo, and nothing of A's save. */
async function expectPadClean(started: Started, id: string, texts = START): Promise<void> {
    await openPad(started, id, texts[id])
    await expect.soft(started.phone.getByTestId('phone-memo-conflict'), 'no band on the other session\'s pad').toHaveCount(0)
    await expect.soft(started.phone.getByTestId('phone-memo-status'), 'the other session\'s pad says nothing about the save').toHaveText('')
}

async function keep({ app, userDataDir }: Started, name: string): Promise<MemoCall[]> {
    const all = await calls(app)
    const seen = { name, calls: all, stored: Object.fromEntries([A, B, C].map((id) => [id, stored(userDataDir, id)])) }
    console.log(`[T1320] ${JSON.stringify(seen)}`)
    if (process.env.T1320_OUT) {
        fs.mkdirSync(process.env.T1320_OUT, { recursive: true })
        fs.writeFileSync(path.join(process.env.T1320_OUT, `${name}.json`), JSON.stringify(seen, null, 2))
    }
    return all
}

/** Exactly two saves, the second made on the version the first one's answer gave, and the Mac holds the last words. */
function expectBothSavesLanded(all: MemoCall[], userDataDir: string, id: string, version: string | null, texts = START): void {
    const saves = writesTo(all, id)
    expect.soft(stored(userDataDir, id), 'the Mac holds what was typed last').toEqual([more(id, texts)])
    expect.soft(saves.map((call) => call.pages), 'the saves: the first words, then the last').toEqual([[first(id, texts)], [more(id, texts)]])
    expect.soft(saves.map((call) => call.status), 'both were stored').toEqual([200, 200])
    if (version !== null) expect.soft(saves[1]?.revision, 'the second save names the version of the first one\'s answer').toBe(version)
}

/** No save goes to `id`, and its memo is as it was. */
function expectUntouched(all: MemoCall[], userDataDir: string, id: string, texts = START): void {
    expect.soft(writesTo(all, id), 'nothing is written to the other session').toEqual([])
    expect.soft(stored(userDataDir, id), 'the other session\'s memo on the Mac').toEqual([texts[id]])
}

/** What went to `id` is its own words only: another session's memo would be neither of the two. */
function expectOnlyOwnWords(all: MemoCall[], userDataDir: string, id: string, texts = START): void {
    const own = [first(id, texts), more(id, texts)]
    expect.soft(writesTo(all, id).filter((call) => !(call.pages?.length === 1 && own.includes(call.pages[0]))), 'saves that carry another memo').toEqual([])
    expect.soft(own, 'the memo on the Mac is what was typed on it').toContain(stored(userDataDir, id).join('\n'))
}

test('T1320 1 phone memo: moved to another session with a save on its way, the words typed last still reach the first', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    const version = await versionNow(phone, A)
    await hold(app, keyOf('answer', 'GET', B))
    await moveWithThePadOpen(started, A, B)
    await phone.waitForTimeout(500)
    expect((await calls(app)).filter((call) => call.method === 'GET' && call.session === B && call.answered), 'the other memo is not here yet').toEqual([])
    await release(app, keyOf('answer', 'POST', A))
    await phone.waitForTimeout(SETTLE_MS)
    await release(app, keyOf('answer', 'GET', B))

    const all = await keep(started, '1-words-typed-last')
    expectBothSavesLanded(all, userDataDir, A, version)
    expectUntouched(all, userDataDir, B)
    await expectPadClean(started, B)
})

test('T1320 2 phone memo: moved away and back before the save is answered, the words typed last are stored and shown', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    const version = await versionNow(phone, A)
    await moveWithThePadOpen(started, A, B)
    await moveTo(started, A)
    // what the Mac has so far
    await openPad(started, A, first(A))
    await release(app, keyOf('answer', 'POST', A))
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '2-there-and-back')
    expectBothSavesLanded(all, userDataDir, A, version)
    expectUntouched(all, userDataDir, B)
    await expect.soft(phone.getByTestId('phone-memo-text'), 'the pad opened again follows the Mac').toHaveText(more(A), { timeout: 5_000 })
    await expect.soft(phone.getByTestId('phone-memo-conflict')).toHaveCount(0)
})

test('T1320 3 phone memo: two sessions in a row left with a save on its way, each one\'s last words reach its own memo', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    await moveWithThePadOpen(started, A, B)
    await openPad(started, B, START[B])
    await typeWithTheSaveOnItsWay(started, B, 'answer')
    await moveWithThePadOpen(started, B, C)
    await release(app, keyOf('answer', 'POST', B))
    await release(app, keyOf('answer', 'POST', A))
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '3-two-in-a-row')
    expectBothSavesLanded(all, userDataDir, A, null)
    expectBothSavesLanded(all, userDataDir, B, null)
    expectUntouched(all, userDataDir, C)
    await expectPadClean(started, C)
})

for (const [name, texts] of [
    ['different memos', START],
    ['the same memo on both', { [A]: 'SAME start', [B]: 'SAME start', [C]: 'SAME start' }]
] as const) {
    test(`T1320 4 phone memo (guard): the other session's memo is here before the first save is answered (${name}) — none of it goes to the first`, async () => {
        test.setTimeout(120_000)
        const started = await start(A, texts)
        const { app, phone, userDataDir } = started
        await openPad(started, A, texts[A])
        await typeWithTheSaveOnItsWay(started, A, 'answer', texts)
        await moveWithThePadOpen(started, A, B)
        // a read the move itself makes is let in first; opened too, so B is read whether or not the move asks for it
        await phone.waitForTimeout(500)
        await openPad(started, B, texts[B])
        const reads = (await calls(app)).filter((call) => call.method === 'GET' && call.session === B)
        expect(reads.length, 'the other memo was read').toBeGreaterThan(0)
        expect(reads[0], 'its first read is answered').toMatchObject({ status: 200, answered: true })
        expect(await held(app, keyOf('answer', 'POST', A)), 'the first save\'s answer still waits').toBe(1)
        await release(app, keyOf('answer', 'POST', A))
        await phone.waitForTimeout(SETTLE_MS)

        const all = await keep(started, `4-other-memo-first-${texts === START ? 'different' : 'same'}`)
        expectOnlyOwnWords(all, userDataDir, A, texts)
        expectUntouched(all, userDataDir, B, texts)
        await expectPadClean(started, B, texts)
    })
}

test('T1320 5 phone memo (guard): no move — the second save carries what was typed meanwhile', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    const version = await versionNow(phone, A)
    await release(app, keyOf('answer', 'POST', A))
    await expect(phone.getByTestId('phone-memo-status')).toHaveAttribute('data-state', 'saved', { timeout: 10_000 })
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '5-no-move')
    expectBothSavesLanded(all, userDataDir, A, version)
    expectUntouched(all, userDataDir, B)
})

test('T1320 6 phone memo (guard): moved, and the first save meets an edit made on the Mac — the Mac\'s edit stays', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, page, phone, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'request')
    await page.evaluate(([ws, id, text]) => window.api.updateSessionMemo(ws, id, text), [WS, A, ON_THE_MAC] as const)
    await expect.poll(() => stored(userDataDir, A)).toEqual([ON_THE_MAC])
    await moveWithThePadOpen(started, A, B)
    await release(app, keyOf('request', 'POST', A))
    await expect.poll(async () => writesTo(await calls(app), A)[0], { message: 'the Mac said «changed»' }).toMatchObject({ status: 409, answered: true })
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '6-changed-on-the-mac')
    expect.soft(stored(userDataDir, A), 'the Mac\'s edit is not written over').toEqual([ON_THE_MAC])
    expect.soft(writesTo(all, A), 'nothing is sent again').toHaveLength(1)
    expectUntouched(all, userDataDir, B)
    await expectPadClean(started, B)
})

test('T1320 7 phone memo (guard): moved, and the first save fails — nothing is sent again, the other session\'s pad shows nothing of it', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'request')
    await moveWithThePadOpen(started, A, B)
    await release(app, keyOf('request', 'POST', A), true)
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '7-failed')
    expect(writesTo(all, A)[0], 'the first save never reached the Mac').toMatchObject({ status: null, answered: false })
    expect.soft(writesTo(all, A), 'nothing is sent again').toHaveLength(1)
    expect.soft(stored(userDataDir, A), 'the first memo on the Mac').toEqual([START[A]])
    expectUntouched(all, userDataDir, B)
    await expectPadClean(started, B)
})

test('T1320 8 phone memo (guard): closed with a save on its way — the pad closes once everything typed is on the Mac', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, cdp, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await phone.waitForTimeout(500)
    await expect(phone.getByTestId('phone-memo-panel'), 'still open: the last words are not on the Mac').toBeVisible()
    await release(app, keyOf('answer', 'POST', A))
    await expect(phone.getByTestId('phone-memo-panel')).toHaveCount(0, { timeout: 10_000 })

    const all = await keep(started, '8-closed')
    expectBothSavesLanded(all, userDataDir, A, null)
    expectUntouched(all, userDataDir, B)
})

test('T1320 9 phone memo (guard): × tapped, moved and the other pad opened — the late answer does not close it', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, cdp, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await moveWithThePadOpen(started, A, B)
    await openPad(started, B, START[B])
    await release(app, keyOf('answer', 'POST', A))
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '9-closed-then-moved')
    await expect.soft(phone.getByTestId('phone-memo-panel'), 'the pad opened since stays open').toBeVisible()
    expectOnlyOwnWords(all, userDataDir, A)
    expectUntouched(all, userDataDir, B)
    await expectPadClean(started, B)
})

test('T1320 10 phone memo (guard): the pad of a row\'s ⋯, its drawer closed with a save on its way — everything typed reaches the Mac', async () => {
    test.setTimeout(120_000)
    const started = await start(B)
    const { app, phone, cdp, userDataDir } = started
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await tap(cdp, phone, `[data-testid="phone-row-more"][data-session-id="${A}"]`)
    await tap(cdp, phone, '[data-testid="phone-row-menu-memo"]')
    await expect(phone.getByTestId('phone-memo-text')).toHaveText(START[A], { timeout: 10_000 })
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    const version = await versionNow(phone, A)
    // the drawer is at most 340 px wide: the page beside it closes it
    await tapAt(cdp, phone, 380, 400)
    await expect(phone.getByTestId('phone-memo-panel'), 'the drawer went, and its pad with it').toHaveCount(0)
    expect(writesTo(await calls(app), A), 'the last words had not left when the drawer closed').toHaveLength(1)
    await release(app, keyOf('answer', 'POST', A))
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '10-list-pad')
    expectBothSavesLanded(all, userDataDir, A, version)
    expectUntouched(all, userDataDir, B)
})

test('T1320 11 phone memo: × tapped, the pad put away and opened again — the late answer does not close it', async () => {
    test.setTimeout(120_000)
    const started = await start()
    const { app, phone, cdp, userDataDir } = started
    await openPad(started, A, START[A])
    await typeWithTheSaveOnItsWay(started, A, 'answer')
    const version = await versionNow(phone, A)
    await tap(cdp, phone, '[data-testid="phone-memo-close"]')
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-memo-button"]')
    await expect(phone.getByTestId('phone-memo-panel'), 'put away').toHaveCount(0)
    await openPad(started, A, first(A))
    await release(app, keyOf('answer', 'POST', A))
    await phone.waitForTimeout(SETTLE_MS)

    const all = await keep(started, '11-opened-again')
    await expect.soft(phone.getByTestId('phone-memo-panel'), 'the pad opened since stays open').toBeVisible()
    expectBothSavesLanded(all, userDataDir, A, version)
    await expect.soft(phone.getByTestId('phone-memo-text'), 'and follows the Mac').toHaveText(more(A), { timeout: 5_000 })
})
