import type { UsageProvider } from '../UsageListReader'
import { mkdir, realpath } from 'fs/promises'
import path from 'path'
import type {
    PluginActionResult,
    PluginCallResult,
    PluginFeedbackItem,
    PluginFeedbackList,
    PluginFeedbackResult,
    PluginInstallPreview,
    PluginInstallRequestResult,
    PluginManifest,
    PluginMentionGroup,
    PluginMentionItem,
    PluginPanelOpenResult,
    PluginPreviewResult,
    PluginRecord,
    PluginState,
    PluginStatus,
    PluginsOverview
} from '../../shared/plugins'
import {
    PLUGIN_CALL_TIMEOUT_MS,
    PLUGIN_FEEDBACK_LOG_LINES,
    PLUGIN_LOG_LINE_MAX,
    PLUGIN_LOG_LINES,
    PLUGIN_MENTION_DEFAULT_TRIGGER,
    PLUGIN_MENTION_TEXT_MAX,
    PLUGIN_MENTION_TIMEOUT_MS,
    PLUGIN_MENTIONS_MAX,
    PLUGIN_ORIGIN,
    PLUGIN_PANEL_LOG_INPUT_MAX,
    PLUGIN_RESTART_WINDOW_MS,
    PLUGIN_RESTARTS_PER_WINDOW,
    pluginFeedbackEnabled
} from '../../shared/plugins'
import { keepLastLines, maskSecretLines } from '../maskSecrets'
import { PluginFeedbackError, PluginFeedbackStore } from './PluginFeedbackStore'
import { existingPluginMessage, PluginGroupInstall, type PluginGroupDeps } from './PluginGroupInstall'
import { PluginInstaller, readManifestIn, type PluginPin } from './pluginInstall'
import { versionSatisfies } from './pluginManifest'
import { PluginPanelTokens, pluginPanelUrl } from './pluginPanel'
import { PluginServer, RestartBudget, type Spawner } from './PluginServer'

/**
 * Plugins in the main process (decision 0016): the installed list, each plugin's server process and its restart
 * budget, the `@` menu groups, the panel's calls. With the global switch off nothing here runs — no process, no timer.
 *
 * No Electron here (the store and the broadcast are passed in), so the unit test drives it on Node.
 */

export const PLUGINS_STORE_KEY = 'plugins'
const RESTART_DELAY_MS = 500
const METHOD = /^[A-Za-z][A-Za-z0-9._-]{0,79}$/
const PANEL_TOKEN_URL = new RegExp(`${PLUGIN_ORIGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^/\\s)'"<>?#]+/?`, 'g')

interface StoredPlugins {
    enabled: boolean
    list: PluginRecord[]
}

export interface PluginStore {
    get(key: string): unknown
    set(key: string, value: unknown): void
}

export interface PluginManagerOptions {
    group?: PluginGroupDeps
    store: PluginStore
    installer: PluginInstaller
    appVersion: string
    /** `<dataRoot>/<id>`: a plugin's own folder for what it keeps (CLIMANAGER_PLUGIN_DATA) */
    dataRoot: string
    feedbackRoot?: string
    onChange: () => void
    /** Shows the install dialog for a preview an agent asked for; false when no window could show it. */
    onInstallRequest?: (preview: PluginInstallPreview) => boolean
    spawner?: Spawner
    now?: () => number
}

interface Live {
    usage?: UsageProvider
    server: PluginServer | null
    budget: RestartBudget
    manifest: PluginManifest | null
    problem: { state: PluginState; reason: string } | null
    restartTimer: ReturnType<typeof setTimeout> | null
    /** unified server + `[panel]` log lines, capped at PLUGIN_LOG_LINES */
    log: string[]
    /** what `keepLastLines` last returned for `log` */
    logStoodFor: number
}

const oneLine = (value: unknown, max: number): string | null => {
    if (typeof value !== 'string') return null
    const line = value.replace(/\s+/g, ' ').trim()
    return line ? line.slice(0, max) : null
}

/**
 * A plugin's `mentions.search` answer, read defensively: an array of rows (or `{ items }`), each with a label.
 * `mask` gets each field as the plugin wrote it, before it is put on one line and cut.
 */
