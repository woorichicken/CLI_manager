import { test, expect } from '@playwright/test'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { line, slowHost } from './fixtures/slow-host'

/**
 * T2244 — after a host restarted, copies of its conversations stood still while the same bytes came again and again
 * (2027-01-01: 12 MB a second for two hours). Real RemoteTranscripts and the scripts it sends, a fake ssh. Electron-less.
 */

const MB = 1024 * 1024
/** Requests' own words, and the ends that are compared: what may come beside a file's new bytes. */
const OVERHEAD = 64 * 1024
const OTHER = 'a50b5e3c-7000-4000-8000-0000000000ff'

function setup(count: number, bytesEach: number, python = true) {
    const host = slowHost(count, bytesEach, true)
    const blocked = join(host.box.bin, 'python3')
    const answers = (withPython: boolean): void => {
        if (withPython) rmSync(blocked, { force: true })
        else writeFileSync(blocked, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    }
    answers(python)
    host.speed({ bytesPerSecond: 500 * MB })
    const seen: (string | null)[] = []
    const connected = { now: host.sessions() }
    const open = (): RemoteTranscripts => {
        const remote = host.start(undefined, () => connected.now, (sessionId, conversation) => {
            seen.push(conversation && conversation.id)
            remote.remember(sessionId, conversation)
        })
        return remote
    }
    const entry = (n: number): string => join(host.registry, `${1000 + n}.json`)
    let replaced = 0
    return {
        ...host, answers, seen, connected, open,
        /** Another file in its place. The one before stays beside it: Linux gives a deleted file's inode to the next. */
        replace: (text: string): void => {
            renameSync(host.transcript(0), join(host.box.root, `replaced-${replaced++}`))
            writeFileSync(host.transcript(0), text)
        },
        runs: (n: number, id: string): void => writeFileSync(entry(n), JSON.stringify({ sessionId: id, entrypoint: 'cli' })),
        runsNothing: (n: number): void => rmSync(entry(n)),
        text: (remote: RemoteTranscripts, n: number): string => readFileSync(remote.copyPath(host.ids[n]), 'utf8'),
        size: (n: number): number => readFileSync(host.transcript(n)).length,
        files: (): string[] => readdirSync(join(host.box.root, 'copies'))
    }
}

async function ticks(remote: RemoteTranscripts, done: () => boolean, most = 15): Promise<boolean> {
    for (let n = 0; n < most && !done(); n++) await remote.tick()
    return done()
}

test('T2244 a copy the plain shell began is gone on with by python, and the other way round: one answer is left unused, the rest comes once', async () => {
    const host = setup(1, 6 * MB, false)
    const remote = host.open()
    try {
        await remote.tick()
        const begun = host.copied(remote)
        expect(begun).toBeGreaterThan(0)
        expect(begun).toBeLessThan(host.size(0))
        host.answers(true)
        expect(await ticks(remote, () => host.same(remote, 0)), 'python after the shell').toBe(true)
        expect(host.receivedBytes() - host.size(0)).toBeLessThan(2 * MB + OVERHEAD)
        const before = host.receivedBytes()

        host.answers(false)
        appendFileSync(host.transcript(0), line(0, 9_001, 300))
        expect(await ticks(remote, () => host.same(remote, 0), 2), 'the shell after python').toBe(true)
        host.answers(true)
        appendFileSync(host.transcript(0), line(0, 9_002, 300))
        expect(await ticks(remote, () => host.same(remote, 0), 2), 'python again').toBe(true)
        expect(host.receivedBytes() - before).toBeLessThan(OVERHEAD)
    } finally {
        await host.remove()
    }
})

for (const order of [[false, true], [true, false], [true, false, true], [false, true, false, true]]) {
    const names = order.map((python) => python ? 'python' : 'shell').join(' → ')
    test(`T2244 a file replaced by a longer one whenever the other side answers is never mixed with the one before (${names})`, async () => {
        const host = setup(1, 3 * MB, order[0])
        const remote = host.open()
        const files = [readFileSync(host.transcript(0), 'utf8')]
        try {
            await remote.tick()
            for (const [n, python] of order.slice(1).entries()) {
                files.push(Array.from({ length: 500 + n * 200 }, (_, i) => line(7 + n, i + 3 + n, 8192)).join(''))
                host.replace(files[files.length - 1])
                host.answers(python)
                for (let request = 0; request < 3; request++) {
                    await remote.tick()
                    const text = host.text(remote, 0)
                    expect(files.some((file) => file.startsWith(text)), `file ${n + 1}, request ${request}`).toBe(true)
                }
            }
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        } finally {
            await host.remove()
        }
    })
}

test('T2244 shell and python taking turns at every request: no two answers in a row are left unused', async () => {
    const host = setup(1, 12 * MB)
    const remote = host.open()
    try {
        let unused = 0
        for (let n = 0; n < 20 && !host.same(remote, 0); n++) {
            const before = host.copied(remote)
            host.answers(n % 2 === 0)
            await remote.tick()
            unused = host.copied(remote) > before ? 0 : unused + 1
            expect(unused, `request ${n}`).toBeLessThan(2)
        }
        expect(host.same(remote, 0)).toBe(true)
    } finally {
        await host.remove()
    }
})

test('T2244 shell and python taking turns with nothing new to say: nothing is sent twice, and a new session comes at once', async () => {
    const host = setup(65, 16 * 1024)
    const remote = host.open()
    try {
        host.connected.now = host.sessions().slice(0, 64)
        expect(await ticks(remote, () => host.ids.slice(0, 64).every((_, n) => host.same(remote, n)))).toBe(true)
        host.speed({ bytesPerSecond: 200 * 1024 })
        const before = host.receivedBytes()
        for (let n = 0; n < 6; n++) {
            host.answers(n % 2 === 1)
            await remote.tick()
        }
        expect.soft(host.receivedBytes() - before, 'only headers').toBeLessThan(6 * 64 * 120)
        host.connected.now = host.sessions()
        host.answers(true)
        await remote.tick()
        expect(host.same(remote, 64)).toBe(true)
    } finally {
        await host.remove()
    }
})

for (const [what, before] of [['the shell had gone on with it', true], ['the shell had begun anew after an earlier change', false]] as const) {
    test(`T2244 a file replaced between two answers of the shell is copied anew once python is back (${what})`, async () => {
        const host = setup(1, MB / 2)
        const remote = host.open()
        const replace = (seed: number, lines: number): void => host.replace(Array.from({ length: lines }, (_, i) => line(seed, i + seed, 8192)).join(''))
        try {
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            host.answers(false)
            if (before) appendFileSync(host.transcript(0), line(0, 9_001, 300))
            else replace(7, 80)
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            replace(11, 100)
            for (let n = 0; n < 3; n++) await remote.tick()
            host.answers(true)
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        } finally {
            await host.remove()
        }
    })
}

for (const python of [true, false]) for (const [what, more, requests] of [['nothing new in them', 0, 2], ['a long backlog in each, one of them watched', 300 * 1024, 21]] as const) {
    test(`T2244 after this app started anew, all ends are compared even if one request has no room for them (${what}, ${python ? 'python' : 'no python on the host'})`, async () => {
        test.setTimeout(60_000)
        const count = more ? 20 : 80
        const host = setup(count, 16 * 1024, python)
        const first = host.open()
        try {
            expect(await ticks(first, () => host.ids.every((_, n) => host.same(first, n)))).toBe(true)
            if (more) for (const [n] of host.ids.entries()) appendFileSync(host.transcript(n), line(n, 9_001, more))
            host.connected.now = host.sessions(more ? host.ids[count - 1] : undefined)
            const remote = host.open()
            for (const [n, id] of host.ids.entries()) remote.remember(id, host.conversation(n))
            let compared = 0
            for (let request = 1; request <= requests && compared < count; request++) {
                // the least a request is ever given: the host's own script shares it out
                remote['budgets'].set('fakehost', 256 * 1024)
                await remote.tick()
                const now = host.ids.filter((id) => !remote['copies'].get(id)?.end).length
                expect(now, `request ${request}`).toBeGreaterThan(compared)
                compared = now
                if (compared < count) expect(host.ids.filter((id) => remote['copies'].get(id)?.end).some((id) => remote.isCurrent(id)), 'current only when compared').toBe(false)
            }
            expect(compared).toBe(count)
            expect(await ticks(remote, () => host.ids.every((_, n) => host.same(remote, n)), 40)).toBe(true)
        } finally {
            await host.remove()
        }
    })
}

test('T2244 the shell seeing a copy through with nothing new does not make it one the shell went on with', async () => {
    const host = setup(1, MB)
    const { id } = host.conversation(0)
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        const before = host.receivedBytes()
        for (const python of [false, true]) {
            host.runsNothing(0)
            await remote.tick()
            host.runs(0, id)
            host.answers(python)
            await remote.tick()
            expect(host.same(remote, 0)).toBe(true)
        }
        expect(host.receivedBytes() - before).toBeLessThan(OVERHEAD)
    } finally {
        await host.remove()
    }
})

