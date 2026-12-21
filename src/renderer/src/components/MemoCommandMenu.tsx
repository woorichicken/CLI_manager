import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { ChatCommand } from '../../../shared/conversation'
import { activeTrigger, mayNameCommand, rankCommands, type Trigger } from './ChatView/chatLib'

/**
 * `/` in the session memo (fb-1204 577a424b): the same command list the Chat box offers (`chat-commands`, the
 * session's agent — Claude's skills and commands, Codex's `$` skills), ranked the same way (rankCommands). Picking
 * one only writes `/name ` into the memo; nothing is sent. A session without an agent has no list, so no menu.
 */
/** The memo text with `choice` in place of the `/word` typed before the caret, and where the caret goes after it. */
export function insertMemoCommand(text: string, trigger: Extract<Trigger, { kind: 'slash' }>, caret: number, choice: ChatCommand): { text: string; caret: number } {
    const inserted = `${choice.trigger ?? '/'}${choice.name} `
    const end = Math.min(caret, text.length)
    return { text: `${text.slice(0, trigger.start)}${inserted}${text.slice(end)}`, caret: trigger.start + inserted.length }
}

export interface MemoCommands {
    open: boolean
    choices: ChatCommand[]
    selected: number
    /** Keys the menu takes while it is open; true when it took this one. */
    onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean
    choose: (index: number) => void
}

/**
 * The session's commands for the memo's reading view: asked when the view shows a `/word` or `$word`, and
 * again each time the view comes back — the agent may have started since, or a skill been installed.
 */
export function useMemoReadCommands(sessionId: string, text: string, reading: boolean): { commands: ChatCommand[] | null; codex: boolean } {
    const [commands, setCommands] = useState<ChatCommand[] | null>(null)
    const wanted = reading && mayNameCommand(text)
    useEffect(() => {
        if (!wanted) return
        let live = true
        window.api.listChatCommands(sessionId).then(
            (list) => live && setCommands(list),
            () => live && setCommands([])
        )
        return () => {
            live = false
        }
    }, [wanted, sessionId])
    useEffect(() => {
        if (!reading) setCommands(null)
    }, [reading, sessionId])
    return { commands, codex: commands?.some((command) => command.trigger === '$') ?? false }
}

export function useMemoCommands({ sessionId, text, caret, active, onPick }: {
    sessionId: string
    text: string
    caret: number
    /** the memo is open with its text box (not the reading view) */
    active: boolean
    onPick: (text: string, caret: number) => void
}): MemoCommands {
    const [commands, setCommands] = useState<ChatCommand[] | null>(null)
    const [index, setIndex] = useState(0)
    // Escape closes the menu until the text changes again (the memo stays open)
    const [dismissedFor, setDismissedFor] = useState<string | null>(null)
    // Codex' skills are `$`: a list that has them says this session's agent is Codex
    const codex = commands?.some((command) => command.trigger === '$') ?? false
    const typed = active ? activeTrigger(text, caret, codex) : null
    const wantsList = active && activeTrigger(text, caret, true)?.kind === 'slash'
    useEffect(() => {
        if (!wantsList || commands !== null) return
        let live = true
        window.api.listChatCommands(sessionId).then(
            (list) => live && setCommands(list),
            () => live && setCommands([])
        )
        return () => {
            live = false
        }
    }, [wantsList, commands, sessionId])
    // another session's list is not this one's; and each time the memo opens the list is asked again — the session
    // may have started its agent since, or a skill may have been installed
    useEffect(() => setCommands(null), [sessionId])
    useEffect(() => {
        if (!active) setCommands(null)
    }, [active])

    const trigger = typed?.kind === 'slash' && dismissedFor !== text ? typed : null
    const choices = trigger && commands ? rankCommands(commands, trigger, {}) : []
    const open = choices.length > 0
    const selected = Math.min(index, Math.max(0, choices.length - 1))
    useEffect(() => setIndex(0), [trigger?.query, trigger?.start])

    const choose = (at: number): void => {
        const choice = choices[at]
        if (!trigger || !choice) return
        const next = insertMemoCommand(text, trigger, caret, choice)
        onPick(next.text, next.caret)
    }

    const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
        // a Korean word still being put together owns its Enter and arrows
        if (!open || event.nativeEvent.isComposing) return false
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const step = event.key === 'ArrowDown' ? 1 : -1
            setIndex((selected + step + choices.length) % choices.length)
            return true
        }
        if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey) {
            event.preventDefault()
            choose(selected)
            return true
        }
        if (event.key === 'Escape') {
            event.preventDefault()
            setDismissedFor(text)
            return true
        }
        return false
    }

    return { open, choices, selected, onKeyDown, choose }
}

/** The list under the memo. Its rows keep the memo's text box focused (a blur would swap in the reading view). */
export function MemoCommandMenu({ sessionId, menu }: { sessionId: string; menu: MemoCommands }) {
    const list = useRef<HTMLDivElement>(null)
    useEffect(() => {
        list.current?.querySelector<HTMLElement>(`[data-index="${menu.selected}"]`)?.scrollIntoView({ block: 'nearest' })
    }, [menu.selected])
    if (!menu.open) return null
    return (
        <div
            ref={list}
            role="listbox"
            aria-label="Commands"
            data-testid="session-memo-commands"
            className="absolute left-0 right-0 top-full mt-1 max-h-56 overflow-y-auto py-1 bg-gray-900 border border-gray-700/60 rounded-md shadow-2xl text-xs"
        >
            {menu.choices.map((command, at) => (
                <button
                    key={`${command.trigger ?? '/'}${command.name}`}
                    id={`memo-command-${sessionId}-${at}`}
                    type="button"
                    role="option"
                    aria-selected={at === menu.selected}
                    data-index={at}
                    data-testid="session-memo-command"
                    data-name={command.name}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => menu.choose(at)}
                    className={`w-full flex items-baseline gap-2 px-2.5 py-1 text-left ${at === menu.selected ? 'bg-white/10' : 'hover:bg-white/5'}`}
                >
                    <span className="shrink-0 text-blue-300">{command.trigger ?? '/'}{command.name}</span>
                    {command.description && <span className="min-w-0 truncate text-gray-500">{command.description}</span>}
                </button>
            ))}
        </div>
    )
}
