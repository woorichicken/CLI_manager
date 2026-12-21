import { useEffect, useRef, useState } from 'react'
import { Webhook } from 'lucide-react'
import type { BotWebhook, BotWebhookChange, BotWebhookState } from '../../../../shared/botWebhooks'
import { CommandLine } from '../PhoneSettings'

const field = 'block mt-1 h-8 w-full rounded bg-black/30 border border-white/10 px-2 text-xs text-white focus:outline-none focus:border-emerald-500/60'
const button = 'rounded bg-white/10 px-2 py-1 text-xs hover:bg-white/20 disabled:opacity-40'
const MIN_PORT = 1024
const MAX_PORT = 65535
const MAX_NAME = 48
const authHeader = { github: 'X-Hub-Signature-256', header: 'X-Webhook-Secret' }
type Confirmation = { action: 'rotate' | 'delete'; id: string }

function AccessExamples({ target }: { target: string }) {
    return (
        <details className="text-xs text-gray-400 space-y-2">
            <summary className="cursor-pointer text-gray-300">Receive from outside this Mac</summary>
            <p>Run one command yourself. Use the HTTPS address it prints and keep the /hooks/… path. Press Ctrl+C before changing ports or stopping the server.</p>
            <p>Tailnet only · Tailscale Serve</p>
            <code className="block break-all text-gray-300 select-text">tailscale serve --https=8443 {target}</code>
            <p className="text-yellow-400">Public internet · Funnel exposes every webhook on this port. Anyone can send requests.</p>
            <code className="block break-all text-gray-300 select-text">tailscale funnel --https=8443 {target}</code>
        </details>
    )
}

