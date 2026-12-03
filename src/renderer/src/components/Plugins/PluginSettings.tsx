import { useEffect, useRef, useState } from 'react'
import { FolderOpen, Github, PanelTop, Puzzle, RotateCw, Trash2 } from 'lucide-react'
import { installedGithubRepos, type PluginInstallPreview, type PluginPreviewResult, type PluginStatus } from '../../../../shared/plugins'
import { usePlugins } from '../../hooks/usePlugins'
import { GithubSpecPreview } from './GithubSpecPreview'
import { PluginBrowse } from './PluginBrowse'
import { PluginInstallDialog } from './PluginInstallDialog'

/**
 * Settings › Plugins (decision 0016). One switch for all of them (off by default — then nothing runs), one per plugin,
 * and two ways in: a folder, or `owner/repo@commit`. Each install shows what it is first and keeps nothing until the
 * person approves. Changes apply at once, like Settings › Phone — there is nothing to Save.
 */

function Toggle({ on, onClick, disabled, testId, label }: { on: boolean; onClick: () => void; disabled?: boolean; testId: string; label: string }) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={label}
            onClick={onClick}
            disabled={disabled}
            data-testid={testId}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 disabled:opacity-40 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
        >
            <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
        </button>
    )
}

const STATE_LABEL: Record<PluginStatus['state'], { text: string; tone: string }> = {
    off: { text: 'Off', tone: 'text-gray-400 bg-white/5' },
    running: { text: 'Running', tone: 'text-emerald-300 bg-emerald-500/10' },
    ready: { text: 'On', tone: 'text-emerald-300 bg-emerald-500/10' },
    crashed: { text: 'Stopped', tone: 'text-red-300 bg-red-500/10' },
    incompatible: { text: 'Needs another version', tone: 'text-amber-300 bg-amber-500/10' },
    broken: { text: 'Cannot load', tone: 'text-red-300 bg-red-500/10' }
}

const sourceText = (plugin: PluginStatus): string =>
    plugin.source.kind === 'folder' ? plugin.source.path : `github.com/${plugin.source.repo} @ ${plugin.source.commit.slice(0, 12)}`

