import { useState } from 'react'
import { Keyboard } from 'lucide-react'
import type { KeyboardShortcutMap } from '../../../shared/types'
import { formatBinding } from '../utils/shortcutHints'
import { PreviewMark } from './PreviewMark'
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
                <h3 className="text-sm font-semibold text-white mb-1">Guide</h3>
                <p className="text-xs text-gray-500">What each part of CLI Manager does and where it lives. Show me takes you there.</p>
                {note && <p className="mt-2 text-xs text-amber-300" data-guide-note>{note}</p>}
            </div>
            <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">Features</h4>
                <div className="flex flex-col gap-2">
                    {WHATS_NEW_ITEMS.map((item) => {
                        const keys = keysFor(item)
                        return (
                            <div key={item.id} data-guide-item={item.id} className="flex items-start gap-3 rounded-md border border-white/10 bg-black/20 p-3">
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-medium text-gray-100" data-guide-title>
                                        {item.preview ? <PreviewMark>{item.title}</PreviewMark> : item.title}
                                    </p>
                                    <p className="mt-0.5 text-xs text-gray-400">{item.tip}</p>
                                    <p className="mt-1 text-[11px] text-gray-500" data-guide-path>
                                        {keys && <kbd className="mr-1.5 rounded bg-white/10 px-1.5 font-mono text-[10px] text-gray-300">{keys}</kbd>}
                                        {item.path}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    data-guide-show={item.id}
                                    onClick={() => setNote(onShow(item) || null)}
                                    className="shrink-0 rounded-md bg-blue-500/20 px-3 py-1.5 text-xs font-semibold text-blue-100 hover:bg-blue-500/30"
                                >
                                    Show me
                                </button>
                            </div>
                        )
                    })}
                </div>
            </div>
            <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-2">Keyboard shortcuts</h4>
                <div className="flex items-center gap-3 rounded-md border border-white/10 bg-black/20 p-3">
                    <p className="flex-1 text-xs text-gray-400">Every shortcut, with the keys it has now — change any of them there.</p>
                    <button
                        type="button"
                        data-guide-keyboard
                        onClick={onOpenKeyboard}
                        className="flex shrink-0 items-center gap-1.5 rounded-md bg-white/10 px-3 py-1.5 text-xs font-semibold text-gray-100 hover:bg-white/15"
                    >
                        <Keyboard size={13} /> Open Keyboard
                    </button>
                </div>
            </div>
        </div>
    )
}
