import { test, expect } from '@playwright/test'
import {
    BOT_TIDY_MAX_NEW,
    BOT_TIDY_PROMPT,
    BOT_TIDY_READD_MS,
    BOT_TIDY_REFUSAL_SHOWN,
    botTidyLimits,
    botTidyPrompt,
    botTidyRemovable,
    hasOwnerSection,
    memoryLineRoles,
    BOT_TIDY_TARGET_LINES,
    checkBotTidyDraft,
    readBotTidyDraft,
    sameFact,
    type BotTidyDraft
} from '../../src/shared/botMemoryTidy'
import { looksSecret } from '../../src/main/botMemory'

/**
 * T600 — the tidy-up draft check (PR 5 of the bots plan, 2026-12-17; decision 0027 «Tidying»), without Electron:
 * an owner's line (no date) is kept and may not be retired or merged; a line not in MEMORY.md, a line handled twice
 * or a dated line left out is refused; at most six new lines, each dated; at most a fifth taken out (down to the
 * 60-line target past it); a secret is refused; a line retired in the last 14 days does not come back (Orca's 0.8
 * key-word similarity). The expected numbers are computed from the same inputs, not by hand.
 */

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 17, 3, 0)

function memory(lines: string[]): string {
    return `${lines.join('\n')}\n`
}

const FILLER = Array.from({ length: 6 }, (_, i) => `- 2026-12-0${i + 1} Filler fact ${i + 1}`)

const BASE = memory([
    '# Notes',
    '',
    'Call me Hun — no honorifics.',
    '- Prefers short replies',
    '- 2026-12-16 The release goes out on Fridays',
    '- 2026-12-15 Deploy of v1.52 is in progress',
    '- 2026-12-14 The staging database is called stage-2',
    '- 2026-12-13 The staging database is named stage-2',
    ...FILLER
])

const DATED = [
    '- 2026-12-16 The release goes out on Fridays',
    '- 2026-12-15 Deploy of v1.52 is in progress',
    '- 2026-12-14 The staging database is called stage-2',
    '- 2026-12-13 The staging database is named stage-2'
]

function draft(partial: Partial<BotTidyDraft>): BotTidyDraft {
    return { keep: [], merge: [], retire: [], add: [], date: [], owner: [], ...partial }
}

/** A draft for BASE: its filler lines kept, so a test speaks only of the four that matter. */
function forBase(partial: Partial<BotTidyDraft>): BotTidyDraft {
    return draft({ ...partial, keep: [...FILLER, ...(partial.keep ?? [])] })
}

const check = (text: string, d: BotTidyDraft, retired: { line: string; at: number }[] = [], moveAllowed = true) => checkBotTidyDraft(text, d, { looksSecret, retired, now: NOW, moveAllowed })

function refusal(result: ReturnType<typeof check>): string {
    return result.ok ? 'ok' : result.refusal.code
}

