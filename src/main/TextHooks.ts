import { createHash, randomUUID } from 'crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
    checkTextHook,
    hasUnclosedFile,
    readTextHooks,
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

export const TEXT_HOOKS_KEY = 'textHooks'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const LOG_KEPT_MS = 30 * 24 * 60 * 60 * 1000
const REMOVED_KEPT_MS = WEEK_MS
const REMOVED_MAX = 20
const SUGGESTIONS_MAX = 8
const PRIVATE_FOLDER = 0o700
const PRIVATE_FILE = 0o600

export type TextHookWho = Pick<TextHookChange, 'via' | 'by'>

export interface TextHooksDeps {
    store: RelationStore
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
}

interface Added {
    at: number
    when: TextHookWhen
    sessionId: string
    hookId: string
}

const isRemoved = (hook: TextHook): boolean => hook.change.what === 'removed'

function contentOf({ name, enabled, when, target, text }: TextHookContent): TextHookContent {
    return { name, enabled, when, target, text }
}

/** With its heading and the empty line after it. */
const printedLength = ({ name, characters }: Pick<TextHookView, 'name' | 'characters'>): number => textHookHeading(name).length + 1 + characters + 2

/**
 * The person's text hooks (decision 0040): kept in config.json, and written out for the SessionStart script to read —
 * a hook's words once (`words/<hook>/`), and per session the hooks it gets (`sessions/<id>.start`, `.compact`).
 */
export class TextHooks {
    private hooks: TextHook[]
    private problem: string | undefined
    private readonly folder: string
    private readonly written = new Map<string, string>()

    constructor(private readonly deps: TextHooksDeps) {
        this.folder = join(deps.root, 'text-hooks')
        this.hooks = readTextHooks(deps.store.get(TEXT_HOOKS_KEY)).filter((hook) => !isRemoved(hook) || this.now() - hook.change.at < REMOVED_KEPT_MS)
    }

    get scriptPath(): string {
        return join(this.deps.root, 'hooks', TEXT_HOOK_SCRIPT_NAME)
    }

    state(): TextHooksState {
        const added = this.readAdded()
        const sessions = this.deps.sessions()
        const names = new Map(sessions.map((session) => [session.id, session.name]))
        const views = this.hooks.map((hook) => this.view(hook, added, sessions, names))
        const leftOut = this.leftOut(views, sessions)
        return {
            hooks: views.map((view) => ({ ...view, leftOut: leftOut.get(view.id)?.size ?? 0 })),
            ...(this.problem ? { problem: this.problem } : {})
        }
    }

    create(input: Record<string, unknown>, who: TextHookWho): TextHookResult {
        if (this.hooks.filter((hook) => !isRemoved(hook)).length >= TEXT_HOOKS_MAX) return { ok: false, message: `At most ${TEXT_HOOKS_MAX} hooks. Remove one first.` }
        const content = checkTextHook(input)
        if (!content.ok) return content
        const refused = this.filesProblem(content.value.text)
        if (refused) return { ok: false, message: refused }
        const hook: TextHook = { ...content.value, id: randomUUID(), createdAt: this.now(), change: { what: 'added', ...who, at: this.now() } }
        return this.save([...this.hooks, hook], hook.id)
    }

    update(id: string, input: Record<string, unknown>, who: TextHookWho): TextHookResult {
        const hook = this.live(id)
        if (!hook) return { ok: false, message: 'No such hook. It may have been removed.' }
        const content = checkTextHook(input, hook)
        if (!content.ok) return content
        const refused = content.value.text === hook.text ? null : this.filesProblem(content.value.text)
        if (refused) return { ok: false, message: refused }
        if (JSON.stringify(content.value) === JSON.stringify(contentOf(hook))) return { ok: true, id }
        return this.replace({ ...hook, ...content.value, before: contentOf(hook), change: { what: 'changed', ...who, at: this.now() } })
    }

    remove(id: string, who: TextHookWho): TextHookResult {
        const hook = this.live(id)
        if (!hook) return { ok: false, message: 'No such hook. It may have been removed.' }
        return this.replace({ ...hook, change: { what: 'removed', ...who, at: this.now() } })
    }

    /** Takes back the last change: a new hook goes, a removed one is back, a changed one is as it was before. */
    undo(id: string, who: TextHookWho): TextHookResult {
        const hook = this.hooks.find((one) => one.id === id)
        if (!hook) return { ok: false, message: 'No such hook.' }
        if (hook.change.what === 'added') return this.remove(id, who)
        const change: TextHookChange = { what: 'undone', ...who, at: this.now() }
        if (isRemoved(hook)) return this.replace({ ...hook, change })
        if (!hook.before) return { ok: false, message: 'There is no change to take back.' }
        return this.replace({ ...hook, ...hook.before, before: contentOf(hook), change })
    }

    /** At app start: the settings entries are put right again, and what the script reads is written anew. */
    start(): void {
        // the lists on disk may still name the words of before
        if (!this.apply()) return
        try {
            this.prune()
        } catch (error) {
            console.error('[text-hooks] tidying up failed:', error)
        }
    }

