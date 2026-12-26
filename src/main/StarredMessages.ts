import { randomUUID } from 'crypto'
import type { ChatAgent, ConversationTurn } from '../shared/conversation'
import { findStarredTurn, isSameConversation, isSameMessage, STAR_NOTE_MAX, wordsOf, type ConversationPlace, type ReadTurns, type StarMoveResult, type StarReach, type StarredMessage, type StarReopenResult, type StarResult, type StarTurnRef } from '../shared/stars'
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
    turns: (sessionId: string, conversationId: string) => { agent: ChatAgent; read: ReadTurns } | null
    mayBeBehind?: (sessionId: string) => boolean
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

const listed = ({ text: _text, command: _command, claudeConfigDir: _home, ...shown }: StoredStar): StarredMessage => shown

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

type StarOnMessage = Omit<StoredStar, 'id' | 'starredAt' | 'note'>

const GONE = 'That star is no longer here.'
const MESSAGE_CHANGED = 'That message is no longer at this place in the conversation. Try again.'

function starOn({ agent, read }: { agent: ChatAgent; read: ReadTurns }, turnIndex: number, conversationId: string, sessionId: string, session: StarSession): StarOnMessage | string {
    const turn = read.turns[turnIndex]
    const text = keptText(turn)
    if (!text.trim()) return 'That message has no words to keep.'
    const { command } = session
    const star: StarOnMessage = {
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
    return findStarredTurn(star, read) === turnIndex ? star : 'This message cannot be told apart from the others in this conversation.'
}

/** The stars on messages: made and taken off one at a time here, whichever window asks. */
export class StarredMessages {
    private readonly reopening = new Map<string, Promise<StarReopenResult>>()
    private readonly beforeFirstMove = new Map<string, StoredStar>()

    constructor(private readonly deps: StarredMessagesDeps) {}

    list(): StarredMessage[] {
        return this.deps.store.list().map(listed)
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
            if (!target || !session) return { ok: false, message: MESSAGE_CHANGED }
            const { read } = target
            const { conversationId, turnIndex } = ref
            const place = { conversationId, remoteHost: session.remoteHost }
            if (this.deps.store.list().some((star) => isSameConversation(star, place) && findStarredTurn(star, read) === turnIndex)) return { ok: true }
            const made = starOn(target, turnIndex, conversationId, sessionId, session)
            if (typeof made === 'string') return { ok: false, message: made }
            this.deps.store.add({ ...made, id: randomUUID(), starredAt: (this.deps.now ?? Date.now)() })
            this.deps.changed()
            return { ok: true }
        } catch (error) {
            console.error('[stars] could not star a message', error)
            return failure(error)
        }
    }

    move(id: string, sessionId: string | null, goesOn: boolean, ref?: StarTurnRef): StarMoveResult {
        try {
            const star = this.deps.store.get(id)
            if (!star) return { ok: false, message: GONE }
            const session = sessionId === null ? null : this.deps.session(sessionId)
            if (sessionId === null || !session || session.remoteHost !== star.remoteHost) return { ok: false, message: 'Its session is closed. Open it again to move the star.' }
            if (ref && ref.conversationId !== star.conversationId) return { ok: false, message: 'That message is in another conversation.' }
            if (!ref && this.deps.mayBeBehind?.(sessionId)) return { ok: false, message: 'This Mac’s copy of the conversation may be behind. Try again once it has caught up.' }
            const target = ref ? this.deps.conversation(sessionId, ref) : this.deps.turns(sessionId, star.conversationId)
            if (!target) return { ok: false, message: ref ? MESSAGE_CHANGED : 'The conversation could not be read, so the star was left where it is.' }
            const { read } = target
            const turnIndex = ref ? ref.turnIndex : read.turns.findLastIndex((turn) => turn.role === 'assistant' && answerText(turn).trim() !== '')
            if (turnIndex < 0) return { ok: false, message: 'There is no answer in this conversation yet.' }
            if (findStarredTurn(star, read) === turnIndex) return { ok: false, message: ref ? 'The star is on this message already.' : 'The star is on the latest message already.' }
            if (this.deps.store.list().some((other) => other !== star && isSameConversation(other, star) && findStarredTurn(other, read) === turnIndex)) {
                return { ok: false, message: ref ? 'That message has a star of its own.' : 'The latest message has a star of its own.' }
            }
            const made = starOn(target, turnIndex, star.conversationId, sessionId, session)
            if (typeof made === 'string') return { ok: false, message: made }
            const moved: StoredStar = { ...made, id, starredAt: star.starredAt, ...(star.note ? { note: star.note } : {}) }
            const first = (goesOn ? this.beforeFirstMove.get(id) : undefined) ?? star
            this.deps.store.replace(moved)
            const canUndo = findStarredTurn(first, read) !== turnIndex && !isSameMessage(first, moved)
            if (canUndo) this.beforeFirstMove.set(id, first)
            else this.beforeFirstMove.delete(id)
            this.deps.changed()
            return { ok: true, canUndo, first: listed(first) }
        } catch (error) {
            console.error('[stars] could not move a star', error)
            return failure(error)
        }
    }

    undoMove(id: string, sessionId: string | null = null): StarResult {
        const star = this.deps.store.get(id)
        const first = this.beforeFirstMove.get(id)
        if (!star) return { ok: false, message: GONE }
        if (!first) return { ok: false, message: 'There is no move to undo.' }
        if (this.hasOtherStar(star, first, sessionId)) return { ok: false, message: 'The message it was on has a star of its own now.' }
        return this.change(() => {
            const { note: _before, ...back } = first
            this.deps.store.replace({ ...back, ...(star.note ? { note: star.note } : {}) })
            this.beforeFirstMove.delete(id)
        })
    }

    private hasOtherStar(star: StoredStar, first: StoredStar, sessionId: string | null): boolean {
        const others = this.deps.store.list().filter((other) => other !== star && isSameConversation(other, first))
        let read: ReadTurns | undefined
        try {
            if (sessionId !== null && this.deps.session(sessionId)?.remoteHost === first.remoteHost) read = this.deps.turns(sessionId, first.conversationId)?.read
        } catch (error) {
            console.error('[stars] could not read the conversation for an undo', error)
        }
        const place = read ? findStarredTurn(first, read) : -1
        return others.some((other) => isSameMessage(other, first) || (read !== undefined && place >= 0 && findStarredTurn(other, read) === place))
    }

    unstar(id: string): StarResult {
        return this.change(() => {
            this.deps.store.remove(id)
            for (const moved of this.beforeFirstMove.keys()) {
                if (!this.deps.store.get(moved) && !this.deps.store.canRestore(moved)) this.beforeFirstMove.delete(moved)
            }
        })
    }

    note(id: string, note: string): StarResult {
        return this.change(() => {
            if (!this.deps.store.setNote(id, keptNote(note))) throw new Error(GONE)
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
        if (!star) return Promise.resolve({ ok: false, message: GONE })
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
