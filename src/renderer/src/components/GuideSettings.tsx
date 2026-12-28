import { useState } from 'react'
import { Keyboard } from 'lucide-react'
import type { KeyboardShortcutMap } from '../../../shared/types'
import { formatBinding } from '../utils/shortcutHints'
import { PreviewMark } from './PreviewMark'
import { Button } from './ui'
import { WHATS_NEW_ITEMS, type WhatsNewItem } from './WhatsNew/whatsNewItems'

/**
 * Settings › Guide: how to find the app's parts again after the What's new card is gone. The rows are the What's new
 * table itself (title, its one line, where it lives, Show me), and a way to the Keyboard tab for the shortcuts.
 */
export function GuideSettings({ shortcuts, onShow, onOpenKeyboard }: {
    shortcuts: KeyboardShortcutMap
    onShow: (item: WhatsNewItem) => string | void
    onOpenKeyboard: () => void
}) {
    const [note, setNote] = useState<string | null>(null)
    const keysFor = (item: WhatsNewItem): string | null => {
        const binding = item.shortcut ? shortcuts[item.shortcut] : undefined
        return binding?.code ? formatBinding(binding) : null
    }
    return (
        <div className="space-y-6" data-guide-settings>
            <div>
                <h3 className="text-ds-label font-semibold text-ds-ink mb-1">Guide</h3>
                <p className="text-ds-control text-ds-ink-2">What each part of CLI Manager does and where it lives. Show me takes you there.</p>
                {note && <p className="mt-2 text-ds-control text-ds-warning" data-guide-note>{note}</p>}
            </div>
            <div>
                <h4 className="text-ds-control font-semibold uppercase tracking-wider text-ds-ink-2 mb-2">Features</h4>
                <div className="flex flex-col gap-2">
                    {WHATS_NEW_ITEMS.map((item) => {
                        const keys = keysFor(item)
                        return (
                            <div key={item.id} data-guide-item={item.id} className="flex items-start gap-3 rounded-md border border-ds-line bg-black/20 p-3">
                                <div className="min-w-0 flex-1">
                                    <p className="text-ds-label font-medium text-ds-ink" data-guide-title>
                                        {item.preview ? <PreviewMark>{item.title}</PreviewMark> : item.title}
                                    </p>
                                    <p className="mt-0.5 text-ds-control text-ds-ink-2">{item.tip}</p>
                                    <p className="mt-1 text-ds-meta text-ds-ink-2" data-guide-path>
                                        {keys && <kbd className="mr-1.5 rounded bg-ds-line px-1.5 font-mono text-ds-meta text-ds-ink">{keys}</kbd>}
                                        {item.path}
                                    </p>
                                </div>
                                <Button data-guide-show={item.id} onClick={() => setNote(onShow(item) || null)}>
                                    Show me
                                </Button>
                            </div>
                        )
                    })}
                </div>
            </div>
            <div>
                <h4 className="text-ds-control font-semibold uppercase tracking-wider text-ds-ink-2 mb-2">Keyboard shortcuts</h4>
                <div className="flex items-center gap-3 rounded-md border border-ds-line bg-black/20 p-3">
                    <p className="flex-1 text-ds-control text-ds-ink-2">Every shortcut, with the keys it has now — change any of them there.</p>
                    <Button data-guide-keyboard onClick={onOpenKeyboard}>
                        <Keyboard size={14} /> Open Keyboard
                    </Button>
                </div>
            </div>
        </div>
    )
}
