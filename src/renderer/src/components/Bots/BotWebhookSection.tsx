import React from 'react'
import { Settings, Webhook } from 'lucide-react'
import { WEBHOOK_AUTH_HEADER, type BotWebhookList } from '../../../../shared/botWebhooks'
import { requestSettingsTab } from '../../utils/openSettings'
import { CommandLine } from '../PhoneSettings'

interface BotWebhookSectionProps {
    bot: string
    /** Null while the first read is out, or when it failed (`problem`). */
    webhooks: BotWebhookList | null
    problem: string | null
    /** This Mac's receiver port. Another Mac answers with its hooks, not with its port. */
    port?: number
    /** The Mac the bot lives on, when it is not this one: its hooks are made and changed there. */
    hostName?: string
}

const BUTTON = 'inline-flex items-center gap-1.5 px-2 py-1 rounded border border-white/10 text-[11px] text-gray-300 hover:text-white hover:border-white/25 whitespace-nowrap'

function receiverWords(webhooks: BotWebhookList, hostName?: string, port?: number): string {
    const where = hostName ?? 'this Mac'
    if (webhooks.error) return hostName ? `${hostName}: ${webhooks.error}` : webhooks.error
    if (webhooks.listening) return `Listening on ${where}${port ? ` only — port ${port}` : ''}.`
    return webhooks.enabled ? `Not listening on ${where}.` : `Webhooks are off on ${where} — nothing is received until they are turned on.`
}

/** The webhooks that wake one bot (decision 0031), read only: making, rotating and deleting stay in Settings › Bots. */
export function BotWebhookSection({ bot, webhooks, problem, port, hostName }: BotWebhookSectionProps): React.ReactElement {
    const hooks = webhooks?.hooks ?? []
    const receives = webhooks?.listening && !webhooks.error
    const unread = Boolean(webhooks?.error && !webhooks.enabled)
    return (
        <section data-bot-section="webhooks" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] uppercase tracking-wide text-gray-500">Webhooks</h3>
                {!hostName && (
                    <button type="button" className={BUTTON} onClick={() => requestSettingsTab('bots')} title="Webhooks are made and changed in Settings › Bots" data-bot-webhooks-settings>
                        <Settings size={11} /> Manage…
                    </button>
                )}
            </div>
            {problem && <p className="text-xs text-amber-300 break-words" data-bot-webhooks-problem>{problem}</p>}
            {!webhooks && !problem && <p className="text-xs text-gray-600">Reading…</p>}
            {webhooks && !unread && hooks.length === 0 && (
                <div className="flex items-start gap-2 rounded border border-dashed border-white/10 p-3 text-xs text-gray-500" data-bot-webhooks-empty>
                    <Webhook size={14} className="shrink-0 mt-0.5" />
                    <span>No webhook wakes {bot}. One is made in Settings › Bots{hostName ? ` on ${hostName}` : ''} — it wakes this one bot with what arrives, as data.</span>
                </div>
            )}
            {webhooks && (webhooks.error || hooks.length > 0) && (
                <p className={`text-xs break-words ${receives ? 'text-gray-400' : 'text-amber-300'}`} data-bot-webhooks-receiver={receives ? 'listening' : 'off'}>{receiverWords(webhooks, hostName, port)}</p>
            )}
            {hooks.map((hook) => (
                <div key={hook.id} className="rounded border border-white/10 p-3 space-y-1.5 text-xs" data-bot-webhook={hook.id}>
                    <p className="flex items-center gap-2 text-gray-200 min-w-0">
                        <Webhook size={12} className="text-gray-500 shrink-0" />
                        <span className="break-words min-w-0" data-bot-webhook-name>{hook.name}</span>
                    </p>
                    <p className="text-gray-500 break-words">{WEBHOOK_AUTH_HEADER[hook.auth]} · {hook.maxBytes / 1024} KiB · {hook.perMinute} requests/min</p>
                    {hook.unavailable && (
                        <p className="text-amber-300" data-bot-webhook-unavailable>The bot folder it was made for is missing or has changed — make this webhook again.</p>
                    )}
                    {port && receives && !hook.unavailable
                        ? <CommandLine testId="bot-webhook-url" text={`http://127.0.0.1:${port}/hooks/${hook.id}`} />
                        : <code className="block break-all select-text text-[11px] text-gray-500">/hooks/{hook.id}</code>}
                </div>
            ))}
            {hostName && hooks.length > 0 && <p className="text-xs text-gray-500">Made and changed on {hostName}, in Settings › Bots there.</p>}
        </section>
    )
}
