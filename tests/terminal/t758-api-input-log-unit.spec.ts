import { createHash } from 'crypto'
import { readFileSync, writeFileSync } from 'fs'
import { test, expect } from '@playwright/test'
import { ApiInputLog, CLOCK_SKEW_MS, inputHash, MATCH_WINDOW_MS, turnHashCount } from '../../src/main/ApiInputLog'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { shownThreadTurnCount, turnShown, userTurnWords } from '../../src/renderer/src/components/ChatView/chatLib'
import { turnsAfterFork } from '../../src/renderer/src/components/ChatView/threadTurns'
import type { ConversationTurn } from '../../src/shared/conversation'

const base = Date.parse('2026-12-21T07:00:00.123Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const user = (text: string, ts: string): ConversationTurn => ({ role: 'user', ts, parts: [{ kind: 'text', text }] })
const labels = (turns: ConversationTurn[]) => turns.map((turn) => turn.via?.kind ?? '-')

function pair(offset: number) {
    const at = base + offset
    const log = new ApiInputLog(null, () => at - 100)
    log.note('S', 'PING', { client: 'test' })
    const read = (session: string, turns: ConversationTurn[]) => log.mark(session, structuredClone(turns))
    return { log, read, at, ping: user('PING', iso(at)), pong: user('PONG', iso(at)) }
}

function parsedPair(offset: number) {
    const { log, read, at } = pair(offset)
    log.note('T', 'PING')
    const claude = parseClaudeTranscript(JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'PING' } }))
    const codex = parseCodexTranscript(['PONG', 'PING'].map((message, i) => JSON.stringify({
        type: 'event_msg', timestamp: iso(at + i * 500), payload: { type: 'user_message', message, kind: 'plain' }
    })).join('\n'))
    expect(claude.map((turn) => turn.ts)).toEqual([iso(at)])
    expect(codex.map((turn) => turn.ts)).toEqual([iso(at), iso(at + 500)])
    return { read, claude, codex }
}

test.describe('T758 API input attribution for equal-length messages', () => {
    test('cold-api-first', () => {
        const { read, ping, pong } = pair(0)
        expect(labels(read('S', [ping, pong]))).toEqual(['api', '-'])
    })

    test('no-entry', () => {
        const { read, ping, pong } = pair(1)
        read('S', [ping, pong])
        expect(labels(read('T', [pong]))).toEqual(['-'])
    })

    test('warm-human-only', () => {
        const { read, ping, pong } = pair(2)
        read('S', [ping, pong])
        expect(labels(read('S', [pong]))).toEqual(['-'])
    })

    test('warm-human-first', () => {
        const { read, ping, pong } = pair(3)
        read('S', [ping, pong])
        read('S', [pong])
        const marked = read('S', [pong, ping])
        expect(labels(marked)).toEqual(['-', 'api'])
        const mine = marked.filter((turn, i) => turnShown(turn, i, { onlyMine: true, hideAgents: false, hideBySettings: false }))
        expect(mine.map(userTurnWords)).toEqual(['PONG'])
    })

    test('cold-human-first', () => {
        const { read, ping, pong } = pair(10)
        expect(labels(read('S', [pong, ping]))).toEqual(['-', 'api'])
    })

    test('one-ms-apart', () => {
        const { read, at, ping } = pair(20)
        expect(labels(read('S', [user('PONG', iso(at + 1)), ping]))).toEqual(['-', 'api'])
    })

    test('same-ms-other-format', () => {
        const { read, at, ping } = pair(22)
        read('S', [user('PONG', iso(at + 1)), ping])
        const other = iso(at).replace('Z', '+00:00')
        expect(Date.parse(other)).toBe(at)
        expect(labels(read('S', [user('PONG', other), ping]))).toEqual(['-', 'api'])
    })

    test('other-session-prime', () => {
        const { log, read, ping } = pair(30)
        log.note('T', 'unrelated')
        expect(labels(read('T', [ping]))).toEqual(['-'])
    })

    test('other-session-effect', () => {
        const { log, read, ping, pong } = pair(31)
        log.note('T', 'unrelated')
        read('T', [ping])
        expect(labels(read('S', [pong, ping]))).toEqual(['-', 'api'])
    })

    test('claude', () => {
        const { read, claude } = parsedPair(40)
        expect(labels(read('T', claude))).toEqual(['api'])
    })

    test('codex after Claude read the same timestamp', () => {
        const { read, claude, codex } = parsedPair(41)
        read('T', claude)
        expect(labels(read('S', codex))).toEqual(['-', 'api'])
    })

    test('a parent read cannot turn a stopped child prompt into a visible API reply', () => {
        const { log, read, at, ping, pong } = pair(50)
        log.note('parent', 'PING')
        read('parent', [ping])
        const child = read('S', [pong, user('PING', iso(at + 500))])
        expect(shownThreadTurnCount(turnsAfterFork(child, at), true)).toBe(1)
    })

    test('long pastes match on every read without occupying the short message cache', () => {
        const at = base + 60
        const log = new ApiInputLog(null, () => at)
        const prefix = 'line\n'.repeat(1000)
        log.note('S', prefix + 'PING')
        const turns = ['PONG', 'PING'].map((word) => user(prefix + word, iso(at)))
        for (let i = 0; i < 2; i++) {
            const before = turnHashCount()
            expect(labels(log.mark('S', structuredClone(turns)))).toEqual(['-', 'api'])
            expect(turnHashCount() - before).toBe(turns.length)
        }
    })
})

