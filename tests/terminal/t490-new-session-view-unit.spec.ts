import './fixtures/memory-local-storage'
import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import os from 'os'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { TerminalSession, Workspace } from '../../src/shared/types'
import { newSessionOpensInChat } from '../../src/shared/agentCommand'
import * as mod from '../../src/renderer/src/hooks/useSessionViewMode'
import { applySettingsPatch, SETTING_RULES } from '../../src/main/settingsApi'

/**
 * T490 (unit, no Electron) — new sessions open on Chat by default (2026-12-16).
 *
 *  - `newSessionOpensInChat`: the template's «Open in» wins; unset, the app setting decides; nothing saved = Chat.
 *    Only a local Claude Code / Codex command can open on Chat — shells, other programs, agy, OpenCode and remote
 *    sessions stay on the terminal
 *  - `watchOpenInChatStart`: a session whose shell is in front at both checks goes back to its terminal; an agent in
 *    front, or the person choosing a view, ends the watch
 *  - the setting is open to the Control API (`newSessionView`: "chat" | "terminal")
 *  - Codex review: pressing Chat while on Chat is a choice; a view another window saved ends the watch; the Control
 *    API decides after the shell aliases are read (`cldy` → claude), as the sidebar's path does
 */

test('T490 the app default is Chat, a template choice wins, only local Claude Code / Codex qualify', () => {
    const alias = (name: string): string | undefined => (name === 'cldy' ? 'claude --model opus' : undefined)
    // nothing saved anywhere: Chat
    expect(newSessionOpensInChat({ command: 'claude' })).toBe(true)
    expect(newSessionOpensInChat({ command: 'codex' })).toBe(true)
    expect(newSessionOpensInChat({ command: 'cldy', resolveAlias: alias })).toBe(true)
    expect(newSessionOpensInChat({ command: 'claude --resume 00000000-0000-4000-8000-000000000001 --fork-session' })).toBe(true)
    // the app setting
    expect(newSessionOpensInChat({ command: 'claude', appView: 'chat' })).toBe(true)
    expect(newSessionOpensInChat({ command: 'claude', appView: 'terminal' })).toBe(false)
    expect(newSessionOpensInChat({ command: 'claude', appView: 'nonsense' })).toBe(true)
    // the template wins over it, both ways; an old template with no value follows the app
    expect(newSessionOpensInChat({ command: 'claude', templateOpenIn: 'terminal', appView: 'chat' })).toBe(false)
    expect(newSessionOpensInChat({ command: 'claude', templateOpenIn: 'chat', appView: 'terminal' })).toBe(true)
    expect(newSessionOpensInChat({ command: 'claude', templateOpenIn: undefined, appView: 'terminal' })).toBe(false)
    // the terminal fallback by kind
    for (const command of [undefined, '', 'echo hi', 'npm run dev', 'agy', 'opencode', 'cldy', 'zsh']) {
        expect(newSessionOpensInChat({ command }), String(command)).toBe(false)
    }
    expect(newSessionOpensInChat({ command: 'claude', remote: true })).toBe(false)
    expect(newSessionOpensInChat({ command: 'claude', remote: true, templateOpenIn: 'chat' })).toBe(false)
})

type Pending = { run: () => void; ms: number }

function fakeClock(): { schedule: (run: () => void, ms: number) => void; pending: Pending[]; fire: () => Promise<void> } {
    const pending: Pending[] = []
    return {
        pending,
        schedule: (run, ms) => void pending.push({ run, ms }),
        fire: async () => {
            const next = pending.shift()
            if (!next) throw new Error('nothing scheduled')
            next.run()
            await new Promise((resolve) => setImmediate(resolve))
        }
    }
}

test('T490 a Chat session whose agent never started goes back to its terminal', async () => {
    mod.applyOpenInChat([{ id: 'dead', openInChat: true }])
    const clock = fakeClock()
    let asked = 0
    mod.watchOpenInChatStart('dead', async () => (asked++, true), clock.schedule)
    expect(clock.pending.map((p) => p.ms)).toEqual([mod.OPEN_IN_CHAT_CHECKS_MS[0]])
    await clock.fire()
    // one shell sighting is not enough: a slow shell profile may still be typing the command
    expect(mod.getSessionViewMode('dead')).toBe('chat')
    expect(clock.pending.map((p) => p.ms)).toEqual([mod.OPEN_IN_CHAT_CHECKS_MS[1] - mod.OPEN_IN_CHAT_CHECKS_MS[0]])
    await clock.fire()
    expect(asked).toBe(2)
    expect(mod.getSessionViewMode('dead')).toBe('terminal')
    expect(clock.pending).toHaveLength(0)
})

