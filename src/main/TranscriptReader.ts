import { closeSync, existsSync, fstatSync, openSync, readFileSync, readdirSync, readSync, statSync } from 'fs'
import { open as openFile } from 'fs/promises'
import { join } from 'path'
import type { ChatAgent, ConversationMeta, ConversationTurn } from '../shared/conversation'
import { CLAUDE_IMAGE_REF } from './transcript/claudeTranscript'
import { inlineImageType } from './transcript/images'
import { foldMetadata } from './transcript/metadata'
import { createClaudeTranscriptParser } from './transcript/claudeTranscript'
import { codexOutputText, createCodexTranscriptParser } from './transcript/codexTranscript'
import { AGY_OUTPUT_REF, createAgyTranscriptParser, agyResultText } from './transcript/agyTranscript'
import type { TranscriptParser } from './transcript/records'
import { adaptOpencodeV2Message, OPENCODE_IMAGE_REF, OPENCODE_TOOL_REF, opencodeImages, opencodeMeta, opencodeToolText, opencodeTurns, type OpencodeMessage } from './transcript/opencodeTranscript'
import { MAX_SESSION_BYTES, MAX_SESSION_ROWS, hasSession as opencodeHasSession, lastMessages, image as opencodeImage, readSession as readOpencodeSession, toolOutput as opencodeToolOutput } from './transcript/opencodeStore'
import { claudeForks, followClaudeBranch, newClaudeBranch, type ClaudeBranch } from './transcript/claudeBranch'

/**
 * Reads an agent's own transcript file into chat turns, and keeps reading it
 * from where it stopped.
 *
 * Which file: the session's stored conversation id (`cliSessionId`, kept current
 * by the hook / `ClaudeSessionSync` / `CodexSessionLocator`). Claude writes
 * `<config dir>/projects/<cwd slug>/<id>.jsonl`; Codex writes
 * `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, and newer Codex
 * splits one thread over several `…-<id>_<segment>.jsonl` files.
 *
 * Only the bytes added since the last read are parsed: a turn's appends cost
 * what they add, not the file's size. The first read of a very large file
 * (transcripts of 200MB exist on this Mac) starts `MAX_FIRST_READ_BYTES` from
 * its end, so the chat opens in about a second; the turns before are reported
 * as missing (`truncated`), not guessed.
 */

/** How much of a file the first read takes, from its end. */
export const MAX_FIRST_READ_BYTES = 16 * 1024 * 1024
/** One read() call's buffer. */
const CHUNK_BYTES = 1024 * 1024
const STATUS_TAIL_BYTES = 256 * 1024
const WORK_TAIL_BYTES = 256 * 1024
const WORK_GROWTH = 4
/** How often one Work read starts over because another file took the place of the one it was reading. */
const WORK_REREADS = 2
/** Codex can start a new rollout segment mid-thread: look for new files this often. */
const RELOCATE_MS = 10_000

export interface TranscriptRead {
    /** every turn the parser holds, oldest first */
    turns: ConversationTurn[]
    truncated: boolean
    /** the parser took new bytes (or started over) since the previous read */
    changed: boolean
    /** model · effort · context as the records read so far name them */
    meta: ConversationMeta | null
}

export type WorkRead = TranscriptRead & { complete: boolean; ancestors: string[] }

/** Chunk of a backward search for one record (`findRecord`). */
const FIND_CHUNK_BYTES = 4 * 1024 * 1024
/** A record longer than this is not looked for (a line that long would be a corrupt file). */
const MAX_RECORD_BYTES = 64 * 1024 * 1024
/** Whole tool output handed back at most (the rest is in the file). */
const MAX_TOOL_OUTPUT_CHARS = 2_000_000

export function displayedToolOutput(text: string): string {
    return text.length > MAX_TOOL_OUTPUT_CHARS ? `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… (${text.length.toLocaleString()} characters in all)` : text
}

export interface TranscriptReaderDeps {
    /** by the `key` a conversation is read under: its session may keep it in a folder of its own */
    claudeConfigDir: (key?: string) => string
    codexHome: () => string
    /** Antigravity CLI's data folder (`~/.gemini/antigravity-cli`); without it no agy conversation is found */
    agyHome?: () => string
    /** OpenCode's store (`~/.local/share/opencode/opencode.db`); without it no OpenCode session is found */
    opencodeStore?: () => string | null
    /** Tests shrink it; the app uses MAX_FIRST_READ_BYTES. */
    firstReadBytes?: number
    /** Tests shrink it so a record straddles chunks; the app uses FIND_CHUNK_BYTES. */
    findChunkBytes?: number
    /** Tests set 0 so a new Codex rollout is looked for on every read; the app uses RELOCATE_MS. */
    relocateMs?: number
    pinnedFile?: (conversationId: string, key?: string) => string | undefined
}

/** One file of a conversation, and how many of its bytes belong to it (a Codex cut); all when absent. */
interface Segment {
    path: string
    end?: number
}

/** A Codex history chain is not followed further than this (ovis historyChain). */
const MAX_CHAIN_DEPTH = 32
/** A rollout's first line is its session_meta: read at most this much of it. */
const ROLLOUT_HEADER_BYTES = 256 * 1024