for (const restarted of [false, true]) {
    test(`T2244 a copy the shell mixed is not kept when its file is away for a moment${restarted ? ', after this app started anew' : ''}`, async () => {
        const host = setup(1, MB / 2, false)
        const away = join(host.box.root, 'away.jsonl')
        let remote = host.open()
        try {
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            writeFileSync(away, Array.from({ length: 100 }, (_, i) => line(7, i + 3, 8192)).join(''))
            renameSync(away, host.transcript(0))
            await remote.tick()
            expect(host.same(remote, 0), 'not noticed while only the shell answers').toBe(false)
            if (restarted) {
                remote = host.open()
                remote.remember('s0', host.conversation(0))
                await remote.tick()
            }
            renameSync(host.transcript(0), away)
            await remote.tick()
            renameSync(away, host.transcript(0))
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        } finally {
            await host.remove()
        }
    })
}

test('T2244 a host with only the shell sends nothing twice, so the last of 80 sessions is not starved on a slow line', async () => {
    const host = setup(80, 16 * 1024, false)
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.ids.every((_, n) => host.same(remote, n)))).toBe(true)
        host.speed({ bytesPerSecond: 200 * 1024 })
        await remote.tick()
        await remote.tick()
        const before = host.receivedBytes()
        appendFileSync(host.transcript(79), line(79, 9_001, 300))
        await remote.tick()
        expect(host.same(remote, 79)).toBe(true)
        expect(host.receivedBytes() - before, 'only headers and the new line').toBeLessThan(80 * 120)
    } finally {
        await host.remove()
    }
})

