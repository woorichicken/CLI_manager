/** A bot that lives on another Mac (a Remote hosts entry that runs CLI Manager), as this app's sidebar shows it. */
export interface RemoteBotView {
    name: string
    /** Its session on that Mac — shown here under the same id by slice 3b when it runs in that Mac's terminal host. */
    sessionId: string | null
    needsYou: number
    openItems: number
    /** Its session there is a new conversation owing the bot preamble (BotView.preambleOwed). */
    preambleOwed?: true
}

/** One host's bots: the last answer it gave, and why the last read failed when it did. */
export interface RemoteBotHost {
    hostId: string
    /** The entry's name (also the session folder slice 3b shows its sessions in). */
    hostName: string
    /** The ssh destination slice 3b stores on those sessions as `remote.host`. */
    host: string
    bots: RemoteBotView[]
    problem: string | null
    /** This Mac's Control API is off: the host was not asked (decision 0005 — no token read). */
    apiOff?: true
}

export type RemoteBotOpenResult = { ok: true; sessionId: string; status: string } | { ok: false; message: string }

/** A remote row's key: the same bot name can live on this Mac and on another one. */
export function remoteBotKey(hostId: string, name: string): string {
    return `${hostId}/${name}`
}
