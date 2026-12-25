import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1537 — Settings › Remote hosts › Check: the rows of an answer that is not whole show what the host said, and «Unknown» for the rest. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { CheckResult } from '@r/components/RemoteHosts/RemoteHostRow'

const known = { connected: true, cliManager: '1.62.0', cliManagerSessions: 'ok', tmux: 'tmux 3.8', claude: '2.1.356 (Claude Code)', claudeLogin: 'unknown', tookMs: 25000 }
const results = {
    late: { ...known, incomplete: true },
    earlier: { connected: true, incomplete: true, claudeLogin: 'unknown', tookMs: 25000 },
    tokens: { ...known, incomplete: true, claudeLogin: 'logged-in', codex: null, claudeTokens: [{ name: 'work', loggedIn: true }] },
    whole: { ...known, codex: null, claudeLogin: 'logged-in' }
}
createRoot(document.getElementById('root')!).render(<>{Object.entries(results).map(([id, result]) => <section key={id} id={id}><CheckResult result={result as never} hostName="Studio" /></section>)}</>)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

const says = async (id: string, rows: Record<string, string>): Promise<void> => {
    for (const [line, value] of Object.entries(rows)) await expect(view.page.locator(`#${id} [data-line="${line}"]`), line).toContainText(value)
}

test('T1537 what was answered is shown, the rest is «Unknown»', async () => {
    await says('late', {
        connection: 'Connected (25.0 s)', 'cli-manager': '1.62.0 · ready for sessions from this Mac', tmux: 'tmux 3.8', claude: '2.1.356 (Claude Code)',
        codex: 'Unknown', login: 'Unknown', tokens: 'Unknown'
    })
    await says('earlier', { connection: 'Connected (25.0 s)', 'cli-manager': 'Unknown', tmux: 'Unknown', claude: 'Unknown', codex: 'Unknown' })
    await says('tokens', { codex: 'Not installed', tokens: 'work ✓ · the rest not checked' })
})

test('T1537 an answer that is whole reads as before', async () => {
    await says('whole', { codex: 'Not installed', login: 'Logged in', tokens: 'None in ~/.config/climanager-tokens' })
})