test.describe('T600 bot memory tidy-up check', () => {
    test('a good draft: retire one, merge two, add one — owner lines stay byte for byte, the new line goes above the dated lines', () => {
        const result = check(
            BASE,
            forBase({
                keep: ['2026-12-16 The release goes out on Fridays'],
                retire: ['- 2026-12-15 Deploy of v1.52 is in progress'],
                merge: [{ from: [DATED[2], DATED[3]], into: '2026-12-14 The staging database is stage-2' }],
                add: ['2026-12-17 Likes a summary table first']
            })
        )
        expect(result.ok).toBe(true)
        if (!result.ok) return
        expect(result.plan.text).toBe(
            memory([
                '# Notes',
                '',
                'Call me Hun — no honorifics.',
                '- Prefers short replies',
                '- 2026-12-17 Likes a summary table first',
                '- 2026-12-16 The release goes out on Fridays',
                '- 2026-12-14 The staging database is stage-2',
                ...FILLER
            ])
        )
        expect(result.plan.retired).toEqual([DATED[1]])
        expect(result.plan.mergedAway).toEqual([DATED[2], DATED[3]])
        expect(result.plan.added).toEqual(['- 2026-12-17 Likes a summary table first', '- 2026-12-14 The staging database is stage-2'])
        expect(result.plan.merged).toEqual({ groups: 1, lines: 2 })
        expect(result.plan.linesBefore).toBe(7 + FILLER.length)
        expect(result.plan.linesAfter).toBe(6 + FILLER.length)
        expect(result.plan.warnings).toEqual([])
    })

    test('owner lines: keeping one is fine, retiring or merging one is refused', () => {
        const keepAll = { keep: [...DATED, 'Call me Hun — no honorifics.', '- Prefers short replies'] }
        expect(refusal(check(BASE, forBase(keepAll)))).toBe('ok')
        expect(refusal(check(BASE, draft(keepAll)))).toBe('unhandled')
        expect(refusal(check(BASE, forBase({ keep: DATED, retire: ['- Prefers short replies'] })))).toBe('person_line')
        expect(refusal(check(BASE, forBase({ keep: DATED.slice(1), merge: [{ from: [DATED[0], 'Call me Hun — no honorifics.'], into: '2026-12-17 x' }] })))).toBe('person_line')
    })

    test('lines not in MEMORY.md, handled twice, or left out are refused', () => {
        expect(refusal(check(BASE, forBase({ keep: [...DATED, '2026-12-01 Something it never said'] })))).toBe('not_in_memory')
        expect(refusal(check(BASE, forBase({ keep: DATED, retire: [DATED[0]] })))).toBe('twice')
        expect(refusal(check(BASE, forBase({ keep: [...DATED, DATED[1]] })))).toBe('twice')
        const left = check(BASE, forBase({ keep: DATED.slice(0, 3) }))
        expect(refusal(left)).toBe('unhandled')
        if (!left.ok) expect(left.refusal.lines).toEqual([DATED[3].slice(2)])
    })

    test('a draft line matches whatever its bullet and inner spaces', () => {
        expect(refusal(check(BASE, forBase({ keep: ['2026-12-16  The release goes out on Fridays', '* 2026-12-15 Deploy of v1.52 is in progress', DATED[2], DATED[3]] })))).toBe('ok')
    })

    test(`new lines: at most ${BOT_TIDY_MAX_NEW}, each with a real date; merge.into too`, () => {
        const six = Array.from({ length: BOT_TIDY_MAX_NEW }, (_, i) => `2026-12-17 New fact number ${i + 1}`)
        expect(refusal(check(BASE, forBase({ keep: DATED, add: six })))).toBe('ok')
        expect(refusal(check(BASE, forBase({ keep: DATED, add: [...six, '2026-12-17 one too many'] })))).toBe('too_many_new')
        expect(refusal(check(BASE, forBase({ keep: DATED, add: ['No date here'] })))).toBe('undated_new')
        expect(refusal(check(BASE, forBase({ keep: DATED, add: ['2026-02-30 Not a real day'] })))).toBe('undated_new')
        expect(refusal(check(BASE, forBase({ keep: DATED.slice(0, 2), merge: [{ from: DATED.slice(2), into: 'stage-2 is staging' }] })))).toBe('undated_new')
    })

    test('at most a fifth goes in one run; past the 60-line target, down to it', () => {
        const dated = Array.from({ length: 20 }, (_, i) => `- 2026-11-${String(i + 1).padStart(2, '0')} Fact ${i + 1}`)
        const text = memory(dated)
        const allowed = Math.ceil(dated.length / 5)
        expect(refusal(check(text, draft({ keep: dated.slice(allowed), retire: dated.slice(0, allowed) })))).toBe('ok')
        expect(refusal(check(text, draft({ keep: dated.slice(allowed + 1), retire: dated.slice(0, allowed + 1) })))).toBe('too_many_removed')
        // a merge takes out its lines but leaves one: five merged into one is four gone
        expect(refusal(check(text, draft({ keep: dated.slice(5), merge: [{ from: dated.slice(0, 5), into: '2026-12-17 Five facts in one' }] })))).toBe('ok')

        const long = Array.from({ length: 100 }, (_, i) => `- 2026-10-${String((i % 28) + 1).padStart(2, '0')} Long fact ${i + 1}`)
        const downTo = long.length - BOT_TIDY_TARGET_LINES
        expect(downTo).toBeGreaterThan(Math.ceil(long.length / 5))
        expect(refusal(check(memory(long), draft({ keep: long.slice(downTo), retire: long.slice(0, downTo) })))).toBe('ok')
        expect(refusal(check(memory(long), draft({ keep: long.slice(downTo + 1), retire: long.slice(0, downTo + 1) })))).toBe('too_many_removed')
        const over = check(memory(long), draft({ keep: long.slice(1), retire: long.slice(0, 1) }))
        expect(over.ok && over.plan.warnings[0]).toContain(`over the ${BOT_TIDY_TARGET_LINES}`)
    })

    test('a new line that looks like a key is refused; a plain one is not', () => {
        const key = ['sk', 'ant', 'api03', 'abcdefghijklmnopqrstuvwx'].join('-')
        expect(refusal(check(BASE, forBase({ keep: DATED, add: [`2026-12-17 The API key is ${key}`] })))).toBe('secret')
        expect(refusal(check(BASE, forBase({ keep: DATED, add: ['2026-12-17 DB_PASSWORD=hunter2hunter2'] })))).toBe('secret')
        expect(refusal(check(BASE, forBase({ keep: DATED.slice(0, 2), merge: [{ from: DATED.slice(2), into: '2026-12-17 token: abcd1234efgh' }] })))).toBe('secret')
        expect(refusal(check(BASE, forBase({ keep: DATED, add: ['2026-12-17 Keys live in 1Password, never in memory'] })))).toBe('ok')
    })

    test('a line retired in the last 14 days does not come back — the same words, or key words 0.8 alike', () => {
        const retired = [{ line: '- 2026-12-10 The demo server runs on port 4100 behind nginx', at: NOW - 3 * DAY }]
        const same = forBase({ keep: DATED, add: ['2026-12-17 The demo server runs on port 4100 behind nginx'] })
        expect(refusal(check(BASE, same, retired))).toBe('readded')
        const plural = forBase({ keep: DATED, add: ['2026-12-17 The demo servers run on port 4100 behind nginx'] })
        expect(sameFact(retired[0].line, plural.add[0])).toBe(true)
        expect(refusal(check(BASE, plural, retired))).toBe('readded')
        const other = forBase({ keep: DATED, add: ['2026-12-17 The demo server moved to port 4200 behind caddy'] })
        expect(sameFact(retired[0].line, other.add[0])).toBe(false)
        expect(refusal(check(BASE, other, retired))).toBe('ok')
        const viaMerge = forBase({ keep: DATED.slice(0, 2), merge: [{ from: DATED.slice(2), into: '2026-12-17 The demo server runs on port 4100 behind nginx' }] })
        expect(refusal(check(BASE, viaMerge, retired))).toBe('readded')
        expect(refusal(check(BASE, same, [{ ...retired[0], at: NOW - BOT_TIDY_READD_MS - 1 }]))).toBe('ok')
        expect(refusal(check(BASE, same, [{ ...retired[0], at: NOW - BOT_TIDY_READD_MS }]))).toBe('readded')
    })

    test('the similarity boundary: four of five key words shared is 0.8 (same), three of five is not', () => {
        const old = '- 2026-12-01 alpha bravo charlie delta echo'
        expect(sameFact(old, '2026-12-17 alpha bravo charlie delta')).toBe(true)
        expect(sameFact(old, '2026-12-17 alpha bravo charlie')).toBe(false)
        expect(sameFact(old, '2026-12-17 alpha bravo charlie delta foxtrot')).toBe(false)
    })

    test('reading a draft: only keep, merge, retire, add; lists of one-line strings; a merge needs from and into', () => {
        expect(readBotTidyDraft({ keep: ['a'] }).ok).toBe(true)
        expect(readBotTidyDraft([]).ok).toBe(false)
        expect(readBotTidyDraft({ keep: ['a'], notes: 'x' }).ok).toBe(false)
        expect(readBotTidyDraft({ keep: 'a' }).ok).toBe(false)
        expect(readBotTidyDraft({ keep: ['a\nb'] }).ok).toBe(false)
        expect(readBotTidyDraft({ merge: [{ from: [], into: 'x' }] }).ok).toBe(false)
        expect(readBotTidyDraft({ merge: [{ from: ['a'] }] }).ok).toBe(false)
        expect(readBotTidyDraft({ add: [1] }).ok).toBe(false)
    })

    test('a file with no dated line: nothing to tidy but adding; Windows line ends are kept', () => {
        const owner = 'Call me Hun\r\n- Prefers short replies\r\n'
        const result = check(owner, draft({ add: ['2026-12-17 Likes tables'] }))
        expect(result.ok && result.plan.text).toBe('Call me Hun\r\n- Prefers short replies\r\n- 2026-12-17 Likes tables\r\n')
        const empty = check('', draft({}))
        expect(empty.ok && empty.plan.text).toBe('')
    })

    test('the tidy prompt is one line, names the draft file, and leaves applying to the app (no clim, no API)', () => {
        expect(BOT_TIDY_PROMPT).not.toMatch(/[\r\n]/)
        expect(BOT_TIDY_PROMPT).toContain('.climanager/tidy/draft.json')
        expect(BOT_TIDY_PROMPT).not.toMatch(/\bclim /)
        expect(BOT_TIDY_PROMPT).toContain('do not edit MEMORY.md and do not apply the draft')
        expect(BOT_TIDY_PROMPT).toContain('CLI Manager checks it and writes MEMORY.md itself')
    })

    test('bots-care 12-21 — the tidy request names this run\'s limit, the same one the check uses, and the last refusal', () => {
        const dated = Array.from({ length: 18 }, (_, i) => `- 2026-12-${String(i + 1).padStart(2, '0')} Event fact ${i + 1}`)
        const event = ['# Memory', '', 'Owner note: decisions live elsewhere.', '', ...dated, ''].join('\n')
        expect(botTidyLimits(event)).toEqual({ facts: 18, dated: 18, removable: botTidyRemovable(18), ownerSection: false, undated: 0 })
        const removable = botTidyLimits(event).removable
        const keys = dated.map((line) => line.slice(2))
        const takeOut = (n: number) => check(event, draft({ keep: keys.slice(n), retire: keys.slice(0, n) }))
        expect(takeOut(removable).ok).toBe(true)
        expect(refusal(takeOut(removable + 1))).toBe('too_many_removed')

        const prompt = botTidyPrompt(event)
        expect(prompt.startsWith(BOT_TIDY_PROMPT)).toBe(true)
        expect(prompt).not.toMatch(/[\r\n]/)
        expect(prompt).not.toMatch(/\bclim /)
        expect(prompt).toContain(`MEMORY.md has 18 list lines, 18 of yours with a date — take out at most ${removable} `)
        expect(prompt).toContain('make sure it is a checklist item')
        expect(prompt).toContain('start with YYYY-MM-DD')
        expect(prompt).not.toContain('was refused')

        const owners = Array.from({ length: 11 }, (_, i) => `- Owner rule ${i + 1}`)
        const mostlyOwner = ['# MEMORY', ...owners, '- 2026-12-19 Moved here', '- 2026-12-20 One lesson', ''].join('\n')
        expect(botTidyLimits(mostlyOwner)).toEqual({ facts: 13, dated: 2, removable: Math.min(2, botTidyRemovable(13)), ownerSection: false, undated: 0 })
        expect(botTidyLimits('')).toEqual({ facts: 0, dated: 0, removable: 0, ownerSection: false, undated: 0 })

        const message = `The draft takes out 10 of 18 lines; at most 4.\n${'x'.repeat(BOT_TIDY_REFUSAL_SHOWN * 2)}`
        const refused = botTidyPrompt(event, { code: 'too_many_removed', message })
        expect(refused).not.toMatch(/[\r\n]/)
        expect(refused).toContain('The last draft was refused (too_many_removed): The draft takes out 10 of 18 lines; at most 4. x')
        expect(refused.length - prompt.length).toBeLessThan(BOT_TIDY_REFUSAL_SHOWN + 80)
    })

    test('review 4 — every draft line is checked for secrets (keep and retire too); a merge with other fields is refused', () => {
        const key = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_')
        const withKey = memory([...FILLER, `- 2026-12-11 The deploy token is ${key}`])
        const keyLine = `2026-12-11 The deploy token is ${key}`
        expect(refusal(check(withKey, draft({ keep: [...FILLER, keyLine] })))).toBe('secret')
        const retiring = check(withKey, draft({ keep: FILLER, retire: [keyLine] }))
        expect(refusal(retiring)).toBe('secret')
        expect(!retiring.ok && retiring.refusal.message).toContain('remove by hand')
        const merging = check(withKey, draft({ keep: FILLER.slice(1), merge: [{ from: [keyLine, FILLER[0]], into: '2026-12-17 Deploys use a token kept elsewhere' }] }))
        expect(refusal(merging)).toBe('secret')
        expect(!merging.ok && merging.refusal.lines).toEqual([keyLine])
        expect(readBotTidyDraft({ merge: [{ from: ['a', 'b'], into: '2026-12-17 x', note: ['sk', 'ant', 'api03', 'a'.repeat(24)].join('-') }] }).ok).toBe(false)
        expect(readBotTidyDraft({ merge: [['a', 'b']] }).ok).toBe(false)
    })

    test('review 7 — a merge joins two lines or more, so seven one-line «merges» cannot add seven new sentences', () => {
        expect(readBotTidyDraft({ merge: [{ from: ['a'], into: '2026-12-17 a reworded' }] }).ok).toBe(false)
        const seven = Array.from({ length: 7 }, (_, i) => ({ from: [FILLER[i % FILLER.length]], into: `2026-12-17 New sentence ${i}` }))
        expect(readBotTidyDraft({ merge: seven }).ok).toBe(false)
    })

    test('review 9 — owner bytes are kept: trailing blank lines, a missing final newline; mixed line ends are refused', () => {
        const blankEnd = check('Call me Hun\n\n', draft({ add: ['2026-12-17 Likes tables'] }))
        expect(blankEnd.ok && blankEnd.plan.text).toBe('Call me Hun\n- 2026-12-17 Likes tables\n\n')
        const noFinal = check('Call me Hun\n- Prefers short replies', draft({ add: ['2026-12-17 Likes tables'] }))
        expect(noFinal.ok && noFinal.plan.text).toBe('Call me Hun\n- Prefers short replies\n- 2026-12-17 Likes tables')
        const kept = check(`${BASE.trimEnd()}`, forBase({ keep: DATED }))
        expect(kept.ok && kept.plan.text).toBe(BASE.trimEnd())
        expect(refusal(check('Call me Hun\r\n- Prefers\n', draft({ add: ['2026-12-17 x'] })))).toBe('mixed_eol')
        const empty = check('', draft({ add: ['2026-12-17 First'] }))
        expect(empty.ok && empty.plan.text).toBe('- 2026-12-17 First\n')
    })

    test(`review2 6 — new sentences count add and merge.into: ${BOT_TIDY_MAX_NEW} added and one merge into a new line is one too many`, () => {
        const six = Array.from({ length: BOT_TIDY_MAX_NEW }, (_, i) => `2026-12-17 New fact number ${i + 1}`)
        const staging = DATED.slice(2)
        const reworded = check(BASE, forBase({ keep: DATED.slice(0, 2), merge: [{ from: staging, into: '2026-12-17 Staging database: stage-2' }], add: six }))
        expect(refusal(reworded)).toBe('too_many_new')
        expect(!reworded.ok && reworded.refusal.message).toContain(`writes ${BOT_TIDY_MAX_NEW + 1} new lines`)
        const keepsOne = check(BASE, forBase({ keep: DATED.slice(0, 2), merge: [{ from: staging, into: staging[0].slice(2) }], add: six }))
        expect(refusal(keepsOne)).toBe('ok')
        expect(refusal(check(BASE, forBase({ keep: DATED.slice(0, 2), merge: [{ from: staging, into: '2026-12-17 Staging database: stage-2' }], add: six.slice(1) })))).toBe('ok')
    })

    test('review2 7 — a lone CR is a line end too: a CR-only file is read line by line; CR mixed with LF or CRLF is refused', () => {
        const crOnly = 'Call me Hun\r- 2026-12-01 Fact one\r- 2026-12-02 Fact two\r'
        const tidied = check(crOnly, draft({ keep: ['2026-12-02 Fact two'], retire: ['2026-12-01 Fact one'] }))
        expect(tidied.ok && tidied.plan.text).toBe('Call me Hun\r- 2026-12-02 Fact two\r')
        expect(tidied.ok && tidied.plan.retired).toEqual(['- 2026-12-01 Fact one'])
        for (const mixed of ['Call me Hun\r- 2026-12-01 Fact one\n', 'Call me Hun\r\n- 2026-12-01 Fact one\r', 'a\rb\r\nc\n']) {
            expect(refusal(check(mixed, draft({ keep: ['2026-12-01 Fact one'] })))).toBe('mixed_eol')
        }
        expect(refusal(check('Call me Hun\r\n- 2026-12-01 Fact one\r\n', draft({ keep: ['2026-12-01 Fact one'] })))).toBe('ok')
    })
})