export function readMentionItems(answer: unknown, mask: (written: string) => string = (written) => written): PluginMentionItem[] {
    const field = (value: unknown, max: number): string | null => (typeof value === 'string' ? oneLine(mask(value), max) : null)
    const rows = Array.isArray(answer) ? answer : answer && typeof answer === 'object' && Array.isArray((answer as { items?: unknown }).items) ? (answer as { items: unknown[] }).items : []
    const items: PluginMentionItem[] = []
    for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        const r = row as Record<string, unknown>
        const label = field(r.label, 120)
        if (!label) continue
        items.push({
            id: oneLine(r.id, 120) ?? `${items.length}`,
            label,
            detail: field(r.detail, 120),
            text: field(r.text, PLUGIN_MENTION_TEXT_MAX) ?? label
        })
        if (items.length >= PLUGIN_MENTIONS_MAX) break
    }
    return items
}

const readStored = (raw: unknown): StoredPlugins => {
    const obj = raw && typeof raw === 'object' ? (raw as Partial<StoredPlugins>) : {}
    const list = Array.isArray(obj.list)
        ? obj.list.filter(
              (record): record is PluginRecord =>
                  !!record && typeof record === 'object' && typeof record.id === 'string' && typeof record.dir === 'string' && !!record.source && typeof record.source === 'object'
          )
        : []
    return { enabled: obj.enabled === true, list }
}

export class PluginManager {
    readonly groupInstall?: PluginGroupInstall
    private stored: StoredPlugins
    private readonly live = new Map<string, Live>()
    private readonly installing = new Set<string>()
    private readonly panels = new PluginPanelTokens()
    private readonly feedback: PluginFeedbackStore

    constructor(private readonly options: PluginManagerOptions) {
        if (options.group) this.groupInstall = new PluginGroupInstall(this, options.group)
        this.stored = readStored(options.store.get(PLUGINS_STORE_KEY))
        this.feedback = new PluginFeedbackStore(options.feedbackRoot ?? path.join(path.dirname(options.dataRoot), 'plugin-feedback'), options.now)
    }

    get panelTokens(): PluginPanelTokens {
        return this.panels
    }

    /** At start: staging left by a crash goes; the enabled plugins start when the global switch is on. */
    async start(): Promise<void> {
        await this.options.installer.clearStaging()
        if (this.stored.enabled) for (const record of this.stored.list) if (record.enabled) await this.startPlugin(record)
        this.options.onChange()
    }

    /** Every server stops; `now` on quit (SIGKILL at once — nothing outlives the app). */
    stopAll(now = false): void {
        for (const id of [...this.live.keys()]) this.stopPlugin(id, now)
    }

    async overview(): Promise<PluginsOverview> {
        const plugins: PluginStatus[] = []
        for (const record of this.stored.list) plugins.push(await this.statusOf(record))
        return { enabled: this.stored.enabled, plugins, ...(this.groupInstall?.hasGroup() && { hasGroup: true }) }
    }

    async statusById(id: string): Promise<PluginStatus | null> {
        const record = this.record(id)
        return record ? this.statusOf(record) : null
    }

    async setGlobal(enabled: boolean): Promise<void> {
        if (this.stored.enabled === enabled) return
        this.stored = { ...this.stored, enabled }
        this.save()
        if (enabled) {
            for (const record of this.stored.list) if (record.enabled) await this.startPlugin(record)
        } else {
            this.stopAll()
            this.live.clear()
        }
        this.options.onChange()
    }

    async setEnabled(id: string, enabled: boolean): Promise<PluginActionResult> {
        const record = this.record(id)
        if (!record) return { status: 'refused', message: 'No such plugin' }
        this.update(id, { enabled })
        if (enabled) {
            // a running server is stopped first: a fresh Live would leave the old process out of reach of stopAll
            this.stopPlugin(id)
            this.live.delete(id)
            if (this.stored.enabled) await this.startPlugin(this.record(id)!)
        } else {
            this.stopPlugin(id)
            this.live.delete(id)
        }
        this.options.onChange()
        return { status: 'ok' }
    }

