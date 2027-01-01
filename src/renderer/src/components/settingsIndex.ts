/**
 * What the Settings search finds (74c893e6 — «like Apple's System Settings»): one row per setting, in the tab
 * that draws it, with its title exactly as that tab draws it (the search scrolls to that text) and a few more
 * words a person might type. T208 opens every tab and checks each title is on screen — so a renamed setting
 * fails a test instead of drifting out of the search. Only settings that are always drawn are listed (a row
 * that shows only while another switch is on would not be found to scroll to).
 */

import { SHORTCUT_GROUP_NAMES, SHORTCUT_LABELS, type ShortcutAction } from '../../../shared/types'
import { WHATS_NEW_ITEMS } from './WhatsNew/whatsNewItems'

export type SettingsCategory =
    | 'general'
    | 'sidebar'
    | 'editor'
    | 'terminal'
    | 'chat'
    | 'keyboard'
    | 'agents'
    | 'bots'
    | 'hooks'
    | 'phone'
    | 'port-monitoring'
    | 'templates'
    | 'git'
    | 'github'
    | 'loop'
    | 'plugins'
    | 'remote-hosts'
    | 'developer'
    | 'guide'

export interface SettingsEntry {
    category: SettingsCategory
    /** the setting's own title, as the tab draws it */
    title: string
    /** more words to find it by */
    keywords?: string
    /** a shortcut's row of the Keyboard tab: the search lists it under «Shortcuts», with its keys, not as a setting */
    action?: ShortcutAction
}

