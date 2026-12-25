import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, copyFileSync, readdirSync, statSync, unlinkSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { HookInstallState, HookTargetState, HookIntegrationSettings } from '../shared/types'
import { CLAUDE_HOOK_SCRIPT, CLAUDE_STATUSLINE_SCRIPT, CODEX_NOTIFY_SCRIPT, HOOK_MARKER, withDelegate } from './hookScripts'

/**
 * Installs and removes the official CLI hook bridges.
 *
 * The hard requirement here is that we are editing configuration files the user
 * owns and that other tools also write to. Every operation therefore:
 *   - backs the file up before the first modification,
 *   - preserves entries we did not create,
 *   - captures any command we displace so it still runs (and can be restored),
 *   - reports failure per target instead of throwing, so one broken
 *     integration never disables the others or blocks app startup.
 */

/** Claude Code lifecycle events we subscribe to. */
const CLAUDE_HOOK_EVENTS = [
    'SessionStart',
    'UserPromptSubmit',
    'Stop',
    'PermissionRequest',
    'Notification',
    'SessionEnd'
] as const

/** Hook scripts finish in microseconds; a short timeout bounds any pathology. */
const HOOK_TIMEOUT_SECONDS = 5

interface StatusLine {
    command: string
    [option: string]: unknown
}

interface PersistedState {
    /** statusLine command that existed before we wrapped it. */
    claudeStatusLineOriginal?: string
    /** The whole statusLine that command was in. 1.62.0 knows only the command: this counts while the two agree. */
    claudeStatusLineWhole?: StatusLine
    /** notify command that existed before we wrapped it. */
    codexNotifyOriginal?: string[]
}

export class HookInstaller {
    // CLIMANAGER_HOME lets the automated tests point the whole integration at a
    // temp directory, so a test run can never write to the real ~/.climanager.
    private readonly root = process.env.CLIMANAGER_HOME || join(homedir(), '.climanager')
    private readonly hooksDir = join(this.root, 'hooks')
    private readonly backupsDir = join(this.root, 'backups')
    private readonly statePath = join(this.root, 'hook-state.json')

    readonly spoolDir = join(this.root, 'events')

    private readonly claudeSettingsPath = join(homedir(), '.claude', 'settings.json')
    private readonly codexConfigPath = join(homedir(), '.codex', 'config.toml')

    get claudeHookScriptPath(): string {
        return join(this.hooksDir, 'claude-hook.sh')
    }

    get claudeStatusLineScriptPath(): string {
        return join(this.hooksDir, 'claude-statusline.sh')
    }

    get codexNotifyScriptPath(): string {
        return join(this.hooksDir, 'codex-notify.sh')
    }

    /** What `notify` runs while the hooks are on. */
    private get ourNotify(): string[] {
        return ['/bin/sh', this.codexNotifyScriptPath]
    }

    // ------------------------------------------------------------------
    // Persisted state
    // ------------------------------------------------------------------

    private readState(): PersistedState {
        try {
            if (!existsSync(this.statePath)) return {}
            return JSON.parse(readFileSync(this.statePath, 'utf-8')) as PersistedState
        } catch {
            return {}
        }
    }

    private writeState(state: PersistedState): void {
        try {
            mkdirSync(this.root, { recursive: true })
            writeFileSync(this.statePath, JSON.stringify(state, null, 2), 'utf-8')
        } catch (error) {
            console.error('[HookInstaller] Failed to persist state:', error)
        }
    }

    /**
     * Copies a config file aside before the first time we touch it. Keeping only
     * the pre-CLI-Manager version means a later restore cannot resurrect a
     * half-written state from one of our own runs.
     */
    private backupOnce(filePath: string, label: string): void {
        try {
            if (!existsSync(filePath)) return
            mkdirSync(this.backupsDir, { recursive: true })
            const target = join(this.backupsDir, `${label}.original`)
            if (existsSync(target)) return
            copyFileSync(filePath, target)
        } catch (error) {
            console.error(`[HookInstaller] Backup failed for ${label}:`, error)
        }
    }