interface FileCursor {
    path: string
    /** bytes of the file that belong to the conversation (a Codex cut): no further is read */
    end?: number
    offset: number
    /** bytes after the last newline: a line still being written */
    carry: Buffer
    /**
     * What was read last, to tell an append from a replacement: the file's inode and modification
     * time, and the bytes just before `offset`. A file replaced by one of the same length (or
     * rewritten in place, longer) passes a size check alone (F12).
     */
    ino?: number
    mtimeMs?: number
    mark?: Buffer
}

/** Bytes before the read position compared on the next read (`FileCursor.mark`). */
const MARK_BYTES = 64

interface ReadState {
    agent: ChatAgent
    id: string
    files: FileCursor[]
    locatedAt: number
    parser: TranscriptParser
    truncated: boolean
    turns: ConversationTurn[] | null
    meta: ConversationMeta | null
    /**
     * Claude only: the conversation's branch (a /rewind leaves the turns it went back over in the
     * file, F10), where the read began (`floor`), and the forks the parser was last fed without.
     */
    branch: ClaudeBranch | null
    floor: number
    forksKey: string
    missingParent?: boolean
}

/** Claude's folder name for a project: every character that is not a letter or digit becomes "-". */
export function claudeProjectSlug(cwd: string): string {
    return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

const UUID_LIKE = /^[0-9A-Za-z-]{8,64}$/

/** An OpenCode session as last read: its rows are rewritten in place, so it is read whole when its signature moves. */
interface OpencodeState {
    snapshot?: OpencodeMessage[]
    id: string
    signature: string
    turns: ConversationTurn[]
    meta: ConversationMeta | null
}

function readOpencodeCopy(file: string, id: string, known?: string) {
    if (!existsSync(file)) return null
    const stat = statSync(file)
    if (!stat.size || stat.size > MAX_SESSION_BYTES) return null
    const signature = `copy:${file}:${stat.ino}:${stat.mtimeMs}:${stat.size}`
    if (signature === known) return { kind: 'unchanged' as const, signature }
    const snapshot = JSON.parse(readFileSync(file, 'utf8'))
    if (!Array.isArray(snapshot) || snapshot[0] !== id || !Array.isArray(snapshot[1]) || snapshot[1].length > MAX_SESSION_ROWS) return null
    const messages: OpencodeMessage[] = snapshot[1].map((row: unknown) => {
        if (!Array.isArray(row) || typeof row[0] !== 'string') throw new Error('Invalid OpenCode message')
        const [mid, data, blocks, kind, created] = row
        const parts = Array.isArray(blocks) ? blocks.map(asRecord) : undefined
        return kind === null ? { id: mid, data: asRecord(data), parts: parts ?? [] }
            : adaptOpencodeV2Message(mid, kind, asRecord(data), created, parts)
    })
    return { kind: 'session' as const, signature, messages, end: messages.length }
}

function fileIdentity(file: string) {
    const stat = statSync(file, { throwIfNoEntry: false })
    return stat ? [file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] : [file]
}

export class TranscriptReader {
    private readonly states = new Map<string, ReadState>()
    private readonly opencodeStates = new Map<string, OpencodeState>()
    /** id → files, so a scan of every project folder happens once per conversation */
    private readonly located = new Map<string, string[]>()
    /** lines before a Codex cut, by file identity and cut: the bytes before a cut never change */
    private readonly linesBeforeCut = new Map<string, number>()

    constructor(private readonly deps: TranscriptReaderDeps) {}

    /** The transcript files of a conversation, in order; [] when none is on disk. */
    locate(agent: ChatAgent, id: string, cwd?: string, key?: string): string[] {
        const pinned = this.deps.pinnedFile?.(id, key)
        if (pinned !== undefined) return existsSync(pinned) ? [pinned] : []
        return this.localFiles(agent, id, cwd, key)
    }

    /** The conversation's file in its own project folder, asked of the disk now: no scan, nothing remembered. */
    claudeFileAt(id: string, cwd: string, key?: string): string | undefined {
        const pinned = this.deps.pinnedFile?.(id, key)
        if (!pinned && !UUID_LIKE.test(id)) return undefined
        const file = pinned ?? join(this.deps.claudeConfigDir(key), 'projects', claudeProjectSlug(cwd), `${id}.jsonl`)
        return existsSync(file) ? file : undefined
    }

    workVersion(key: string, agent: ChatAgent, id: string, cwd?: string, ancestors: string[] = []): string | undefined {
        if (agent === 'opencode' && this.deps.pinnedFile?.(id, key) === undefined) return undefined
        const files = this.locate(agent, id, cwd, key)
        if (!files.length) return undefined
        return JSON.stringify([agent, id, cwd, [...files, ...ancestors].map(fileIdentity)])
    }

    copyVersion(key: string, id: string): string {
        const file = this.deps.pinnedFile?.(id, key)
        return JSON.stringify([id, file && fileIdentity(file)])
    }

    async *workReads(key: string, agent: ChatAgent, id: string, cwd?: string): AsyncGenerator<WorkRead, void, 'full' | 'more' | undefined> {
        if (agent === 'opencode') {
            const read = this.read(key, agent, id, cwd)
            if (read) yield { ...read, complete: true, ancestors: [] }
            return
        }
        const segments = this.segments(key, agent, id, cwd)
        if (!segments.length) return
        const ancestors = segments.slice(0, -1).map(segment => segment.path)
        const max = this.deps.firstReadBytes ?? MAX_FIRST_READ_BYTES
        let rereads = 0
        for (let budget = Math.min(WORK_TAIL_BYTES, max); ; ) {
            const state = this.freshState(agent, id, segments)
            const chunks = this.feed(state, budget)
            while (!chunks.next().done) await new Promise<void>(resolve => setImmediate(resolve))
            if (rereads < WORK_REREADS && state.files.some(wasReplaced)) {
                rereads++
                await new Promise<void>(resolve => setImmediate(resolve))
                continue
            }
            const complete = !state.truncated || budget === max
            if (complete || !state.missingParent) {
                const tail = state.files.map(cursor => cursor.carry.toString('utf8')).join('')
                const next = yield { turns: state.parser.snapshot(tail), meta: state.meta, truncated: state.truncated, changed: true, complete, ancestors }
                if (next === 'full') budget = max
            }
            if (complete) return
            budget = Math.min(budget * WORK_GROWTH, max)
            await new Promise<void>(resolve => setImmediate(resolve))
        }
    }

    /** Keep the prompt for attribution. A status check must not consume the Chat reader's next update. */
    statusTurns(key: string, agent: ChatAgent, id: string, cwd?: string): ConversationTurn[] | undefined {
        if (agent === 'opencode') {
            const copy = this.deps.pinnedFile?.(id, key)
            if (copy === undefined) return opencodeTurns(lastMessages(this.deps.opencodeStore?.() ?? null, id))
            if (!existsSync(copy) || statSync(copy).size > STATUS_TAIL_BYTES) return undefined
        }
        const file = this.locate(agent, id, cwd, key).at(-1)
        if (!file) return undefined
        const tail = new TranscriptReader({ ...this.deps, firstReadBytes: STATUS_TAIL_BYTES, pinnedFile: () => file })
        return tail.read(key, agent, id, cwd)?.turns
    }

    private localFiles(agent: ChatAgent, id: string, cwd?: string, sessionKey?: string): string[] {
        if (agent === 'opencode') {
            const store = this.deps.opencodeStore?.() ?? null
            return store !== null && opencodeHasSession(store, id) ? [store] : []
        }
        if (!UUID_LIKE.test(id)) return []
        const key = `${agent}:${id}`
        const cached = this.located.get(key)
        if (cached && cached.length > 0 && cached.every((file) => existsSync(file))) {
            if (agent === 'claude') return cached
        }
        const files = agent === 'claude' ? this.locateClaude(id, cwd, sessionKey) : agent === 'agy' ? this.locateAgy(id) : this.locateCodex(id)
        if (files.length > 0) this.located.set(key, files)
        return files
    }

    /**
     * The conversation's turns, reading only what was added since the last call
     * for this `key` (a terminal session id). Null when no file is found.
     */
    read(key: string, agent: ChatAgent, id: string, cwd?: string): TranscriptRead | null {
        if (agent === 'opencode') {
            this.states.delete(key)
            return this.readOpencode(key, id)
        }
        // the same terminal ran OpenCode before: its state must not answer this agent's images and outputs
        this.opencodeStates.delete(key)
        let state = this.states.get(key)
        let restarted = false
        if (!state || state.agent !== agent || state.id !== id) {
            const segments = this.segments(key, agent, id, cwd)
            if (segments.length === 0) {
                this.states.delete(key)
                return null
            }
            state = this.freshState(agent, id, segments)
            this.states.set(key, state)
        } else if (agent === 'codex' && Date.now() - state.locatedAt >= (this.deps.relocateMs ?? RELOCATE_MS)) {
            this.located.delete(`${agent}:${id}`)
            const segments = this.segments(key, agent, id, cwd)
            state.locatedAt = Date.now()
            const current = state.files
            const appended = segments.length >= current.length && current.every((cursor, i) => cursor.path === segments[i].path && cursor.end === segments[i].end)
            if (appended) {
                for (const segment of segments.slice(current.length)) current.push({ ...segment, offset: 0, carry: Buffer.alloc(0) })
            } else if (segments.length > 0) {
                // a backtrack or fork started a rollout that continues another cut: what was read
                // reads otherwise now — start over (F11)
                state = this.freshState(agent, id, segments)
                this.states.set(key, state)
                restarted = true
            }
        }

        let changed = restarted
        try {
            changed = this.advance(state)
        } catch (error) {
            // The file was replaced or cut (a rewrite, a /clear on another build): start over once.
            const code = (error as NodeJS.ErrnoException).code
            if (code !== 'SHRUNK') throw error
            const segments = this.segments(key, agent, id, cwd)
            if (segments.length === 0) {
                this.states.delete(key)
                return null
            }
            state = this.freshState(agent, id, segments)
            this.states.set(key, state)
            this.advance(state)
            changed = true
        }
        if (changed || state.turns === null) {
            const tail = state.files.map((cursor) => cursor.carry.toString('utf8')).join('')
            state.turns = state.parser.snapshot(tail)
            changed = true
        }
        return { turns: state.turns, truncated: state.truncated, changed, meta: state.meta }
    }

    /** An OpenCode session from its store: unchanged rows answer from memory (a signature query, ~2ms). */
    private readOpencode(key: string, id: string): TranscriptRead | null {
        const known = this.opencodeStates.get(key)
        const pinned = this.deps.pinnedFile?.(id, key)
        const signature = known?.id === id ? known.signature : undefined
        const read = pinned !== undefined ? readOpencodeCopy(pinned, id, signature)
            : readOpencodeSession(this.deps.opencodeStore?.() ?? null, id, signature)
        if (read?.kind === 'unchanged' && known) return { turns: known.turns, truncated: false, changed: false, meta: known.meta }
        if (read?.kind !== 'session') {
            this.opencodeStates.delete(key)
            // too large to read on the main thread: the chat keeps the terminal, as for a missing one
            return null
        }
        const state: OpencodeState = { id, signature: read.signature, turns: opencodeTurns(read.messages, read.end), meta: opencodeMeta(read.messages, read.end) }
        if (pinned !== undefined) state.snapshot = read.messages
        this.opencodeStates.set(key, state)
        return { turns: state.turns, truncated: false, changed: true, meta: state.meta }
    }

    /**
     * A picture the transcript holds inline, by the ref the parser gave it (`<entry uuid>:<block>`
     * for a prompt's picture, `<entry uuid>:<block>:<part>` for one a tool returned), as a data: URL.
     * Claude only: the Codex reader names no pictures it can read back. Null when not found.
     */
    async image(key: string, ref: string): Promise<string | null> {
        const opencode = this.opencodeStates.get(key)
        if (opencode) {
            if (opencode.snapshot) {
                const match = OPENCODE_IMAGE_REF.exec(ref)
                if (!match) return null
                const message = opencode.snapshot.find((row) => row.id === match[1])
                const image = message && opencodeImages(message)[Number(match[2])]
                return image ? `data:${image.media_type};base64,${image.data}` : null
            }
            const found = opencodeImage(this.deps.opencodeStore?.() ?? null, opencode.id, ref)
            return found ? `data:${found.mediaType};base64,${found.data}` : null
        }
        const state = this.states.get(key)
        const match = CLAUDE_IMAGE_REF.exec(ref)
        if (!state || state.agent !== 'claude' || !match) return null
        const [, uuid, first, second] = match
        const entry = await this.findRecord(state.files.map((cursor) => cursor.path), `"${uuid}"`, (value) => value.uuid === uuid)
        const content = asRecord(entry?.message).content
        if (!Array.isArray(content)) return null
        let block: unknown = content[Number(first)]
        if (second !== undefined) {
            const inner = asRecord(block).content
            block = Array.isArray(inner) ? inner[Number(second)] : undefined
        }
        const source = asRecord(asRecord(block).source)
        const type = inlineImageType(source.media_type, source.data)
        return type && typeof source.data === 'string' ? `data:${type};base64,${source.data}` : null
    }

    /**
     * The whole output of a tool call the chat cut (`output_ref`: Claude's `tool_use_id`, Codex's
     * `call_id`). Null when not found.
     */
    async toolOutput(key: string, ref: string): Promise<string | null> {
        const opencode = this.opencodeStates.get(key)
        if (opencode) {
            let text: string | null
            if (opencode.snapshot) {
                const match = OPENCODE_TOOL_REF.exec(ref)
                if (!match) return null
                const block = opencode.snapshot.find((row) => row.id === match[1])?.parts[Number(match[2])]
                text = block?.type === 'tool' ? opencodeToolText(block) : null
            } else text = opencodeToolOutput(this.deps.opencodeStore?.() ?? null, opencode.id, ref)
            if (text === null) return null
            return displayedToolOutput(text)
        }
        const state = this.states.get(key)
        if (!state || !/^[\w.:-]{1,200}$/.test(ref)) return null
        const files = state.files.map((cursor) => cursor.path)
        let text: string | null = null
        if (state.agent === 'claude') {
            const entry = await this.findRecord(files, `"${ref}"`, (value) => {
                const content = asRecord(value.message).content
                return Array.isArray(content) && content.some((block) => asRecord(block).tool_use_id === ref)
            })
            const content = asRecord(entry?.message).content
            const block = Array.isArray(content) ? content.find((item) => asRecord(item).tool_use_id === ref) : undefined
            text = resultText(asRecord(block).content)
        } else if (state.agent === 'agy') {
            const step = AGY_OUTPUT_REF.exec(ref)
            if (!step) return null
            const index = Number(step[1])
            const entry = await this.findRecord(files, `"step_index":${index},`, (value) => value.step_index === index && value.type === 'GENERIC')
            text = typeof entry?.content === 'string' ? agyResultText(entry.content) : null
        } else {
            const entry = await this.findRecord(files, `"${ref}"`, (value) => {
                const payload = asRecord(value.payload)
                return payload.call_id === ref && typeof payload.type === 'string' && payload.type.endsWith('_output')
            })
            const recorded = asRecord(entry?.payload).output
            const output = asRecord(recorded).content ?? recorded
            text = typeof output === 'string' || Array.isArray(output) ? codexOutputText(output) : null
        }
        if (text === null) return null
        return displayedToolOutput(text)
    }

    /**
     * The newest record holding `needle` (a quoted id — written with or without a space after the
     * key's colon) that `accept` takes, searched from the end of the last
     * file backwards (the chat asks for recent things). Reads in 4MB chunks off the main thread's
     * event loop; a 200MB transcript is about a second when the record is at its start.
     */
    private async findRecord(files: string[], needle: string, accept: (value: Record<string, unknown>) => boolean): Promise<Record<string, unknown> | null> {
        const wanted = Buffer.from(needle)
        for (let fileIndex = files.length - 1; fileIndex >= 0; fileIndex--) {
            let handle
            try {
                handle = await openFile(files[fileIndex], 'r')
            } catch {
                continue
            }
            try {
                let position = (await handle.stat()).size
                const isCut = startsInHole(files[fileIndex])
                // bytes of a line that started before the chunk now read
                let tail = Buffer.alloc(0)
                while (position > 0) {
                    const start = Math.max(0, position - (this.deps.findChunkBytes ?? FIND_CHUNK_BYTES))
                    let chunk = Buffer.alloc(position - start)
                    await handle.read(chunk, 0, chunk.length, start)
                    const hole = isCut ? chunk.lastIndexOf(0) : -1
                    if (hole >= 0) chunk = chunk.subarray(hole + 1)
                    position = hole >= 0 ? 0 : start
                    const data = tail.length > 0 ? Buffer.concat([chunk, tail]) : chunk
                    let complete = data
                    if (position > 0) {
                        const newline = data.indexOf(0x0a)
                        if (newline < 0) {
                            if (data.length > MAX_RECORD_BYTES) return null
                            tail = data
                            continue
                        }
                        complete = data.subarray(newline + 1)
                        tail = data.subarray(0, newline + 1)
                    } else {
                        tail = Buffer.alloc(0)
                    }
                    // newest line first
                    let end = complete.length
                    while (end > 0) {
                        const lineStart = complete.lastIndexOf(0x0a, end - 1)
                        const line = complete.subarray(lineStart + 1, end)
                        end = lineStart < 0 ? 0 : lineStart
                        if (line.indexOf(wanted) < 0) continue
                        try {
                            const value = asRecord(JSON.parse(line.toString('utf8')))
                            if (accept(value)) return value
                        } catch {
                            // a cut or corrupt line: keep looking
                        }
                    }
                }
            } finally {
                await handle.close()
            }
        }
        return null
    }

    /** Whether a conversation is held for `key`, with a place in its file that is read on from. */
    holds(key: string): boolean {
        return this.states.has(key)
    }

    forget(key: string): void {
        this.states.delete(key)
        this.opencodeStates.delete(key)
    }

    private freshState(agent: ChatAgent, id: string, segments: Segment[]): ReadState {
        return {
            agent,
            id,
            files: segments.map((segment) => ({ ...segment, offset: 0, carry: Buffer.alloc(0) })),
            locatedAt: Date.now(),
            parser: agent === 'claude' ? createClaudeTranscriptParser() : agent === 'agy' ? createAgyTranscriptParser() : createCodexTranscriptParser(),
            truncated: false,
            turns: null,
            meta: null,
            branch: agent === 'claude' ? newClaudeBranch() : null,
            floor: 0,
            forksKey: '[]'
        }
    }

    /** Feeds every file's new complete lines to the parser. True when anything was fed. */
    private advance(state: ReadState): boolean {
        return this.feed(state).next().value
    }

    private *feed(state: ReadState, workBytes?: number): Generator<false, boolean> {
        let fed = false
        const firstRead = state.files.every((cursor) => cursor.offset === 0)
        // On a first read, only the newest MAX_FIRST_READ_BYTES of the whole thread are taken.
        let budget = firstRead ? workBytes ?? this.deps.firstReadBytes ?? MAX_FIRST_READ_BYTES : Infinity
        const stats = state.files.map((cursor) => (existsSync(cursor.path) ? statSync(cursor.path) : null))
        // a Codex segment's bytes past its cut belong to turns a backtrack discarded
        const sizes = stats.map((stat, i) => Math.min(stat?.size ?? 0, state.files[i].end ?? Infinity))
        if (firstRead) {
            // Spend the budget from the last file backwards.
            const skipTo = new Map<number, number>()
            for (let i = state.files.length - 1; i >= 0; i--) {
                const size = sizes[i]
                if (budget >= size) {
                    budget -= size
                    continue
                }
                skipTo.set(i, size - budget)
                for (let j = i - 1; j >= 0; j--) skipTo.set(j, sizes[j])
                budget = 0
                break
            }
            if (state.files.length === 1 && !skipTo.size && startsInHole(state.files[0].path)) skipTo.set(0, 0)
            for (const [index, start] of skipTo) {
                state.files[index].offset = start
                // Mid-line start: the bytes up to the next newline are a cut record.
                state.files[index].carry = Buffer.alloc(0)
                if (start < sizes[index]) this.skipToNextLine(state.files[index])
                state.truncated = true
            }
            state.floor = state.files[0]?.offset ?? 0
        }

        for (let i = 0; i < state.files.length; i++) {
            const cursor = state.files[i]
            const size = sizes[i]
            const stat = stats[i]
            if (size < cursor.offset || (stat && cursor.offset > 0 && this.replaced(cursor, stat))) {
                const error = new Error('transcript shrank or was replaced') as NodeJS.ErrnoException
                error.code = 'SHRUNK'
                throw error
            }
            if (stat) {
                cursor.ino = stat.ino
                cursor.mtimeMs = stat.mtimeMs
            }
            if (size === cursor.offset) continue
            while (cursor.offset < size) {
                const lineStart = cursor.offset - cursor.carry.length
                const end = workBytes === undefined ? size : Math.min(size, cursor.offset + Math.max(WORK_TAIL_BYTES, cursor.carry.length))
                const before = cursor.offset
                const bytes = this.readLines(cursor, end)
                if (workBytes === undefined) this.keepMark(cursor)
                if (bytes.length > 0) {
                    if (state.branch && i === 0 && this.followBranch(state, bytes, lineStart)) {
                        this.refeedWithoutForks(state, cursor, workBytes === undefined)
                    } else {
                        const text = bytes.toString('utf8')
                        state.parser.write(text)
                        if (workBytes === undefined) state.meta = foldMetadata(text, state.agent, state.meta)
                    }
                    fed = true
                } else if (cursor.carry.length > 0) {
                    // only a partial line arrived: the snapshot's preview shows it
                    fed = true
                }
                if (cursor.offset === before) break
                if (workBytes !== undefined && (cursor.offset < size || i < state.files.length - 1)) yield false
            }
        }
        return fed
    }

    /**
     * The file at the cursor's path is not the one read so far: another inode, or — changed since —
     * the bytes before the read position differ (rewritten in place).
     */
    private replaced(cursor: FileCursor, stat: { ino: number; mtimeMs: number }): boolean {
        if (cursor.ino !== undefined && stat.ino !== cursor.ino) return true
        if (cursor.mtimeMs === stat.mtimeMs || !cursor.mark || cursor.mark.length === 0) return false
        const now = Buffer.alloc(cursor.mark.length)
        const fd = openSync(cursor.path, 'r')
        try {
            const length = readSync(fd, now, 0, now.length, cursor.offset - cursor.mark.length)
            return length !== now.length || !now.equals(cursor.mark)
        } finally {
            closeSync(fd)
        }
    }

    /** Keeps the bytes before the cursor, for `replaced`. */
    private keepMark(cursor: FileCursor): void {
        const length = Math.min(MARK_BYTES, cursor.offset)
        const mark = Buffer.alloc(length)
        if (length === 0) {
            cursor.mark = mark
            return
        }
        const fd = openSync(cursor.path, 'r')
        try {
            const read = readSync(fd, mark, 0, length, cursor.offset - length)
            cursor.mark = mark.subarray(0, read)
        } finally {
            closeSync(fd)
        }
    }

    /**
     * Follows the Claude branch over complete lines starting at byte `start` of the file. True when
     * the forks it hides changed: the parser, fed what is no longer on the branch, starts over.
     */
    private followBranch(state: ReadState, bytes: Buffer, start: number): boolean {
        const branch = state.branch!
        for (let offset = 0; offset < bytes.length; ) {
            const newline = bytes.indexOf(0x0a, offset)
            const end = newline < 0 ? bytes.length : newline
            const previous = branch.last
            const row = followClaudeBranch(branch, bytes.subarray(offset, end), start + offset, start + end + 1, state.floor)
            if (state.truncated && previous !== null) {
                const { type, parentUuid: direct, logicalParentUuid } = asRecord(row)
                const parentUuid = direct === null ? logicalParentUuid : direct
                if ((type === 'user' || type === 'system') && typeof parentUuid === 'string' && !branch.ends.has(parentUuid)) state.missingParent = true
            }
            offset = end + 1
        }
        const key = JSON.stringify(claudeForks(branch).filter(([, end]) => end > state.floor))
        if (key === state.forksKey) return false
        state.forksKey = key
        return true
    }

    /** A fresh parser fed the file from the read's start to the cursor, without the hidden forks. */
    private refeedWithoutForks(state: ReadState, cursor: FileCursor, withMetadata = true): void {
        const forks = JSON.parse(state.forksKey) as [number, number][]
        const end = cursor.offset - cursor.carry.length
        const kept: Buffer[] = []
        const fd = openSync(cursor.path, 'r')
        try {
            let from = state.floor
            const take = (to: number): void => {
                if (to <= from) return
                const buffer = Buffer.alloc(to - from)
                const length = readSync(fd, buffer, 0, buffer.length, from)
                kept.push(buffer.subarray(0, length))
            }
            for (const [forkStart, forkEnd] of [...forks].sort((a, b) => a[0] - b[0])) {
                take(Math.min(forkStart, end))
                from = Math.max(from, forkEnd)
            }
            take(end)
        } finally {
            closeSync(fd)
        }
        const text = Buffer.concat(kept).toString('utf8')
        state.parser = createClaudeTranscriptParser()
        state.parser.write(text)
        if (withMetadata) state.meta = foldMetadata(text, state.agent, null)
    }

    /** Moves the cursor past the next newline. */
    private skipToNextLine(cursor: FileCursor): void {
        const fd = openSync(cursor.path, 'r')
        try {
            const buffer = Buffer.alloc(64 * 1024)
            for (;;) {
                const length = readSync(fd, buffer, 0, buffer.length, cursor.offset)
                if (length <= 0) return
                const newline = buffer.subarray(0, length).indexOf(0x0a)
                if (newline >= 0) {
                    cursor.offset += newline + 1
                    return
                }
                cursor.offset += length
            }
        } finally {
            closeSync(fd)
        }
    }

    /** The complete lines between the cursor and `size`; the unfinished rest stays in `carry`. */
    private readLines(cursor: FileCursor, size: number): Buffer {
        const fd = openSync(cursor.path, 'r')
        const parts: Buffer[] = [cursor.carry]
        try {
            const end = Math.min(size, fstatSync(fd).size)
            while (cursor.offset < end) {
                const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, end - cursor.offset))
                const length = readSync(fd, buffer, 0, buffer.length, cursor.offset)
                if (length <= 0) break
                parts.push(buffer.subarray(0, length))
                cursor.offset += length
            }
        } finally {
            closeSync(fd)
        }
        const all = Buffer.concat(parts)
        // Split on the byte, not the decoded text: a multi-byte character may straddle a read.
        const lastNewline = all.lastIndexOf(0x0a)
        if (lastNewline < 0) {
            cursor.carry = all
            return Buffer.alloc(0)
        }
        cursor.carry = all.subarray(lastNewline + 1)
        return all.subarray(0, lastNewline + 1)
    }

    /**
     * The conversation's files with how much of each is its own. Claude: its one file. Codex: the
     * thread's newest rollout, read through the history its session_meta.history_base continues
     * (Codex 0.156 paginated rollouts — a backtrack or fork starts a file that names the cut it
     * goes on from, the turns after that cut were discarded); a thread whose newest rollout names
     * none is every file of the thread in name order, as before.
     */
    private segments(key: string, agent: ChatAgent, id: string, cwd?: string): Segment[] {
        const pinned = this.deps.pinnedFile?.(id, key)
        if (pinned !== undefined) return existsSync(pinned) ? [{ path: pinned }] : []
        const files = this.localFiles(agent, id, cwd, key)
        if (agent !== 'codex' || files.length === 0) return files.map((path) => ({ path }))
        const newest = files[files.length - 1]
        if (Object.keys(asRecord(rolloutHeader(newest)?.history_base)).length === 0) return files.map((path) => ({ path }))
        return [...this.historyChain(newest)].reverse().concat({ path: newest })
    }

    // From ovis (https://github.com/devswha/ovis, 3e51902) — MIT, Copyright (c) 2026 devswha. Modified.
    // Source: server/codex.ts historyChain · holdsCut · firstOrdinal · countLines — without its caches
    // and archived-file paths. Each rollout's cut is the one file that holds it (line count checked),
    // never guessed from names or sizes; a chain that stops at a cut no file holds shows less history.
    private historyChain(path: string): Segment[] {
        const chain: Segment[] = []
        let current = path
        for (let depth = 0; depth < MAX_CHAIN_DEPTH; depth++) {
            const base = asRecord(rolloutHeader(current)?.history_base)
            if (Object.keys(base).length === 0) return chain
            const threadId = base.thread_id
            const ordinal = base.end_ordinal_exclusive
            const end = base.end_byte_offset
            if (typeof threadId !== 'string' || !UUID_LIKE.test(threadId) || typeof ordinal !== 'number' || !Number.isSafeInteger(ordinal)
                || typeof end !== 'number' || !Number.isSafeInteger(end) || end <= 0) return chain
            const holders = this.locateCodex(threadId).filter((candidate) =>
                candidate !== current && !chain.some((segment) => segment.path === candidate) && this.holdsCut(candidate, ordinal, end))
            if (holders.length !== 1) return chain
            chain.push({ path: holders[0], end })
            current = holders[0]
        }
        return chain
    }

    /** Whether `path` holds a cut at (ordinal, byte): it ends a line with exactly `ordinal - first` lines before it. */
    private holdsCut(path: string, ordinal: number, end: number): boolean {
        let header: Record<string, unknown> | null
        try {
            header = rolloutHeader(path)
        } catch {
            return false
        }
        if (header === null) return false
        const first = asRecord(header.history_base).end_ordinal_exclusive
        const lines = ordinal - (typeof first === 'number' && Number.isSafeInteger(first) && first > 0 ? first : 0)
        let stat
        try {
            stat = statSync(path)
        } catch {
            return false
        }
        if (lines <= 0 || stat.size < end) return false
        const fd = openSync(path, 'r')
        try {
            const last = Buffer.alloc(1)
            if (readSync(fd, last, 0, 1, end - 1) !== 1 || last[0] !== 0x0a) return false
            const key = `${stat.dev}:${stat.ino}:${end}`
            let count = this.linesBeforeCut.get(key)
            if (count === undefined) {
                count = 0
                const buffer = Buffer.alloc(Math.min(CHUNK_BYTES * 16, end))
                for (let offset = 0; offset < end; ) {
                    const length = readSync(fd, buffer, 0, Math.min(buffer.length, end - offset), offset)
                    if (length <= 0) break
                    for (let index = buffer.indexOf(0x0a); index !== -1 && index < length; index = buffer.indexOf(0x0a, index + 1)) count += 1
                    offset += length
                }
                this.linesBeforeCut.set(key, count)
                if (this.linesBeforeCut.size > 256) this.linesBeforeCut.delete(this.linesBeforeCut.keys().next().value!)
            }
            return count === lines
        } finally {
            closeSync(fd)
        }
    }

    private locateClaude(id: string, cwd?: string, key?: string): string[] {
        const projects = join(this.deps.claudeConfigDir(key), 'projects')
        if (cwd) {
            const direct = join(projects, claudeProjectSlug(cwd), `${id}.jsonl`)
            if (existsSync(direct)) return [direct]
        }
        if (!existsSync(projects)) return []
        try {
            for (const dir of readdirSync(projects)) {
                const file = join(projects, dir, `${id}.jsonl`)
                if (existsSync(file)) return [file]
            }
        } catch {
            // an unreadable folder: nothing found
        }
        return []
    }

    /** agy keeps each conversation's step ledger in its brain folder (agy 1.5.16). */
    private locateAgy(id: string): string[] {
        const home = this.deps.agyHome?.()
        if (!home) return []
        const file = join(home, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
        return existsSync(file) ? [file] : []
    }

    private locateCodex(id: string): string[] {
        const sessions = join(this.deps.codexHome(), 'sessions')
        if (!existsSync(sessions)) return []
        const found: string[] = []
        const lower = id.toLowerCase()
        const matches = (name: string): boolean => {
            const file = name.toLowerCase()
            return file.endsWith('.jsonl') && (file.endsWith(`-${lower}.jsonl`) || file.includes(`-${lower}_`))
        }
        try {
            for (const year of readdirSync(sessions)) {
                const yearDir = join(sessions, year)
                if (!statSync(yearDir).isDirectory()) continue
                for (const month of readdirSync(yearDir)) {
                    const monthDir = join(yearDir, month)
                    if (!statSync(monthDir).isDirectory()) continue
                    for (const day of readdirSync(monthDir)) {
                        const dayDir = join(monthDir, day)
                        if (!statSync(dayDir).isDirectory()) continue
                        for (const name of readdirSync(dayDir)) if (matches(name)) found.push(join(dayDir, name))
                    }
                }
            }
        } catch {
            // an unreadable folder: what was found so far
        }
        // `rollout-<time>-…`: the name sorts by start time; segments of one thread follow it.
        return found.sort((a, b) => a.split('/').pop()!.localeCompare(b.split('/').pop()!))
    }
}

