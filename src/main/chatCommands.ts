// From ovis (https://github.com/devswha/ovis, 3e51902) — MIT, Copyright (c) 2026 devswha. Modified.
// Source: server/skills/claude.ts and server/skills/codex.ts — the command tables (names, descriptions, which
// ones only the terminal can show). The discovery is rewritten small: SKILL.md and command files in the
// usual folders and enabled Claude plugins, without ovis's skillOverrides, managed settings, synced skills,
// name folding or walk budget. Claude Code pinned at 2.1.301, codex-rs at rust-v0.163.0, as ovis has them.
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'fs'
import { basename, dirname, join } from 'path'
import type { ChatCommand, CommandAgent } from '../shared/conversation'
import { openCodeBuiltins } from './opencodeCommands'

const CLAUDE_REFERENCE: readonly string[] = [
    'add-dir', 'advisor', 'agents', 'artifacts', 'auto-mode-setup', 'autocompact', 'autofix-pr', 'background', 'batch', 'branch',
    'btw', 'bug', 'cd', 'chrome', 'clear', 'code-review', 'color', 'compact', 'config', 'context', 'copy', 'cost', 'debug', 'design-login', 'desktop',
    'diff', 'doctor', 'effort', 'exit', 'export', 'fast', 'feedback', 'fewer-permission-prompts', 'focus', 'fork', 'goal', 'help', 'hooks',
    'ide', 'import', 'init', 'insights', 'install-github-app', 'install-slack-app', 'keybindings', 'list-agents', 'login', 'logout', 'loop',
    'mcp', 'memory', 'mobile', 'model', 'output-style', 'passes', 'permissions', 'plan', 'plugin', 'powerup', 'privacy-settings',
    'radio', 'rate-limit-options', 'recap', 'release-notes', 'reload-plugins', 'reload-skills', 'remote-control', 'remote-env', 'rename', 'resume',
    'review', 'rewind', 'run', 'sandbox', 'schedule', 'scroll-speed', 'security-review', 'simplify', 'skill-doctor', 'skills', 'stats',
    'status', 'statusline', 'stickers', 'stop', 'subtask', 'tasks', 'teleport', 'terminal-setup', 'theme', 'tui', 'ultrareview', 'update-config',
    'upgrade', 'usage', 'usage-credits', 'verify', 'voice', 'web-setup', 'workflows'
]

/** Sent bare in an isolated 2.1.306 session, these left a panel, picker, form or prompt on screen until Esc (ovis). */
const CLAUDE_TERMINAL: ReadonlySet<string> = new Set([
    'config', 'hooks', 'permissions', 'plugin', 'resume', 'skills', 'theme', 'cost', 'usage', 'stats', 'status', 'help', 'memory', 'sandbox',
    'tasks', 'workflows', 'powerup', 'scroll-speed', 'mobile', 'passes', 'add-dir', 'cd', 'mcp', 'artifacts', 'auto-mode-setup',
    'autofix-pr', 'bug', 'chrome', 'desktop', 'feedback', 'import', 'install-github-app', 'install-slack-app', 'login', 'logout',
    'privacy-settings', 'rate-limit-options', 'remote-control', 'remote-env', 'skill-doctor', 'teleport', 'terminal-setup', 'ultrareview',
    'upgrade', 'usage-credits', 'web-setup', 'diff', 'ide', 'copy', 'voice', 'keybindings',
    // a sign-in, the radio player, the sticker order form (ovis server/skills/claude.ts:19,25-28)
    'design-login', 'stickers', 'radio'
])
/** Bare, these open a picker or dialog; given a value they set it and return (ovis `forms`). */
const CLAUDE_TERMINAL_BARE: ReadonlySet<string> = new Set(['model', 'effort', 'goal', 'btw', 'rewind', 'fast', 'autocompact', 'advisor', 'export'])

