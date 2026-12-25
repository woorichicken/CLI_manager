import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { RemoteControlApi, type RemoteApiRequest } from '../../src/main/RemoteControlApi'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { owner, type Owner } from './fixtures/owner-mac'

/**
 * T1528 — a call passed on to another Mac (`/v1/hosts/:host/api/…`, MCP `host_api`) whose answer was lost: the caller is
 * told when that Mac may have carried it out. Both Macs are a real ControlApiServer, joined by the fake ssh (no Electron).
 */

const ADVICE = 'The request may have reached it — look before sending it again.'
const JOB = { name: 'Morning', schedule: '0 8 * * *', agent: 'claude', cwd: '/tmp', prompt: 'go' }
const CUT = 'Connection to mini closed by remote host.'
const KEPT = 'Stdio forwarding request failed: Session open refused by peer'
const THEIRS = '{"error":{"code":"theirs","message":"theirs"}}'

interface Answer {
    status: number
    error: { code: string; message: string; mayHaveReached?: boolean; remoteStatus?: number }
}

test.describe('T1528 a passed-on call whose answer was lost', () => {
    let miniBox: Sandbox
    let bookBox: Sandbox
    let mini: Owner
    let book: Owner
    let limits: { timeoutMs: number; maxResponseBytes?: number }

    /** What the next ssh runs do, one line each; past the last they work. */
    const next = (...steps: string[]): void => fs.writeFileSync(path.join(miniBox.root, 'steps'), steps.map((step) => `${step}\n`).join(''))
    /** The same after a call that ended in ssh_failed, which forgets the address: it is read first, so the next run is the call. */
    const nextCall = async (...steps: string[]): Promise<void> => {
        next()
        expect((await call('GET', '/v1/crons')).status).toBe(200)
        next(...steps)
    }

    test.beforeEach(async () => {
        miniBox = sandbox({ tmux: false, apiForward: true })
        bookBox = sandbox({ tmux: false })
        const works = path.join(miniBox.bin, 'ssh')
        const ssh = path.join(miniBox.bin, 'ssh-steps')
        const steps = path.join(miniBox.root, 'steps')
        next()
        fs.writeFileSync(ssh, [
            '#!/bin/sh',
            `step=$(head -n 1 '${steps}'); tail -n +2 '${steps}' > '${steps}.rest'; mv '${steps}.rest' '${steps}'`,
            `body='${THEIRS}'`,
            'case "$step" in',
            `  "done, then cut") '${works}' "$@" > /dev/null; echo '${CUT}' >&2; exit 255 ;;`,
            '  "says "*) echo "${step#says }" >&2; sleep 0.1; exit 255 ;;',
            '  "hop says "*) echo "${step#hop says }" >&2; echo "Connection closed by UNKNOWN port 65535" >&2; sleep 0.1; exit 255 ;;',
            '  "gate") echo "climanager: this Mac is not in the group" >&2; sleep 0.1; exit 77 ;;',
            '  "answers "*) printf "HTTP/1.1 %s Said\\r\\nContent-Type: application/json\\r\\nContent-Length: ${#body}\\r\\nConnection: close\\r\\n\\r\\n%s" "${step#answers }" "$body" ;;',
            '  "silent") exec sleep 30 ;;',
            `  *) exec '${works}' "$@" ;;`,
            'esac',
            ''
        ].join('\n'))
        fs.chmodSync(ssh, 0o755)
        limits = { timeoutMs: 20_000 }
        const options = { sshBinary: ssh, controlDir: path.join(miniBox.root, 'control'), thisMac: 'Book', killGraceMs: 300 }
        const api = new RemoteControlApi(Object.defineProperties(options, {
            timeoutMs: { get: () => limits.timeoutMs },
            maxResponseBytes: { get: () => limits.maxResponseBytes }
        }))
        mini = await owner(miniBox)
        book = await owner(bookBox, {
            remoteHosts: () => [{ id: 'h-mini', name: 'Mini', target: 'mini', enabled: true, createdAt: 1 }],
            remoteApi: (destination: string, label: string, request: RemoteApiRequest) => api.forward(destination, label, request)
        })
        expect((await call('GET', '/v1/crons')).status).toBe(200)
    })
    test.afterEach(async () => {
        await book.stop()
        await mini.stop()
        for (const box of [miniBox, bookBox]) fs.rmSync(box.root, { recursive: true, force: true })
    })

    async function ask(route: string, method: string, body?: unknown): Promise<Response> {
        const { url, token } = JSON.parse(fs.readFileSync(path.join(bookBox.home, '.climanager', 'control-api.json'), 'utf8')) as { url: string; token: string }
        return fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    }
    async function call(method: string, route: string, body?: unknown): Promise<Answer> {
        const answer = await ask(`/v1/hosts/Mini/api${route}`, method, body)
        return { status: answer.status, error: ((await answer.json()) as Partial<Answer>).error! }
    }
    async function mcp(args: Record<string, unknown>): Promise<string> {
        const answer = await ask('/mcp', 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'host_api', arguments: { host: 'Mini', ...args } } })
        const { result } = (await answer.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } }
        expect(result.isError).toBe(true)
        return result.content[0].text
    }

    test('carried out there and then cut: the caller is told to look first', async () => {
        next('done, then cut')
        expect(await call('POST', '/v1/crons', JOB)).toEqual({
            status: 502, error: { code: 'ssh_failed', message: `Could not reach Mini: ${CUT} ${ADVICE}`, mayHaveReached: true }
        })
        const [made] = mini.crons.list()
        expect(made.name).toBe('Morning')

        await nextCall('done, then cut')
        expect((await call('DELETE', `/v1/crons/${made.id}`)).error).toMatchObject({ code: 'ssh_failed', mayHaveReached: true })
        expect(mini.crons.list()).toEqual([])
    })

    test('cut before the request was all out, for every method that changes something', async () => {
        for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
            await nextCall('says Connection reset by 192.0.2.1 port 22')
            expect(await call(method, '/v1/crons', { ...JOB, prompt: 'x'.repeat(400_000) }), method).toEqual({
                status: 502, error: { code: 'ssh_failed', message: `Could not reach Mini: Connection reset by 192.0.2.1 port 22. ${ADVICE}`, mayHaveReached: true }
            })
        }
    })

    test('no answer in time, one too long to pass on, and a redirect say the same', async () => {
        limits = { timeoutMs: 700 }
        next('silent')
        expect(await call('POST', '/v1/crons', JOB)).toEqual({ status: 504, error: { code: 'remote_timeout', message: `No answer from Mini in time. ${ADVICE}`, mayHaveReached: true } })

        limits = { timeoutMs: 20_000, maxResponseBytes: 20 }
        expect((await call('POST', '/v1/crons', JOB)).error).toMatchObject({ code: 'remote_too_large', mayHaveReached: true })
        expect(mini.crons.list()).toHaveLength(1)

        limits = { timeoutMs: 20_000 }
        next('answers 307')
        expect((await call('POST', '/v1/crons', JOB)).error).toMatchObject({ code: 'remote_redirect', remoteStatus: 307, mayHaveReached: true })
    })

    test('a read can be sent again: nothing is added', async () => {
        next('done, then cut')
        expect(await call('GET', '/v1/crons')).toEqual({ status: 502, error: { code: 'ssh_failed', message: `Could not reach Mini: ${CUT}` } })
        await nextCall('silent')
        limits = { timeoutMs: 700 }
        expect(await call('GET', '/v1/crons')).toEqual({ status: 504, error: { code: 'remote_timeout', message: 'No answer from Mini in time.' } })
    })

    test('nothing was sent: nothing is added', async () => {
        for (const step of ['says ssh: connect to host mini port 22: Connection refused', 'says someone@mini: Permission denied (publickey).', 'hop says ssh: connect to host jump port 22: Connection refused', 'gate']) {
            await nextCall(step)
            const { status, error } = await call('POST', '/v1/crons', JOB)
            expect([status, Object.keys(error), error.code], step).toEqual([502, ['code', 'message'], 'ssh_failed'])
            expect(error.message).not.toContain(ADVICE)
        }
        expect((await ask('/v1/hosts/Mini/api/v1/crons', 'HEAD')).status).toBe(400)
        // the app there is closed: over the connection that is kept open ssh says it in other words
        await nextCall(`says ${KEPT}`, 'works', `says ${KEPT}`)
        const closed = await call('POST', '/v1/crons', JOB)
        expect([closed.status, Object.keys(closed.error), closed.error.code]).toEqual([409, ['code', 'message'], 'remote_api_off'])
        expect(mini.crons.list()).toEqual([])
    })

    test('a host on the way that was cut later than that: the caller is told to look first', async () => {
        next('hop says Connection to jump closed by remote host.')
        expect((await call('POST', '/v1/crons', JOB)).error).toMatchObject({ code: 'ssh_failed', mayHaveReached: true })
    })

    test('what that Mac answered itself comes back as it is', async () => {
        expect(await call('DELETE', '/v1/crons/none')).toMatchObject({ status: 404, error: { code: 'cron_not_found' } })
        for (const status of [409, 500, 503]) {
            next(`answers ${status}`)
            expect(await call('POST', '/v1/crons', JOB)).toEqual({ status, error: { code: 'theirs', message: 'theirs' } })
        }
    })

    test('a token read again after a 401: told of the second call, not of the first', async () => {
        next('answers 401', 'works', 'done, then cut')
        expect((await call('POST', '/v1/crons', JOB)).error).toMatchObject({ code: 'ssh_failed', mayHaveReached: true })
        expect(mini.crons.list()).toHaveLength(1)

        await nextCall()
        // no token is kept after a read that failed: the next call begins with one
        for (const [code, ...steps] of [
            ['ssh_failed', 'answers 401', `says ${CUT}`],
            ['remote_token_rejected', 'works', 'answers 401', 'works', 'answers 401']
        ]) {
            next(...steps)
            const { error } = await call('POST', '/v1/crons', JOB)
            expect([Object.keys(error), error.code]).toEqual([['code', 'message'], code])
        }
        limits = { timeoutMs: 700 }
        next('silent')
        expect((await call('POST', '/v1/crons', JOB)).error).toEqual({ code: 'remote_timeout', message: 'No answer from Mini in time.' })
        expect(mini.crons.list()).toHaveLength(1)
    })

    test('MCP host_api says it too, however the method is written', async () => {
        next('done, then cut')
        expect(await mcp({ method: 'post', path: '/v1/crons', body: JOB })).toBe(`ssh_failed: Could not reach Mini: ${CUT} ${ADVICE}`)
        expect(mini.crons.list()).toHaveLength(1)
        for (const method of ['get', undefined]) {
            await nextCall('done, then cut')
            expect(await mcp({ method, path: '/v1/crons' })).toBe(`ssh_failed: Could not reach Mini: ${CUT}`)
        }
    })
})
