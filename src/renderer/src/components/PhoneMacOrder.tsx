import { ArrowDown, ArrowUp, Laptop } from 'lucide-react'
import { PREVIEW_SETTINGS } from '../../../shared/preview'
import type { PhoneMacItem, PhoneMacOrderEntry, PhoneState } from '../../../shared/types'
import { PreviewMark } from './PreviewMark'

function toOrderEntries(items: PhoneMacItem[]): PhoneMacOrderEntry[] {
    return items.map(({ url, name, enabled }) => ({ url, name, enabled }))
}

export function PhoneMacOrder({
    macs,
    disabled,
    onSave
}: {
    macs: PhoneMacItem[]
    disabled?: boolean
    onSave: (next: PhoneMacOrderEntry[]) => Promise<PhoneState | void>
}) {
    const move = (index: number, delta: -1 | 1): void => {
        const target = index + delta
        if (disabled || target < 0 || target >= macs.length) return
        const next = [...macs]
        const [moved] = next.splice(index, 1)
        next.splice(target, 0, moved)
        void onSave(toOrderEntries(next)).catch(() => undefined)
    }

    const toggle = (index: number): void => {
        const next = macs.map((item, i) => (i === index ? { ...item, enabled: !item.enabled } : item))
        void onSave(toOrderEntries(next)).catch(() => undefined)
    }

    return (
        <div data-testid="phone-mac-order">
            <p className="text-sm text-gray-300">
                {PREVIEW_SETTINGS.has('phoneMacOrder') ? <PreviewMark>Mac order</PreviewMark> : 'Mac order'}
            </p>
            <p className="text-xs text-gray-500 mt-0.5">
                When this Mac does not answer, the phone tries the next Mac in this order. Other Macs signed in to your
                Tailscale account appear here automatically.
            </p>
            {macs.length === 0 ? (
                <p className="text-xs text-gray-500 mt-2" data-testid="phone-mac-order-empty">
                    No Macs found yet. Sign in to Tailscale with MagicDNS on your Macs.
                </p>
            ) : (
                <ul className="mt-2 space-y-1" data-testid="phone-mac-list">
                    {macs.map((mac, index) => (
                        <li
                            key={mac.url}
                            className={`flex items-center gap-2 text-xs rounded px-2 py-1.5 bg-white/5 ${mac.enabled ? 'text-gray-200' : 'text-gray-500'}`}
                            data-testid="phone-mac-row"
                            data-mac-url={mac.url}
                            data-mac-enabled={mac.enabled ? 'true' : 'false'}
                        >
                            <input
                                type="checkbox"
                                checked={mac.enabled}
                                disabled={disabled}
                                aria-label={`Include ${mac.name}`}
                                data-testid="phone-mac-toggle"
                                onChange={() => toggle(index)}
                                className="rounded border-white/20 bg-black/30 text-emerald-500 focus:ring-0"
                            />
                            <Laptop size={12} className="text-gray-500 shrink-0" />
                            <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                    <span className="truncate font-medium" data-testid="phone-mac-name">
                                        {mac.name}
                                    </span>
                                    {mac.self && (
                                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 shrink-0">
                                            This Mac
                                        </span>
                                    )}
                                </div>
                                <code className="block text-[11px] text-gray-500 truncate">{mac.url}</code>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                    type="button"
                                    aria-disabled={disabled || index === 0}
                                    title="Move up"
                                    aria-label={`Move ${mac.name} up`}
                                    data-testid="phone-mac-up"
                                    onClick={() => move(index, -1)}
                                    className="p-1 text-gray-400 hover:text-white rounded hover:bg-white/10 aria-disabled:opacity-30 aria-disabled:hover:bg-transparent"
                                >
                                    <ArrowUp size={12} />
                                </button>
                                <button
                                    type="button"
                                    aria-disabled={disabled || index === macs.length - 1}
                                    title="Move down"
                                    aria-label={`Move ${mac.name} down`}
                                    data-testid="phone-mac-down"
                                    onClick={() => move(index, 1)}
                                    className="p-1 text-gray-400 hover:text-white rounded hover:bg-white/10 aria-disabled:opacity-30 aria-disabled:hover:bg-transparent"
                                >
                                    <ArrowDown size={12} />
                                </button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}
