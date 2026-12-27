import { useLayoutEffect, useRef, type FocusEvent } from 'react'
import { Minus, Plus } from 'lucide-react'
import { nextDocZoom } from '../../utils/docZoom'
import { withShortcut } from '../../utils/shortcutHints'
import { Button } from '../ui'
import './docZoom.css'

function zoomHint(label: string, key: string) {
    const title = withShortcut(label, { key, code: key, modifiers: ['mod'] })
    return { title, 'aria-label': title }
}

export function DocZoomControls({ zoom, onZoom }: { zoom: number; onZoom: (key: string) => void }) {
    const reset = useRef<HTMLButtonElement>(null)
    const focusedStep = useRef<HTMLButtonElement | null>(null)
    useLayoutEffect(() => {
        if (focusedStep.current?.disabled) reset.current?.focus({ preventScroll: true })
    }, [zoom])
    const step = (key: '-' | '+') => ({
        disabled: nextDocZoom(zoom, key) === zoom,
        onClick: () => onZoom(key),
        onFocus: (event: FocusEvent<HTMLButtonElement>) => { focusedStep.current = event.currentTarget },
        onBlur: () => { focusedStep.current = null }
    })
    return (
        <div
            role="group"
            aria-label="Document zoom"
            className="doc-zoom flex items-center"
            onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
            }}
        >
            <Button iconOnly {...zoomHint('Zoom out', '-')} {...step('-')}><Minus /></Button>
            <Button ref={reset} data-testid="html-doc-zoom" {...zoomHint('Reset zoom', '0')} onClick={() => onZoom('0')}>
                {Math.round(zoom * 100)}%
            </Button>
            <Button iconOnly {...zoomHint('Zoom in', '+')} {...step('+')}><Plus /></Button>
        </div>
    )
}
