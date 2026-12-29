import { useEffect, useRef, useState } from 'react'
import { FolderOpen, Github, PanelTop, Puzzle, RotateCw, Trash2 } from 'lucide-react'
import { installedGithubRepos, type PluginInstallPreview, type PluginPreviewResult, type PluginStatus } from '../../../../shared/plugins'
import { Button, Input, SwitchControl } from '../ui'
import { usePlugins } from '../../hooks/usePlugins'
import { GithubSpecPreview } from './GithubSpecPreview'
import { PluginBrowse } from './PluginBrowse'
import { PluginInstallDialog } from './PluginInstallDialog'

/**
 * Settings › Plugins (decision 0016). One switch for all of them (off by default — then nothing runs), one per plugin,
 * and two ways in: a folder, or `owner/repo@commit`. Each install shows what it is first and keeps nothing until the
 * person approves. Changes apply at once, like Settings › Phone — there is nothing to Save.
 */

const STATE_LABEL: Record<PluginStatus['state'], { text: string; tone: string }> = {
    off: { text: 'Off', tone: 'text-ds-ink-2 bg-white/5' },
    running: { text: 'Running', tone: 'text-ds-success bg-emerald-500/10' },
    ready: { text: 'On', tone: 'text-ds-success bg-emerald-500/10' },
    crashed: { text: 'Stopped', tone: 'text-ds-danger bg-red-500/10' },
    incompatible: { text: 'Needs another version', tone: 'text-ds-warning bg-ds-warning-fill' },
    broken: { text: 'Cannot load', tone: 'text-ds-danger bg-red-500/10' }
}

const sourceText = (plugin: PluginStatus): string =>
    plugin.source.kind === 'folder' ? plugin.source.path : `github.com/${plugin.source.repo} @ ${plugin.source.commit.slice(0, 12)}`

