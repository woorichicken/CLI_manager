import { randomUUID } from 'crypto'
import type { ChatAgent, ConversationTurn } from '../shared/conversation'
import { findStarredTurn, isSameConversation, STAR_NOTE_MAX, wordsOf, type ConversationPlace, type ReadTurns, type StarReach, type StarredMessage, type StarReopenResult, type StarResult, type StarTurnRef } from '../shared/stars'
import { splitReply } from '../shared/replyTo'
import { userTurnWords } from '../renderer/src/components/ChatView/chatLib'
import { answerText, threadQuote } from '../renderer/src/components/ChatView/threadTurns'
import { maskSecretLines } from './maskSecrets'
import type { StarStore, StoredStar } from './StarStore'

/** The kept copy of one message; past this it is cut. */
export const STAR_TEXT_MAX = 20_000
/** Read well past the cut, so a secret across it is masked whole. */
const MASKED_AT_MOST = STAR_TEXT_MAX * 4
const CUT_MARK = '\n\n… (cut)'

export interface StarSession {
    name: string
    workspaceName: string
    remoteHost?: string
    cwd?: string
    command?: string
    claudeConfigDir?: string
}

export interface StarredMessagesDeps {
    store: StarStore
    conversation: (sessionId: string, ref: StarTurnRef) => { agent: ChatAgent; read: ReadTurns } | null
    session: (sessionId: string) => StarSession | null
    /** the open session that holds this conversation now */
    openSession: (conversation: ConversationPlace) => string | undefined
    hasRecord: (star: StoredStar) => boolean
    folderExists: (cwd: string) => boolean
    /** Opens the star's conversation in a new session; its id. */
    resume: (star: StoredStar) => Promise<string>
    changed: () => void
    now?: () => number
}

const failure = (error: unknown): { ok: false; message: string } => ({ ok: false, message: error instanceof Error ? error.message : String(error) })

const masked = (text: string): string => maskSecretLines(text.split('\n'), { joinLines: false }).lines.join('\n')

/** One line, masked before it is cut, as the kept words are. */
function keptNote(note: string): string {
    const line = masked(note.replace(/\s+/g, ' ').trim())
    return line.length <= STAR_NOTE_MAX ? line : line.slice(0, STAR_NOTE_MAX).replace(/[\uD800-\uDBFF]$/, '')
}

function keptText(turn: ConversationTurn): string {
    const written = turn.role === 'user' ? userTurnWords(turn) : answerText(turn)
    const text = masked(written.slice(0, MASKED_AT_MOST))
    if (text.length <= STAR_TEXT_MAX) return text
    return `${text.slice(0, STAR_TEXT_MAX).replace(/[\uD800-\uDBFF]$/, '')}${CUT_MARK}`
}

/** The stars on messages: made and taken off one at a time here, whichever window asks. */
export class StarredMessages {
    private readonly reopening = new Map<string, Promise<StarReopenResult>>()

    constructor(private readonly deps: StarredMessagesDeps) {}

    list(): StarredMessage[] {
        return this.deps.store.list().map(({ text: _text, command: _command, claudeConfigDir: _home, ...shown }) => shown)
    }

    /** The kept words, whole. Of the person's own message: without the answer it quotes, as Chat's Copy gives it. */
    text(id: string): string | null {
        const star = this.deps.store.get(id)
        if (!star) return null
        const { words } = splitReply(star.text)
        return star.role === 'user' && words.trim() ? words : star.text
    }

    star(sessionId: string, ref: StarTurnRef): StarResult {
        try {
            const target = this.deps.conversation(sessionId, ref)
            const session = this.deps.session(sessionId)
            if (!target || !session) return { ok: false, message: 'That message is no longer at this place in the conversation. Try again.' }
            const { agent, read } = target
            const { conversationId, turnIndex } = ref
            const turn = read.turns[turnIndex]
            const place = { conversationId, remoteHost: session.remoteHost }
            if (this.deps.store.list().some((star) => isSameConversation(star, place) && findStarredTurn(star, read) === turnIndex)) return { ok: true }
            const text = keptText(turn)
            if (!text.trim()) return { ok: false, message: 'That message has no words to keep.' }
            const { command } = session
            const star: StoredStar = {
                id: randomUUID(),
                starredAt: (this.deps.now ?? Date.now)(),
                agent,
                conversationId,
                role: turn.role,
                turnTs: turn.ts,
                turnIndex,
                words: wordsOf(turn),
                ...(turn.role === 'assistant' && turnIndex === read.turns.length - 1 ? { mayGrow: true as const } : {}),
                saidAt: turn.end_ts ?? turn.ts,
                preview: threadQuote(splitReply(text).words) || text.trim().slice(0, 240),
                text,
                sessionId,
                sessionName: masked(session.name),
                workspaceName: masked(session.workspaceName),
                ...(turn.via?.from ? { from: masked(turn.via.from) } : {}),
                ...(session.remoteHost ? { remoteHost: session.remoteHost } : {}),
                ...(session.cwd ? { cwd: session.cwd } : {}),
                ...(command && masked(command) === command ? { command } : {}),
                ...(session.claudeConfigDir ? { claudeConfigDir: session.claudeConfigDir } : {})
            }
            if (findStarredTurn(star, read) !== turnIndex) return { ok: false, message: 'This message cannot be told apart from the others in this conversation.' }
            this.deps.store.add(star)
            this.deps.changed()
            return { ok: true }
        } catch (error) {
            console.error('[stars] could not star a message', error)
            return failure(error)
        }
    }

    unstar(id: string): StarResult {
        return this.change(() => this.deps.store.remove(id))
    }

    note(id: string, note: string): StarResult {
        return this.change(() => {
            if (!this.deps.store.setNote(id, keptNote(note))) throw new Error('That star is no longer here.')
        })
    }

    restore(id: string): StarResult {
        return this.change(() => {
            if (!this.deps.store.restore(id)) throw new Error('That star is no longer here to put back.')
        })
    }

    reach(id: string): StarReach | null {
        const star = this.deps.store.get(id)
        if (!star) return null
        if (star.remoteHost) return 'remote'
        if (!this.deps.hasRecord(star)) return 'no-record'
        return star.cwd && this.deps.folderExists(star.cwd) ? 'closed' : 'no-folder'
    }

    reopen(id: string): Promise<StarReopenResult> {
        const star = this.deps.store.get(id)
        if (!star) return Promise.resolve({ ok: false, message: 'That star is no longer here.' })
        const open = this.deps.openSession(star)
        if (open) return Promise.resolve({ ok: true, sessionId: open })
        const running = this.reopening.get(star.conversationId)
        if (running) return running
        const reach = this.reach(id)
        if (reach !== 'closed' && reach !== null) return Promise.resolve({ ok: false, message: 'This conversation can no longer be opened again.', why: reach })
        const started = this.deps.resume(star)
            .then((sessionId): StarReopenResult => ({ ok: true, sessionId }), failure)
            .finally(() => this.reopening.delete(star.conversationId))
        this.reopening.set(star.conversationId, started)
        return started
    }

    private change(work: () => void): StarResult {
        try {
            work()
            this.deps.changed()
            return { ok: true }
        } catch (error) {
            console.error('[stars] could not save the starred messages', error)
            return failure(error)
        }
    }
}