    /** Sessions were opened, closed or relabelled. */
    sessionsChanged(): void {
        if (this.hooks.length === 0 || this.deps.heldBecause) return
        try {
            if (this.active().length > 0 && !existsSync(this.scriptPath)) this.writeScript()
            this.writeSessions()
        } catch (error) {
            console.error('[text-hooks] the session lists could not be written:', error)
        }
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private live(id: string): TextHook | undefined {
        return this.hooks.find((hook) => hook.id === id && !isRemoved(hook))
    }

    private replace(hook: TextHook): TextHookResult {
        return this.save(this.hooks.map((one) => (one.id === hook.id ? hook : one)), hook.id)
    }

    private save(hooks: TextHook[], id: string): TextHookResult {
        const removed = hooks.filter(isRemoved).sort((a, b) => b.change.at - a.change.at)
        const dropped = new Set(removed.slice(REMOVED_MAX))
        this.hooks = hooks.filter((hook) => !dropped.has(hook))
        this.deps.store.set(TEXT_HOOKS_KEY, this.hooks)
        this.apply()
        this.deps.onChange()
        return { ok: true, id }
    }

    private active(): TextHook[] {
        return this.hooks.filter((hook) => hook.enabled && !isRemoved(hook))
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
        writeFileSync(this.scriptPath, textHookScript(this.folder), 'utf-8')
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
            if (lists.has(name)) continue
            rmSync(join(folder, name), { force: true })
            this.written.delete(name)
        }
        for (const [name, list] of lists) {
            if (this.written.get(name) === list && existsSync(join(folder, name))) continue
            this.writeWhole(join(folder, name), list)
            this.written.set(name, list)
        }
    }

    /** A hook's words, under a name that changes with them: a script that reads them now is not handed half of the next. */
    private writeWords(hook: TextHook): string {
        const parts: Array<{ kind: 'txt' | 'path'; content: string }> = []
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
                parts.push({ kind: 'path', content: `${this.expand(part.file)}\n` })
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
    suggestFiles(typed: string): string[] {
        const path = typedFilePath(typed)
        const cut = path.lastIndexOf('/') + 1
        const [folder, start] = [path.slice(0, cut), path.slice(cut).normalize('NFC').toLowerCase()]
        try {
            return readdirSync(this.expand(folder), { withFileTypes: true })
                .filter(({ name }) => name.normalize('NFC').toLowerCase().startsWith(start) && (!name.startsWith('.') || start.startsWith('.')))
                .filter((entry) => !isProtectedPath(join(this.expand(folder), entry.name), [this.deps.home], this.deps.ownFolders()))
                .map((entry) => `${folder}${entry.name}${entry.isDirectory() ? '/' : ''}`)
                .sort((a, b) => a.localeCompare(b))
                .slice(0, SUGGESTIONS_MAX)
        } catch {
            return []
        }
    }

    private expand(path: string): string {
        return path.startsWith('~/') ? join(this.deps.home, path.slice(2)) : path
    }

    private readFile(path: string): TextHookFile & { text?: string } {
        const full = this.expand(path)
        try {
            const real = realpathSync(full)
            const homes = [this.deps.home, existsSync(this.deps.home) ? realpathSync(this.deps.home) : this.deps.home]
            if (isProtectedPath(real, homes, this.deps.ownFolders()) || isProtectedPath(full, homes, this.deps.ownFolders())) {
                return { path, problem: 'is on the protected list (keys, credentials, the shell\'s secrets)' }
            }
            const stat = statSync(real)
            if (!stat.isFile()) return { path, problem: 'is not a file' }
            if (stat.size > TEXT_HOOK_FILE_BYTES) return { path, characters: stat.size, problem: `is larger than ${TEXT_HOOK_FILE_BYTES / 1000} KB` }
            const text = readFileSync(real, 'utf-8')
            if (text.includes('\u0000')) return { path, problem: 'is not a text file' }
            return { path, characters: text.length, text }
        } catch (error) {
            return { path, problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'is not there' : 'cannot be read' }
        }
    }

    /** Why this text cannot be saved. */
    private filesProblem(text: string): string | null {
        if (hasUnclosedFile(text)) return 'A file after @" has no closing ".'
        const files = textHookFiles(text).map((path) => this.readFile(path))
        const bad = files.find((file) => file.problem)
        if (bad) return `${bad.path} ${bad.problem}.`
        const characters = this.countCharacters(text, files)
        return characters > TEXT_HOOK_MAX_CHARACTERS ? `With its files it is ${characters.toLocaleString('en-US')} characters: at most ${TEXT_HOOK_MAX_CHARACTERS.toLocaleString('en-US')} fit.` : null
    }

    private countCharacters(text: string, files: TextHookFile[]): number {
        const sizes = new Map(files.map((file) => [file.path, file.characters ?? 0]))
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
                    if (!active.has(view.id) || !view.when.includes(when) || !textHookIsFor(view.target, session)) continue
                    const length = printedLength(view)
                    if (length <= room) room -= length
                    else out.set(view.id, (out.get(view.id) ?? new Set()).add(session.id))
                }
            }
        }
        return out
    }

    private view(hook: TextHook, added: Added[], sessions: TextHookSession[], names: Map<string, string>): TextHookView {
        const files = textHookFiles(hook.text).map((path): TextHookFile => {
            const { text: _text, ...file } = this.readFile(path)
            return file
        })
        const characters = this.countCharacters(hook.text, files)
        const mine = added.filter((one) => one.hookId === hook.id)
        const last = mine.at(-1)
        const session = last && names.get(last.sessionId)
        return {
            ...hook,
            files,
            characters,
            tooLong: printedLength({ name: hook.name, characters }) > TEXT_HOOK_SESSION_CHARACTERS,
            leftOut: 0,
            sessions: sessions.filter((one) => textHookIsFor(hook.target, one)).length,
            added: {
                week: mine.filter((one) => this.now() - one.at < WEEK_MS).length,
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
