import { test, expect, type CDPSession } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1631 — The time on hover over a turn is the time that turn has in the zone, in the language and on the day it is read, however many turns
 * are drawn together. The real ChatTurn beside the plain Date calls, one call for each turn.
 */

const ENTRY = `
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { ChatTurn } from '@r/components/ChatView/ChatTurn'

const RealDate = Date
let now = 0
class PageDate extends RealDate {
    constructor(...args: unknown[]) { super(...((args.length ? args : [now]) as [number])) }
    static now(): number { return now }
}
;(globalThis as { Date: unknown }).Date = PageDate
const plain = (ts: string | null): string => {
    if (!ts || Number.isNaN(new RealDate(ts).getTime())) return ''
    const date = new RealDate(ts)
    const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    return date.toDateString() === new RealDate(now).toDateString() ? time : date.toLocaleDateString([], { month: 'numeric', day: 'numeric' }) + ' ' + time
}
const root = createRoot(document.getElementById('root')!)
let drawn = 0
Object.assign(window, {
    draw: (at: string, times: (string | null)[]) => {
        now = RealDate.parse(at)
        flushSync(() => root.render(<div key={++drawn}>{times.map((ts, index) => (
            <ChatTurn key={index} turn={index % 2 ? { role: 'assistant', ts, parts: [{ kind: 'text', text: 'said' }] } : { role: 'user', ts, parts: [{ kind: 'text', text: 'asked' }] }}
                last={false} working={false} waiting={false} agent="claude" index={index} />))}</div>))
        const shown = [...document.querySelectorAll('.chat-turn')].map((turn) => ((turn.getAttribute('data-role') === 'user' ? turn : turn.querySelector('.chat-turn-agent')) as HTMLElement).title)
        return { shown, plain: times.map(plain) }
    }
})
root.render(<p>ready</p>)
`

type Drawer = Window & { draw(at: string, times: (string | null)[]): { shown: string[]; plain: string[] } }
let view: ComponentPage
/** One for all: Chromium refuses a time zone from a second session while the first holds one. */
let system: CDPSession
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    system = await view.page.context().newCDPSession(view.page)
})
test.afterAll(async () => view.close())

const MINUTE = 60_000
const around = (iso: string): string[] => [-1500, -1441, -1, 0, 1, 59, 1439, 1441].map((minutes) => new Date(Date.parse(iso) + minutes * MINUTE).toISOString())
/** midnight of a new year in Seoul · the clocks going forward and back in New York · a leap day */
const MOMENTS = ['2026-12-31T15:00:00.000Z', '2026-03-08T07:00:00.000Z', '2026-11-01T06:00:00.000Z', '2028-02-29T00:00:00.000Z']

test('T1631 each turn has its own time and day, in the zone the page is in now', async () => {
    const seen = new Set<string>()
    const zones = ['Asia/Seoul', 'America/New_York', 'UTC', 'Asia/Kathmandu']
    for (const timezoneId of [...zones, zones[0]]) {
        await system.send('Emulation.setTimezoneOverride', { timezoneId })
        for (const moment of MOMENTS) {
            const times = [...around(moment), null, 'not a time']
            // a minute before and after it: the same turns, another "today"
            for (const read of [-1, 1]) {
                const { shown, plain } = await view.page.evaluate(([at, all]) => (window as unknown as Drawer).draw(at, all), [new Date(Date.parse(moment) + read * MINUTE).toISOString(), times] as const)
                expect(shown).toEqual(plain)
                expect(shown.slice(-2)).toEqual(['', ''])
                seen.add(shown.join())
            }
        }
    }
    // "today" changes between the two reads where the moment is midnight: the new year in Seoul, the leap day in UTC
    const midnights = 2
    expect(seen.size).toBe(zones.length * MOMENTS.length + midnights)
})

test('T1631 the same in other languages', async () => {
    const seen = new Set<string>()
    for (const locale of ['ko-KR', 'de-DE', 'ar-EG', 'fa-IR', 'th-TH', 'en-US']) {
        await system.send('Emulation.setLocaleOverride', { locale })
        const { shown, plain } = await view.page.evaluate(([at, all]) => (window as unknown as Drawer).draw(at, all), [MOMENTS[0], around(MOMENTS[0])] as const)
        expect(shown).toEqual(plain)
        seen.add(shown.join())
    }
    expect(seen.size).toBe(6)
})

test('T1631 the zone changes between two draws of one conversation: the second is in the new one', async () => {
    const times = around(MOMENTS[0])
    const drawIn = async (timezoneId: string): Promise<string[]> => {
        await system.send('Emulation.setTimezoneOverride', { timezoneId })
        return (await view.page.evaluate(([at, all]) => (window as unknown as Drawer).draw(at, all), [MOMENTS[0], times] as const)).shown
    }
    const seoul = await drawIn('Asia/Seoul')
    const utc = await drawIn('UTC')
    expect(utc).not.toEqual(seoul)
    expect(await drawIn('Asia/Seoul')).toEqual(seoul)
})
