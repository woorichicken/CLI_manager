import { expect, test } from '@playwright/test'
import { ApiInputLog, MATCH_WINDOW_MS } from '../../src/main/ApiInputLog'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'

const first = 'Check this plan\n'.padEnd(1018, 'x') + ' wo'
const last = 'rker report'.padEnd(1060, 'y')
const wrap = (text: string, id = 'aabc') => `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n`
const at = Date.now()
const parse = (content: string, time = at) => parseClaudeTranscript(JSON.stringify({
    type: 'user', timestamp: new Date(time).toISOString(), message: { role: 'user', content }
}))[0]

test('T1931 Claude paste boundaries in a long first instruction keep the original sender once', () => {
    const log = new ApiInputLog(null)
    log.note('s', first + last, { callerId: 'lead', callerName: 'Lead', client: 'clim' }, at)
    for (const split of [wrap(first) + '\n' + last, wrap(first) + wrap(last, 'c123')]) {
        const turns = [parse(split), parse(split, at + 1)]
        expect(log.mark('s', turns, undefined, 'claude').map(t => t.via?.from)).toEqual(['Lead', undefined])
        expect(log.mark('s', turns, undefined, 'codex')).toBe(turns)
        const late = [parse(split, at + MATCH_WINDOW_MS + 1)]
        expect(log.mark('s', late, undefined, 'claude')).toBe(late)
    }
})

test('T1931 preserve edits and real paragraph breaks in Claude prompts', () => {
    const log = new ApiInputLog(null)
    log.note('s', first + last, { callerId: 'lead', client: 'clim' }, at)
    for (const changed of [wrap(first + '\n\n' + last), first + ' ' + last, wrap(first) + wrap(last + '!'),
        wrap(first) + wrap(last.replace('report', 'Report')), wrap(first) + wrap(last.replace('report', 're port'))]) {
        expect(log.mark('s', [parse(changed)], undefined, 'claude')[0].via).toBeUndefined()
    }
})

test('T1931 a short paste followed by typing is not a split instruction', () => {
    const log = new ApiInputLog(null)
    log.note('s', 'work', { client: 'clim' }, at)
    expect(log.mark('s', [parse(wrap('wo') + '\nrk')], undefined, 'claude')[0].via).toBeUndefined()
})
