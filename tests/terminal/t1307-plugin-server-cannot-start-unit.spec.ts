import { spawn } from 'child_process'
import { mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { expect, test } from '@playwright/test'
import { PluginServer, type Spawner } from '../../src/main/plugins/PluginServer'

/** What the app does, with this Node for the app's executable. */
const spawnNode: Spawner = (entry, { cwd, env }) => spawn(process.execPath, [entry], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })

function server(cwd: string, spawner: Spawner = spawnNode) {
    const folder = mkdtempSync(path.join(tmpdir(), 't1307-'))
    const entry = path.join(folder, 'server.js')
    writeFileSync(entry, `
        let rest = ''
        process.stdin.on('data', (chunk) => {
            const lines = (rest + chunk).split('\\n')
            rest = lines.pop()
            for (const line of lines) {
                const { id, method } = JSON.parse(line)
                if (method === 'quit') process.exit(3)
                process.stdout.write(JSON.stringify({ id, result: method }) + '\\n')
            }
        })`)
    const exits: string[] = []
    const made = new PluginServer(entry, cwd || folder, process.env, (why) => exits.push(why), spawner)
    return { made, exits }
}

test('T1307 a server whose process never came up is not running, and says so once', async () => {
    const { made, exits } = server(path.join(tmpdir(), 't1307-a-folder-that-is-gone'))
    made.start()
    const asked = made.call('todos', null, 20_000).then(() => 'answered', (error: Error) => error.message)
    await expect.poll(() => exits.length, { timeout: 3_000 }).toBe(1)
    expect(made.running).toBe(false)
    expect(await asked).toContain('could not start')
    await expect(made.call('todos', null, 1_000)).rejects.toThrow('not running')
    expect(made.log.some((line) => line.includes('ENOENT'))).toBe(true)
})

test('T1307 it can be started again once what kept it down is over', async () => {
    let failing = true
    const { made, exits } = server('', (entry, options) => spawnNode(entry, failing ? { ...options, cwd: '/t1307/gone' } : options))
    made.start()
    await expect.poll(() => exits.length, { timeout: 3_000 }).toBe(1)
    failing = false
    made.start()
    expect(await made.call('todos', null, 5_000)).toBe('todos')
    made.stop(true)
})

test('T1307 a server that ran and ended, and one stopped on purpose, are told as before', async () => {
    const { made, exits } = server('')
    made.start()
    expect(await made.call('hello', null, 5_000)).toBe('hello')
    await expect(made.call('quit', null, 5_000)).rejects.toThrow('exited with code 3')
    expect(exits).toEqual(['exited with code 3'])
    made.start()
    made.stop(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(exits).toEqual(['exited with code 3'])
    expect(made.running).toBe(false)
})
