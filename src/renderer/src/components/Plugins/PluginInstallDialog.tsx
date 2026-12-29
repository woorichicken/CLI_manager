import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ChevronRight, FileCode2, Puzzle } from 'lucide-react'
import type { PluginInstallOutcome, PluginInstallPreview } from '../../../../shared/plugins'
import { Button } from '../ui'
import { PluginInstallResults, usePluginInstallMacs } from './PluginInstallMacs'

interface PluginInstallDialogProps {
    preview: PluginInstallPreview
    onClose: (installed: boolean) => void
    onSubmit?: () => void
    /** an agent asked for this through the Control API (POST /v1/plugins/install) */
    askedByAgent?: boolean
}

const sizeOf = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

const sourceLine = (preview: PluginInstallPreview): string =>
    preview.source.kind === 'folder' ? preview.source.path : `github.com/${preview.source.repo} @ ${preview.source.commit.slice(0, 12)}`

export function PluginInstallDialog({ preview, onClose, onSubmit, askedByAgent = false }: PluginInstallDialogProps) {
    const { manifest, token, otherMacs } = preview
    const update = preview.kind === 'update'
    const title = otherMacs ? `${manifest.name} on other Macs` : `${update ? 'Update' : 'Install'} ${manifest.name}`
    const [busy, setBusy] = useState(false)
    const [checking, setChecking] = useState(false)
    const [restart, setRestart] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [results, setResults] = useState<PluginInstallOutcome[] | null>(null)
    const { choices, skipped, count, picker, showCount, refreshing, unavailable } = usePluginInstallMacs(preview, busy || restart, !!results)
    const problem = error ?? (unavailable ? 'This preview is no longer available. Start again.' : null)
    const inFlight = useRef<PluginInstallOutcome[] | null>(null)
    // Progress and completion snapshots can predate a separate status read.
    const checked = useRef(new Map<string, PluginInstallOutcome>())
    const showChecked = (answer: PluginInstallOutcome) => {
        checked.current.set(answer.id, answer)
        setResults(rows => rows && rows.map(row => row.id === answer.id ? answer : row))
    }
    // Group installs put This Mac first. Other Macs has only remote results.
    const localId = otherMacs ? undefined : results?.[0]?.id
    useEffect(() => {
        if (!localId) return
        let latest = 0
        const refresh = async () => {
            const read = ++latest
            const answer = await window.api.checkPluginInstall(token, localId).catch(() => null)
            if (answer && read === latest) showChecked(answer)
        }
        const unsubscribe = window.api.onPluginsChanged(refresh)
        void refresh() // Cover any change between the first snapshot and subscribing.
        return () => {
            latest++
            unsubscribe()
        }
    }, [token, localId])
    const showResults = (rows: PluginInstallOutcome[], omitted: PluginInstallOutcome[]) => {
        setResults([...rows.map(row => checked.current.get(row.id) ?? row), ...omitted])
    }
    useEffect(() => window.api.onPluginInstallProgress((progress) => {
        if (progress.token === token && inFlight.current) showResults(progress.results, inFlight.current)
    }), [token])
    const action = update ? 'Update' : showCount && count ? `Install on ${count} ${count === 1 ? 'Mac' : 'Macs'}` : 'Install'

    const approve = async () => {
        if (restart || unavailable) return
        onSubmit?.()
        inFlight.current = skipped
        setBusy(true)
        setError(null)
        try {
            const result = await window.api.approvePluginInstall(token, choices.length ? choices : undefined)
            if (result.status === 'refused') {
                setRestart(!!result.restart)
                setError(result.message)
            } else if (result.results) showResults(result.results, skipped)
            else onClose(true)
        } catch {
            setError('Could not confirm the install. Check the installed plugins.')
        } finally {
            inFlight.current = null
            setBusy(false)
        }
    }

    const checkAgain = async () => {
        if (!results || checking) return
        setChecking(true)
        try {
            await Promise.all(results.filter((row) => row.check).map(async ({ id }) => {
                const answer = await window.api.checkPluginInstall(token, id).catch(() => null)
                if (answer) showChecked(answer)
            }))
        } finally {
            setChecking(false)
        }
    }

    return (
        <div
            className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60"
            data-testid="plugin-install-dialog"
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    event.stopPropagation()
                    if (!busy || results) onClose(!!results)
                }
            }}
        >
            <div className="w-[640px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-48px)] flex flex-col rounded-lg border border-ds-line bg-ds-surface shadow-2xl" role="dialog" aria-modal="true" aria-label={title}>
                <div className="px-5 pt-4 pb-3 border-b border-ds-line">
                    <div className="flex items-center gap-2">
                        <Puzzle size={16} className="text-violet-300" />
                        <h3 className="text-ds-label font-semibold text-white truncate">
                            {title} <span className="text-ds-ink-2 font-normal">{manifest.version}</span>
                        </h3>
                    </div>
                    <p className="mt-1 text-ds-control text-ds-ink-2 truncate" title={sourceLine(preview)}>
                        <span className="font-mono">{manifest.id}</span> · {sourceLine(preview)}
                        {preview.previousCommit && <> · from {preview.previousCommit.slice(0, 12)}</>}
                    </p>
                    {manifest.description && <p className="mt-2 text-ds-control text-ds-ink">{manifest.description}</p>}
                    {askedByAgent && !results && (
                        <p className="mt-2 text-ds-control text-violet-200" data-testid="plugin-install-asked-by-agent">
                            An agent asked to {update ? 'update' : 'install'} this. Nothing is kept unless you press {update ? 'Update' : 'Install'}.
                        </p>
                    )}
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 space-y-3">
                    {results ? <>
                        <PluginInstallResults results={results} />
                        {results.some((row) => row.message === 'Installing…') && (
                            <p className="text-ds-control text-ds-ink-2">Installation continues if you close this window. Use Other Macs… to see which Macs have the plugin.</p>
                        )}
                    </> : <>
                        {picker}
                        <PluginDetails preview={preview} />
                    </>}
                </div>
                <div className="px-5 py-3 border-t border-ds-line flex items-center gap-2">
                    {problem && <p className="text-ds-control text-ds-danger min-w-0 flex-1 break-words">{problem}</p>}
                    <div className="ml-auto flex gap-2">
                        {results ? <>
                            {results.some((row) => row.check) && (
                                <Button onClick={checkAgain} disabled={checking} data-testid="plugin-install-check-again">
                                    {checking ? 'Checking…' : 'Check again'}
                                </Button>
                            )}
                            <Button onClick={() => onClose(true)} autoFocus variant="primary" data-testid="plugin-install-done">Done</Button>
                        </> : <>
                            <Button onClick={() => onClose(false)} disabled={busy} autoFocus data-testid="plugin-install-cancel">
                                Cancel
                            </Button>
                            <Button onClick={approve} disabled={busy || restart || unavailable || !count || refreshing} variant="primary" data-testid="plugin-install-approve">
                                {busy ? 'Working…' : action}
                            </Button>
                        </>}
                    </div>
                </div>
            </div>
        </div>
    )
}

