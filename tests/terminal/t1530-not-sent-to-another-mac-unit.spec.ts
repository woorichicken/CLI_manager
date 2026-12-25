import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import { ConversationService } from '../../src/main/ConversationService'
import type { HostSessionsHost } from '../../src/main/HostSessions'
import { RemoteBots } from '../../src/main/RemoteBots'
import { RemoteApiError, RemoteControlApi } from '../../src/main/RemoteControlApi'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import type { ChatSendResult } from '../../src/shared/conversation'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T1530 — words for another Mac's bot that never left this Mac come back to the message box, and words that may have
 * arrived do not. The other Mac is a small HTTP server behind the fake ssh, whose words are those OpenSSH 10.5 ends with
 * (no Electron, no real ssh).
 */

const HOST: HostSessionsHost = { target: 'mini', hostId: 'h-mini', name: 'Mini' }
const REFUSED = 'ssh: connect to host jump port 22: Connection refused'
const HOP = 'Connection closed by UNKNOWN port 65535'
const KEPT = 'Stdio forwarding request failed: Session open refused by peer'
const CUT = 'Connection to mini closed by remote host.'
const HUNG_UP = 'Killed by signal 1.'
/** ssh 10.5 through a host on the way at LogLevel VERBOSE, the port on the Mac behind it closed. */
const REFUSED_VERBOSE = [
    'Authenticated to 127.0.0.1 ([127.0.0.1]:57148) using "publickey".',
    'Authenticated to 127.0.0.1 (via proxy) using "publickey".',
    'channel 0: open failed: connect failed: Connection refused',
    'stdio forwarding failed',
    HUNG_UP
].join('\n')
const NO_GREETING = 'kex_exchange_identification: read: Connection reset by peer\nConnection reset by 192.0.2.1 port 22'

