import { createHash, randomUUID } from 'crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { isDeepStrictEqual } from 'util'
import {
    checkTextHook,
    hookScope,
    type HookRequest,
    hasUnclosedFile,
    textHookFiles,
    textHookHeading,
    textHookIsFor,
    textHookParts,
    typedFilePath,
    TEXT_HOOK_MAX_CHARACTERS,
    TEXT_HOOK_SCRIPT_NAME,
    TEXT_HOOK_SESSION_CHARACTERS,
    TEXT_HOOK_WHENS,
    TEXT_HOOKS_MAX,
    type TextHook,
    type TextHookChange,
    type TextHookContent,
    type TextHookFile,
    type TextHookResult,
    type TextHookSession,
    type TextHooksState,
    type TextHookView,
    type TextHookWhen
} from '../shared/textHooks'
import { isProtectedPath } from './phone/phoneFileAccess'
import type { RelationStore } from './SessionRelations'
import { textHookScript, TEXT_HOOK_FILE_BYTES } from './textHookScript'
import { FileNotOpenedError, namedFiles, type NamedFiles } from './namedFiles'
import { MAC_GROUP_KEY } from './group/MacGroup'
import { digest, ORIGINAL_KEYS } from './TextHookOriginals'
import { COPIES_KEY, TextHookGroup, shared, included, shareProblem, type HookReceipt, type HookSnapshot, type HookPeers } from './TextHookGroup'

export { TEXT_HOOKS_KEY } from './TextHookOriginals'

const failure = (message: string) => ({ ok: false as const, message })
const conflict = (): TextHookResult => ({ ...failure('This hook changed. Review the current version before trying again.'), status: 409 })

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const LOG_KEPT_MS = 30 * 24 * 60 * 60 * 1000
const REMOVED_KEPT_MS = WEEK_MS
const REMOVED_MAX = 20
const SUGGESTIONS_MAX = 8
const PRIVATE_FOLDER = 0o700
const PRIVATE_FILE = 0o600

export type TextHookWho = Pick<TextHookChange, 'via' | 'by' | 'macId'>

export interface TextHooksDeps {
    store: RelationStore
    readAll?: () => Record<string, unknown> | null
    fileMark?: () => string | null
    group?: HookPeers
    commit?: (entries: Record<string, unknown>) => void
    /** `~/.climanager`. */
    root: string
    home: string
    /** Places no hook may read, beside those `isProtectedPath` knows by name. */
    ownFolders: () => string[]
    /** This Mac's own sessions: one that runs on another Mac reads that Mac's hooks. */
    sessions: () => TextHookSession[]
    install: (on: boolean, script: string) => { problem?: string }
    /** Why nothing may be written under `root`: a test run whose root is the person's own. */
    heldBecause?: string
    onChange: () => void
    now?: () => number
    runtimeProblem?: () => string | undefined
    /** Opens the files a hook names. */
    files?: NamedFiles
}

/** A file a hook names, as it was last read. */
interface ReadFile {
    problem?: string
    characters?: number
    /** What the script prints of a file that is not all UTF-8. */
    printed?: number
    lineEndsAtEnd?: number
}

interface FileWanted {
    path: string
    homeOnly: boolean
}

type ReadFiles = Map<string, ReadFile>

const fileKey = ({ path, homeOnly }: FileWanted): string => `${homeOnly ? 'shared' : 'local'}:${path}`
const filesOf = (hook: TextHookContent): FileWanted[] => textHookFiles(hook.text).map((path) => ({ path, homeOnly: shared(hook) }))

/** A change needs these files read first; nothing has been changed. `hook` is the one it is for, as it is now. */
class FilesUnread extends Error {
    constructor(readonly files: FileWanted[], readonly hook?: TextHook) {
        super('The files of this hook have not been read.')
    }
}

interface Added {
    at: number
    when: TextHookWhen
    sessionId: string
    hookId: string
}

const SAVED_KEYS = [...ORIGINAL_KEYS, COPIES_KEY, MAC_GROUP_KEY]

const isRemoved = (hook: TextHook): boolean => hook.change.what === 'removed'

function contentOf({ name, enabled, when, target, text, macs = 'local', groupId }: TextHookContent): TextHookContent {
    return { name, enabled, when, target, text, macs, ...(groupId ? { groupId } : {}) }
}

