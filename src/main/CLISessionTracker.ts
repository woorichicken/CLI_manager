import { homedir } from 'os'
import { v4 as uuidv4 } from 'uuid'
import { maskSecretLines } from './maskSecrets'
import { commandWords, decideAgentCommand, lastCommandWords, launchedWordsAt, launchesClaudeAccount } from '../shared/agentCommand'
import type { FoundClaude } from './ClaudeSessionSync'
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
/** Marks, joiners and the middle and last letters of a Korean syllable: a shell erases them with the letter before them. */
const COMBINES = /[\p{M}\p{Cf}\u1160-\u11ff\ud7b0-\ud7ff]/u

/**
 * The terminal may have changed hands: a full-screen program gives it back (?1l · ?1049l — `less`, `man`, `vim`), or a
 * shell's line editor starts a line (?2004h with each prompt of zsh, fish and bash 5, and not while a line is typed).
 * oh-my-zsh prints ?1l at every Enter too, and so does a pager that closes by itself: who read the letters typed before it
 * cannot be told.
 */
const CHANGES_HANDS = /\x1b\[\?(?:(?:1|1049)l|2004h)/
/** Such a sequence may be cut off by the end of a chunk. */
const SEQUENCE_LENGTH = 8

export interface CLIToolConfig {
    name: string
    commands: string[]
    sessionFlag: string
    resumeFlag: string
    skipIfFlags: string[]
    nonInteractiveSubcommands: string[]
    typedSubcommands: string[]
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

/**
 * Why a line's buffer is not all of what the shell holds. `before`: something unseen may come ahead of it (a paste, a
 * recalled command). `inside`: letters already typed were moved, erased or completed by a key not followed here, or the
 * line was searched for. `letters`: all of it was seen, but a letter outside ASCII may not be one key to erase, nor come
 * back as it was.
 */
type LineGap = 'before' | 'inside' | 'letters'

/** An entered line that starts an agent if a shell reads it. */
export interface EnteredStart {
    /** Its characters typed one by one. */
    typed: string
    /** What `typed` lacks of the line the shell holds, if anything (`LineGap`). */
    gap?: LineGap
    /** `typed` leaves out what was typed before the prompt was drawn, or before this app ran: the line may be another one with it (`which codex`). */
    split?: boolean
    /** The line with its pasted parts and every character; empty when it was completed or moved in. */
    text: string
    /** `text` with what was typed before the prompt was drawn. */
    allText: string
    /** When its Enter was pressed. */
    at: number
}

/**
 * An entered line that starts Claude if a shell read it, without an id of ours. `whole`: a shell read it, and all of it was
 * typed by hand. `all`: with what was typed before the prompt was drawn. `nextAt`: when the line after it was entered.
 */
interface ClaudeLine { line: string; all: string; whole: boolean; at: number; nextAt?: number }

/** Options of Claude whose value is a configuration, a rule or a text of the person's own: any of them can hold a key. */
const PRIVATE_VALUE = /^--(?:mcp-config|settings|agents|(?:append-)?system-prompt|tools|(?:dis)?allowed-?tools|file|betas)(?:=|$)/i
const A_PATH = /^(?:~|\.{1,2})?\/\S*$/

/** An agent's program at the start of what `ps` prints: a path may hold blanks, and Node may stand before it. */
const PROGRAM = {
    claude: /^(?:.*?\/)??(?:claude(?:\.js)?|cli\.js)(?=\s|$)/,
    codex: /^(?:.*?\/)??codex(?:\.js|-[\w-]+)?(?=\s|$)/
}
/** What `ps` shows behind a saved command: the first words, and no option that the command lacks. */
const FIRST_WORDS = /^\s+[^\s-]/
const HAS_OPTION = /\s--[a-z]/
const PICKS_CONVERSATION = /^(?:--session-id|--resume|-r|--continue|-c|--fork-session)(?:=|$)/
/** Says which conversation, not how Claude was started. */
const CONVERSATION_WORDS = / (?:(?:--session-id|--resume|-r)(?:=\S+| [^\s-]\S*)|(?:--resume|-r|--continue|-c|--fork-session)(?=\s|$))/g

interface ProtocolInput {
    mode: 'escape' | 'csi' | 'osc' | 'dcs'
    sequence: string
    count: number
    escaping: boolean
}

/** The wheel and pointer, as xterm reports them (SGR): they edit no line. */
const MOUSE_REPORT = /^\x1b\[<\d+;\d+;\d+[Mm]$/
const POINTER_MOVES_ONLY = /^(?:\x1b\[<(?:35|39|43|47|51|55|59|63);\d+;\d+M)+$/

/** An agent shows itself this soon after the line that starts it, a slow shell profile included. */
export const AGENT_STARTS_WITHIN_MS = 15_000
const LINES_KEPT = 5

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
        ],
        typedSubcommands: ['attach', 'agents', 'logs', 'respawn', 'rm', 'stop', 'kill']
    }
]

export class CLISessionTracker {
    private lineBuffers: Map<string, string> = new Map()
    /** Until the line is sent or dropped. */
    private lineGaps = new Map<string, LineGap>()
    /** How much had been typed when a prompt was drawn or a program closed: read by that program, or waiting in the shell's line. */
    private typedBeforePrompt = new Map<string, { letters: number; text: number }>()
    private outputEnds = new Map<string, string>()
    /** Their shell may hold letters typed before this app ran, or read them after the next prompt is drawn. Until the line is sent or dropped. */
    private takenOver = new Set<string>()
    /** Ctrl+D on a line with nothing seen on it: a program's end, if a prompt follows. */
    private endedWithCtrlD = new Set<string>()
    private resumeBuffers = new Map<string, string>()
    private pendingInput = new Map<string, { text: string; uncertain: boolean }>()
    private claudeLines = new Map<string, ClaudeLine[]>()
    private enteredAt = new Map<string, number>()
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
                const text = this.resumeBuffers.get(terminalId) ?? ''
                const resume = this.codexResume(text.slice(this.typedBeforePrompt.get(terminalId)?.text ?? 0)) ?? this.codexResume(text)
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
     * Follows what is typed. True when `data` is the Enter of a line that starts an agent — if a shell reads it, which
     * the tracker cannot see: `onStart` gets the line, and the caller writes the Enter itself, as typed or with
     * `submitToShell`. False: forward `data` as it is.
     */
    processInput(
        terminalId: string,
        data: string,
        onStart: (start: EnteredStart) => void,
        onTyped?: () => void
    ): boolean {
        data = this.filterProtocolInput(terminalId, data)
        if (!data || POINTER_MOVES_ONLY.test(data)) return false
        onTyped?.()
        // Enter can leave shell-owned text that our line buffer cannot observe.
        this.terminalsWithInput.add(terminalId)
        const text = this.resumeBuffers.get(terminalId) ?? ''
        const textSincePrompt = text.slice(this.typedBeforePrompt.get(terminalId)?.text ?? 0)
        const entered = (this.startsAgent(textSincePrompt.trim()) ? textSincePrompt : text).trim()
        this.observeInput(terminalId, data)
        if (MOUSE_REPORT.test(data)) return false
        // Only single characters and Enter are typed by hand; a paste, an arrow or a composed word is not followed.
        if (this.pasting.has(terminalId) || data.length > 1) {
            if (!this.pasting.has(terminalId) && /[\r\n]$/.test(data)) this.noteEnter(terminalId)
            if (!this.pasting.has(terminalId) && /[\r\n\x03]$/.test(data)) this.startLine(terminalId)
            else this.loseLine(terminalId)
            return false
        }

        const char = data

        // Ctrl+C or Ctrl+U: the line is empty
        if (char === '\x03' || char === '\x15') {
            this.startLine(terminalId)
            return false
        }

        // Ctrl+D ends the program that reads on an empty line, and edits or completes any other
        if (char === '\x04') {
            if (this.lineBuffers.get(terminalId)) this.loseLine(terminalId)
            else if (this.lineGaps.has(terminalId)) this.endedWithCtrlD.add(terminalId)
            return false
        }
        this.endedWithCtrlD.delete(terminalId)

        // Backspace
        if (char === '\x7f') {
            const buf = this.lineBuffers.get(terminalId) || ''
            if (buf.length > 0) {
                this.lineBuffers.set(terminalId, buf.slice(0, -1))
                const before = this.typedBeforePrompt.get(terminalId)
                if (before) before.letters = Math.min(before.letters, buf.length - 1)
            }
            return false
        }

        // Enter
        if (char === '\r' || char === '\n') {
            const { typed, gap, split } = this.enteredLine(terminalId)
            this.startLine(terminalId)
            this.noteEnter(terminalId)
            const start: EnteredStart = { typed, gap, split, text: entered, allText: text.trim(), at: this.enteredAt.get(terminalId)! }
            if (!this.startsAgent(typed) && !this.startsAgent(entered)) {
                // An account launcher takes no id of ours: its line goes in as it is, and is kept for the Claude found later
                if (launchesClaudeAccount(typed || entered, (name) => this.aliases.get(name))) this.noteClaudeLine(terminalId, start, false)
                return false
            }
            onStart(start)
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

    /**
     * The command that opens the conversation of a found Claude again, its alias and options included. One is taken only when
     * the running Claude was given its very words: the entered line, else one the session has, `saved` first. Not known: `claude`.
     */
    commandOfFoundClaude(terminalId: string, found: FoundClaude, saved?: string, ...others: Array<string | undefined>): string {
        if (saved && found.sameProcess) return saved
        const kept = [saved, ...others].filter((command) => command !== undefined)
        const entered = (this.claudeLines.get(terminalId) ?? []).filter(({ line, at }) => at <= found.startedAt && this.wasGiven('claude', line, found.argv)).at(-1)
        if (entered && kept.includes(entered.all)) return entered.all
        // After another line the commands before `claude` are not known to be the ones that ran
        const all = entered?.whole && found.startedAt < (entered.nextAt ?? Infinity)
        return (entered && (all ? entered.line : this.claudeCommandAlone(entered.line)))
            ?? kept.find((command) => this.wasGiven('claude', command, found.argv, true)) ?? 'claude'
    }

    private noteEnter(terminalId: string): void {
        const now = Date.now()
        this.enteredAt.set(terminalId, now)
        const last = this.claudeLines.get(terminalId)?.at(-1)
        if (last) last.nextAt ??= now
    }

    /** A shell is given this line as it was typed, now: Codex is told of, there being no other way to find it. */
    codexGivenToShell(terminalId: string, { typed, gap }: EnteredStart): void {
        if (!typed || !this.isCodexStart(typed)) return
        // It is typed again on a restart: what came before the agent only when all of it was seen, and its options only when
        // no key may have erased them (`--yolo`)
        this.onCodexStarted?.(terminalId, gap === 'inside' ? 'codex' : gap ? lastCommandText(typed) : typed)
    }

    /**
     * Whether the line may be erased and typed again: only one the shell holds as it is here. A `cd` pasted or recalled
     * before the agent would be lost, and the agent start in another folder.
     */
    mayTypeAgain({ typed, gap }: EnteredStart): boolean {
        return !gap && this.startsAgent(typed)
    }

    /** This line goes in as it was typed, now. `toShell`: a shell reads it; else that is not known. */
    noteClaudeLine(terminalId: string, { typed, gap, text, allText, at }: EnteredStart, toShell: boolean): void {
        const line = gap ? text || typed : typed
        if (!line || (!this.shouldIntercept(line) && !launchesClaudeAccount(line, (name) => this.aliases.get(name)))) return
        const enteredAt = this.enteredAt.get(terminalId) ?? at
        const entry: ClaudeLine = { line, all: allText || line, whole: toShell && !gap, at, nextAt: enteredAt > at ? enteredAt : undefined }
        this.claudeLines.set(terminalId, [...(this.claudeLines.get(terminalId) ?? []), entry].slice(-LINES_KEPT))
    }

    /**
     * What may be saved, and typed again after a restart, of a line that was not typed whole by hand to a shell: Claude or its
     * alias with options the app knows, without the first words and without the commands before it. Undefined when
     * an option may hold a secret, or the line cannot be read.
     */
    private claudeCommandAlone(entered: string): string | undefined {
        const last = lastCommandWords(entered)
        if (!last) return undefined
        const line = entered.slice(last.start)
        if (last.words.some(({ text }) => PRIVATE_VALUE.test(text)) || maskSecretLines([line]).masked > 0) return undefined
        const { confident, inputCommand } = decideAgentCommand(line, 'claude', (name) => this.aliases.get(name))
        const command = confident ? this.withPathsOnly(inputCommand) : undefined
        // `withPathsOnly` ends at a word that is no path: an option behind it went too
        return command && this.optionsOf(line).length === this.optionsOf(command).length ? command : undefined
    }

    private optionsOf(command: string): string[] {
        const words = lastCommandWords(command)?.words ?? []
        return words.map(({ text }) => text).filter((text) => /^-./.test(text) && text !== '--' && !PICKS_CONVERSATION.test(text))
    }

    /** `--add-dir` takes every word up to the next option, the first words of the conversation too: only paths are its own. */
    private withPathsOnly(command: string): string | undefined {
        const words = lastCommandWords(command)?.words
        if (!words) return undefined
        const kept: string[] = []
        for (let i = 0; i < words.length; i++) {
            const { text, raw } = words[i]
            if (text.startsWith('--add-dir=') && !A_PATH.test(text.slice('--add-dir='.length))) return undefined
            if (text !== '--add-dir') { kept.push(raw); continue }
            const paths: string[] = []
            while (i + 1 < words.length && A_PATH.test(words[i + 1].text)) paths.push(words[++i].raw)
            if (paths.length > 0) kept.push(raw, ...paths)
            if (i + 1 < words.length && !words[i + 1].text.startsWith('-')) break
        }
        return kept.join(' ')
    }

    /**
     * Whether the agent running as `argv` (from `ps`, which prints no quotes) got the words of this line: its last command's,
     * the alias resolved. What a shell put in for `$X` or `*` does not match. `isSaved`: first words may follow them, and a
     * launcher of the person's own may have run something else, with words of its own before the ones it was given.
     */
    private wasGiven(agent: keyof typeof PROGRAM, line: string, argv: string, isSaved = false): boolean {
        const words = this.wordsRun(line).map((word) => word.replace(/^(?:~(?=\/|$)|\$HOME\b|\$\{HOME\})/, homedir()))
        if (!PROGRAM[agent].test(words[0] ?? '')) return false
        const program = PROGRAM[agent].exec(argv.trim())?.[0]
        const isLaunched = isSaved && (!program || (words[0].includes('/') && program.includes('/') && program !== words[0]))
        if (!program && !isLaunched) return false
        const plain = (args: string): string => (agent === 'claude' ? args.replace(CONVERSATION_WORDS, '') : args).trim().normalize('NFC')
        const given = plain(words.slice(1).map((word) => ' ' + word).join(''))
        const running = plain(argv.trim().slice(program?.length ?? 0))
        if (running === given) return true
        const start = isLaunched ? running.lastIndexOf(given) : running.startsWith(given) ? 0 : -1
        if (!isSaved || start < 0 || (start > 0 && given !== '' && running[start - 1] !== ' ')) return false
        const more = running.slice(start + given.length)
        if (isLaunched) {
            // The launcher's own words: options, each with a value at most, and none that says what may be done unasked
            const own = running.slice(0, given === '' ? running.length : start)
            if (/\s--(?:permission-mode|dangerously-|allow-dangerously-|(?:dis)?allowed-?tools|tools|settings|setting-sources|add-dir)/i.test(` ${own}`)) return false
            if (given !== '' && !/^(?:\S+(?: [^\s-]*\/\S+)?)?(?: --?[\w-]+(?:=\S+| [^\s-]\S*)?)*\s*$/.test(program ? `x ${own}`.trimEnd() : own.trimEnd())) return false
        }
        return more === '' || (FIRST_WORDS.test(given === '' ? ` ${more}` : more) && !HAS_OPTION.test(more))
    }

    /** The words a line's last command runs, its aliases resolved as a shell does: one that names itself, or comes back, stops. */
    private wordsRun(line: string): string[] {
        const { tokens, aliasable } = lastCommandTokens(line)
        let expansion = tokens.length > 0 ? this.aliasOf(tokens[0], aliasable) : undefined
        if (!expansion) return this.agentWords(commandWords(line))
        let words = tokens
        const resolved = new Set<string>()
        while (expansion && !resolved.has(words[0])) {
            resolved.add(words[0])
            words = [...commandWords(expansion), ...words.slice(1)]
            expansion = this.aliasOf(words[0] ?? '', true)
        }
        return this.agentWords(words)
    }

    /** What an account launcher runs is Claude with the words it is handed. */
    private agentWords(words: string[]): string[] {
        const at = launchedWordsAt(words)
        return at === null ? words : ['claude', ...words.slice(at)]
    }

    /** Whether the Codex running as `argv` is the one this line starts. */
    isCodexOf(commandLine: string, argv: string): boolean {
        return this.wasGiven('codex', commandLine, argv)
    }

    /** Whether the Codex running as `argv` holds a conversation of its own: not `codex exec` of another agent, nor `codex login`. */
    isInteractiveCodex(argv: string): boolean {
        return isInteractiveCodex(commandWords(argv.trim().replace(PROGRAM.codex, 'codex')))
    }

    startsAgent(line: string): boolean {
        return line !== '' && (this.shouldIntercept(line) !== null || this.isCodexStart(line))
    }

    private startLine(terminalId: string): void {
        this.lineBuffers.delete(terminalId)
        this.lineGaps.delete(terminalId)
        this.typedBeforePrompt.delete(terminalId)
        this.outputEnds.delete(terminalId)
        this.takenOver.delete(terminalId)
        this.endedWithCtrlD.delete(terminalId)
    }

    private enteredLine(terminalId: string): Pick<EnteredStart, 'typed' | 'gap' | 'split'> {
        const all = this.lineBuffers.get(terminalId) ?? ''
        const before = this.typedBeforePrompt.get(terminalId)?.letters ?? 0
        const typed = all.slice(before).trim()
        // Letters typed ahead of the prompt that belong to the same words: the shell has them all
        if (before > 0 && !this.startsAgent(typed)) return { typed: all.trim(), gap: 'inside' }
        return { typed, split: before > 0 || this.takenOver.has(terminalId), gap: this.lineGaps.get(terminalId) ?? (NOT_ASCII.test(typed) ? 'letters' : undefined) }
    }

    /** This app did not see what was typed into the terminal so far. */
    noteTakenOver(terminalId: string): void {
        this.takenOver.add(terminalId)
        this.lineGaps.set(terminalId, 'before')
    }

    /** Letters typed before the terminal changed hands were read by a program, or wait in the shell's line: not known which. */
    noteOutput(terminalId: string, data: string): void {
        const letters = this.lineBuffers.get(terminalId)?.length ?? 0
        const text = this.resumeBuffers.get(terminalId)?.length ?? 0
        if (!letters && !text && !this.lineGaps.has(terminalId)) return
        const output = (this.outputEnds.get(terminalId) ?? '') + data
        this.outputEnds.set(terminalId, output.slice(-SEQUENCE_LENGTH))
        if (!CHANGES_HANDS.test(output)) return
        if (this.endedWithCtrlD.has(terminalId)) {
            this.startLine(terminalId)
            return
        }
        this.typedBeforePrompt.set(terminalId, { letters, text })
        this.lineGaps.set(terminalId, 'before')
        this.outputEnds.delete(terminalId)
    }

    private loseLine(terminalId: string): void {
        this.markGap(terminalId)
        this.lineBuffers.delete(terminalId)
        const before = this.typedBeforePrompt.get(terminalId)
        if (before) before.letters = 0
    }

    private hasLetters(terminalId: string): boolean {
        return (this.lineBuffers.get(terminalId)?.length ?? 0) > (this.typedBeforePrompt.get(terminalId)?.letters ?? 0)
    }

    /** Something this buffer cannot follow happened to the line: `inside` when it already held letters. */
    private markGap(terminalId: string, gap: LineGap = this.hasLetters(terminalId) ? 'inside' : 'before'): void {
        if (this.lineGaps.get(terminalId) !== 'inside') this.lineGaps.set(terminalId, gap)
    }

    /**
     * The Enter of a line `onStart` gave, once a shell is known to read it. Claude's line is erased and typed again with
     * an id of ours; Codex takes none, so its start is only told.
     */
    submitToShell(terminalId: string, commandLine: string, enter: string, write: (data: string) => void): void {
        this.claudeLines.delete(terminalId)
        const claude = this.rewriteCommand(commandLine)
        if (!claude) {
            write(enter)
            const [program = '', word] = this.programWords(commandLine)
            const managesClaude = this.cliTools.some((tool) => tool.commands.includes(program.split('/').pop() ?? '') && tool.typedSubcommands.includes(word))
            if (!managesClaude) this.onCodexStarted?.(terminalId, commandLine)
            return
        }
        write('\x15')
        write(claude.command + '\r')
        this.onSessionDetected?.({
            terminalId,
            cliToolName: claude.cliToolName,
            cliSessionId: claude.cliSessionId,
            baseCommand: claude.baseCommand
        })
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

    /** The words of a line's last command, its alias resolved. */
    private programWords(commandLine: string): string[] {
        const { tokens, aliasable } = lastCommandTokens(commandLine)
        const expansion = tokens.length > 0 ? this.aliasOf(tokens[0], aliasable) : undefined
        return expansion ? `${expansion} ${tokens.slice(1).join(' ')}`.trim().split(/\s+/) : tokens
    }

    /** True when the command line (aliases resolved) starts an interactive Codex conversation. */
    isCodexStart(commandLine: string): boolean {
        return isInteractiveCodex(this.programWords(commandLine))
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
        this.startLine(terminalId)
        this.claudeLines.delete(terminalId)
        this.enteredAt.delete(terminalId)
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
            if (subcommand === tokens[1] && config.typedSubcommands.includes(subcommand)) return null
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