/** Read in pieces, a file may get another in its place in between. */
function wasReplaced({ path, ino }: FileCursor): boolean {
    const now = statSync(path, { throwIfNoEntry: false })
    return ino !== undefined && now !== undefined && now.ino !== ino
}

/** Another Mac's conversation is copied from its end when it is long (RemoteTranscripts): no byte of a log is 0. */
function startsInHole(path: string): boolean {
    const first = Buffer.alloc(1)
    const fd = openSync(path, 'r')
    try {
        return readSync(fd, first, 0, 1, 0) === 1 && first[0] === 0
    } finally {
        closeSync(fd)
    }
}

/** A Codex rollout's session_meta payload (its first line), null when the file is not a rollout. */
function rolloutHeader(path: string): Record<string, unknown> | null {
    let fd: number
    try {
        fd = openSync(path, 'r')
    } catch {
        return null
    }
    try {
        const buffer = Buffer.alloc(ROLLOUT_HEADER_BYTES)
        const length = readSync(fd, buffer, 0, buffer.length, 0)
        const end = buffer.subarray(0, length).indexOf(0x0a)
        const header = asRecord(JSON.parse(buffer.subarray(0, end === -1 ? length : end).toString('utf8')))
        return header.type === 'session_meta' ? asRecord(header.payload) : null
    } catch {
        return null
    } finally {
        closeSync(fd)
    }
}

const asRecord = (value: unknown): Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

/** A tool result's words: a string, or the text blocks of a content list. */
function resultText(content: unknown): string | null {
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return null
    return content.map((block) => (typeof asRecord(block).text === 'string' ? (asRecord(block).text as string) : '')).join('')
}