const CLAUDE_DESCRIPTIONS: Record<string, string> = {
    'design-login': 'Authorize design-system access', radio: 'Listen to Claude FM radio', stickers: 'Order Claude Code stickers',
    'add-dir': 'Add a new working directory', advisor: 'Let Claude consult a stronger model', agents: 'Print a reminder to ask Claude to manage subagents',
    artifacts: 'Browse published and shared artifacts', 'auto-mode-setup': 'Teach auto mode about your environment',
    autocompact: 'Set how full context gets before summarizing', 'autofix-pr': 'Monitor and autofix issues with the current pull request',
    background: 'Send this session to the background', batch: 'Orchestrate large-scale changes across a codebase in parallel',
    branch: 'Branch the current conversation', btw: 'Ask a side question without interrupting the current work',
    bug: 'Report a bug or share your conversation', cd: 'Move this session to a new working directory', chrome: 'Open Claude in Chrome settings',
    clear: 'Clear the conversation and start fresh', 'code-review': 'Review the current diff or a pull request for bugs',
    color: 'Set the prompt bar color', compact: 'Summarize the conversation to free context', config: 'Open the Settings interface',
    context: 'Show current context usage', copy: 'Copy a response to the clipboard', cost: 'Alias of /usage',
    debug: 'Enable debug logging and troubleshoot issues', desktop: 'Continue the session in the Claude Code Desktop app',
    diff: 'Show the uncommitted changes', doctor: 'Health-check your Claude Code setup and fix issues', effort: 'Set the reasoning effort',
    exit: 'Exit Claude Code', export: 'Export the conversation to a file or clipboard', fast: 'Toggle fast mode',
    feedback: 'Send feedback or report a bug', 'fewer-permission-prompts': 'Add an allowlist for common read-only commands',
    focus: 'Toggle the focused conversation view', fork: 'Copy this conversation into a background session',
    goal: 'Set or view a goal Claude keeps working toward', help: 'Show help', hooks: 'View hook configurations', ide: 'Manage IDE integrations',
    import: 'Import configuration from another coding agent', init: 'Initialize a new CLAUDE.md file with codebase documentation',
    insights: 'Generate a report analyzing your Claude Code sessions', 'install-github-app': 'Set up Claude GitHub Actions',
    'install-slack-app': 'Install the Claude Slack app', keybindings: 'Open keyboard shortcuts',
    'list-agents': 'List subagents, teammates and other sessions', login: 'Sign in', logout: 'Sign out',
    loop: 'Run a prompt repeatedly while the session stays open', mcp: 'Manage MCP servers', memory: 'Edit memory files',
    mobile: 'Show a QR code for the mobile app', model: 'Set the AI model', 'output-style': 'List or switch output styles',
    passes: 'Share a free week of Claude Code', permissions: 'Manage allow, ask and deny rules', plan: 'Enable plan mode or view the session plan',
    plugin: 'Manage Claude Code plugins', powerup: 'Discover Claude Code features through interactive lessons',
    'privacy-settings': 'View and update privacy settings', 'rate-limit-options': 'Manage usage limits and upgrade options',
    recap: 'Generate a one-line session recap', 'release-notes': 'Show the release notes', 'reload-plugins': 'Activate pending plugin changes',
    'reload-skills': 'Reload skills added or changed on disk', 'remote-control': 'Control this session from your phone or browser',
    'remote-env': 'Choose the default cloud environment', rename: 'Rename the current conversation', resume: 'Resume a conversation by ID or name',
    review: 'Alias of /code-review', rewind: 'Restore code or conversation to an earlier point', run: 'Launch and drive your app to see a change working',
    sandbox: 'Configure sandboxing', schedule: 'Create, update, list or run routines', 'scroll-speed': 'Adjust mouse wheel scroll speed',
    'security-review': 'Complete a security review of the pending changes', simplify: 'Review changed code for cleanup and apply fixes',
    'skill-doctor': 'Show unused skills that cost context', skills: 'List available skills', stats: 'Alias of /usage, opened on the Stats tab',
    status: 'Show version, model, account and connectivity', statusline: "Set up Claude Code's status line UI",
    stop: 'Stop the background session you are attached to', subtask: 'Send a subagent off with the full context',
    tasks: 'View and manage background work', teleport: 'Send this session to the cloud or resume a cloud session',
    'terminal-setup': 'Set up the terminal for Shift+Enter', theme: 'Change the color theme', tui: 'Set the terminal UI renderer',
    ultrareview: 'Start a cloud agent that finds and verifies bugs', 'update-config': 'Describe a settings change and Claude edits settings.json',
    upgrade: 'Upgrade your plan', usage: 'Show session cost, plan usage and activity', 'usage-credits': 'Configure or request usage credits',
    verify: 'Confirm a code change works by running your app', voice: 'Toggle voice mode', 'web-setup': 'Set up cloud sessions with GitHub',
    workflows: 'Browse workflows'
}