/** Whether a part of the hook that `input` sets is another now than when it was asked. */
function editedSince(input: Record<string, unknown>, asked: TextHook, now: TextHook): boolean {
    const [before, after] = [contentOf(asked), contentOf(now)]
    const parts = { name: 'name', enabled: 'enabled', when: 'when', for: 'target', text: 'text', macs: 'macs' } as const
    return Object.entries(parts).some(([field, part]) => input[field] !== undefined && !isDeepStrictEqual(before[part], after[part]))
}

const MAC_ICONV_SUBSTITUTIONS = /(?:\xf4[\x90-\xbf]|[\xf5-\xf7][\x80-\xbf]|\xf8[\x88-\xbf][\x80-\xbf]|[\xf9-\xfb][\x80-\xbf]{2}|\xfc[\x84-\xbf][\x80-\xbf]{2}|\xfd[\x80-\xbf]{3})[\x80-\xbf]{2}/g

function localFileLength(bytes: Buffer, text: string): number {
    if (!text.includes('\uFFFD')) return text.length
    const raw = bytes.toString('latin1')
    const literal = raw.match(/\xef\xbf\xbd/g)?.length ?? 0
    const substitutions = process.platform === 'darwin' ? raw.match(MAC_ICONV_SUBSTITUTIONS)?.length ?? 0 : 0
    return text.replaceAll('\uFFFD', '').length + literal + substitutions
}

/** With its heading and the empty line after it. */
const printedLength = ({ name, characters }: Pick<TextHookView, 'name' | 'characters'>): number => textHookHeading(name).length + 1 + characters + 2

/**
 * The person's text hooks (decision 0040): kept in config.json, and written out for the SessionStart script to read —
 * a hook's words once (`words/<hook>/`), and per session the hooks it gets (`sessions/<id>.start`, `.compact`).
 */
export class TextHooks {
    private hooks!: TextHook[]
    private group!: TextHookGroup
    private seen = ''
    private readAt: string | null = null
    private depth = 0
    private problem: string | undefined
    private readonly folder: string

    constructor(private readonly deps: TextHooksDeps) {
        this.folder = join(deps.root, 'text-hooks')
        const saved = this.saved()
        this.take(saved ?? {}, saved ? digest(saved) : '')
    }

    load(): void {
        const saved = this.saved()
        if (saved) this.take(saved, digest(saved))
    }

    private fromOutside<T>(work: () => T): T {
        if (this.depth === 0) this.catchUp()
        this.depth += 1
        try {
            return work()
        } finally {
            this.depth -= 1
        }
    }

    private saved(): Record<string, unknown> | null {
        const { store, readAll = () => Object.fromEntries(SAVED_KEYS.map((key) => [key, store.get(key)])) } = this.deps
        try {
            const mark = this.deps.fileMark?.() ?? null
            const all = readAll()
            if (all) this.readAt = mark
            return all && Object.fromEntries(SAVED_KEYS.map((key) => [key, all[key]]))
        } catch {
            return null
        }
    }

    private catchUp(): void {
        if (this.readAt && this.readAt === this.deps.fileMark?.()) return
        const saved = this.saved()
        if (!saved) return
        const now = digest(saved)
        if (now !== this.seen) this.take(saved, now, this.seen ? this.group.originals.openedWith : undefined)
    }

    private take(saved: Record<string, unknown>, seen: string, openedWith?: string): void {
        const { store, group, commit } = this.deps
        this.seen = seen
        this.group = new TextHookGroup(store, group, commit, { get: (key) => saved[key] }, openedWith)
        this.hooks = this.group.originals.takeInitial().filter((hook) => !isRemoved(hook) || this.now() - hook.change.at < REMOVED_KEPT_MS)
    }

    get scriptPath(): string {
        return join(this.deps.root, 'hooks', TEXT_HOOK_SCRIPT_NAME)
    }

    private rows(): Array<{ owner: string; hook: TextHook }> {
        const me = this.group.me
        const local = this.hooks.filter(hook => !shared(hook)).map(hook => ({ owner: me, hook }))
        const others = this.hooks.filter(shared).map(hook => ({ owner: me, hook }))
        for (const list of this.group.lists) {
            const owner = list.ownerId
            for (const hook of list.hooks) others.push({ owner, hook })
            for (const row of list.removed ?? []) {
                if (this.now() - row.change.at < REMOVED_KEPT_MS) others.push({ owner, hook: {
                    ...row, text: '', enabled: false, createdAt: 0, target: {}, when: [], groupId: list.groupId
                } })
            }
        }
        others.sort((a, b) => a.owner.localeCompare(b.owner) || a.hook.id.localeCompare(b.hook.id))
        return [...local, ...others]
    }

