import { useEffect, useMemo, useRef, useState } from 'react'
import { KeyRound, X } from 'lucide-react'
import { browserLoginHostname, type BrowserCookieSource, type BrowserLoginHint, type BrowserLoginOutcome } from '../../../../shared/browser'
import { Button, Select } from '../ui'

const PRIVATE_FEEDBACK = { 'data-feedback-kit': 'private', 'data-feedback-private': '' }

export function LoginImport({ open, setOpen, currentUrl, onReload, suggestionsEnabled, onToggleSuggestions, onClear }: {
    open: boolean
    setOpen: (open: boolean) => void
    currentUrl?: string
    onReload?: () => void
    suggestionsEnabled: boolean | null
    onToggleSuggestions: (enabled: boolean) => Promise<boolean>
    onClear: () => void
}) {
    const [sources, setSources] = useState<BrowserCookieSource[] | null>(null)
    const [sourceId, setSourceId] = useState('')
    const [domains, setDomains] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [confirmClear, setConfirmClear] = useState(false)
    const [importedSome, setImportedSome] = useState(false)
    const [updatingSuggestions, setUpdatingSuggestions] = useState(false)
    const root = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!open) return
        setMessage(null)
        setImportedSome(false)
        setConfirmClear(false)
        let active = true
        void window.api.browser.cookieSources(browserLoginHostname(currentUrl)).then((result) => {
            if (!active) return
            const list = result.ok?.sources ?? []
            setDomains((current) => current || result.ok?.defaultHost || '')
            setSources(list)
            setSourceId((current) => current || list[0]?.id || '')
        })
        const outside = (event: MouseEvent): void => {
            if (root.current && !root.current.contains(event.target as Node)) setOpen(false)
        }
        const escape = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
        }
        // a click into the page never reaches this document as a mousedown: the page's <webview> takes the focus instead
        const intoPage = (event: FocusEvent): void => {
            if ((event.target as Element | null)?.tagName === 'WEBVIEW') setOpen(false)
        }
        window.addEventListener('mousedown', outside)
        window.addEventListener('keydown', escape, true)
        document.addEventListener('focusin', intoPage)
        return () => {
            active = false
            window.removeEventListener('mousedown', outside)
            window.removeEventListener('keydown', escape, true)
            document.removeEventListener('focusin', intoPage)
        }
    }, [open, currentUrl, setOpen])

    const run = async (): Promise<void> => {
        setBusy(true)
        setMessage('Waiting for the Keychain…')
        const result = await window.api.browser.importCookies(sourceId, domains.split(/[\s,]+/))
        setBusy(false)
        if (result.error || !result.ok) {
            setMessage(result.error ?? 'Could not import.')
            return
        }
        const { imported, skippedGoogle, failed } = result.ok
        const missing = result.ok.domains.filter((domain) => !result.ok!.movedDomains.includes(domain) && !/(^|\.)google\.com$/i.test(domain))
        const notes = [imported ? `Imported ${imported} cookie${imported === 1 ? '' : 's'} for ${result.ok.movedDomains.join(', ')}.` : 'No cookies were found for those sites.']
        if (imported && missing.length) notes.push(`None for ${missing.join(', ')}.`)
        if (skippedGoogle) notes.push(`Google sign-in is not moved (${skippedGoogle}) — sign in to Google in the tab.`)
        if (failed) notes.push(`${failed} could not be read.`)
        setImportedSome(imported > 0)
        setMessage(notes.join(' '))
    }

    return (
        <div className="relative shrink-0" ref={root}>
            <button
                type="button"
                data-browser-logins
                aria-label="Logins"
                onClick={() => setOpen(!open)}
                className={`h-7 px-2 flex items-center gap-1 rounded text-xs ${open ? 'bg-white/10 text-white' : 'text-gray-300 hover:bg-white/10'}`}
                title="Bring your logins from Chrome, Edge, Brave or Arc into this Browser"
            >
                <KeyRound size={13} />
                <span className="hidden min-[1100px]:inline">Logins</span>
            </button>
            {open && (
                <div {...PRIVATE_FEEDBACK} data-browser-logins-panel className="absolute right-0 top-8 z-30 w-[340px] rounded-lg border border-white/15 bg-[#1b1d24] shadow-2xl p-3 flex flex-col gap-2 text-xs text-gray-300">
                    <div className="font-medium text-gray-200">Import logins</div>
                    {sources && sources.length === 0 ? (
                        <p className="text-gray-500" data-browser-logins-none>No Chrome, Edge, Brave or Arc profile found on this Mac.</p>
                    ) : (
                        <>
                            <select data-browser-logins-source value={sourceId} onChange={(event) => setSourceId(event.target.value)} className="h-7 rounded bg-black/30 border border-white/10 px-1">
                                {(sources ?? []).map((source) => <option key={source.id} value={source.id}>{source.label}</option>)}
                            </select>
                            <input
                                data-browser-logins-domains
                                value={domains}
                                onChange={(event) => setDomains(event.target.value)}
                                placeholder="Sites, like github.com, linear.app"
                                className="h-7 rounded bg-black/30 border border-white/10 px-2 outline-none focus:border-blue-500/60"
                            />
                            <p className="text-gray-500">Copied once, only for these sites. macOS asks for your Keychain first. Google sign-in does not move.</p>
                            <p data-browser-logins-scope className="text-amber-300/90">Every agent session can then use these sites as you, in any Browser tab.</p>
                            <button
                                type="button"
                                data-browser-logins-import
                                disabled={busy || !sourceId || !domains.trim()}
                                onClick={() => void run()}
                                className="h-7 rounded bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40"
                            >
                                Import
                            </button>
                        </>
                    )}
                    <label className="flex items-center gap-2 pt-2 border-t border-white/10">
                        <input
                            type="checkbox"
                            data-browser-login-hint-setting
                            checked={suggestionsEnabled ?? false}
                            disabled={suggestionsEnabled === null || updatingSuggestions}
                            aria-describedby="browser-login-hint-reset"
                            onChange={async (event) => {
                                if (!event.nativeEvent.isTrusted) return
                                const enabled = event.currentTarget.checked
                                setUpdatingSuggestions(true)
                                if (!await onToggleSuggestions(enabled)) setMessage('Could not change Chrome login suggestions.')
                                setUpdatingSuggestions(false)
                            }}
                            className="accent-blue-500"
                        />
                        Suggest Chrome logins
                    </label>
                    <p id="browser-login-hint-reset" className="text-gray-400">Turn off and back on to clear skipped sites.</p>
                    {message && <p data-browser-logins-message className="text-gray-300">{message}</p>}
                    {importedSome && onReload && (
                        <button type="button" data-browser-logins-reload onClick={onReload} className="h-7 rounded border border-white/15 text-gray-200 hover:bg-white/10">
                            Reload the tab to use them
                        </button>
                    )}
                    <button
                        type="button"
                        data-browser-clear-cookies
                        onClick={async () => {
                            if (!confirmClear) {
                                setConfirmClear(true)
                                return
                            }
                            const result = await window.api.browser.clearCookies()
                            setConfirmClear(false)
                            if (result.ok) {
                                onClear()
                                setImportedSome(false)
                                setMessage('Signed out of every site in this Browser. Chrome suggestion settings and skipped sites are kept.')
                            } else {
                                setMessage('Could not clear cookies.')
                            }
                        }}
                        className="h-7 rounded text-red-300 hover:bg-red-500/10"
                    >
                        {confirmClear ? 'Press again to clear every cookie' : 'Clear cookies…'}
                    </button>
                </div>
            )}
        </div>
    )
}