test.describe('T758 W34 tab attribution', () => {
    const tagged = 'W34-L-CL ok만 답해. 한탭:\tA1|B1 여러탭:\t\t\tA3|B3 태그<pasted_content\tid=1> 끝'
    for (const [id, sent, recorded, client] of [
        ['T', 'W34-T-CL ok만. 대상: <a\tb>', 'W34-T-CL ok만. 대상: <ab>', 'clim'],
        ['V', 'W34-V-CL ok만 답해. 여러탭 a\t\t\tb 끝', 'W34-V-CL ok만 답해. 여러탭 ab 끝', 'clim'],
        ['U', 'W34-U-CL ok만. 대상: <a\tb>', 'W34-U-CL ok만. 대상: <ab>', 'w34-direct'],
        ['L', tagged, 'W34-L-CL ok만 답해. 한탭:    A1|B1 여러탭:            A3|B3 태그<\\pasted_content    id=1> 끝', 'clim']
    ]) {
        test('Claude ' + id, () => {
            const log = new ApiInputLog(null, () => base)
            log.note('S', sent, { client })
            const turns = parseClaudeTranscript(JSON.stringify({
                type: 'user', timestamp: iso(base), message: { role: 'user', content: recorded }
            }))
            expect(log.mark('S', turns, undefined, 'claude').map(turn => turn.via)).toEqual([{ kind: 'api', client }])
        })
    }

    test('Claude S multiline four-space expansion still matches the original hash alone', () => {
        const sent = 'W34-S-CL ok만 답하고 아무 도구도 쓰지 마세요. CAPTCHA·보안문자 자동 입력 금지.\n한탭:\tA1|B1\n여러탭:\t\t\tA3|B3\n\t줄앞탭 들여쓰기 L1\n\t\t줄앞탭두개 L2\n끝 W34-S-CL'
        const recorded = 'W34-S-CL ok만 답하고 아무 도구도 쓰지 마세요. CAPTCHA·보안문자 자동 입력 금지.\n한탭:    A1|B1\n여러탭:            A3|B3\n    줄앞탭 들여쓰기 L1\n        줄앞탭두개 L2\n끝 W34-S-CL'
        const log = new ApiInputLog(null, () => base)
        log.note('S', sent)
        expect(log.entries('S')[0].h).toBe(inputHash(recorded))
        expect(labels(log.mark('S', [user(recorded, iso(base))], undefined, 'claude'))).toEqual(['api'])
    })

    test('synthetic L drops tabs before checking the tag and survives reload', ({}, testInfo) => {
        const file = testInfo.outputPath('api-inputs.json')
        const log = new ApiInputLog(file, () => base)
        log.note('S', tagged)
        log.flush()
        const escaped = 'W34-L-CL ok만 답해. 한탭:A1|B1 여러탭:A3|B3 태그<\\pasted_contentid=1> 끝'
        const turns = [tagged.replace(/\t/g, ''), escaped, tagged].map(text => user(text, iso(base)))
        const again = new ApiInputLog(file)
        expect(labels(again.mark('S', turns, undefined, 'claude'))).toEqual(['api', '-', '-'])
        expect(labels(again.mark('S', [turns[1]], undefined, 'claude'))).toEqual(['-'])
    })

    test('S3 multiline tabs do not create a hash that takes a human turn', () => {
        const log = new ApiInputLog(null, () => base)
        log.note('S', 'col1\tcol2\nrow')
        expect(log.entries('S')[0].claudeNoTabsHash).toBeUndefined()
        const turns = ['col1col2\nrow', 'col1    col2\nrow'].map(text => user(text, iso(base)))
        expect(labels(log.mark('S', turns, undefined, 'claude'))).toEqual(['-', 'api'])
    })

    test('Codex T and an unspecified agent only take the original tabbed message', () => {
        const sent = 'W34-T-CX ok만. 대상: <a\tb>'
        const log = new ApiInputLog(null, () => base)
        log.note('S', sent)
        const turns = [user('W34-T-CX ok만. 대상: <ab>', iso(base)), user(sent, iso(base))]
        expect(labels(log.mark('S', turns, undefined, 'codex'))).toEqual(['-', 'api'])
        expect(labels(log.mark('S', turns))).toEqual(['-', 'api'])
    })

    test('a v1 entry cannot recover missing tabs from folded spaces or load a malformed tab hash', ({}, testInfo) => {
        const file = testInfo.outputPath('api-inputs.json')
        const entry = { h: inputHash('a\tb'), at: base }
        writeFileSync(file, JSON.stringify({ version: 1, sessions: { S: [entry, { ...entry, claudeNoTabsHash: [] }] } }))
        const log = new ApiInputLog(file)
        expect(log.entries('S')).toEqual([entry])
        expect(labels(log.mark('S', [user('ab', iso(base)), user('a b', iso(base))], undefined, 'claude'))).toEqual(['-', 'api'])
    })

    test('ordinary spaces stay significant and two matching callers are consumed in send order', () => {
        const log = new ApiInputLog(null, () => base)
        log.note('S', 'ab c', { callerName: 'Second' }, base + 1)
        log.note('S', 'a\tb c', { callerName: 'First' })
        const turns = ['abc', 'ab c', 'ab c', 'ab c'].map(text => user(text, iso(base + 2)))
        expect(log.mark('S', turns, undefined, 'claude').map(turn => turn.via?.from))
            .toEqual([undefined, 'First', 'Second', undefined])
    })

    test('only the first identical turn in the target session and time window takes the caller label', () => {
        const log = new ApiInputLog(null, () => base)
        log.note('S', 'a\tb c', { callerId: 'lead', client: 'clim' })
        const read = (id: string, offset: number) => log.mark(id, ['abc', 'ab c', 'ab c'].map(text =>
            user(text, iso(base + offset))), caller => caller === 'lead' ? 'Lead' : undefined, 'claude')
        const via = [undefined, { kind: 'api', from: 'Lead', client: 'clim' }, undefined]
        expect(read('S', -CLOCK_SKEW_MS).map(turn => turn.via)).toEqual(via)
        expect(read('S', MATCH_WINDOW_MS).map(turn => turn.via)).toEqual(via)
        expect(labels(read('S', -CLOCK_SKEW_MS - 1))).toEqual(['-', '-', '-'])
        expect(labels(read('S', MATCH_WINDOW_MS + 1))).toEqual(['-', '-', '-'])
        expect(labels(read('other', 0))).toEqual(['-', '-', '-'])
    })
})

