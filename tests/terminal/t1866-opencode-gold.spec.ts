import { test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { shQuote } from '../../src/shared/remoteSession'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { live, until, type Gold } from './opencode-gold/live'

test.skip(!process.env.GOLD_OUT, 'Opt in with the OpenCode gold runner')

const places = ['remote', 'elsewhere', 'config', 'home', 'project', 'global'] as const
type Place = typeof places[number]
const name = 'goldreview'
const prefix = 'goldrev'

function prepare(g: Gold, place: Place, host?: Sandbox) {
    // A command expands before it reaches the transcript. Bound clim's two
    // verification waits so its exit status is observed before the process timeout.
    g.env.CLIM_PROMPT_SETTLE_MS = '500'
    g.env.CLIM_SEND_TURN_WAIT_MS = '1500'
    const template = 'Expanded ' + place
    if (place === 'config') {
        const config = JSON.parse(g.env.OPENCODE_CONFIG_CONTENT)
        config.command = { [name]: { template, description: 'Gold command' } }
        g.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
        return
    }
    if (host) {
        // The mock tmux has no title or separate process group. Report its single
        // pane to the real remote transcript probe using this run's PID and database.
        const binary = execFileSync('/usr/bin/which', ['opencode'], { env: g.env, encoding: 'utf8' }).trim()
        const script = (file: string, ...lines: string[]) =>
            writeFileSync(join(host.bin, file), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 })
        script('opencode', 'export SHELL=/bin/zsh HOME=' + shQuote(g.env.HOME), 'exec ' + shQuote(binary) + ' "$@"')
        const pane = 'p=$(cat "$HOME"/.fake-tmux/*/*) || exit 1'
        script('ps', '[ "$1" = -axww ] || exec /bin/ps "$@"', pane, 'echo "$p 1 $p $p opencode --standalone"')
        script('lsof', pane, 'printf "%s\\n" "p$p" fcwd ' + shQuote('n' + g.project) + ' f8 ' + shQuote('n' + g.database))
        renameSync(join(host.bin, 'tmux'), join(host.bin, 'mock-tmux'))
        script('tmux', 'case "$*" in *pane_title*)',
            '  p=$(mock-tmux "$@") || exit 1',
            '  title=$(sqlite3 -readonly ' + shQuote(g.database) + ' "SELECT title FROM session_v2 LIMIT 1") || exit 1',
            '  echo "1 $p OC | $title" ;;',
            '  *) exec mock-tmux "$@" ;;', 'esac')
        g.env.CLIMANAGER_TEST_SSH = join(host.bin, 'ssh')
        g.remote = { host: 'fakehost', cwd: g.project, command: 'opencode --standalone' }
    }
    if (place === 'elsewhere') {
        mkdirSync(join(g.project, 'nested'))
        g.initialCommand = 'cd nested && opencode --standalone'
    }
    const folder = place === 'global' ? join(g.env.XDG_CONFIG_HOME, 'opencode/commands') :
        join(place === 'home' ? g.env.HOME : place === 'elsewhere' ? join(g.project, 'nested') : g.project, '.opencode/command')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, name + '.md'), '---\ndescription: Gold command\n---\n' + template + '\n')
}

for (const place of places) {
    test('T1866 OpenCode command from ' + place, async () => {
        const host = place === 'remote' ? sandbox() : undefined
        try {
            await live('command-' + place, async g => {
                if (place === 'remote' && g.saved().remote?.conversation?.agent !== 'opencode') throw new Error('Remote session not bound')
                if (place === 'elsewhere' && g.session().directory !== join(g.project, 'nested')) throw new Error('Wrong project')
                // Derive the expected user row from OpenCode itself, in this same session.
                await g.key('/' + name + ' ')
                await g.key('\r')
                const native = () => g.rows().find(row => row.type === 'user' && row.text !== 'first-message')?.text
                if (!await until(() => !!native()) || !native()?.includes(place)) throw new Error('Missing native expansion in ' + place)
                const expanded = native()!
                await g.capture('native')
                for (const sender of ['Chat', 'clim']) {
                    for (const word of [name, prefix]) {
                        await until(async () => (await g.output()).session.state === 'idle', 2200)
                        const text = '/' + word
                        const start = g.rows().length
                        // Use the Chat IPC directly so a partial name stays partial and no menu reads the host.
                        const result = sender === 'Chat'
                            ? await g.page.evaluate(async text => {
                                const response = await window.api.sendChatMessage('t1830', text)
                                return response.status === 'rejected' ? response.reason : response.notice ? 'unconfirmed' : response.status
                            }, text)
                            : await g.clim('send', text).then(r => r.ok ? 'ok' : r.timedOut ? 'timeout' : 'exit-' + r.code)
                        const users = () => g.rows().slice(start).filter(row => row.type === 'user')
                        await until(() => !!users().length, 1300)
                        await delay(300)
                        const key = sender + '-' + (word === name ? 'full' : 'prefix')
                        await g.capture(key)
                        const sent = users()
                        const match = sent.length === 1 && sent[0].text === expanded
                        g.score(key, place + ' · ' + sender + ' ' + text, 'Exactly one user row equal to the native expansion',
                            match, 'rows=' + sent.length + ', native=' + match + ', sender=' + result)
                        if (!sent.length) await g.key('\x15', 450)
                    }
                }
            }, g => prepare(g, place, host))
        } finally {
            if (host) rmSync(host.root, { recursive: true, force: true })
        }
    })
}
