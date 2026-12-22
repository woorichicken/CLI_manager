export interface BotWebhook {
    id: string
    name: string
    bot: string
    auth: 'github' | 'header'
    maxBytes: number
    perMinute: number
    unavailable?: boolean
}

export interface BotWebhookState {
    enabled: boolean
    port: number
    listening: boolean
    error?: string
    hooks: BotWebhook[]
    bots: string[]
}

/** One bot's webhooks, with whether they can arrive at all — `GET /v1/bots/:name/webhooks`. */
export type BotWebhookList = Pick<BotWebhookState, 'enabled' | 'listening' | 'error' | 'hooks'>

export type BotWebhookChange =
    | { action: 'configure'; enabled: boolean; port: number }
    | { action: 'create'; name: string; bot: string; auth: BotWebhook['auth'] }
    | { action: 'rotate' | 'delete'; id: string }

/** The request header that carries each kind of proof. */
export const WEBHOOK_AUTH_HEADER: Record<BotWebhook['auth'], string> = { github: 'X-Hub-Signature-256', header: 'X-Webhook-Secret' }