const CODEX_BUILTINS: readonly string[] = [
    'model', 'daybreak', 'ide', 'permissions', 'keymap', 'vim', 'setup-default-sandbox', 'experimental', 'approve', 'memories', 'skills', 'import', 'hooks', 'review', 'rename',
    'new', 'archive', 'delete', 'resume', 'fork', 'worktree', 'init', 'compact', 'config', 'recap', 'plan', 'voice', 'goal', 'agents', 'side',
    'btw', 'copy', 'export', 'raw', 'tui', 'diff', 'mention', 'status', 'daemon', 'warnings', 'cd', 'pwd', 'usage', 'title', 'statusline', 'theme',
    'pets', 'mcp', 'plugins', 'logout', 'quit', 'exit', 'feedback', 'ps', 'stop', 'clear', 'subagents'
]
const CODEX_TERMINAL: ReadonlySet<string> = new Set([
    'resume', 'permissions', 'agents', 'hooks', 'mcp', 'plugins', 'skills', 'voice', 'theme', 'config', 'keymap', 'experimental', 'approve',
    'memories', 'import', 'new', 'archive', 'delete', 'fork', 'worktree', 'side', 'btw', 'copy', 'tui', 'mention', 'warnings', 'cd', 'usage',
    'title', 'statusline', 'feedback', 'subagents', 'vim', 'logout', 'setup-default-sandbox', 'daemon', 'pets'
])
// status/diff/pwd/ps print to the TUI only when sent bare (ovis server/skills/codex.ts:147 `forms` — a bare form
// whose interaction is the terminal); they are not among its terminal-bound screens (`terminalBound`, :167-169)
const CODEX_TERMINAL_BARE: ReadonlySet<string> = new Set(['model', 'review', 'rename', 'export', 'status', 'diff', 'pwd', 'ps'])
const CODEX_DESCRIPTIONS: Record<string, string> = {
    daybreak: 'Turn Daybreak on or off', 'setup-default-sandbox': 'Set up elevated agent sandbox',
    daemon: 'Manage the local background server', pets: 'Choose or hide the terminal pet',
    model: 'Choose what model and reasoning effort to use', config: 'Configure Codex preferences', btw: 'Start a side conversation in an ephemeral fork',
    quit: 'Exit Codex', ide: 'Include current selection, open files, and other context from your IDE', keymap: 'Remap TUI shortcuts',
    vim: 'Toggle Vim mode for the composer', experimental: 'Toggle experimental features', approve: 'Approve one retry of a recent auto-review denial',
    memories: 'Configure memory use and generation', import: 'Import setup, this project, and recent chats from Claude Code',
    review: 'Review my current changes and find issues', rename: 'Rename the current thread', new: 'Start a new chat during a conversation',
    archive: 'Archive this session', delete: 'Permanently delete this session', fork: 'Fork the current chat',
    worktree: 'Start or continue a conversation in a new worktree', init: 'Create an AGENTS.md file with instructions for Codex',
    compact: 'Summarize conversation to prevent hitting the context limit', recap: 'Summarize the current conversation now', plan: 'Switch to Plan mode',
    goal: 'Set or view the goal for a long-running task', side: 'Start a side conversation in an ephemeral fork', copy: 'Copy the last response or part of it',
    export: 'Export the conversation as markdown', raw: 'Toggle raw scrollback mode for copy-friendly terminal selection',
    tui: 'Choose the TUI mode for the next launch', diff: 'Show git diff (including untracked files)', mention: 'Mention a file',
    status: 'Show current session configuration and token usage', warnings: 'View retained warnings and diagnostic details',
    cd: 'Change the current working directory', pwd: 'Show the current working directory', usage: 'View account usage or use a usage limit reset',
    title: 'Configure which items appear in the terminal title', statusline: 'Configure which items appear in the status line',
    logout: 'Log out of Codex', exit: 'Exit Codex', feedback: 'Send logs to maintainers', ps: 'List background terminals',
    stop: 'Stop all background terminals', clear: 'Clear the terminal and start a new chat', subagents: "Switch between this session's subagents",
    resume: 'Resume a saved chat', permissions: 'Choose what Codex is allowed to do', agents: 'Open the agent command center',
    hooks: 'View and manage lifecycle hooks', mcp: 'List MCP tools', plugins: 'Browse plugins', skills: 'Use skills to improve how Codex performs specific tasks',
    voice: 'Start or stop voice', theme: 'Choose a syntax highlighting theme'
}