test.describe('T1530 what is said of a call to another Mac that did not come back', () => {
    let box: Sandbox
    let server: http.Server | null
    let wakes: number
    let options: ConstructorParameters<typeof RemoteControlApi>[0]
    let api: RemoteControlApi
    let bots: RemoteBots
    let chat: ConversationService

    const file = (name: string): string => path.join(box.root, name)
    const discovery = (): string => path.join(box.home, '.climanager', 'control-api.json')
    const forwards = (): number => fs.readFileSync(file('forwards'), 'utf8').length
    /** From now on a passed-on call ends like this, or only one to that port does: ssh's exit code, and its words. */
    const ends = (code: number, words: string, port = ''): void => {
        fs.writeFileSync(file('words'), `${words}\n`)
        fs.writeFileSync(file('port'), port)
        fs.writeFileSync(file('code'), String(code))
        fs.writeFileSync(file('forwards'), '')
    }

    async function appStarts(): Promise<void> {
        const token = `token-${Math.random().toString(36).slice(2)}-0123456789`
        const made = http.createServer((req, res) => {
            req.resume().on('end', () => {
                const known = req.headers.authorization === `Bearer ${token}`
                if (known && req.url?.endsWith('/wake')) wakes += 1
                const body = req.method === 'GET' ? { bots: [{ name: 'event', sessionId: 's1', preambleOwed: true }] } : { status: 'typed', promptSent: true }
                res.writeHead(known ? 200 : 401, { 'Content-Type': 'application/json' }).end(JSON.stringify(known ? body : { error: { code: 'unauthorized', message: 'x' } }))
            })
        })
        await new Promise<void>((resolve) => made.listen(0, '127.0.0.1', resolve))
        server = made
        fs.mkdirSync(path.dirname(discovery()), { recursive: true })
        fs.writeFileSync(discovery(), JSON.stringify({ url: `http://127.0.0.1:${(made.address() as AddressInfo).port}`, token }))
    }
    /** The app there is started again; the port it had. */
    async function appMoves(): Promise<string> {
        const port = String((server?.address() as AddressInfo).port)
        await appEnds(true)
        await appStarts()
        return port
    }
    /** A forced end leaves the file with the address behind. */
    async function appEnds(forced: boolean): Promise<void> {
        const ending = server
        server = null
        await new Promise((resolve) => ending ? ending.close(resolve) : resolve(null))
        if (!forced) fs.rmSync(discovery())
    }

    async function begin(more: { keptConnection?: boolean } = {}): Promise<void> {
        await end()
        box = sandbox({ tmux: false, apiForward: true, ...more })
        const ssh = path.join(box.bin, 'ssh-ending')
        fs.writeFileSync(file('forwards'), '')
        fs.writeFileSync(ssh, [
            '#!/bin/sh',
            `case "$*" in *"-W "*) printf x >> '${file('forwards')}'; if [ -f '${file('code')}' ]; then case "$*" in *"-W 127.0.0.1:$(cat '${file('port')}')"*) cat '${file('words')}' >&2; sleep 0.1; exit "$(cat '${file('code')}')" ;; esac; fi ;; *) [ -f '${file('no-read')}' ] && exec sleep 30 ;; esac`,
            `exec '${path.join(box.bin, 'ssh')}' "$@"`,
            ''
        ].join('\n'))
        fs.chmodSync(ssh, 0o755)
        wakes = 0
        await appStarts()
        options = { sshBinary: ssh, controlDir: file('control'), thisMac: 'Book', timeoutMs: 15_000, killGraceMs: 300 }
        api = new RemoteControlApi(options)
        bots = new RemoteBots({
            hosts: () => [HOST],
            call: (host, request) => api.forward(host.target, host.name, { method: request.method, path: request.path, body: request.body === undefined ? undefined : Buffer.from(JSON.stringify(request.body)), client: 'bots' }),
            show: async () => true,
            apiOn: () => true
        })
        // the list is what keeps the token, as the sidebar does
        expect((await bots.list())[0].problem).toBeNull()

        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 24 }), hasTerminal: () => true } as never)
        events.emit('created', 's1', 100, 24)
        const rule = '─'.repeat(100)
        events.emit('output', 's1', `\x1b[2J\x1b[H${['⏺ done', '', rule, '❯ ', rule, '  ? for shortcuts'].join('\r\n')}`)
        await mirror.flush('s1')
        chat = new ConversationService({
            session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror,
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: (_id, text) => bots.sendOwed(bots.owedPreamble('mini', 's1')!, 's1', text),
            onChange: () => undefined,
            agentProcess: async () => '4242'
        })
    }
    async function end(): Promise<void> {
        if (!box) return
        if (server) await appEnds(true)
        fs.rmSync(box.root, { recursive: true, force: true })
    }

    const say = (): Promise<ChatSendResult> => chat.send('s1', 'hello')
    const fails = (signal?: AbortSignal): Promise<RemoteApiError> => api.forward('mini', 'Mini', { method: 'POST', path: '/v1/crons', client: 't', signal }).then(() => { throw new Error('it was answered') }, (error: RemoteApiError) => error)

    test.beforeEach(() => begin())
    test.afterEach(end)

    test('the app there is closed: the words come back, whichever connection was used and however the app ended', async () => {
        for (const keptConnection of [true, false]) {
            for (const forced of [true, false]) {
                await begin({ keptConnection })
                await appEnds(forced)
                const which = `kept ${keptConnection}, forced ${forced}`
                expect(await say(), which).toMatchObject({ status: 'rejected', message: expect.stringContaining('Control API') })
                expect(await bots.wake('h-mini', 'event', 'look'), which).toEqual({ ok: false, message: expect.not.stringMatching(/may or may not/) })
                const answer = await bots.answer('h-mini', 'event', 'c1', 'i1', 'yes', null)
                expect([answer.ok, 'unknown' in answer], which).toEqual([false, false])
            }
        }
    })

    test('the app there was started again: it is found at its new address, and gets the words once', async () => {
        for (const keptConnection of [true, false]) {
            await begin({ keptConnection })
            await appEnds(true)
            await appStarts()
            expect(await say()).toEqual({ status: 'sent' })
            expect(wakes).toBe(1)
        }
    })

    test('no answer while the address there is read: nothing was sent, the words come back', async () => {
        await appEnds(true)
        await appStarts()
        api.clear()
        fs.writeFileSync(file('no-read'), '')
        options.timeoutMs = 700
        expect(await say()).toMatchObject({ status: 'rejected', message: 'No answer from Mini in time.' })
        expect((await fails()).mayHaveReached).toBe(false)
        expect([wakes, forwards()]).toEqual([0, 1])
    })

    test('through another host: that host\'s words count, and only from before there was a connection', async () => {
        for (const [words, reached] of [
            [`${REFUSED}\n${HOP}`, false],
            [`ssh: Could not resolve hostname jump: nodename nor servname provided, or not known\n${HOP}`, false],
            [`${NO_GREETING}\n${HOP}`, false],
            [`kex_exchange_identification: Connection closed by remote host\n${HOP}`, false],
            [`someone@jump: Permission denied (publickey).\n${HOP}`, false],
            // two hosts on the way: each adds the line
            [`${REFUSED}\n${HOP}\n${HOP}`, false],
            [HOP, true],
            [`Connection to jump closed by remote host.\n${HOP}`, true],
            [`Load key "/x/id_old": Permission denied\n${HOP}`, true],
            [`Connection reset by 192.0.2.1 port 22\n${HOP}`, true],
            [`${REFUSED}\n${CUT}`, true]
        ] as const) {
            ends(255, words)
            const error = await fails()
            expect([error.code, error.mayHaveReached, forwards()], words).toEqual(['ssh_failed', reached, 1])
        }
        ends(255, `${REFUSED}\n${HOP}`)
        expect((await say()).status).toBe('rejected')
        ends(255, HOP)
        expect(await say()).toEqual({ status: 'sent', notice: expect.stringContaining('may or may not have gone') })
    })

    test('a refused way in and then one that worked: what was sent over that one is not sent again', async () => {
        for (const first of ['channel 0: open failed: connect failed: Connection refused\nstdio forwarding failed', KEPT, REFUSED]) {
            // the way that worked was cut with words, or ended without any
            for (const [code, words] of [[255, `${first}\n${CUT}`], [0, first]] as const) {
                ends(code, words)
                const error = await fails()
                expect([error.code, error.mayHaveReached, forwards()], `${code} ${words}`).toEqual(['ssh_failed', true, 1])
            }
        }
        for (const words of [KEPT, `stdio forwarding failed\n${HOP}`]) {
            // an address is kept again
            fs.rmSync(file('code'), { force: true })
            await bots.list()
            ends(255, words)
            const error = await fails()
            // the address is read again and asked once more
            expect([error.code, error.mayHaveReached, forwards()], words).toEqual(['remote_api_off', false, 2])
            fs.rmSync(file('code'))
            expect((await bots.wake('h-mini', 'event', 'look')).ok).toBe(true)
        }
    })

    test('ssh that tells more of a host on the way: its line after the refusal does not hide it', async () => {
        ends(255, REFUSED_VERBOSE, await appMoves())
        expect(await say()).toEqual({ status: 'sent' })
        expect([wakes, forwards()]).toEqual([1, 2])

        for (const [words, reached] of [
            [`someone@127.0.0.1: Permission denied (publickey).\n${HUNG_UP}`, false],
            [`${REFUSED}\n${HOP}\n${HUNG_UP}`, false],
            [HUNG_UP, true],
            [`${CUT}\n${HUNG_UP}`, true],
            // the way in that worked said so
            [`stdio forwarding failed\nAuthenticated to 127.0.0.1 ([127.0.0.1]:57148) using "publickey".\n${HUNG_UP}`, true],
            // ended from outside
            [`${REFUSED}\nKilled by signal 15.\n${HUNG_UP}`, true]
        ] as const) {
            ends(255, words)
            const error = await fails()
            expect([error.code, error.mayHaveReached, forwards()], words).toEqual(['ssh_failed', reached, 1])
        }
    })

    test('words of ssh that are not known: that call is not made again, and the next one finds the app at its new address', async () => {
        ends(255, 'the port over there is shut, in the words of another version', await appMoves())
        expect(await say()).toEqual({ status: 'sent', notice: expect.stringContaining('may or may not have gone') })
        expect([wakes, forwards()]).toEqual([0, 1])
        expect(await say()).toEqual({ status: 'sent' })
        expect([wakes, forwards()]).toEqual([1, 2])
    })

    test('a caller that leaves: only before the call goes out is it said that nothing was sent', async () => {
        const left = new AbortController()
        const slow = http.createServer(() => left.abort())
        await appEnds(true)
        await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve))
        fs.writeFileSync(discovery(), JSON.stringify({ url: `http://127.0.0.1:${(slow.address() as AddressInfo).port}`, token: 'token-0123456789abcdef' }))
        expect(await fails(left.signal)).toMatchObject({ code: 'aborted', mayHaveReached: true, message: expect.not.stringContaining('nothing was sent') })
        expect(await fails(left.signal)).toMatchObject({ code: 'aborted', mayHaveReached: false, message: expect.stringContaining('nothing was sent') })
        slow.closeAllConnections()
        slow.close()
    })
})
