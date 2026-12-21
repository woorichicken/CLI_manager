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

export type BotWebhookChange =
    | { action: 'configure'; enabled: boolean; port: number }
    | { action: 'create'; name: string; bot: string; auth: BotWebhook['auth'] }
    | { action: 'rotate' | 'delete'; id: string }