    state(files: ReadFiles = new Map()): TextHooksState {
        return this.fromOutside(() => {
            const added = this.readAdded()
            const sessions = this.deps.sessions()
            const names = new Map(sessions.map((session) => [session.id, session.name]))
            const { me, group } = this.group
            const peers = this.deps.group
            const macs = group?.members.map(id => ({ id, name: peers?.name?.(id) ?? id })) ?? []
            const copies = new Map(this.group.lists.map(list => [list.ownerId, list]))
            const views = this.rows().map(({ hook, owner }): TextHookView => {
                const id = this.group.executionId(owner, hook.id)
                const view = this.view(hook, files, added.filter(row => row.hookId === id), sessions, names)
                if (owner) view.ownerId = owner
                if (shared(hook)) {
                    view.muted = this.group.muted(owner, hook.id)
                    if (owner !== me) {
                        const copy = copies.get(owner)
                        view.canUndo = !copy?.noUndo?.includes(hook.id)
                        view.offline = peers?.offline?.(owner)
                        view.checkedAt = peers?.checkedAt?.(owner) ?? copy?.receivedAt
                    } else {
                        view.delivery = macs.filter(mac => included(hook, mac.id, group?.id)).map(({ id }) => ({
                            id, status: id === me ? this.applying() ? 'Added' : 'Waiting' : peers?.status?.(id) ?? 'Waiting'
                        }))
                    }
                    if (!included(hook, me, group?.id)) view.sessions = 0
                }
                return view
            })
            const leftOut = this.leftOut(views, sessions)
            const token = this.group.recoveryToken
            const count = token ? this.hooks.filter(hook => !isRemoved(hook) && hook.groupId === group?.id && shared(hook)).length : 0
            const warning = this.group.lost ? 'The shared hook list on this Mac needs your review. Other Macs keep their last copies.' : peers?.problem?.()
            const problem = [warning, this.problem, this.deps.runtimeProblem?.()].filter(Boolean).join(' ')
            return {
                ...(token ? { recovery: { token, count } } : {}),
                hooks: views.map(view => ({ ...view, leftOut: leftOut.get(this.group.executionId(view.ownerId ?? me, view.id))?.size ?? 0 })),
                ...(peers ? { receiving: this.receiving() } : {}),
                ...(group ? { group: { id: group.id, me, macs } } : {}),
                ...(problem ? { problem } : {})
            }
        })
    }

    /** `state` with every file the hooks name read now. */
    stateWithFiles(): Promise<TextHooksState> {
        return this.withFiles([], (files) => this.state(files))
    }

    /**
     * `change` with the files it checks read. It may wait for them: what is checked is the hook as it is after that, and
     * an edit does not write over what was saved meanwhile.
     */
    async changeWithFiles(request: HookRequest, who: TextHookWho): Promise<TextHookResult> {
        const files: ReadFiles = new Map()
        let asked: TextHook | undefined
        for (;;) {
            try {
                return this.change(request, who, files, asked)
            } catch (error) {
                if (!(error instanceof FilesUnread)) throw error
                asked ??= error.hook
                await this.readFiles(error.files, files)
            }
        }
    }

    /** A change's result with its hook's files. Every hook's are read: which hooks are left out goes by all their lengths. */
    async resultWithFiles(result: TextHookResult): Promise<TextHookResult> {
        if (!result.ok || !result.hook) return result
        const { hook } = result
        return this.withFiles([hook], (files) => {
            const now = this.state(files).hooks.find((row) => row.id === hook.id && row.ownerId === hook.ownerId && row.rev === hook.rev)
            return { ...result, hook: now ?? { ...hook, ...this.sizeOf(hook, files) } }
        })
    }

    /** Says it once the files of every hook, and of `more`, have been read: again for one that came meanwhile. */
    private async withFiles<T>(more: TextHook[], say: (files: ReadFiles) => T): Promise<T> {
        const files: ReadFiles = new Map()
        for (;;) {
            const step = this.fromOutside(() => {
                const unread = [...this.rows().map(({ hook }) => hook), ...more].flatMap(filesOf).filter((file) => !files.has(fileKey(file)))
                return unread.length > 0 ? { unread } : { said: say(files) }
            })
            if ('said' in step) return step.said as T
            await this.readFiles(step.unread, files)
        }
    }

    private async readFiles(wanted: FileWanted[], into: ReadFiles): Promise<void> {
        const files = new Map(wanted.map((file) => [fileKey(file), file]))
        await Promise.all([...files].map(async ([key, file]) => into.set(key, await this.readFile(file))))
    }

