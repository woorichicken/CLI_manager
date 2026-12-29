import { expect, test } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

test('T2020 an answer already given in the session can be recorded without typing it again', async () => {
    const { app, page, close, received } = await openComponentPage(`
        import '@r/design/tokens.css'
        import { createRoot } from 'react-dom/client'
        import { ItemAskBox } from '@r/components/Checklists/ItemAskBox'
        window.api = { answerChecklistItem: async (...args) => { await window.toMain(...args); return {ok:true} } }
        createRoot(document.getElementById('root')).render(<div style={{width:420, padding:16}}>
            <ItemAskBox checklistId="list" itemId="item" ask={{ id:'question', text:'When should we publish?', replies:['Today', 'Tomorrow'], at:1 }} />
        </div>)
    `, { appStyles: true })
    try {
        for (const width of [1280, 900]) {
            await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 720), width)
            await page.waitForFunction(w => innerWidth === w, width)
            if (process.env.LISTS_SHOTS) await page.screenshot({ path: `${process.env.LISTS_SHOTS}/answer-${width}.png` })
        }
        const mark = page.getByRole('button', { name: 'Already answered in session' })
        expect(await mark.count()).toBe(1)
        await mark.click()
        await expect.poll(received).toEqual([['list', 'item', 'In session', 'question', 'record']])
    } finally { await close() }
})

test('T2020 a session-only mark can be reopened on its row without sending an answer', async () => {
    const { app, page, close, received } = await openComponentPage(`
        import '@r/design/tokens.css'
        import { createRoot } from 'react-dom/client'
        import { ChecklistItemRow } from '@r/components/Checklists/ChecklistItemRow'
        const item = { id: 'item', text: 'Deploy API', createdAt: 1, status: 'working',
            ask: { id: 'q', text: 'Proceed?', replies: ['Yes','No'], at: 1 },
            answer: { id: 'record', text: 'In session', recordedInSession: true, at: 2, client: 'app' } }
        const root = createRoot(document.getElementById('root'))
        const draw = () => root.render(<ul style={{ width: 460, padding: 20 }}>
            <ChecklistItemRow checklistId="list" item={{...item}} sessionNames={new Map()} ops={{}} here />
        </ul>)
        window.api = {
            answerChecklistItem: async () => { await window.toMain('sent'); return {ok:true} },
            reopenChecklistQuestion: async (...args) => {
                await window.toMain(...args); delete item.answer; item.status = 'needs_you'; draw(); return {ok:true}
            }
        }
        window.normal = () => { item.answer = {id:'sent', text:'Yes', at:3, client:'app'}; item.status='working'; draw() }
        draw()
    `, { appStyles: true })
    try {
        const mark = page.getByTestId('checklist-item-answer')
        await expect(mark).toBeVisible()
        for (const width of [1280, 900]) {
            await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 720), width)
            await page.waitForFunction(w => innerWidth === w, width)
            if (process.env.LISTS_SHOTS) await page.screenshot({ path: `${process.env.LISTS_SHOTS}/reopen-${width}.png` })
        }
        const reopen = page.getByRole('button', { name: 'Reopen question' })
        expect(await reopen.count()).toBe(1)
        await reopen.click()
        await expect.poll(received).toEqual([['list', 'item', 'record']])
        await expect(page.getByTestId('checklist-item-ask-text')).toHaveText('Proceed?')
        await expect(page.getByTestId('checklist-item-reply')).toHaveText(['Yes', 'No'])
        await page.evaluate('window.normal()')
        await expect(mark).toHaveText('Answered: Yes')
        await expect(reopen).toHaveCount(0)
    } finally { await close() }
})
