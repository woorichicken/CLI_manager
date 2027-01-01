import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ApiInputLog } from '../../src/main/ApiInputLog'
import { ControlApiService } from '../../src/main/ControlApiService'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'

const at = Date.parse('2026-12-30T00:00:00.000Z')
const timestamp = new Date(at + 400).toISOString()
const brief = 'Compare the pictures\n/work/red.png\n/work/파란 사각.jpg\n/work/missing.png'
const claudeFixture = readFileSync(path.join(__dirname, 'fixtures/transcripts/claude/brief-picture.jsonl'), 'utf8')

function inputLog(text: string, sentAt = at) {
    const log = new ApiInputLog(null)
    log.note('work', text, { callerId: 'lead', callerName: 'Lead', client: 'clim' }, sentAt)
    return log
}

test('T2083 Claude attributes the pictured brief when the original image sources and remaining words agree', () => {
    const turns = parseClaudeTranscript(claudeFixture)
    const marked = inputLog(brief).mark('work', turns, undefined, 'claude')
    expect(marked[0]?.via?.from).toBe('Lead')
    expect(marked[0]?.parts.filter(part => part.kind === 'image')).toHaveLength(2)
    expect(marked[0]?.parts.find(part => part.kind === 'text')?.text).toContain('/work/missing.png')
    expect(JSON.stringify(marked)).not.toContain('/work/파란 사각.jpg')
})

test('T2083 nearby pictures with different sources or words keep their author', () => {
    const log = inputLog(brief)
    const exact = parseClaudeTranscript(claudeFixture)[0]
    for (const changed of [
        claudeFixture.replace('/work/red.png', '/other/red.png'),
        claudeFixture.replace('Compare the pictures', 'Archive the pictures'),
        claudeFixture.replace('/work/missing.png', '/work/other.png'),
        claudeFixture.replace('"isMeta": true', '"isMeta": false'),
        claudeFixture.replace('10000000-0000-4000-8000-000000000002", "isMeta"', 'f0000000-0000-4000-8000-000000000002", "isMeta"')
    ]) {
        const nearby = parseClaudeTranscript(changed)[0]
        expect(log.mark('work', [nearby, exact], undefined, 'claude').map(turn => turn.via?.from)).toEqual([undefined, 'Lead'])
    }
    expect(log.mark('work', [exact, { ...exact }], undefined, 'claude').map(turn => turn.via?.from)).toEqual([undefined, undefined])
    expect(inputLog(brief, at + 500).mark('work', [exact], undefined, 'claude')[0].via).toBeUndefined()
})

test('T2083 the same pictures and words sent by the person later stay theirs', () => {
    const [turn] = parseClaudeTranscript(claudeFixture)
    const via = (...recorded: number[]) => inputLog(brief)
        .mark('work', recorded.map(ms => ({ ...turn, ts: new Date(at + ms).toISOString() })), undefined, 'claude').map(marked => marked.via?.from)
    expect(via(400)).toEqual(['Lead'])
    expect(via(2_500)).toEqual([undefined])
    expect(via(300_000)).toEqual([undefined])
    expect(via(400, 300_000)).toEqual(['Lead', undefined])
})

function codexPicture(file: string, original: boolean) {
    const content = original
        ? [{ type: 'local_image', path: file }, { type: 'input_text', text: '[Image #1]' }]
        : [{ type: 'input_text', text: `<image name=[Image #1] path="${file}">` }, { type: 'input_image', image_url: 'data:image/png;base64,AA==' },
            { type: 'input_text', text: '</image>' }, { type: 'input_text', text: '[Image #1]' }]
    return parseCodexTranscript(JSON.stringify({ type: 'response_item', timestamp, payload: { type: 'message', role: 'user', content } }))
}

test('T2083 changing the order of the same Claude photos keeps the turn unmarked', () => {
    const swapped = claudeFixture.replace('/work/red.png]', '/work/swapped.png]')
        .replace('/work/파란 사각.jpg]', '/work/red.png]')
        .replace('/work/swapped.png]', '/work/파란 사각.jpg]')
    const [turn] = parseClaudeTranscript(swapped)
    expect(inputLog(brief).mark('work', [turn], undefined, 'claude')[0].via).toBeUndefined()
})

test('T2083 Codex keeps the recorded text and does not attribute a converted image', () => {
    const log = inputLog('/work/red.png')
    for (const original of [true, false]) {
        const turns = codexPicture('/work/red.png', original)
        expect(turns[0]).toMatchObject({ parts: [{ kind: 'text', text: '[Image #1]' }] })
        expect(turns[0]).not.toHaveProperty('inputImageHashes')
        expect(log.mark('work', turns, undefined, 'codex')[0].via).toBeUndefined()
    }
})

function confirmPicture(agent: string, text: string, visible: string) {
    const service = Object.create(ControlApiService.prototype)
    let typed = visible
    service.deps = { mirror: {
        flush: async () => undefined,
        showsAwaitingInput: () => false,
        screenStatus: () => ({ busy: false })
    } }
    service.frontIsShell = async () => false
    service.promptBox = () => ({ typed, typedRows: typed ? 1 : 0 })
    let retries = 0
    return {
        confirm: () => service.confirmSubmitted('work', text, async () => { retries++; typed = ''; return true }, 0, agent),
        retries: () => retries
    }
}

test('T2083 only Claude treats a photo marker as an unconfirmed pictured send', async () => {
    const claude = confirmPicture('claude', '/work/red.png', '[Image #1]')
    const codex = confirmPicture('codex', '/work/red.png', '[Image #1]')
    expect(await Promise.all([claude.confirm(), codex.confirm()])).toEqual([false, true])
    expect([claude.retries(), codex.retries()]).toEqual([0, 0])
})

for (const { name, words, visible } of [
    { name: 'the words of the brief', words: '[Lead → Build · task t2] Match these pictures', visible: '[Image #1] [Lead → Build · task t2] Match these pictures' },
    { name: 'a folded paste', words: Array.from({ length: 15 }, (_, n) => `Step ${n}`).join('\n'), visible: '[Image #1] [Pasted text #2 +14 lines]' }
]) {
    test(`T2083 Claude presses a lost Enter again with ${name} still in the box with the picture`, async () => {
        const lost = confirmPicture('claude', `${words}\n/work/red.png`, visible)
        expect(await lost.confirm()).toBe(true)
        expect(lost.retries()).toBe(1)
    })
}

test('T2083 a picture pasted just after a brief went in does not make that brief unsent', async () => {
    const sent = confirmPicture('claude', '[Lead → Build · task t2] Match these pictures\n/work/red.png', '[Image #2]')
    expect(await sent.confirm()).toBe(true)
    expect(sent.retries()).toBe(0)
})

for (const [agent, label] of [['claude', '[Image #1]'], ['codex', '[Image #1]']]) {
    test(`T2083 ${agent} retries an ordinary prompt describing a photo label`, async () => {
        const text = `Explain the label ${label} and the inline path /work/red.png.`
        const lost = confirmPicture(agent, text, text)
        expect(await lost.confirm()).toBe(true)
        expect(lost.retries()).toBe(1)
    })
}