    // ------------------------------------------------------------------
    // Script materialization
    // ------------------------------------------------------------------

    /**
     * Writes the bridge scripts to disk. They are rendered rather than shipped
     * as assets because the delegate command is baked in, and because scripts
     * inside an asar archive cannot be executed by an external process.
     */
    private writeScripts(state: PersistedState): void {
        mkdirSync(this.hooksDir, { recursive: true })
        mkdirSync(this.spoolDir, { recursive: true })

        const files: Array<[string, string]> = [
            [this.claudeHookScriptPath, CLAUDE_HOOK_SCRIPT],
            [
                this.claudeStatusLineScriptPath,
                withDelegate(CLAUDE_STATUSLINE_SCRIPT, state.claudeStatusLineOriginal, 'stdin', true)
            ],
            [
                this.codexNotifyScriptPath,
                withDelegate(CODEX_NOTIFY_SCRIPT, this.formatCodexDelegate(state.codexNotifyOriginal), 'argv')
            ]
        ]

        for (const [path, content] of files) {
            writeFileSync(path, content, 'utf-8')
            chmodSync(path, 0o755)
        }
    }

    /** Codex stores notify as an argv array; rebuild a quoted shell command. */
    private formatCodexDelegate(original?: string[]): string | undefined {
        if (!original || original.length === 0) return undefined
        return original.map((part) => `'${part.replace(/'/g, `'\\''`)}'`).join(' ')
    }

    // ------------------------------------------------------------------
    // Claude Code: ~/.claude/settings.json
    // ------------------------------------------------------------------

    private readClaudeSettings(): Record<string, any> {
        if (!existsSync(this.claudeSettingsPath)) return {}
        const raw = readFileSync(this.claudeSettingsPath, 'utf-8').trim()
        if (!raw) return {}
        return JSON.parse(raw) as Record<string, any>
    }

    private writeClaudeSettings(settings: Record<string, any>): void {
        mkdirSync(join(homedir(), '.claude'), { recursive: true })
        writeFileSync(this.claudeSettingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8')
    }

    private isOurCommand(command: unknown): boolean {
        return typeof command === 'string' && command.includes(HOOK_MARKER)
    }

    /** True when the command string points at one of the scripts we installed. */
    private isOurScriptPath(command: unknown): boolean {
        if (typeof command !== 'string') return false
        return (
            command.includes(this.claudeHookScriptPath) ||
            command.includes(this.claudeStatusLineScriptPath) ||
            command.includes(this.codexNotifyScriptPath)
        )
    }

    private installClaudeHooks(): HookTargetState {
        try {
            this.backupOnce(this.claudeSettingsPath, 'claude-settings.json')
            const settings = this.readClaudeSettings()
            const hooks: Record<string, any[]> = settings.hooks ?? {}

            const command = `"${this.claudeHookScriptPath}"`

            for (const event of CLAUDE_HOOK_EVENTS) {
                const existing: any[] = Array.isArray(hooks[event]) ? hooks[event] : []

                // Drop any previous entry of ours, then re-add. This makes the
                // install idempotent and picks up path changes after an app move.
                const preserved = existing
                    .map((group) => {
                        if (!group || !Array.isArray(group.hooks)) return group
                        const kept = group.hooks.filter((h: any) => !this.isOurScriptPath(h?.command))
                        return { ...group, hooks: kept }
                    })
                    .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0)

                preserved.push({
                    matcher: '*',
                    hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS }]
                })

                hooks[event] = preserved
            }

            settings.hooks = hooks
            this.writeClaudeSettings(settings)
            return { installed: true }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            console.error('[HookInstaller] Claude hooks install failed:', message)
            return { installed: false, error: message }
        }
    }

    /**
     * The status line with another command and the person's `padding`. `refreshInterval` is left out: every refresh runs
     * our script, which writes a spool file, and nobody reads those while the app is closed.
     */
    private statusLineWith(current: { padding?: unknown } | undefined, command: string): Record<string, unknown> {
        return { type: 'command', command, ...(current?.padding !== undefined ? { padding: current.padding } : {}) }
    }

    /** The person's status line again: its options as they were, or as changed on our line since. */
    private theirStatusLine(ours: StatusLine, command: string, whole: StatusLine | undefined): Record<string, unknown> {
        return { ...(whole?.command === command ? whole : { type: 'command' }), ...ours, command }
    }

    private installClaudeStatusLine(): HookTargetState {
        try {
            this.backupOnce(this.claudeSettingsPath, 'claude-settings.json')
            const settings = this.readClaudeSettings()
            const state = this.readState()

            const current = settings.statusLine
            const currentCommand: string | undefined =
                current && current.type === 'command' && typeof current.command === 'string'
                    ? current.command
                    : undefined

            // Only capture a delegate the first time. Re-reading our own wrapper
            // on a second install would make the script invoke itself forever.
            if (currentCommand && !this.isOurScriptPath(currentCommand) && !this.isOurCommand(currentCommand)) {
                state.claudeStatusLineOriginal = currentCommand
                state.claudeStatusLineWhole = current
                this.writeState(state)
            }

            // Render the script now that we know what to delegate to.
            this.writeScripts(state)

            settings.statusLine = this.statusLineWith(current, `"${this.claudeStatusLineScriptPath}"`)
            this.writeClaudeSettings(settings)

            return { installed: true, wrapped: state.claudeStatusLineOriginal }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            console.error('[HookInstaller] Claude statusLine install failed:', message)
            return { installed: false, error: message }
        }
    }

    // ------------------------------------------------------------------
    // Codex: ~/.codex/config.toml
    // ------------------------------------------------------------------

    /**
     * Rewrites the root-level `notify` key.
     *
     * A full TOML parser is deliberately avoided: this file holds the user's
     * entire Codex configuration and a lossy round-trip would destroy comments
     * and formatting. We only touch the single line we own, and refuse to act
     * at all when the existing value spans multiple lines or cannot be read:
     * replacing a notifier we did not capture would lose it for good.
     */
    private setCodexNotify(lines: string[], value: string[] | null): { lines: string[]; previous?: string[] } {
        const serialized = value ? this.notifyLine(value) : null
        const { boundary, existingIndex } = this.findCodexNotify(lines)

        if (existingIndex === -1) {
            if (!serialized) return { lines }
            // Insert after any leading comment block so the file still reads well.
            let insertAt = 0
            while (insertAt < boundary && /^\s*(#|$)/.test(lines[insertAt])) insertAt++
            const next = [...lines]
            next.splice(insertAt, 0, serialized)
            return { lines: next }
        }

        const existingLine = lines[existingIndex]
        const opens = (existingLine.match(/\[/g) ?? []).length
        const closes = (existingLine.match(/\]/g) ?? []).length
        if (opens !== closes) {
            throw new Error('notify spans multiple lines; refusing to edit config.toml automatically')
        }

        const previous = this.wordsOnLine(existingLine)
        if (!previous && !this.isOurNotify(lines, existingIndex)) {
            throw new Error('notify is written in a form that cannot be read here; refusing to edit config.toml automatically')
        }

        const next = [...lines]
        if (serialized) {
            next[existingIndex] = serialized
        } else {
            next.splice(existingIndex, 1)
        }
        return { lines: next, previous }
    }

    private notifyLine(words: string[]): string {
        return `notify = [${words.map((word) => JSON.stringify(word)).join(', ')}]`
    }

    private wordsOnLine(line: string): string[] | undefined {
        try {
            const parsed = JSON.parse(line.slice(line.indexOf('=') + 1).trim())
            return Array.isArray(parsed) ? parsed.map(String) : undefined
        } catch {
            // Not JSON (single quotes, a comment after it, a comma at the end).
            return undefined
        }
    }

    /**
     * 1.62.0 took the first line that begins with `notify =`, also inside a long text: it wrote our line there and
     * remembered the words of the text. The lines with those words back in the text, or null when there is nothing to put back.
     */
    private withTextPutBack(lines: string[], remembered: string[] | undefined): string[] | null {
        const inside = this.linesInsideValue(lines)
        const ours = this.notifyLine(this.ourNotify)
        // An editor may have put a blank, a comment or a CR next to it since
        const at = lines.findIndex((line, i) => inside[i] && line.trim().replace(/\s+#.*$/, '') === ours)
        if (at === -1 || !remembered) return null
        return lines.map((line, i) => (i === at ? line.replace(ours, () => this.notifyLine(remembered)) : line))
    }

    /** Our line is on `notify` and in a text, and one command is remembered: a guess could lose the person's, or run words of the text. */
    private whoseCommandIsUnknown(): string {
        const shown = (file: string): string => file.replace(homedir(), '~')
        return (
            "CLI Manager's line is in config.toml twice, as the notifier and in a longer text, so where your command goes back to is not known. " +
            `It may be in ${shown(this.statePath)}, or in ${shown(join(this.backupsDir, 'codex-config.toml.original'))}, the file from before this was first turned on. ` +
            'Write it on one line, as the notify that is not in the text, then turn this on and off once.'
        )
    }

    /** Where the root keys end, and the lines a root-level `notify` starts on: the first (-1: none), and all (a file can hold two by mistake). */
    private findCodexNotify(lines: string[]): { boundary: number; existingIndex: number; all: number[] } {
        // Root keys must precede the first table header in TOML.
        const inside = this.linesInsideValue(lines)
        let boundary = lines.findIndex((line, i) => !inside[i] && /^\s*\[/.test(line))
        if (boundary === -1) boundary = lines.length

        const all = lines.flatMap((line, i) => (i < boundary && !inside[i] && /^\s*(?:notify|"notify"|'notify')\s*=/.test(line) ? [i] : []))
        return { boundary, existingIndex: all[0] ?? -1, all }
    }

    /** The lines without the `notify` of ours that is one too many: beside the person's own, or beside another of ours. */
    private withoutSecondNotify(lines: string[], remembered: string[] | undefined): string[] {
        // the line of ours stands for a command of the person's: taking it out would lose that one
        const { all } = this.findCodexNotify(lines)
        const ours = all.filter((at) => this.isOurNotify(lines, at))
        if (remembered && ours.length < all.length) return lines
        const extra = ours.length === all.length ? ours.slice(0, -1) : ours
        const wholeOnItsLine = extra.every((at) => lines[at].split('[').length === lines[at].split(']').length)
        return wholeOnItsLine ? lines.filter((_, i) => !extra.includes(i)) : lines
    }

    /** Whether the value of the `notify` that starts at this line runs our script. In a comment our script is only words. */
    private isOurNotify(lines: string[], start: number): boolean {
        let value = ''
        for (const line of lines.slice(start)) {
            value += line.match(/^(?:[^#"']|"(?:\\.|[^"\\])*"|'[^']*')*/)?.[0] ?? ''
            if (value.split('[').length <= value.split(']').length) break
        }
        return value.includes(this.codexNotifyScriptPath) || value.includes(HOOK_MARKER)
    }

    /** Which lines begin inside a multi-line string or a list, where `[` is no table and `notify =` only words. */
    private linesInsideValue(lines: string[]): boolean[] {
        let open: string | null = null
        let lists = 0
        const inList: boolean[] = []
        const inText = lines.map((line) => {
            const startsInside = open !== null
            inList.push(lists > 0)
            // a comment, the start of a multi-line string, a whole string on this line (which may hold """ itself), or a bracket
            const token = /#|"""|'''|"(?:\\.|[^"\\])*"|'[^']*'|[[\]]/g
            const unescaped = line.replace(/\\./g, '__')
            for (let at = 0; at < line.length; ) {
                if (open !== null) {
                    const end = (open === '"""' ? unescaped : line).indexOf(open, at)
                    if (end === -1) break
                    at = end + open.length
                    open = null
                    continue
                }
                token.lastIndex = at
                const found = token.exec(line)?.[0]
                if (!found || found === '#') break
                if (found === '"""' || found === "'''") open = found
                if (found === '[') lists++
                if (found === ']') lists--
                at = token.lastIndex
            }
            return startsInside
        })
        // one that never ends was misread, or the file is broken: go on without it
        if (open !== null) return lines.map(() => false)
        return lists !== 0 ? inText : inText.map((text, i) => text || inList[i])
    }

    private installCodexNotify(): HookTargetState {
        try {
            if (!existsSync(this.codexConfigPath)) {
                // Not an error: plenty of users do not have Codex. Reporting it
                // as a fault would put a warning in Settings for a machine that
                // is behaving exactly as expected.
                return { installed: false, skipped: true, skipReason: 'Codex is not installed on this machine' }
            }

            this.backupOnce(this.codexConfigPath, 'codex-config.toml')
            const state = this.readState()
            const written = readFileSync(this.codexConfigPath, 'utf-8').split('\n')
            const { existingIndex } = this.findCodexNotify(written)

            // The person wrote the words of the text back themselves: they are no command to run, or to put back later
            const inText = this.linesInsideValue(written)
            const remembered = state.codexNotifyOriginal
            if (remembered && existingIndex === -1 && !this.withTextPutBack(written, remembered) && written.some((line, i) => inText[i] && line.trim() === this.notifyLine(remembered))) {
                delete state.codexNotifyOriginal
                this.writeState(state)
            }

            // With `notify` ours as well, the words remembered may be its own: they stay remembered.
            const isOurs = existingIndex !== -1 && this.isOurNotify(written, existingIndex)
            const mended = isOurs ? null : this.withTextPutBack(written, state.codexNotifyOriginal)
            if (mended) {
                writeFileSync(this.codexConfigPath, mended.join('\n'), 'utf-8')
                delete state.codexNotifyOriginal
                this.writeState(state)
            }

            const { lines: nextLines, previous } = this.setCodexNotify(this.withoutSecondNotify(mended ?? written, state.codexNotifyOriginal), this.ourNotify)

            // Same self-chaining guard as the status line.
            if (previous && !previous.some((part) => part.includes(HOOK_MARKER) || part === this.codexNotifyScriptPath)) {
                state.codexNotifyOriginal = previous
                this.writeState(state)
            }

            this.writeScripts(state)
            writeFileSync(this.codexConfigPath, nextLines.join('\n'), 'utf-8')

            const wrapped = state.codexNotifyOriginal?.join(' ')
            return { installed: true, wrapped }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            console.error('[HookInstaller] Codex notify install failed:', message)
            return { installed: false, error: message }
        }
    }

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    /**
     * Brings the on-disk configuration in line with `settings`. Safe to call on
     * every app start: each step is idempotent and repairs stale script paths.
     */
    install(settings: HookIntegrationSettings): HookInstallState {
        const state: HookInstallState = {
            claudeHooks: { installed: false },
            claudeStatusLine: { installed: false },
            codexNotify: { installed: false }
        }

        if (!settings.enabled) {
            return state
        }

        this.writeScripts(this.readState())

        if (settings.claudeHooks) state.claudeHooks = this.installClaudeHooks()
        if (settings.claudeStatusLine) state.claudeStatusLine = this.installClaudeStatusLine()
        if (settings.codexNotify) state.codexNotify = this.installCodexNotify()

        return state
    }

    /** Whether a file that could not be changed still names one of our scripts. One that cannot even be read may. */
    private mayStillName(filePath: string, scriptPath: string): boolean {
        try {
            return readFileSync(filePath, 'utf-8').includes(scriptPath)
        } catch {
            return true
        }
    }

    /** Removes our entries and restores anything we displaced. An error is for a target that is still in its file. */
    uninstall(): HookInstallState {
        const result: HookInstallState = {
            claudeHooks: { installed: false },
            claudeStatusLine: { installed: false },
            codexNotify: { installed: false }
        }
        const state = this.readState()
        // What could not be put back this time is still owed.
        const owed: PersistedState = {}

        // Claude hooks + statusLine
        try {
            if (existsSync(this.claudeSettingsPath)) {
                const settings = this.readClaudeSettings()

                if (settings.hooks) {
                    for (const event of Object.keys(settings.hooks)) {
                        const groups: any[] = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : []
                        const cleaned = groups
                            .map((group) => {
                                if (!group || !Array.isArray(group.hooks)) return group
                                return { ...group, hooks: group.hooks.filter((h: any) => !this.isOurScriptPath(h?.command)) }
                            })
                            .filter((group) => !Array.isArray(group?.hooks) || group.hooks.length > 0)

                        if (cleaned.length > 0) settings.hooks[event] = cleaned
                        else delete settings.hooks[event]
                    }
                    if (Object.keys(settings.hooks).length === 0) delete settings.hooks
                }

                if (settings.statusLine && this.isOurScriptPath(settings.statusLine.command)) {
                    if (state.claudeStatusLineOriginal) {
                        settings.statusLine = this.theirStatusLine(settings.statusLine, state.claudeStatusLineOriginal, state.claudeStatusLineWhole)
                    } else {
                        delete settings.statusLine
                    }
                }

                this.writeClaudeSettings(settings)
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (this.mayStillName(this.claudeSettingsPath, this.claudeHookScriptPath)) result.claudeHooks = { installed: false, error: message }
            if (this.mayStillName(this.claudeSettingsPath, this.claudeStatusLineScriptPath)) result.claudeStatusLine = { installed: false, error: message }
            owed.claudeStatusLineOriginal = state.claudeStatusLineOriginal
            owed.claudeStatusLineWhole = state.claudeStatusLineWhole
        }

        // Codex notify
        try {
            if (existsSync(this.codexConfigPath)) {
                const raw = readFileSync(this.codexConfigPath, 'utf-8')
                const written = raw.split('\n')
                const { existingIndex: notifyAt } = this.findCodexNotify(written)
                const isOurs = notifyAt !== -1 && this.isOurNotify(written, notifyAt)
                const mended = this.withTextPutBack(written, state.codexNotifyOriginal)
                if (isOurs && mended) throw new Error(this.whoseCommandIsUnknown())
                const owedToNotify = mended ? undefined : state.codexNotifyOriginal
                const lines = this.withoutSecondNotify(mended ?? written, owedToNotify)
                const { existingIndex } = this.findCodexNotify(lines)
                const now = lines.join('\n')
                const namesOurs = now.includes(this.codexNotifyScriptPath) || now.includes(HOOK_MARKER)

                // Only touch `notify` when it is ours. Without this check an
                // uninstall deletes whatever the user had configured — and the
                // enable path runs uninstall() first, so the very act of
                // switching the integration on destroyed their notify program.
                // With no `notify` left (ours was commented out by hand) the one we displaced still goes back.
                if (existingIndex === -1 ? namesOurs : this.isOurNotify(lines, existingIndex)) {
                    const { lines: nextLines } = this.setCodexNotify(lines, owedToNotify ?? null)
                    writeFileSync(this.codexConfigPath, nextLines.join('\n'), 'utf-8')
                } else if (now !== raw) {
                    writeFileSync(this.codexConfigPath, now, 'utf-8')
                }
            }
        } catch (error) {
            result.codexNotify = { installed: false, error: error instanceof Error ? error.message : String(error) }
            owed.codexNotifyOriginal = state.codexNotifyOriginal
        }

        // Forget restored delegates so a future install re-captures the truth.
        this.writeState(owed)
        return result
    }

    /** Takes everything out, then puts in what `settings` has on. What a connection that is off left in its file is told as well. */
    change(settings: HookIntegrationSettings): HookInstallState {
        const left = this.uninstall()
        const state = this.install(settings)
        for (const target of ['claudeHooks', 'claudeStatusLine', 'codexNotify'] as const) {
            if (!(settings.enabled && settings[target]) && left[target].error) state[target] = left[target]
        }
        return state
    }

    /**
     * Reports what is actually present on disk rather than what we believe we
     * wrote. Another tool (or the user) may have rewritten these files since.
     */
    verify(): HookInstallState {
        const result: HookInstallState = {
            claudeHooks: { installed: false },
            claudeStatusLine: { installed: false },
            codexNotify: { installed: false }
        }
        const state = this.readState()

        try {
            const settings = this.readClaudeSettings()
            const hooks = settings.hooks ?? {}
            const registered = CLAUDE_HOOK_EVENTS.filter((event) => {
                const groups: any[] = Array.isArray(hooks[event]) ? hooks[event] : []
                return groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some((h: any) => this.isOurScriptPath(h?.command)))
            })
            result.claudeHooks = {
                installed: registered.length === CLAUDE_HOOK_EVENTS.length,
                error:
                    registered.length > 0 && registered.length < CLAUDE_HOOK_EVENTS.length
                        ? `Only ${registered.length}/${CLAUDE_HOOK_EVENTS.length} events registered`
                        : undefined
            }
            result.claudeStatusLine = {
                installed: this.isOurScriptPath(settings.statusLine?.command),
                wrapped: state.claudeStatusLineOriginal
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            result.claudeHooks = { installed: false, error: message }
            result.claudeStatusLine = { installed: false, error: message }
        }

        try {
            if (existsSync(this.codexConfigPath)) {
                const lines = readFileSync(this.codexConfigPath, 'utf-8').split('\n')
                const { existingIndex } = this.findCodexNotify(lines)
                result.codexNotify = {
                    installed: existingIndex !== -1 && this.isOurNotify(lines, existingIndex),
                    wrapped: state.codexNotifyOriginal?.join(' ')
                }
            } else {
                result.codexNotify = { installed: false, skipped: true, skipReason: 'Codex is not installed on this machine' }
            }
        } catch (error) {
            result.codexNotify = { installed: false, error: error instanceof Error ? error.message : String(error) }
        }

        return result
    }

    /**
     * Drops spool files left behind while the app was closed. Without this the
     * directory would grow without bound and startup would replay stale events.
     */
    pruneSpool(maxAgeMs = 10 * 60 * 1000): void {
        try {
            if (!existsSync(this.spoolDir)) return
            const cutoff = Date.now() - maxAgeMs
            for (const name of readdirSync(this.spoolDir)) {
                const path = join(this.spoolDir, name)
                try {
                    if (statSync(path).mtimeMs < cutoff) unlinkSync(path)
                } catch {
                    // Racing with a hook write; the next prune will catch it.
                }
            }
        } catch (error) {
            console.error('[HookInstaller] Spool prune failed:', error)
        }
    }
}

/**
 * Suppresses installation during automated tests so a test run can never
 * rewrite the developer's real ~/.claude or ~/.codex configuration.
 *
 * `CLIMANAGER_ALLOW_HOOK_INSTALL=1` opts back in. That exists because Electron
 * resolves `userData` from the OS, not from `$HOME`, so isolating the app's
 * storage requires CLIMANGER_TEST_USERDATA while isolating the *config* files
 * requires a faked `$HOME` — and a hands-on test needs both at once. Only set
 * it together with a faked `$HOME`; with the real one it edits real files.
 *
 * Kept free of any electron import so HookInstaller stays a plain filesystem
 * module that can be exercised directly.
 */
export function hookIntegrationAllowed(): boolean {
    if (process.env.CLIMANAGER_ALLOW_HOOK_INSTALL === '1') return true
    return !process.env.CLIMANGER_TEST_USERDATA && !process.env.CLIMANGER_TEST_HEADLESS
}
