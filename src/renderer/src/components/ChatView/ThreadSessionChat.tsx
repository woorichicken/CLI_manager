import { useState } from 'react'
import { MessagesSquare } from 'lucide-react'
import type { ThreadOrigin } from '../../../../shared/conversation'
import { ChatView, type ChatViewProps } from './index'

interface ThreadSessionChatProps extends Omit<ChatViewProps, 'forkedAt' | 'lead' | 'onShowCopied'> {
    /** Set for a reply thread: its chat starts where it split off. Absent: the whole conversation, as any session. */
    threadOrigin?: ThreadOrigin
}

/** Threads whose copied turns are shown, for as long as the app runs — like the scroll place each chat remembers. */
const showingCopied = new Set<string>()

/**
 * A session's own Chat. A reply thread opened as a session starts at its first own turn, as its pane beside the
 * parent does; the copied conversation before it is one click away.
 */
export function ThreadSessionChat({ threadOrigin, onSessionLink, ...chat }: ThreadSessionChatProps) {
    const [showsCopied, setShowsCopied] = useState(() => showingCopied.has(chat.sessionId))
    const toggleCopied = (): void => {
        if (showsCopied) showingCopied.delete(chat.sessionId)
        else showingCopied.add(chat.sessionId)
        setShowsCopied(!showsCopied)
    }
    if (!threadOrigin) return <ChatView {...chat} onSessionLink={onSessionLink} />
    const { parentId, parentName, forkedAt } = threadOrigin
    return (
        <ChatView
            {...chat}
            onSessionLink={onSessionLink}
            forkedAt={showsCopied ? undefined : forkedAt}
            onShowCopied={toggleCopied}
            lead={(keepPlace) => (
                <div className="chat-thread-origin" data-testid="chat-thread-origin" data-shows-copied={showsCopied ? 'true' : 'false'}>
                    <MessagesSquare size={12} aria-hidden="true" />
                    <span className="chat-thread-origin-text">
                        Thread from{' '}
                        {onSessionLink ? (
                            <button type="button" className="chat-link-button" data-testid="chat-thread-origin-parent" onClick={() => onSessionLink(`climanager://session/${parentId}`)}>
                                {parentName}
                            </button>
                        ) : (
                            parentName
                        )}
                    </span>
                    <button type="button" className="chat-link-button" data-testid="chat-thread-origin-toggle" aria-expanded={showsCopied} onClick={() => { keepPlace(); toggleCopied() }}>
                        {showsCopied ? 'Hide what came before' : 'Show what came before'}
                    </button>
                </div>
            )}
        />
    )
}