const SETTINGS_ROWS: SettingsEntry[] = [
    { category: 'general', title: 'Appearance', keywords: 'theme light dark colour color' },
    { category: 'general', title: 'Memo paper', keywords: 'memo memos note notes yellow dark colour color' },
    { category: 'general', title: 'Feedback Mode', keywords: 'feedback report widget bug' },
    { category: 'general', title: 'App Log', keywords: 'log logs error errors bug crash diagnostics debug folder' },
    { category: 'general', title: 'Show Intro and Setup', keywords: 'onboarding welcome intro film video setup wizard tutorial getting started' },
    { category: 'general', title: 'Keep a Resource History', keywords: 'resources cpu ram disk monitor record usage' },
    { category: 'general', title: 'Status Command', keywords: 'status queues queue command monitor' },
    { category: 'keyboard', title: 'Keyboard Shortcuts', keywords: 'shortcut shortcuts key keys binding bindings hotkey' },
    { category: 'sidebar', title: 'Sidebar Font Size', keywords: 'font size text' },
    { category: 'sidebar', title: 'Show Session Count', keywords: 'count number' },
    { category: 'sidebar', title: 'Show Worktrees', keywords: 'worktree git branch' },
    { category: 'sidebar', title: 'Show Home Workspace', keywords: 'home folder directory' },
    { category: 'sidebar', title: 'Show Bots', keywords: 'bot bots section sidebar hidden remove show' },
    { category: 'sidebar', title: 'Show bots that are asleep', keywords: 'bot bots asleep sleeping sleep awake moon' },
    { category: 'sidebar', title: 'Show Playground', keywords: 'playground' },
    { category: 'sidebar', title: 'Show Session Tabs', keywords: 'tabs tab row' },
    { category: 'sidebar', title: 'Open Sessions as Preview Tabs', keywords: 'preview italic tab' },
    { category: 'sidebar', title: 'Undo After Ending a Session', keywords: 'undo restore end close delete session back' },
    { category: 'sidebar', title: 'Show Session Tree', keywords: 'tree layout parent child' },
    { category: 'sidebar', title: 'Header buttons', keywords: 'header toolbar icons related map checklist checklists loop monitor search diff source control git terminal chat hide plugin plugins' },
    { category: 'sidebar', title: 'Show Session Status', keywords: 'status dot working waiting question error failed' },
    { category: 'sidebar', title: 'Mark finished sessions you have not seen', keywords: 'status done finished unseen green dot' },
    { category: 'sidebar', title: 'Status summary', keywords: 'status counts waiting error done filter' },
    { category: 'sidebar', title: 'Summarize collapsed branches', keywords: 'status tree folded collapsed branch lead waiting' },
    { category: 'editor', title: 'Default Editor', keywords: 'editor vscode cursor code open ide' },
    { category: 'terminal', title: 'Terminal Configuration', keywords: 'font shell scrollback cursor' },
    { category: 'terminal', title: 'Show Preview on Hover', keywords: 'preview hover' },
    { category: 'terminal', title: 'File Links in Terminal', keywords: 'file link links path click' },
    { category: 'terminal', title: 'App Links in Terminal', keywords: 'app link links scheme url obsidian' },
    { category: 'terminal', title: 'Keep Sessions Across Restarts', keywords: 'daemon update restart keep sessions alive background process persist' },
    { category: 'chat', title: 'Chat view', keywords: 'chat' },
    { category: 'chat', title: 'Open new sessions in', keywords: 'default view new session open start terminal gui' },
    { category: 'chat', title: 'Enter sends', keywords: 'enter send return key newline' },
    { category: 'chat', title: 'Collapse work', keywords: 'collapse fold tools work' },
    { category: 'chat', title: 'Show documents in the chat', keywords: 'html report page inline embed draw preview document' },
    { category: 'chat', title: 'Show progress reports', keywords: 'progress interim report commentary codex between steps work narration' },
    { category: 'chat', title: 'Send to a Mac', keywords: 'mac host remote ampersand & symbol trigger session open' },
    { category: 'chat', title: 'Message visibility', keywords: 'messages from other sessions api control autocron dim hide from mine rules contains text hooks notices finished subagent' },
    { category: 'chat', title: 'Keep my last message on top', keywords: 'pin last message top' },
    { category: 'chat', title: 'Open files in the app', keywords: 'file files preview open' },
    { category: 'chat', title: 'Quick replies', keywords: 'quick reply replies chip chips phrase colour color' },
    { category: 'chat', title: 'Quick replies from', keywords: 'quick reply replies share group macs same list another mac' },
    { category: 'chat', title: 'Keep dictation log', keywords: 'dictation voice microphone mic speech log' },
    { category: 'chat', title: 'Also keep audio', keywords: 'dictation audio wav sound' },
    { category: 'chat', title: 'Dictation language', keywords: 'dictation voice microphone mic speech language locale korean english' },
    { category: 'templates', title: 'Terminal Templates', keywords: 'template templates command agent logo' },
    { category: 'agents', title: 'AI Control API', keywords: 'api mcp token port control ai' },
    { category: 'agents', title: 'Agent Skill', keywords: 'skill skills install npx climanager-session claude codex antigravity opencode' },
    { category: 'agents', title: 'Tell the session above when one finishes', keywords: 'finished done notify report parent lead worker message' },
    { category: 'agents', title: 'Claude account on this Mac', keywords: 'claude account login token setup-token keychain oauth mac mini' },
    { category: 'agents', title: 'Bots folder', keywords: 'bot bots folder soul home autocron wake' },
    { category: 'agents', title: 'Official Agent Hooks', keywords: 'hooks integration claude codex' },
    { category: 'agents', title: 'Usage Alerts', keywords: 'usage limit alert alerts rate notification' },
    { category: 'agents', title: 'Session Monitoring', keywords: 'monitoring status badge' },
    { category: 'bots', title: 'Webhooks', keywords: 'bot webhook server port wake github signature secret header tailscale funnel' },
    { category: 'hooks', title: 'Hooks', keywords: 'hook text rules rule guide compaction compact start session add context remind file' },
    { category: 'phone', title: 'Phone', keywords: 'phone mobile tailscale pair device qr remote' },
    { category: 'remote-hosts', title: 'Remote hosts', keywords: 'remote host hosts ssh server machine mac mini linux tmux where connect' },
    { category: 'remote-hosts', title: 'Sessions from other Macs', keywords: 'main server fallback other mac macbook off phone daemon host keep running from other macs' },
    { category: 'remote-hosts', title: 'Tell me when CLI Manager stops on another Mac', keywords: 'notify alert inbox app stopped crashed closed gone other mac down' },
    { category: 'remote-hosts', title: 'My Macs', keywords: 'group mac macs share shared together register add remove member' },
    { category: 'remote-hosts', title: 'Other servers', keywords: 'hosts add host edit turn off disable delete check tmux claude login' },
    { category: 'remote-hosts', title: 'Claude account', keywords: 'claude account token setup-token aswap agent-swap login oauth work personal' },
    { category: 'plugins', title: 'Plugins', keywords: 'plugin plugins extension extensions addon add-on panel github install' },
    { category: 'plugins', title: 'Browse', keywords: 'browse find discover marketplace store directory topic github plugins' },
    { category: 'git', title: 'Git Worktree Settings', keywords: 'worktree branch' },
    { category: 'git', title: 'Worktree Deletion Options', keywords: 'delete remove worktree' },
    { category: 'github', title: 'GitHub Configuration', keywords: 'github gh pull request pr auth' },
    { category: 'port-monitoring', title: 'Port Monitoring', keywords: 'port ports lsof localhost server' },
    { category: 'port-monitoring', title: 'Port Filter', keywords: 'filter' },
    { category: 'port-monitoring', title: 'Ignored Items', keywords: 'ignore ignored' },
    { category: 'port-monitoring', title: 'Action Logs', keywords: 'log logs kill' },
    { category: 'loop', title: 'Loop Detection', keywords: 'loop repeat autocron' },
    { category: 'guide', title: 'Guide', keywords: 'guide help how to use tutorial learn manual features what\'s new show me' },
    { category: 'guide', title: 'Keyboard shortcuts', keywords: 'guide help shortcuts keys' },
    // the Guide draws every What's new row under its own title
    ...WHATS_NEW_ITEMS.map((item): SettingsEntry => ({ category: 'guide', title: item.title, keywords: `guide help ${item.tip}` }))
]

