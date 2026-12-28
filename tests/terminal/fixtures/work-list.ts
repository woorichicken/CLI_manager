import { test as base, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from '../helpers'

export const workTest = base.extend<{ work: LaunchResult }>({
    work: async ({}, use) => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-list-'))
        const bots = path.join(home, 'bots')
        fs.mkdirSync(path.join(bots, 'archive'), { recursive: true })
        fs.writeFileSync(path.join(bots, 'archive/SOUL.md'), '# archive')
        const sessions = [
            { id: 'plain', name: 'Weekly notes' },
            { id: 'studio', name: 'studio' },
            { id: 'review', name: 'review' },
            { id: 'child', name: '출시 일정 정리' },
            { id: '9bad8765', name: '화면 검토' }
        ]
        const ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Design', path: home, sessions }], {
            env: { CLIMANAGER_HOME: home },
            workView: 'list',
            settings: { portFilter: { enabled: true, minPort: 65535, maxPort: 65535 }, showHomeWorkspace: false, showBots: true, botsFolder: bots },
            config: { sessionRelations: ['child', '9bad8765'].map((to, at) => ({ from: 'studio', to, kind: 'opened', at: at + 1 })) }
        })
        try {
            const { app, page } = ctx
            await resizeMainWindow(app, 1200, 800)
            await app.evaluate(({ ipcMain }) => {
                const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: any[]) => any> })._invokeHandlers
                const workspaces = handlers.get('get-workspaces')!
                const mac = { host: 'studio-mac', hostName: 'Studio Mac', hostId: 'demo-mac' }
                const bots = [
                    { name: 'studio', displayName: '기획 팀', sessionId: 'studio', needsYou: 0, openItems: 0 },
                    { name: 'review', displayName: '검수 팀', sessionId: 'review', needsYou: 0, openItems: 0 }
                ]
                const agent = (id: string) => id === 'review' ? 'opencode' : 'claude'
                handlers.set('list-remote-bots', () => [{ ...mac, bots, problem: null }])
                handlers.set('get-workspaces', async (...args) => {
                    const list = await workspaces(...args)
                    for (const workspace of list) for (const s of workspace.sessions) {
                        if (bots.some(bot => bot.sessionId === s.id)) s.remote = {
                            host: mac.host, via: 'daemon', hostOwned: true, conversation: { agent: agent(s.id), id: s.id }
                        }
                    }
                    return list
                })
                const at = Date.now() - 60000
                handlers.set('peek-sessions', (_, ids: string[]) => ids.map(sessionId => ({
                    sessionId, state: 'idle', lastOutputAt: at, lastLine: sessionId === 'review' ? 'ctrl+p commands' : ''
                })))
                let reads = 0
                handlers.set('conversation-get', (_, id: string) => {
                    const late = id === 'studio' && reads++ === 0
                    const text = id === 'studio' ? '일정표를 만들었습니다. 금요일에 공유할까요?' : '검토를 마쳤습니다. 다음 화면도 볼까요?'
                    return {
                        sessionId: id, agent: agent(id), conversationId: id, remoteHost: mac.host,
                        ...(late ? { catchingUpWith: mac.hostName } : {}),
                        turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text: late ? 'Previous turn' : text }] }],
                        working: false, inputShown: true, totalTurns: 1, truncated: false, prompt: null, queued: [], meta: null, revision: 1
                    }
                })
                handlers.set('chat-send', (_, id, text) => {
                    if (text === 'question' || text === 'draft') return { status: 'rejected', reason: text === 'draft' ? 'input_busy' : 'awaiting_input', message: 'Blocked by ' + text }
                    if (text === 'uncertain') return { status: 'sent', notice: 'Check the session' }
                    return text === id ? { status: id === 'studio' ? 'queued' : 'sent' } : { status: 'rejected', message: 'Wrong recipient' }
                })
            })
            await page.evaluate(() => {
                const at = Date.now() - 60000
                localStorage.setItem('work-your-turn', JSON.stringify({ studio: { at }, review: { at: at - 1 }, plain: { at: at - 2 } }))
            })
            await page.reload()
            await page.getByTestId('sidebar-view-menu').click()
            await page.locator('[data-view-tab="board"]').click()
            await expect(page.locator('[data-work-bot="Studio Mac/studio"]')).toBeVisible()
            await use(ctx)
            expect(ctx.pageErrors).toEqual([])
        } finally {
            await closeApp(ctx)
            fs.rmSync(home, { recursive: true, force: true })
        }
    }
})
