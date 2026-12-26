import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { textHookCommand, TEXT_HOOK_WHENS, type TextHookWhen } from '../shared/textHooks'

const HOOK_TIMEOUT_SECONDS = 5
const PRIVATE_FILE = 0o600

/** Claude Code's own words for how a session starts. A resumed conversation already holds what was added to it. */
const MATCHERS: Record<TextHookWhen, string> = { start: 'startup|clear', compact: 'compact' }

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Ours is the very command the app writes: a command of the person's may name the script too. */
const isOurs = (hook: unknown, script: string): boolean => isObject(hook) && TEXT_HOOK_WHENS.some((when) => hook.command === textHookCommand(script, when))

const isBrokenLink = (path: string): boolean => !existsSync(path) && (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false)

/** The settings with our two entries, or without them. Every other entry stays as it is, in its place. */
export function withTextHooks(settings: Json, script: string, on: boolean): Json {
    const hooks = settings.hooks
    if (hooks !== undefined && !isObject(hooks)) throw new Error('"hooks" in it is not a list of events')
    const groups = hooks?.SessionStart
    if (groups !== undefined && !Array.isArray(groups)) throw new Error('"SessionStart" in it is not a list')
    const holdsOurs = (groups ?? []).some((group: unknown) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some((hook) => isOurs(hook, script)))
    if (!on && !holdsOurs) return settings
    const kept = (groups ?? []).flatMap((group: unknown) => {
        if (!isObject(group) || !Array.isArray(group.hooks) || !group.hooks.some((hook) => isOurs(hook, script))) return [group]
        const others = group.hooks.filter((hook) => !isOurs(hook, script))
        return others.length > 0 ? [{ ...group, hooks: others }] : []
    })
    const ours = on
        ? TEXT_HOOK_WHENS.map((when) => ({
              matcher: MATCHERS[when],
              hooks: [{ type: 'command', command: textHookCommand(script, when), timeout: HOOK_TIMEOUT_SECONDS }]
          }))
        : []
    const next = [...kept, ...ours]
    const { SessionStart: _was, ...otherEvents } = hooks ?? {}
    const events = next.length > 0 ? { ...hooks, SessionStart: next } : otherEvents
    if (Object.keys(events).length > 0) return { ...settings, hooks: events }
    const { hooks: _none, ...rest } = settings
    return rest
}

const read = (path: string): string | null => (existsSync(path) ? readFileSync(path, 'utf-8') : null)

const indentOf = (raw: string): string | number => /^\{\s*?\n([ \t]+)"/.exec(raw)?.[1] ?? 2

/**
 * Puts the entries in the person's settings file or takes them out. The file is replaced whole, and only when it still
 * holds what was read; the first time a copy is kept. A linked file is written where it is, so the link stays.
 */
export function installTextHooks(options: { settingsPath: string; script: string; backup: string; on: boolean; beforeWrite?: () => void }): { problem?: string } {
    const { settingsPath, script, on } = options
    const shown = settingsPath.replace(/^.*(?=\/\.claude\/)/, '~')
    try {
        if (isBrokenLink(settingsPath)) return on ? { problem: `${shown} is a link to a file that is not there, so nothing was written. Put the file back, then change a hook again.` } : {}
        const path = existsSync(settingsPath) ? realpathSync(settingsPath) : settingsPath
        const raw = read(path)
        let settings: unknown = {}
        try {
            if (raw?.trim()) settings = JSON.parse(raw)
        } catch {
            return on || raw!.includes(script) ? { problem: `${shown} is not valid JSON, so it was left as it is. Repair it, then change a hook again.` } : {}
        }
        if (!isObject(settings)) return { problem: `${shown} does not hold settings, so it was left as it is.` }
        const next = withTextHooks(settings, script, on)
        if (JSON.stringify(next) !== JSON.stringify(settings)) {
            const text = `${JSON.stringify(next, null, indentOf(raw ?? ''))}\n`
            mkdirSync(dirname(path), { recursive: true })
            if (raw !== null && !existsSync(options.backup)) {
                mkdirSync(dirname(options.backup), { recursive: true })
                copyFileSync(path, options.backup)
            }
            const fresh = join(dirname(path), `.settings.json.climanager-${process.pid}`)
            try {
                writeFileSync(fresh, text, { encoding: 'utf-8', mode: PRIVATE_FILE })
                if (raw !== null) chmodSync(fresh, statSync(path).mode & 0o777)
                options.beforeWrite?.()
                if (read(path) !== raw) return { problem: `${shown} changed while it was being written, so it was left as it is. Change a hook again.` }
                renameSync(fresh, path)
            } finally {
                rmSync(fresh, { force: true })
            }
        }
        if (on && next.disableAllHooks === true) return { problem: `Hooks are turned off for Claude Code: "disableAllHooks" is true in ${shown}.` }
        return {}
    } catch (error) {
        return { problem: `${shown} could not be changed: ${error instanceof Error ? error.message : String(error)}` }
    }
}