    snapshot(id: string): HookSnapshot | null {
        return this.fromOutside(() => this.group.snapshot(id, this.hooks))
    }

    outgoing(id: string) {
        return this.fromOutside(() => this.group.outgoing(id, this.hooks))
    }

    noteReceipt(id: string, receipt: HookReceipt | null): void {
        this.fromOutside(() => this.group.note(id, receipt))
    }

    applying(): boolean {
        return !this.problem && !this.deps.runtimeProblem?.()
    }

    receipt(id: string): HookReceipt | null {
        return this.fromOutside(() => this.group.receipt(id))
    }

    accept(owner: string, value: unknown): boolean {
        return this.fromOutside(() => {
            if (!this.group.accept(owner, value)) return false
            this.refresh()
            return true
        })
    }

    receiving(): boolean {
        return this.fromOutside(() => this.group.receiving)
    }

    setReceiving(receiving: boolean): void {
        this.fromOutside(() => {
            this.group.reconcile(receiving)
            this.refresh()
        })
    }

    rangeChanged(): void {
        this.fromOutside(() => this.refresh())
    }

    setMuted(owner: string, id: string, muted: boolean): boolean {
        return this.fromOutside(() => {
            if (!this.rows().some(row => row.owner === owner && row.hook.id === id && shared(row.hook) && !isRemoved(row.hook))) return false
            this.group.mute(owner, id, muted)
            this.refresh()
            return true
        })
    }

    private refresh(): void {
        this.start()
        this.deps.onChange()
    }

    /** Throws FilesUnread, with nothing changed, when it needs a file that is not in `files`. `asked`: its hook when it was first asked. */
    change(request: HookRequest, who: TextHookWho, files: ReadFiles = new Map(), asked?: TextHook): TextHookResult {
        return this.fromOutside(() => {
            const { change, id, input, rev, ownerId = this.group.me } = request
            const remote = who.macId !== this.group.me ? who.macId : undefined
            const hook = this.hooks.find(one => one.id === id)
            if (remote && (!['update', 'remove', 'undo'].includes(change) || !hook || !this.group.group?.members.includes(remote) ||
                !included(hook, remote, this.group.group.id))) return { ok: false, status: 403, message: 'This Mac cannot change that hook.' }
            if (change === 'recover') {
                if (ownerId !== this.group.me) return failure('Confirm the list on its owner Mac.')
                const next = this.hooks.map(hook => shared(hook) ? { ...hook, rev: randomUUID() } : hook)
                if (!this.group.recover(input.token, next)) return { ok: false, status: 409, message: 'The list changed. Review it again before replacing copies.' }
                this.hooks = next
                this.refresh()
                return { ok: true, id: '' }
            }
            if (change === 'receive') {
                if (typeof input.receiving !== 'boolean') return { ok: false, message: 'receiving must be true or false.' }
                this.setReceiving(input.receiving)
                return { ok: true, id: '' }
            }
            if (change === 'mute') {
                if (!id || typeof input.muted !== 'boolean' || !this.setMuted(ownerId, id, input.muted)) return { ok: false, message: 'Choose a shared hook and set muted to true or false.' }
                return { ok: true, id, hook: this.state().hooks.find(row => row.id === id && row.ownerId === ownerId) }
            }
            if (ownerId !== this.group.me) return { ok: false, status: 403, message: 'Ask the Mac that owns this hook.' }
            let result: TextHookResult
            if (change === 'create') result = this.create(input, who, files)
            else {
                if (!id || !hook) return { ok: false, status: 404, message: 'No such hook.' }
                if ((shared(hook) && !rev) || (rev !== undefined && hook.rev !== rev)) return conflict()
                if (change === 'update') result = this.update(id, input, who, rev, files, asked)
                else if (change === 'remove') result = this.remove(id, who, rev)
                else if (change === 'undo') result = this.undo(id, who, rev)
                else return { ok: false, message: 'Unknown hook change.' }
            }
            if (!result.ok) return result
            const saved = result.id
            return { ...result, hook: this.state().hooks.find(row => row.id === saved && (row.ownerId ?? '') === ownerId) }
        })
    }

