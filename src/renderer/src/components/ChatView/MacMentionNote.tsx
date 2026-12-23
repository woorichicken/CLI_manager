import { useEffect, useState } from 'react'
import { Server } from 'lucide-react'
import type { ChatTransport } from '../../../../shared/conversation'
import type { ChatMac, MacMention } from '../../../../shared/macMention'

const NO_MACS: readonly ChatMac[] = []

/** The hosts `&` may name, read only while the box opens with its symbol, and again when the list changes. Null: not read yet. */
export function useChatMacs(transport: ChatTransport, wanted: boolean): readonly ChatMac[] | null {
    const [macs, setMacs] = useState<readonly ChatMac[] | null>(null)
    useEffect(() => {
        if (!wanted || !transport.listMacs) return
        let live = true
        const load = (): void => {
            void transport.listMacs!().then((list) => live && setMacs(list)).catch(() => live && setMacs(NO_MACS))
        }
        load()
        const stop = transport.onMacsChanged?.(load)
        return () => {
            live = false
            stop?.()
        }
    }, [wanted, transport])
    return wanted ? macs : NO_MACS
}

/** Over the box, before anything is sent: where the message goes and what starts there (63b0b7c9). */
export function MacMentionNote({ mention, trigger, attached, here, onHere }: {
    mention: MacMention
    trigger: string
    attached: boolean
    /** the person asked for this message to stay in the chat */
    here: boolean
    onHere: (here: boolean) => void
}) {
    if (mention.kind !== 'mac') {
        return (
            <p className="chat-composer-note" role="status" data-testid="chat-mac-note" data-kind={mention.kind}>
                {mention.kind === 'off' ? `${mention.name} is turned off in Settings › Remote hosts` : `No Mac is named «${mention.name}»`} — this goes to this chat.
            </p>
        )
    }
    const { mac, task } = mention
    if (here) {
        return (
            <p className="chat-composer-note" role="status" data-testid="chat-mac-note" data-kind="here">
                This goes to this chat as written.{' '}
                <button type="button" className="chat-link-button" onClick={() => onHere(false)}>Send it to {mac.name}</button>
            </p>
        )
    }
    return (
        <div className="chat-mac-note" role="status" data-testid="chat-mac-note" data-kind="mac">
            <Server size={13} aria-hidden="true" />
            <span>
                Opens <strong>{mac.agent}</strong> on <strong>{mac.name}</strong> · folder <code>{mac.folder}</code>
                {mac.account && <> · account {mac.account}</>}
                <small>
                    {attached
                        ? 'Attached files stay on this Mac — take them off to send.'
                        : task
                          ? 'A new session gets this as its first message. Nothing goes to this chat.'
                          : `Say what to do after ${trigger}${mac.name}.`}
                </small>
            </span>
            <button type="button" className="chat-link-button" onClick={() => onHere(true)}>Send here instead</button>
        </div>
    )
}