// Antigravity CLI (agy) 1.5.25, read off its own `/` menu on 2026-12-06 (75c9209c): the built-in commands in the
// order the menu lists them, with its words. Aliases (new, cs, settings, quit, branch, switch, undo, quota) are not
// listed — the menu shows them only beside their command.
const AGY_BUILTINS: readonly (readonly [string, string])[] = [
    ['add-dir', 'Add a directory to the workspace'], ['agents', 'List available custom agents'], ['artifact', 'View and review artifacts'],
    ['btw', 'Ask a side question without interrupting the current task'], ['changelog', 'Show release notes and changes'],
    ['clear', 'Clear conversation and start a new one'], ['codesearch', 'Search code in the workspace (usage: /codesearch <query>)'],
    ['config', 'Open settings panel'], ['context', 'Visualize current context usage'],
    ['copy', "Copy the last planner response to the clipboard, the n-th with '/copy n', or the /btw answer"],
    ['credits', 'Show remaining G1 credits and purchase link'], ['diff', 'View uncommitted changes and per-turn diffs'],
    ['effort', 'Set the reasoning effort'], ['exit', 'Exit the CLI'], ['feedback', 'Submit qualitative feedback to improve the agent'],
    ['fork', 'Create a branch of the current conversation at this point'], ['help', 'Show available commands and keybindings'],
    ['hooks', 'Manage hook configurations for tool events'], ['keybindings', 'Set custom keybindings'], ['logout', 'Log out'],
    ['mcp', 'Manage MCP servers'], ['model', 'Set a model, or run a single prompt on another model'],
    ['open', 'Open a file or view opened/edited files'], ['permissions', 'Manage tool permissions'],
    ['plugin', 'Manage, discover, install, uninstall, enable, and disable plugins'], ['projects', 'Create and edit projects'],
    ['record', 'Dictate a prompt using your microphone'], ['remote-control', 'Turn on remote control for this session (off to disable)'],
    ['rename', 'Rename the current conversation'], ['resume', 'Browse and resume past conversations'],
    ['rewind', 'Rewind conversation to a previous message'], ['skills', 'List available skills'], ['statusline', 'Toggle the statusline'],
    ['tasks', 'View background tasks'], ['theme', 'Select the CLI color scheme'],
    ['thinking', "Toggle streaming the model's full thinking in the transcript"], ['title', 'Toggle custom terminal window title'],
    ['usage', 'View model quota usage'], ['voice', 'Dictate a prompt or talk with the agent by voice'],
    ['goal', 'Run until the specified goal is completely finished.'],
    ['compact', 'Compact the conversation now (summarize history to free up the context window).'],
    ['schedule', 'Run an instruction on a recurring schedule or as a one-time timer.'], ['browser', 'Invoke a browser agent for web tasks.'],
    ['plan', 'Plan carefully before executing a task.'], ['grill-me', 'Interview me to align on a plan.'],
    ['teamwork', 'Invoke a team of agents to autonomously tackle large projects.'],
    ['learn', 'Reflect on recent successes or corrections to capture reusable skills or rules.'],
    ['boost', 'Invoke the Boost multi-agent orchestrator for complex tasks.']
]
/** Sent in 1.5.25 these left a panel, picker or editor on screen (2026-12-06; resume, config, permissions, plugin,
 *  voice, rewind, diff, feedback, logout as ovis server/skills/agy.ts checked them on 1.4.3). */
const AGY_TERMINAL: ReadonlySet<string> = new Set([
    'projects', 'artifact', 'credits', 'usage', 'changelog', 'context', 'codesearch', 'agents', 'tasks', 'skills', 'mcp', 'hooks',
    'keybindings', 'help', 'resume', 'config', 'permissions', 'plugin', 'voice', 'record', 'rewind', 'diff', 'feedback', 'logout'
])
/** Bare, these fill in or pick a value on screen; given one they set it and return. Measured on 1.5.25: `/model` and
 *  `/theme` + Enter put the current value in the box and wait; `effort` is ovis's 1.4.3 reading, not measured here. */
const AGY_TERMINAL_BARE: ReadonlySet<string> = new Set(['model', 'effort', 'theme'])
/** Of agy's bundled skills (`<data dir>/builtin/skills`) only these were on its 1.5.25 menu — the rest are hidden by
 *  rules the files do not show (automation, migrate-workflows, mcp-app-development have no `disable-slash-command`). */
const AGY_BUNDLED_ON_MENU: ReadonlySet<string> = new Set(['agy-customizations', 'antigravity-guide', 'run-workflow', 'swarm'])
/** The project folders agy reads `skills/` from, in each folder from the session's up to the repository root. */
const AGY_PROJECT_ROOTS: readonly string[] = ['.agents', '.agent', '_agents', '_agent']
/** agy reads ~/.gemini/config/skills and ~/.agents/skills (263 + 287 folders here): a budget of its own. */
const AGY_MAX_FOLDERS = 3000

/** A SKILL.md or command file's frontmatter is read up to this much. */
const MAX_HEAD_BYTES = 16 * 1024
/** Folders looked into per discovery, so a huge skills tree cannot stall main. */
const MAX_FOLDERS = 600
/** One list per agent and folder for this long. */
const CACHE_MS = 30_000

/**
 * The first MAX_HEAD_BYTES of a regular file, or null. A project can hold a FIFO (a plain open waits
 * for a writer forever) or a link to /dev/zero (a read that never ends) named SKILL.md: main must not
 * stop on either. The path is checked, then opened non-blocking (a regular file ignores the flag) and
 * the descriptor checked again, so a FIFO swapped in between is refused too. Only the head is read —
 * a huge skill file is never loaded whole. From ovis server/skills/walk.ts:68-83 (openRegular).
 */
