import type { ConversationAgent } from './conversation'
import { shQuote } from './remoteSession'
import { DEFAULT_NEW_SESSION_VIEW, type NewSessionView } from './types'

export type AliasResolver = (name: string) => string | undefined
export interface AgentCommandDecision {
    /** Unknown syntax and options remain exactly as the person saved them. */
    storedCommand: string
    /** Only this command may be typed before a new resume target. */
    inputCommand: string
    recognized: boolean
    confident: boolean
    stripped: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ONE_VALUE: Record<ConversationAgent, Set<string>> = {
    codex: new Set(['-c', '--config', '-m', '--model', '-p', '--profile', '-C', '--cd', '-s', '--sandbox', '-a', '--ask-for-approval', '--enable', '--disable', '--add-dir', '--remote', '--remote-auth-token-env', '--local-provider', '--env']),
    claude: new Set(['--plugin-dir', '--model', '--fallback-model', '-n', '--name', '--max-budget-usd', '--output-format', '--input-format', '--permission-mode', '--effort', '--agent', '--agents', '--settings', '--setting-sources', '--append-system-prompt', '--append-system-prompt-file', '--system-prompt', '--system-prompt-file'])
}
const MANY_VALUES: Record<ConversationAgent, Set<string>> = {
    codex: new Set(),
    claude: new Set(['--tools', '--file', '--add-dir', '--mcp-config', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--betas'])
}
const BOOLEAN: Record<ConversationAgent, Set<string>> = {
    codex: new Set(['--dangerously-bypass-approvals-and-sandbox', '--yolo', '--full-auto', '--oss', '--search', '--no-alt-screen', '--no-daemon', '--approve-for-me', '--worktree', '--strict-config', '--dangerously-bypass-hook-trust', '--cloud']),
    claude: new Set(['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--verbose', '--chrome', '--no-chrome', '--ide', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '--include-partial-messages'])
}
const NONINTERACTIVE: Record<ConversationAgent, Set<string>> = {
    codex: new Set(['exec', 'e', 'login', 'logout', 'mcp', 'mcp-server', 'app-server', 'completion', 'sandbox', 'debug', 'apply', 'a', 'cloud', 'features', 'fork', 'help', 'agents', 'review', 'plugin', 'remote-control', 'app', 'update', 'doctor', 'queue', 'archive', 'delete', 'migrate-rollouts', 'migrate-nfs-db', 'unarchive', 'exec-server']),
    claude: new Set(['install', 'uninstall', 'update', 'config', 'mcp', 'doctor', 'api-key'])
}

interface Token {
    text: string
    raw: string
    start: number
    end: number
    kind: 'word' | 'separator' | 'control'
    dynamic: boolean
}
interface Lexed { tokens: Token[]; complete: boolean }
const nameOf = (word: string): string => word.split('/').pop() ?? ''
function executableAgent(word: string): ConversationAgent | null {
    const name = nameOf(word)
    if (name === 'claude') return 'claude'
    return /^codex(?:\.js|-(?:aarch64|x86_64|arm64)-[A-Za-z0-9_-]+)?$/.test(name) ? 'codex' : null
}

/** Skips a shell substitution without interpreting it; only preparation words may retain one. */
function groupEnd(command: string, start: number, depth = 0): number {
    if (depth > 16) return -1
    let level = 1
    for (let i = start + 2; i < command.length; i++) {
        const c = command[i]
        if (c === '\\') { i++; continue }
        if (c === '"' || c === "'" || c === '`') {
            const end = quotedEnd(command, i, c, depth + 1)
            if (end < 0) return -1
            i = end; continue
        }
        if (c === '(') level++
        if (c === ')' && --level === 0) return i
    }
    return -1
}
function quotedEnd(command: string, start: number, quote: string, depth = 0): number {
    if (depth > 16) return -1
    for (let i = start + 1; i < command.length; i++) {
        if (command[i] === '\\' && quote !== "'") { i++; continue }
        if (command[i] === quote) return i
        if (quote !== "'" && command[i] === '$' && command[i + 1] === '(') {
            i = groupEnd(command, i, depth + 1)
            if (i < 0) return -1
        }
    }
    return -1
}

/** Keeps source spans so accepted options and the preparation prefix retain their original quoting. */
function lex(command: string): Lexed {
    const tokens: Token[] = []
    if (/[\x00-\x08\x0a-\x1f]/.test(command)) return { tokens, complete: false }
    let i = 0
    while (i < command.length) {
        if (/[ \t]/.test(command[i])) { i++; continue }
        const start = i
        if (command[i] === ';' || command.slice(i, i + 2) === '&&') {
            i += command[i] === ';' ? 1 : 2
            tokens.push({ text: command.slice(start, i), raw: command.slice(start, i), start, end: i, kind: 'separator', dynamic: false })
            continue
        }
        if (/[|&<>]/.test(command[i])) {
            i++
            tokens.push({ text: command.slice(start, i), raw: command.slice(start, i), start, end: i, kind: 'control', dynamic: false })
            continue
        }
        let text = ''
        let dynamic = false
        while (i < command.length && !/[ \t]/.test(command[i]) && !/[;&|<>]/.test(command[i])) {
            const c = command[i]
            if (c === '\\') {
                if (++i >= command.length) return { tokens, complete: false }
                text += command[i++]; continue
            }
            if (c === '"' || c === "'" || c === '`') {
                const end = quotedEnd(command, i, c)
                if (end < 0) return { tokens, complete: false }
                const value = command.slice(i + 1, end)
                dynamic ||= c === '`' || c === '"' && /[$`]/.test(value)
                text += c === "'" ? value : value.replace(/\\([\\"$`])/g, '$1')
                i = end + 1; continue
            }
            if (c === '$' && command[i + 1] === '(') {
                const end = groupEnd(command, i)
                if (end < 0) return { tokens, complete: false }
                dynamic = true; text += command.slice(i, end + 1); i = end + 1; continue
            }
            dynamic ||= c === '$'
            text += c; i++
        }
        tokens.push({ text, raw: command.slice(start, i), start, end: i, kind: 'word', dynamic })
    }
    return { tokens, complete: true }
}

/**
 * The last command of a shell line as words: `text` to judge, `raw` to replay as written. Null when the line is unfinished
 * or that command pipes or redirects: what runs is then not just this command.
 */
export function lastCommandWords(line: string): { words: Pick<Token, 'text' | 'raw'>[]; start: number } | null {
    const { tokens, complete } = lex(line)
    if (!complete) return null
    let first = 0
    for (let i = 0; i < tokens.length; i++) if (tokens[i].kind === 'separator') first = i + 1
    const words = tokens.slice(first)
    if (words.length === 0 || words.some((token) => token.kind !== 'word')) return null
    return { words: words.map(({ text, raw }) => ({ text, raw })), start: words[0].start }
}

/**
 * The words after `program` in a stored line that is this one command with single spaces between its words. A quoted word
 * comes whole and without its quotes, unless the shell would make another word of it (`$`, a backtick, a backslash, `~`):
 * that one stays as written. Null for any other line.
 */
export function storedArguments(line: string, program: string): string[] | null {
    const last = lastCommandWords(line)
    if (!last || last.words[0].raw !== program || last.words.map(({ raw }) => raw).join(' ') !== line) return null
    return last.words.slice(1).map(({ text, raw }) => (/[$`\\]|^['"]?~/.test(raw) ? raw : text))
}

function commandStart(tokens: Token[]): number {
    let start = 0
    for (let i = 0; i < tokens.length; i++) if (tokens[i].kind === 'separator') start = i + 1
    if (tokens[start]?.text === 'env') start++
    while (tokens[start]?.kind === 'word' && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[start].text)) start++
    if (/^(node|nodejs)$/.test(nameOf(tokens[start]?.text ?? ''))) start++
    return start
}

export function commandAgent(command: string | undefined, resolveAlias?: AliasResolver, depth = 0): ConversationAgent | null {
    if (!command || depth > 4) return null
    const { tokens } = lex(command)
    const executable = tokens[commandStart(tokens)]
    if (!executable || executable.kind !== 'word' || executable.dynamic) return null
    return executableAgent(executable.text) ?? commandAgent(resolveAlias?.(executable.text), resolveAlias, depth + 1)
}

/** The words of a line's last command from its program on: without the `X=…`, `env` or `node` before it and what follows a pipe or a redirection. */
export function commandWords(command: string): string[] {
    const { tokens } = lex(command)
    const words = tokens.slice(commandStart(tokens))
    const end = words.findIndex((token) => token.kind !== 'word')
    return (end < 0 ? words : words.slice(0, end)).map((token) => token.text)
}

export function preferredSessionView(templateOpenIn?: string, appView?: string): NewSessionView {
    if (templateOpenIn === 'chat' || templateOpenIn === 'terminal') return templateOpenIn
    return appView === 'terminal' ? 'terminal' : DEFAULT_NEW_SESSION_VIEW
}

/**
 * Whether a new session starts on Chat: the template's «Open in», else Settings › Chat «Open new sessions in». Only a
 * local Claude Code or Codex command can — the agents whose Chat takes a first message before the conversation exists.
 */
export function newSessionOpensInChat(input: {
    command?: string
    templateOpenIn?: string
    appView?: string
    remote?: boolean
    resolveAlias?: AliasResolver
}): boolean {
    if (input.remote) return false
    const view = preferredSessionView(input.templateOpenIn, input.appView)
    return view === 'chat' && commandAgent(input.command, input.resolveAlias) !== null
}

/** The names agent-swap installs its one program under. */
const ACCOUNT_LAUNCHERS = new Set(['cswap', 'claude-swap', 'agent-swap', 'aswap'])

interface AccountLaunch {
    /** Everything up to Claude's own words, the `--` before them included. */
    head: string
    /** The head is an alias that gives Claude options itself. */
    headHasOptions?: true
    claudeWords: string
    /** The account by number or address; undefined when the line does not say it plainly. */
    account?: string
}

/**
 * `cswap run <account> [options] -- <words for Claude>`: Claude Code on a stored account, in that account's own
 * configuration folder. agent-swap 0.1.0 hands on what follows the first `--` as it is, and none of its options takes a value.
 */
function readAccountLaunch(command: string | undefined, resolveAlias?: AliasResolver, depth = 0): AccountLaunch | null {
    if (!command || depth > 4) return null
    const { tokens } = lex(command)
    const start = commandStart(tokens)
    const program = tokens[start]
    if (program?.kind !== 'word' || program.dynamic) return null
    const isLauncher = ACCOUNT_LAUNCHERS.has(nameOf(program.text))
    const alias = isLauncher || program.raw !== program.text ? null : readAccountLaunch(resolveAlias?.(program.text), resolveAlias, depth + 1)
    if (!isLauncher && !alias) return null
    if (alias && (alias.headHasOptions || lex(resolveAlias!(program.text)!).tokens.some(({ text }) => text === '--'))) {
        const own = readCommand(`claude${alias.claudeWords}`, 'claude', undefined, 'line', 0)
        // an alias with first words or a conversation of its own would replay them
        if (!own.confident || own.stripped) return null
        return { head: command.slice(0, program.end), headHasOptions: true, claudeWords: command.slice(program.end), account: alias.account }
    }
    if (isLauncher && tokens[start + 1]?.text !== 'run') return null
    const from = isLauncher ? start + 2 : start + 1
    const separator = tokens.findIndex(({ text }, at) => at >= from && text === '--')
    const own = tokens.slice(from, separator < 0 ? undefined : separator)
    if (own.some(({ kind, text }) => kind !== 'word' || text === '-h' || text === '--help')) return null
    const named = own.find(({ text }) => !text.startsWith('-'))
    return {
        head: `${command.slice(0, tokens[from + own.length - 1].end)} --`,
        claudeWords: separator < 0 ? '' : command.slice(tokens[separator].end),
        account: named ? (named.dynamic ? undefined : named.text) : alias?.account
    }
}

/** Whether a line starts Claude through an account launcher. */
export function launchesClaudeAccount(command: string | undefined, resolveAlias?: AliasResolver): boolean {
    return readAccountLaunch(command, resolveAlias) !== null
}

/** Where the words for Claude begin in the words of an account launcher's line, its `--` left behind; null for any other program. */
export function launchedWordsAt(words: readonly string[]): number | null {
    if (!ACCOUNT_LAUNCHERS.has(nameOf(words[0] ?? '')) || words[1] !== 'run') return null
    const separator = words.indexOf('--')
    return separator < 0 ? words.length : separator + 1
}

/** agent-swap 0.1.0 names an account's folder `<number>-<address>`, with `_` for what is no letter, digit, `.`, `_` or `-`. */
function isFolderOf(account: string, home: string): boolean {
    const folder = nameOf(home.replace(/\/+$/, ''))
    if (/^\d+$/.test(account)) return folder.startsWith(`${account}-`)
    return !account.includes('@') || folder.endsWith(`-${account.normalize('NFC').replace(/[^A-Za-z0-9._-]/gu, '_')}`)
}

/**
 * The saved command that opens a conversation kept in `home` (undefined: Claude's usual folder) again. A launcher of another
 * account is none. A bare `claude` stands for words the app does not know: of the launcher the session began with it gets the
 * account, never the options, which may allow more than this conversation ran with.
 */
export function savedClaudeCommand(saved: { cliCommand?: string; initialCommand?: string }, home: string | undefined, resolveAlias?: AliasResolver): string | undefined {
    const opens = (command: string): boolean => {
        const account = readAccountLaunch(command, resolveAlias)?.account
        return !home || account === undefined || isFolderOf(account, home)
    }
    const { cliCommand, initialCommand } = saved
    const began = home && (!cliCommand || cliCommand === 'claude') ? readAccountLaunch(initialCommand, resolveAlias) : null
    if (began && opens(initialCommand!)) {
        if (!cliCommand) return initialCommand
        if (!began.headHasOptions) return began.head
    }
    return cliCommand && opens(cliCommand) ? cliCommand : undefined
}

/**
 * The lines a Claude running in `home` may have been started with, of those its session has. First what opens its conversation
 * again; with a folder of its own also what is typed for that (it can lack an option the app does not know), and the first line.
 */
export function claudeCommandsOf(session: { cliToolName?: string; cliCommand?: string; initialCommand?: string }, home: string | undefined, resolveAlias?: AliasResolver): Array<string | undefined> {
    const { initialCommand } = session
    const own = session.cliToolName === 'claude' && session.cliCommand ? session.cliCommand
        : initialCommand && decideAgentCommand(initialCommand, 'claude', resolveAlias).recognized ? initialCommand : undefined
    const saved = savedClaudeCommand({ cliCommand: own, initialCommand }, home, resolveAlias)
    if (!home) return [saved]
    return [saved, saved && decideAgentCommand(saved, 'claude', resolveAlias).inputCommand, savedClaudeCommand({ initialCommand }, home, resolveAlias)]
}

const CONFIG_DIR = 'CLAUDE_CONFIG_DIR='

/** `command` run with `home` as Claude's configuration folder, unless it picks that folder or an account itself. */
export function inClaudeHome(command: string, home: string | undefined, resolveAlias?: AliasResolver): string {
    if (!home || launchesClaudeAccount(command, resolveAlias)) return command
    const { tokens } = lex(command)
    const program = commandStart(tokens)
    const set = tokens.slice(0, program).filter(({ text }) => text.startsWith(CONFIG_DIR)).at(-1)
    if (set && (set.dynamic || /^['"]?~/.test(set.raw.slice(CONFIG_DIR.length)) || set.text === CONFIG_DIR + home)) return command
    const runsByNode = /^(?:node|nodejs)$/.test(nameOf(tokens[program - 1]?.text ?? ''))
    const at = tokens[runsByNode ? program - 1 : program]?.start ?? 0
    return `${command.slice(0, at)}${CONFIG_DIR}${shQuote(home)} ${command.slice(at)}`
}

const AN_OPTION = /^-(?!-?$)/
const ANY_VALUE = /(?:)/
const SAFE_SANDBOX = /^(?:read-only|workspace-write)$/
const SAFE_APPROVAL = /^(?:untrusted|on-request)$/
const SAFE_CODEX_SETTING = /^ *(?:sandbox_mode *= *(["']?)(?:read-only|workspace-write)\1 *|approval_policy *= *(["']?)(?:untrusted|on-request)\2 *|model(?:_reasoning_effort)? *=.*)$/
/** Codex settings about what may run without asking; what takes one away, and any other setting, takes no part in it. */
const WIDE_CODEX_SETTING = /^ *["']?(?:sandbox|approval|permission|default_permissions|projects)(?!.*(?:= *false|exclude_\w+ *= *true|= *["']?untrusted["']?|= *["']?:?read-only["']?) *$)/
type OptionValues = Record<ConversationAgent, Record<string, RegExp>>

/** Options that take rights away, or have nothing to do with them. */
const SAFE: OptionValues = {
    claude: { '--permission-mode': /^(?:plan|default|manual|dontAsk)$/, '--disallowedTools': ANY_VALUE, '--disallowed-tools': ANY_VALUE, '--tools': ANY_VALUE, '--model': ANY_VALUE, '--effort': ANY_VALUE },
    codex: { '-s': SAFE_SANDBOX, '--sandbox': SAFE_SANDBOX, '-a': SAFE_APPROVAL, '--ask-for-approval': SAFE_APPROVAL, '-c': SAFE_CODEX_SETTING, '--config': SAFE_CODEX_SETTING, '-m': ANY_VALUE, '--model': ANY_VALUE }
}
/** Options that give rights. */
const WIDENS: OptionValues = {
    claude: { '--dangerously-skip-permissions': ANY_VALUE, '--allow-dangerously-skip-permissions': ANY_VALUE, '--permission-mode': /^(?:acceptEdits|bypassPermissions|auto)$/, '--allowedTools': ANY_VALUE, '--allowed-tools': ANY_VALUE, '--add-dir': ANY_VALUE },
    codex: { '--dangerously-bypass-approvals-and-sandbox': ANY_VALUE, '--dangerously-bypass-hook-trust': ANY_VALUE, '--yolo': ANY_VALUE, '--full-auto': ANY_VALUE, '--approve-for-me': ANY_VALUE, '-s': /^danger-full-access$/, '--sandbox': /^danger-full-access$/, '-a': /^never$/, '--ask-for-approval': /^never$/, '--add-dir': ANY_VALUE, '-c': WIDE_CODEX_SETTING, '--config': WIDE_CODEX_SETTING }
}
/** Codex reads every word after it as a picture, `resume` and the id too. The pictures went with the first words. */
const CODEX_PICTURES = new Set(['-i', '--image'])

interface KnownOption { flag: string; value: string; raw: string; isBehindFirstWords: boolean }
interface ReadCommand extends AgentCommandDecision {
    /** The command without the options that give rights. */
    narrowed: string
    givesRights: boolean
    safeOptions: string
}

/**
 * Read-only policy used for storage, manual connect and the final restart input alike: the first words go, the options on
 * either side of them stay. Of a line that cannot be read to its end, what stands before its first words stays, and from
 * behind them the `SAFE` options read so far; none that gives rights does.
 *
 * `source`: a line as a shell reads it, or what `ps` prints of a running agent. That has no quotes, so an option behind
 * the first words cannot be told from one of them, nor a `;` in them from the end of a command.
 */
export function decideAgentCommand(command: string | undefined, agent: ConversationAgent, resolveAlias?: AliasResolver, source: 'line' | 'process' = 'line'): AgentCommandDecision {
    const launch = agent === 'claude' && source === 'line' ? readAccountLaunch(command, resolveAlias) : null
    if (launch) {
        const own = readCommand(`claude${launch.claudeWords}`, 'claude', undefined, 'line', 0)
        const launched = (claude: string): string => launch.head + claude.slice('claude'.length)
        return {
            storedCommand: own.confident && !own.stripped ? command! : launched(own.storedCommand),
            inputCommand: launched(own.inputCommand),
            recognized: true, confident: own.confident, stripped: own.stripped
        }
    }
    const { storedCommand, inputCommand, recognized, confident, stripped } = readCommand(command, agent, resolveAlias, source, 0)
    return { storedCommand, inputCommand, recognized, confident, stripped }
}

function readCommand(command: string | undefined, agent: ConversationAgent, resolveAlias: AliasResolver | undefined, source: 'line' | 'process', depth: number): ReadCommand {
    const original = command || agent
    const options: KnownOption[] = []
    const isIn = (table: OptionValues, { flag, value }: KnownOption): boolean => table[agent][flag]?.test(value) ?? false
    const isSafe = (option: KnownOption): boolean => isIn(SAFE, option)
    const givesRights = (option: KnownOption): boolean => !isSafe(option) && isIn(WIDENS, option)
    const rawOf = (kept: KnownOption[]): string => kept.map(({ raw }) => ' ' + raw).join('')
    let alias: ReadCommand | undefined
    let aliasOptions = ''
    let isResumed = false
    /** Codex takes an option once before `resume` and once behind it: moved in front, one from behind the first words could stand there twice. */
    const add = (option: KnownOption): void => {
        if (!isResumed || !option.isBehindFirstWords) options.push(option)
    }
    /** The program with the commands and settings before it, once the first words are reached, or pictures that may hold them. */
    let head: string | null = null
    let isPastFirstWords = false
    const unreadable = (recognized = false): ReadCommand => {
        const inputCommand = head === null
            ? agent + aliasOptions + rawOf(options.filter(isSafe))
            : (head + rawOf(options.filter((option) => (option.isBehindFirstWords ? isSafe(option) : !givesRights(option))))).trim()
        const holdsFirstWords = head !== null || source === 'process'
        return { storedCommand: holdsFirstWords ? inputCommand : original, inputCommand, recognized, confident: false, stripped: false, narrowed: inputCommand, givesRights: false, safeOptions: aliasOptions + rawOf(options.filter(isSafe)) }
    }
    if (depth > 4) return unreadable()
    const { tokens, complete } = lex(original)
    if (source === 'process' && tokens.some(({ kind }) => kind === 'separator')) return unreadable(true)
    const start = commandStart(tokens)
    const executable = tokens[start]
    if (!executable || executable.kind !== 'word' || executable.dynamic) return unreadable()
    const actual = executableAgent(executable.text)
    if (actual !== agent) {
        if (actual) return unreadable()
        const expansion = resolveAlias?.(executable.text)
        if (!expansion) return unreadable()
        alias = readCommand(expansion, agent, resolveAlias, 'line', depth + 1)
        if (!alias.recognized) return unreadable()
        aliasOptions = alias.safeOptions
        // An alias carrying a prompt or resume target would replay it even after its visible text was removed.
        if (!alias.confident || alias.stripped) return unreadable(true)
    }
    if (!complete) return unreadable(true)
    const isComment = (token: Token): boolean => source === 'line' && token.raw.startsWith('#')
    /** The `2` of `2>&1`. */
    const isFileNumber = (at: number): boolean => source === 'line' && /^\d+$/.test(tokens[at].raw) && tokens[at + 1]?.kind === 'control' && tokens[at + 1].start === tokens[at].end
    /** Among values a comment is a `#` that stands alone. `isFirst`: right behind its option even that is a value, or the line would not have run. */
    const isValue = (at: number, isFirst: boolean): boolean => tokens[at]?.kind === 'word' && !tokens[at].dynamic && !tokens[at].text.startsWith('-') && (isFirst || source === 'process' || tokens[at].raw !== '#') && !isFileNumber(at)
    const narrowedHead = original.slice(0, executable.start) + (alias?.givesRights ? alias.narrowed : executable.raw)
    let stripped = false
    for (let i = start + 1; i < tokens.length; i++) {
        const token = tokens[i]
        if (isPastFirstWords && source === 'process') {
            if (AN_OPTION.test(token.text)) return unreadable(true)
            continue
        }
        if (isComment(token) || isPastFirstWords && token.kind !== 'word') {
            head = narrowedHead
            stripped = true
            // Behind a pipe everything is another program's. Behind a redirection an option is the agent's, behind a `#` only in some shells
            const pipe = tokens.findIndex(({ kind, text }, at) => at >= i && kind === 'control' && text === '|')
            if (tokens.slice(i, pipe < 0 ? undefined : pipe).some(({ text, dynamic }) => dynamic || AN_OPTION.test(text))) return unreadable(true)
            break
        }
        if (token.kind !== 'word' || token.dynamic) return unreadable(true)
        // Codex takes `resume` behind first words as well
        if (isPastFirstWords && agent === 'codex' && token.text === 'resume' && UUID.test(tokens[i + 1]?.text ?? '')) isResumed = true
        if (isPastFirstWords && token.text !== '--' && !AN_OPTION.test(token.text)) continue
        const equals = token.text.indexOf('=')
        const flag = equals < 0 ? token.text : token.text.slice(0, equals)
        if (agent === 'codex' && token.text === 'resume') {
            if (!UUID.test(tokens[i + 1]?.text ?? '')) return unreadable(true)
            i++; stripped = true; isResumed = true; continue
        }
        if (['--resume', '-r', '--session-id'].includes(flag)) {
            const value = equals < 0 ? tokens[++i] : undefined
            if (!UUID.test(equals < 0 ? value?.text ?? '' : token.text.slice(equals + 1))) return unreadable(true)
            stripped = true; continue
        }
        if (['--help', '-h', '--version', '-V'].includes(flag) || agent === 'claude' && (/^-p/.test(flag) || ['--print', '--continue', '-c', '--fork-session'].includes(flag))) return unreadable(true)
        if (token.text === '--' || !token.text.startsWith('-')) {
            if (NONINTERACTIVE[agent].has(token.text)) return { ...unreadable(true), inputCommand: agent }
            stripped = true
            if (token.text === '--') break
            head = narrowedHead
            isPastFirstWords = true; continue
        }
        if (agent === 'codex' && CODEX_PICTURES.has(flag)) {
            const from = i
            while (equals < 0 && isValue(i + 1, i === from)) i++
            stripped = true
            head = narrowedHead
            // `ps` does not show where the pictures end and the first words begin; the word behind the flag is a picture
            isPastFirstWords ||= source === 'process' && i > from + 1
            continue
        }
        if (BOOLEAN[agent].has(flag)) {
            if (equals >= 0) return unreadable(true)
            add({ flag, value: '', raw: token.raw, isBehindFirstWords: isPastFirstWords }); continue
        }
        const many = MANY_VALUES[agent].has(flag)
        if (!many && !ONE_VALUE[agent].has(flag)) return unreadable(true)
        if (equals >= 0) {
            const value = token.text.slice(equals + 1)
            if (!value && flag !== '--tools') return unreadable(true)
            add({ flag, value, raw: token.raw, isBehindFirstWords: isPastFirstWords }); continue
        }
        const values: Token[] = []
        while (isValue(i + 1, !values.length) && (many || !values.length)) values.push(tokens[++i])
        if (!values.length) return unreadable(true)
        add({ flag, value: values[0].text, raw: [token, ...values].map(({ raw }) => raw).join(' '), isBehindFirstWords: isPastFirstWords })
    }
    const base = stripped ? original.slice(0, executable.end) + rawOf(options) : original
    return {
        storedCommand: base, inputCommand: base.trim(), recognized: true, confident: true, stripped,
        narrowed: (narrowedHead + rawOf(options.filter((option) => !givesRights(option)))).trim(),
        givesRights: (alias?.givesRights ?? false) || options.some(givesRights),
        safeOptions: aliasOptions + rawOf(options.filter(isSafe))
    }
}

/**
 * Codex flags that only start a new session. `codex --worktree … resume <id>` exits with «`--worktree` supports new
 * interactive sessions, `codex fork`, `codex exec`, and `codex exec fork`» (0.178.0, run 2026-12-17), so a restart
 * typed with it would not resume at all.
 */
const NEW_SESSION_ONLY: Record<ConversationAgent, Set<string>> = { codex: new Set(['--worktree']), claude: new Set() }

/** The command a restart types to resume conversation `id`: the person's start command, without what only starts a new one. */
export function agentResumeInput(inputCommand: string, agent: ConversationAgent, id: string): string {
    const { tokens, complete } = lex(inputCommand)
    const drop = complete ? tokens.filter((token) => token.kind === 'word' && NEW_SESSION_ONLY[agent].has(token.text)) : []
    let command = inputCommand
    for (const token of [...drop].reverse()) command = (command.slice(0, token.start).trimEnd() + ' ' + command.slice(token.end).trimStart()).trim()
    return `${command} ${agent === 'codex' ? 'resume' : '--resume'} ${id}`
}

/** Compatibility entry point: a command safe to type, never a storage repair. */
export function normalizeAgentCommand(command: string | undefined, agent: ConversationAgent, resolveAlias?: AliasResolver): string {
    return decideAgentCommand(command, agent, resolveAlias).inputCommand
}

/** OpenCode 1.x/2.x subcommands outside the full-screen TUI, and CLI-only global switches. */
const OPENCODE_NOT_INTERACTIVE = new Set(['acp', 'agent', 'api', 'attach', 'auth', 'completion', 'db', 'debug', 'export', 'github', 'import', 'machine', 'mcp', 'mini', 'models', 'pair', 'plugin', 'pr', 'providers', 'reload', 'run', 'serve', 'service', 'session', 'stats', 'uninstall', 'update', 'upgrade', 'web', '-h', '--help', '-v', '--version', '--wizard', '--completions'])
/** Subcommands with a screen of their own: a stored one is opened again as it was. */
const OPENCODE_OWN_SCREEN = new Set(['attach', 'mini'])
/** Its options that take a value, so the value stays with its option. */
const OPENCODE_VALUE_FLAGS = new Set(['-m', '--model', '--agent', '--port', '--hostname', '--log-level', '--mdns-domain', '--cors', '--server'])
/** Options that name the session: dropped from a restart command (`--session <id>` is added). */
const OPENCODE_SESSION_FLAGS = new Set(['-s', '--session'])
const OPENCODE_SESSION_SWITCHES = new Set(['-c', '--continue', '--fork'])
/** What follows is the first prompt. */
const OPENCODE_PROMPT_FLAG = /^(?:--prompt|-p)(?:=|$)/

const fileName = (file: string): string => nameOf(file.replace(/\/+$/, ''))

function spacedWords(args: string): string[] {
    return args.trim().split(/\s+/).filter(Boolean)
}

/** The words after the opencode program — the native `opencode` (Homebrew runs `opencode.exe`), or a script run by node/bun — or null. */
export function opencodeArguments(args: string): string[] | null {
    const all = spacedWords(args)
    const program = all[0] ? fileName(all[0]) : ''
    if (program === 'opencode' || program === 'opencode.exe') return all.slice(1)
    if ((program === 'node' || program === 'bun') && all[1] && fileName(all[1]) === 'opencode') return all.slice(2)
    return null
}

/** An opencode that shows a session in its TUI: not a subcommand (`run`, `serve`, `session list` …). */
export function isInteractiveOpencode(args: string): boolean {
    const all = opencodeArguments(args)
    if (all === null) return false
    const rest = beforeOpencodePrompt(all)
    if (rest.some((word) => OPENCODE_NOT_INTERACTIVE.has(word.split('=')[0]) && word.startsWith('-'))) return false
    const first = firstPlainOpencodeWord(rest)
    return first === undefined || !OPENCODE_NOT_INTERACTIVE.has(first)
}

export function beforeOpencodePrompt(words: readonly string[]): readonly string[] {
    const prompt = words.findIndex((word) => OPENCODE_PROMPT_FLAG.test(word))
    return prompt < 0 ? words : words.slice(0, prompt)
}

/** A subcommand, or the project folder (`opencode ~/work`). */
function firstPlainOpencodeWord(words: readonly string[]): string | undefined {
    return words.find((word, index) => !word.startsWith('-') && !OPENCODE_VALUE_FLAGS.has(words[index - 1] ?? '') && !OPENCODE_SESSION_FLAGS.has(words[index - 1] ?? ''))
}

/**
 * The command that started opencode, without the session it named and its first prompt, so `--session <id>`
 * can be added. It ends where the prompt begins: `ps` prints no quotes, so a word of the prompt cannot be told
 * from an option after it: only the agent that may not edit is kept there. Options `ps` cannot hand back word for word (quotes, braces) reduce it to `opencode`;
 * a project folder argument is dropped (the restart runs in the session's folder) unless `keepFolder`.
 */
export function resumableOpencodeCommand(args: string, keepFolder = false): string {
    const rest = opencodeArguments(args)
    if (rest === null) return 'opencode'
    const kept: string[] = ['opencode']
    let i = 0
    for (; i < rest.length; i++) {
        const word = rest[i]
        if (OPENCODE_SESSION_SWITCHES.has(word.split('=')[0])) continue
        if (OPENCODE_SESSION_FLAGS.has(word)) {
            i++
            continue
        }
        if (/^(?:--session|-s)=/.test(word)) continue
        if (OPENCODE_PROMPT_FLAG.test(word)) break
        if (!word.startsWith('-') && !keepFolder) continue
        kept.push(word)
        if (OPENCODE_VALUE_FLAGS.has(word) && i + 1 < rest.length) kept.push(rest[++i])
    }
    const all = spacedWords(args)
    const beforeThePrompt = all.slice(0, all.length - rest.length + i)
    return beforeThePrompt.some((word) => /["'{}\\$`]/.test(word)) ? 'opencode' : [...kept, ...opencodeRestraints(rest.slice(i), kept)].join(' ')
}

function opencodeRestraints(afterThePrompt: readonly string[], kept: readonly string[]): string[] {
    const plan = afterThePrompt.some((word, i) => word === '--agent=plan' || (word === '--agent' && afterThePrompt[i + 1] === 'plan'))
    return plan && !kept.some((word) => /^--agent(?:=|$)/.test(word)) ? ['--agent', 'plan'] : []
}

/**
 * The stored start command, when it is `opencode` and plain words before a first prompt that may be quoted. A folder stays:
 * another Mac's session is opened by the command the person gave, and its conversation is found by that folder.
 * Anything else, and a subcommand without a screen, (it is typed into the shell on restart) falls back to plain `opencode`.
 */
export function opencodeStartCommand(stored: string | undefined): string {
    // single spaces only: `\s` would take a newline, and the shell runs what follows it (agy review 11-25)
    let command = stored?.trim() ?? ''
    if (!/^opencode(?: [A-Za-z0-9_.:=/@+,~-]+)*$/.test(command)) {
        const rest = storedArguments(command, 'opencode') ?? []
        const options = beforeOpencodePrompt(rest)
        if (options.length === rest.length || !options.every((word) => /^[A-Za-z0-9_.:=/@+,~-]+$/.test(word))) return 'opencode'
        command = ['opencode', ...options, ...opencodeRestraints(rest.slice(options.length), options)].join(' ')
    }
    const ownScreen = OPENCODE_OWN_SCREEN.has(firstPlainOpencodeWord(beforeOpencodePrompt(opencodeArguments(command) ?? [])) ?? '')
    return ownScreen || isInteractiveOpencode(command) ? resumableOpencodeCommand(command, true) : 'opencode'
}

/** After /new there is no resume id. The renderer will execute this line again, including any first prompt. */
export function opencodeInitialAfterNew(initial: string | undefined, running: string | undefined): string {
    const fallback = () => opencodeStartCommand(running)
    if (!initial) return fallback()
    const { tokens, complete } = lex(initial)
    const start = commandStart(tokens)
    if (!complete || !tokens[start] || tokens[start].dynamic || tokens.some(t => t.kind === 'control')) return fallback()
    // Do not replay an earlier OpenCode invocation as part of a setup prefix.
    if (tokens.slice(0, start).some((t, i) => OPENCODE_PROMPT_FLAG.test(t.text) ||
        OPENCODE_SESSION_SWITCHES.has(t.text.split('=')[0]) ||
        ((i === 0 || tokens[i - 1].kind === 'separator') && nameOf(t.text) === 'opencode'))) return fallback()

    // Use the saved shell spans, not ps words, so a quoted prompt is one argument and later options survive.
    let kept = ''
    let cursor = 0
    let sawPrompt = false
    for (let i = start + 1; i < tokens.length; i++) {
        const token = tokens[i]
        if (token.raw.startsWith('#') || token.text === '--') break
        if (token.dynamic) return fallback()
        if (OPENCODE_VALUE_FLAGS.has(token.text)) {
            i++
            continue
        }
        const flag = token.text.split('=')[0]
        const prompt = OPENCODE_PROMPT_FLAG.test(token.text)
        const takesValue = prompt || OPENCODE_SESSION_FLAGS.has(flag)
        if (!takesValue && !OPENCODE_SESSION_SWITCHES.has(flag)) {
            // An unquoted multi-word prompt has no reliable end. Never replay the remaining words.
            if (sawPrompt && !token.text.startsWith('-')) return fallback()
            continue
        }
        sawPrompt ||= prompt
        kept += initial.slice(cursor, tokens[i - 1].end)
        if (takesValue && token.text === flag) {
            const value = tokens[++i]
            if (!value || value.dynamic || value.raw.startsWith('#')) return fallback()
        }
        cursor = tokens[i].end
    }
    return kept + initial.slice(cursor)
}