    /** Stops and starts it again: a folder plugin picks up its edits. */
    async restart(id: string): Promise<PluginActionResult> {
        const record = this.record(id)
        if (!record) return { status: 'refused', message: 'No such plugin' }
        if (!this.stored.enabled) return { status: 'refused', message: 'Plugins are off — turn them on in Settings › Plugins first' }
        if (!record.enabled) return { status: 'refused', message: 'This plugin is off — turn it on first' }
        this.stopPlugin(id)
        this.live.delete(id)
        await this.startPlugin(record)
        this.options.onChange()
        // a start that left it broken or incompatible is not a restart: the header button shows why (fb-1201 r3)
        const problem = this.live.get(id)?.problem
        return problem ? { status: 'refused', message: problem.reason } : { status: 'ok' }
    }

    previewFolder(folder: unknown): Promise<PluginPreviewResult> {
        return this.options.installer.previewFolder(folder, this.stored.list)
    }

    previewGithub(spec: unknown): Promise<PluginPreviewResult> {
        return this.options.installer.previewGithub(spec, this.stored.list)
    }

    /**
     * An agent's install (POST /v1/plugins/install): the same preview the person's From a folder… / GitHub field makes,
     * shown in the same approval dialog. Nothing is kept until the person presses Install there.
     */
    async requestInstall(source: { folder?: unknown; repo?: unknown }): Promise<PluginInstallRequestResult> {
        const hasFolder = source.folder !== undefined && source.folder !== null
        const hasRepo = source.repo !== undefined && source.repo !== null
        if (hasFolder === hasRepo) return { status: 'refused', message: 'Give "folder" (an absolute path) or "repo" (owner/repo), not both' }
        if (hasFolder && (typeof source.folder !== 'string' || !path.isAbsolute(source.folder))) return { status: 'refused', message: '"folder" must be an absolute path' }
        const answer = hasFolder ? await this.previewFolder(source.folder) : await this.previewGithub(source.repo)
        if (answer.status === 'refused') return answer
        if (answer.status === 'up_to_date') return { status: 'refused', message: 'Already installed and up to date' }
        if (!this.options.onInstallRequest?.(answer.preview)) {
            await this.cancel(answer.preview.token)
            return { status: 'no_window', message: 'No CLI Manager window is open to ask the person' }
        }
        return { status: 'ok', preview: answer.preview }
    }

    async checkUpdate(id: string): Promise<PluginPreviewResult> {
        const record = this.record(id)
        if (!record) return { status: 'refused', message: 'No such plugin' }
        if (record.source.kind !== 'github') return { status: 'refused', message: 'A folder plugin is used where it is — restart it to pick up changes' }
        return this.options.installer.previewGithub(null, this.stored.list, record)
    }

    previewOtherMacs(id: string): Promise<PluginPreviewResult> {
        const record = this.record(id)
        if (!record) return Promise.resolve({ status: 'refused', message: 'No such plugin' })
        return this.options.installer.previewInstalled(record)
    }

    pendingInstall(token: string): PluginInstallPreview | null {
        return this.options.installer.peek(token)
    }

    installInfo(id: string) {
        const source = this.record(id)?.source
        return {
            version: this.options.appVersion,
            enabled: this.stored.enabled,
            installing: this.installing.has(id),
            otherEnabled: this.stored.list.some(record => record.enabled && record.id !== id),
            installed: source?.kind === 'github' ? source.commit : source ? 'folder' : null,
            subdir: source?.kind === 'github' ? source.subdir : undefined
        }
    }

    async installedMessage(id: string): Promise<string> {
        const plugin = await this.statusById(id)
        if (!plugin) return 'Not installed'
        if (!this.stored.enabled) return 'Installed · Plugins are off there'
        if (plugin.state === 'ready') return 'Installed · Ready'
        if (plugin.state === 'running') {
            return this.live.get(id)?.server?.running ? 'Installed · Running' : 'Installed · Stopped — server is restarting'
        }
        if (plugin.state === 'off') return 'Installed · Stopped — plugin is off'
        if (plugin.state === 'crashed') return 'Installed · Stopped — server repeatedly exited'
        if (plugin.state === 'incompatible') return 'Installed · Stopped — incompatible app version'
        return 'Installed · Stopped — ' + (plugin.reason?.endsWith(" is not in the plugin's folder") ? 'server file is missing' : 'cannot load the plugin')
    }