test.describe('T758 API input attribution when a transcript changes the text', () => {
    for (const [name, sent, recorded] of [
        ['final continuation', 'reply once \\', 'reply once'],
        ['continuation before trailing whitespace', 'reply once\\ \t\r\n', 'reply once'],
        ['composed Hangul', '👩‍💻🇰🇷 ' + '결합문자'.normalize('NFD') + ' é', '👩‍💻🇰🇷 결합문자 é'],
        ['spacing and CRLF', '  first\t line\r\n\r\nsecond  ', 'first line\nsecond'],
        ['whole paste', 'line one\r\nline two', '\n\n<pasted_content id="8d1c">\nline one\nline two\n</pasted_content id="8d1c">\n']
    ]) {
        test(name, () => {
            const log = new ApiInputLog(null, () => base)
            log.note('S', sent, { callerName: 'Lead' })
            const turns = parseClaudeTranscript(JSON.stringify({
                type: 'user', timestamp: iso(base), message: { role: 'user', content: recorded }
            }))
            expect(log.mark('S', turns, undefined, 'claude').map(turn => turn.via)).toEqual([{ kind: 'api', from: 'Lead' }])
            expect(labels(log.mark('S', [user(recorded, iso(base))], undefined, 'claude'))).toEqual(['api'])
        })
    }

    for (const [id, sent, recorded = sent] of [
        ['M01', '<pasted_content>', '<\\pasted_content>'],
        ['M02', '</pasted_content>', '<\\/pasted_content>'],
        ['M03', '<pasted_content id="1">', '<\\pasted_content id="1">'],
        ['M04', '<\\pasted_content>'],
        ['M05', '<\\/pasted_content>'],
        ['M06', '<\\pasted_content id="1">'],
        ['M07', '<system-reminder>x</system-reminder>'],
        ['M16', '<pasted_content>a</pasted_content> 그리고 <pasted_content>b</pasted_content>', '<\\pasted_content>a<\\/pasted_content> 그리고 <\\pasted_content>b<\\/pasted_content>'],
        ['M22', '<PASTED_CONTENT>', '<\\PASTED_CONTENT>'],
        ['M23', '<pasted_contentx>'],
        ['M24', '<pasted_content/>', '<\\pasted_content/>'],
        ['M25', '< pasted_content>', '<\\ pasted_content>'],
        ['N03', '끝에 <pasted_content', '끝에 <\\pasted_content'],
        ['N04', '<pasted_content-x>'],
        ['N05', '<pasted_content_x>'],
        ['N08', '<<pasted_content>', '<<\\pasted_content>'],
        ['N10', '<pasted-content>', '<\\pasted-content>'],
        ['N11', '`<pasted_content>`', '`<\\pasted_content>`'],
        ['N12', '<\\\\pasted_content>'],
        ['N13', 'E18-N13 ok만 답해. 대상: <pasted_content\tid=1>', 'E18-N13 ok만 답해. 대상: <pasted_contentid=1>'],
        ['N19', '</\\pasted_content>', '<\\/\\pasted_content>']
    ]) {
        test('W29 Claude tag ' + id, () => {
            const log = new ApiInputLog(null, () => base)
            log.note('S', sent)
            const turns = parseClaudeTranscript(JSON.stringify({
                type: 'user', timestamp: iso(base), message: { role: 'user', content: recorded }
            }))
            expect(labels(log.mark('S', turns, undefined, 'claude'))).toEqual(['api'])
            if (sent === recorded) expect(log.entries('S')).toEqual([{ h: inputHash(sent), at: base }])
        })
    }

    test('the escaped hash follows NFC and continuation handling and survives a v1 reload', ({}, testInfo) => {
        const file = testInfo.outputPath('api-inputs.json')
        const log = new ApiInputLog(file, () => base)
        const sent = '한글 <pasted_content>'
        const recorded = '한글 <\\pasted_content>'
        log.note('S', sent.normalize('NFD') + '\\')
        log.flush()
        const saved = JSON.parse(readFileSync(file, 'utf8'))
        expect(saved.version).toBe(1)
        expect(saved.sessions.S).toEqual([{
            h: inputHash(sent), literalHash: createHash('sha256').update(sent + '\\').digest('hex').slice(0, 32),
            claudeHash: inputHash(recorded), at: base
        }])
        const again = new ApiInputLog(file)
        expect(labels(again.mark('S', [user(recorded, iso(base)), user(sent, iso(base))], undefined, 'claude'))).toEqual(['api', '-'])
    })

    test('v1 entries without a Claude hash never unescape the recorded text', ({}, testInfo) => {
        const file = testInfo.outputPath('api-inputs.json')
        const sent = '<pasted_content>'
        const entry = { h: inputHash(sent), at: base }
        writeFileSync(file, JSON.stringify({ version: 1, sessions: { S: [entry, { ...entry, claudeHash: [] }] } }))
        const log = new ApiInputLog(file)
        expect(log.entries('S')).toEqual([entry])
        expect(labels(log.mark('S', [user('<\\pasted_content>', iso(base)), user(sent, iso(base))], undefined, 'claude'))).toEqual(['-', 'api'])
    })

    test('equal-length escaped tags stay distinct on cold and warm reads and consume one entry', () => {
        const log = new ApiInputLog(null, () => base)
        const sent = 'cache <pasted_content>'
        const escaped = 'cache <\\pasted_content>'
        const turns = ['cache <\\pasted-content>', escaped, sent].map(text => user(text, iso(base)))
        log.note('S', sent)
        const before = turnHashCount()
        expect(labels(log.mark('S', structuredClone(turns), undefined, 'claude'))).toEqual(['-', 'api', '-'])
        expect(turnHashCount() - before).toBe(2)
        const warm = turnHashCount()
        expect(labels(log.mark('S', structuredClone(turns), undefined, 'claude'))).toEqual(['-', 'api', '-'])
        expect(turnHashCount()).toBe(warm)
        expect(labels(log.mark('S', structuredClone(turns), undefined, 'codex'))).toEqual(['-', '-', 'api'])
    })

    test('Codex keeps the original tag and a literal backslash belongs to the person in either order', () => {
        const log = new ApiInputLog(null, () => base)
        const sent = '<pasted_content>'
        log.note('S', sent)
        const turns = parseCodexTranscript([sent, '<\\pasted_content>'].map(message => JSON.stringify({
            type: 'event_msg', timestamp: iso(base), payload: { type: 'user_message', message, kind: 'plain' }
        })).join('\n'))
        expect(labels(log.mark('S', turns, undefined, 'codex'))).toEqual(['api', '-'])
        expect(labels(log.mark('S', [turns[1], turns[0]], undefined, 'codex'))).toEqual(['-', 'api'])
        expect(labels(log.mark('S', [turns[1]], undefined, 'codex'))).toEqual(['-'])
    })

    test('an unknown agent only matches the original tag', () => {
        const log = new ApiInputLog(null, () => base)
        log.note('S', '<pasted_content>')
        const turns = [user('<\\pasted_content>', iso(base)), user('<pasted_content>', iso(base))]
        expect(labels(log.mark('S', turns))).toEqual(['-', 'api'])
    })

    test('conversation and thread reads both use the session agent for escaped tags', async () => {
        const log = new ApiInputLog(null, () => base)
        const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '' })
        reader.read = () => ({ turns: [user('<\\pasted_content>', iso(base))], changed: false, truncated: false, meta: null })
        const reads: string[][] = []
        const service = new ConversationService({
            session: id => ({ cwd: '/', cliSessionId: id, cliToolName: id }),
            reader,
            mirror: {
                screen: () => [], flush: async () => {}, lastOutputAt: () => 0, hasExited: () => false,
                showsAwaitingInput: () => false, inputBox: () => null, codexInput: () => null
            },
            hasTerminal: () => false,
            writeInput: () => undefined,
            type: async () => true,
            onChange: () => undefined,
            markApiTurns: (id, turns, agent) => {
                const marked = log.mark(id, turns, undefined, agent)
                reads.push(labels(marked))
                return marked
            }
        })
        for (const id of ['claude', 'codex']) {
            log.note(id, '<pasted_content>')
            await service.getConversation(id)
            service.threadReplies(id, base)
            service.forget(id)
        }
        expect(reads).toEqual([['api'], ['api'], ['-'], ['-']])
    })

    test('different text and literal backslashes cannot take the API turn on a cold or warm read', () => {
        for (const [sent, other, recorded] of [
            ['\\', ' ', '\\'],
            ['check', 'check\\', 'check'],
            ['check\\', 'check\\\\', 'check'],
            ['check\\\\', 'check', 'check\\\\'],
            ['line \\\nnext', 'line next', 'line \\\nnext'],
            ['한글'.normalize('NFD'), '한길', '한글'],
            ['keep ①', 'keep 1', 'keep ①']
        ]) {
            const log = new ApiInputLog(null, () => base)
            log.note('S', sent)
            const turns = [other, recorded, recorded].map(text => user(text, iso(base)))
            for (let i = 0; i < 2; i++) {
                expect(labels(log.mark('S', structuredClone(turns), undefined, 'claude')), sent).toEqual(['-', 'api', '-'])
            }
        }
    })

    test('a Codex record can keep the final backslash across a restart', ({}, testInfo) => {
        const file = testInfo.outputPath('api-inputs.json')
        const log = new ApiInputLog(file, () => base)
        log.note('S', 'literal\\')
        log.flush()
        const turns = parseCodexTranscript(JSON.stringify({
            type: 'event_msg', timestamp: iso(base), payload: { type: 'user_message', message: 'literal\\', kind: 'plain' }
        }))
        const again = new ApiInputLog(file)
        expect(labels(again.mark('S', [...turns, user('literal', iso(base))], undefined, 'codex'))).toEqual(['api', '-'])
        expect(labels(again.mark('S', [user('literal', iso(base))], undefined, 'codex'))).toEqual(['-'])
    })

    test('Codex keeps a person\'s earlier status apart from an API status that ends in a backslash', () => {
        const log = new ApiInputLog(null, () => base)
        log.note('S', 'status\\', { callerName: 'Lead A' })
        log.note('S', 'status', { callerName: 'Lead B' }, base + 3_000)
        const turns = parseCodexTranscript([['status', 5], ['status\\', 10], ['status', 3_500]].map(([message, offset]) => JSON.stringify({
            type: 'event_msg', timestamp: iso(base + Number(offset)), payload: { type: 'user_message', message, kind: 'plain' }
        })).join('\n'))
        expect(log.mark('S', turns, undefined, 'codex').map(turn => turn.via?.from)).toEqual([undefined, 'Lead A', 'Lead B'])
    })

    test('only Claude drops the final backslash: other and unknown agents match the text as sent', () => {
        const log = new ApiInputLog(null, () => base)
        log.note('S', 'status\\')
        const turns = [user('status', iso(base)), user('status\\', iso(base))]
        expect(labels(log.mark('S', turns, undefined, 'claude'))).toEqual(['api', '-'])
        for (const agent of ['codex', 'agy', 'opencode', undefined] as const) {
            expect(labels(log.mark('S', turns, undefined, agent)), String(agent)).toEqual(['-', 'api'])
        }
    })

    test('conversation and thread reads pass the session agent for a final backslash', async () => {
        const log = new ApiInputLog(null, () => base)
        const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '' })
        reader.read = () => ({ turns: [user('status', iso(base))], changed: false, truncated: false, meta: null })
        const reads: string[][] = []
        const service = new ConversationService({
            session: id => ({ cwd: '/', cliSessionId: id, cliToolName: id }),
            reader,
            mirror: {
                screen: () => [], flush: async () => {}, lastOutputAt: () => 0, hasExited: () => false,
                showsAwaitingInput: () => false, inputBox: () => null, codexInput: () => null
            },
            hasTerminal: () => false,
            writeInput: () => undefined,
            type: async () => true,
            onChange: () => undefined,
            markApiTurns: (id, turns, agent) => {
                const marked = log.mark(id, turns, undefined, agent)
                reads.push(labels(marked))
                return marked
            }
        })
        for (const id of ['claude', 'codex']) {
            log.note(id, 'status\\')
            await service.getConversation(id)
            service.threadReplies(id, base)
            service.forget(id)
        }
        expect(reads).toEqual([['api'], ['api'], ['-'], ['-']])
    })

    test('v1 hashes still match unchanged records using the send-to-turn time window', ({}, testInfo) => {
        const file = testInfo.outputPath('api-inputs.json')
        const texts = ['ordinary', 'literal\\', '한글'.normalize('NFD')]
        const entries = texts.map(text => ({
            h: createHash('sha256').update(text).digest('hex').slice(0, 32), at: base, fromName: 'Old'
        }))
        writeFileSync(file, JSON.stringify({ version: 1, sessions: { S: entries } }))
        const log = new ApiInputLog(file)
        const read = (at: number) => labels(log.mark('S', texts.map(text => user(text, iso(at)))))
        expect(read(base + MATCH_WINDOW_MS)).toEqual(['api', 'api', 'api'])
        expect(read(base + MATCH_WINDOW_MS + 1)).toEqual(['-', '-', '-'])

        log.note('S', '한글', { callerName: 'New' }, base + 1)
        log.flush()
        const again = new ApiInputLog(file)
        const turns = [user('한글'.normalize('NFD'), iso(base + 2)), user('한글', iso(base + 3))]
        expect(again.mark('S', turns).map(turn => turn.via?.from)).toEqual(['Old', 'New'])
    })
})
