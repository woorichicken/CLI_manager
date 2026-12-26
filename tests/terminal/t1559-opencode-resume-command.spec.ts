import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { resumeCommandFor } from '../../src/renderer/src/utils/resumeCommand'
import { closeApp, launchAppWithWorkspaces, waitForBufferText, type LaunchResult } from './helpers'

/**
 * T1559 — the restart command the window works out for an OpenCode session is the one the app types: read from the
 * terminal, and from the arguments the program got.
 */
let result: LaunchResult | null = null
let root: string | null = null

test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    if (root) fs.rmSync(root, { recursive: true, force: true })
    root = null
})

const STORED: Array<[string | undefined, string]> = [
    [undefined, 'opencode'],
    ['opencode -m a/b', 'opencode -m a/b'],
    ['opencode -s ses_old -c --fork -m a/b', 'opencode -m a/b'],
    ['opencode --agent plan --prompt "fix it"', 'opencode --agent plan'],
    ['opencode --prompt "fix it" --agent plan -m a/b', 'opencode --agent plan'],
    ['opencode ~/work -m a/b', 'opencode ~/work -m a/b'],
    ['opencode mini -m a/b', 'opencode mini -m a/b'],
    ['opencode run --prompt "fix"', 'opencode'],
    ['opencode -m "a b" --prompt "fix"', 'opencode'],
    ['opencode; touch ran-words', 'opencode']
]

test('T1559 the restart command the window works out for an OpenCode session is the one typed', async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't1559-')))
    const [home, bin, got] = ['home', 'bin', 'got'].map((name) => path.join(root!, name))
    for (const folder of [home, bin, got]) fs.mkdirSync(folder)
    fs.writeFileSync(path.join(home, '.zshrc'), `export PATH=${JSON.stringify(bin)}:$PATH\n`)
    fs.writeFileSync(path.join(bin, 'opencode'), `#!/bin/sh\nfor last; do :; done\nprintf '%s\\n' "$@" > ${JSON.stringify(got)}/"$last"\n`, { mode: 0o755 })
    const sessions = STORED.map(([cliCommand], n) => ({ id: `t1559-${n}`, name: `OpenCode ${n}`, cliToolName: 'opencode', cliSessionId: `ses_t1559x${n}`, ...(cliCommand ? { cliCommand } : {}) }))
    result = await launchAppWithWorkspaces([{ id: 'w-t1559', name: 'T1559', path: home, sessions }], {
        env: { HOME: home, ZDOTDIR: home, SHELL: '/bin/zsh', PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, XDG_DATA_HOME: path.join(root, 'data') }
    })
    for (const [n, session] of sessions.entries()) {
        const shown = resumeCommandFor(session as never)!
        expect.soft(shown, session.cliCommand).toBe(`${STORED[n][1]} --session ${session.cliSessionId}`)
        const file = path.join(got, session.cliSessionId)
        await expect.poll(() => fs.existsSync(file) && fs.statSync(file).size > 0, { timeout: 30_000 }).toBe(true)
        const args = shown.replace('~', home).split(' ').slice(1)
        expect.soft(fs.readFileSync(file, 'utf8').trimEnd().split('\n'), session.cliCommand).toEqual(args)
        await waitForBufferText(result.page, session.id, `${STORED[n][1]} --session ${session.cliSessionId}`, 10_000)
    }
    expect(fs.existsSync(path.join(home, 'ran-words'))).toBe(false)
})
