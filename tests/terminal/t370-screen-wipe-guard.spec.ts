import { test, expect, Page } from '@playwright/test'
import { join } from 'path'
import { launchAppWithSessions, closeApp, writeToTerminal, termText, LaunchResult } from './helpers'

/**
 * T370 — a program that wipes its screen row by row keeps those rows, on screen and in the mirror (rendering
 * invariant 8, term-loss-1205 lane 4).
 *
 * fixtures/wipe-tui.cjs prints 120 lines and wipes the screen the way Claude Code 2.1.337 does (ESC[H, then
 * ESC[2K ESC[1B per row). Its "compaction" then writes only a banner: without the guard the lines that were on
 * the screen are gone (renderer and mirror alike — both get the same bytes). With it, TerminalManager puts
 * ESC[2J in front, xterm moves them into the scrollback. A Ctrl+L redraw (the program writes the lines back)
 * must not add a copy; a wipe written over three pty reads is still seen; a wipe that leaves a row is left alone.
 */

const LINES = 120
const MOCK = join(__dirname, 'fixtures', 'wipe-tui.cjs')

/** How many times each "tui line N" appears, for the N that are not exactly once. */
function miscounted(text: string[]): Record<string, number> {
    const seen = new Map<number, number>()
    for (const line of text) {
        const match = /^tui line (\d+)$/.exec(line.trimEnd())
        if (match) seen.set(Number(match[1]), (seen.get(Number(match[1])) ?? 0) + 1)
    }
    const wrong: Record<string, number> = {}
    for (let n = 1; n <= LINES; n++) if ((seen.get(n) ?? 0) !== 1) wrong[`tui line ${n}`] = seen.get(n) ?? 0
    return wrong
}

async function mirrorLines(page: Page, id: string): Promise<string[]> {
    const context = await page.evaluate(
        (sessionId) => (window as unknown as { api: { feedbackTerminalContext: (id: string) => Promise<{ terminal: { recentLines: string[] } | null }> } })
            .api.feedbackTerminalContext(sessionId),
        id
    )
    return context.terminal?.recentLines ?? []
}

/** The terminal's event kinds as a feedback report carries them. */
async function eventKinds(page: Page, id: string): Promise<string[]> {
    const context = await page.evaluate(
        (sessionId) => (window as unknown as { api: { feedbackTerminalContext: (id: string) => Promise<{ terminal: { events: { kind: string; count?: number }[] } | null }> } })
            .api.feedbackTerminalContext(sessionId),
        id
    )
    return (context.terminal?.events ?? []).flatMap((event) => Array.from({ length: event.count ?? 1 }, () => event.kind))
}

async function both(page: Page, id: string): Promise<{ renderer: Record<string, number>; mirror: Record<string, number> }> {
    return { renderer: miscounted((await termText(page, id)).split('\n')), mirror: miscounted(await mirrorLines(page, id)) }
}

async function startTui(page: Page, id: string, name: string): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    await page.waitForTimeout(1500)
    await writeToTerminal(page, id, `clear; node ${JSON.stringify(MOCK)} ${LINES}\n`)
    await expect.poll(async () => (await termText(page, id)).includes('footer: ready'), { timeout: 20_000 }).toBe(true)
    // Past the guard's resize window (the session was just shown and fitted).
    await page.waitForTimeout(1500)
}

test.describe('T370 screen wipes in the app', () => {
    let ctx: LaunchResult

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
    })

    test('a compaction-like wipe keeps the screen rows; a Ctrl+L redraw adds no copy; split and partial wipes', async () => {
        ctx = await launchAppWithSessions([
            { id: 'sess-t370-a', name: 'T370A' },
            { id: 'sess-t370-b', name: 'T370B' },
            { id: 'sess-t370-c', name: 'T370C' }
        ])
        const { page } = ctx

        // A: Ctrl+L, then the compaction.
        await startTui(page, 'sess-t370-a', 'T370A')
        expect(await both(page, 'sess-t370-a'), 'start').toEqual({ renderer: {}, mirror: {} })
        await writeToTerminal(page, 'sess-t370-a', '\x0c')
        await page.waitForTimeout(800)
        expect(await both(page, 'sess-t370-a'), 'after Ctrl+L').toEqual({ renderer: {}, mirror: {} })
        expect(await eventKinds(page, 'sess-t370-a')).not.toContain('screen-saved')
        await page.waitForTimeout(1200)
        await writeToTerminal(page, 'sess-t370-a', 'c')
        await expect.poll(async () => (await termText(page, 'sess-t370-a')).includes('banner: compacted'), { timeout: 10_000 }).toBe(true)
        await page.waitForTimeout(300)
        expect(await both(page, 'sess-t370-a'), 'after the compaction').toEqual({ renderer: {}, mirror: {} })
        // The report says the app moved the screen (its ED2 is in the erase stats too).
        expect((await eventKinds(page, 'sess-t370-a')).filter((kind) => kind === 'screen-saved')).toHaveLength(1)
        await writeToTerminal(page, 'sess-t370-a', '\x03')

        // B: the wipe arrives in three pty reads 20 ms apart.
        await startTui(page, 'sess-t370-b', 'T370B')
        await writeToTerminal(page, 'sess-t370-b', 's')
        await expect.poll(async () => (await termText(page, 'sess-t370-b')).includes('banner: compacted in pieces'), { timeout: 10_000 }).toBe(true)
        await page.waitForTimeout(300)
        expect(await both(page, 'sess-t370-b'), 'after the split wipe').toEqual({ renderer: {}, mirror: {} })
        await writeToTerminal(page, 'sess-t370-b', '\x03')

        // C: all rows but one erased — not a whole-screen wipe, the guard does nothing: the erased rows are gone
        // (what any terminal does), in the renderer and the mirror alike.
        await startTui(page, 'sess-t370-c', 'T370C')
        await writeToTerminal(page, 'sess-t370-c', 'p')
        await expect.poll(async () => (await termText(page, 'sess-t370-c')).includes('banner: partial'), { timeout: 10_000 }).toBe(true)
        await page.waitForTimeout(300)
        const partial = await both(page, 'sess-t370-c')
        expect(Object.values(partial.renderer).every((count) => count === 0)).toBe(true)
        expect(Object.keys(partial.renderer).length).toBeGreaterThan(10)
        expect(partial.mirror).toEqual(partial.renderer)
        expect(await eventKinds(page, 'sess-t370-c')).not.toContain('screen-saved')
        await writeToTerminal(page, 'sess-t370-c', '\x03')
    })
})
