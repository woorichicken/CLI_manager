import { useEffect, useRef } from 'react'
import { KeyRound } from 'lucide-react'
import { ACCOUNT_NAME_RULE, type LocalClaudeAccountDraft } from '../hooks/useLocalClaudeAccountDraft'

const fieldClass = 'bg-black/30 border border-white/10 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-emerald-500/60'

export function LocalClaudeAccountSetting({ draft }: { draft: LocalClaudeAccountDraft }) {
    const { saved, mode, setMode, name, setName, trimmed, nameOk, changed, error } = draft
    const save = (): void => { void draft.save() }
    const rowRef = useRef<HTMLDivElement>(null)
    const nameRef = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (draft.revealRequest === 0) return
        const target = nameRef.current ?? rowRef.current
        target?.scrollIntoView({ block: 'center' })
        nameRef.current?.focus()
        draft.revealed()
    }, [draft.revealRequest])

    return (
        <div ref={rowRef} className="mb-8 pb-6 border-b border-white/10" data-testid="local-claude-account-setting">
            <h3 className="text-sm font-semibold text-white mb-1 flex items-center gap-2">
                <KeyRound size={14} className="text-emerald-400" />
                Claude account on this Mac
            </h3>
            <p className="text-xs text-gray-400 mb-4">
                For a Mac whose keychain has no Claude login — one you use over ssh, like a Mac mini. Make a token with{' '}
                <code className="font-mono text-gray-300">claude setup-token</code> and save it on this Mac as{' '}
                <code className="font-mono text-gray-300">~/.config/climanager-tokens/token-&lt;name&gt;</code> (mode 600). Each new terminal&apos;s shell
                reads the file; the app keeps only the name. Open sessions keep what they started with; remote sessions use their host&apos;s account.
            </p>
            <div className="flex items-center gap-2 min-w-0">
                <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as 'none' | 'fixed')}
                    disabled={saved === null}
                    aria-label="Claude account on this Mac"
                    className={`${fieldClass} shrink-0`}
                    data-testid="local-claude-account-mode"
                >
                    <option value="none">None — this Mac&apos;s own login</option>
                    <option value="fixed">One account</option>
                </select>
                {mode === 'fixed' && (
                    <input
                        ref={nameRef}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') save() }}
                        placeholder="work"
                        aria-label="Account name"
                        className={`${fieldClass} flex-1 font-mono`}
                        data-testid="local-claude-account-name"
                        spellCheck={false}
                    />
                )}
                <button
                    type="button"
                    onClick={save}
                    disabled={!changed || !nameOk}
                    className="px-3 py-1 rounded-md text-xs border border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40 disabled:hover:bg-transparent shrink-0"
                    data-testid="local-claude-account-save"
                >
                    Save
                </button>
            </div>
            {error && <p className="text-[11px] text-red-400 mt-2" data-testid="local-claude-account-error">{error}</p>}
            {!error && mode === 'fixed' && !nameOk && trimmed !== '' && (
                <p className="text-[11px] text-amber-400 mt-2">{ACCOUNT_NAME_RULE}</p>
            )}
            {saved?.mode === 'fixed' && !changed && (
                <p className={`text-[11px] mt-2 ${saved.tokenFileFound ? 'text-gray-500' : 'text-amber-400'}`} data-testid="local-claude-account-status" data-found={saved.tokenFileFound ? 'true' : 'false'}>
                    {saved.tokenFileFound
                        ? `New sessions read ${saved.tokenFile}.`
                        : `No ${saved.tokenFile} on this Mac yet — new sessions start without an account and say so.`}
                </p>
            )}
        </div>
    )
}
