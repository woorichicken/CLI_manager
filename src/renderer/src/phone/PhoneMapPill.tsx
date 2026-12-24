import { useEffect, useMemo, useRef } from 'react'
import type { PhoneSession } from '../../../shared/phone'
import { createLongPress } from './longPress'
import type { MapNode } from './phoneMap'
import { PhoneBotFace } from './PhoneBotFace'

const STATE_WORDS: Partial<Record<PhoneSession['state'], string>> = {
    waiting: 'Needs you',
    working: 'Working',
    done: 'Finished',
    error: 'Turn failed'
}

export function PhoneMapPill({
    node,
    width,
    height,
    session,
    found,
    onOpen,
    onCentre
}: {
    node: MapNode
    width: number
    height: number
    session: PhoneSession
    found: boolean
    onOpen: () => void
    onCentre: (() => void) | null
}) {
    const centre = useRef(onCentre)
    centre.current = onCentre
    const eatClick = useRef(false)
    const press = useMemo(
        () =>
            createLongPress(() => {
                eatClick.current = true
                centre.current?.()
            }),
        []
    )
    useEffect(() => () => press.cancel(), [press])
    const words = STATE_WORDS[session.state]
    return (
        <button
            type="button"
            className="phone-map-pill"
            data-testid="phone-map-node"
            data-session-id={session.id}
            data-role={node.role}
            data-state={session.state}
            data-found={found || undefined}
            style={{ left: node.x, top: node.y, width, height }}
            title={onCentre ? `${session.name} — tap to open, hold to put it in the middle` : session.name}
            onPointerDown={(event) => press.down(event.clientX, event.clientY)}
            onPointerMove={(event) => press.move(event.clientX, event.clientY)}
            onPointerUp={() => press.up()}
            onPointerCancel={() => press.cancel()}
            onContextMenu={(event) => {
                // Android raises contextmenu for a held finger and cancels the pointer: that is the hold
                event.preventDefault()
                press.cancel()
                eatClick.current = true
                centre.current?.()
            }}
            onClick={() => {
                const eaten = eatClick.current || !press.takeClick()
                eatClick.current = false
                if (eaten) return
                onOpen()
            }}
        >
            <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" />
            <PhoneBotFace bot={session.bot} />
            <span className="phone-map-pill-text">
                <span className="phone-map-pill-name">{session.name}</span>
                {session.state === 'waiting' && session.question ? (
                    <span className="phone-map-pill-question">{session.question}</span>
                ) : (
                    words && <span className="phone-map-pill-state">{words}</span>
                )}
            </span>
        </button>
    )
}
