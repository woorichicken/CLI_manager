import { test, expect } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import type { PhoneBotQuestion, PhoneBotTodo } from '../../src/shared/phone'

/**
 * T740 — phone bots (decision 0009 amendment 2026-12-18, the person: 「모바일에서 bot 사용이 어려운데 관련 개선」 ·
 * 「B: 보기+깨우기+답하기」). A real PhoneServer, devices paired in a temp folder:
 *  GET /api/phone/bots/<name>/questions — watch and drive read it, masked; no cookie or a revoked device 401; another
 *  site's page 403; no such bot 404. POST /api/phone/bots/<name>/open — drive only (watch 403), another site 403, no such bot 404, a device
 *  disconnected while the body is on its way opens nothing (401). POST /api/phone/checklist-items/answer — drive only,
 *  a bad body 400, the Mac's refusal (409) passed as it is, the event log's line on the bot's session. Without the Mac's side (an older main), no route.
 */

const QUESTION: PhoneBotQuestion = {
    checklistId: 'c1',
    checklistTitle: 'Release',
    itemId: 'i1',
    n: 2,
    text: 'Pick the colour',
    question: 'Which colour?\nkey: SECRET-1234',
    replies: ['Blue', 'SECRET-red'],
    askedAt: 1,
    askId: 'a1'
}
const TODO: PhoneBotTodo = { checklistId: 'c1', checklistTitle: 'Release SECRET-title', itemId: 'i2', n: 3, text: 'Post with SECRET-post', state: 'waiting', wait: 'SECRET-wait' }

