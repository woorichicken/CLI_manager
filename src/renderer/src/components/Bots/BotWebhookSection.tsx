import React from 'react'
import { Settings, Webhook } from 'lucide-react'
import { WEBHOOK_AUTH_HEADER, type BotWebhook, type BotWebhookState } from '../../../../shared/botWebhooks'
import { requestSettingsTab } from '../../utils/openSettings'
import { CommandLine } from '../PhoneSettings'

/** This Mac's receiver, beside its hooks: whether they can arrive, and where. */
export type BotWebhookReceiver = Pick<BotWebhookState, 'enabled' | 'listening' | 'port' | 'error'>

interface BotWebhookSectionProps {
    bot: string
    /** Null while the first read is out, or when it failed (`problem`). */
    hooks: BotWebhook[] | null
    problem: string | null
    /** This Mac's bots only. Another Mac answers with its hooks, not with its port. */
    receiver?: BotWebhookReceiver
    /** The Mac the bot lives on, when it is not this one: its hooks are made and changed there. */
    hostName?: string
}

const BUTTON = 'inline-flex items-center gap-1.5 px-2 py-1 rounded border border-white/10 text-[11px] text-gray-300 hover:text-white hover:border-white/25 whitespace-nowrap'

function receiverWords(receiver: BotWebhookReceiver): { text: string; bad: boolean } {
    if (receiver.listening) return { text: `Listening on this Mac only — port ${receiver.port}.`, bad: false }
    if (receiver.enabled) return { text: receiver.error ?? 'Not listening.', bad: true }
    return { text: receiver.error ?? 'Webhooks are off — nothing is received until they are turned on.', bad: true }
}

/** The webhooks that wake one bot (decision 0031), read only: making, rotating and deleting stay in Settings › Bots. */
export function BotWebhookSection({ bot, hooks, problem, receiver, hostName }: BotWebhookSectionProps): React.ReactElement {
    const words = receiver && hooks?.length ? receiverWords(receiver) : null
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
            {!hooks && !problem && <p className="text-xs text-gray-600">Reading…</p>}
            {hooks?.length === 0 && (
                <div className="flex items-start gap-2 rounded border border-dashed border-white/10 p-3 text-xs text-gray-500" data-bot-webhooks-empty>
                    <Webhook size={14} className="shrink-0 mt-0.5" />
                    <span>No webhook wakes {bot}. One is made in Settings › Bots{hostName ? ` on ${hostName}` : ''} — it wakes this one bot with what arrives, as data.</span>
                </div>
            )}
            {words && (
                <p className={`text-xs break-words ${words.bad ? 'text-amber-300' : 'text-gray-400'}`} data-bot-webhooks-receiver={receiver?.listening ? 'listening' : 'off'}>{words.text}</p>
            )}
            {hooks?.map((hook) => (
                <div key={hook.id} className="rounded border border-white/10 p-3 space-y-1.5 text-xs" data-bot-webhook={hook.id}>
                    <p className="flex items-center gap-2 text-gray-200 min-w-0">
                        <Webhook size={12} className="text-gray-500 shrink-0" />
                        <span className="break-words min-w-0" data-bot-webhook-name>{hook.name}</span>
                    </p>
                    <p className="text-gray-500 break-words">{WEBHOOK_AUTH_HEADER[hook.auth]} · {hook.maxBytes / 1024} KiB · {hook.perMinute} requests/min</p>
                    {hook.unavailable && (
                        <p className="text-amber-300" data-bot-webhook-unavailable>The bot folder it was made for is missing or has changed — make this webhook again.</p>
                    )}
                    {receiver?.listening && !hook.unavailable
                        ? <CommandLine testId="bot-webhook-url" text={`http://127.0.0.1:${receiver.port}/hooks/${hook.id}`} />
                        : <code className="block break-all select-text text-[11px] text-gray-500">/hooks/{hook.id}</code>}
                </div>
            ))}
            {hostName && hooks && hooks.length > 0 && <p className="text-xs text-gray-500">Made and changed on {hostName}, in Settings › Bots there.</p>}
        </section>
    )
}