    async receiveInstall(pin: PluginPin, turnOn: boolean, interruption: () => string | null): Promise<string> {
        const { id } = pin
        const existing = existingPluginMessage(this.installInfo(id), pin)
        if (existing) return existing
        if (this.installing.has(id)) return 'Another installation is in progress'
        this.installing.add(id)
        try {
            const result = await this.options.installer.previewPinned(pin, this.stored.list)
            if (result.status !== 'ok') {
                if (result.status === 'refused' && result.message.startsWith('Could not clone — ')) return result.message
                return 'Plugin checks failed — not installed'
            }
            const { token, manifest, source } = result.preview
            if (manifest.id !== id || source.kind !== 'github' || source.repo !== pin.repo || source.commit !== pin.commit || source.subdir !== pin.subdir) {
                await this.cancel(token)
                return 'Plugin checks failed — not installed'
            }
            const reason = interruption()
            if (reason || manifest.requiresApp && !versionSatisfies(this.options.appVersion, manifest.requiresApp)) {
                await this.cancel(token)
                return reason ?? `Needs CLI Manager ${manifest.requiresApp} — not installed`
            }
            const saved = await this.keepApproved(token, interruption, turnOn)
            if (saved.status !== 'ok') return interruption() ?? 'Could not install — not installed'
            return await this.installedMessage(id)
        } finally {
            this.installing.delete(id)
        }
    }

    async approve(token: unknown): Promise<PluginActionResult> {
        const id = this.options.installer.peek(token)?.manifest.id
        if (!id) return { status: 'refused', message: 'This install expired — start it again' }
        if (this.installing.has(id)) return { status: 'refused', message: 'Another installation is in progress' }
        this.installing.add(id)
        try {
            return await this.keepApproved(token)
        } finally {
            this.installing.delete(id)
        }
    }

    private async keepApproved(token: unknown, interruption?: () => string | null, turnOn = false): Promise<PluginActionResult> {
        // refuse before the installer copies anything: a refusal after the copy would leave it on disk
        const pending = this.options.installer.peek(token)
        if (pending) {
            const refusal =
                pending.kind === 'update'
                    ? this.record(pending.manifest.id)
                        ? null
                        : 'The plugin was removed meanwhile'
                    : this.record(pending.manifest.id)
                      ? `A plugin with the id "${pending.manifest.id}" is already installed`
                      : null
            if (refusal) {
                await this.options.installer.cancel(token)
                return { status: 'refused', message: refusal }
            }
        }
        const approved = await this.options.installer.approve(token)
        if ('error' in approved) return { status: 'refused', message: approved.error }
        const { record, kind } = approved
        if (kind === 'update') {
            const old = this.record(record.id)
            if (!old) return { status: 'refused', message: 'The plugin was removed meanwhile' }
            this.stopPlugin(record.id)
            this.live.delete(record.id)
            this.panels.forget(record.id)
            // the place in the list and the switch stay; only the commit and its copy change
            this.update(record.id, { source: record.source, dir: record.dir })
            await this.options.installer.removeRevisions(record.id, record.dir)
            const kept = this.record(record.id)!
            if (this.stored.enabled && kept.enabled) await this.startPlugin(kept)
        } else {
            if (this.record(record.id)) return { status: 'refused', message: `A plugin with the id "${record.id}" is already installed` }
            const reason = interruption?.()
            if (reason) {
                await this.options.installer.removeRevisions(record.id, null)
                return { status: 'refused', message: reason }
            }
            const enabled = this.stored.enabled || (turnOn && !this.stored.list.some(other => other.enabled))
            this.stored = { enabled, list: [...this.stored.list, record] }
            this.save()
            if (this.stored.enabled) await this.startPlugin(record)
        }
        this.options.onChange()
        return { status: 'ok' }
    }

    cancel(token: unknown): Promise<void> {
        return this.options.installer.cancel(token)
    }

    /** Removes it from the list. A GitHub copy is deleted; a person's folder never is. */
    async remove(id: string): Promise<PluginActionResult> {
        const record = this.record(id)
        if (!record) return { status: 'refused', message: 'No such plugin' }
        this.stopPlugin(id)
        this.live.delete(id)
        this.panels.forget(id)
        this.stored = { ...this.stored, list: this.stored.list.filter((entry) => entry.id !== id) }
        this.save()
        if (record.source.kind === 'github') await this.options.installer.removeRevisions(id, null)
        this.options.onChange()
        return { status: 'ok' }
    }

