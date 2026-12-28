import { test, expect } from '@playwright/test'
import { openComponentPage } from './fixtures/component-page'

const entry = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
const turns = ['[Notice] a', 'Acknowledged', 'Next question'].map((text, i) => ({
    role: i === 1 ? 'assistant' : 'user', parts: [{ kind:'text', text }], ts: null,
    via: i === 0 ? {kind:'api',client:'notice'} : undefined
}))
const root = createRoot(document.getElementById('root'))
window.draw = (kind, touch = false) => {
    const prompt = kind && {agent:'claude', kind, question:'Continue now?', context:[], options:[{index:0, number:1, label:'Proceed', selected:true}], multi:false, answerable:true, dialog:'d', signature:kind}
    const transport = {
        getConversation: async () => ({sessionId:'s',sessionName:'Test',conversationId:'c',agent:'claude',cwd:'/w',home:'/h',inputShown:true,working:!prompt,prompt,truncated:false,turns,totalTurns:3,queued:[],unsent:[],meta:null,suggestion:null,revision:1}),
        subscribe: () => () => {}, send: async () => ({status:'sent'}), listCommands:async()=>[], searchFiles:async()=>[],listBackgroundTasks:async()=>({tasks:[],moreRunning:0,serverTime:''}),getImage:async()=>null,openFile:()=>{},openLink:()=>{}
    }
    root.render(<ChatView key={String(kind)+touch} touch={touch} sessionId="s" transport={transport} preferences={{messageVisibility:{notice:'hide'}}} onOpenTerminal={()=>{}}/>)
}
window.draw('question')
`

test('T1898 folded messages and replies leave questions, approvals and work visible on desktop and phone', async () => {
    const { page, close } = await openComponentPage(entry)
    try {
        for (const touch of [false, true]) {
            for (const kind of ['question', 'permission', null]) {
                await page.evaluate(([kind, touch]) => (window as any).draw(kind, touch), [kind, touch])
                await expect(page.getByText('Next question')).toBeVisible()
                await expect(page.getByText('Acknowledged')).toHaveCount(0)
                const line = page.getByTestId('chat-hidden')
                await expect(line).toContainText('2 hidden')
                await expect(kind ? page.getByText('Continue now?') : page.getByTestId('chat-working')).toBeVisible()
                await line.getByRole('button', { name: 'Show' }).click()
                await expect(page.getByText('Acknowledged')).toBeVisible()
                await line.getByRole('button', { name: 'Collapse' }).click()
                await expect(page.getByText('Acknowledged')).toHaveCount(0)
            }
        }
    } finally {
        await close()
    }
})
