import { expect, test, type Locator } from '@playwright/test'
import { join } from 'node:path'
import { MAC, PHONE } from './fixtures/chat-parts-page'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

const entry = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { Button } from '@r/components/ui'
import { PhoneTabBar } from '@r/phone/PhoneTabBar'
import { applyPhoneTheme } from '@r/phone/phoneTheme'
const query = new URLSearchParams(location.search)
const place = query.get('place')
const phone = place === 'phone'
if (phone) {
    document.body.classList.add('phone-body')
    applyPhoneTheme(query.get('theme') || 'dark')
}
const approval = query.has('approval')
localStorage.setItem('chat-zoom', query.get('zoom') || '1')
const at = '2026-01-01T00:00:00Z'
const text = (role, text) => ({ role, ts: at, parts: [{ kind: 'text', text }] })
const turns = [
    text('user', 'Check the notes and prepare the release summary. '.repeat(4)),
    text('assistant', Array.from({length: 32}, (_, i) => 'Section ' + (i+1) + '. The preview is ready for review.').join('\\n\\n'))
]
const choices = approval ? ['Yes', 'No'] : ['Use the new layout', 'Keep the current layout', 'Review later', 'Skip this section', 'Type your own answer']
const prompt = {
    agent: 'claude', kind: approval ? 'permission' : 'question',
    question: approval ? 'Do you want to proceed?' : 'Which layout should we use for the next version of the report? ' +
        'The first page includes a summary, a table of changes and a list of tasks for the next review. '.repeat(5),
    context: approval ? ['Bash command', ...Array.from({length: 36}, (_, i) => 'printf "Review item ' + (i + 1) + '"')] : [],
    steps: approval ? undefined : ['Format','Contents','Delivery'].map(label => ({label})),
    options: choices.map((label, index) => ({ label, index, number: index + 1, selected: !index, custom: index === 4,
        description: approval || index === 4 ? undefined : 'Show the summary, include the full list of changes and keep the notes for review. '.repeat(3) })),
    multi: false, answerable: true, signature: 'first', dialog: 'sample'
}
let update = () => {}
let revision = 1
const sent = []
const change = values => { Object.assign(prompt, values); revision++; update() }
const transport = {
    getConversation: async id => ({sessionId: id, sessionName: 'Sample', agent: 'claude', turns, totalTurns: turns.length,
        working: false, queued: [], unsent: [], prompt: {...prompt}, revision, truncated: false, suggestion: null}),
    subscribe: (_, notify) => { update = notify; return () => {} },
    answerPrompt: async (_, answer) => { sent.push(answer)
        if (query.has('changed')) {
            change({dialog: 'updated', signature: 'updated', question: 'Which version now?'})
            await new Promise(resolve => { window.refuse = resolve })
            return {status:'rejected', reason:'prompt_changed', message:'The question on screen changed. Look at it again before answering.'}
        }
        if (query.has('refuse')) return {status:'rejected', message:'The screen has changed. Answer in Terminal.'}
        change({ dialog: 'next-' + sent.length, signature: 'next-' + sent.length, question: 'Run the next command?' }); return {status:'answered'} },
    listCommands: async () => [], listBackgroundTasks: async () => ({tasks: []}), searchFiles: async () => [],
    getThreads: async () => [], subscribeThreads: () => () => {}
}
const moveHighlight = () => change({ signature: 'highlight', options: prompt.options.map(o => ({...o, selected:o.index===1})) })
Object.assign(window, { sent, change, moveHighlight, api: new Proxy({}, { get: () => () => () => {} }) })
const chat = <ChatView readOnly={query.has('watch')} preferences={{pinLastMessage:true}} sessionId="sample" transport={transport}
    fontSize={phone ? 15 : 14} phone={phone} touch={phone && !query.has('mouse')} onOpenThreadSession={phone ? () => {} : undefined}
    embedded={place === 'thread'} inPanel={place === 'side'} onOpenTerminal={() => {}} />
