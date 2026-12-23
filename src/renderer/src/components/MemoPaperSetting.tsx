import type React from 'react'
import { DEFAULT_MEMO_PAPER, MEMO_PAPERS, type MemoPaper, type UserSettings } from '../../../shared/types'
import './Memos/memoPaper.css'

const PAPER_NAMES: Record<MemoPaper, string> = { yellow: 'Yellow', dark: 'Dark' }

export function MemoPaperSetting({ settings, setSettings }: {
    settings: UserSettings
    setSettings: React.Dispatch<React.SetStateAction<UserSettings>>
}): React.ReactElement {
    const paper = settings.memoPaper ?? DEFAULT_MEMO_PAPER
    return (
        <div className="p-4 bg-black/20 border border-white/10 rounded-lg flex items-center justify-between gap-3" data-testid="setting-memo-paper">
            <div>
                <p className="text-sm text-white">Memo paper</p>
                <p className="text-xs text-gray-400 mt-0.5">The colour of a memo, in the Memos tab and in a session.</p>
            </div>
            <div className="flex shrink-0 rounded-md border border-white/15 overflow-hidden" role="radiogroup" aria-label="Memo paper">
                {MEMO_PAPERS.map((value) => (
                    <button
                        key={value}
                        type="button"
                        role="radio"
                        aria-checked={paper === value}
                        data-testid={`setting-memo-paper-${value}`}
                        onClick={() => setSettings((prev) => ({ ...prev, memoPaper: value }))}
                        className={`px-3 py-1 text-xs flex items-center gap-1.5 ${paper === value ? 'bg-blue-600 text-white' : 'text-gray-300 hover:bg-white/10'}`}
                    >
                        <span aria-hidden data-memo-paper={value} className="w-[11px] h-[11px] rounded-[2px] border border-white/35 bg-[var(--memo-paper)]" />
                        {PAPER_NAMES[value]}
                    </button>
                ))}
            </div>
        </div>
    )
}
