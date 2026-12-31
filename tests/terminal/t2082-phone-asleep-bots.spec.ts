import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2082 — the phone lists no bot that is asleep until «Show bots that are asleep» is on, in List and in Work › List.
 * What waits for the person, or is being woken, stays listed; Work's find reaches every bot by name. The real parts of the
 * phone page, in a window of their own, with the Mac's answers made up here.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
import { PhoneSettingsMenu } from '@r/phone/PhoneSettingsMenu'
import { PhoneWorkPanel } from '@r/phone/PhoneWorkPanel'

window.fetch = () => new Promise(resolve => {
    window.failWake = () => resolve(new Response(JSON.stringify({ error: 'busy', message: 'The Mac is busy.' }), { status: 409 }))
})
const nothing = () => {}
function Page() {
    const [state, setState] = useState(null)
    window.show = setState
    if (!state) return <main />
    const { data, role } = state
    return <main>
        <PhoneSettingsMenu quickReplies={[]} quickRepliesOn={false} pinLastOn={false} drives={role === 'drive'} />
        <div data-testid="in-list"><PhoneBotsGroup data={data} macName="Studio" activeId={null} canDrive={role === 'drive'} onLead={nothing} onOpened={nothing} onItems={nothing} /></div>
        <div data-testid="in-work"><PhoneWorkPanel data={data} role={role} onClose={nothing} onOpen={nothing} onOpenBotSession={nothing} onChanged={nothing} /></div>
    </main>
}
createRoot(document.getElementById('root')).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
})
test.afterAll(async () => view.close())

const bot = (name: string, more: object = {}): object => ({ name, sessionId: null, needsYou: 0, todo: 0, ...more })
const elsewhere = (name: string, more: object = {}): object => bot(name, { hostId: 'attic', hostName: 'Attic', ...more })
const asleepOnly = { bots: [bot('willow', { todo: 3 }), bot('maple')], remoteBots: [elsewhere('cedar', { unavailable: 'asleep' })] }
const mixed = {
    sessions: [{ id: 'oak-1', name: 'oak', workspaceId: 'w', workspaceName: 'Grove', state: 'idle', bot: { name: 'oak' } }],
    bots: [...asleepOnly.bots, bot('birch', { needsYou: 2 }), bot('oak', { sessionId: 'oak-1', state: 'idle' })],
    remoteBots: [
        ...asleepOnly.remoteBots,
        elsewhere('hazel', { unavailable: 'asleep', needsYou: 1 }),
        elsewhere('aspen', { unavailable: 'offline' }),
        elsewhere('rowan', { unavailable: 'not_shown' })
    ]
}
const show = async (more: object, role = 'drive'): Promise<void> => {
    const data = { worksHere: true, sessionFolders: [], sessions: [], work: { turns: [], finished: [], checking: 0, otherBots: [] }, ...more }
    await view.page.evaluate((next) => (window as unknown as { show(next: object): void }).show(next), { data, role })
    await view.page.getByTestId('phone-work-view-list').click()
}

const part = (where: 'in-list' | 'in-work') => view.page.getByTestId(where)
const names = (where: 'in-list' | 'in-work'): Promise<Array<string | null>> =>
    part(where).getByTestId('phone-bot-row').evaluateAll((rows) => rows.map((row) => row.getAttribute('data-bot')))
const allAsleep = (where: 'in-list' | 'in-work') => part(where).getByTestId('phone-bots-all-asleep')
const toggleSetting = async (): Promise<void> => {
    await view.page.getByTestId('phone-settings-button').click()
    await view.page.getByTestId('phone-setting-asleep-bots').click()
    await view.page.getByTestId('phone-settings-button').click()
}

test('T2082 at first: only the bots that are awake, wait for the person or cannot be read', async () => {
    await show(mixed)
    expect(await names('in-list')).toEqual(['birch', 'oak', 'hazel', 'aspen', 'rowan'])
    expect(await names('in-work')).toEqual(['birch', 'oak'])
    await expect(view.page.getByTestId('phone-bots-all-asleep')).toHaveCount(0)
    await expect(part('in-list').locator('[data-bots-view="bots"]')).toHaveText('Bots3')
    await expect(part('in-work').getByTestId('phone-bots-toggle')).toHaveAttribute('data-count', '4')
})

for (const role of ['drive', 'watch']) test(`T2082 the switch acts at once in both lists and is kept: ${role}`, async () => {
    await show(mixed, role)
    await toggleSetting()
    expect(await names('in-list')).toEqual(['willow', 'maple', 'birch', 'oak', 'cedar', 'hazel', 'aspen', 'rowan'])
    expect(await names('in-work')).toEqual(['willow', 'maple', 'birch', 'oak'])

    await view.page.reload()
    await show(mixed, role)
    expect(await names('in-list')).toHaveLength(8)
    await view.page.getByTestId('phone-settings-button').click()
    await expect(view.page.getByTestId('phone-setting-asleep-bots')).toBeChecked()
    await view.page.getByTestId('phone-settings-button').click()

    await toggleSetting()
    expect(await names('in-list')).toEqual(['birch', 'oak', 'hazel', 'aspen', 'rowan'])
    await view.page.reload()
    await show(mixed, role)
    expect(await names('in-list')).toHaveLength(5)
})

test('T2082 all asleep: one line says so and where to turn them on; without bots nothing is drawn', async () => {
    await show(asleepOnly)
    for (const where of ['in-list', 'in-work'] as const) {
        expect(await names(where)).toEqual([])
        await expect(allAsleep(where)).toHaveText('All bots here are asleepPhone settings › Show bots that are asleep')
    }
    await part('in-list').getByTestId('phone-bots-toggle').click()
    await expect(allAsleep('in-list')).toHaveCount(0)
    await part('in-list').getByTestId('phone-bots-toggle').click()
    await toggleSetting()
    await expect(view.page.getByTestId('phone-bots-all-asleep')).toHaveCount(0)
    expect(await names('in-list')).toEqual(['willow', 'maple', 'cedar'])

    await show({ bots: [], remoteBots: [] })
    await expect(view.page.getByTestId('phone-bots')).toHaveCount(0)
})

test('T2082 a bot being woken, or that could not be, stays listed when nothing waits any more', async () => {
    await show({ bots: [bot('birch', { needsYou: 1 }), bot('maple')] })
    await part('in-list').locator('[data-bot="birch"]').click()
    await show({ bots: [bot('birch'), bot('maple')] })
    expect(await names('in-list')).toEqual(['birch'])
    await expect(part('in-list').getByTestId('phone-bot-sub')).toHaveText('Waking…')
    expect(await names('in-work')).toEqual(['birch'])
    await view.page.evaluate(() => (window as unknown as { failWake(): void }).failWake())
    for (const where of ['in-list', 'in-work'] as const) {
        await expect(part(where).getByTestId('phone-bot-problem')).toBeVisible()
        expect(await names(where)).toEqual(['birch'])
    }
})

test('T2082 Work finds a sleeping bot by its name with the switch off and on', async () => {
    await show(mixed)
    await view.page.getByTestId('phone-work-find').click()
    const find = view.page.getByTestId('phone-work-find-input')
    for (let time = 0; time < 2; time++) {
        await find.fill('map')
        expect(await names('in-work')).toEqual(['maple'])
        await expect(allAsleep('in-work')).toHaveCount(0)
        await find.fill('')
        expect(await names('in-work')).toHaveLength(time === 0 ? 2 : 4)
        await toggleSetting()
    }
})