test.describe('T740 phone server: bot routes', () => {
    let server: PhoneServer
    let bare: PhoneServer
    let base = ''
    let bareBase = ''
    let devices: PhoneDevices
    const opens: string[] = []
    const answers: unknown[] = []
    const recorded: Array<[string, string]> = []
    const pairAs = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const post = (at: string, route: string, body: unknown, cookie?: string, origin = at) =>
        fetch(`${at}${route}`, {
            method: 'POST',
            headers: { ...(cookie ? { cookie } : {}), origin, 'content-type': 'application/json' },
            body: typeof body === 'string' ? body : JSON.stringify(body)
        })
    const get = (at: string, route: string, cookie?: string, headers: Record<string, string> = {}) => fetch(`${at}${route}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })
    const errorOf = async (res: Response): Promise<string> => ((await res.json()) as { error: string }).error

    const serverDeps = (data: string, withRoutes: boolean) =>
        ({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined },
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null },
            staticDir: data,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [], sessionFolders: [] }),
            sessionExists: () => false,
            conversation: {},
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }),
            maskLine: (text: string) => text.replace(/SECRET[-\w]*/g, '[REDACTED]'),
            recordPhoneInput: (id: string, detail: string) => recorded.push([id, detail]),
            terminals: {},
            subscribeConversation: () => () => undefined,
            ...(withRoutes
                ? {
                      botQuestions: (name: string) => (name === 'scout' ? [QUESTION] : name === 'quiet' ? [] : null),
                      botUpNext: (name: string) => (name === 'scout' ? [TODO] : name === 'quiet' ? [] : null),
                      openBot: async (name: string) => {
                          if (name !== 'scout') return { refused: { status: 404, code: 'bot_not_found', message: `No bot named ${name}.` } }
                          opens.push(name)
                          return { sessionId: 'bot-session', status: 'resumed' }
                      },
                      answerBotItem: (input: { itemId: string; text: string }) => {
                          if (input.itemId === 'gone') return { refused: { status: 409, code: 'not_needs_you', message: 'Item 3 is not waiting on an answer.' } }
                          answers.push(input)
                          return { status: 'answered', bot: 'scout', n: 2, sessionId: input.text === 'Red' ? null : 'bot-session' }
                      }
                  }
                : {})
        }) as never

    test.beforeAll(async () => {
        const data = fs.mkdtempSync(path.join(os.tmpdir(), 't740-server-'))
        devices = new PhoneDevices(path.join(data, 'devices.json'))
        server = new PhoneServer(serverDeps(data, true))
        base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
        bare = new PhoneServer(serverDeps(data, false))
        bareBase = `http://127.0.0.1:${(await bare.apply({ enabled: true, port: 0 } as never)).port}`
    })
    test.afterAll(() => {
        server.stop()
        bare.stop()
    })

    test('questions: watch and drive read them masked; no cookie, revoked and no such bot are refused', async () => {
        const route = '/api/phone/bots/scout/questions'
        expect((await get(base, route)).status).toBe(401)
        const gone = pairAs('drive', 'Lost phone')
        devices.revoke(gone.id)
        expect((await get(base, route, gone.cookie)).status).toBe(401)

        for (const role of ['watch', 'drive'] as const) {
            const device = pairAs(role, `Reader ${role}`)
            const res = await get(base, route, device.cookie)
            expect(res.status, role).toBe(200)
            const body = (await res.json()) as { questions: PhoneBotQuestion[]; upNext: PhoneBotTodo[] }
            expect(body.questions).toEqual([{ ...QUESTION, question: 'Which colour?\nkey: [REDACTED]', replies: ['Blue', '[REDACTED]'] }])
            expect(body.upNext).toEqual([{ ...TODO, checklistTitle: 'Release [REDACTED]', text: 'Post with [REDACTED]', wait: '[REDACTED]' }])
        }
        const reader = pairAs('watch', 'Reader 2')
        // another site's page cannot read a bot's questions, as with the other phone reads
        expect((await get(base, route, reader.cookie, { origin: 'https://evil.example' })).status).toBe(403)
        expect((await get(base, route, reader.cookie, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
        expect((await get(base, route, reader.cookie, { 'sec-fetch-site': 'same-origin' })).status).toBe(200)
        const quiet = await get(base, '/api/phone/bots/quiet/questions', reader.cookie)
        expect(await quiet.json()).toEqual({ questions: [], upNext: [] })
        const none = await get(base, '/api/phone/bots/nobody/questions', reader.cookie)
        expect(none.status).toBe(404)
        expect(await errorOf(none)).toBe('unknown_bot')
        expect((await get(base, '/api/phone/bots/%E0%A4/questions', reader.cookie)).status).toBe(404)
    })

    test('open: drive only, another site and no such bot refused, a drive device opens the bot once', async () => {
        const route = '/api/phone/bots/scout/open'
        const watch = pairAs('watch', 'Watcher')
        const watchRes = await post(base, route, {}, watch.cookie)
        expect(watchRes.status).toBe(403)
        expect(await errorOf(watchRes)).toBe('view_only')
        expect((await post(base, route, {})).status).toBe(401)
        const gone = pairAs('drive', 'Lost phone 2')
        devices.revoke(gone.id)
        expect((await post(base, route, {}, gone.cookie)).status).toBe(401)

        const drive = pairAs('drive', 'Phone')
        expect((await post(base, route, {}, drive.cookie, 'https://evil.example')).status).toBe(403)
        const unknown = await post(base, '/api/phone/bots/nobody/open', {}, drive.cookie)
        expect(unknown.status).toBe(404)
        expect(await errorOf(unknown)).toBe('bot_not_found')
        expect((await post(base, '/api/phone/bots/%E0%A4/open', {}, drive.cookie)).status).toBe(404)
        // GET opens nothing
        expect((await get(base, route, drive.cookie)).status).toBe(404)
        expect(opens).toEqual([])

        const opened = await post(base, route, {}, drive.cookie)
        expect(opened.status).toBe(200)
        expect(await opened.json()).toEqual({ sessionId: 'bot-session', status: 'resumed' })
        expect(opens).toEqual(['scout'])
        expect(recorded).toContainEqual(['bot-session', 'opened the bot scout'])
    })

    test('answer: drive only, a bad body 400, the Mac refusal passed through, a drive device answers', async () => {
        const route = '/api/phone/checklist-items/answer'
        const good = { checklistId: 'c1', itemId: 'i1', askId: 'a1', text: 'Blue' }
        const watch = pairAs('watch', 'Watcher 2')
        const watchRes = await post(base, route, good, watch.cookie)
        expect(watchRes.status).toBe(403)
        expect(await errorOf(watchRes)).toBe('view_only')
        expect((await post(base, route, good)).status).toBe(401)

        const drive = pairAs('drive', 'Phone 2')
        expect((await post(base, route, good, drive.cookie, 'https://evil.example')).status).toBe(403)
        for (const body of [{}, { ...good, checklistId: '' }, { ...good, itemId: 7 }, { ...good, text: 5 }, { ...good, askId: '' }, { ...good, askId: 3 }, 'not json']) {
            const bad = await post(base, route, body, drive.cookie)
            expect(bad.status, JSON.stringify(body)).toBe(400)
            expect(await errorOf(bad)).toBe('bad_request')
        }
        const refused = await post(base, route, { ...good, itemId: 'gone' }, drive.cookie)
        expect(refused.status).toBe(409)
        expect(await refused.json()).toEqual({ error: 'not_needs_you', message: 'Item 3 is not waiting on an answer.' })
        expect(answers).toEqual([])

        const answered = await post(base, route, good, drive.cookie)
        expect(answered.status).toBe(200)
        expect(await answered.json()).toEqual({ status: 'answered' })
        const noAsk = await post(base, route, { checklistId: 'c1', itemId: 'i1', text: 'Red' }, drive.cookie)
        expect(noAsk.status).toBe(200)
        expect(await noAsk.json()).toEqual({ status: 'answered' })
        expect(answers).toEqual([good, { checklistId: 'c1', itemId: 'i1', text: 'Red' }])
        // the event log's line goes to the bot's session; with none, nothing is recorded against a session
        expect(recorded.filter(([, detail]) => detail.startsWith('answered'))).toEqual([['bot-session', "answered scout's question (item #2)"]])
    })

    test('a device disconnected while its body is on its way opens and answers nothing (401)', async () => {
        const port = Number(new URL(base).port)
        const send = (route: string, payload: object): Promise<number> => {
            const device = pairAs('drive', `Slow ${route}`)
            const body = JSON.stringify({ ...payload, pad: 'x'.repeat(64) })
            return new Promise((resolve, reject) => {
                const req = http.request(
                    { host: '127.0.0.1', port, path: route, method: 'POST', headers: { cookie: device.cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), origin: base } },
                    (res) => {
                        res.resume()
                        res.on('end', () => resolve(res.statusCode ?? 0))
                    }
                )
                req.on('error', reject)
                const half = Math.floor(body.length / 2)
                req.write(body.slice(0, half))
                setTimeout(() => {
                    devices.revoke(device.id)
                    setTimeout(() => req.end(body.slice(half)), 100)
                }, 200)
            })
        }
        const opensBefore = opens.length
        const answersBefore = answers.length
        expect(await send('/api/phone/bots/scout/open', {})).toBe(401)
        expect(await send('/api/phone/checklist-items/answer', { checklistId: 'c1', itemId: 'i1', text: 'Blue' })).toBe(401)
        expect(opens.length).toBe(opensBefore)
        expect(answers.length).toBe(answersBefore)
    })

    test('an older main without the Mac side: no route', async () => {
        const drive = pairAs('drive', 'Phone 3')
        expect((await get(bareBase, '/api/phone/bots/scout/questions', drive.cookie)).status).toBe(404)
        expect((await post(bareBase, '/api/phone/bots/scout/open', {}, drive.cookie)).status).toBe(404)
        expect((await post(bareBase, '/api/phone/checklist-items/answer', { checklistId: 'c1', itemId: 'i1', text: 'x' }, drive.cookie)).status).toBe(404)
    })
})
