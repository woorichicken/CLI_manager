/**
 * Plugins (decision 0016): a folder with `climanager-plugin.json`, an optional server process beside the app, an
 * optional panel drawn in an isolated frame, and an optional group in the Chat `@` menu.
 *
 * Shared between main and the renderer: the shapes, the scheme's name, and the bridge's message names.
 */

export const PLUGIN_MANIFEST_FILE = 'climanager-plugin.json'

export const PLUGIN_SCHEME = 'climanager-plugin'
export const PLUGIN_HOST = 'plugin'
export const PLUGIN_ORIGIN = `${PLUGIN_SCHEME}://${PLUGIN_HOST}`

/** The panel frame's flags: a report's (0013) — never `allow-same-origin`. */
export const PLUGIN_PANEL_SANDBOX = 'allow-scripts allow-forms allow-modals'

/** Bridge messages: the frame asks (`call`), the window answers (`result`), and panel errors go to the log (`log`). Anything else is ignored. */
export const PLUGIN_CALL_MESSAGE = 'clim-plugin-call'
export const PLUGIN_RESULT_MESSAGE = 'clim-plugin-result'
export const PLUGIN_LOG_MESSAGE = 'clim-plugin-log'
export const PLUGIN_FEEDBACK_MESSAGE = 'clim-plugin-feedback'

/** Kept log lines per plugin and max characters per line (shared by PluginServer and panel errors). */
export const PLUGIN_LOG_LINES = 200
export const PLUGIN_LOG_LINE_MAX = 500
/** Max raw panel log text accepted before stripping URLs or forwarding over IPC (guards against huge raw postMessage payloads). */
export const PLUGIN_PANEL_LOG_INPUT_MAX = 1_000

/** The GitHub field's refusal — the install's and the field's preview line say the same thing. */
export const PLUGIN_GITHUB_SPEC_HINT = 'Paste a github.com link, or write owner/repo or owner/repo@commit'

/** How long the `@` menu waits for one plugin's answer before it is skipped for that keystroke. */
export const PLUGIN_MENTION_TIMEOUT_MS = 1_500
/** A panel's call to its server. */
export const PLUGIN_CALL_TIMEOUT_MS = 15_000
/** Restarts kept in one window before the plugin is turned off. */
export const PLUGIN_RESTARTS_PER_WINDOW = 3
export const PLUGIN_RESTART_WINDOW_MS = 60_000

/** `@` menu rows from one plugin, and the inserted text's cap (one line). */
export const PLUGIN_MENTIONS_MAX = 8
export const PLUGIN_MENTION_TEXT_MAX = 300

export const PLUGIN_MENTION_DEFAULT_TRIGGER = '@'

/**
 * Characters a plugin may open its own Chat menu with (`"mentions": { "trigger": "&" }`). Each one is free in every agent
 * the Chat drives, at the start of a message and after a space. Measured 2026-12-19: Claude Code 2.1.353 (docs
 * «Quick commands»: `/` `!` `@` `:` `?`), Codex 0.178.0 (`/` `@` `$` `!` `?`), agy 1.6.1 (`/` `@` `!` `?`).
 */
export const PLUGIN_MENTION_TRIGGERS = ['&', '%', '+', '=', '^', ';', '|'] as const

/** Why a character cannot open a plugin's menu: what the app or an agent already does with it. */
export const PLUGIN_MENTION_TAKEN: Readonly<Record<string, string>> = {
    '/': 'commands and skills in Claude Code, Codex and agy',
    '!': 'shell mode in Claude Code, Codex and agy',
    '?': 'the shortcut help in Claude Code, Codex and agy',
    $: 'Codex skills',
    ':': 'emoji shortcodes in Claude Code',
    '#': 'pull request numbers and Markdown headings',
    '~': 'home folder paths',
    '.': 'relative paths',
    '-': 'list items and command options',
    '*': 'Markdown lists and emphasis',
    '>': 'Markdown quotes',
    '`': 'code',
    '"': 'quotes',
    "'": 'quotes',
    '\\': 'escapes'
}

/** The manifest's error for a `mentions.trigger` that cannot be used, or null when it can. `@` is the app's own menu. */
export function pluginMentionTriggerError(value: unknown): string | null {
    const allowed = `Use one of ${PLUGIN_MENTION_TRIGGERS.join(' ')}, or leave "trigger" out for the @ menu`
    if (typeof value !== 'string' || [...value].length !== 1) return `"mentions.trigger" must be one character. ${allowed}`
    if (value === PLUGIN_MENTION_DEFAULT_TRIGGER || (PLUGIN_MENTION_TRIGGERS as readonly string[]).includes(value)) return null
    const taken = PLUGIN_MENTION_TAKEN[value]
    return taken ? `"mentions.trigger" "${value}" is taken: ${taken}. ${allowed}` : `"mentions.trigger" "${value}" is not one the app opens a menu for. ${allowed}`
}

