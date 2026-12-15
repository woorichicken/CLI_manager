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

/**
 * «Logins» (decision 0025): copies one Chromium profile's cookies for the sites the person names into the Browser's own
 * store, once. macOS asks for the Keychain first. Google sign-in does not move — sign in to Google in the tab itself.
 */
export function LoginImport({ currentUrl }: { currentUrl?: string }) {
    const [open, setOpen] = useState(false)
    const [sources, setSources] = useState<BrowserCookieSource[] | null>(null)
    const [sourceId, setSourceId] = useState('')
    const [domains, setDomains] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [confirmClear, setConfirmClear] = useState(false)
    const root = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!open) return
        setMessage(null)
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
        window.addEventListener('mousedown', outside)
        return () => window.removeEventListener('mousedown', outside)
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
        const notes = [`Imported ${imported} cookie${imported === 1 ? '' : 's'} for ${result.ok.domains.join(', ')}.`]
        if (skippedGoogle) notes.push(`Google sign-in is not moved (${skippedGoogle}) — sign in to Google in the tab.`)
        if (failed) notes.push(`${failed} could not be read.`)
        notes.push('Reload the tab.')
        setMessage(notes.join(' '))
    }

    return (
        <div className="relative shrink-0" ref={root}>
            <button
                type="button"
                data-browser-logins
                onClick={() => setOpen((value) => !value)}
                className={`h-7 px-2 flex items-center gap-1 rounded text-xs ${open ? 'bg-white/10 text-white' : 'text-gray-300 hover:bg-white/10'}`}
                title="Bring your logins from Chrome, Edge, Brave or Arc into this Browser"
            >
                <KeyRound size={13} />
                Logins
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
