import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FolderOpen, LockKeyhole, Puzzle, X } from 'lucide-react'
import type { BrowserExtension, ChromeExtensionChoice, ExtensionAction } from '../../../../shared/browser'
import { PREVIEW_BROWSER_EXTENSIONS } from '../../../../shared/preview'
import { hasPrimaryModifier } from '../../utils/platform'
import { PreviewMark } from '../PreviewMark'
import { Button, CopyButton, FindField, ListRow } from '../ui'

const FIND_THRESHOLD = 9
const title = PREVIEW_BROWSER_EXTENSIONS ? <PreviewMark>Extensions</PreviewMark> : 'Extensions'

function Icon({ item }: { item: BrowserExtension }) {
    return item.icon ? <img width={14} height={14} alt="" src={item.icon} /> : <Puzzle size={14} />
}

function ExtensionIdentity({ item }: { item: BrowserExtension }) {
    const { source, extensionId } = item
    return <>
        {source && <div>
            <dt className="font-medium">Source</dt>
            <dd className="flex items-start gap-1 text-ds-ink-2">
                <bdi className="min-w-0 break-all">{source}</bdi>
                {source.startsWith('Folder · ') && <CopyButton className="-my-1.5" label="folder path" value={source.slice('Folder · '.length)} />}
            </dd>
        </div>}
        {extensionId && <div>
            <dt className="font-medium">Extension ID</dt>
            <dd className="flex items-center gap-1 text-ds-ink-2">
                <span className="min-w-0 break-all font-mono">{extensionId}</span>
                <CopyButton className="-my-1.5" label="extension ID" value={extensionId} />
            </dd>
        </div>}
    </>
}

function ExtensionReview({ item }: { item: BrowserExtension }) {
    return <>
        <div className="flex items-center gap-2">
            <Icon item={item} />
            <b className="min-w-0 break-words text-ds-label">{item.name}</b>
            <CopyButton label="extension name" value={item.name} />
            <span className="shrink-0 text-ds-meta text-ds-ink-2">v{item.version}</span>
        </div>
        <dl className="space-y-2">
            <ExtensionIdentity item={item} />
            {([['Permissions', item.required], ['Site access', item.sites], ['Optional access', item.optional]] as const).map(([label, list]) => (
                <div key={label}>
                    <dt className="font-medium">{label}</dt>
                    <dd className="break-words text-ds-ink-2">{list.join(', ') || 'None requested'}</dd>
                </div>
            ))}
        </dl>
        <p className="text-ds-warning">Every enabled extension can see the URLs and titles of all private tabs.</p>
        <p className="text-ds-warning">Only enable extensions you trust. They can read and change forms on matching private pages.</p>
        {[...item.required, ...item.optional].includes('nativeMessaging') && <p>Mac app connections are blocked.</p>}
        {item.blocked && <p className="text-ds-danger">{item.blocked}</p>}
    </>
}

