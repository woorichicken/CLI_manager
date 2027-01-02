import { joinMessages, splitReply, withQuotes, type FileComment } from '../../../../shared/replyTo'

/**
 * A draft per session (what it quotes in front of its words, `withQuotes`), kept while the app runs and across restarts
 * (localStorage `chat-drafts`) — switching sessions or views never loses one.
 * Outside the Composer so the view switch can move text in and out of it
 * (4b9cb0c2) while the Composer is not on screen; a mounted Composer hears it.
 */
const DRAFTS_KEY = 'chat-drafts'
const TARGETS_KEY = 'chat-draft-targets'
function readStrings(key: string, ifBroken: Record<string, string> = {}): Record<string, string> {
    try {
        const parsed = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ifBroken
        const entries = Object.entries(parsed).map(([id, value]) => [id, typeof value === 'string' ? value : ifBroken[id]] as const)
        return Object.fromEntries(entries.filter((entry): entry is [string, string] => entry[1] !== undefined))
    } catch {
        return ifBroken
    }
}
const unsaved = new Set<string>()
function store(key: string, held: Record<string, string>): void {
    // a draft whose conversation this window does not know keeps the one in storage
    const mine = Object.fromEntries([...unsaved].filter((id) => id in held || !(id in drafts)).map((id) => [id, held[id]]))
    const next = JSON.stringify({ ...readStrings(key, held), ...mine })
    if (next !== localStorage.getItem(key)) localStorage.setItem(key, next)
}
const drafts = readStrings(DRAFTS_KEY)
const targets = readStrings(TARGETS_KEY)

const sessionsWithFiles = new Set<string>()
let reported: string | undefined
/** So that no agent closes a session over a draft. A phone page has no `api`. */
function reportDrafts(): void {
    const ids = [...new Set([...Object.keys(drafts).filter((id) => String(drafts[id]).trim()), ...sessionsWithFiles])]
    if (ids.join() === reported) return
    reported = ids.join()
    globalThis.window?.api?.reportChatDrafts?.(ids)
}
reportDrafts()

/** Files wait in that session's box, on screen or not. */
export function noteDraftFiles(sessionId: string, held: boolean): void {
    if (held) sessionsWithFiles.add(sessionId)
    else sessionsWithFiles.delete(sessionId)
    reportDrafts()
}

export function readDraftTarget(sessionId: string): string | undefined {
    return drafts[sessionId] ? targets[sessionId] : undefined
}

// Keep the question across mounted views of this draft. Nothing from the card goes into storage.
const answerDialogs = new Map<string, string>()
export function readAnswerDialog(sessionId: string): string | undefined {
    return answerDialogs.get(sessionId)
}

type Listener = (text: string) => void
const listeners = new Map<string, Set<Listener>>()

export function readDraft(sessionId: string): string {
    return drafts[sessionId] ?? ''
}

/**
 * Saved, nobody told. A Composer's own keystrokes pass `from`, its own listener: the other Composers open on the
 * same session hear it, that one does not (it already shows it). The same session can be on screen twice — its Chat
 * in the main view and in the panel beside the Board or the Map — and without this the box not typed in keeps old
 * text: a message sent from one would stay in the other and go out a second time (#262 review 1).
 */
export function saveDraft(sessionId: string, text: string, from?: Listener, target?: string, dialog?: string | null): void {
    if (!text || !from || dialog === null) answerDialogs.delete(sessionId)
    else if (!drafts[sessionId] && dialog) answerDialogs.set(sessionId, dialog)
    if (text) {
        if (!drafts[sessionId] && targets[sessionId]) {
            const inStorage = readStrings(TARGETS_KEY, targets)[sessionId]
            if (inStorage) targets[sessionId] = inStorage
            else delete targets[sessionId]
        }
        if (target && !readDraftTarget(sessionId)) targets[sessionId] = target
        drafts[sessionId] = text
    } else {
        delete drafts[sessionId]
        delete targets[sessionId]
    }
    unsaved.add(sessionId)
    try {
        store(DRAFTS_KEY, drafts)
        store(TARGETS_KEY, targets)
        unsaved.clear()
    } catch {
        // storage blocked: the draft still lives in memory
    }
    reportDrafts()
    if (!from) return
    for (const listener of listeners.get(sessionId) ?? []) if (listener !== from) listener(text)
}

/** From outside the Composer (the view switch): saved, and a mounted Composer shows it. */
export function replaceDraft(sessionId: string, text: string, target?: string): void {
    saveDraft(sessionId, text, undefined, target)
    for (const listener of listeners.get(sessionId) ?? []) listener(text)
}

export function onDraftReplaced(sessionId: string, listener: Listener): () => void {
    let set = listeners.get(sessionId)
    if (!set) {
        set = new Set()
        listeners.set(sessionId, set)
    }
    set.add(listener)
    return () => {
        set.delete(listener)
        if (set.size === 0) listeners.delete(sessionId)
    }
}

/** Words already in the box stay first, these go under them — in the box on screen too, if there is one. */
export function addToDraft(sessionId: string, text: string): void {
    replaceDraft(sessionId, joinMessages(readDraft(sessionId), text))
}

export function commentInDraft(sessionId: string, comment: FileComment): void {
    const { reply, words } = splitReply(readDraft(sessionId))
    replaceDraft(sessionId, withQuotes({ reply, comment }, words))
}

/** No conversation has this id, so a draft with words for two of them asks before it goes to either. */
const SEVERAL_TARGETS = 'several'

/** Words that did not leave go back, before what was written meanwhile — into the box on screen too, if there is one. */
export function returnToDraft(sessionId: string, text: string, target?: string, gap?: string): void {
    const since = readDraftTarget(sessionId)
    if (target && since && since !== target) targets[sessionId] = SEVERAL_TARGETS
    replaceDraft(sessionId, joinMessages(text, readDraft(sessionId), gap), target)
}

/**
 * Puts text after `sessionId`'s saved draft without showing it: a queued message withdrawn for Edit
 * after the view moved to another session goes back to its own session, not into the box on
 * screen (round2 N01).
 */
export function appendDraft(sessionId: string, text: string): void {
    saveDraft(sessionId, joinMessages(readDraft(sessionId), text))
}
