import { useState } from 'react'
import { PREVIEW_SETTINGS } from '../../../shared/preview'
import { shownName, type QuickReplyMac, type QuickReplySourceView } from '../../../shared/quickReplySource'
import { PreviewMark } from './PreviewMark'
import { Select } from './ui'

const TITLE = 'Quick replies from'
const OWN = 'This Mac'
/** The first one that no other line has. */
const labelsOf = ({ id, name }: QuickReplyMac): string[] => ['', ` (${id.slice(0, 8)})`, ` (${id})`].map((more) => shownName(name) + more)
const NOTE = 'break-words text-ds-control text-ds-ink-2'

/** Settings › Chat › Quick replies: this Mac's own list, or another Mac's, only read here (decision 0042). Applied at once, not on Save. */
export function QuickReplySourceSetting({ source }: { source: QuickReplySourceView | null }) {
    const [failure, setFailure] = useState('')
    if (!source) return null
    const { from, macs, list } = source
    const labelOf = (mac: QuickReplyMac): string => labelsOf(mac).find((label) => label !== OWN && !macs.some((other) => other.id !== mac.id && labelsOf(other).includes(label))) ?? labelsOf(mac)[2]
    const choose = (id: string): void => void window.api.chooseQuickReplySource(id || null).then(() => setFailure(''), () => setFailure('That did not go through. Try again.'))
    return (
        <div className="space-y-2 border-t border-ds-line pt-3" data-testid="quick-reply-source">
            <label htmlFor="quick-reply-source" className="block text-ds-label font-medium text-ds-ink">{PREVIEW_SETTINGS.has('quickReplySource') ? <PreviewMark>{TITLE}</PreviewMark> : TITLE}</label>
            <Select id="quick-reply-source" value={from?.id ?? ''} disabled={!macs.length} onChange={(event) => choose(event.target.value)}>
                <option value="">{OWN}</option>
                {macs.map((mac) => <option key={mac.id} value={mac.id}>{labelOf(mac)}</option>)}
            </Select>
            {!from && <p className={NOTE}>{macs.length ? 'Each Mac chooses for itself.' : 'For another Mac\'s list, add it in Settings › Remote hosts › My Macs.'}</p>}
            {from && list && <p className="break-words text-ds-control text-ds-ink" data-testid="quick-reply-source-list">{list.quickReplies.join(' · ') || 'No replies'}</p>}
            {from && <p className={NOTE}>{list ? `To change them, open Settings › Chat on ${from.name}.` : `Until its list is here, this Mac's own is used.`} This Mac&apos;s own list is kept as it is.</p>}
            {source.problem && <p role="status" className="break-words text-ds-control text-ds-warning">{source.problem}</p>}
            {failure && <p role="alert" className="break-words text-ds-control text-ds-danger">{failure}</p>}
        </div>
    )
}
