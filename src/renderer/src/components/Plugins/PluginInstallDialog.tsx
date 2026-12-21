import { AlertTriangle, ChevronRight, FileCode2, Puzzle } from 'lucide-react'
import type { PluginInstallPreview } from '../../../../shared/plugins'

interface PluginInstallDialogProps {
    preview: PluginInstallPreview
    busy: boolean
    error: string | null
    onApprove: () => void
    onCancel: () => void
    /** an agent asked for this through the Control API (POST /v1/plugins/install) */
    askedByAgent?: boolean
}

const sizeOf = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

const sourceLine = (preview: PluginInstallPreview): string =>
    preview.source.kind === 'folder' ? preview.source.path : `github.com/${preview.source.repo} @ ${preview.source.commit.slice(0, 12)}`

/**
 * What a plugin is before it is kept (decision 0016): the manifest, the warnings first (folded under one line that
 * counts them — review 11-29), the files — and on an update,
 * the diff from the commit the person has. Nothing is kept until Install / Update.
 */
export function PluginInstallDialog({ preview, busy, error, onApprove, onCancel, askedByAgent = false }: PluginInstallDialogProps) {
    const { manifest } = preview
    const update = preview.kind === 'update'
    return (
        <div
            className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60"
            data-testid="plugin-install-dialog"
            onKeyDown={(event) => {
                if (event.key === 'Escape' && !busy) {
                    event.stopPropagation()
                    onCancel()
                }
            }}
        >
            <div className="w-[640px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-48px)] flex flex-col rounded-lg border border-white/10 bg-[#1e1e20] shadow-2xl" role="dialog" aria-modal="true" aria-label={`${update ? 'Update' : 'Install'} ${manifest.name}`}>
                <div className="px-5 pt-4 pb-3 border-b border-white/10">
                    <div className="flex items-center gap-2">
                        <Puzzle size={16} className="text-violet-300" />
                        <h3 className="text-sm font-semibold text-white truncate">
                            {update ? 'Update' : 'Install'} {manifest.name} <span className="text-gray-500 font-normal">{manifest.version}</span>
                        </h3>
                    </div>
                    <p className="mt-1 text-xs text-gray-400 truncate" title={sourceLine(preview)}>
                        <span className="font-mono">{manifest.id}</span> · {sourceLine(preview)}
                        {preview.previousCommit && <> · from {preview.previousCommit.slice(0, 12)}</>}
                    </p>
                    {manifest.description && <p className="mt-2 text-xs text-gray-300">{manifest.description}</p>}
                    {askedByAgent && (
                        <p className="mt-2 text-xs text-violet-200" data-testid="plugin-install-asked-by-agent">
                            An agent asked to {update ? 'update' : 'install'} this. Nothing is kept unless you press {update ? 'Update' : 'Install'}.
                        </p>
                    )}
                </div>
                <div className="flex-1 min-h-0 overflow-y-auto px-5 py-3 space-y-3">
                    {/* review 11-29 P-1: one line that says how many warnings there are; opening it shows them */}
                    <details className="group rounded border border-amber-500/30 bg-amber-500/10" data-testid="plugin-install-warnings-toggle">
                        <summary className="flex items-center gap-2 px-2.5 py-2 cursor-pointer select-none list-none text-xs text-amber-200 [&::-webkit-details-marker]:hidden">
                            <AlertTriangle size={13} className="shrink-0 text-amber-400" />
                            <span className="font-medium">
                                {preview.warnings.length} {preview.warnings.length === 1 ? 'warning' : 'warnings'} — read before you {update ? 'update' : 'install'}
                            </span>
                            <ChevronRight size={13} className="ml-auto shrink-0 text-amber-300/80 transition-transform group-open:rotate-90" />
                        </summary>
                        <ul className="space-y-1.5 px-2.5 pb-2.5" data-testid="plugin-install-warnings">
                            {preview.warnings.map((warning) => (
                                <li key={warning} className="flex gap-2 text-xs text-amber-200/90 bg-black/20 border border-amber-500/20 rounded px-2.5 py-1.5">
                                    <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-400" />
                                    <span>{warning}</span>
                                </li>
                            ))}
                        </ul>
                    </details>
                    <div className="text-xs text-gray-400 flex flex-wrap gap-x-4 gap-y-1">
                        <span>Server: {manifest.server ?? 'none'}</span>
                        <span>Panel: {manifest.panel ? manifest.panel.title : 'none'}</span>
                        <span>Chat menu: {manifest.mentions ? `${manifest.mentions.trigger} ${manifest.mentions.title}` : 'none'}</span>
                    </div>
                    {preview.diff !== null && (
                        <div>
                            <p className="text-xs text-gray-400 mb-1">
                                Changes since your commit{preview.diffTruncated ? ' (cut — read the rest in the repository)' : ''}
                            </p>
                            <pre className="text-[11px] leading-4 font-mono bg-black/40 border border-white/10 rounded p-2 max-h-[260px] overflow-auto whitespace-pre" data-testid="plugin-install-diff">
                                {preview.diff.split('\n').map((line, index) => (
                                    <span key={index} className={line.startsWith('+') && !line.startsWith('+++') ? 'text-emerald-300' : line.startsWith('-') && !line.startsWith('---') ? 'text-red-300' : 'text-gray-400'}>
                                        {line}
                                        {'\n'}
                                    </span>
                                ))}
                            </pre>
                        </div>
                    )}
                    <details className="text-xs text-gray-400" open={preview.diff === null}>
                        <summary className="cursor-pointer select-none">
                            {preview.files.length} files · {sizeOf(preview.totalBytes)}
                        </summary>
                        <ul className="mt-1 max-h-[180px] overflow-auto font-mono text-[11px] text-gray-300 space-y-0.5" data-testid="plugin-install-files">
                            {preview.files.map((file) => (
                                <li key={file.path} className="flex items-center gap-1.5">
                                    <FileCode2 size={11} className="shrink-0 text-gray-500" />
                                    <span className="truncate">{file.path}</span>
                                    <span className="ml-auto text-gray-500 shrink-0">{sizeOf(file.size)}</span>
                                </li>
                            ))}
                        </ul>
                    </details>
                </div>
                <div className="px-5 py-3 border-t border-white/10 flex items-center gap-2">
                    {error && <p className="text-xs text-red-300 flex-1 truncate" title={error}>{error}</p>}
                    <div className="ml-auto flex gap-2">
                        <button type="button" onClick={onCancel} disabled={busy} autoFocus className="px-3 py-1.5 text-sm rounded bg-white/10 hover:bg-white/15 text-gray-200 disabled:opacity-50" data-testid="plugin-install-cancel">
                            Cancel
                        </button>
                        <button type="button" onClick={onApprove} disabled={busy} className="px-3 py-1.5 text-sm rounded bg-violet-600 hover:bg-violet-500 text-white disabled:opacity-50" data-testid="plugin-install-approve">
                            {busy ? 'Working…' : update ? 'Update' : 'Install'}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    )
}
