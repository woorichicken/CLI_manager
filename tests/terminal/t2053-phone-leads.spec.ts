import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

test('T2053 after scrolling, only a lead that actually moved rejects a quick tap', async () => {
    const view = await openComponentPage(`
        import { useState } from 'react'
        import { createRoot } from 'react-dom/client'
        import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
        const sessions = Array.from({ length: 30 }, (_, i) => ({ id: 's' + i, name: 'Lead ' + i, state: 'idle' }))
        localStorage.setItem('phone-bots-view', 'leads')
        function List() {
            const [change, setChange] = useState('')
            const [opened, open] = useState('')
            window.change = setChange
            const leads = sessions.map(s => ({ id: s.id, below: change && s.id === 's29' ? 1 : 0 }))
            if (change === 'move') leads.shift()
            return <><style>{'[data-phone-lead]{display:block;height:44px;width:100%}'}</style>
                <output>{opened}</output>
                <div style={{ height: 400, overflowY: 'auto', overflowAnchor: 'none' }}>
                    <PhoneBotsGroup data={{ sessions, leads }} activeId={null} canDrive onLead={s => open(s.id)}
                        onOpened={() => {}} onItems={() => {}} />
                </div></>
        }
        createRoot(document.getElementById('root')).render(<List />)
    `)
    try {
        const { page } = view
        const row = page.locator('[data-phone-lead="s10"]')
        await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(550)
        const change = async (kind: string) => {
            const y = (await row.boundingBox())!.y
            await page.evaluate(value => (window as unknown as { change(value: string): void }).change(value), kind)
            await page.waitForTimeout(100)
            const box = (await row.boundingBox())!
            await page.mouse.click(box.x + 20, box.y + 20)
            return box.y - y
        }
        expect(await change('below')).toBe(0)
        await expect(page.locator('output')).toHaveText('s10', { timeout: 1000 })
        await page.reload()
        await row.evaluate(el => el.scrollIntoView({ block: 'center' }))
        await page.waitForTimeout(550)
        expect(await change('move')).toBe(-44)
        await expect(page.locator('output')).toBeEmpty()
        await page.waitForTimeout(550)
        await row.click()
        await expect(page.locator('output')).toHaveText('s10')
    } finally {
        await view.close()
    }
})

test('T2053 Work keeps the remote tag at the right and truncates a sleeping bot’s long second line', async () => {
    const view = await openComponentPage(`
        import { createRoot } from 'react-dom/client'
        import '@r/phone/phone.css'
        import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
        const data = {
            sessions: [],
            bots: [{ name: 'atlas', sessionId: null, needsYou: 1, todo: 10 }],
            remoteBots: [{ name: 'brook', hostId: 'studio', hostName: 'Studio', sessionId: null, needsYou: 1, unavailable: 'asleep' }]
        }
        createRoot(document.getElementById('root')).render(<div style={{width: 258}}>
            <PhoneBotsGroup data={data} activeId={null} canDrive onOpened={() => {}} onItems={() => {}} />
        </div>)
    `, { appStyles: true })
    try {
        const { page } = view
        const sub = page.locator('[data-bot="atlas"] .phone-bot-sub')
        const style = await sub.evaluate(el => ({
            display: getComputedStyle(el).display, overflow: getComputedStyle(el).textOverflow,
            clipped: el.scrollWidth > el.clientWidth
        }))
        expect.soft(style).toEqual({ display: 'block', overflow: 'ellipsis', clipped: true })
        await expect(page.locator('[data-bot="brook"] > .phone-host-tag')).toHaveText('Studio', { timeout: 1000 })
    } finally {
        await view.close()
    }
})
