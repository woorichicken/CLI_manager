import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { cronAbout } from '../../src/main/cronAbout'
import { CronStore } from '../../src/main/CronStore'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { parseRemoteBotCrons } from '../../src/main/RemoteBots'
import { readOwnerCron, SharedCrons } from '../../src/main/SharedCrons'
import { cronRev } from '../../src/main/sharedWorkRows'
import { changedCronWords, type CronJob } from '../../src/shared/autocron'
import { CRON_SUMMARY_MAX } from '../../src/shared/cronSummary'
import { readSharedItem } from '../../src/shared/sharedWork'
import { climCronNew, cronForAgent } from '../../src/renderer/src/utils/cronForAgent'
import { sandbox } from './fixtures/fake-ssh-host'
import { owner } from './fixtures/owner-mac'

/** T2253 — the one line that says what an Autocron job does: written, or the start of its prompt. Electron-less. */

const about = (job: Partial<CronJob>): string | undefined => cronAbout({ mode: 'new', agent: 'claude', prompt: '', ...job }).about
const memory = () => {
    const kept = new Map<string, unknown>()
    return { get: (key: string) => kept.get(key), set: (key: string, value: unknown) => void kept.set(key, value), delete: (key: string) => void kept.delete(key) }
}

test('T2253 a written summary wins; else the first sentence of the prompt; a script without one says nothing', () => {
    expect(about({ summary: 'Mail the plan', prompt: 'Read the list. Then mail it.' })).toBe('Mail the plan')
    expect(about({ prompt: '\n\n  Read the list of orders. Then mail it.\nMore.' })).toBe('Read the list of orders.')
    expect(about({ prompt: '# 아침 회차를 시작해 주세요. 끝나면 알려 주세요.' })).toBe('아침 회차를 시작해 주세요.')
    expect(about({ prompt: '1. Check v1.73.0 of the app, e.g. its size\n2. Mail it' })).toBe('Check v1.73.0 of the app, e.g.')
    expect(about({ prompt: '/content-plan work next' })).toBe('/content-plan work next')
    expect(about({ prompt: '가'.repeat(400) })).toBe(`${'가'.repeat(CRON_SUMMARY_MAX - 1)}…`)
    expect(about({ agent: 'node /opt/inbox.mjs', prompt: 'check' })).toBeUndefined()
    expect(about({ agent: 'node /opt/inbox.mjs', prompt: 'check', summary: 'Hands out the inbox' })).toBe('Hands out the inbox')
    expect(about({ mode: 'bot', task: 'tidy' })).toBe("Tidies the bot's memory")
    expect(about({ prompt: '   ' })).toBeUndefined()
})

test('T2253 a secret or the account folder in the prompt is not in the line', () => {
    const key = ['sk', 'ant', 'api03', 'Zx9'.repeat(12)].join('-')
    const shown = about({ prompt: `Use ANTHROPIC_API_KEY=${key} for ${process.env.HOME ?? '/home/x'}/shop and post` })!
    expect(shown).not.toContain(key.slice(0, 20))
    expect(shown).not.toContain(`${process.env.HOME ?? '/home/x'}/`)
    expect(about({ summary: `token=${key}` })).not.toContain(key.slice(0, 20))
})

test('T2253 kept on one line, unchanged when not sent, taken off with null, refused when too long', () => {
    const store = new CronStore(memory() as never)
    const made = store.create({ name: 'a', schedule: '0 8 * * *', agent: 'claude', cwd: '/x', prompt: 'go', summary: '  Two\n lines ' }, 'app')
    if (!made.ok) throw new Error(made.message)
    expect(made.job.summary).toBe('Two lines')
    const renamed = store.update(made.job.id, { name: 'b' })
    expect(renamed).toMatchObject({ ok: true, job: { summary: 'Two lines' } })
    expect(store.update(made.job.id, { summary: 'x'.repeat(CRON_SUMMARY_MAX + 1) })).toMatchObject({ ok: false, message: expect.stringContaining('summary') })
    expect(store.update(made.job.id, { summary: 7 })).toMatchObject({ ok: false })
    const off = store.update(made.job.id, { summary: null })
    if (!off.ok || !renamed.ok) throw new Error('not saved')
    expect(off.job).not.toHaveProperty('summary')
    expect(cronRev(off.job), 'an app that does not know it makes the same digest').toBe(cronRev(renamed.job))
    expect(changedCronWords(renamed.job, off.job)).toBe('its summary was changed')
})