/**
 * Every shortcut is a row of the Keyboard tab (fb-1201 16b8be39 — «each shortcut searchable too»): found by its name,
 * its description and its group, and opened there at its row. Read from the same table the tab draws, so a new
 * shortcut is searchable without touching this file. The search lists them apart, under «Shortcuts» with the keys
 * each has now (r2 — «in Keyboard I can't tell it is a shortcut»).
 */
const SHORTCUT_ROWS: SettingsEntry[] = (Object.entries(SHORTCUT_LABELS) as [ShortcutAction, (typeof SHORTCUT_LABELS)[ShortcutAction]][]).map(([action, info]) => ({
    category: 'keyboard',
    title: info.label,
    keywords: `${info.description} ${SHORTCUT_GROUP_NAMES[info.group]} shortcut shortcuts key keys keyboard`,
    action
}))

export const SETTINGS_INDEX: SettingsEntry[] = [...SETTINGS_ROWS, ...SHORTCUT_ROWS]

/** Lower-case words (letters and digits); a query word matches the start of one of them. */
const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** The entries of `index` that hold every word of `query`, or null when it has none. */
function matching(query: string, index: SettingsEntry[], label: Map<SettingsCategory, string>): SettingsEntry[] | null {
    const wanted = wordsOf(query)
    if (wanted.length === 0) return null
    return index.filter((entry) => {
        const words = wordsOf(`${entry.title} ${entry.keywords ?? ''} ${label.get(entry.category) ?? ''}`)
        return wanted.every((part) => words.some((word) => word.startsWith(part)))
    })
}

/**
 * The tabs with settings that hold every word of `query` (any case, each at the start of a word — «tree» is
 * Show Session Tree, not Worktrees), in `order`, each with its matching settings in the index's order.
 * Shortcuts are not among them (`searchShortcuts`). Empty `query`: null (the plain list).
 */
export function searchSettings(
    query: string,
    order: { id: SettingsCategory; label: string }[],
    index: SettingsEntry[] = SETTINGS_INDEX
): { category: SettingsCategory; matches: SettingsEntry[] }[] | null {
    const hits = matching(query, index.filter((entry) => !entry.action), new Map(order.map((item) => [item.id, item.label])))
    if (!hits) return null
    return order
        .map((item) => ({ category: item.id, matches: hits.filter((entry) => entry.category === item.id) }))
        .filter((group) => group.matches.length > 0)
}

/** The shortcuts that hold every word of `query`, in Keyboard's table order (fb-1201 16b8be39 r2). Empty `query`: null. */
export function searchShortcuts(query: string, index: SettingsEntry[] = SETTINGS_INDEX): SettingsEntry[] | null {
    return matching(query, index.filter((entry) => entry.action), new Map())
}