    private checked(input: Record<string, unknown>, files: ReadFiles, hook?: TextHook) {
        const { macs: wanted, ...fields } = input
        const result = checkTextHook(fields, hook)
        if (!result.ok) return result
        const macs = hookScope(wanted === undefined ? hook?.macs : wanted)
        if (!macs) return failure('Choose the group, this Mac or one or more Macs in this group.')
        const content: TextHookContent = { ...result.value, macs }
        if (macs !== 'local') {
            const group = this.group.group
            if (!group || (Array.isArray(macs) && wanted !== undefined && macs.some(id => !group.members.includes(id))) ||
                (hook?.groupId && hook.groupId !== group.id && wanted === undefined)) return failure('Choose Macs in the current group.')
            if ((fields.for as TextHookContent['target'] | undefined)?.sessionIds?.length) return failure('Sessions belong to one Mac. Remove them to share this hook.')
            content.groupId = group.id
            const problem = shareProblem(content)
            if (problem) return failure(problem)
        }
        if (content.text !== hook?.text || (shared(content) && !hook?.groupId)) {
            const unread = hasUnclosedFile(content.text) ? [] : filesOf(content).filter((file) => !files.has(fileKey(file)))
            if (unread.length > 0) throw new FilesUnread(unread, hook)
            const refused = this.filesProblem(content, files)
            if (refused) return failure(refused)
        }
        return { ok: true as const, value: content }
    }

    private author(who: TextHookWho): TextHookWho {
        const macId = who.macId ?? this.group.me
        return { via: who.via, ...(who.by ? { by: who.by } : {}), ...(macId ? { macId } : {}) }
    }

    create(input: Record<string, unknown>, who: TextHookWho, files: ReadFiles = new Map()): TextHookResult {
        return this.fromOutside(() => {
            const content = this.checked(input, files)
            if (!content.ok) return content
            const live = this.hooks.filter(hook => !isRemoved(hook))
            if (who.via === 'api') {
                const same = live.find(hook => isDeepStrictEqual(contentOf(hook), { ...content.value, enabled: hook.enabled }))
                if (same) return { ok: true, id: same.id }
            }
            if (live.length >= TEXT_HOOKS_MAX) return failure(`At most ${TEXT_HOOKS_MAX} hooks. Remove one first.`)
            const change = { what: 'added' as const, ...this.author(who), at: this.now() }
            const hook: TextHook = { ...content.value, id: randomUUID(), rev: randomUUID(), createdAt: change.at, createdBy: change, change }
            return this.save([...this.hooks, hook], hook.id)
        })
    }

    update(id: string, input: Record<string, unknown>, who: TextHookWho, rev?: string, files: ReadFiles = new Map(), asked?: TextHook): TextHookResult {
        return this.fromOutside(() => {
            const hook = this.live(id)
            if (rev !== undefined && rev !== hook?.rev) return conflict()
            if (!hook) return failure('No such hook. It may have been removed.')
            const content = this.checked(input, files, hook)
            if (!content.ok) return content
            if (isDeepStrictEqual(content.value, contentOf(hook))) return { ok: true, id }
            if (asked && editedSince(input, asked, hook)) return conflict()
            const { groupId: _old, ...current } = hook
            return this.replace({ ...current, ...content.value, before: contentOf(hook), change: { what: 'changed', ...this.author(who), at: this.now() } })
        })
    }

    remove(id: string, who: TextHookWho, rev?: string): TextHookResult {
        return this.fromOutside(() => {
            const hook = this.live(id)
            if (rev !== undefined && rev !== hook?.rev) return conflict()
            if (!hook) return failure('No such hook. It may have been removed.')
            return this.replace({ ...hook, change: { what: 'removed', ...this.author(who), at: this.now() } })
        })
    }

    undo(id: string, who: TextHookWho, rev?: string): TextHookResult {
        return this.fromOutside(() => {
            const hook = this.hooks.find(one => one.id === id)
            if (rev !== undefined && rev !== hook?.rev) return conflict()
            if (!hook) return failure('No such hook.')
            if (hook.change.what === 'added') return this.remove(id, who, rev)
            const change: TextHookChange = { what: 'undone', ...this.author(who), at: this.now() }
            const restore = isRemoved(hook) ? hook : hook.before
            if (!restore) return failure('There is no change to take back.')
            if (shared(restore) && restore.groupId !== this.group.group?.id) return failure('The original group is no longer available.')
            if (isRemoved(hook)) return this.replace({ ...hook, change })
            const { groupId: _old, ...current } = hook
            return this.replace({ ...current, ...restore, before: contentOf(hook), change })
        })
    }

    /** At app start: the settings entries are put right again, and what the script reads is written anew. */
    start(): void {
        this.fromOutside(() => {
            this.hooks = this.group.moveIds(this.hooks)
            this.group.reconcile()
            if (!this.apply()) return
            try {
                this.prune()
            } catch (error) {
                console.error('[text-hooks] tidying up failed:', error)
            }
        })
    }

