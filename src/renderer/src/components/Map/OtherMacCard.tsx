import React from 'react'
import { asOfWords, catalogRowState, whyNotOpened } from '../../../../shared/hostCatalog'
import type { OtherMacSession } from '../../utils/otherMacs'

/** The card over another Mac's session: how it stands there and why it does not open here (the sidebar row's note). */
export function OtherMacCard({ session: { row, host } }: { session: OtherMacSession }): React.ReactElement {
    const { words } = catalogRowState(row)
    const { why, fix } = whyNotOpened(row, host)
    return (
        <div className="w-[264px] rounded-lg border border-white/10 bg-[#16161c]/95 backdrop-blur px-3 py-2.5 text-[11.5px] leading-4 text-gray-300 shadow-xl" data-map-card data-map-other-card={row.id}>
            <div className="truncate font-semibold text-gray-100">{row.name}</div>
            <div className="text-gray-400">{words} on {host.name}{row.lastOutputAt > 0 ? ` · last output ${asOfWords(row.lastOutputAt)}` : ''}</div>
            {row.lastLine && <div className="truncate text-gray-400">{row.lastLine}</div>}
            <div className="mt-1">{why}</div>
            {fix && <div className="mt-0.5 text-gray-100">{fix}</div>}
        </div>
    )
}