export interface PluginManifest {
    id: string
    name: string
    version: string
    description: string
    /** a range of app versions (`>=1.40.0`, `^1.40.0`, `1.40.0`); absent: any */
    requiresApp: string | null
    /** relative path of the server's entry (`.js` `.mjs` `.cjs` `.ts`), or null for a plugin without one */
    server: string | null
    /** relative path of the panel's page and its title, or null */
    panel: { title: string; entry: string } | null
    /** a group in the Chat menu its `trigger` opens (`@` when the manifest names none), answered by the server's `mentions.search` */
    mentions: { title: string; trigger: string } | null
    usage?: { title: string }
    /** origins the plugin says its data goes to (shown before install; the panel's `connect-src`) */
    network: string[]
    feedback: boolean | null
}

export type PluginSource =
    | { kind: 'folder'; path: string }
    | { kind: 'github'; repo: string; commit: string; subdir?: string; tree?: string }

export function pluginSourceLabel(source: PluginSource): string {
    if (source.kind === 'folder') return source.path
    const folder = source.subdir ? '/tree/' + source.commit.slice(0, 12) + '/' + source.subdir : ''
    return 'github.com/' + source.repo + (folder || ' @ ' + source.commit.slice(0, 12))
}

/** Kept in the store, one per installed plugin, in install order. */
export interface PluginRecord {
    id: string
    source: PluginSource
    /** where its files are: the folder itself, or the app's copy of the commit */
    dir: string
    enabled: boolean
    installedAt: number
}

export type PluginState =
    /** global switch or its own switch off */
    | 'off'
    | 'running'
    /** no server in the manifest: nothing to run, the panel still opens */
    | 'ready'
    /** exited more often than the restart budget allows; turned off */
    | 'crashed'
    /** `requires.climanager` is not met */
    | 'incompatible'
    /** the manifest is missing or unreadable now */
    | 'broken'

export interface PluginStatus {
    id: string
    name: string
    version: string
    description: string
    source: PluginSource
    enabled: boolean
    state: PluginState
    /** why it is crashed, incompatible or broken */
    reason: string | null
    /** the last lines the server printed (stderr, non-JSON stdout) and panel errors (`[panel]`) */
    log: string[]
    panel: { title: string } | null
    mentions: { title: string; trigger: string } | null
    network: string[]
    feedback: { enabled: boolean; open: number }
}

export interface PluginsOverview {
    hasGroup?: boolean
    enabled: boolean
    plugins: PluginStatus[]
}

/**
 * The plugins whose panel can be shown now: the global switch on, a panel in the manifest, running or ready. A tab or
 * a split pane of any other plugin (turned off, removed, crashed, the global switch off) closes — one rule for both
 * (report 6e3257ff: the split pane used to stay, and opening it again made a second).
 */
export function pluginsWithPanel(overview: PluginsOverview): Set<string> {
    if (!overview.enabled) return new Set()
    return new Set(overview.plugins.filter((plugin) => plugin.panel && (plugin.state === 'running' || plugin.state === 'ready')).map((plugin) => plugin.id))
}

/**
 * Of the plugins whose own split pane pressed Restart and saw it fail (`held`), the ones that are still just failed:
 * broken or incompatible. Their pane stays to show «Restart failed: <reason>» (fb-1201 r3) instead of closing on it.
 * Turned off, removed, crashed or the global switch off is not a failed restart — those close as before.
 */
export function pluginsKeptAfterFailedRestart(overview: PluginsOverview, held: ReadonlySet<string>): Set<string> {
    if (!overview.enabled || held.size === 0) return new Set()
    return new Set(overview.plugins.filter((plugin) => held.has(plugin.id) && (plugin.state === 'broken' || plugin.state === 'incompatible')).map((plugin) => plugin.id))
}

export function pluginFeedbackEnabled(source: PluginSource, manifest: Pick<PluginManifest, 'feedback'> | null): boolean {
    if (manifest?.feedback === true || manifest?.feedback === false) return manifest.feedback
    return source.kind === 'folder'
}

export type PluginFeedbackStatus = 'open' | 'working' | 'done'

export const PLUGIN_FEEDBACK_TEXT_MAX = 1_000
export const PLUGIN_FEEDBACK_NOTE_MAX = 1_000
export const PLUGIN_FEEDBACK_SELECTOR_MAX = 300
export const PLUGIN_FEEDBACK_TARGET_TEXT_MAX = 200
export const PLUGIN_FEEDBACK_LOG_LINES = 20
export const PLUGIN_FEEDBACK_MAX = 200
export const PLUGIN_FEEDBACK_ID = /^fb-[a-z0-9]{6,32}$/