function readHead(path: string): string | null {
    let fd: number | null = null
    try {
        if (!statSync(path).isFile()) return null
        fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOCTTY ?? 0))
        if (!fstatSync(fd).isFile()) return null
        const buffer = Buffer.alloc(MAX_HEAD_BYTES)
        let length = 0
        for (let count = 1; count > 0 && length < buffer.length; length += count) count = readSync(fd, buffer, length, buffer.length - length, null)
        return buffer.subarray(0, length).toString('utf8')
    } catch {
        return null
    } finally {
        if (fd !== null) closeSync(fd)
    }
}

/** The file's frontmatter fields; null when it is no regular file (it is then not listed at all). */
function frontmatter(path: string): Record<string, string> | null {
    const text = readHead(path)
    if (text === null) return null
    return frontmatterFields(text)
}

/**
 * A skill or command file's head (its first MAX_HEAD_BYTES) read into fields: the frontmatter's, and the body's
 * first line under BODY_LINE. Exported for a remote host's files, which arrive as text (RemoteCommands).
 */
export function frontmatterFields(text: string): Record<string, string> {
    const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
    const fields: Record<string, string> = {}
    // No `description:`: the body's first non-empty line says what it is, as Claude Code shows it
    // (ovis server/skills/walk.ts:127-145 description(), MIT). Read off the head only.
    const body = (match ? text.slice(match[0].length).replace(/^[^\n]*\n?/, '') : text).split(/\r?\n/).find((line) => line.trim())?.trim()
    if (body) fields[BODY_LINE] = body
    if (!match) return fields
    let key: string | null = null
    const blocks = new Set<string>()
    for (const line of match[1].split(/\r?\n/)) {
        const pair = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
        if (pair) {
            key = pair[1]
            // `>-`, `|2`: the text is on the lines below, folded or as written; the sign is not part of it
            fields[key] = pair[2].replace(/^[>|][-+\d]*(?=\s|$)/, '').trim()
            if (fields[key] !== pair[2].trim()) blocks.add(key)
        } else if (key && /^\s+\S/.test(line)) {
            fields[key] = `${fields[key]} ${line.trim()}`.trim()
        }
    }
    for (const [name, value] of Object.entries(fields)) {
        if (name !== BODY_LINE && !blocks.has(name)) fields[name] = value.replace(/^(["'])([\s\S]*)\1$/, '$2').trim()
    }
    return fields
}

/** Key the body's first line is kept under (no frontmatter field has this name). */
const BODY_LINE = '\0body'

const isOff = (value: string | undefined): boolean => value !== undefined && ['false', 'no', 'off', '0'].includes(value.trim().toLowerCase())

/** Whether a person may run it from the `/` menu (`user-invocable: false` is a skill only the agent calls). */
export const isUserInvocable = (fields: Record<string, string>): boolean => !isOff(fields['user-invocable'])

/** What the menu says it does: the frontmatter's description, else the body's first line (Claude's rule). */
export const descriptionOf = (fields: Record<string, string>): string => fields.description || fields[BODY_LINE] || ''

interface Budget {
    folders: number
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory()
    } catch {
        return false
    }
}

function isPlainFile(path: string): boolean {
    try {
        return lstatSync(path).isFile()
    } catch {
        return false
    }
}

/** `<root>/<name>/SKILL.md` (Claude: one level; Codex: down to `depth`). */
function skillsIn(root: string, budget: Budget, depth = 1, codex = false): { name: string; description: string }[] {
    const found: { name: string; description: string }[] = []
    const visit = (directory: string, level: number): void => {
        if (budget.folders <= 0 || !isDirectory(directory)) return
        budget.folders -= 1
        const file = join(directory, 'SKILL.md')
        // Codex follows a linked skill folder but not a SKILL.md that is itself a link (ovis skills/codex.ts:80-81)
        if (level > 0 && (codex ? isPlainFile(file) : existsSync(file))) {
            const fields = frontmatter(file)
            // Codex lists a skill only with a frontmatter description, the body is no stand-in (ovis skills/codex.ts:82-85)
            const description = codex ? fields?.description ?? '' : fields?.description || fields?.[BODY_LINE] || ''
            if (fields && !isOff(fields['user-invocable'])) found.push({ name: fields.name || basename(directory), description })
            // A skill folder holds its scripts/references, not more skills — walking them spent the folder budget, so a
            // 300-skill ~/.codex/skills listed only about half (new-worktree, park-finding missing)
            return
        }
        if (level >= depth) return
        let entries: string[]
        try {
            entries = readdirSync(directory)
        } catch {
            return
        }
        for (const entry of entries) if (!entry.startsWith('.') && entry.toLowerCase() !== 'synced') visit(join(directory, entry), level + 1)
    }
    visit(root, 0)
    return found
}

/**
 * agy's skills in `<root>/<name>/SKILL.md` (one level), as its menu shows them (1.5.25, 2026-12-06): named by the
 * frontmatter `name` (the folder otherwise), `disable-slash-command: true` hidden, `user-invocable: false` shown all
 * the same, no stand-in description from the body.
 */
function agySkillsIn(root: string, budget: Budget): { name: string; description: string }[] {
    const found: { name: string; description: string }[] = []
    if (budget.folders <= 0 || !isDirectory(root)) return found
    budget.folders -= 1
    let entries: string[]
    try {
        entries = readdirSync(root)
    } catch {
        return found
    }
    for (const entry of entries) {
        if (budget.folders <= 0) break
        if (entry.startsWith('.')) continue
        const directory = join(root, entry)
        if (!isDirectory(directory)) continue
        budget.folders -= 1
        const fields = frontmatter(join(directory, 'SKILL.md'))
        if (!fields || fields['disable-slash-command']?.trim().toLowerCase() === 'true') continue
        found.push({ name: fields.name || entry, description: fields.description ?? '' })
    }
    return found
}

const builtin = (name: string, description: string, always: ReadonlySet<string>, bare: ReadonlySet<string>): ChatCommand => ({
    name,
    description,
    source: 'builtin',
    ...(always.has(name) ? { terminal: 'always' as const } : bare.has(name) ? { terminal: 'bare' as const } : {})
})

/** What an agent offers in any folder: read off no disk. */
export function builtinCommands(agent: CommandAgent): ChatCommand[] {
    if (agent === 'opencode') return openCodeBuiltins()
    if (agent === 'agy') return AGY_BUILTINS.map(([name, description]) => builtin(name, description, AGY_TERMINAL, AGY_TERMINAL_BARE))
    if (agent === 'claude') return CLAUDE_REFERENCE.map((name) => builtin(name, CLAUDE_DESCRIPTIONS[name] ?? `Run /${name}`, CLAUDE_TERMINAL, CLAUDE_TERMINAL_BARE))
    return CODEX_BUILTINS.map((name) => builtin(name, CODEX_DESCRIPTIONS[name] ?? `Run /${name}`, CODEX_TERMINAL, CODEX_TERMINAL_BARE))
}

/** agy's `/` menu: its built-ins, then the project's, ~/.gemini/config's, ~/.agents' and its own bundled skills. */
function agyCommands({ home, agyHome }: CommandPlaces, ancestors: string[]): ChatCommand[] {
    const budget: Budget = { folders: AGY_MAX_FOLDERS }
    const all = builtinCommands('agy')
    // a project skill shadows a global one of the same name (measured); ~/.gemini wins over ~/.agents (agy's changelog)
    for (const directory of ancestors) {
        for (const prefix of AGY_PROJECT_ROOTS) {
            for (const skill of agySkillsIn(join(directory, prefix, 'skills'), budget)) all.push({ ...skill, source: 'project' })
        }
    }
    for (const root of [join(home, '.gemini', 'config', 'skills'), join(home, '.agents', 'skills')]) {
        for (const skill of agySkillsIn(root, budget)) all.push({ ...skill, source: 'skill' })
    }
    if (agyHome) {
        for (const skill of agySkillsIn(join(agyHome, 'builtin', 'skills'), budget)) {
            if (AGY_BUNDLED_ON_MENU.has(skill.name)) all.push({ ...skill, source: 'skill' })
        }
    }
    return all
}

/** Command files: `<root>/a/b.md` is `/a:b` in Claude and `/a/b` in OpenCode. */
function commandsIn(root: string, budget: Budget, separator = ':'): { name: string; description: string }[] {
    const found: { name: string; description: string }[] = []
    const visit = (directory: string, prefix: string[]): void => {
        if (budget.folders <= 0 || !isDirectory(directory)) return
        budget.folders -= 1
        let entries: string[]
        try {
            entries = readdirSync(directory)
        } catch {
            return
        }
        for (const entry of entries) {
            if (entry.startsWith('.')) continue
            const path = join(directory, entry)
            if (entry.endsWith('.md') && !isDirectory(path)) {
                const fields = frontmatter(path)
                if (fields && !isOff(fields['user-invocable'])) found.push({ name: [...prefix, entry.slice(0, -3)].join(separator), description: fields.description || fields[BODY_LINE] || '' })
            } else if (prefix.length < 3) {
                visit(path, [...prefix, entry])
            }
        }
    }
    visit(root, [])
    return found
}

/** The folder and its parents up to the repository root (the folder holding `.git`), nearest first; the folder alone outside one. */
function ancestorsToRepoRoot(cwd: string, home: string): string[] {
    const chain: string[] = []
    let current = cwd
    for (let i = 0; i < 20; i++) {
        chain.push(current)
        if (existsSync(join(current, '.git'))) return chain
        const parent = dirname(current)
        if (parent === current || current === home) break
        current = parent
    }
    return [cwd]
}

function readJson(path: string): Record<string, unknown> | null {
    try {
        const value = JSON.parse(readFileSync(path, 'utf8')) as unknown
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
    } catch {
        return null
    }
}

/** Skills and commands of the Claude plugins switched on in settings.json, as `/<plugin>:<name>`. */
function claudePluginCommands(config: string, budget: Budget): ChatCommand[] {
    const enabled = (readJson(join(config, 'settings.json'))?.enabledPlugins ?? {}) as Record<string, unknown>
    const installed = (readJson(join(config, 'plugins', 'installed_plugins.json'))?.plugins ?? {}) as Record<string, Array<{ installPath?: unknown }>>
    const result: ChatCommand[] = []
    for (const [id, on] of Object.entries(enabled)) {
        if (on !== true) continue
        const installPath = installed[id]?.[0]?.installPath
        if (typeof installPath !== 'string') continue
        const plugin = id.split('@')[0]
        for (const skill of skillsIn(join(installPath, 'skills'), budget)) result.push({ name: `${plugin}:${skill.name}`, description: skill.description, source: 'skill' })
        for (const command of commandsIn(join(installPath, 'commands'), budget)) result.push({ name: `${plugin}:${command.name}`, description: command.description, source: 'command' })
    }
    return result
}

export interface ChatCommandDirs {
    home: string
    claudeConfigDir: () => string
    codexHome: () => string
    /** Antigravity CLI's data folder (`~/.gemini/antigravity-cli`) — its bundled skills; none listed without it */
    agyHome?: () => string
    xdgConfigHome?: string
}

export interface CommandPlaces {
    agent: CommandAgent
    cwd: string | undefined
    home: string
    /** Claude's configuration folder */
    config: string
    codexHome: string
    agyHome?: string
    xdgConfigHome?: string
}

/**
 * The `/` commands (and Codex `$` skills) an agent offers in a folder: its built-ins, then personal
 * and project skills and command files. `terminal` marks the ones whose screen only the terminal can
 * show — the chat switches to the terminal after sending one.
 */
export function listChatCommands(asked: CommandPlaces): ChatCommand[] {
    const { agent, cwd, home, config, codexHome, xdgConfigHome } = asked
    const budget: Budget = { folders: MAX_FOLDERS }
    const ancestors = cwd ? ancestorsToRepoRoot(cwd, home) : []
    const all: ChatCommand[] = []
    if (agent === 'opencode') {
        const configRoot = join(xdgConfigHome || join(home, '.config'), 'opencode')
        // A command file can replace a built-in. Skills keep a separate @ name even when both match.
        const personal = [configRoot, join(home, '.opencode')]
        for (const root of new Set([...ancestors.map(path => join(path, '.opencode')), ...personal])) {
            for (const dir of ['command', 'commands']) {
                for (const command of commandsIn(join(root, dir), budget, '/')) {
                    if (/^[^\s\x00-\x1f\x7f]{1,100}$/.test(command.name)) all.push({ ...command, source: personal.includes(root) ? 'command' : 'project' })
                }
            }
        }
        all.push(...openCodeBuiltins())
        // /skills in 2.5.1 lists both native and compatibility folders. A skill
        // is mentioned with @ even though the composer's picker opens on /.
        const add = (root: string, source: 'project' | 'skill') => {
            for (const skill of skillsIn(join(root, 'skills'), budget)) {
                if (/^[^\s\x00-\x1f\x7f]{1,100}$/.test(skill.name)) all.push({ ...skill, source, trigger: '@' })
            }
        }
        for (const directory of ancestors) {
            for (const folder of ['.opencode', '.agents', '.claude']) add(join(directory, folder), 'project')
        }
        add(configRoot, 'skill')
        for (const folder of ['.opencode', '.agents', '.claude']) add(join(home, folder), 'skill')
    } else if (agent === 'agy') {
        all.push(...agyCommands(asked, ancestors))
    } else if (agent === 'claude') {
        for (const skill of skillsIn(join(config, 'skills'), budget)) all.push({ name: skill.name, description: skill.description, source: 'skill' })
        for (const directory of ancestors) {
            for (const skill of skillsIn(join(directory, '.claude', 'skills'), budget)) all.push({ name: skill.name, description: skill.description, source: 'project' })
        }
        for (const command of commandsIn(join(config, 'commands'), budget)) all.push({ name: command.name, description: command.description, source: 'command' })
        for (const directory of ancestors) {
            for (const command of commandsIn(join(directory, '.claude', 'commands'), budget)) all.push({ name: command.name, description: command.description, source: 'project' })
        }
        all.push(...claudePluginCommands(config, budget))
        all.push(...builtinCommands('claude'))
    } else {
        all.push(...builtinCommands('codex'))
        // Codex runs a skill by `$name` (ovis guide.md:313). The roots and their order are ovis
        // server/skills/codex.ts:207-213: each project folder's .agents then .codex, ~/.agents, CODEX_HOME,
        // then the bundled .system folder (a dot folder, so the CODEX_HOME walk skips it — loaded on its own)
        const roots = [
            ...ancestors.flatMap((directory) => [join(directory, '.agents', 'skills'), join(directory, '.codex', 'skills')]),
            join(home, '.agents', 'skills'),
            join(codexHome, 'skills'),
            join(codexHome, 'skills', '.system')
        ]
        for (const root of roots) {
            for (const skill of skillsIn(root, budget, 6, true)) {
                if (skill.description) all.push({ name: skill.name, description: skill.description, source: 'skill', trigger: '$' })
            }
        }
    }
    // the first of a name wins: Claude's skills come before its built-ins (a skill hides a built-in of its name),
    // agy's built-ins before its skills (a built-in hides the skill)
    const seen = new Set<string>()
    const commands = all.filter((command) => {
        const key = `${command.trigger ?? '/'}${command.name}`
        if (seen.has(key)) return false
        seen.add(key)
        return true
    })
    if (agent === 'claude') {
        const usage = claudeSkillUsage({ home, claudeConfigDir: () => config })
        for (const command of commands) {
            const uses = usage[command.name]
            if (uses) command.uses = uses
        }
    }
    return commands
}

type CommandLister<List> = (agent: CommandAgent, cwd: string | undefined, claudeHome?: string) => List

/**
 * One list per agent and folder for CACHE_MS. `read`: how it is made — in the app, that is a helper's work (FolderReads).
 * A list that says something is missing is shared only by who asks while it is made.
 */
export function createChatCommandLister(dirs: ChatCommandDirs): CommandLister<ChatCommand[]>
export function createChatCommandLister(dirs: ChatCommandDirs, read: (asked: CommandPlaces) => Promise<ChatCommand[]>): CommandLister<Promise<ChatCommand[]>>
export function createChatCommandLister(dirs: ChatCommandDirs, read: (asked: CommandPlaces) => ChatCommand[] | Promise<ChatCommand[]> = listChatCommands): CommandLister<ChatCommand[] | Promise<ChatCommand[]>> {
    const cache = new Map<string, { at: number; commands: ChatCommand[] | Promise<ChatCommand[]> }>()
    return (agent, cwd, claudeHome) => {
        const config = claudeHome ?? dirs.claudeConfigDir()
        const key = `${agent}\0${cwd ?? ''}\0${config}`
        const hit = cache.get(key)
        if (hit && Date.now() - hit.at < CACHE_MS) return hit.commands
        const commands = read({ agent, cwd, home: dirs.home, config, codexHome: dirs.codexHome(), agyHome: dirs.agyHome?.(), xdgConfigHome: dirs.xdgConfigHome })
        const made = { at: Date.now(), commands }
        cache.set(key, made)
        if (commands instanceof Promise) {
            const forget = (): void => void (cache.get(key) === made && cache.delete(key))
            commands.then((list) => list.some(({ source }) => source === 'notice') && forget(), forget)
        }
        return commands
    }
}

/** Bigger than this, the config file is not read for an order (it is about 0.6MB on a busy Mac). */
const MAX_CLAUDE_CONFIG_BYTES = 16 * 1024 * 1024

/**
 * How often Claude ran each skill, from its own `skillUsage` (`usageCount`) — what orders Claude's own
 * `/` menu. The chat counted only what was picked in it, so skills run in the terminal never rose
 * (d50fe2b7). The file is `~/.claude.json`, or `.claude.json` in CLAUDE_CONFIG_DIR when that is set.
 * {} when it cannot be read.
 */
export function claudeSkillUsage(dirs: Pick<ChatCommandDirs, 'home' | 'claudeConfigDir'>): Record<string, number> {
    const config = dirs.claudeConfigDir()
    const file = config === join(dirs.home, '.claude') ? join(dirs.home, '.claude.json') : join(config, '.claude.json')
    try {
        if (statSync(file).size > MAX_CLAUDE_CONFIG_BYTES) return {}
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { skillUsage?: unknown }
        const usage = parsed.skillUsage
        if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return {}
        const counts: Record<string, number> = {}
        for (const [name, entry] of Object.entries(usage as Record<string, unknown>)) {
            const count = (entry as { usageCount?: unknown } | null)?.usageCount
            if (typeof count === 'number' && Number.isFinite(count) && count > 0) counts[name] = count
        }
        return counts
    } catch {
        return {}
    }
}
