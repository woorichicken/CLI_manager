import { test, expect, type Page } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

/**
 * T1802 — Settings › Hooks and a bot's screen with other Macs (parts only, a made-up window.api): a Mac that does not
 * answer holds nothing back, one that comes back is read again, and nothing on another Mac's hook can be pressed to change it.
 */
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { useRef, useState } from 'react'
import { TextHooksSettings } from '@r/components/Hooks/TextHooksSettings'
import { BotHooksSection, OtherMacBotHooks } from '@r/components/Bots/BotHooksSection'
const hook = (id, name, target, more = {}) => ({ id, name, target, enabled: true, when: ['start', 'compact'], text: 'Ask only these five.\\nThe rest: do it, then say so.', createdAt: 1,
    change: { what: 'added', via: 'app', at: 1 }, files: [], characters: 50, tooLong: false, leftOut: 0, sessions: 1, added: { week: 6, last: { at: Date.now(), when: 'compact', session: 'cli' } }, canUndo: false, ...more })
const mac = (id, name, reachable) => ({ id, name, reachable, hostIds: ['h-' + id], direct: true, older: false, asOf: null })
const listening = new Set()
const working = new Set()
window.asked = []
window.macs = [mac('june', 'June', true), mac('mini', 'Mini', false), mac('slow', 'Slow', true)]
window.catalog = () => listening.forEach((listen) => listen({ hosts: [] }))
window.sharedWork = () => working.forEach((listen) => listen())
window.answers = {}
window.held = {}
window.api = {
    getTextHooks: async () => { window.ownReads = (window.ownReads ?? 0) + 1; return { hooks: window.ownHooks ?? [] } }, onTextHooksChanged: () => () => {},
    getResourceMacs: async () => ({ here: 'MacBook', others: window.macs }),
    onHostCatalog: (listen) => { listening.add(listen); return () => listening.delete(listen) },
    onSharedWork: (listen) => { working.add(listen); return () => working.delete(listen) },
    getOtherMacTextHooks: (id) => {
        window.asked.push(id)
        if (window.answers[id] === 'held') return new Promise((resolve) => { window.held[id] = resolve })
        if (window.answers[id]) return Promise.resolve(window.answers[id])
        if (id === 'slow') return new Promise(() => {})
        if (id === 'mini' && !window.macs[1].reachable) return Promise.resolve({ ok: false, message: "Mini can't be reached." })
        return Promise.resolve(id === 'mini' ? { ok: true, hooks: [], unread: 0 } : { ok: true, unread: 1, hooks: [hook('a', 'Before asking', { bots: ['cli'] }), hook('b', 'Release notes', { tags: ['release'] }, { enabled: false })] })
    }
}
window.hook = hook
function Page() {
    const form = useRef(null)
    const [shown, setShown] = useState({ settings: true, active: true, hostId: 'h-june' })
    window.show = (more) => setShown((now) => ({ ...now, ...more }))
    return <div style={{ width: 620, padding: 16, background: '#1e1e1e' }}>
        {shown.settings && <TextHooksSettings openForm={form} onFormOpen={() => {}} />}
        <div id="bot"><OtherMacBotHooks bot="cli" hostId={shown.hostId} active={shown.active} /></div>
        <div id="own"><BotHooksSection bot="cli" active={shown.active} /></div>
    </div>
}
createRoot(document.getElementById('root')).render(<Page />)
`

test('T1802 another Mac\'s hooks: when, for whom and the whole text, and nothing to change them with', async () => {
    const { page, close } = await openComponentPage(ENTRY, { appStyles: true })
    try {
        const june = page.locator('[data-other-mac-hooks="June"]')
        const row = june.locator('[data-looked-at-hook="a"]')
        await expect(row.locator('[data-looked-at-hook-rule]')).toHaveText('A session starts · After compaction → cli (bot)')
        await expect(row.locator('[data-looked-at-hook-added]')).toHaveText('Added 6× this week · last just now in cli · for 1 open session')
        await row.locator('[data-looked-at-hook-open]').click()
        await expect(row.locator('[data-looked-at-hook-text]')).toHaveText('Ask only these five.\nThe rest: do it, then say so.', { useInnerText: true })
        await expect(june.locator('[data-looked-at-hook="b"] [data-looked-at-hook-off]')).toHaveText('Off')
        await expect(june).toContainText('1 hook there cannot be shown by this version.')
        await expect(june.locator('[role="switch"], [data-text-hook-remove], [data-text-hook-undo]')).toHaveCount(0)
        await expect(page.locator('[data-other-mac-hooks="Slow"]')).toContainText('Reading…')
        await expect(page.locator('#bot [data-looked-at-hook]')).toHaveCount(1)
        await expect(page.locator('#bot')).toContainText('Changed on June, in Settings › Hooks.')

        const mini = page.locator('[data-other-mac-hooks="Mini"]')
        await expect(mini).toContainText("Mini can't be reached.")
        const before = await page.evaluate(() => (window as any).asked.length)
        await page.evaluate(() => (window as any).catalog())
        await page.waitForTimeout(200)
        expect(await page.evaluate(() => (window as any).asked.length), 'a look that changed nothing asks no Mac').toBe(before)
        await page.evaluate(() => { const w = window as any; w.macs = w.macs.map((mac: any) => ({ ...mac, reachable: true })); w.catalog() })
        await expect(mini).toContainText('No hooks there.')
        await expect(row.locator('[data-looked-at-hook-open]'), 'what was opened stays open').toHaveAttribute('aria-expanded', 'true')
    } finally {
        await close()
    }
})

const asked = (page: Page): Promise<string[]> => page.evaluate(() => (window as any).asked.splice(0))
const run = (page: Page, code: string): Promise<unknown> => page.evaluate(code)
const answered = (name: string, target = "{ bots: ['cli'] }"): string => `{ ok: true, unread: 0, hooks: [hook('${name}', '${name}', ${target})] }`

test('T1802 a Remote hosts entry that leads to another Mac now: the bot behind it has that Mac\'s hooks', async () => {
    const { page, close } = await openComponentPage(ENTRY)
    try {
        const bot = page.locator('#bot')
        await expect(bot).toContainText('Before asking')
        await run(page, `show({ settings: false, hostId: 'h-alias' }); answers.june = 'held'; answers.mini = ${answered('Of the Mini')};
            macs = [{ ...macs[0], hostIds: ['h-june', 'h-alias'] }, { ...macs[1], reachable: true }]; catalog()`)
        await expect(bot).toContainText('Changed on June')
        await run(page, `macs = [{ ...macs[0], hostIds: ['h-june'] }, { ...macs[1], hostIds: ['h-mini', 'h-alias'] }]; catalog()`)
        await expect(bot).toContainText('Of the Mini')
        await expect(bot).toContainText('Changed on Mini')
        await run(page, `held.june(${answered('Late of June')})`)
        await page.waitForTimeout(100)
        await expect(bot).not.toContainText('June')
    } finally {
        await close()
    }
})

test('T1802 behind another tab nothing is read; in front again it is', async () => {
    const { page, close } = await openComponentPage(ENTRY)
    try {
        await expect(page.locator('#bot')).toContainText('Before asking')
        await run(page, 'show({ settings: false, active: false })')
        await page.waitForTimeout(100)
        await asked(page)
        const own = await run(page, 'ownReads')
        await run(page, "window.dispatchEvent(new Event('focus')); macs = macs.map((mac) => ({ ...mac, reachable: !mac.reachable })); catalog(); sharedWork()")
        await page.waitForTimeout(200)
        expect(await asked(page)).toEqual([])
        expect(await run(page, 'ownReads')).toBe(own)
        await expect(page.locator('#bot'), 'what was read stays').toContainText('Before asking')
        await run(page, 'show({ active: true })')
        await expect.poll(() => asked(page)).toContain('june')
    } finally {
        await close()
    }
})

test('T1802 a bot\'s screen says only what it knows: hooks by role, tag or session, unread ones and that Mac\'s problem', async () => {
    const { page, close } = await openComponentPage(ENTRY)
    try {
        await run(page, `show({ settings: false }); ownHooks = [hook('r', 'By role', { roles: ['lead'] })];
            answers.june = { ok: true, unread: 2, problem: 'Hooks are off in its settings file.', hooks: [hook('s', 'One session', { sessionIds: ['s-1'] }), hook('t', 'By tag', { tags: ['release'] })] };
            window.dispatchEvent(new Event('focus'))`)
        const bot = page.locator('#bot')
        await expect(bot).toContainText('2 more hooks go by role, tag or session: see Settings › Hooks.')
        await expect(bot).toContainText('2 hooks there cannot be shown by this version.')
        await expect(bot).toContainText('Hooks are off in its settings file.')
        await expect(bot.locator('[data-bot-hooks-empty]'), 'an unread one may name it').toHaveCount(0)
        await run(page, "answers.june = { ...answers.june, unread: 0 }; window.dispatchEvent(new Event('focus'))")
        await expect(bot).toContainText('No hook on June names cli or goes to every session.')
        await expect(page.locator('#own')).toContainText('No hook names cli or goes to every session.')
        await expect(page.locator('#own')).toContainText('1 more hook goes by role, tag or session: see Settings › Hooks.')
    } finally {
        await close()
    }
})

test('T1802 an app that closes while its terminals go on is told by the shared work only; other such news ask no Mac', async () => {
    const { page, close } = await openComponentPage(ENTRY)
    try {
        const june = page.locator('[data-other-mac-hooks="June"]')
        await expect(june).toContainText('Before asking')
        await asked(page)
        await run(page, 'for (let i = 0; i < 5; i++) sharedWork()')
        await page.waitForTimeout(200)
        expect(await asked(page)).toEqual([])
        await run(page, `answers.june = { ok: false, message: "June can't be reached." }; macs = macs.map((mac) => mac.id === 'june' ? { ...mac, reachable: false } : mac); sharedWork()`)
        await expect(june).toContainText("June can't be reached.")
        await run(page, `delete answers.june; macs = macs.map((mac) => mac.id === 'june' ? { ...mac, reachable: true } : mac); sharedWork()`)
        await expect(june).toContainText('Before asking')
    } finally {
        await close()
    }
})

test('T1802 a Mac that was away between two looks is read once more, and no more than that', async () => {
    const { page, close } = await openComponentPage(ENTRY)
    try {
        const june = page.locator('[data-other-mac-hooks="June"]')
        await expect(june).toContainText('Before asking')
        await run(page, "show({ hostId: 'none' })")
        await page.clock.install()
        const failing = `answers.june = { ok: false, message: "June did not answer." }; window.dispatchEvent(new Event('focus'))`
        await run(page, failing)
        await expect(june).toContainText('June did not answer.')
        await run(page, 'delete answers.june')
        await page.clock.fastForward(13_000)
        await expect(june).toContainText('Before asking')

        await run(page, failing)
        await expect(june).toContainText('June did not answer.')
        await page.clock.fastForward(13_000)
        await page.clock.runFor(100)
        await asked(page)
        await page.clock.fastForward(60_000)
        expect(await asked(page)).toEqual([])
    } finally {
        await close()
    }
})