function PluginRow({ plugin, globalOn, onPreview }: { plugin: PluginStatus; globalOn: boolean; onPreview: (result: Promise<PluginPreviewResult>) => void }) {
    const [confirmRemove, setConfirmRemove] = useState(false)
    const [note, setNote] = useState<string | null>(null)
    const state = STATE_LABEL[plugin.state]
    return (
        <li className="rounded border border-white/10 bg-black/20 p-3" data-plugin-row={plugin.id} data-state={plugin.state}>
            <div className="flex items-start gap-3">
                <Puzzle size={16} className="mt-0.5 shrink-0 text-violet-300" />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm text-white truncate">{plugin.name}</span>
                        {plugin.version && <span className="text-xs text-gray-500 shrink-0">{plugin.version}</span>}
                        <span className={`text-[11px] px-1.5 py-0.5 rounded shrink-0 ${state.tone}`} data-testid="plugin-state">{state.text}</span>
                    </div>
                    <p className="text-[11px] text-gray-500 truncate font-mono" title={sourceText(plugin)}>{sourceText(plugin)}</p>
                    {plugin.description && <p className="mt-1 text-xs text-gray-400">{plugin.description}</p>}
                    {plugin.network.length > 0 && <p className="mt-1 text-[11px] text-amber-200/80">Data goes to: {plugin.network.join(', ')}</p>}
                    {plugin.reason && <p className="mt-1 text-xs text-red-300" data-testid="plugin-reason">{plugin.reason}</p>}
                    {note && <p className="mt-1 text-xs text-gray-300">{note}</p>}
                    {plugin.log.length > 0 && (
                        <details className="mt-1" open={plugin.state === 'crashed'}>
                            <summary className="text-[11px] text-gray-500 cursor-pointer select-none">Log</summary>
                            <pre className="mt-1 text-[10px] leading-4 font-mono text-gray-400 bg-black/40 rounded p-2 max-h-[140px] overflow-auto whitespace-pre-wrap" data-testid="plugin-log">
                                {plugin.log.slice(-40).join('\n')}
                            </pre>
                        </details>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                        <button
                            type="button"
                            disabled={!globalOn || !plugin.enabled}
                            onClick={() => void window.api.restartPlugin(plugin.id)}
                            className="text-[11px] px-2 py-1 rounded bg-white/10 hover:bg-white/15 text-gray-200 disabled:opacity-40 flex items-center gap-1"
                            data-testid="plugin-restart"
                            title={plugin.source.kind === 'folder' ? 'Stop and start it again — picks up changes to its folder' : 'Stop and start it again'}
                        >
                            <RotateCw size={11} /> Restart
                        </button>
                        {plugin.source.kind === 'github' && (
                            <button
                                type="button"
                                onClick={() => {
                                    setNote('Checking…')
                                    const result = window.api.checkPluginUpdate(plugin.id)
                                    void result.then((answer) => setNote(answer.status === 'up_to_date' ? 'Up to date' : answer.status === 'refused' ? answer.message : null))
                                    onPreview(result)
                                }}
                                className="text-[11px] px-2 py-1 rounded bg-white/10 hover:bg-white/15 text-gray-200"
                                data-testid="plugin-check-update"
                            >
                                Check for update
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => {
                                if (!confirmRemove) {
                                    setConfirmRemove(true)
                                    return
                                }
                                void window.api.removePlugin(plugin.id)
                            }}
                            onBlur={() => setConfirmRemove(false)}
                            className={`text-[11px] px-2 py-1 rounded flex items-center gap-1 ${confirmRemove ? 'bg-red-600 text-white' : 'bg-white/10 hover:bg-red-500/20 text-gray-300'}`}
                            data-testid="plugin-remove"
                            data-state={confirmRemove ? 'confirm' : undefined}
                            title={plugin.source.kind === 'folder' ? 'Remove from the list — the folder stays' : 'Remove it and its copy'}
                        >
                            <Trash2 size={11} /> {confirmRemove ? 'Remove?' : 'Remove'}
                        </button>
                    </div>
                </div>
                <Toggle on={plugin.enabled} onClick={() => void window.api.setPluginEnabled(plugin.id, !plugin.enabled)} testId="plugin-toggle" label={`${plugin.name} on`} />
            </div>
        </li>
    )
}

/**
 * `onOpenAsTab`: given in the Settings window only — «Open in a tab» moves this panel to the Plugins tab
 * (fb-1203 49215849). The tab itself draws the panel without it.
 */
export function PluginSettings({ onOpenAsTab }: { onOpenAsTab?: () => string | void } = {}) {
    const [tabNote, setTabNote] = useState<string | null>(null)
    const { overview } = usePlugins()
    const [spec, setSpec] = useState('')
    const [loading, setLoading] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [preview, setPreview] = useState<PluginInstallPreview | null>(null)
    const [approving, setApproving] = useState(false)
    const [approveError, setApproveError] = useState<string | null>(null)
    // A preview still waiting when the panel goes away (Settings closed, the Plugins tab closed) is cancelled, so a
    // GitHub clone made for it does not stay behind (decision 0016: nothing is kept before approval)
    const waiting = useRef<string | null>(null)
    waiting.current = preview?.token ?? null
    useEffect(() => () => {
        if (waiting.current) void window.api.cancelPluginInstall(waiting.current)
    }, [])

    const take = (result: Promise<PluginPreviewResult>, quiet = false): void => {
        setLoading(true)
        if (!quiet) setMessage(null)
        void result
            .then((answer) => {
                if (answer.status === 'ok') {
                    setApproveError(null)
                    setPreview(answer.preview)
                } else if (!quiet) setMessage(answer.status === 'up_to_date' ? 'Up to date' : answer.message)
            })
            .finally(() => setLoading(false))
    }

    const cancel = (): void => {
        if (preview) void window.api.cancelPluginInstall(preview.token)
        setPreview(null)
    }
    const approve = (): void => {
        if (!preview) return
        setApproving(true)
        void window.api
            .approvePluginInstall(preview.token)
            .then((result) => {
                if (result.status === 'ok') {
                    setPreview(null)
                    setSpec('')
                    setMessage(`${preview.kind === 'update' ? 'Updated' : 'Installed'} ${preview.manifest.name}`)
                } else setApproveError(result.message)
            })
            .finally(() => setApproving(false))
    }

    return (
        <div data-testid="plugin-settings">
            <div className="mb-6 pb-6 border-b border-white/10">
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <h3 className="text-sm font-semibold text-white mb-1">Plugins</h3>
                        {tabNote && <p className="text-xs text-blue-300 mb-1" data-testid="plugins-open-tab-note">{tabNote}</p>}
                        <p className="text-xs text-gray-400">
                            Code someone wrote, run on this Mac with your account's rights — like a script you run in a terminal. Install only what you
                            would run yourself. Off: no plugin runs.
                        </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                        {onOpenAsTab && (
                            <button
                                type="button"
                                onClick={() => setTabNote(onOpenAsTab() || null)}
                                data-testid="plugins-open-tab"
                                className="px-2.5 py-1 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 flex items-center gap-1.5 whitespace-nowrap"
                                title="Open plugins in a tab beside your sessions"
                            >
                                <PanelTop size={13} /> Open in a tab
                            </button>
                        )}
                        <Toggle on={overview.enabled} onClick={() => void window.api.setPluginsEnabled(!overview.enabled)} testId="plugins-global" label="Turn on plugins" />
                    </div>
                </div>
            </div>

            <div className="mb-6 pb-6 border-b border-white/10 space-y-3">
                <h3 className="text-sm font-semibold text-white">Install</h3>
                <div className="flex gap-2">
                    <button
                        type="button"
                        disabled={loading}
                        onClick={() => {
                            void window.api.choosePluginFolder().then((folder) => {
                                if (folder) take(window.api.previewPluginFolder(folder))
                            })
                        }}
                        className="px-3 py-1.5 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 flex items-center gap-1.5 disabled:opacity-50"
                        data-testid="plugin-install-folder"
                    >
                        <FolderOpen size={13} /> From a folder…
                    </button>
                </div>
                <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (spec.trim()) take(window.api.previewPluginGithub(spec.trim()))
                    }}
                >
                    <input
                        value={spec}
                        onChange={(event) => setSpec(event.target.value)}
                        // Esc clears the words first; the next Esc leaves the Plugins tab (#261 review N3)
                        onKeyDown={(event) => {
                            if (event.key !== 'Escape' || event.nativeEvent.isComposing || !spec) return
                            event.preventDefault()
                            setSpec('')
                        }}
                        placeholder="GitHub link, owner/repo or owner/repo@commit"
                        spellCheck={false}
                        className="flex-1 min-w-0 px-2 py-1.5 text-xs font-mono rounded bg-black/30 border border-white/10 text-gray-200 placeholder:text-gray-600 focus:outline-none focus:border-violet-500/60"
                        data-testid="plugin-github-spec"
                    />
                    <button
                        type="submit"
                        disabled={loading || !spec.trim()}
                        className="px-3 py-1.5 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 flex items-center gap-1.5 disabled:opacity-50"
                        data-testid="plugin-install-github"
                    >
                        <Github size={13} /> {loading ? 'Reading…' : 'From GitHub'}
                    </button>
                </form>
                <GithubSpecPreview spec={spec} />
                {message && <p className="text-xs text-gray-300" data-testid="plugin-install-message">{message}</p>}
                <p className="text-[11px] text-gray-500">
                    A GitHub plugin is cloned with your own git and pinned to one commit; it never updates by itself. Nothing is installed or built for it —
                    it runs the files it ships.
                </p>
            </div>

            <PluginBrowse
                installed={installedGithubRepos(overview.plugins)}
                onInstall={(repo) => {
                    // the same install as the GitHub field: default branch, pinned, approval dialog; a refusal shows on the row
                    const result = window.api.previewPluginGithub(repo)
                    take(result, true)
                    return result
                }}
            />

            <div>
                <h3 className="text-sm font-semibold text-white mb-2">Installed</h3>
                {overview.plugins.length === 0 ? (
                    <p className="text-xs text-gray-500" data-testid="plugins-empty">No plugins yet.</p>
                ) : (
                    <ul className="space-y-2">
                        {overview.plugins.map((plugin) => (
                            <PluginRow key={plugin.id} plugin={plugin} globalOn={overview.enabled} onPreview={(result) => take(result, true)} />
                        ))}
                    </ul>
                )}
            </div>

            {preview && <PluginInstallDialog preview={preview} busy={approving} error={approveError} onApprove={approve} onCancel={cancel} />}
        </div>
    )
}