export interface PluginFeedbackTarget {
    selector: string
    text: string
}

export interface PluginFeedbackItem {
    id: string
    pluginId: string
    status: PluginFeedbackStatus
    text: string
    target: PluginFeedbackTarget
    capture: boolean
    log: string[]
    version: { version: string; source: PluginSource }
    createdAt: number
    updatedAt: number
    working: { by: string; at: number } | null
    done: { by: string; note: string; at: number } | null
}

export interface PluginFeedbackList {
    name: string
    enabled: boolean
    items: PluginFeedbackItem[]
}

export interface PluginFeedbackSaveInput {
    text: string
    target: PluginFeedbackTarget
    capture: string | null
}

export type PluginFeedbackResult = { status: 'ok'; item: PluginFeedbackItem } | { status: 'refused'; message: string }

export interface PluginMentionItem {
    id: string
    label: string
    detail: string | null
    /** what picking it puts in the message box: one line */
    text: string
}

export interface PluginMentionGroup {
    pluginId: string
    title: string
    items: PluginMentionItem[]
}

export interface PluginInstallFile {
    path: string
    size: number
}

/** What the person sees before a plugin is kept: approve with the token, or cancel it. */
export interface PluginInstallPreview {
    otherMacs?: boolean
    token: string
    kind: 'install' | 'update'
    manifest: PluginManifest
    source: PluginSource
    files: PluginInstallFile[]
    totalBytes: number
    /** on an update from GitHub: the commit kept now, and the diff to the new one (cut when long) */
    previousCommit: string | null
    diff: string | null
    diffTruncated: boolean
    /** what to read before approving: the network list, a server process, a folder used in place */
    warnings: string[]
}

export type PluginPreviewResult =
    | { status: 'ok'; preview: PluginInstallPreview }
    | { status: 'up_to_date'; commit: string }
    | { status: 'refused'; message: string }

export interface PluginInstallMac {
    id: string
    name: string
    local?: true
    eligible: boolean
    message: string
    enable?: 'ask' | 'there'
}

export interface PluginInstallChoice {
    id: string
    turnOn: boolean
}

export interface PluginInstallOutcome {
    id: string
    name: string
    message: string
    check?: boolean
}

export interface PluginInstallProgress {
    token: string
    results: PluginInstallOutcome[]
}

export type PluginApprovalResult = { status: 'ok'; results?: PluginInstallOutcome[] } | { status: 'refused'; message: string; restart?: true }

export type PluginActionResult = { status: 'ok' } | { status: 'refused'; message: string }

/** An agent's install request: the person's approval dialog is open (`ok`), or why it is not. */
export type PluginInstallRequestResult =
    | { status: 'ok'; preview: PluginInstallPreview }
    | { status: 'refused'; message: string }
    | { status: 'no_window'; message: string }

export type PluginPanelOpenResult = { status: 'ok'; url: string; title: string } | { status: 'refused'; message: string }

export type PluginCallResult = { ok: true; result: unknown } | { ok: false; error: string }

/**
 * Browse (decision 0019): public repositories with this GitHub topic, found by GitHub's own search — nobody reviews
 * them. A row's Install hands `repo` to the GitHub install that already exists.
 */
export const PLUGIN_BROWSE_TOPIC = 'climanager-plugin'
export const PLUGIN_BROWSE_QUERY_MAX = 100

export type PluginBrowseSort = 'stars' | 'updated'

export interface PluginBrowseItem {
    /** `owner/name`, as GitHub spells it */
    repo: string
    owner: string
    name: string
    /** the author's words, shown as text — never HTML */
    description: string | null
    stars: number
    /** ISO time of the last push, or null */
    pushedAt: string | null
    archived: boolean
}

export type PluginBrowseResult =
    | { status: 'ok'; total: number; items: PluginBrowseItem[]; incomplete: boolean }
    | { status: 'error'; reason: 'rate_limited' | 'offline' | 'refused' | 'bad_response' | 'off'; message: string }

/** The installed GitHub repositories, lower-cased — a Browse row says Installed when its repository is one of them. */
export function installedGithubRepos(plugins: ReadonlyArray<{ source: PluginSource }>): Set<string> {
    const repos = new Set<string>()
    for (const plugin of plugins) if (plugin.source.kind === 'github' && !plugin.source.subdir) repos.add(plugin.source.repo.toLowerCase())
    return repos
}
