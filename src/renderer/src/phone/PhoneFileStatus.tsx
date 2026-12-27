import { useEffect, useState } from 'react'
import { Clock, FileQuestion, RotateCw, ShieldAlert, WifiOff } from 'lucide-react'
import { PHONE_API, type PhoneDocOpened, type PhoneDocRefused, type PhoneFileInfo } from '../../../shared/phone'
import { getJson, postJson } from './api'
import type { PhoneDockDocTarget, PhoneFileTarget } from './PhoneFilePanel'

type Target = PhoneFileTarget | PhoneDockDocTarget
type Waiting = { state: 'loading' } | { state: 'offline' } | { state: 'refused'; refused: PhoneDocRefused }
type Loaded<T> = Waiting | { state: 'ok'; data: T; imageUrl?: string }
type Panel<T> = { loaded: Loaded<T>; retry: () => void; offline: () => void }
type FileResponse = PhoneFileInfo | PhoneDocOpened | PhoneDocRefused

function readFile(target: Target, mode: 'doc' | 'file', signal: AbortSignal): Promise<FileResponse> {
    if ('dock' in target) return postJson(PHONE_API.docOpen, { dock: target.dock }, { signal })
    const body = { session: target.sessionId, path: target.path }
    if (target.remoteHost) return postJson(PHONE_API.remoteFile, { ...body, document: mode === 'doc' }, { signal })
    if (mode === 'doc') return postJson(PHONE_API.docOpen, body, { signal })
    return getJson(`${PHONE_API.file}?${new URLSearchParams(body)}`, { signal })
}

export function usePhoneFile(target: PhoneFileTarget, mode: 'file'): Panel<PhoneFileInfo>
export function usePhoneFile(target: Target, mode: 'doc'): Panel<PhoneDocOpened>
export function usePhoneFile(target: Target, mode: 'file' | 'doc'): Panel<PhoneFileInfo | PhoneDocOpened> {
    const [loaded, setLoaded] = useState<Loaded<PhoneFileInfo | PhoneDocOpened>>({ state: 'loading' })
    const [attempt, setAttempt] = useState(0)
    useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        let imageUrl: string | undefined
        queueMicrotask(async () => {
            if (signal.aborted) return
            try {
                const body = await readFile(target, mode, signal)
                if (signal.aborted) return
                if (body.status === 'refused') return setLoaded({ state: 'refused', refused: body })
                if (body.status !== 'ok' || ('url' in body) !== (mode === 'doc')) return setLoaded({ state: 'offline' })
                if ('remoteHost' in target && target.remoteHost && 'kind' in body && body.kind === 'image') {
                    const response = await fetch(body.rawUrl, { signal, credentials: 'same-origin' })
                    if (signal.aborted) return
                    if (response.status === 429) {
                        const message = 'Another file is being transferred. Try again in a moment.'
                        return setLoaded({ state: 'refused', refused: { status: 'refused', reason: 'busy', message } })
                    }
                    if (!response.ok) return setLoaded({ state: 'offline' })
                    const image = await response.blob()
                    if (signal.aborted) return
                    imageUrl = URL.createObjectURL(image)
                }
                setLoaded({ state: 'ok', data: body, imageUrl })
            } catch {
                if (!signal.aborted) setLoaded({ state: 'offline' })
            }
        })
        return () => {
            controller.abort()
            if (imageUrl) URL.revokeObjectURL(imageUrl)
        }
    }, [target, mode, attempt])
    const retry = () => {
        setLoaded({ state: 'loading' })
        setAttempt(attempt + 1)
    }
    return { loaded, retry, offline: () => setLoaded({ state: 'offline' }) }
}

export function PhoneFileStatus({ target, mode, loaded, retry }: { target: Target; mode: 'doc' | 'file'; loaded: Waiting; retry: () => void }) {
    const host = 'remoteHost' in target ? target.remoteHost : undefined
    const path = 'path' in target ? target.path : target.title
    const shown = host ? path.split('/').pop() : path
    const prefix = `phone-${mode}`
    if (loaded.state === 'loading') {
        if (!host) return <p className="phone-file-center phone-file-note" data-testid={`${prefix}-loading`}>Reading from the Mac…</p>
        return (
            <div className="phone-file-center" role="status" data-testid={`${prefix}-loading`}>
                <span className="phone-spinner" aria-hidden="true" />
                <p className="phone-file-big">Fetching {mode === 'doc' ? 'document' : 'file'} from {host}…</p>
                <p className="phone-file-note">{shown}</p>
            </div>
        )
    }
    if (loaded.state === 'offline' || loaded.refused.reason === 'unreachable') {
        const unreachableHost = loaded.state === 'refused' && host
        return (
            <div className="phone-file-center" role="status" data-testid={`${prefix}-offline`}>
                {unreachableHost && <WifiOff size={24} aria-hidden="true" />}
                <p className="phone-file-big">{unreachableHost ? `Can’t reach ${unreachableHost}` : 'The Mac is not answering'}</p>
                {unreachableHost ? <p className="phone-file-note">Check that the Mac is on and connected to the internet.</p> : <p className="phone-file-path">{shown}</p>}
                <button type="button" className="phone-file-button" data-testid={`${prefix}-retry`} onClick={retry}>
                    {!unreachableHost && <RotateCw size={15} aria-hidden="true" />} Retry
                </button>
            </div>
        )
    }
    const { reason, message } = loaded.refused
    const protectedFile = reason === 'protected'
    const Icon = protectedFile ? ShieldAlert : reason === 'busy' ? Clock : FileQuestion
    let heading = message
    if (host && protectedFile) heading = 'Protected files can’t be opened on a phone'
    if (host && reason === 'no_python') heading = `${host} can’t run Python 3, so its files can’t be opened from here.`
    return (
        <div className="phone-file-center" role="status" data-testid={`${prefix}-refused`} data-reason={reason}>
            <Icon size={24} aria-hidden="true" />
            <p className="phone-file-big">{heading}</p>
            {host && protectedFile ? <p className="phone-file-note">Open the file on the Mac where it’s stored.</p> : <p className="phone-file-path">{shown}</p>}
            {reason === 'busy' && <button type="button" className="phone-file-button" data-testid={`${prefix}-retry`} onClick={retry}>Retry</button>}
        </div>
    )
}
