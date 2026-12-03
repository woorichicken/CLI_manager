import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, termText, type LaunchResult } from './helpers'

/**
 * T288 — two Control API sends to one session at once. Each send types its text, waits, then presses Enter; they
 * used to interleave (text, text, Enter, Enter) and the shell ran `echo T288_Aecho T288_B` as one line — both
 * answered 200 (qa-1203, report fff10c9f). Typing now waits its turn per terminal.
 */
let ctx: LaunchResult | undefined
const temps: string[] = []

test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

test('two sends at once reach the shell as two commands, in order', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t288-'))
    temps.push(home)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t288', name: 'T288', path: home, sessions: [{ id: 't288-shell', name: 'shell' }] }],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: path.join(home, 'climanager') } }
    )
    const file = path.join(home, 'climanager', 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const d = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    const send = (text: string) =>
        fetch(`${d.url}/v1/sessions/t288-shell/input`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text })
        }).then((res) => res.status)

    // let the shell draw its prompt first
    await expect.poll(() => termText(ctx!.page, 't288-shell'), { timeout: 15_000 }).toMatch(/[%$#] *$/m)
    for (const round of [1, 2]) {
        const statuses = await Promise.all([send(`echo T288_A${round}_DONE`), send(`echo T288_B${round}_DONE`), send(`echo T288_C${round}_DONE`)])
        expect(statuses).toEqual([200, 200, 200])
        await expect.poll(async () => {
            const lines = (await termText(ctx!.page, 't288-shell')).split('\n').map((line) => line.trim())
            return ['A', 'B', 'C'].every((k) => lines.includes(`T288_${k}${round}_DONE`))
        }, { timeout: 15_000 }).toBe(true)
        const text = await termText(ctx!.page, 't288-shell')
        expect(text).not.toMatch(new RegExp(`DONEecho T288_`))
        // in the order the requests were made
        expect(text.lastIndexOf(`\nT288_A${round}_DONE`)).toBeLessThan(text.lastIndexOf(`\nT288_B${round}_DONE`))
        expect(text.lastIndexOf(`\nT288_B${round}_DONE`)).toBeLessThan(text.lastIndexOf(`\nT288_C${round}_DONE`))
    }
})
