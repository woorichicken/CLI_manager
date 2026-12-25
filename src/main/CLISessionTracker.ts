import { v4 as uuidv4 } from 'uuid'
import { lastCommandWords } from '../shared/agentCommand'
import { isInteractiveCodex, parseCodexResumePosition } from './CodexSessionLocator'

/**
 * The last command of a line as the shell reads its words — quotes taken off, so `'/opt/homebrew/bin/codex'` and
 * `"/Applications/My Tools/claude"` name their program (fb-1217 W3). `aliasable`: the command word is written bare, the
 * only way the shell looks it up as an alias (`'cldy'`, `"cx"` and `\cldy` run a program of that name). A line the
 * shell would not finish, or one that pipes or redirects, falls back to splitting on blanks.
 */
function lastCommandTokens(commandLine: string): { tokens: string[]; aliasable: boolean } {
    const words = lastCommandWords(commandLine)
    if (words) return { tokens: words.words.map((word) => word.text), aliasable: words.words[0]?.raw === words.words[0]?.text }
    const lastSegment = commandLine.split(/&&|;/).pop()?.trim() ?? commandLine
    const tokens = lastSegment.split(/\s+/).filter(Boolean)
    return { tokens, aliasable: !/^['"\\]/.test(tokens[0] ?? '') }
}

/** The line's last command as written, without the commands before it. */
function lastCommandText(commandLine: string): string {
    const last = lastCommandWords(commandLine)
    return (last ? commandLine.slice(last.start) : commandLine.split(/&&|;/).pop() ?? '').trim()
}

const NOT_ASCII = /[^\x20-\x7e]/
const IS_CONTROL = /[\x00-\x1f\x7f-\x9f]/
const COMBINES = /\p{M}/u

export interface CLIToolConfig {
    name: string
    commands: string[]
    sessionFlag: string
    resumeFlag: string
    skipIfFlags: string[]
    nonInteractiveSubcommands: string[]
}

export interface CLISessionInfo {
    terminalId: string
    cliToolName: string
    cliSessionId: string
    /**
     * The command as the user wrote it, without the injected flag — `cldy`, not
     * `claude`. Resuming has to repeat it: `claude --resume <id>` would drop
     * whatever the alias carried (bypass mode, a model choice, an env switch).
     */
    baseCommand: string
}

interface ProtocolInput {
    mode: 'escape' | 'csi' | 'osc' | 'dcs'
    sequence: string
    count: number
    escaping: boolean
}

const DEFAULT_CLI_TOOLS: CLIToolConfig[] = [
    {
        name: 'claude',
        commands: ['claude'],
        sessionFlag: '--session-id',
        resumeFlag: '--resume',
        // Only flags that make a session id meaningless belong here. Measured
        // 2026-09-25: `claude --dangerously-skip-permissions --session-id <uuid>`
        // starts fine and `--resume <uuid>` brings the conversation back, so
        // keeping that flag on this list only cost users their history.
        skipIfFlags: [
            '--session-id',
            '--resume',
            '-r',
            '--continue',
            '-c',
            '-p',
            '--print',
            '-h',
            '--help',
            '--version'
        ],
        nonInteractiveSubcommands: [
            'install',
            'uninstall',
            'update',
            'config',
            'mcp',
            'doctor',
            'api-key'
        ]
    }
]

export class CLISessionTracker {
    private lineBuffers: Map<string, string> = new Map()
    /**
     * Lines whose buffer is not all of what the shell holds. `before`: something unseen may come ahead of it (a paste, a
     * recalled command). `inside`: letters already typed were moved, erased or completed by a key not followed here, or
     * the line was searched for. Until the line is sent or dropped.
     */
    private lineGaps = new Map<string, 'before' | 'inside'>()
    private resumeBuffers = new Map<string, string>()
    private pendingInput = new Map<string, { text: string; uncertain: boolean }>()
    private terminalsWithInput = new Set<string>()
    private protocolInput = new Map<string, ProtocolInput>()
    /** Terminals inside a bracketed paste. It can span onData chunks, and a line break inside it submits nothing. */
    private pasting = new Set<string>()
    private cliTools: CLIToolConfig[]
    /** Shell alias -> what it expands to, so `cldy` can be recognised as claude. */
    private aliases: Map<string, string> = new Map()
    public onSessionDetected?: (info: CLISessionInfo) => void
    /**
     * A typed command starts a Codex conversation. Codex takes no session id
     * from us, so the caller has to find the one Codex picked (CodexSessionLocator).
     */
    public onCodexStarted?: (terminalId: string, baseCommand: string) => void

    /** A typed or pasted candidate only; main must verify the actual process, file and ownership. */
    public onCodexResumed?: (terminalId: string, id: string, baseCommand: string) => void

    constructor(cliTools?: CLIToolConfig[]) {
        this.cliTools = cliTools ?? DEFAULT_CLI_TOOLS
    }

    /**
     * Teaches the tracker the user's shell aliases.
     *
     * Most people start an agent through one (`cldy`), and an alias is invisible
     * to us otherwise: the command never matches a known tool, no session id is
     * injected, and the session cannot be resumed after a restart. Appending the
     * flag to the alias works because the shell expands it in place —
     * `cldy --session-id X` becomes `claude … --session-id X`.
     */
    setAliases(aliases: Record<string, string>): void {
        this.aliases = new Map(Object.entries(aliases))
    }

    resolveAlias(name: string): string | undefined {
        return this.aliases.get(name)
    }

    getPendingInput(terminalId: string): { text: string; uncertain: boolean } {
        const pending = this.pendingInput.get(terminalId) ?? { text: '', uncertain: false }
        return { ...pending, uncertain: pending.uncertain || this.protocolInput.has(terminalId) }
    }

    hasReceivedInput(terminalId: string): boolean {
        return this.terminalsWithInput.has(terminalId)
    }

    /** Terminal replies can span onData chunks. Keep partial replies out of shell text tracking. */
    private filterProtocolInput(terminalId: string, data: string): string {
        let state = this.protocolInput.get(terminalId)
        let clean = ''
        const begin = (mode: ProtocolInput['mode']): void => { state = { mode, sequence: mode === 'csi' ? '\x1b[' : '', count: 0, escaping: false } }
        for (const char of data) {
            if (!state) {
                if (char === '\x1b') begin('escape')
                else if (char === '\x9d') begin('osc')
                else if (char === '\x90') begin('dcs')
                else if (char === '\x9b') begin('csi')
                else clean += char
                continue
            }
            if (char === '\x03' || char === '\r' || char === '\n') {
                state = undefined
                clean += char
                continue
            }
            if (state.mode === 'escape') {
                if (char === ']') begin('osc')
                else if (char === 'P') begin('dcs')
                else if (char === '[') begin('csi')
                else { clean += '\x1b' + char; state = undefined }
                continue
            }
            state.count++
            if (state.mode === 'csi') {
                state.sequence += char
                if (char >= '@' && char <= '~') {
                    if (!/^\x1b\[(?:[IO]|\??\d+;\d+R|[?>]?\d+(?:;\d+)*c|\??\d+n|\??\d+;[0-4]\$y)$/.test(state.sequence)) clean += state.sequence
                    state = undefined
                } else if (state.count > 256) { clean += state.sequence; state = undefined }
                continue
            }
            if ((state.escaping && char === '\\') || char === '\x9c' || (state.mode === 'osc' && char === '\x07')) {
                state = undefined
            } else if (state.count > 16_384) {
                // An unterminated or excessive reply must block sending rather than hide a draft.
                clean += '\x1b'
                state = undefined
            } else state.escaping = char === '\x1b'
        }
        if (state) this.protocolInput.set(terminalId, state)
        else this.protocolInput.delete(terminalId)
        return clean
    }

    /** Observe paste for resume candidates without enabling Claude command rewriting on paste. */
    private observeInput(terminalId: string, data: string): void {
        if (data.replace(/\x1b\[(?:200|201)~/g, '').includes('\x1b')) {
            const pending = this.pendingInput.get(terminalId) ?? { text: '', uncertain: false }
            this.pendingInput.set(terminalId, { ...pending, uncertain: true })
            this.resumeBuffers.delete(terminalId)
            return
        }
        for (const part of data.split(/(\x1b\[20[01]~)/)) {
            if (part === '\x1b[200~') this.pasting.add(terminalId)
            else if (part === '\x1b[201~') this.pasting.delete(terminalId)
            else this.observeTyped(terminalId, part)
        }
    }

    private observeTyped(terminalId: string, typed: string): void {
        for (const char of typed) {
            if ((char === '\r' || char === '\n') && this.pasting.has(terminalId)) {
                // Still on the line, waiting for Enter, in a shape the buffer cannot follow.
                const pending = this.pendingInput.get(terminalId) ?? { text: '', uncertain: false }
                this.pendingInput.set(terminalId, { text: `${pending.text}\n`.slice(-16_384), uncertain: true })
                this.resumeBuffers.delete(terminalId)
                continue
            }
            if (char === '\r' || char === '\n') {
                const resume = this.codexResume(this.resumeBuffers.get(terminalId) ?? '')
                this.resumeBuffers.delete(terminalId)
                this.pendingInput.delete(terminalId)
                if (resume) this.onCodexResumed?.(terminalId, resume.id, resume.baseCommand)
                continue
            }
            if (char === '\x03') {
                this.pasting.delete(terminalId)
                this.resumeBuffers.delete(terminalId)
                this.pendingInput.delete(terminalId)
                continue
            }
            const pending = this.pendingInput.get(terminalId) ?? { text: '', uncertain: false }
            if (char === '\x15') {
                // Ctrl+U need not erase text to the right of the cursor. Only submit/interrupt resets this.
                this.pendingInput.set(terminalId, { text: '', uncertain: true })
                this.resumeBuffers.delete(terminalId)
            } else if (char === '\x7f') {
                this.pendingInput.set(terminalId, { ...pending, text: pending.text.slice(0, -1) })
                this.resumeBuffers.set(terminalId, (this.resumeBuffers.get(terminalId) ?? '').slice(0, -1))
            } else if (char >= ' ') {
                const text = pending.text + char
                this.pendingInput.set(terminalId, { text: text.slice(-16_384), uncertain: pending.uncertain || text.length > 16_384 })
                if (!pending.uncertain && text.length <= 16_384) this.resumeBuffers.set(terminalId, (this.resumeBuffers.get(terminalId) ?? '') + char)
            } else {
                this.pendingInput.set(terminalId, { ...pending, uncertain: true })
                this.resumeBuffers.delete(terminalId)
            }
        }
    }

    /**
     * Process terminal input data. Buffers printable characters and intercepts
     * CLI tool commands on Enter, injecting --session-id.
     * Returns true if the input was intercepted (caller should NOT forward to PTY).
     * Returns false if input should be forwarded normally.
     */
    processInput(
        terminalId: string,
        data: string,
        writeFn: (data: string) => void,
        onTyped?: () => void
    ): boolean {
        data = this.filterProtocolInput(terminalId, data)
        if (!data) return false
        onTyped?.()
        // Enter can leave shell-owned text that our line buffer cannot observe.
        this.terminalsWithInput.add(terminalId)
        this.observeInput(terminalId, data)
        // Only handle single-character or Enter key inputs from manual typing
        // Multi-byte data (paste, escape sequences) pass through
        if (data.length > 1 && data !== '\r' && data !== '\n') {
            // Could be paste or escape sequence - clear buffer as it's unreliable
            const isSent = /[\r\n\x03]$/.test(data) && !this.pasting.has(terminalId)
            if (isSent) this.lineGaps.delete(terminalId)
            else this.markGap(terminalId)
            this.lineBuffers.delete(terminalId)
            return false
        }

        const char = data

        // Ctrl+C or Ctrl+D - clear buffer
        if (char === '\x03' || char === '\x04') {
            // Ctrl+D with letters on the line edits it; on an empty one it ends the program that had the keys
            if (char === '\x04' && this.lineBuffers.get(terminalId)) this.markGap(terminalId)
            else this.lineGaps.delete(terminalId)
            this.lineBuffers.delete(terminalId)
            return false
        }

        // Ctrl+U - clear line buffer
        if (char === '\x15') {
            this.lineBuffers.set(terminalId, '')
            this.lineGaps.delete(terminalId)
            return false
        }

        // Backspace
        if (char === '\x7f') {
            const buf = this.lineBuffers.get(terminalId) || ''
            if (buf.length > 0) {
                this.lineBuffers.set(terminalId, buf.slice(0, -1))
            }
            return false
        }

        // Enter
        if (char === '\r' || char === '\n') {
            const buffer = (this.lineBuffers.get(terminalId) || '').trim()
            // A letter outside ASCII may not be one key to erase, nor come back as it was: such a line is not typed anew
            const gap = NOT_ASCII.test(buffer) ? 'inside' : this.lineGaps.get(terminalId)
            this.lineBuffers.delete(terminalId)
            if (!this.pasting.has(terminalId)) this.lineGaps.delete(terminalId)

            if (!buffer) return false

            const result = this.shouldIntercept(buffer)
            if (!result) {
                // What came before the agent is typed again on a restart: only when all of it was seen
                if (this.isCodexStart(buffer)) this.onCodexStarted?.(terminalId, gap ? lastCommandText(buffer) : buffer)
                return false
            }

            // The line is typed anew below, so it has to be the one the shell holds. After something unseen, only an
            // agent on its own is typed anew: most often that was a key which put nothing on the line.
            if (gap === 'inside' || (gap === 'before' && lastCommandText(buffer) !== buffer)) return false

            const sessionId = uuidv4()
            const rewritten = `${buffer} ${result.config.sessionFlag} ${sessionId}`

            // Clear the current line (Ctrl+U) then send rewritten command
            writeFn('\x15')
            writeFn(rewritten + '\r')

            this.onSessionDetected?.({
                terminalId,
                cliToolName: result.config.name,
                cliSessionId: sessionId,
                baseCommand: buffer
            })

            return true
        }

        // Ctrl+L draws the screen again and leaves the line
        if (char === '\x0c') return false

        if (IS_CONTROL.test(char)) this.markGap(terminalId, char === '\x12' ? 'inside' : undefined)
        else {
            this.lineBuffers.set(terminalId, (this.lineBuffers.get(terminalId) || '') + char)
            if (COMBINES.test(char)) this.lineGaps.set(terminalId, 'inside')
        }

        return false
    }

    /** Something this buffer cannot follow happened to the line: `inside` when it already held letters. */
    private markGap(terminalId: string, gap: 'before' | 'inside' = this.lineBuffers.get(terminalId) ? 'inside' : 'before'): void {
        if (this.lineGaps.get(terminalId) !== 'inside') this.lineGaps.set(terminalId, gap)
    }

    /**
     * Rewrite an initialCommand/template command to include --session-id if applicable.
     * Returns { command, cliSessionId, cliToolName } if rewritten, or null if no rewrite needed.
     */
    rewriteCommand(command: string): {
        command: string
        cliSessionId: string
        cliToolName: string
        baseCommand: string
    } | null {
        const trimmed = command.trim()
        if (!trimmed) return null

        const result = this.shouldIntercept(trimmed)
        if (!result) return null

        const sessionId = uuidv4()
        return {
            command: `${trimmed} ${result.config.sessionFlag} ${sessionId}`,
            cliSessionId: sessionId,
            cliToolName: result.config.name,
            baseCommand: trimmed
        }
    }

    /** The shell expands an alias only for a bare command word: unquoted, unescaped, no path (`/tmp/cldy` · `./cx` run that file). */
    private aliasOf(word: string, bare: boolean): string | undefined {
        return bare && !word.includes('/') ? this.aliases.get(word) : undefined
    }

    /** True when the command line (aliases resolved) starts an interactive Codex conversation. */
    isCodexStart(commandLine: string): boolean {
        const { tokens, aliasable } = lastCommandTokens(commandLine)
        if (tokens.length === 0) return false
        const expansion = this.aliasOf(tokens[0], aliasable)
        const effective = expansion ? `${expansion} ${tokens.slice(1).join(' ')}`.trim().split(/\s+/) : tokens
        return isInteractiveCodex(effective)
    }

    /** Recognise explicit UUID resumes, retaining the alias and preceding setup commands. */
    codexResume(commandLine: string): { id: string; baseCommand: string } | null {
        const last = lastCommandWords(commandLine)
        if (!last) return null
        const tokens = last.words.map((word) => word.text)
        const expansion = this.aliasOf(tokens[0], last.words[0].raw === last.words[0].text)
        const effective = expansion ? [...expansion.trim().split(/\s+/), ...tokens.slice(1)] : tokens
        const result = parseCodexResumePosition(effective)
        if (!result) return null
        const expansionLength = expansion?.trim().split(/\s+/).length ?? 1
        const resumeIndex = result.resumeIndex - (expansionLength - 1)
        if (resumeIndex < 0) return null
        // as the person wrote them: a quoted option value is replayed quoted
        const raw = last.words.map((word) => word.raw)
        const baseSegment = [...raw.slice(0, resumeIndex), ...raw.slice(resumeIndex + 2)].join(' ')
        return { id: result.id, baseCommand: commandLine.slice(0, last.start) + baseSegment }
    }

    /**
     * Generate a resume command for a previously tracked CLI session.
     */
    getResumeCommand(cliToolName: string, cliSessionId: string): string | null {
        const config = this.cliTools.find((t) => t.name === cliToolName)
        if (!config) return null
        return `${config.commands[0]} ${config.resumeFlag} ${cliSessionId}`
    }

    /**
     * Clear the line buffer for a terminal (e.g., on terminal kill).
     */
    cleanup(terminalId: string): void {
        this.lineBuffers.delete(terminalId)
        this.lineGaps.delete(terminalId)
        this.resumeBuffers.delete(terminalId)
        this.pendingInput.delete(terminalId)
        this.protocolInput.delete(terminalId)
        this.pasting.delete(terminalId)
        this.terminalsWithInput.delete(terminalId)
    }

    /**
     * Check if a command line should be intercepted.
     * Returns the matching config if yes, null if the command should pass through.
     */
    private shouldIntercept(
        commandLine: string
    ): { config: CLIToolConfig } | null {
        // Templates chain setup before the agent (`glm-on && cldy`). The flag is
        // appended to the whole line, so it lands on the last command — which is
        // also the one that has to be recognised.
        const { tokens, aliasable } = lastCommandTokens(commandLine)
        if (tokens.length === 0) return null

        const baseCommand = tokens[0]

        // Find matching CLI tool by command name
        // Handle both bare command and full path (e.g., /usr/local/bin/claude)
        // An alias is resolved first: `cldy` is claude wearing a hat.
        const expansion = this.aliasOf(baseCommand, aliasable)
        const effectiveTokens = expansion ? `${expansion} ${tokens.slice(1).join(' ')}`.trim().split(/\s+/) : tokens
        const effectiveName = (effectiveTokens[0] ?? '').split('/').pop() || ''
        const config = this.cliTools.find((t) =>
            t.commands.includes(effectiveName)
        )
        if (!config) return null

        // Check for non-interactive subcommands (second token)
        if (effectiveTokens.length > 1) {
            const subcommand = effectiveTokens[1]
            if (
                config.nonInteractiveSubcommands.includes(subcommand)
            ) {
                return null
            }
        }

        // Check for skip flags anywhere in the command
        for (const token of effectiveTokens) {
            if (config.skipIfFlags.includes(token) || (token.startsWith('--') && config.skipIfFlags.includes(token.split('=')[0]))) {
                return null
            }
        }

        return { config }
    }
}