export function BotWebhookSettings() {
    const [state, setState] = useState<BotWebhookState>()
    const [busy, setBusy] = useState(false)
    const [problem, setProblem] = useState('')
    const [portDraft, setPortDraft] = useState<string>()
    const [name, setName] = useState('')
    const [bot, setBot] = useState('')
    const [auth, setAuth] = useState<BotWebhook['auth']>('github')
    const [confirm, setConfirm] = useState<Confirmation>()
    const [secret, setSecret] = useState<{ name: string; value: string }>()
    const notice = useRef<HTMLDivElement>(null)
    const revision = useRef(0)

    useEffect(() => {
        const refresh = async () => {
            const request = ++revision.current
            try {
                const next = await window.api.getBotWebhooks()
                if (request === revision.current) setState(next)
            } catch {
                if (request === revision.current) setProblem('Could not load webhooks. Reopen Bots to retry.')
            }
        }
        void refresh()
        const off = window.api.onBotWebhooksChanged(refresh)
        return () => {
            revision.current++
            off()
        }
    }, [])

    useEffect(() => {
        if (secret || problem) notice.current?.scrollIntoView({ block: 'nearest' })
    }, [secret, problem])

    const apply = async (change: BotWebhookChange) => {
        if (busy) return
        setBusy(true)
        setProblem('')
        const request = ++revision.current
        try {
            const { secret: issued, ...next } = await window.api.changeBotWebhooks(change)
            if (request === revision.current) setState(next)
            if (change.action === 'configure') setPortDraft(undefined)
            if (change.action === 'create') setName('')
            if (issued && (change.action === 'create' || change.action === 'rotate')) {
                const label = change.action === 'create' ? change.name : next.hooks.find(hook => hook.id === change.id)?.name
                setSecret({ name: label ?? 'webhook', value: issued })
            }
            setConfirm(undefined)
        } catch (error) {
            setProblem(error instanceof Error ? error.message : 'Could not update webhooks.')
        } finally {
            setBusy(false)
        }
    }

    const port = Number(portDraft ?? state?.port)
    const validPort = Number.isInteger(port) && port >= MIN_PORT && port <= MAX_PORT
    const target = `http://127.0.0.1:${state?.port}`
    const validName = /^[\p{L}\p{N} _.-]+$/u.test(name.trim())
    const canCreate = validName && state?.bots.includes(bot) && !secret

    return (
        <section className="text-xs text-gray-300 space-y-4" data-testid="bot-webhook-settings">
            <div>
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Webhook size={14} className="text-emerald-400" />
                    Webhooks
                </h3>
                <p className="text-gray-400 mt-1">Each webhook can wake one local bot with an authenticated POST. Changes here take effect immediately.</p>
            </div>
            <div ref={notice} className="space-y-2 empty:hidden">
                {problem && <p role="alert" className="break-words text-red-400">{problem}</p>}
                {secret && (
                    <div className="space-y-2 p-3 rounded border border-emerald-500/30 bg-emerald-500/5">
                        <p className="break-words">Save the secret for <strong>{secret.name}</strong> now. You won’t see it again. CLI Manager stores it in a private, unencrypted file on this Mac.</p>
                        <CommandLine testId="webhook-secret" text={secret.value} />
                        <button type="button" className={button} onClick={() => setSecret(undefined)}>Dismiss secret</button>
                    </div>
                )}
            </div>
            {!state && !problem && <p role="status">Loading webhooks…</p>}
            {state && (
                <fieldset disabled={busy} className="min-w-0 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            <p className="text-sm">Enable webhooks</p>
                            <p role="status" className={state.listening ? 'text-emerald-400' : 'text-gray-400'}>
                                {state.listening ? `Listening on ${target}` : state.enabled ? 'Not listening' : 'Off · This Mac only'}
                            </p>
                        </div>
                        <button
                            type="button" role="switch" aria-label="Enable webhooks" aria-checked={state.enabled}
                            disabled={!state.enabled && !validPort}
                            onClick={() => void apply({ action: 'configure', enabled: !state.enabled, port: state.enabled ? state.port : port })}
                            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 disabled:opacity-40 ${state.enabled ? 'bg-emerald-600' : 'bg-white/20'}`}
                        >
                            <span className={`absolute left-0 top-1 w-4 h-4 bg-white rounded-full transition-transform ${state.enabled ? 'translate-x-6' : 'translate-x-1'}`} />
                        </button>
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                        <label htmlFor="webhook-port">Webhook port</label>
                        <input
                            id="webhook-port" type="number" min={MIN_PORT} max={MAX_PORT} aria-invalid={!validPort}
                            value={portDraft ?? state.port} onChange={event => setPortDraft(event.target.value)}
                            className={`${field} !mt-0 !w-24 font-mono`}
                        />
                        <button
                            type="button" className={button} disabled={!validPort || (port === state.port && !state.error)}
                            onClick={() => void apply({ action: 'configure', enabled: state.enabled, port })}
                        >Apply port</button>
                        {!validPort && <span className="text-red-400">Use {MIN_PORT}–{MAX_PORT}.</span>}
                    </div>
                    {state.error && <p className="text-red-400" role="alert">{state.error}</p>}
                    {state.listening && <AccessExamples target={target} />}
                    <div className="pt-4 border-t border-white/10">
                        <h4 className="text-sm font-medium text-white">New webhook</h4>
                        <p className="text-gray-400 mt-1 mb-3">
                            Even signed messages can contain misleading instructions. Choose a bot with limited permissions and trust only known senders.
                        </p>
                        {state.bots.length === 0 ? (
                            <p>No local bots. Create one in the sidebar’s Bots section first.</p>
                        ) : (
                            <form className="space-y-2" onSubmit={event => {
                                event.preventDefault()
                                if (canCreate) void apply({ action: 'create', name: name.trim(), bot, auth })
                            }}>
                                <div className="grid grid-cols-2 gap-3">
                                    <label>
                                        Webhook name
                                        <input
                                            className={field} placeholder="Release notes" maxLength={MAX_NAME} required
                                            value={name} onChange={event => setName(event.target.value)}
                                            aria-invalid={!!name && !validName}
                                        />
                                    </label>
                                    <label>
                                        Local bot
                                        <select className={field} required value={state.bots.includes(bot) ? bot : ''} onChange={event => setBot(event.target.value)}>
                                            <option value="">Choose a bot…</option>
                                            {state.bots.map(item => <option key={item} value={item}>{item}</option>)}
                                        </select>
                                    </label>
                                </div>
                                {name && !validName && <p className="text-red-400">Use letters, numbers, spaces, underscores, dots or hyphens.</p>}
                                <div className="flex flex-wrap gap-3 items-end">
                                    <label className="flex-1 min-w-0">
                                        Authentication
                                        <select className={field} value={auth} onChange={event => setAuth(event.target.value === 'header' ? 'header' : 'github')}>
                                            <option value="github">GitHub signature · HMAC-SHA256</option>
                                            <option value="header">Secret header · X-Webhook-Secret</option>
                                        </select>
                                    </label>
                                    <button type="submit" disabled={!canCreate} className="h-8 px-3 rounded bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white">
                                        Create webhook
                                    </button>
                                </div>
                            </form>
                        )}
                    </div>
                    <div className="border-t border-white/10 pt-4 space-y-3">
                        <h4 className="font-medium text-sm text-white">Configured webhooks ({state.hooks.length})</h4>
                        {state.hooks.map(hook => (
                            <div key={hook.id} data-webhook-id={hook.id} className="space-y-2 border-b border-white/10 pb-3 last:border-0">
                                <p className="break-words"><strong>{hook.name}</strong> → {hook.bot}</p>
                                <p className="text-gray-400 break-words">
                                    {authHeader[hook.auth]} · {hook.maxBytes / 1024} KiB · {hook.perMinute} requests/min
                                </p>
                                {hook.unavailable && <p className="text-amber-400">The original bot folder is missing or has changed. Recreate this webhook to select a new destination.</p>}
                                {state.listening && !hook.unavailable ? (
                                    <CommandLine testId="webhook-url" text={`${target}/hooks/${hook.id}`} />
                                ) : (
                                    <code className="block break-all select-text text-gray-400">/hooks/{hook.id}</code>
                                )}
                                {confirm?.id === hook.id ? (
                                    <div className="flex flex-wrap gap-2 items-center">
                                        <span>{confirm.action === 'rotate' ? 'Replace the secret? The old one will stop working.' : 'Delete this webhook permanently?'}</span>
                                        <button type="button" className={button} onClick={() => setConfirm(undefined)}>Back</button>
                                        <button type="button" className={`${button} text-red-400`} onClick={() => void apply(confirm)}>Confirm</button>
                                    </div>
                                ) : (
                                    <div className="flex flex-wrap gap-2">
                                        <button type="button" className={button} disabled={!!secret} onClick={() => setConfirm({ action: 'rotate', id: hook.id })}>Rotate secret</button>
                                        <button type="button" className={`${button} text-red-400`} disabled={!!secret} onClick={() => setConfirm({ action: 'delete', id: hook.id })}>Delete webhook</button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                </fieldset>
            )}
        </section>
    )
}
