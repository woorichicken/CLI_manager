import type { ChatCommand } from '../shared/conversation'

export const EMPTY_SHELL_MESSAGE = 'Type a command after !'

export const OPENCODE_WINDOW_OPEN = 'OpenCode shows a window over its input. Nothing was typed. Close the window in the terminal (Esc), then send again.'

export function emptyOpenCodeShell(text: string): boolean {
    return text.startsWith('!') && !text.slice(1).trim()
}

/** OpenCode 2.5.1 slash commands, including the conditional actions redo, restart, find and highlights. */
const descriptions: Record<string, string> = {
    agents: 'Switch agent',
    automation: 'create an automation, or list, pause, resume and delete this project\'s automations',
    btw: 'One-shot answer from the session\'s context without adding to the conversation',
    cd: 'Change working directory',
    clear: 'Clear session',
    compact: 'Compact session',
    connect: 'Connect an integration',
    copy: 'Copy last assistant message',
    debug: 'View debug info',
    diff: 'Open diff viewer',
    editor: 'Open editor',
    exit: 'Exit the app',
    export: 'Export session transcript',
    find: 'Find in session',
    fork: 'Fork session',
    goal: 'keep working until an objective is met [pause|resume|clear]',
    help: 'Help',
    highlights: 'Show release highlights',
    init: 'guided AGENTS.md setup',
    mcps: 'MCP servers',
    models: 'Switch model',
    new: 'New session',
    open: 'Open session or project',
    pair: 'Pair device',
    plugins: 'Plugins',
    redo: 'Redo',
    reload: 'Reload configuration',
    rename: 'Rename session',
    restart: 'Restart service',
    review: 'review changes [commit|branch|pr], defaults to uncommitted',
    sessions: 'Switch session',
    settings: 'Open settings',
    skills: 'Skills',
    stats: 'Usage statistics',
    status: 'View status',
    terminal: 'New terminal',
    themes: 'Switch theme',
    timeline: 'Jump to message',
    undo: 'Undo previous message',
    update: 'Update OpenCode',
    usage: 'View usage',
    variants: 'Switch model variant',
    worktrees: 'Manage workspaces'
}

const panels = new Set([
    'agents', 'btw', 'cd', 'connect', 'debug', 'diff', 'editor', 'export', 'find', 'help', 'highlights', 'mcps', 'models', 'open', 'pair',
    'plugins', 'rename', 'sessions', 'settings', 'skills', 'stats', 'status', 'themes', 'timeline', 'usage', 'variants', 'worktrees'
])

export function openCodeBuiltins(): ChatCommand[] {
    return Object.entries(descriptions).map(([name, description]) => ({
        name, description, source: 'builtin',
        ...(panels.has(name) ? { terminal: 'always' as const } : {})
    }))
}
