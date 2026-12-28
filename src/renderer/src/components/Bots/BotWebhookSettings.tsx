import { useEffect, useRef, useState } from 'react'
import { Webhook } from 'lucide-react'
import { WEBHOOK_AUTH_HEADER, type BotWebhook, type BotWebhookChange, type BotWebhookState } from '../../../../shared/botWebhooks'
import { Button, Field, Input, Select, SwitchControl } from '../ui'
import { CommandLine } from '../PhoneSettings'

const MIN_PORT = 1024
const MAX_PORT = 65535
const MAX_NAME = 48
type Confirmation = { action: 'rotate' | 'delete'; id: string }

function AccessExamples({ target }: { target: string }) {
    return (
        <details className="text-ds-control text-ds-ink-2 space-y-2">
            <summary className="cursor-pointer text-ds-ink">Receive from outside this Mac</summary>
            <p>Run one command yourself. Use the HTTPS address it prints and keep the /hooks/… path. Press Ctrl+C before changing ports or stopping the server.</p>
            <p>Tailnet only · Tailscale Serve</p>
            <code className="block break-all text-ds-ink select-text">tailscale serve --https=8443 {target}</code>
            <p className="text-yellow-400">Public internet · Funnel exposes every webhook on this port. Anyone can send requests.</p>
            <code className="block break-all text-ds-ink select-text">tailscale funnel --https=8443 {target}</code>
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
        <section className="text-ds-control text-ds-ink space-y-4" data-testid="bot-webhook-settings">
            <div>
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Webhook size={14} className="text-emerald-400" />
                    Webhooks
                </h3>
                <p className="text-ds-ink-2 mt-1">Each webhook can wake one local bot with an authenticated POST. Changes here take effect immediately.</p>
            </div>
            <div ref={notice} className="space-y-2 empty:hidden">
                {problem && <p role="alert" className="break-words text-red-400">{problem}</p>}
                {secret && (
                    <div className="space-y-2 p-3 rounded border border-emerald-500/30 bg-emerald-500/5">
                        <p className="break-words">Save the secret for <strong>{secret.name}</strong> now. You won’t see it again. CLI Manager stores it in a private, unencrypted file on this Mac.</p>
                        <CommandLine testId="webhook-secret" text={secret.value} />
                        <Button onClick={() => setSecret(undefined)}>Dismiss secret</Button>
                    </div>
                )}
            </div>
            {!state && !problem && <p role="status">Loading webhooks…</p>}
            {state && (
                <fieldset disabled={busy} className="min-w-0 space-y-4">
                    <div className="flex items-center justify-between gap-3">
                        <div>
                            <p className="text-sm">Enable webhooks</p>
                            <p role="status" className={state.listening ? 'text-emerald-400' : 'text-ds-ink-2'}>
                                {state.listening ? `Listening on ${target}` : state.enabled ? 'Not listening' : 'Off · This Mac only'}
                            </p>
                        </div>
                        <SwitchControl
                            aria-label="Enable webhooks" checked={state.enabled}
                            disabled={!state.enabled && !validPort}
                            onClick={() => void apply({ action: 'configure', enabled: !state.enabled, port: state.enabled ? state.port : port })}
                        />
                    </div>
                    <div className="flex flex-wrap gap-2 items-center">
                        <label htmlFor="webhook-port">Webhook port</label>
                        <Input
                            id="webhook-port" type="number" min={MIN_PORT} max={MAX_PORT} aria-invalid={!validPort}
                            value={portDraft ?? state.port} onChange={event => setPortDraft(event.target.value)}
                            className="!w-24 font-mono"
                        />
                        <Button
                            disabled={!validPort || (port === state.port && !state.error)}
                            onClick={() => void apply({ action: 'configure', enabled: state.enabled, port })}
                        >Apply port</Button>
                        {!validPort && <span className="text-red-400">Use {MIN_PORT}–{MAX_PORT}.</span>}
                    </div>
                    {state.error && <p className="text-red-400" role="alert">{state.error}</p>}
                    {state.listening && <AccessExamples target={target} />}
                    <div className="pt-4 border-t border-ds-line">
                        <h4 className="text-sm font-medium text-white">New webhook</h4>
                        <p className="text-ds-ink-2 mt-1 mb-3">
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
                                    <Field label="Webhook name" htmlFor="webhook-name">
                                        <Input
                                            id="webhook-name" placeholder="Release notes" maxLength={MAX_NAME} required
                                            value={name} onChange={event => setName(event.target.value)}
                                            aria-invalid={!!name && !validName}
                                        />
                                    </Field>
                                    <Field label="Local bot" htmlFor="webhook-bot">
                                        <Select id="webhook-bot" required value={state.bots.includes(bot) ? bot : ''} onChange={event => setBot(event.target.value)}>
                                            <option value="">Choose a bot…</option>
                                            {state.bots.map(item => <option key={item} value={item}>{item}</option>)}
                                        </Select>
                                    </Field>
                                </div>
                                {name && !validName && <p className="text-red-400">Use letters, numbers, spaces, underscores, dots or hyphens.</p>}
                                <div className="flex flex-wrap gap-3 items-end">
                                    <div className="min-w-0 flex-1">
                                        <Field label="Authentication" htmlFor="webhook-auth">
                                            <Select id="webhook-auth" value={auth} onChange={event => setAuth(event.target.value === 'header' ? 'header' : 'github')}>
                                                <option value="github">GitHub signature · HMAC-SHA256</option>
                                                <option value="header">Secret header · X-Webhook-Secret</option>
                                            </Select>
                                        </Field>
                                    </div>
                                    <Button type="submit" disabled={!canCreate} variant="primary">
                                        Create webhook
                                    </Button>
                                </div>
                            </form>
                        )}
                    </div>
                    <div className="border-t border-ds-line pt-4 space-y-3">
                        <h4 className="font-medium text-sm text-white">Configured webhooks ({state.hooks.length})</h4>
                        {state.hooks.map(hook => (
                            <div key={hook.id} data-webhook-id={hook.id} className="space-y-2 border-b border-ds-line pb-3 last:border-0">
                                <p className="break-words"><strong>{hook.name}</strong> → {hook.bot}</p>
                                <p className="text-ds-ink-2 break-words">
                                    {WEBHOOK_AUTH_HEADER[hook.auth]} · {hook.maxBytes / 1024} KiB · {hook.perMinute} requests/min
                                </p>
                                {hook.unavailable && <p className="text-amber-400">The original bot folder is missing or has changed. Recreate this webhook to select a new destination.</p>}
                                {state.listening && !hook.unavailable ? (
                                    <CommandLine testId="webhook-url" text={`${target}/hooks/${hook.id}`} />
                                ) : (
                                    <code className="block break-all select-text text-ds-ink-2">/hooks/{hook.id}</code>
                                )}
                                {confirm?.id === hook.id ? (
                                    <div className="flex flex-wrap gap-2 items-center">
                                        <span>{confirm.action === 'rotate' ? 'Replace the secret? The old one will stop working.' : 'Delete this webhook permanently?'}</span>
                                        <Button onClick={() => setConfirm(undefined)}>Back</Button>
                                        <Button variant="danger" onClick={() => void apply(confirm)}>Confirm</Button>
                                    </div>
                                ) : (
                                    <div className="flex flex-wrap gap-2">
                                        <Button disabled={!!secret} onClick={() => setConfirm({ action: 'rotate', id: hook.id })}>Rotate secret</Button>
                                        <Button variant="danger" disabled={!!secret} onClick={() => setConfirm({ action: 'delete', id: hook.id })}>Delete webhook</Button>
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