test.describe('T600 owner section and dating lines (bots-care 12-21)', () => {
    const LEGACY = [
        '# MEMORY — content',
        '',
        '- 사람 메모: 콘텐츠는 plan 단계에서 먼저 이야기한다.',
        '- `clim open` 이름 21자 이상이면 종료 2.',
        '- grep 에 특수문자 낱말은 grep -F.',
        '- 2026-12-20 같은 보고가 다시 올 수 있다',
        '- 2026-12-21 zsh 글롭은 find 로',
        ''
    ].join('\n')
    const undated = ['사람 메모: 콘텐츠는 plan 단계에서 먼저 이야기한다.', '`clim open` 이름 21자 이상이면 종료 2.', 'grep 에 특수문자 낱말은 grep -F.']
    const datedKeys = ['2026-12-20 같은 보고가 다시 올 수 있다', '2026-12-21 zsh 글롭은 find 로']

    test('a file without an owner section and no date or owner in the draft is read as before: an undated line is the owner\'s', () => {
        expect(hasOwnerSection(LEGACY)).toBe(false)
        expect(refusal(check(LEGACY, draft({ keep: datedKeys })))).toBe('ok')
        expect(refusal(check(LEGACY, draft({ keep: datedKeys.slice(1), retire: [undated[1], datedKeys[0]] })))).toBe('person_line')
        expect(botTidyLimits(LEGACY)).toEqual({ facts: 5, dated: 2, removable: Math.min(2, botTidyRemovable(5)), ownerSection: false, undated: 0 })
    })

    test('the move: owner lines go to a new "## 주인" under the title, closed by a notes heading; the rest are dated where they stand, not counted as removed or new', () => {
        const result = check(
            LEGACY,
            draft({
                keep: datedKeys,
                owner: [undated[0]],
                date: [
                    { from: undated[1], into: `2026-12-19 ${undated[1]}` },
                    { from: undated[2], into: `2026-12-21 ${undated[2]} (추정)` }
                ]
            })
        )
        expect(refusal(result)).toBe('ok')
        if (!result.ok) return
        expect(result.plan.text).toBe(
            [
                '# MEMORY — content',
                '',
                '## 주인',
                `- ${undated[0]}`,
                '',
                '## 기억',
                '',
                `- 2026-12-19 ${undated[1]}`,
                `- 2026-12-21 ${undated[2]} (추정)`,
                '- 2026-12-20 같은 보고가 다시 올 수 있다',
                '- 2026-12-21 zsh 글롭은 find 로',
                ''
            ].join('\n')
        )
        expect(result.plan).toMatchObject({ dated: 2, owned: 1, retired: [], mergedAway: [], added: [] })
        const after = result.plan.text
        expect(hasOwnerSection(after)).toBe(true)
        expect(botTidyLimits(after)).toMatchObject({ dated: 4, undated: 0, ownerSection: true })
        const { roles } = memoryLineRoles(after.split('\n'))
        expect(roles.filter((role) => role === 'owner')).toHaveLength(2)
        const english = check('# Notes\n- Call me Hun\n- Likes tables\n', draft({ owner: ['Call me Hun'], date: [{ from: 'Likes tables', into: '2026-12-21 Likes tables (est.)' }] }))
        expect(english.ok && english.plan.text).toBe('# Notes\n\n## Owner\n- Call me Hun\n\n## Notes\n- 2026-12-21 Likes tables (est.)\n')
    })

    test('only a draft handed in by a request may move lines: a tidy run\'s draft file may not date a legacy file\'s lines or move any into the section', () => {
        const move = { keep: datedKeys, owner: [undated[0]], date: [{ from: undated[1], into: `2026-12-19 ${undated[1]}` }, { from: undated[2], into: `2026-12-19 ${undated[2]}` }] }
        expect(refusal(check(LEGACY, draft(move)))).toBe('ok')
        expect(refusal(check(LEGACY, draft(move), [], false))).toBe('move_not_allowed')
        expect(refusal(check(LEGACY, draft({ keep: datedKeys, date: move.date.slice(0, 1) }), [], false))).toBe('move_not_allowed')
        expect(refusal(check(LEGACY, draft({ keep: datedKeys }), [], false))).toBe('ok')
        const sectioned = '# M\n\n## 주인\n- 짧게\n\n## 기억\n- clim open 21자\n- 2026-12-21 사실\n'
        expect(refusal(check(sectioned, draft({ keep: ['2026-12-21 사실'], date: [{ from: 'clim open 21자', into: '2026-12-21 clim open 21자 (추정)' }] }), [], false))).toBe('ok')
        expect(refusal(check(sectioned, draft({ keep: ['clim open 21자'], owner: ['2026-12-21 사실'] }), [], false))).toBe('move_not_allowed')
    })

    test('a dated line keeps its own spacing and bullet; only the date (and the note) is new', () => {
        const spaced = '# M\n* two  spaces   here\n'
        const result = check(spaced, draft({ date: [{ from: 'two spaces here', into: '2026-12-21 two spaces here (추정)' }] }))
        expect(result.ok && result.plan.text).toBe('# M\n* 2026-12-21 two  spaces   here (추정)\n')
    })

    test('the move must place every undated line: left out is unhandled, keep or retire is undated_left', () => {
        const base = { keep: datedKeys, owner: [undated[0]], date: [{ from: undated[1], into: `2026-12-19 ${undated[1]}` }] }
        expect(refusal(check(LEGACY, draft(base)))).toBe('unhandled')
        expect(refusal(check(LEGACY, draft({ ...base, keep: [...datedKeys, undated[2]] })))).toBe('undated_left')
        expect(refusal(check(LEGACY, draft({ ...base, retire: [undated[2]] })))).toBe('undated_left')
        expect(refusal(check(LEGACY, draft({ ...base, owner: [undated[0], undated[2]] })))).toBe('ok')
    })

    test('a date entry keeps the words: other words, a long note, a false date or a line that already has one are bad_date', () => {
        const rest = { keep: datedKeys, owner: [undated[0], undated[2]] }
        const dating = (into: string, from = undated[1]) => refusal(check(LEGACY, draft({ ...rest, date: [{ from, into }] })))
        expect(dating(`2026-12-19 ${undated[1]}`)).toBe('ok')
        expect(dating(`2026-12-19 ${undated[1]} (추정)`)).toBe('ok')
        expect(dating(`2026-12-19 clim open 이름은 짧게`)).toBe('bad_date')
        expect(dating(`2026-12-19 ${undated[1]} (이건 아주 긴 메모라서 스무 자를 넘는 괄호 글입니다)`)).toBe('bad_date')
        expect(dating(`2026-12-19 ${undated[1]} 그리고 더`)).toBe('bad_date')
        expect(dating(`2026-02-30 ${undated[1]}`)).toBe('bad_date')
        expect(dating(`${undated[1]}`)).toBe('bad_date')
        expect(refusal(check(LEGACY, draft({ keep: datedKeys.slice(1), owner: undated, date: [{ from: datedKeys[0], into: datedKeys[0] }] })))).toBe('bad_date')
        expect(refusal(check(LEGACY, draft({ ...rest, date: Array.from({ length: 1 }, () => ({ from: undated[1], into: `2026-12-19 ${undated[1]}` })), add: Array.from({ length: BOT_TIDY_MAX_NEW }, (_, i) => `2026-12-21 New ${i}`) })))).toBe('ok')
    })

    const SECTIONED = [
        '# MEMORY — cli',
        '',
        '## 주인',
        '- 주인: 정경훈. 짧게.',
        '### 말투',
        '- 반말 금지',
        '',
        '## 기억',
        '- 1.55.0(12-19): 원격 Chat 링크',
        '- 2026-12-20 새 워크트리에서는 install-app-deps',
        '- 2026-12-21 아스트라 세션은 codex --model astra',
        ''
    ].join('\n')

    test('with an owner section its lines (a ### heading inside too) are the owner\'s; every list line outside it is the bot\'s, dated or not', () => {
        const mine = ['1.55.0(12-19): 원격 Chat 링크', '2026-12-20 새 워크트리에서는 install-app-deps', '2026-12-21 아스트라 세션은 codex --model astra']
        expect(botTidyLimits(SECTIONED)).toMatchObject({ facts: 5, dated: 2, undated: 1, ownerSection: true })
        expect(refusal(check(SECTIONED, draft({ keep: mine.slice(1) })))).toBe('unhandled')
        expect(refusal(check(SECTIONED, draft({ keep: mine })))).toBe('ok')
        const retireOwner = check(SECTIONED, draft({ keep: mine, retire: ['반말 금지'] }))
        expect(refusal(retireOwner)).toBe('person_line')
        expect(!retireOwner.ok && retireOwner.refusal.message).toContain('is in the owner section')
        expect(refusal(check(SECTIONED, draft({ keep: mine.slice(1), retire: [mine[0]] })))).toBe('ok')
        const moved = check(SECTIONED, draft({ keep: mine.slice(2), owner: [mine[1]], date: [{ from: mine[0], into: `2026-12-19 ${mine[0]}` }], add: ['2026-12-21 새 줄'] }))
        expect(moved.ok && moved.plan.text).toBe(
            [
                '# MEMORY — cli',
                '',
                '## 주인',
                '- 주인: 정경훈. 짧게.',
                '### 말투',
                '- 반말 금지',
                '- 2026-12-20 새 워크트리에서는 install-app-deps',
                '',
                '## 기억',
                '- 2026-12-21 새 줄',
                '- 2026-12-19 1.55.0(12-19): 원격 Chat 링크',
                '- 2026-12-21 아스트라 세션은 codex --model astra',
                ''
            ].join('\n')
        )
    })

    test('the tidy request counts add and reworded merges as one limit, and merges only the same fact', () => {
        for (const prompt of [BOT_TIDY_PROMPT, botTidyPrompt(SECTIONED), botTidyPrompt(LEGACY)]) {
            expect(prompt).toContain(`Write at most ${BOT_TIDY_MAX_NEW} new lines in all: every add counts, and so does every merge.into that is not one of its from lines word for word`)
            expect(prompt).toContain('Past that, put the old lines in keep as they are and write no more this time')
            expect(prompt).not.toMatch(/a new line", at most/)
            expect(prompt).toContain('Merge only lines that state the same fact; never put different facts into one line')
        }
    })

    test('the request for a sectioned file says whose lines are whose and how to date one; a legacy file keeps the old sentence', () => {
        const sectioned = botTidyPrompt(SECTIONED)
        expect(sectioned).not.toMatch(/[\r\n]/)
        expect(sectioned).toContain('"## 주인"')
        expect(sectioned).not.toContain("lines without a date are your owner's")
        expect(sectioned).toContain('1 of your lines have no date — date them.')
        expect(sectioned).toContain('"date"')
        const legacy = botTidyPrompt(LEGACY)
        expect(legacy.startsWith(BOT_TIDY_PROMPT)).toBe(true)
        expect(legacy).toContain("lines without a date are your owner's")
    })

    test('read: date and owner are optional; a date entry is { from, into }, one line each', () => {
        expect(readBotTidyDraft({ keep: [] }).ok && (readBotTidyDraft({ keep: [] }) as { draft: BotTidyDraft }).draft).toMatchObject({ date: [], owner: [] })
        expect(readBotTidyDraft({ date: [{ from: 'a', into: '2026-12-21 a' }], owner: ['b'] }).ok).toBe(true)
        expect(readBotTidyDraft({ date: ['a'] }).ok).toBe(false)
        expect(readBotTidyDraft({ date: [{ from: 'a', into: 'x', note: 'y' }] }).ok).toBe(false)
        expect(readBotTidyDraft({ date: [{ from: 'a\nb', into: '2026-12-21 a' }] }).ok).toBe(false)
        expect(readBotTidyDraft({ owner: [1] }).ok).toBe(false)
    })
})
