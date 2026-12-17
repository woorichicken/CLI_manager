import { useEffect, useRef, useState } from 'react'
import { KeyRound } from 'lucide-react'
import type { BrowserCookieSource } from '../../../../shared/browser'

function hostOf(url: string | undefined): string {
    try {
        return url && /^https?:/.test(url) ? new URL(url).hostname.replace(/^www\./, '') : ''
    } catch {
        return ''
    }
}

export function LoginImport({ currentUrl, onReload }: { currentUrl?: string; onReload?: () => void }) {
    const [open, setOpen] = useState(false)
    const [sources, setSources] = useState<BrowserCookieSource[] | null>(null)
    const [sourceId, setSourceId] = useState('')
    const [domains, setDomains] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [confirmClear, setConfirmClear] = useState(false)
    const [importedSome, setImportedSome] = useState(false)
    const root = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!open) return
        setMessage(null)
        setImportedSome(false)
        setConfirmClear(false)
        setDomains((current) => current || hostOf(currentUrl))
        void window.api.browser.cookieSources().then((result) => {
            const list = result.ok ?? []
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
            window.removeEventListener('mousedown', outside)
            window.removeEventListener('keydown', escape, true)
            document.removeEventListener('focusin', intoPage)
        }
    }, [open, currentUrl])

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
                onClick={() => setOpen((value) => !value)}
                className={`h-7 px-2 flex items-center gap-1 rounded text-xs ${open ? 'bg-white/10 text-white' : 'text-gray-300 hover:bg-white/10'}`}
                title="Bring your logins from Chrome, Edge, Brave or Arc into this Browser"
            >
                <KeyRound size={13} />
                <span className="hidden min-[1100px]:inline">Logins</span>
            </button>
            {open && (
                <div data-browser-logins-panel className="absolute right-0 top-8 z-30 w-[340px] rounded-lg border border-white/15 bg-[#1b1d24] shadow-2xl p-3 flex flex-col gap-2 text-xs text-gray-300">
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
                            await window.api.browser.clearCookies()
                            setConfirmClear(false)
                            setMessage('Signed out of every site in this Browser.')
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