    /**
     * The groups of the menu `trigger` opens, in install order, after the app's own. Each plugin gets
     * `PLUGIN_MENTION_TIMEOUT_MS`; one that is slow, throws or answers in another shape is skipped for this keystroke.
     */
    async mentions(query: string, session: { id: string; name: string; cwd: string } | null, trigger: string = PLUGIN_MENTION_DEFAULT_TRIGGER, mask?: (written: string) => string): Promise<PluginMentionGroup[]> {
        if (!this.stored.enabled) return []
        const asks = this.stored.list.map(async (record): Promise<PluginMentionGroup | null> => {
            const live = this.live.get(record.id)
            const mentions = live?.manifest?.mentions
            if (!mentions || mentions.trigger !== trigger || !live?.server?.running) return null
            const title = mentions.title
            try {
                const answer = await live.server.call('mentions.search', { query: query.slice(0, 200), session }, PLUGIN_MENTION_TIMEOUT_MS)
                const items = readMentionItems(answer, mask)
                return items.length > 0 ? { pluginId: record.id, title, items } : null
            } catch {
                return null
            }
        })
        return (await Promise.all(asks)).filter((group): group is PluginMentionGroup => group !== null)
    }

    /** The characters other than `@` that open a turned-on plugin's Chat menu, in install order, each once. */
    mentionTriggers(): string[] {
        if (!this.stored.enabled) return []
        const triggers = this.stored.list.filter((record) => record.enabled).map((record) => this.live.get(record.id)?.manifest?.mentions?.trigger)
        return [...new Set(triggers.filter((trigger): trigger is string => !!trigger && trigger !== PLUGIN_MENTION_DEFAULT_TRIGGER))]
    }

    usageProvider(): UsageProvider | null {
        if (!this.stored.enabled) return null
        for (const record of this.stored.list) {
            const usage = record.enabled && this.live.get(record.id)?.usage
            if (usage) return usage
        }
        return null
    }

    /** A panel's `window.climanager.call`: only to the plugin the frame belongs to (the caller says which, from the frame). */
    async call(id: string, method: unknown, params: unknown): Promise<PluginCallResult> {
        if (typeof method !== 'string' || !METHOD.test(method)) return { ok: false, error: 'method must be a plain name' }
        const live = this.stored.enabled ? this.live.get(id) : undefined
        if (!live?.server?.running) return { ok: false, error: "the plugin's server is not running" }
        try {
            return { ok: true, result: await live.server.call(method, params, PLUGIN_CALL_TIMEOUT_MS) }
        } catch (error) {
            return { ok: false, error: (error as Error).message }
        }
    }

    /** Records an error forwarded from a plugin's panel frame into the same 200-line log (`[panel] …`). */
    recordPanelLog(id: string, text: unknown): boolean {
        if (!this.stored.enabled || typeof text !== 'string') return false
        const record = this.record(id)
        const live = record?.enabled ? this.live.get(id) : undefined
        if (!live || live.problem) return false
        const cleaned = text.slice(0, PLUGIN_PANEL_LOG_INPUT_MAX).replace(PANEL_TOKEN_URL, '').replace(/\s+/g, ' ').trim()
        if (!cleaned) return false
        this.appendLog(live, `[panel] ${cleaned}`)
        return true
    }


    async feedbackList(id: string): Promise<PluginFeedbackList | null> {
        const record = this.record(id)
        if (!record) return null
        const manifest = await this.manifestOf(record)
        return { name: manifest?.name ?? id, enabled: pluginFeedbackEnabled(record.source, manifest), items: this.feedback.list(id) }
    }

    feedbackCapturePath(id: string, feedbackId: string): string | null {
        return this.feedback.capturePath(id, feedbackId)
    }

    async saveFeedback(id: string, input: unknown): Promise<PluginFeedbackResult> {
        const record = this.record(id)
        if (!record) return { status: 'refused', message: 'No such plugin' }
        const manifest = await this.manifestOf(record)
        if (!pluginFeedbackEnabled(record.source, manifest)) return { status: 'refused', message: 'Feedback is off for this plugin' }
        const data = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
        const log = maskSecretLines(this.live.get(id)?.log ?? [], { joinLines: false }).lines.slice(-PLUGIN_FEEDBACK_LOG_LINES)
        return this.feedbackResult(() =>
            this.feedback.add(id, {
                text: data.text,
                target: data.target,
                capture: data.capture,
                log,
                version: { version: manifest?.version ?? '', source: record.source }
            })
        )
    }