createRoot(document.getElementById('root')).render(phone
    ? <div className="phone-app phone-narrow" data-tabbar="shown">
        <PhoneTabBar active="list" treeOffered waiting={0} onTab={() => {}} />
        <main className="phone-main"><div className="phone-session"><header className="phone-header">Sample</header>
            <div className="phone-session-body">{chat}</div></div></main></div>
    : <div style={{position:'relative', width:'100vw', height:'calc(100vh - 200px)'}}>
        {chat}<div hidden><Button data-testid="reference">Sample</Button></div></div>)
`
type State = Window & { sent: unknown[]; change(values: object): void; moveHighlight(): void; refuse(): void }
let view: ComponentPage
let mobile: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(MAC + '\n' + entry, { appStyles: true })
    mobile = await openComponentPage(PHONE + '\n' + entry, { appStyles: true })
    for (const app of [view, mobile]) app.page.setDefaultTimeout(4000)
})
test.afterAll(async () => { await mobile?.close(); await view?.close() })

async function show(place: string, width: number, approval: boolean, zoom = 1, theme = 'dark', mouse = false, mode = '') {
    const { page } = place === 'phone' ? mobile : view
    await page.setViewportSize({ width, height: 860 })
    const url = new URL(page.url())
    url.search = 'place=' + place + '&zoom=' + zoom + '&theme=' + theme + (approval ? '&approval' : '') + (mouse ? '&mouse' : '') + mode
    await page.goto(url.href)
    const card = page.getByTestId('chat-prompt-card')
    await expect(card).toBeVisible()
    if (place !== 'thread') await expect(page.getByTestId('chat-pinned-last')).toBeVisible()
    return card
}

async function shot(name: string, app = view) {
    if (process.env.T2039_SHOTS) await app.page.screenshot({ path: join(process.env.T2039_SHOTS, name + '.png') })
}

async function hit(target: Locator) {
    await target.scrollIntoViewIfNeeded()
    return target.evaluate(el => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
}

test('T2039 the whole question and earlier turns can be scrolled separately', async () => {
    const { page } = view
    for (const [place, width] of [['main', 1200], ['side', 900], ['side', 740], ['thread', 640]] as const) {
        for (const zoom of [1, 1.5]) {
            const card = await show(place, width, false, zoom)
            const label = [place, width, zoom].join('-')
            await shot('question-' + label)
            const sizes = await card.evaluate(el => {
                const rect = el.getBoundingClientRect()
                const pin = document.querySelector('.chat-pinned-last')?.getBoundingClientRect()
                const talk = document.querySelector('.chat-scroll')!.getBoundingClientRect()
                return { talk: talk.height, top: rect.top, pin: pin?.bottom ?? 0, overflow: el.scrollWidth - el.clientWidth }
            })
            console.log(label, sizes)
            expect.soft(sizes.talk, label).toBeGreaterThanOrEqual(75)
            expect.soft(sizes.top, label).toBeGreaterThan(sizes.pin)
            expect.soft(sizes.overflow, label).toBeLessThanOrEqual(1)
            const pin = page.getByTestId('chat-pinned-last')
            if (sizes.pin && await pin.evaluate(el => el.querySelector('span')!.scrollHeight > el.querySelector('span')!.clientHeight)) {
                await pin.getByTestId('chat-pinned-last-toggle').click()
                if (await pin.getAttribute('data-expanded') === 'true') {
                    const bounds = (await pin.boundingBox())!
                    expect(bounds.y + bounds.height).toBeLessThan((await card.boundingBox())!.y)
                    await pin.getByTestId('chat-pinned-last-toggle').click()
                }
            }
            await card.hover()
            await page.mouse.wheel(0, 1800)
            await expect.poll(() => card.evaluate(el => el.scrollTop), { timeout: 1000 }).toBeGreaterThan(0)
            for (const target of [card.getByTestId('chat-prompt-custom-input'), card.getByTestId('chat-prompt-terminal'), card.getByTestId('chat-prompt-collapse')]) {
                expect.soft(await hit(target), label).toBe(true)
            }
            const talk = page.locator('.chat-scroll')
            const area = (await talk.boundingBox())!
            await page.mouse.move(area.x + 5, area.y + area.height - 8)
            await page.mouse.wheel(0, -5000)
            await expect.poll(() => talk.evaluate(el => el.scrollTop)).toBe(0)
            await expect(page.getByTestId('chat-user-text')).toBeInViewport()
        }
    }
})

test('T2039 approval actions fit the header and stay out of folded, unsafe and touch cards', async () => {
    for (const width of [1200, 900, 640, 390]) {
        const phone = width === 390
        const card = await show(phone ? 'phone' : 'side', width, true)
        const buttons = card.getByTestId('chat-prompt-quick')
        if (!phone) await expect(buttons.first()).toBeEnabled()
        await shot('approval-' + width, phone ? mobile : view)
        if (phone) {
            await expect(buttons).toHaveCount(0)
            const mouseCard = await show('phone', width, true, 1, 'light', true)
            await expect(mouseCard.getByTestId('chat-prompt-quick')).toHaveCount(0)
            continue
        }
        await expect(buttons).toHaveText(['Yes', 'No'])
        const border = (el: Element) => getComputedStyle(el).borderTopColor
        const standard = await view.page.getByTestId('reference').evaluate(border)
        expect.soft(await buttons.first().evaluate(el => getComputedStyle(el).getPropertyValue('--ds-line').trim())).not.toBe('')
        expect(standard).not.toBe(await view.page.getByTestId('reference').evaluate(el => getComputedStyle(el).color))
        for (const button of await buttons.all()) expect(await button.evaluate(border)).toBe(standard)
        const fold = card.getByTestId('chat-prompt-collapse')
        expect(await hit(buttons.last())).toBe(true)
        const right = (await buttons.last().boundingBox())!
        expect((await fold.boundingBox())!.x - right.x - right.width).toBeGreaterThanOrEqual(8)
        await fold.click()
        await expect(buttons).toHaveCount(0)
        await fold.click()
        await view.page.evaluate(() => (window as unknown as State).change({ answerable: false }))
        await expect(buttons).toHaveCount(0)
    }
})

test('T2039 no approval on scroll, a second click or a changed command under the pointer', async () => {
    const { page } = view
    const card = await show('side', 640, true, 1.5)
    const yes = card.getByTestId('chat-prompt-quick').first()
    const answers = () => page.evaluate(() => (window as unknown as State).sent)
    await expect(yes).toBeEnabled({ timeout: 1500 })
    const box = (await yes.boundingBox())!
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await card.hover()
    await page.mouse.wheel(0, 450)
    await expect.poll(() => card.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
    await page.mouse.wheel(0, -900)
    await expect.poll(() => card.evaluate(el => el.scrollTop)).toBe(0)
    await page.mouse.click(x, y)
    expect(await answers()).toEqual([])
    await expect(yes).toBeEnabled()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.evaluate(() => (window as unknown as State).change({ signature: 'changed', question: 'Use the new command?' }))
    await expect(card.getByTestId('chat-prompt-question')).toHaveText('Use the new command?')
    await page.mouse.up()
    await page.mouse.click(x, y)
    expect(await answers()).toEqual([])
    await expect(yes).toBeEnabled()
    await yes.dblclick()
    await expect(card.getByTestId('chat-prompt-question')).toHaveText('Run the next command?')
    await page.mouse.click(x, y)
    expect(await answers()).toEqual([{signature: 'changed', optionIndex: 0}])
    const no = card.getByTestId('chat-prompt-quick').last()
    await expect(no).toBeEnabled()
    await no.focus()
    await page.keyboard.press('Enter')
    await expect.poll(answers).toEqual([{signature: 'changed', optionIndex: 0}, {signature: 'next-1', optionIndex: 1}])
})

test('T2039 only short, plain, single-choice approvals have header actions', async () => {
    const card = await show('side', 640, true)
    const buttons = card.getByTestId('chat-prompt-quick')
    const options = ['Once', 'Always', 'Reject'].map((label, index) => ({ label, index }))
    const set = (values: object) => view.page.evaluate(v => (window as unknown as State).change(v), values)
    await set({ options })
    await expect(buttons).toHaveText(['Once', 'Always', 'Reject'])
    for (const change of [{multi: true}, {kind: 'question'}, {options: [...options, {label:'Fourth',index:3}]},
        {options: [options[0], {...options[1], custom:true}]}, {options:[options[0], {index:1, label:'Allow all future changes to this folder'}]}]) {
        await set(change)
        await expect(buttons).toHaveCount(0)
        await set({ options, kind:'permission', multi:false })
        await expect(buttons).toHaveCount(3)
    }
})

for (const width of [344, 390]) for (const theme of ['light', 'dark']) {
    test('T2039 phone question by touch, including the keyboard — ' + width + ' ' + theme, async () => {
        const { page } = mobile
        const cdp = await page.context().newCDPSession(page)
        const swipe = async (target: Locator, down: boolean) => {
            const rect = (await target.boundingBox())!
            const start = rect.y + rect.height - 8
            const stop = down ? rect.y + 6 : start - 60
            const point = (y: number) => [{ x: rect.x + rect.width / 2, y }]
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(down ? start : stop) })
            for (let i = 1; i <= 5; i++) {
                const y = stop + (start - stop) * (down ? 5 - i : i) / 5
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y) })
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        }
        try {
            await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
            const label = 'phone-' + width + '-' + theme
            const card = page.getByTestId('chat-prompt-card')
            const talk = page.locator('.chat-scroll')
            const pin = page.getByTestId('chat-pinned-last')
            const top = (el: Locator) => el.evaluate(node => node.scrollTop)
            for (const height of [860, 416]) {
                await show('phone', width, false, 1, theme)
                await page.evaluate(up => document.documentElement.toggleAttribute('data-keyboard', up), height === 416)
                await page.setViewportSize({ width, height })
                await shot(label + '-' + height, mobile)
                const bounds = (await card.boundingBox())!
                const pinned = (await pin.boundingBox())!
                const history = (await talk.boundingBox())!
                console.log(label, height, { card: bounds.height, talk: history.height, gap: bounds.y - pinned.y - pinned.height })
                expect.soft(history.y).toBeGreaterThanOrEqual(pinned.y + pinned.height)
                expect.soft(bounds.y).toBeGreaterThanOrEqual(history.y + history.height)
                expect.soft(history.height).toBeGreaterThanOrEqual(75)
                expect.soft(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
                const question = card.getByTestId('chat-prompt-question')
                await expect(question).toContainText('Which layout')
                expect(await question.evaluate(el => {
                    const r = el.getBoundingClientRect()
                    return el.contains(document.elementFromPoint(r.left + 8, r.top + 8))
                })).toBe(true)
                const initial = await top(talk)
                await swipe(card, true)
                await expect.poll(() => top(card)).toBeGreaterThan(0)
                expect(await top(talk)).toBe(initial)
                await swipe(talk, false)
                await expect.poll(() => top(talk)).toBeLessThan(initial)
            }
            const choices = card.getByTestId('chat-prompt-option')
            await expect(choices).toHaveCount(4)
            for (const [index, choice] of (await choices.all()).entries()) {
                expect(await hit(choice.locator('.chat-prompt-number'))).toBe(true)
                if (index === 0) await shot(label + '-choice', mobile)
            }
            const input = card.getByTestId('chat-prompt-custom-input')
            expect(await hit(input)).toBe(true)
            await input.fill('A new layout')
            await expect(input).toHaveValue('A new layout')
            await shot(label + '-input', mobile)
            expect(await page.evaluate(() => (window as unknown as State).sent)).toEqual([])
            await page.evaluate(() => (window as unknown as State).change({ steps: undefined }))
            await expect(input).toHaveCount(0)
            expect(await hit(page.locator('.chat-composer textarea'))).toBe(true)
            const zoomed = await show('phone', width, false, 1.5, theme)
            await shot(label + '-zoom', mobile)
            expect((await talk.boundingBox())!.height).toBeGreaterThanOrEqual(75)
            const band = (await pin.boundingBox())!
            expect((await talk.boundingBox())!.y).toBeGreaterThanOrEqual(band.y + band.height)
            await page.evaluate(() => document.documentElement.toggleAttribute('data-keyboard', true))
            await page.setViewportSize({ width, height: 416 })
            await shot(label + '-zoom-416', mobile)
            expect((await zoomed.boundingBox())!.height).toBeGreaterThanOrEqual(56)
            expect((await talk.boundingBox())!.height).toBeGreaterThanOrEqual(60)
            expect(await hit(zoomed.getByTestId('chat-prompt-custom-input'))).toBe(true)
        } finally {
            await cdp.detach()
        }
    })
}

const answers = () => view.page.evaluate(() => (window as unknown as State).sent)
const changePrompt = (values: object) => view.page.evaluate(change => (window as unknown as State).change(change), values)

test('T2039 a new dialog starts at the top but moving the highlight keeps the reading position', async () => {
    for (const [width, height] of [[1200, 800], [900, 600], [640, 500], [390, 760], [344, 640]]) {
        const phone = width < 400
        const app = phone ? mobile : view
        const card = await show(phone ? 'phone' : 'side', width, false)
        await app.page.setViewportSize({ width, height })
        const option = card.getByTestId('chat-prompt-option').last()
        await card.evaluate(el => { el.scrollTop = el.scrollHeight / 3 })
        const top = () => card.evaluate(el => el.scrollTop)
        const reading = await top()
        expect(reading).toBeGreaterThan(0)
        await app.page.evaluate(() => (window as unknown as State).moveHighlight())
        await expect(card.getByTestId('chat-prompt-option').nth(1)).toHaveClass(/is-selected/)
        expect(await top()).toBe(reading)
        await option.click()
        const title = card.getByTestId('chat-prompt-question')
        await expect(title).toHaveText('Run the next command?')
        await shot('next-' + width, app)
        expect.soft(await top(), String(width)).toBe(0)
        await expect.soft(title).toBeInViewport({ timeout: 300 })
    }
})

test('T2039 a refused approval shows its reason without moving options under the pointer', async () => {
    for (const action of ['quick', 'option']) {
        const card = await show('side', 900, true, 1, 'dark', false, '&refuse')
        const button = card.getByTestId('chat-prompt-' + action).first()
        await expect(button).toBeEnabled()
        await button.scrollIntoViewIfNeeded()
        const r = (await button.boundingBox())!
        await button.click()
        const error = card.getByRole('alert')
        await expect(error).toContainText('The screen has changed')
        await shot('refused-' + action)
        await expect.soft(error).toBeInViewport({ ratio: 1, timeout: 500 })
        expect.soft(await button.evaluate((el, box) => {
            const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            return el.contains(target) || !target?.closest('.chat-prompt-option')
        }, r)).toBe(true)
        await changePrompt({ dialog: 'another', signature: 'another', question: 'Run again?' })
        await expect(card).toContainText('Run again?')
        await expect.soft(error).toBeInViewport({ ratio: 1, timeout: 500 })
    }
})

test('T2039 a question change before Enter keeps the draft and focus in the card', async () => {
    const card = await show('side', 900, false)
    const input = card.getByTestId('chat-prompt-custom-input')
    await input.fill('Use')
    await changePrompt({ dialog: 'updated', signature: 'updated', question: 'Which version now?' })
    await expect(card).toContainText('Which version now?')
    await expect.soft(input).toBeFocused({ timeout: 500 })
    await view.page.keyboard.type(' both')
    await expect.soft(input).toHaveValue('Use both', { timeout: 500 })
    await expect(view.page.locator('.chat-composer textarea')).toHaveValue('')
    expect(await answers()).toEqual([])
    const fold = card.getByTestId('chat-prompt-collapse')
    await fold.click()
    await changePrompt({ dialog: 'last', signature: 'last', question: 'Another version?' })
    await expect(card).toContainText('Another version?')
    await expect(fold).toHaveAttribute('aria-expanded', 'false')
})

for (const action of ['custom', 'option', 'quick']) {
    test('T2039 a new question before the refusal keeps the answer and reason — ' + action, async () => {
        const width = action === 'custom' ? 900 : action === 'option' ? 640 : 1200
        const card = await show('side', width, action !== 'custom', 1, 'dark', false, '&changed')
        const input = card.getByTestId('chat-prompt-custom-input')
        if (action === 'custom') {
            await input.fill('Use both')
            await input.press('Enter')
        } else {
            await card.getByTestId('chat-prompt-' + action).first().click()
        }
        await expect(card.getByTestId('chat-prompt-question')).toHaveText('Which version now?')
        expect(await answers()).toEqual([action === 'custom' ? { signature: 'first', customText: 'Use both' } : { signature: 'first', optionIndex: 0 }])
        await expect(card.getByRole('alert')).toHaveCount(0)
        await view.page.evaluate(() => (window as unknown as State).refuse())
        const error = card.getByRole('alert')
        await expect.soft(error).toContainText('The question on screen changed', { timeout: 800 })
        await shot('changed-' + action + '-' + width)
        await expect.soft(error).toBeInViewport({ ratio: 1, timeout: 500 })
        expect(await card.evaluate(el => el.scrollTop)).toBe(0)
        if (action === 'custom') await expect(input).toHaveValue('Use both', { timeout: 500 })
    })
}

test('T2039 approval ignores presses begun while disabled, even if released after settling', async () => {
    const { page } = view
    const card = await show('side', 900, true)
    const yes = card.getByTestId('chat-prompt-quick').first()
    await expect(yes).toBeEnabled()
    const box = (await yes.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (const [delay, hold] of [[320, 120], [50, 500]]) {
        await changePrompt({ signature: String(delay), dialog: String(delay), question: 'Proceed ' + delay + '?' })
        await expect(card.getByTestId('chat-prompt-question')).toHaveText('Proceed ' + delay + '?')
        await page.waitForTimeout(delay)
        expect(await yes.isDisabled()).toBe(true)
        await page.mouse.down()
        await page.waitForTimeout(hold)
        await page.mouse.up()
        expect.soft(await answers()).toEqual([])
    }
})

test('T2039 approval presses cannot cross a command or signature change', async () => {
    const { page } = view
    const card = await show('side', 900, true)
    const yes = card.getByTestId('chat-prompt-quick').first()
    await expect(yes).toBeEnabled()
    await yes.hover()
    await page.mouse.down()
    await page.evaluate(() => (window as unknown as State).moveHighlight())
    await expect(yes).toBeDisabled()
    await expect(yes).toBeEnabled()
    await page.mouse.up()
    expect.soft(await answers()).toEqual([])
    await changePrompt({ context: [] })
    await expect(card.getByTestId('chat-prompt-context')).toHaveCount(0)
    const option = card.getByTestId('chat-prompt-option').first()
    await option.hover()
    await page.mouse.down()
    await changePrompt({ signature: 'other', dialog: 'other', question: 'Another command?' })
    await expect(card).toContainText('Another command?')
    await page.waitForTimeout(500)
    await page.mouse.up()
    expect.soft(await answers()).toEqual([])
    await expect(option).toBeEnabled()
})

test('T2039 approval ignores a held key across the change and the second click after settling', async () => {
    const { page } = view
    const card = await show('side', 900, true)
    const yes = card.getByTestId('chat-prompt-quick').first()
    await expect(yes).toBeEnabled()
    await yes.focus()
    await page.keyboard.down('Space')
    await changePrompt({ signature: 'space', dialog: 'space', question: 'Start again?' })
    await expect(card).toContainText('Start again?')
    await expect(yes).toBeEnabled()
    await page.keyboard.up('Space')
    expect(await answers()).toEqual([])
    await yes.focus()
    await page.keyboard.down('Enter')
    await expect(card).toContainText('Run the next command?')
    await expect(yes).toBeEnabled()
    await yes.focus()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await yes.hover()
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
    expect(await answers()).toEqual([{ signature: 'space', optionIndex: 0 }])
})

test('T2039 read-only approval has no header actions and its options are disabled', async () => {
    const card = await show('side', 900, true, 1, 'dark', false, '&watch')
    await expect(card.getByTestId('chat-prompt-quick')).toHaveCount(0)
    await expect(card.getByTestId('chat-prompt-option').first()).toBeDisabled()
})