test('T2244 another file with the same end is not taken for the one that was set aside', async () => {
    const host = setup(1, MB / 2)
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        const first = readFileSync(host.transcript(0), 'utf8')
        renameSync(host.transcript(0), join(host.box.root, 'kept-so-its-inode-is-not-used-again'))
        await remote.tick()
        writeFileSync(host.transcript(0), '#'.repeat(first.length - 8192) + first.slice(-8192) + line(0, 9_001, 300))
        expect(await ticks(remote, () => host.same(remote, 0), 4)).toBe(true)
    } finally {
        await host.remove()
    }
})

for (const more of [true, false]) {
    test(`T2244 a copy that is gone from the disk comes anew, with no hole before what is new (${more ? 'new lines' : 'nothing new'})`, async () => {
        const host = setup(1, MB / 2)
        const remote = host.open()
        try {
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            // as when the disk was full: moved aside, and no empty file could be made in its place
            renameSync(remote.copyPath('s0'), `${remote.copyPath('s0')}.aside`)
            if (more) appendFileSync(host.transcript(0), line(0, 9_001, 300))
            expect(await ticks(remote, () => existsSync(remote.copyPath('s0')) && host.same(remote, 0), 4)).toBe(true)
            expect(host.files()).toEqual(['s0.jsonl'])
        } finally {
            await host.remove()
        }
    })
}

test('T2244 a short copy is gone on with too, and a host with only the shell does not write it again and again', async () => {
    const host = setup(1, 1, false)
    writeFileSync(host.transcript(0), line(0, 0, 200))
    const remote = host.open()
    try {
        expect(await ticks(remote, () => existsSync(remote.copyPath('s0')) && host.same(remote, 0))).toBe(true)
        const { ino, mtimeMs } = statSync(remote.copyPath('s0'))
        await remote.tick()
        await remote.tick()
        expect(statSync(remote.copyPath('s0'))).toMatchObject({ ino, mtimeMs })
        appendFileSync(host.transcript(0), line(0, 1, 200))
        await remote.tick()
        expect(host.same(remote, 0)).toBe(true)
    } finally {
        await host.remove()
    }
})

test('T2244 a file replaced while only the shell answered is copied anew once python tells', async () => {
    const host = setup(1, MB / 2)
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        const next = `${host.transcript(0)}.next`
        writeFileSync(next, Array.from({ length: 90 }, (_, i) => line(7, i + 3, 8192)).join(''))
        renameSync(next, host.transcript(0))
        host.answers(false)
        await remote.tick()
        host.answers(true)
        expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
    } finally {
        await host.remove()
    }
})