    editFeedback(id: string, feedbackId: string, text: unknown): Promise<PluginFeedbackResult> {
        return this.feedbackResult(() => this.feedback.edit(this.knownId(id), feedbackId, text))
    }

    reopenFeedback(id: string, feedbackId: string): Promise<PluginFeedbackResult> {
        return this.feedbackResult(() => this.feedback.reopen(this.knownId(id), feedbackId))
    }

    async deleteFeedback(id: string, feedbackId: string): Promise<PluginActionResult> {
        try {
            this.feedback.remove(this.knownId(id), feedbackId)
        } catch (error) {
            return { status: 'refused', message: (error as Error).message }
        }
        this.options.onChange()
        return { status: 'ok' }
    }

    markFeedbackWorking(id: string, feedbackId: string, by: string): PluginFeedbackItem {
        const item = this.feedback.markWorking(this.knownId(id), feedbackId, by)
        this.options.onChange()
        return item
    }

    markFeedbackDone(id: string, feedbackId: string, by: string, note: unknown): PluginFeedbackItem {
        const item = this.feedback.markDone(this.knownId(id), feedbackId, by, note)
        this.options.onChange()
        return item
    }

    async openPanel(id: string): Promise<PluginPanelOpenResult> {
        const record = this.record(id)
        if (!this.stored.enabled || !record?.enabled) return { status: 'refused', message: 'The plugin is off' }
        const live = this.live.get(id)
        if (live?.problem) return { status: 'refused', message: live.problem.reason }
        const manifest = live?.manifest ?? null
        if (!manifest?.panel) return { status: 'refused', message: 'This plugin has no panel' }
        let root: string
        try {
            root = await realpath(record.dir)
        } catch {
            return { status: 'refused', message: "The plugin's folder is gone" }
        }
        const token = this.panels.mint({ pluginId: id, root, entry: manifest.panel.entry, network: manifest.network })
        return { status: 'ok', url: pluginPanelUrl(token), title: manifest.panel.title }
    }

    // ---- inside ---------------------------------------------------------------------------

    private record(id: string): PluginRecord | undefined {
        return this.stored.list.find((entry) => entry.id === id)
    }

    private knownId(id: string): string {
        if (!this.record(id)) throw new PluginFeedbackError('bad_request', 'No such plugin')
        return id
    }

    private async manifestOf(record: PluginRecord): Promise<PluginManifest | null> {
        const kept = this.live.get(record.id)?.manifest
        if (kept) return kept
        const read = await readManifestIn(record.dir)
        return 'manifest' in read ? read.manifest : null
    }

    private async feedbackResult(change: () => PluginFeedbackItem): Promise<PluginFeedbackResult> {
        try {
            const item = change()
            this.options.onChange()
            return { status: 'ok', item }
        } catch (error) {
            return { status: 'refused', message: (error as Error).message }
        }
    }

    private update(id: string, fields: Partial<PluginRecord>): void {
        this.stored = { ...this.stored, list: this.stored.list.map((entry) => (entry.id === id ? { ...entry, ...fields } : entry)) }
        this.save()
    }

    private save(): void {
        this.options.store.set(PLUGINS_STORE_KEY, this.stored)
    }

    private liveFor(id: string): Live {
        let live = this.live.get(id)
        if (!live) {
            live = {
                server: null,
                budget: new RestartBudget(PLUGIN_RESTARTS_PER_WINDOW, PLUGIN_RESTART_WINDOW_MS, this.options.now),
                manifest: null,
                problem: null,
                restartTimer: null,
                log: [],
                logStoodFor: 0
            }
            this.live.set(id, live)
        }
        return live
    }