test('T490 an agent in front, or the person choosing a view, ends the watch', async () => {
    mod.applyOpenInChat([{ id: 'alive', openInChat: true }])
    const alive = fakeClock()
    mod.watchOpenInChatStart('alive', async () => false, alive.schedule)
    await alive.fire()
    expect(alive.pending).toHaveLength(0)
    expect(mod.getSessionViewMode('alive')).toBe('chat')

    // went to the terminal and back to Chat before the second check: their choice stands
    mod.applyOpenInChat([{ id: 'chosen', openInChat: true }])
    const chosen = fakeClock()
    let asked = 0
    mod.watchOpenInChatStart('chosen', async () => (asked++, true), chosen.schedule)
    await chosen.fire()
    mod.setSessionViewMode('chosen', 'terminal')
    mod.setSessionViewMode('chosen', 'chat')
    await chosen.fire()
    expect(asked).toBe(1)
    expect(mod.getSessionViewMode('chosen')).toBe('chat')

    // the process list could not be read: nothing changes
    mod.applyOpenInChat([{ id: 'unread', openInChat: true }])
    const unread = fakeClock()
    mod.watchOpenInChatStart('unread', async () => { throw new Error('ps failed') }, unread.schedule)
    await unread.fire()
    expect(unread.pending).toHaveLength(0)
    expect(mod.getSessionViewMode('unread')).toBe('chat')
})

test('T490 the Control API may read and change newSessionView', () => {
    expect(SETTING_RULES.newSessionView.access).toBe('open')
    const set = applySettingsPatch({ theme: 'dark', fontSize: 14, defaultShell: 'zsh', defaultEditor: 'vscode' } as never, { newSessionView: 'terminal' })
    expect(set.ok && set.next.newSessionView).toBe('terminal')
    expect(set.ok && set.changed).toEqual(['newSessionView'])
    const cleared = applySettingsPatch({ newSessionView: 'terminal' } as never, { newSessionView: null })
    expect(cleared.ok && 'newSessionView' in cleared.next).toBe(false)
    const bad = applySettingsPatch(undefined, { newSessionView: 'gui' })
    expect(bad.ok).toBe(false)
    expect(!bad.ok && bad.code).toBe('bad_setting')
})

test('T490 pressing Chat while on Chat, or another window saving a view, ends the watch (Codex review)', async () => {
    mod.applyOpenInChat([{ id: 'pressed', openInChat: true }])
    const pressed = fakeClock()
    let asked = 0
    mod.watchOpenInChatStart('pressed', async () => (asked++, true), pressed.schedule)
    mod.setSessionViewMode('pressed', 'chat')
    await pressed.fire()
    expect(asked).toBe(0)
    expect(mod.getSessionViewMode('pressed')).toBe('chat')

    // the grid window keeps its own copy of the modes and saved Terminal for this session
    mod.applyOpenInChat([{ id: 'elsewhere', openInChat: true }])
    const elsewhere = fakeClock()
    mod.watchOpenInChatStart('elsewhere', async () => (asked++, true), elsewhere.schedule)
    const saved = JSON.parse(localStorage.getItem('session-view-modes') ?? '{}') as Record<string, string>
    delete saved.elsewhere
    localStorage.setItem('session-view-modes', JSON.stringify(saved))
    await elsewhere.fire()
    expect(asked).toBe(0)
})

function serviceWith(data: Record<string, unknown>, deps: Partial<ControlApiDeps>): ControlApiService {
    const quiet = new Proxy({}, { get: () => () => false })
    return new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals: Object.assign(new EventEmitter(), { events: new EventEmitter(), hasTerminal: () => false }),
        mirror: quiet,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet,
        ...deps
    } as unknown as ControlApiDeps)
}

const openedFlag = async (data: Record<string, unknown>): Promise<boolean | undefined> => {
    let session: TerminalSession | undefined
    await expect.poll(() => (session = ((data.workspaces as Workspace[]) ?? []).flatMap((w) => w.sessions ?? [])[0]) !== undefined).toBe(true)
    return session!.openInChat
}

test('T490 the Control API decides after the shell aliases are read (Codex review)', async () => {
    const aliases = new Map<string, string>()
    const late: Record<string, unknown> = { workspaces: [] }
    const service = serviceWith(late, {
        resolveAlias: (name) => aliases.get(name),
        aliasesReady: () => new Promise<void>((resolve) => setTimeout(() => (aliases.set('cldy', 'claude --model opus'), resolve()), 50))
    })
    void service.openSession({ path: os.tmpdir(), command: 'cldy', client: 't490' }).catch(() => undefined)
    expect(await openedFlag(late)).toBe(true)

    // without waiting (the code before the review) the alias is unknown and the session stayed on the terminal
    const early: Record<string, unknown> = { workspaces: [] }
    void serviceWith(early, { resolveAlias: (name) => aliases.get(name === 'cldy2' ? 'none' : name) })
        .openSession({ path: os.tmpdir(), command: 'cldy2', client: 't490' })
        .catch(() => undefined)
    expect(await openedFlag(early)).toBeUndefined()
})