function PluginRow({ plugin, globalOn, hasGroup, onPreview }: { plugin: PluginStatus; globalOn: boolean; hasGroup?: boolean; onPreview: (result: Promise<PluginPreviewResult>) => void }) {
    const [confirmRemove, setConfirmRemove] = useState(false)
    const [note, setNote] = useState<string | null>(null)
    const state = STATE_LABEL[plugin.state]
    return (
        <li className="rounded border border-ds-line bg-black/20 p-3" data-plugin-row={plugin.id} data-state={plugin.state}>
            <div className="flex items-start gap-3">
                <Puzzle size={16} className="mt-0.5 shrink-0 text-violet-300" />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="text-ds-label text-white truncate">{plugin.name}</span>
                        {plugin.version && <span className="text-ds-control text-ds-ink-2 shrink-0">{plugin.version}</span>}
                        <span className={`text-ds-meta px-1.5 py-0.5 rounded shrink-0 ${state.tone}`} data-testid="plugin-state">{state.text}</span>
                    </div>
                    <p className="text-ds-meta text-ds-ink-2 truncate font-mono" title={sourceText(plugin)}>{sourceText(plugin)}</p>
                    {plugin.description && <p className="mt-1 text-ds-control text-ds-ink-2">{plugin.description}</p>}
                    {plugin.network.length > 0 && <p className="mt-1 text-ds-meta text-ds-warning">Data goes to: {plugin.network.join(', ')}</p>}
                    {plugin.reason && <p className="mt-1 text-ds-control text-ds-danger" data-testid="plugin-reason">{plugin.reason}</p>}
                    {note && <p className="mt-1 text-ds-control text-ds-ink">{note}</p>}
                    {plugin.log.length > 0 && (
                        <details className="mt-1" open={plugin.state === 'crashed'}>
                            <summary className="text-ds-meta text-ds-ink-2 cursor-pointer select-none">Log</summary>
                            <pre className="mt-1 text-ds-meta leading-4 font-mono text-ds-ink-2 bg-black/40 rounded p-2 max-h-[140px] overflow-auto whitespace-pre-wrap" data-testid="plugin-log">
                                {plugin.log.slice(-40).join('\n')}
                            </pre>
                        </details>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                        <Button
                            type="button"
                            disabled={!globalOn || !plugin.enabled}
                            onClick={() => void window.api.restartPlugin(plugin.id)}
                            data-testid="plugin-restart"
                            title={plugin.source.kind === 'folder' ? 'Stop and start it again — picks up changes to its folder' : 'Stop and start it again'}
                        >
                            <RotateCw size={11} /> Restart
                        </Button>
                        {plugin.source.kind === 'github' && (
                            <Button
                                type="button"
                                onClick={() => {
                                    setNote('Checking…')
                                    const result = window.api.checkPluginUpdate(plugin.id)
                                    void result.then((answer) => setNote(answer.status === 'up_to_date' ? 'Up to date' : answer.status === 'refused' ? answer.message : null))
                                    onPreview(result)
                                }}
                                data-testid="plugin-check-update"
                            >
                                Check for update
                            </Button>
                        )}
                        {hasGroup && plugin.source.kind === 'github' && (
                            <Button data-testid="plugin-other-macs" onClick={() => {
                                setNote('Reading…')
                                const result = window.api.previewPluginOtherMacs(plugin.id)
                                    .catch(() => ({ status: 'refused', message: 'Could not read the installed plugin.' } as const))
                                void result.then((answer) => setNote(answer.status === 'refused' ? answer.message : null))
                                onPreview(result)
                            }}>Other Macs…</Button>
                        )}
                        <Button
                            type="button"
                            onClick={() => {
                                if (!confirmRemove) {
                                    setConfirmRemove(true)
                                    return
                                }
                                void window.api.removePlugin(plugin.id)
                            }}
                            onBlur={() => setConfirmRemove(false)}
                            variant="danger"
                            confirming={confirmRemove}
                            data-testid="plugin-remove"
                            data-state={confirmRemove ? 'confirm' : undefined}
                            title={plugin.source.kind === 'folder' ? 'Remove from the list — the folder stays' : 'Remove it and its copy'}
                        >
                            <Trash2 size={11} /> {confirmRemove ? 'Remove?' : 'Remove'}
                        </Button>
                    </div>
                </div>
                <SwitchControl checked={plugin.enabled} onClick={() => void window.api.setPluginEnabled(plugin.id, !plugin.enabled)} data-testid="plugin-toggle" aria-label={`${plugin.name} on`} />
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
    const request = useRef(0)
    const waiting = useRef<string | null>(null)

    useEffect(() => () => {
        request.current++
        if (waiting.current) void window.api.cancelPluginInstall(waiting.current)
        waiting.current = null
    }, [])

    const take = (result: Promise<PluginPreviewResult>, quiet = false): void => {
        const current = ++request.current
        setLoading(true)
        if (!quiet) setMessage(null)
        void result.then((answer) => {
            if (current !== request.current) {
                if (answer.status === 'ok') void window.api.cancelPluginInstall(answer.preview.token)
                return
            }
            if (answer.status === 'ok') {
                if (waiting.current) void window.api.cancelPluginInstall(waiting.current)
                waiting.current = answer.preview.token
                setPreview(answer.preview)
            } else if (!quiet) setMessage(answer.status === 'up_to_date' ? 'Up to date' : answer.message)
        }).finally(() => {
            if (current === request.current) setLoading(false)
        })
    }

    const close = (installed: boolean): void => {
        if (!preview || waiting.current !== preview.token) return
        waiting.current = null
        void window.api.cancelPluginInstall(preview.token)
        setPreview(null)
        if (installed && !preview.otherMacs) {
            setSpec('')
            setMessage(`${preview.kind === 'update' ? 'Updated' : 'Installed'} ${preview.manifest.name}`)
        }
    }

    return (
        <div data-testid="plugin-settings">
            <div className="mb-6 pb-6 border-b border-ds-line">
                <div className="flex items-start justify-between gap-4">
                    <div>
                        <h3 className="text-ds-label font-semibold text-white mb-1">Plugins</h3>
                        {tabNote && <p className="text-ds-control text-blue-300 mb-1" data-testid="plugins-open-tab-note">{tabNote}</p>}
                        <p className="text-ds-control text-ds-ink-2">
                            Code someone wrote, run on this Mac with your account's rights — like a script you run in a terminal. Install only what you
                            would run yourself. Off: no plugin runs.
                        </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                        {onOpenAsTab && (
                            <Button
                                type="button"
                                onClick={() => setTabNote(onOpenAsTab() || null)}
                                data-testid="plugins-open-tab"
                                title="Open plugins in a tab beside your sessions"
                            >
                                <PanelTop size={13} /> Open in a tab
                            </Button>
                        )}
                        <SwitchControl checked={overview.enabled} onClick={() => void window.api.setPluginsEnabled(!overview.enabled)} data-testid="plugins-global" aria-label="Turn on plugins" />
                    </div>
                </div>
            </div>

            <div className="mb-6 pb-6 border-b border-ds-line space-y-3">
                <h3 className="text-ds-label font-semibold text-white">Install</h3>
                <div className="flex gap-2">
                    <Button
                        type="button"
                        disabled={loading}
                        onClick={() => {
                            const current = request.current
                            void window.api.choosePluginFolder().then((folder) => {
                                if (folder && current === request.current) take(window.api.previewPluginFolder(folder))
                            })
                        }}
                        data-testid="plugin-install-folder"
                    >
                        <FolderOpen size={13} /> From a folder…
                    </Button>
                </div>
                <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                        event.preventDefault()
                        if (spec.trim()) take(window.api.previewPluginGithub(spec.trim()))
                    }}
                >
                    <Input
                        value={spec}
                        onChange={(event) => setSpec(event.target.value)}
                        // Esc clears the words first; the next Esc leaves the Plugins tab (#261 review N3)
                        onKeyDown={(event) => {
                            if (event.key !== 'Escape' || event.nativeEvent.isComposing || !spec) return
                            event.preventDefault()
                            setSpec('')
                        }}
                        aria-label="GitHub link, owner/repo or owner/repo@commit"
                        placeholder="GitHub link, owner/repo or owner/repo@commit"
                        spellCheck={false}
                        className="flex-1 font-mono"
                        data-testid="plugin-github-spec"
                    />
                    <Button
                        type="submit"
                        disabled={loading || !spec.trim()}
                        data-testid="plugin-install-github"
                    >
                        <Github size={13} /> {loading ? 'Reading…' : 'From GitHub'}
                    </Button>
                </form>
                <GithubSpecPreview spec={spec} />
                {message && <p className="text-ds-control text-ds-ink" data-testid="plugin-install-message">{message}</p>}
                <p className="text-ds-meta text-ds-ink-2">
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
                <h3 className="text-ds-label font-semibold text-white mb-2">Installed</h3>
                {overview.plugins.length === 0 ? (
                    <p className="text-ds-control text-ds-ink-2" data-testid="plugins-empty">No plugins yet.</p>
                ) : (
                    <ul className="space-y-2">
                        {overview.plugins.map((plugin) => (
                            <PluginRow key={plugin.id} plugin={plugin} globalOn={overview.enabled} hasGroup={overview.hasGroup} onPreview={(result) => take(result, true)} />
                        ))}
                    </ul>
                )}
            </div>

            {preview && <PluginInstallDialog key={preview.token} preview={preview} onClose={close} />}
        </div>
    )
}