test('T2244 bytes that do not go on from the copy are not asked for again in the same way: it begins anew', async () => {
    const host = setup(1, MB / 2)
    const ssh = join(host.box.bin, 'ssh')
    const once = join(host.box.root, 'another-version')
    renameSync(ssh, `${ssh}-real`)
    writeFileSync(ssh, `#!/bin/sh
[ -f '${once}' ] || exec '${ssh}-real' "$@"
rm '${once}'
'${ssh}-real' "$@" | sed -E 's/^(@@ s0 claude [^ ]+ [0-9]+ [0-9]+ [0-9]+) [0-9]+$/\\1 abc/'
`, { mode: 0o755 })
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        const copied = host.text(remote, 0)
        const before = host.receivedBytes()
        appendFileSync(host.transcript(0), line(0, 9_001, 300))
        writeFileSync(once, '')
        await remote.tick()
        expect(existsSync(once)).toBe(false)
        expect(host.text(remote, 0), 'not written').toBe(copied)
        await remote.tick()
        expect(host.same(remote, 0)).toBe(true)
        expect(host.receivedBytes() - before, 'from its start').toBeGreaterThan(copied.length)
    } finally {
        await host.remove()
    }
})

test('T2244 four copies the shell began do not keep a fifth, longer one from coming', async () => {
    test.setTimeout(90_000)
    const host = setup(5, 10 * MB, false)
    appendFileSync(host.transcript(4), Array.from({ length: 256 }, (_, i) => line(4, 5_000 + i, 8192)).join(''))
    const remote = host.open()
    try {
        for (let n = 0; n < 4; n++) {
            host.connected.now = host.sessions(host.ids[n]).slice(0, 4)
            await remote.tick()
        }
        for (let n = 0; n < 4; n++) {
            expect(host.text(remote, n).length, `copy ${n} begun`).toBeGreaterThan(0)
            expect(host.same(remote, n), `copy ${n} not whole`).toBe(false)
        }
        host.connected.now = host.sessions()
        host.answers(true)
        expect(await ticks(remote, () => host.same(remote, 4))).toBe(true)
        expect(host.ids.map((_, n) => host.same(remote, n))).toEqual([true, true, true, true, true])
        expect(host.receivedBytes() - host.ids.reduce((sum, _, n) => sum + host.size(n), 0), 'one answer of each at most').toBeLessThan(4 * 4 * MB + OVERHEAD)
    } finally {
        await host.remove()
    }
})

for (const python of [true, false]) {
    const how = python ? 'python' : 'no python on the host'

    test(`T2244 a host that says «none» while it starts: the same conversation ${python ? 'goes on from what was brought' : 'comes anew'} (${how})`, async () => {
        const host = setup(1, 2 * MB, python)
        const { id } = host.conversation(0)
        const remote = host.open()
        try {
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            const before = host.receivedBytes()
            host.runsNothing(0)
            await remote.tick()
            await remote.tick()
            expect(host.seen).toEqual([id, null])
            expect(remote.fileFor(id, 's0'), 'the Chat has none meanwhile').toBeUndefined()
            expect(remote.hasReadableCopy('s0')).toBe(false)
            expect(host.text(remote, 0)).toBe('')

            appendFileSync(host.transcript(0), line(0, 9_001, 300))
            host.runs(0, id)
            await remote.tick()
            expect(host.same(remote, 0)).toBe(true)
            expect(host.seen).toEqual([id, null, id])
            expect(remote.fileFor(id, 's0')).toBe(remote.copyPath('s0'))
            if (python) expect(host.receivedBytes() - before, 'only the end and the new line came').toBeLessThan(OVERHEAD)

            appendFileSync(host.transcript(0), line(0, 9_002, 300))
            await remote.tick()
            expect(host.same(remote, 0), 'and on').toBe(true)
            expect(host.files()).toEqual(['s0.jsonl'])
        } finally {
            await host.remove()
        }
    })

    test(`T2244 a file that is not there for a moment, also after a «none», ${python ? 'is gone on with' : 'comes anew'} (${how})`, async () => {
        const host = setup(1, 2 * MB, python)
        const { id } = host.conversation(0)
        const away = join(host.box.root, 'away.jsonl')
        const remote = host.open()
        try {
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            const before = host.receivedBytes()
            renameSync(host.transcript(0), away)
            await remote.tick()
            expect(host.text(remote, 0), 'empty, as the host says').toBe('')
            expect(host.seen).toEqual([id])
            host.runsNothing(0)
            await remote.tick()
            host.runs(0, id)
            await remote.tick()
            expect(host.text(remote, 0)).toBe('')
            renameSync(away, host.transcript(0))
            await remote.tick()
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            if (python) expect(host.receivedBytes() - before).toBeLessThan(OVERHEAD)
        } finally {
            await host.remove()
        }
    })

    test(`T2244 a file written anew meanwhile is copied from its start, never two in one copy (${how})`, async () => {
        const host = setup(1, MB, python)
        const remote = host.open()
        try {
            for (const lines of [200, 128, 40, 1]) {
                expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
                host.runsNothing(0)
                await remote.tick()
                const anew = Array.from({ length: lines }, (_, i) => line(7, i + lines, 8192)).join('')
                writeFileSync(host.transcript(0), anew)
                host.runs(0, host.conversation(0).id)
                for (let n = 0; n < 8 && !host.same(remote, 0); n++) {
                    await remote.tick()
                    expect(anew.startsWith(host.text(remote, 0)), `${lines} lines`).toBe(true)
                }
            }
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            expect(host.files()).toEqual(['s0.jsonl'])
        } finally {
            await host.remove()
        }
    })

    test(`T2244 another conversation after the «none» holds nothing of the first (${how})`, async () => {
        const host = setup(1, MB / 2, python)
        const { id } = host.conversation(0)
        const second = host.transcript(0).replace(id, OTHER)
        const remote = host.open()
        try {
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            writeFileSync(second, line(8, 0, 200))
            host.runsNothing(0)
            await remote.tick()
            host.runs(0, OTHER)
            await remote.tick()
            expect(host.text(remote, 0)).toBe(readFileSync(second, 'utf8'))
            expect(host.files(), 'the first one is let go').toEqual(['s0.jsonl'])
            host.runs(0, id)
            expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
            expect(host.seen).toEqual([id, null, OTHER, id])
        } finally {
            await host.remove()
        }
    })
}