export function BrowserExtensions({ privateTabId }: { privateTabId?: string }) {
    const root = useRef<HTMLDivElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const find = useRef<HTMLInputElement>(null)
    const [open, setOpen] = useState(false)
    const [installed, setInstalled] = useState<BrowserExtension[]>([])
    const [chrome, setChrome] = useState<ChromeExtensionChoice[]>()
    const [review, setReview] = useState<BrowserExtension>()
    const [confirmation, setConfirmation] = useState<BrowserExtension | 'clear-private'>()
    const [expanded, setExpanded] = useState<string | null>(null)
    const [query, setQuery] = useState('')
    const [error, setError] = useState<string>()
    const [busy, setBusy] = useState(false)
    const [notice, setNotice] = useState<string>()
    const [toolbar, setToolbar] = useState<BrowserExtension[]>([])
    const [popupError, setPopupError] = useState<string>()

    useEffect(() => {
        if (!privateTabId) return
        const browser = window.api.browser
        let revision = 0
        const refresh = () => {
            const request = ++revision
            void browser.extensions('toolbar').then(result => {
                if (request === revision && result.ok) setToolbar(result.ok.installed)
            })
        }
        const unsubscribe = browser.onExtensionToolbarChanged(refresh)
        refresh()
        return () => {
            revision++
            unsubscribe()
        }
    }, [privateTabId])

    const openToolbarPopup = async (item: BrowserExtension, button: HTMLButtonElement) => {
        if (!privateTabId) return
        setOpen(false)
        setPopupError(undefined)
        const { right, bottom } = button.getBoundingClientRect()
        const result = await window.api.browser.extensions('popup', item.id, { tabId: privateTabId, right, bottom })
        if (result.error) setPopupError(result.error)
    }

    const confirm = (target?: BrowserExtension | 'clear-private') => {
        setError(undefined)
        setNotice(undefined)
        setConfirmation(target)
    }

    const run = async (action: ExtensionAction, id?: string) => {
        setBusy(true)
        setError(undefined)
        setNotice(action === 'welcome' ? 'Opening 1Password…' : undefined)
        try {
            const result = await window.api.browser.extensions(action, id)
            if (!result.ok) {
                setError(result.error)
                return
            }
            setConfirmation(undefined)
            const rows = result.ok.installed
            setInstalled(rows)
            setChrome(result.ok.chrome)
            setReview(result.ok.review)
            if (action === 'list' || action === 'remove') setExpanded(rows.length === 1 ? rows[0].id : null)
            if (action === 'list' || action === 'chrome' || action === 'choose' || rows.length < FIND_THRESHOLD) setQuery('')
            if (action === 'enable' || action === 'private') setOpen(false)
            if (action === 'disable') setNotice('Saved data kept. Reload private pages to clear extension changes.')
            if (action === 'remove') setNotice('Restart CLI Manager to finish deleting the extension’s data.')
            if (action === 'clear-private') setNotice('Private site data cleared. Reload private pages to refresh sign-ins.')
        } finally {
            if (action === 'welcome') setNotice(undefined)
            setBusy(false)
        }
    }

    useEffect(() => {
        if (!open) {
            setConfirmation(undefined)
            return
        }
        void run('list')
        const outside = (event: Event) => {
            if (!root.current?.contains(event.target as Node)) setOpen(false)
        }
        const keydown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.isComposing || !root.current?.closest('[data-browser-page][data-active]')) return
            if (event.code === 'KeyF' && hasPrimaryModifier(event) && !event.altKey && !event.shiftKey && find.current) {
                event.preventDefault()
                event.stopPropagation()
                find.current.focus()
                find.current.select()
                return
            }
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            if (event.repeat) return
            if (find.current && document.activeElement === find.current && find.current.value) {
                setQuery('')
                return
            }
            setOpen(false)
            trigger.current?.focus()
        }
        document.addEventListener('mousedown', outside)
        document.addEventListener('focusin', outside)
        window.addEventListener('keydown', keydown, true)
        return () => {
            document.removeEventListener('mousedown', outside)
            document.removeEventListener('focusin', outside)
            window.removeEventListener('keydown', keydown, true)
        }
    }, [open])

    useEffect(() => {
        if (!open || !review) return
        return () => { void window.api.browser.extensions('cancel', review.id) }
    }, [open, review])

    const search = query.trim().toLowerCase()
    const matches = (item: ChromeExtensionChoice) => item.name.toLowerCase().includes(search)
    const choices = chrome?.filter(matches)
    const filtered = installed.filter(matches)
    const selected = installed.find(item => item.id === expanded)
    const total = (chrome ?? installed).length
    const rows = selected && !filtered.includes(selected) ? [selected, ...filtered] : filtered

    return (
        <div ref={root} className="relative flex shrink-0 items-center gap-1.5" data-feedback-kit="private" data-feedback-private="">
            {privateTabId && toolbar.map(item => (
                <Button key={item.id} iconOnly aria-label={item.name} title={item.name} aria-haspopup="dialog"
                    data-browser-extension-icon className="!border-0 bg-ds-fill hover:bg-white/10"
                    onClick={event => void openToolbarPopup(item, event.currentTarget)}>
                    <Icon item={item} />
                </Button>
            ))}
            {popupError && <p role="alert" className="absolute right-0 top-full mt-2 z-30 w-56 rounded border border-ds-line bg-ds-surface p-2 text-ds-danger">{popupError}</p>}
            <Button ref={trigger} aria-label="Extensions" aria-expanded={open} aria-haspopup="dialog" title="Extensions"
                className="!border-0 hover:bg-white/10 max-[1149px]:!w-7 max-[1149px]:!px-0"
                onClick={() => { setPopupError(undefined); setOpen(value => !value) }}>
                <Puzzle />
                <span className="hidden min-[1150px]:inline">{title}</span>
            </Button>
            {open && <div role="dialog" aria-label="Browser extensions" data-browser-extensions-panel
                className="absolute top-full right-0 mt-2 z-30 w-[360px] max-w-[80vw] max-h-[75vh] overflow-y-auto rounded-lg border border-ds-line bg-ds-surface shadow-2xl text-ds-control text-ds-ink">
                <div className="flex items-center justify-between px-4 py-3 border-b border-ds-line">
                    <h3 className="text-ds-label font-semibold">{title}</h3>
                    <Button iconOnly aria-label="Close extensions" className="!border-0 hover:bg-white/10" onClick={() => setOpen(false)}><X /></Button>
                </div>
                <fieldset disabled={busy} className="min-w-0 p-4 space-y-3">
                    {!confirmation && !review && total >= FIND_THRESHOLD && (
                        <FindField ref={find} shortcut label="Find extensions" value={query} onChange={setQuery}
                            total={total} matches={choices?.length ?? filtered.length} />
                    )}
                    {confirmation ? <>
                        {confirmation === 'clear-private' ? <>
                            <h4 className="text-ds-label font-medium">Clear site data for all private tabs?</h4>
                            <p>This deletes cookies and local website data and may sign you out. Extensions and regular tabs keep their data.</p>
                        </> : <>
                            <h4 className="break-words text-ds-label font-medium">Remove <bdi>{confirmation.name}</bdi>?</h4>
                            <dl className="space-y-2"><ExtensionIdentity item={confirmation} /></dl>
                            <p>{confirmation.onePassword
                                ? 'This deletes your 1Password sign-in and local vault data in CLI Manager. Your 1Password account stays intact.'
                                : 'This deletes the extension and its saved data in CLI Manager.'}</p>
                            <p className="text-ds-ink-2">Deletion finishes when you restart CLI Manager. Until then, you can’t enable this extension again.</p>
                        </>}
                        <div className="flex justify-end gap-2">
                            <Button autoFocus onClick={() => confirm()}>Cancel</Button>
                            {confirmation === 'clear-private'
                                ? <Button variant="danger" onClick={() => void run('clear-private')}>Clear site data</Button>
                                : <Button variant="danger" onClick={() => void run('remove', confirmation.id)}>Remove extension</Button>}
                        </div>
                    </> : choices ? <>
                        <p className="text-ds-ink-2">Chrome · Default profile · Manifest V3</p>
                        {!total && <p>No compatible folders found. Try choosing a folder instead.</p>}
                        <div className="-mx-3">
                            {choices.map(item => (
                                <ListRow key={item.id} selected={false} title={item.name}
                                    secondary={<>v{item.version}<ChevronRight size={14} /></>}
                                    onClick={() => void run('choose', item.id)}>
                                    {item.name}
                                </ListRow>
                            ))}
                        </div>
                        <Button onClick={() => { setQuery(''); setChrome(undefined); setError(undefined) }}>Back</Button>
                    </> : review ? (
                        <ExtensionReview item={review} />
                    ) : <>
                        {rows.length > 0 && <div className="-mx-3 divide-y divide-ds-line">
                            {rows.map(item => {
                                const active = expanded === item.id
                                const Chevron = active ? ChevronDown : ChevronRight
                                return (
                                    <div key={item.id}>
                                        <div className="flex items-center gap-1 pr-2">
                                            <ListRow selected={active} aria-expanded={active} title={item.name}
                                                leading={<Chevron size={14} />}
                                                secondary={<>v{item.version} · {item.enabled ? 'On in private tabs' : 'Off'}</>}
                                                onClick={() => setExpanded(active ? null : item.id)}>
                                                {item.name}
                                            </ListRow>
                                            <CopyButton label="extension name" value={item.name} />
                                        </div>
                                        {active && <div className="flex flex-wrap items-center gap-2 py-3 pl-[34px] pr-3">
                                            {item.enabled && item.onePassword && <Button onClick={() => void run('welcome', item.id)}>Open 1Password</Button>}
                                            {item.enabled && item.popup && (
                                                <Button aria-label={`Open ${item.name} popup`} onClick={() => void run('popup', item.id)}>
                                                    <Icon item={item} />Open popup
                                                </Button>
                                            )}
                                            {item.enabled ? <Button onClick={() => void run('disable', item.id)}>Disable</Button>
                                                : <Button onClick={() => void run('review', item.id)}>Review</Button>}
                                            <Button variant="danger" onClick={() => confirm(item)}>Remove</Button>
                                        </div>}
                                    </div>
                                )
                            })}
                        </div>}
                        <Button className="w-full" onClick={() => void run('private')}><LockKeyhole />New private tab</Button>
                        <p className="text-ds-ink-2">Sign in inside the 1Password extension. Autofill is still being tested.</p>
                        <div className="flex flex-wrap gap-2">
                            <Button onClick={() => void run('chrome')}>From Chrome</Button>
                            <Button onClick={() => void run('choose')}><FolderOpen />Choose folder</Button>
                        </div>
                        <Button variant="danger" className="!border-0 hover:bg-white/5" onClick={() => confirm('clear-private')}>Clear private site data…</Button>
                    </>}
                    {notice && <p role="status">{notice}</p>}
                    {error && <p role="alert" className="text-ds-danger">{error}</p>}
                    {review && <div className="flex justify-end gap-2">
                        <Button onClick={() => { setReview(undefined); setError(undefined) }}>Cancel</Button>
                        <Button variant="primary" disabled={!!review.blocked} onClick={() => void run('enable', review.id)}>Enable</Button>
                    </div>}
                </fieldset>
            </div>}
        </div>
    )
}