test('T2253 another Mac keeps it; one whose app would drop it is not sent it', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const mini = await owner(box, {})
    let older = false
    let justReplaced = false
    const posts: string[] = []
    const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
    const calls = new OwnerCalls({
        hostOf: () => ({ host: { target: 'mini', hostId: 'h-mini', name: 'Mini' }, reachable: true, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
        call: async (host, request) => {
            if (request.method === 'POST') posts.push(request.path)
            // an app from before the field reads only the ones it knows
            const { summary, summarySeen, ...known } = JSON.parse(request.body?.toString('utf8') ?? '{}') as Record<string, unknown>
            const body = (older || justReplaced) && request.body ? { body: Buffer.from(JSON.stringify(known)) } : {}
            const answer = await api.forward(host.target, host.name, { ...request, ...body, contentType: 'application/json', client: 'shared' })
            if ((older || justReplaced) && request.method === 'POST') {
                const { cron, ...rest } = JSON.parse(answer.body.toString('utf8')) as { cron?: Record<string, unknown> }
                return { ...answer, body: Buffer.from(JSON.stringify({ ...rest, ...(cron ? { cron: { ...cron, about: undefined } } : {}) })) }
            }
            if (!older || !request.path.startsWith('/v1/health')) return answer
            const health = JSON.parse(answer.body.toString('utf8')) as { features: string[] }
            return { ...answer, body: Buffer.from(JSON.stringify({ ...health, features: health.features.filter((name) => name !== 'cron-summary') })) }
        }
    })
    const shared = new SharedCrons({ ask: (mac, request) => calls.ask(mac, request), read: (mac, route) => calls.read(mac, route), nameOf: () => 'Mini', show: async () => true })
    try {
        const job = { name: 'plan', schedule: '0 8 * * *', agent: 'claude', cwd: box.home, prompt: 'Read the list of orders. Mail it.' }
        const made = await shared.save('m', null, { ...job, summary: 'Mail the plan' }, undefined)
        if (!made.ok) throw new Error(made.message)
        expect(made.value.cron).toMatchObject({ summary: 'Mail the plan', about: 'Mail the plan' })
        expect(mini.crons.list()[0]).toMatchObject({ summary: 'Mail the plan' })
        expect(mini.crons.list()[0], 'the line itself is not kept').not.toHaveProperty('about')
        const id = made.value.cron.id
        const first = await shared.save('m', id, { summary: 'Written first', summarySeen: 'Mail the plan' }, made.value.rev)
        if (!first.ok) throw new Error(first.message)
        expect(first.value.rev, 'the digest cannot tell').toBe(made.value.rev)
        expect(await shared.save('m', id, { summary: 'Written second', summarySeen: 'Mail the plan' }, made.value.rev)).toMatchObject({ ok: false, changed: true })
        expect(mini.crons.list()[0].summary).toBe('Written first')
        expect(await shared.save('m', id, { summary: null, summarySeen: 'Written first' }, made.value.rev)).toMatchObject({ ok: true })
        expect(await shared.save('m', id, { summary: 'Written again', summarySeen: null }, made.value.rev)).toMatchObject({ ok: true })
        expect(mini.crons.list()[0]).not.toHaveProperty('summarySeen')
        older = true
        posts.length = 0
        expect(await shared.save('m', made.value.cron.id, { summary: 'Other' }, made.value.rev)).toMatchObject({ ok: false, message: expect.stringMatching(/^Mini runs an older CLI Manager.*summary.*Nothing was saved/) })
        expect(posts).toEqual([])
        expect(await shared.save('m', id, { summary: null }, made.value.rev), 'taking it off would be dropped too').toMatchObject({ ok: false, message: expect.stringMatching(/Nothing was saved.*without changing «Summary»/) })
        expect(posts).toEqual([])
        expect(await shared.save('m', id, { name: 'plan 2' }, made.value.rev)).toMatchObject({ ok: true })
        expect(mini.crons.list()[0]).toMatchObject({ name: 'plan 2', summary: 'Written again' })
        posts.length = 0
        const same = await shared.save('m', id, { name: 'plan 3', summary: 'As seen', summarySeen: 'As seen' }, undefined)
        expect(same, 'put back to what was seen is not what it has now').toMatchObject({ ok: false, message: expect.stringMatching(/Nothing was saved/) })
        expect(posts).toEqual([])
        expect(await shared.save('m', null, { ...job, name: 'another', summary: 'Mail' }, undefined)).toMatchObject({ ok: false, message: expect.stringMatching(/older CLI Manager/) })
        older = false
        expect(await shared.save('m', id, { summary: null }, undefined)).toMatchObject({ ok: true, value: { cron: { about: 'Read the list of orders.' } } })

        justReplaced = true
        const dropped = { ok: false, unknown: true, message: 'Mini saved the job but left its summary as it was: its app is older. Update it, then save again.' }
        expect(await shared.save('m', id, { name: 'plan 4', summary: 'Mail the plan', summarySeen: null }, undefined), 'an older app answered the save').toEqual(dropped)
        expect(mini.crons.list()[0]).toMatchObject({ name: 'plan 4' })
        expect(await shared.save('m', null, { ...job, name: 'new one', summary: 'Mail the plan' }, undefined)).toEqual(dropped)
        expect(await shared.save('m', id, { name: 'plan 5', summary: null, summarySeen: null }, undefined), 'none was there').toMatchObject({ ok: true })
        justReplaced = false
        expect(await shared.save('m', id, { summary: 'A', summarySeen: null }, undefined)).toMatchObject({ ok: true })
        justReplaced = true
        expect(await shared.save('m', id, { name: 'plan 6', summary: 'B', summarySeen: 'A' }, undefined), 'A is still there').toEqual(dropped)
        expect(await shared.save('m', id, { name: 'plan 7', summary: null, summarySeen: 'A' }, undefined), 'not taken off').toEqual(dropped)
        expect(mini.crons.list()[0]).toMatchObject({ name: 'plan 7', summary: 'A' })
        justReplaced = false
        expect(await shared.save('m', id, { summary: null, summarySeen: 'A' }, undefined)).toMatchObject({ ok: true })
    } finally {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    }
})

test('T2253 jobs of an older app still get a line, made here from the prompt', () => {
    const row = { kind: 'cron', id: 'c', rev: '0123456789abcdef', name: 'n', schedule: '0 8 * * *', mode: 'new', runs: 'claude', prompt: 'Read the list of orders. Mail it.' }
    expect(readSharedItem(row)).toMatchObject({ about: 'Read the list of orders.' })
    expect(readSharedItem({ ...row, about: 'Mail the plan' })).toMatchObject({ about: 'Mail the plan' })
    expect(readSharedItem({ ...row, about: 'Mail the plan', summarized: true })).toMatchObject({ summarized: true })
    expect(readSharedItem({ ...row, runs: 'sh inbox.sh' })).not.toHaveProperty('about')
    const job = { id: 'c', name: 'n', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', prompt: 'Read the list of orders. Mail it.', nextRunAt: null, createdBy: 'app', lastRun: null }
    expect(parseRemoteBotCrons({ crons: [job, { ...job, id: 'd', summary: 'Mail the plan' }] }, 'event').map((cron) => [cron.summary, cron.about])).toEqual([[undefined, 'Read the list of orders.'], ['Mail the plan', 'Mail the plan']])
})

test('T2253 the line of another Mac is the one it made: that Mac knows its own folders', () => {
    const job = {
        id: 'c', name: 'n', enabled: true, schedule: '0 8 * * *', mode: 'bot', bot: 'event', agent: undefined, prompt: 'Post what is in /Volumes/Data/accounts/kim/shop today.',
        about: 'Post what is in ~/shop today.', missed: { policy: 'skip', withinMinutes: 60 }, nextRunAt: null, createdBy: 'app', lastRun: null
    }
    expect(parseRemoteBotCrons({ crons: [job] }, 'event')[0].about).toBe('Post what is in ~/shop today.')
    expect(readOwnerCron(job)?.about).toBe('Post what is in ~/shop today.')
    for (const odd of [7, null, '', ' ']) expect(readOwnerCron({ ...job, about: odd })?.about).toBe(job.prompt)
    expect(readOwnerCron({ ...job, about: `a\n${'b'.repeat(900)}` })?.about).toHaveLength(CRON_SUMMARY_MAX)
})

test('T2253 «Copy for agent» does not lose it: clim has no option for it yet', () => {
    const input = { name: 'plan', schedule: '0 8 * * *', mode: 'new', agent: 'claude', cwd: '/x', prompt: 'go' }
    expect(climCronNew(input)).toContain('clim cron new plan')
    expect(climCronNew({ ...input, summary: 'Mail the plan' })).toBeNull()
    expect(cronForAgent({ ...input, summary: 'Mail the plan' })).toContain('"summary":"Mail the plan"')
})
