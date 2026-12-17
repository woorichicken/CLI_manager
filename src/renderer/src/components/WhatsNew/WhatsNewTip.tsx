import { X } from 'lucide-react'
import type { WhatsNewItem } from './whatsNewItems'

export function WhatsNewTip({ item, count, hidden, onShow, onClose }: { item: WhatsNewItem; count: number; hidden: boolean; onShow: () => void; onClose: () => void }) {
    return (
        <div className={`fixed top-1/3 right-6 z-[55] w-[340px] rounded bg-[#16161c] shadow-2xl${hidden ? ' hidden' : ''}`} data-whats-new-tip={item.id} role="status">
            <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                <div className="flex items-start gap-2">
                    <p className="flex-1 text-xs text-blue-200">
                        <strong>Tip:</strong> {item.tip}
                        {count > 1 ? ` And ${count - 1} more to see.` : ''}
                    </p>
                    <button type="button" className="text-blue-200/60 hover:text-blue-100" onClick={onClose} aria-label="Close the tip" data-whats-new-tip-close>
                        <X size={13} />
                    </button>
                </div>
                <div className="mt-2 flex justify-end">
                    <button type="button" className="rounded bg-blue-500/25 px-2.5 py-1 text-xs font-semibold text-blue-100 hover:bg-blue-500/35" onClick={onShow} data-whats-new-tip-show>
                        Show me
                    </button>
                </div>
            </div>
        </div>
    )
}
