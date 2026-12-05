import { useRef, useState } from 'react'
import { Github, Search, Star } from 'lucide-react'
import { PLUGIN_BROWSE_QUERY_MAX, PLUGIN_BROWSE_TOPIC, type PluginBrowseItem, type PluginBrowseResult, type PluginBrowseSort, type PluginPreviewResult } from '../../../../shared/plugins'
import { PreviewMark } from '../PreviewMark'

/**
 * Settings › Plugins › Browse (decision 0019). Closed until the person opens it: opening, searching and changing the
 * order are the only times the app asks GitHub — typing, re-renders and installs ask nothing. A row is GitHub's own
 * fields as text, always marked Not reviewed; Install is the GitHub install above (pin, warnings, approval dialog).
 */

const SORTS: { value: PluginBrowseSort; label: string }[] = [
    { value: 'stars', label: 'Most stars' },
    { value: 'updated', label: 'Recently updated' }
]

function BrowseRow({ item, installed, onInstall }: { item: PluginBrowseItem; installed: boolean; onInstall: (repo: string) => Promise<PluginPreviewResult> }) {
    const [reading, setReading] = useState(false)
    const [note, setNote] = useState<string | null>(null)
    const pushed = item.pushedAt ? new Date(item.pushedAt).toLocaleDateString() : null
    return (
        <li className="rounded border border-white/10 bg-black/20 p-3" data-browse-repo={item.repo}>
            <div className="flex items-start gap-3">
                <Github size={15} className="mt-0.5 shrink-0 text-gray-400" />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm text-white truncate" data-testid="plugin-browse-name">{item.name}</span>
                        <span className="text-xs text-gray-500 truncate shrink" data-testid="plugin-browse-owner">{item.owner}</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded shrink-0 text-amber-200 bg-amber-500/10" data-testid="plugin-browse-not-reviewed" title="Listed by its author with a GitHub topic. Nobody has reviewed it.">
                            Not reviewed
                        </span>
                        {item.archived && <span className="text-[11px] px-1.5 py-0.5 rounded shrink-0 text-gray-400 bg-white/5">Archived</span>}
                    </div>
                    {item.description && <p className="mt-1 text-xs text-gray-400 break-words" data-testid="plugin-browse-description">{item.description}</p>}
                    <p className="mt-1 text-[11px] text-gray-500 flex items-center gap-2">
                        <span className="flex items-center gap-0.5" data-testid="plugin-browse-stars"><Star size={10} /> {item.stars}</span>
                        {pushed && <span data-testid="plugin-browse-pushed">pushed {pushed}</span>}
                        <span className="font-mono truncate">github.com/{item.repo}</span>
                    </p>
                    {note && <p className="mt-1 text-xs text-red-300" data-testid="plugin-browse-note">{note}</p>}
                </div>
                {installed ? (
                    <span className="text-[11px] px-2 py-1 rounded shrink-0 text-emerald-300 bg-emerald-500/10" data-testid="plugin-browse-installed">Installed</span>
                ) : (
                    <button
                        type="button"
                        disabled={reading}
                        onClick={() => {
                            setReading(true)
                            setNote(null)
                            void onInstall(item.repo)
                                .then((answer) => setNote(answer.status === 'refused' ? answer.message : null))
                                .finally(() => setReading(false))
                        }}
                        className="text-[11px] px-2 py-1 rounded shrink-0 bg-white/10 hover:bg-white/15 text-gray-200 disabled:opacity-50"
                        data-testid="plugin-browse-install"
                        title="Clone it, pin one commit and show what it would run — nothing is kept until you approve"
                    >
                        {reading ? 'Reading…' : 'Install…'}
                    </button>
                )}
            </div>
        </li>
    )
}