    private async startPlugin(record: PluginRecord): Promise<void> {
        const live = this.liveFor(record.id)
        if (live.server?.running) return
        live.problem = null
        live.usage = undefined
        const read = await readManifestIn(record.dir)
        if ('error' in read) {
            live.manifest = null
            live.problem = { state: 'broken', reason: read.error }
            return
        }
        const { manifest } = read
        live.manifest = manifest
        if (manifest.id !== record.id) {
            live.problem = { state: 'broken', reason: `The folder's id is now "${manifest.id}", not "${record.id}" — remove it and install again` }
            return
        }
        if (manifest.requiresApp && !versionSatisfies(this.options.appVersion, manifest.requiresApp)) {
            live.problem = { state: 'incompatible', reason: `Needs CLI Manager ${manifest.requiresApp}; this is ${this.options.appVersion}` }
            return
        }
        if (!manifest.server) return
        let entry: string
        let root: string
        try {
            root = await realpath(record.dir)
            entry = await realpath(path.join(root, manifest.server))
            if (!entry.startsWith(`${root}/`)) throw new Error('outside')
        } catch {
            live.problem = { state: 'broken', reason: `${manifest.server} is not in the plugin's folder` }
            return
        }
        const data = path.join(this.options.dataRoot, record.id)
        await mkdir(data, { recursive: true }).catch(() => undefined)
        // while this awaited, the switch may have gone off, the plugin removed or replaced, or another start won
        if (!this.stored.enabled || !this.record(record.id)?.enabled || this.live.get(record.id) !== live || live.server?.running) return
        const env: NodeJS.ProcessEnv = {
            ...process.env,
            CLIMANAGER_PLUGIN_ID: record.id,
            CLIMANAGER_PLUGIN_DIR: root,
            CLIMANAGER_PLUGIN_DATA: data,
            CLIMANAGER_APP_VERSION: this.options.appVersion
        }
        const server = new PluginServer(
            entry,
            root,
            env,
            (why) => this.onServerExit(record.id, server, why),
            this.options.spawner,
            (line) => this.appendLog(live, line)
        )
        live.server = server
        if (manifest.usage) {
            live.usage = { id: record.id, title: manifest.usage.title, read: () => this.call(record.id, 'usage.read', {}) }
        }
        server.start()
    }

    private appendLog(live: Live, line: string): void {
        live.log.push(line.slice(0, PLUGIN_LOG_LINE_MAX))
        live.logStoodFor = keepLastLines(live.log, PLUGIN_LOG_LINES, live.logStoodFor)
    }

    private onServerExit(id: string, server: PluginServer, why: string): void {
        const live = this.live.get(id)
        if (!live || live.server !== server) return
        if (live.budget.allowRestart()) {
            live.restartTimer = setTimeout(() => {
                live.restartTimer = null
                if (live.server === server && this.stored.enabled && this.record(id)?.enabled) server.start()
                this.options.onChange()
            }, RESTART_DELAY_MS)
            this.options.onChange()
            return
        }
        // the budget is spent: off, with the reason and the log kept for Settings; its open panels stop loading
        this.panels.forget(id)
        live.problem = { state: 'crashed', reason: `Turned off: its server stopped ${PLUGIN_RESTARTS_PER_WINDOW + 1} times within a minute (last: ${why})` }
        this.update(id, { enabled: false })
        this.options.onChange()
    }

    private stopPlugin(id: string, now = false): void {
        const live = this.live.get(id)
        if (!live) return
        if (live.restartTimer) clearTimeout(live.restartTimer)
        live.restartTimer = null
        live.server?.stop(now)
        this.panels.forget(id)
    }

    private async statusOf(record: PluginRecord): Promise<PluginStatus> {
        const live = this.live.get(record.id)
        let manifest = live?.manifest ?? null
        let reason: string | null = live?.problem?.reason ?? null
        if (!manifest) {
            const read = await readManifestIn(record.dir)
            if ('manifest' in read) manifest = read.manifest
            else reason = reason ?? read.error
        }
        let state: PluginState
        if (live?.problem?.state === 'crashed') state = 'crashed'
        else if (!this.stored.enabled || !record.enabled) state = 'off'
        else if (live?.problem) state = live.problem.state
        else if (!manifest) state = 'broken'
        else if (!manifest.server) state = 'ready'
        else state = 'running'
        return {
            id: record.id,
            name: manifest?.name ?? record.id,
            version: manifest?.version ?? '',
            description: manifest?.description ?? '',
            source: record.source,
            enabled: record.enabled,
            state,
            reason: state === 'off' ? null : reason,
            log: [...(live?.log ?? [])],
            panel: manifest?.panel ? { title: manifest.panel.title } : null,
            mentions: manifest?.mentions ?? null,
            network: manifest?.network ?? [],
            feedback: { enabled: pluginFeedbackEnabled(record.source, manifest), open: this.feedback.openCount(record.id) }
        }
    }
}
