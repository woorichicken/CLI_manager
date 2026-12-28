import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { AgentHookBridge } from '../../src/main/AgentHookBridge'
import { testRunWithoutIsolatedHome } from '../../src/main/ControlApiServer'
import { HookInstaller, hookIntegrationAllowed } from '../../src/main/HookInstaller'

/**
 * T1543 — the events the agents' hooks leave in `~/.climanager/events` are for the person's own app. A test's app reads and
 * clears that folder only in a `CLIMANAGER_HOME` it was given; the person's app does as before. The lines run here are the
 * ones in src/main/index.ts, with $HOME in a temporary folder. T1543's other file is the app.
 */

const VARIABLES = ['HOME', 'CLIMANAGER_HOME', 'CLIMANAGER_ALLOW_HOOK_INSTALL', 'CLIMANGER_TEST_USERDATA', 'CLIMANGER_TEST_HEADLESS']
const TEN_MINUTES_AND_MORE_MS = 11 * 60 * 1000

let home: string
let kept: Array<[string, string | undefined]>

test.beforeEach(() => {
    kept = VARIABLES.map((name) => [name, process.env[name]])
    for (const name of VARIABLES) delete process.env[name]
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't1543-'))
    process.env.HOME = home
    if (os.homedir() !== home) throw new Error('T1543 needs a temporary home folder')
})
test.afterEach(() => {
    for (const [name, value] of kept) if (value === undefined) delete process.env[name]
    else process.env[name] = value
    fs.rmSync(home, { recursive: true, force: true })
})

function leaveEvents(folder: string): void {
    fs.mkdirSync(folder, { recursive: true })
    const event = JSON.stringify({ climanager: { source: 'claude-hook' }, payload: { hook_event_name: 'Stop', session_id: 's' } })
    for (const name of ['ev-new', 'ev-old']) fs.writeFileSync(path.join(folder, name), event)
    const longAgo = new Date(Date.now() - TEN_MINUTES_AND_MORE_MS)
    fs.utimesSync(path.join(folder, 'ev-old'), longAgo, longAgo)
}

/** What the app does with the hooks as it starts, hooks off in its settings; answers how many events it took in. */
async function start(): Promise<number> {
    const source = fs.readFileSync(path.resolve(__dirname, '../../src/main/index.ts'), 'utf8')
    const lines = /\/\/ Agent integration startup\n[\s\S]*?\n {4}try \{\n([\s\S]*?)\n {4}\} catch/.exec(source)![1]
    const hookInstaller = new HookInstaller()
    const agentHookBridge = new AgentHookBridge(hookInstaller.spoolDir)
    let events = 0
    agentHookBridge.on('agent-event', () => events++)
    const given = {
        hookInstaller, agentHookBridge, hookIntegrationAllowed, testRunWithoutIsolatedHome, getHookSettings: () => ({ enabled: false }),
        textHooks: { start: () => {} }, perlProblem: () => undefined, hookRuntimeProblem: undefined,
        usageTracker: { setAlertSettings: () => {}, start: () => {} }, getUsageAlertSettings: () => ({})
    }
    new Function(...Object.keys(given), lines)(...Object.values(given))
    await new Promise((resolve) => setTimeout(resolve, 300))
    agentHookBridge.stop()
    return events
}

test('T1543 a test app without a folder of its own leaves the events of the hooks where they are', async () => {
    const folder = path.join(home, '.climanager', 'events')
    leaveEvents(folder)
    process.env.CLIMANGER_TEST_USERDATA = path.join(home, 'user-data')
    expect(await start()).toBe(0)
    expect(fs.readdirSync(folder).sort()).toEqual(['ev-new', 'ev-old'])
})

test('T1543 nor does it make the folder', async () => {
    process.env.CLIMANGER_TEST_USERDATA = path.join(home, 'user-data')
    await start()
    expect(fs.existsSync(path.join(home, '.climanager'))).toBe(false)
})

for (const [whose, own] of [['a test app with a folder of its own', true], ["the person's app", false]] as const) {
    test(`T1543 ${whose} takes the new event in and clears both`, async () => {
        if (own) {
            process.env.CLIMANGER_TEST_USERDATA = path.join(home, 'user-data')
            process.env.CLIMANAGER_HOME = path.join(home, 'manager')
        }
        const folder = path.join(own ? path.join(home, 'manager') : path.join(home, '.climanager'), 'events')
        leaveEvents(folder)
        expect(await start()).toBe(1)
        expect(fs.readdirSync(folder)).toEqual([])
    })
}