test('T2244 what waits goes with its session, and with a restart of this app', async () => {
    const host = setup(2, MB / 2)
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.same(remote, 0) && host.same(remote, 1))).toBe(true)
        host.runsNothing(0)
        host.runsNothing(1)
        await remote.tick()
        expect(host.files()).toHaveLength(4)
        remote.forget('s0')
        expect(host.files().filter((name) => name.startsWith('s0'))).toEqual([])
        host.connected.now = []
        const again = host.open()
        again.start()
        again.stop()
        expect(host.files()).toEqual(['s1.jsonl'])
    } finally {
        await host.remove()
    }
})

test('T2244 what waited was deleted from the disk: the conversation comes from its start', async () => {
    const host = setup(1, MB / 2)
    const remote = host.open()
    try {
        expect(await ticks(remote, () => host.same(remote, 0))).toBe(true)
        host.runsNothing(0)
        await remote.tick()
        for (const name of host.files()) rmSync(join(host.box.root, 'copies', name))
        host.runs(0, host.conversation(0).id)
        expect(await ticks(remote, () => existsSync(remote.copyPath('s0')) && host.same(remote, 0))).toBe(true)
    } finally {
        await host.remove()
    }
})

test('T2244 a Codex log the plain shell cannot tell of is gone on with when python answers again', async () => {
    const host = setup(1, 1)
    const { id } = host.conversation(0)
    const folder = join(host.box.home, '.codex/sessions/2027/01/01')
    const log = join(folder, `rollout-2027-01-01T15-02-00-${id}.jsonl`)
    const remote = host.open()
    try {
        host.runsNothing(0)
        mkdirSync(folder, { recursive: true })
        writeFileSync(log, JSON.stringify({ type: 'session_meta', payload: { id, source: 'cli', originator: 'codex-tui' } }) + '\n' + Array.from({ length: 200 }, (_, i) => line(0, i, 8192)).join(''))
        writeFileSync(join(host.box.bin, 'ps'), '#!/bin/sh\ncase "$*" in *args=*) echo "1000 1 1000 1000 codex" ;; *) echo "1000 1" ;; esac\n', { mode: 0o755 })
        writeFileSync(join(host.box.bin, 'lsof'), `#!/bin/sh\nprintf 'p1000\\nf8\\nn${log}\\n'\n`, { mode: 0o755 })
        const whole = (): boolean => existsSync(remote.copyPath('s0')) && host.text(remote, 0) === readFileSync(log, 'utf8')
        expect(await ticks(remote, whole)).toBe(true)
        const before = host.receivedBytes()
        host.answers(false)
        await remote.tick()
        expect(host.seen).toEqual([id, null])
        host.answers(true)
        await remote.tick()
        expect(whole()).toBe(true)
        expect(host.seen).toEqual([id, null, id])
        expect(host.receivedBytes() - before).toBeLessThan(OVERHEAD)
    } finally {
        await host.remove()
    }
})
