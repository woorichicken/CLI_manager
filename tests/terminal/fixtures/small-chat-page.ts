/** One chat with a question card, drawn as the Mac (`?place=mac&width=…`) or the phone (`?place=phone`) draws it. */
export const SMALL_CHAT = `
import { createRoot } from 'react-dom/client'
import { ChatView } from '@r/components/ChatView'
import { PhoneTabBar } from '@r/phone/PhoneTabBar'
import { applyPhoneTheme } from '@r/phone/phoneTheme'

const query = new URLSearchParams(location.search)
const phone = query.get('place') === 'phone'
if (phone) {
    document.body.classList.add('phone-body')
    applyPhoneTheme('dark')
}
const turns = [
    { role: 'user', ts: '2026-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'Prepare the report' }] },
    { role: 'assistant', ts: '2026-01-01T00:00:01Z', parts: [{ kind: 'text', text: 'Which one?' }] }
]
const labels = ['Short', 'Long', 'Type something.', 'Chat about this']
const prompt = {
    agent: 'claude', kind: 'question', question: 'How long should the report be?', context: [], multi: query.has('multi'), answerable: true, signature: 's', dialog: 'd',
    ...(query.has('steps') ? { steps: [{ label: 'Length', answered: false }, { label: 'Tone', answered: false }] } : {}),
    ...(query.has('multi') ? { submitRow: { label: 'Submit', index: 4 } } : {}),
    options: labels.map((label, index) => ({ label, index, number: index + 1, selected: !index, custom: index === 2, ...(query.has('multi') ? { checked: false } : {}) }))
}
const sent = []
const heard = new Set()
let asked = query.has('question') ? prompt : null
let revision = 1
let answerIt = () => {}
const ask = (change) => { asked = change && { ...prompt, ...change }; revision++; for (const tell of heard) tell() }
Object.assign(window, { sent, ask, answerNow: (result) => answerIt(result), api: new Proxy({}, { get: () => () => () => {} }) })
const transport = {
    getConversation: async (id) => ({ sessionId: id, sessionName: 'Sample', draftTarget: 'A', agent: 'claude', turns, totalTurns: 2, truncated: false, working: false, queued: [], unsent: [],
        prompt: asked, suggestion: null, revision,
        meta: { model: 'claude-sonnet', effort: 'high', mode: 'plan', context: { used: 90000, limit: 200000 } } }),
    subscribe: (_, tell) => { heard.add(tell); return () => heard.delete(tell) },
    send: async (_, text) => { sent.push(text); return { status: 'sent' } },
    answerPrompt: async (_, answer) => { sent.push(answer); return query.has('slow') ? new Promise((done) => { answerIt = done }) : { status: 'answered' } },
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getThreads: async () => [], subscribeThreads: () => () => {}
}
const chat = <ChatView sessionId="sample" transport={transport} preferences={{}} fontSize={phone ? 15 : 14} phone={phone} touch={phone} onOpenThreadSession={phone ? () => {} : undefined} onOpenTerminal={() => {}} />
createRoot(document.getElementById('root')).render(phone
    ? <div className="phone-app phone-narrow" data-tabbar="shown">
        <PhoneTabBar active="list" treeOffered waiting={0} onTab={() => {}} />
        <main className="phone-main"><div className="phone-session"><header className="phone-header">Sample</header><div className="phone-session-body">{chat}</div></div></main>
    </div>
    : <div style={{ position: 'relative', width: Number(query.get('width') ?? 900), height: 600 }}>{chat}</div>)
`