const LOGIN_OUTCOME: Record<BrowserLoginOutcome, string> = {
    loaded: 'Chrome login copied.',
    'still-sign-in': 'This site still asks you to sign in. Sign in here to continue.',
    'could-not-verify': 'Login copied. Check this page to see if you’re signed in.'
}
const AGENT_LOGIN_SCOPE = 'Every agent session can use this site as you.'

const LOGIN_SUCCESS_MS = 4_000

export function BrowserLoginSuggestion({ tabId, url, loading, hidden, onClose }: {
    tabId: string
    url: string
    loading: boolean
    hidden: boolean
    onClose: () => void
}) {
    const page = useMemo(() => ({ url, loading }), [url, loading])
    const currentPage = useRef(page)
    currentPage.current = page
    const [offer, setOffer] = useState<{ page: typeof page; hint: BrowserLoginHint } | null>(null)
    const [selectedId, setSelectedId] = useState('')
    const [busy, setBusy] = useState(false)
    const [status, setStatus] = useState<{ url: string; message: string; closed?: boolean; outcome?: BrowserLoginOutcome } | null>(null)
    const currentStatus = status?.url === url ? status : null
    const hint = offer?.page === page && !currentStatus ? offer.hint : null
    const profile = hint?.profiles.find((entry) => entry.id === selectedId) ?? hint?.profiles[0]

    useEffect(() => {
        setStatus((previous) => previous?.url === url ? previous : null)
    }, [url])

    useEffect(() => {
        if (currentStatus?.outcome !== 'loaded' || currentStatus.closed) return
        const timer = window.setTimeout(() => setStatus({ ...currentStatus, closed: true }), LOGIN_SUCCESS_MS)
        return () => window.clearTimeout(timer)
    }, [currentStatus])

    useEffect(() => {
        if (page.loading || busy || currentStatus) return
        let current = true
        void window.api.browser.loginHint(tabId).then((result) => {
            if (!current || currentPage.current !== page) return
            setSelectedId(result.ok?.profiles[0]?.id ?? '')
            setOffer(result.ok ? { page, hint: result.ok } : null)
        }).catch(() => {
            if (current && currentPage.current === page) setOffer(null)
        })
        return () => { current = false }
    }, [page, busy, currentStatus, tabId])

    const useLogin = async (): Promise<void> => {
        if (!hint || !profile || busy) return
        setBusy(true)
        setOffer(null)
        const outcome = await window.api.browser.useLoginHint(tabId, hint.id, profile.id).catch(() => null)
        if (outcome?.ok) {
            setStatus({ url: currentPage.current.url, message: LOGIN_OUTCOME[outcome.ok], outcome: outcome.ok })
        } else if (currentPage.current === page) {
            setStatus({ url, message: outcome?.error ?? 'Could not use the Chrome login. Sign in here to continue.' })
        }
        setBusy(false)
    }
    const dismiss = async (): Promise<void> => {
        if (!hint || busy) return
        setStatus({ url, message: '', closed: true })
        setOffer(null)
        const result = await window.api.browser.dismissLoginHint(tabId, hint.id).catch(() => null)
        if (!result?.ok && currentPage.current === page) {
            setStatus({ url, message: 'Could not save this suggestion preference.' })
        }
    }

    if (hidden || currentStatus?.closed || (!busy && !currentStatus && (!hint || !profile))) return null
    const shared = profile?.sharedDomains.join(', ')
    const cookieScope = shared
        ? `Copies cookies sent to this page, including ${shared}. Matching subdomains can also receive those shared cookies.`
        : 'Copies cookies sent to this page.'

    return (
        <div
            {...PRIVATE_FEEDBACK}
            data-browser-login-card
            data-browser-login-hint={hint ? true : undefined}
            data-browser-login-hint-status={busy || currentStatus ? true : undefined}
            role={hint ? 'group' : 'status'}
            aria-label="Chrome login"
            className="absolute top-3 right-3 z-10 w-80 max-w-[calc(100%-24px)] max-h-[calc(100%-24px)] overflow-auto rounded-lg border border-white/15 bg-ds-surface p-3 shadow-2xl text-xs text-gray-200 break-words"
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
                event.stopPropagation()
                if (event.target instanceof HTMLSelectElement && event.target.matches(':open')) return
                event.preventDefault()
                if (event.nativeEvent.isTrusted && !event.repeat && !busy) onClose()
            }}
        >
            <div className="flex items-start gap-2">
                <KeyRound size={14} className="mt-0.5 shrink-0 text-sky-300" aria-hidden />
                <p className="min-w-0 grow">
                    {hint && profile ? (
                        <>Chrome may be signed in to <b>{hint.host}</b>{hint.profiles.length === 1 && <> — <b>{profile.label}</b></>}</>
                    ) : busy ? 'Using the Chrome login…' : currentStatus?.message}
                </p>
                {!busy && (
                    <Button
                        iconOnly
                        data-browser-login-hint-close
                        aria-label={hint ? 'Close login suggestion for now' : 'Close login message'}
                        onClick={(event) => { if (event.nativeEvent.isTrusted) onClose() }}
                        className="-m-1.5 !border-0 !text-ds-ink-2 hover:bg-white/10 hover:!text-ds-ink"
                    >
                        <X size={14} aria-hidden />
                    </Button>
                )}
            </div>
            {hint && profile && hint.profiles.length > 1 && (
                <Select
                    aria-label="Chrome profile"
                    data-browser-login-hint-profile
                    className="mt-2"
                    value={profile.id}
                    onChange={(event) => setSelectedId(event.target.value)}
                >
                    {hint.profiles.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </Select>
            )}
            {(hint || currentStatus?.outcome) && (
                <p className="mt-2 text-amber-300">
                    {hint || currentStatus?.outcome === 'loaded' ? AGENT_LOGIN_SCOPE : 'Copied cookies are shared with every agent session.'}
                </p>
            )}
            {hint && profile && (
                <>
                    <details key={profile.id} className="mt-1">
                        <summary className="cursor-pointer text-sky-200" title={cookieScope}>Cookie scope</summary>
                        <p className="mt-1 text-gray-400">{cookieScope}</p>
                    </details>
                    <div className="mt-3 flex flex-wrap justify-end gap-2">
                        <Button
                            data-browser-login-hint-dismiss
                            onClick={(event) => { if (event.nativeEvent.isTrusted) void dismiss() }}
                        >
                            Not for this site
                        </Button>
                        <Button
                            variant="primary"
                            data-browser-login-hint-use
                            title={`${cookieScope} macOS may ask for your Keychain.`}
                            onClick={(event) => { if (event.nativeEvent.isTrusted) void useLogin() }}
                        >
                            Use that login
                        </Button>
                    </div>
                </>
            )}
        </div>
    )
}