    /** Sessions were opened, closed or relabelled. */
    sessionsChanged(): void {
        this.fromOutside(() => {
            if (this.deps.heldBecause || (!this.hooks.length && !this.group.lists.length)) return
            try {
                if (this.active().length > 0 && !existsSync(this.scriptPath)) this.writeScript()
                this.writeSessions()
            } catch (error) {
                console.error('[text-hooks] the session lists could not be written:', error)
            }
        })
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private live(id: string): TextHook | undefined {
        return this.hooks.find((hook) => hook.id === id && !isRemoved(hook))
    }

    private replace(hook: TextHook): TextHookResult {
        return this.save(this.hooks.map((one) => (one.id === hook.id ? { ...hook, rev: randomUUID() } : one)), hook.id)
    }

    private save(hooks: TextHook[], id: string): TextHookResult {
        const removed = hooks.filter(isRemoved).sort((a, b) => b.change.at - a.change.at)
        const dropped = new Set(removed.slice(REMOVED_MAX))
        const guarded = !!this.group.recoveryToken
        const next = hooks.filter(hook => !dropped.has(hook) || (guarded && shared(hook)))
        const changed = !isDeepStrictEqual(this.hooks.filter(shared), next.filter(shared))
        if (guarded && changed) return failure('Review this Mac’s shared list before changing shared hooks.')
        if (this.deps.group && !this.group.originals.unchanged(changed)) return failure('The saved hook list changed outside the app. Reopen the app to review it.')
        this.group.originals.save(next, changed)
        this.hooks = next
        this.apply()
        this.deps.onChange()
        return { ok: true, id }
    }

    private active(): TextHook[] {
        const { group, me } = this.group
        return this.rows().flatMap(({ owner, hook }) => {
            if (!hook.enabled || isRemoved(hook)) return []
            if (!shared(hook)) return [hook]
            if (!included(hook, me, group?.id) || this.group.muted(owner, hook.id)) return []
            return [{ ...hook, id: this.group.executionId(owner, hook.id) }]
        })
    }

    /** Whether what the script reads is written out as it is now. */
    private apply(): boolean {
        if (this.deps.heldBecause) {
            this.problem = this.deps.heldBecause
            return false
        }
        const on = this.active().length > 0
        try {
            if (on) this.writeScript()
            if (on || existsSync(this.folder)) this.writeSessions()
        } catch (error) {
            this.problem = `The hooks could not be written out: ${error instanceof Error ? error.message : String(error)}`
            return false
        }
        this.problem = this.deps.install(on, this.scriptPath).problem
        if (this.problem) console.error('[text-hooks]', this.problem)
        return true
    }

    private writeScript(): void {
        mkdirSync(join(this.deps.root, 'hooks'), { recursive: true })
        writeFileSync(this.scriptPath, textHookScript(this.folder, this.deps.home, this.deps.ownFolders()), 'utf-8')
        chmodSync(this.scriptPath, 0o755)
    }

    private writeSessions(): void {
        const folder = join(this.folder, 'sessions')
        for (const place of [this.folder, folder, join(this.folder, 'words')]) mkdirSync(place, { recursive: true, mode: PRIVATE_FOLDER })
        const hooks = this.active().map((hook) => ({ hook, words: this.writeWords(hook) }))
        const lists = new Map<string, string>()
        for (const session of this.deps.sessions()) {
            if (!/^[A-Za-z0-9-]+$/.test(session.id)) continue
            for (const when of TEXT_HOOK_WHENS) {
                const mine = hooks.filter(({ hook }) => hook.when.includes(when) && textHookIsFor(hook.target, session))
                if (mine.length > 0) lists.set(`${session.id}.${when}`, mine.map(({ words }) => `${words}\n`).join(''))
            }
        }
        for (const name of readdirSync(folder)) {
            if (!lists.has(name)) rmSync(join(folder, name), { force: true })
        }
        for (const [name, list] of lists) {
            const path = join(folder, name)
            let was: string | undefined
            try { was = readFileSync(path, 'utf-8') } catch { was = undefined }
            if (was !== list) this.writeWhole(path, list)
        }
    }

    /** A hook's words, under a name that changes with them: a script that reads them now is not handed half of the next. */
    private writeWords(hook: TextHook): string {
        const parts: Array<{ kind: 'txt' | 'path' | 'shared-path'; content: string }> = []
        const say = (words: string): void => {
            const last = parts.at(-1)
            if (last?.kind === 'txt') last.content += words
            else parts.push({ kind: 'txt', content: words })
        }
        say(`${textHookHeading(hook.name)}\n`)
        for (const part of textHookParts(hook.text)) {
            if ('text' in part) say(part.text)
            else {
                say(`${part.file}:\n`)
                parts.push({ kind: shared(hook) ? 'shared-path' : 'path', content: `${this.expand(part.file)}\n` })
            }
        }
        const name = `${hook.id}-${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 8)}`
        const folder = join(this.folder, 'words', name)
        if (!existsSync(folder)) {
            const fresh = `${folder}.new`
            rmSync(fresh, { recursive: true, force: true })
            mkdirSync(fresh, { recursive: true, mode: PRIVATE_FOLDER })
            parts.forEach((part, index) => writeFileSync(join(fresh, `${String(index).padStart(3, '0')}.${part.kind}`), part.content, { mode: PRIVATE_FILE }))
            renameSync(fresh, folder)
        }
        return name
    }

    private writeWhole(path: string, content: string): void {
        writeFileSync(`${path}.new`, content, { mode: PRIVATE_FILE })
        renameSync(`${path}.new`, path)
    }

    shorten(path: string): string {
        return path.startsWith(`${this.deps.home}/`) ? `~/${path.slice(this.deps.home.length + 1)}` : path
    }

    /** Files and folders (ending in `/`) that begin as typed after the `@`; words that are no path are looked for in the home folder. */
    async suggestFiles(typed: string): Promise<string[]> {
        const path = typedFilePath(typed)
        const cut = path.lastIndexOf('/') + 1
        const [folder, start] = [path.slice(0, cut), path.slice(cut).normalize('NFC').toLowerCase()]
        const entries = await (this.deps.files ?? namedFiles).list(this.expand(folder)).catch(() => [])
        return entries
            .filter(({ name }) => name.normalize('NFC').toLowerCase().startsWith(start) && (!name.startsWith('.') || start.startsWith('.')))
            .filter((entry) => !isProtectedPath(join(this.expand(folder), entry.name), [this.deps.home], this.deps.ownFolders()))
            .map((entry) => `${folder}${entry.name}${entry.folder ? '/' : ''}`)
            .sort((a, b) => a.localeCompare(b))
            .slice(0, SUGGESTIONS_MAX)
    }

    private expand(path: string): string {
        return path.startsWith('~/') ? join(this.deps.home, path.slice(2)) : path
    }

    private async readFile({ path, homeOnly }: FileWanted): Promise<ReadFile> {
        const files = this.deps.files ?? namedFiles
        const full = this.expand(path)
        try {
            const real = await files.realpath(full)
            const homes = [this.deps.home, existsSync(this.deps.home) ? realpathSync(this.deps.home) : this.deps.home]
            if ((homeOnly && !real.startsWith(homes[1] + '/')) || isProtectedPath(real, homes, this.deps.ownFolders()) || isProtectedPath(full, homes, this.deps.ownFolders())) {
                return { problem: 'is on the protected list (keys, credentials, the shell\'s secrets)' }
            }
            const file = await files.read({ path: real, most: TEXT_HOOK_FILE_BYTES, links: false })
            if (file.kind === 'other') return { problem: 'is not a file' }
            if (file.kind === 'too_large') return { characters: file.size, problem: `is larger than ${TEXT_HOOK_FILE_BYTES / 1000} KB` }
            let text: string
            try {
                text = new TextDecoder('utf-8', { fatal: homeOnly, ignoreBOM: true }).decode(file.bytes)
            } catch {
                return { problem: 'is not a UTF-8 text file' }
            }
            if (text.includes('\u0000')) return { problem: 'is not a text file' }
            return { characters: text.length, printed: homeOnly ? text.length : localFileLength(file.bytes, text), lineEndsAtEnd: ('\n' + text).match(/\n+$/)?.[0].length ?? 0 }
        } catch (error) {
            if (error instanceof FileNotOpenedError) return { problem: error.why }
            return { problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'is not there' : 'cannot be read' }
        }
    }

    /** Why this text cannot be saved. */
    private filesProblem(content: TextHookContent, read: ReadFiles): string | null {
        const { text } = content
        if (hasUnclosedFile(text)) return 'A file after @" has no closing ".'
        const files = filesOf(content).map((file) => ({ path: file.path, ...read.get(fileKey(file)) }))
        const bad = files.find((file) => file.problem)
        if (bad) return `${bad.path} ${bad.problem}.`
        const characters = this.countCharacters(text, files)
        return characters > TEXT_HOOK_MAX_CHARACTERS ? `With its files it is ${characters.toLocaleString('en-US')} characters: at most ${TEXT_HOOK_MAX_CHARACTERS.toLocaleString('en-US')} fit.` : null
    }

    private countCharacters(text: string, files: TextHookFile[]): number {
        const sizes = new Map(files.map((file) => [file.path, file.characters ?? (file.problem ? (`(${this.expand(file.path)} could not be read)`).length : 0)]))
        return textHookParts(text).reduce((sum, part) => sum + ('text' in part ? part.text.length : part.file.length + 2 + (sizes.get(part.file) ?? 0)), 0)
    }

    /** As the script does it: hook after hook in a session, one that no longer fits is passed over. */
    private leftOut(views: TextHookView[], sessions: TextHookSession[]): Map<string, Set<string>> {
        const active = new Set(this.active().map((hook) => hook.id))
        const out = new Map<string, Set<string>>()
        for (const session of sessions) {
            for (const when of TEXT_HOOK_WHENS) {
                let room = TEXT_HOOK_SESSION_CHARACTERS
                for (const view of views) {
                    const id = this.group.executionId(view.ownerId ?? this.group.me, view.id)
                    if (!active.has(id) || !view.when.includes(when) || !textHookIsFor(view.target, session)) continue
                    const length = printedLength(view)
                    if (!view.tooLong && length <= room) room -= length
                    else out.set(id, (out.get(id) ?? new Set()).add(session.id))
                }
            }
        }
        return out
    }

    /** The hook's files and how long it is with them, as the script adds it. */
    private sizeOf(hook: TextHook, read: ReadFiles): Pick<TextHookView, 'files' | 'characters' | 'tooLong'> {
        const groupHook = shared(hook)
        const lastPart = textHookParts(hook.text).at(-1)
        let trimmed = 0
        const files = filesOf(hook).map((file): TextHookFile => {
            const { path } = file
            const { problem, characters, printed, lineEndsAtEnd } = read.get(fileKey(file)) ?? {}
            if (!groupHook && lineEndsAtEnd !== undefined && lastPart && 'file' in lastPart && lastPart.file === path) trimmed = lineEndsAtEnd
            return { path, ...(characters === undefined ? {} : { characters: printed ?? characters }), ...(problem ? { problem } : {}) }
        })
        const characters = this.countCharacters(hook.text, files) - trimmed
        return { files, characters, tooLong: (groupHook && characters > TEXT_HOOK_MAX_CHARACTERS) || printedLength({ name: hook.name, characters }) > TEXT_HOOK_SESSION_CHARACTERS }
    }

    private view(hook: TextHook, files: ReadFiles, added: Added[], sessions: TextHookSession[], names: Map<string, string>): TextHookView {
        const last = added.at(-1)
        const session = last && names.get(last.sessionId)
        return {
            ...hook,
            ...this.sizeOf(hook, files),
            leftOut: 0,
            sessions: sessions.filter((one) => textHookIsFor(hook.target, one)).length,
            added: {
                week: added.filter((one) => this.now() - one.at < WEEK_MS).length,
                ...(last ? { last: { at: last.at, when: last.when, ...(session ? { session } : {}) } } : {})
            },
            canUndo: hook.change.what === 'added' || isRemoved(hook) || hook.before !== undefined
        }
    }

    private get logPath(): string {
        return join(this.folder, 'added.log')
    }

    private readAdded(): Added[] {
        if (!existsSync(this.logPath)) return []
        return readFileSync(this.logPath, 'utf-8').split('\n').flatMap((line): Added[] => {
            const match = /^(\d+) (start|compact) ([A-Za-z0-9-]+) ([a-z0-9-]+)-[0-9a-f]{8}$/.exec(line)
            return match ? [{ at: Number(match[1]) * 1000, when: match[2] as TextHookWhen, sessionId: match[3], hookId: match[4] }] : []
        })
    }

    private prune(): void {
        if (!existsSync(this.folder)) return
        if (existsSync(this.logPath)) {
            const lines = readFileSync(this.logPath, 'utf-8').split('\n').filter(Boolean)
            const kept = lines.filter((line) => this.now() - Number(line.split(' ')[0]) * 1000 < LOG_KEPT_MS)
            if (kept.length < lines.length) this.writeWhole(this.logPath, kept.map((line) => `${line}\n`).join(''))
        }
        const words = join(this.folder, 'words')
        if (!existsSync(words)) return
        const current = new Set(this.active().map((hook) => this.writeWords(hook)))
        for (const name of readdirSync(words)) {
            if (!current.has(name)) rmSync(join(words, name), { recursive: true, force: true })
        }
    }
}