export function PluginBrowse({ installed, onInstall }: { installed: Set<string>; onInstall: (repo: string) => Promise<PluginPreviewResult> }) {
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState('')
    const [sort, setSort] = useState<PluginBrowseSort>('stars')
    const [loading, setLoading] = useState(false)
    const [result, setResult] = useState<PluginBrowseResult | null>(null)
    // only the newest search's answer is shown — an older one that arrives late is dropped
    const latest = useRef(0)
    // the search on its way (words and order): Enter again on the same one asks GitHub nothing more — the Search
    // button is no longer disabled while a search runs, so this keeps a held or repeated Enter to one request
    const inFlight = useRef<string | null>(null)

    const search = (typed: string, order: PluginBrowseSort): void => {
        const key = `${order}\n${typed}`
        if (inFlight.current === key) return
        inFlight.current = key
        const ticket = ++latest.current
        setLoading(true)
        void window.api
            .browsePlugins(typed, order)
            .then((answer) => {
                if (ticket === latest.current) setResult(answer)
            })
            .finally(() => {
                if (ticket !== latest.current) return
                inFlight.current = null
                setLoading(false)
            })
    }

    return (
        <div className="mb-6 pb-6 border-b border-white/10 space-y-3" data-testid="plugin-browse" data-open={open ? 'true' : 'false'}>
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h3 className="text-sm font-semibold text-white mb-1"><PreviewMark>Browse</PreviewMark></h3>
                    <p className="text-xs text-gray-400">
                        Public GitHub repositories tagged <span className="font-mono">{PLUGIN_BROWSE_TOPIC}</span>. Their authors list them; nobody reviews
                        them. Opening this or searching asks api.github.com, without signing in.
                    </p>
                </div>
                <button
                    type="button"
                    onClick={() => {
                        if (open) {
                            latest.current++
                            inFlight.current = null
                            setOpen(false)
                            setLoading(false)
                            return
                        }
                        setOpen(true)
                        search(query, sort)
                    }}
                    className="px-3 py-1.5 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 flex items-center gap-1.5 shrink-0"
                    data-testid="plugin-browse-open"
                >
                    <Search size={13} /> {open ? 'Hide' : 'Find plugins'}
                </button>
            </div>
            {open && (
                <>
                    <form
                        className="flex gap-2"
                        onSubmit={(event) => {
                            event.preventDefault()
                            search(query, sort)
                        }}
                    >
                        <input
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            // Esc clears the words first; the next Esc leaves the Plugins tab (#261 review N3)
                            onKeyDown={(event) => {
                                if (event.key !== 'Escape' || event.nativeEvent.isComposing || !query) return
                                event.preventDefault()
                                setQuery('')
                            }}
                            maxLength={PLUGIN_BROWSE_QUERY_MAX}
                            placeholder="Words to search for (optional)"
                            spellCheck={false}
                            className="flex-1 min-w-0 px-2 py-1.5 text-xs rounded bg-black/30 border border-white/10 text-gray-200 placeholder:text-gray-600 focus:outline-none focus:border-violet-500/60"
                            data-testid="plugin-browse-query"
                        />
                        <select
                            value={sort}
                            onChange={(event) => {
                                const order = event.target.value === 'updated' ? 'updated' : 'stars'
                                setSort(order)
                                search(query, order)
                            }}
                            className="px-2 py-1.5 text-xs rounded bg-black/30 border border-white/10 text-gray-200 focus:outline-none"
                            data-testid="plugin-browse-sort"
                            aria-label="Order"
                        >
                            {SORTS.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </select>
                        <button
                            type="submit"
                            // never disabled while a search runs: a disabled default button blocks the form's Enter, so a
                            // new search typed meanwhile was ignored (report c34dad78). The newest ticket wins (`latest`).
                            aria-busy={loading}
                            className="px-3 py-1.5 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 aria-busy:opacity-50" data-testid="plugin-browse-search">
                            Search
                        </button>
                    </form>
                    {loading && <p className="text-xs text-gray-400" data-testid="plugin-browse-status">Searching GitHub…</p>}
                    {!loading && result?.status === 'error' && (
                        <p className="text-xs text-amber-200" data-testid="plugin-browse-error" data-reason={result.reason}>{result.message}</p>
                    )}
                    {!loading && result?.status === 'ok' && (
                        <>
                            <p className="text-[11px] text-gray-500" data-testid="plugin-browse-count">
                                {result.total === 0 ? 'No plugins found.' : `${result.total} found${result.total > result.items.length ? ` — showing ${result.items.length}` : ''}.`}
                                {result.incomplete && ' GitHub says this list may be incomplete.'}
                            </p>
                            {result.items.length > 0 && (
                                <ul className="space-y-2">
                                    {result.items.map((item) => (
                                        <BrowseRow key={item.repo} item={item} installed={installed.has(item.repo.toLowerCase())} onInstall={onInstall} />
                                    ))}
                                </ul>
                            )}
                        </>
                    )}
                </>
            )}
        </div>
    )
}