function PluginDetails({ preview }: { preview: PluginInstallPreview }) {
    const { manifest } = preview
    const update = preview.kind === 'update'
    return (
        <>
            <details className="group rounded border border-amber-500/30 bg-ds-warning-fill" data-testid="plugin-install-warnings-toggle">
                <summary className="flex items-center gap-2 px-2.5 py-2 cursor-pointer select-none list-none text-ds-control text-ds-warning [&::-webkit-details-marker]:hidden">
                    <AlertTriangle size={13} className="shrink-0 text-ds-warning" />
                    <span className="font-medium">
                        {preview.warnings.length} {preview.warnings.length === 1 ? 'warning' : 'warnings'} — read before you {update ? 'update' : 'install'}
                    </span>
                    <ChevronRight size={13} className="ml-auto shrink-0 text-ds-warning transition-transform group-open:rotate-90" />
                </summary>
                <ul className="space-y-1.5 px-2.5 pb-2.5" data-testid="plugin-install-warnings">
                    {preview.warnings.map((warning) => (
                        <li key={warning} className="flex gap-2 text-ds-control text-ds-warning bg-black/20 border border-amber-500/20 rounded px-2.5 py-1.5">
                            <AlertTriangle size={13} className="shrink-0 mt-0.5 text-ds-warning" />
                            <span>{warning}</span>
                        </li>
                    ))}
                </ul>
            </details>
            <div className="text-ds-control text-ds-ink-2 flex flex-wrap gap-x-4 gap-y-1">
                <span>Server: {manifest.server ?? 'none'}</span>
                <span>Panel: {manifest.panel ? manifest.panel.title : 'none'}</span>
                <span>Chat menu: {manifest.mentions ? `${manifest.mentions.trigger} ${manifest.mentions.title}` : 'none'}</span>
            </div>
            {preview.diff !== null && (
                <div>
                    <p className="text-ds-control text-ds-ink-2 mb-1">
                        Changes since your commit{preview.diffTruncated ? ' (cut — read the rest in the repository)' : ''}
                    </p>
                    <pre className="text-ds-meta leading-4 font-mono bg-black/40 border border-ds-line rounded p-2 max-h-[260px] overflow-auto whitespace-pre" data-testid="plugin-install-diff">
                        {preview.diff.split('\n').map((line, index) => (
                            <span key={index} className={line.startsWith('+') && !line.startsWith('+++') ? 'text-ds-success' : line.startsWith('-') && !line.startsWith('---') ? 'text-ds-danger' : 'text-ds-ink-2'}>
                                {line}
                                {'\n'}
                            </span>
                        ))}
                    </pre>
                </div>
            )}
            {!preview.otherMacs && (
                <details className="text-ds-control text-ds-ink-2" open={preview.diff === null}>
                    <summary className="cursor-pointer select-none">
                        {preview.files.length} files · {sizeOf(preview.totalBytes)}
                    </summary>
                    <ul className="mt-1 max-h-[180px] overflow-auto font-mono text-ds-meta text-ds-ink space-y-0.5" data-testid="plugin-install-files">
                        {preview.files.map((file) => (
                            <li key={file.path} className="flex items-center gap-1.5">
                                <FileCode2 size={11} className="shrink-0 text-ds-ink-2" />
                                <span className="truncate">{file.path}</span>
                                <span className="ml-auto text-ds-ink-2 shrink-0">{sizeOf(file.size)}</span>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </>
    )
}
