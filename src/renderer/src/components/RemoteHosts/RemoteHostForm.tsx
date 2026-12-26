import { useState } from 'react'
import { aliasMac } from '../../../../shared/macGroup'
import { BUILTIN_AGENT_TEMPLATES } from '../../../../shared/gettingStarted'
import { useMainAgent } from '../../hooks/useMainAgent'
import { remoteHostDestination, type RemoteHost, type RemoteHostInput, type RemoteHostSaveResult } from '../../../../shared/remoteHosts'

interface RemoteHostFormProps {
    /** The entry being edited; unset = a new one. */
    host?: RemoteHost
    /** Prefill for a new entry (an ssh config alias being imported). */
    initialTarget?: string
    /** The entry leads to one of the person's Macs: its sessions always run in CLI Manager there. */
    member?: boolean
    onSave: (input: RemoteHostInput) => Promise<RemoteHostSaveResult>
    onDone: () => void
}

const fieldClass = 'min-w-0 bg-white/5 border border-white/10 rounded px-2 py-1 text-xs text-white outline-none focus:border-blue-500/50 placeholder-gray-600'

/**
 * Add or edit one remote host (decision 0021): a name, the ssh target and a default folder. Main checks
 * it again on save; the line under the fields is main's reason when it refuses.
 */
export function RemoteHostForm({ host, initialTarget, member, onSave, onDone }: RemoteHostFormProps) {
    const [name, setName] = useState(host?.name ?? initialTarget ?? '')
    const [target, setTarget] = useState(host?.target ?? initialTarget ?? '')
    const [cwd, setCwd] = useState(host?.defaultCwd ?? '')
    const [accountMode, setAccountMode] = useState<'none' | 'aswap' | 'fixed'>(host?.claudeAccount?.mode ?? 'none')
    const [accountName, setAccountName] = useState(host?.claudeAccount?.mode === 'fixed' ? host.claudeAccount.name : '')
    const [agent, setAgent] = useState<string>(host?.agent ?? '')
    const mainAgent = useMainAgent()
    const [runsCliManager, setRunsCliManager] = useState(host?.runsCliManager === true)
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    const destination = remoteHostDestination(target)
    // an entry the group made: its address is the app's to keep
    const made = !!host && aliasMac(host.target) !== null

    // as the entry was when the form opened: an edit sends what differs from this, so a folder or an account that the
    // Control API or the group changed meanwhile stays (main keeps the fields left out)
    const [opened] = useState({ name, target, defaultCwd: cwd, accountMode, accountName, runsCliManager, agent })

    const changes = (): RemoteHostInput => {
        const claudeAccount = accountMode === 'fixed' ? { mode: 'fixed', name: accountName.trim() } : { mode: accountMode }
        if (!host) return { name, target, defaultCwd: cwd, claudeAccount, runsCliManager, agent }
        const accountChanged = accountMode !== opened.accountMode || (accountMode === 'fixed' && accountName !== opened.accountName)
        return {
            ...(name !== opened.name ? { name } : {}),
            ...(target !== opened.target ? { target } : {}),
            ...(cwd !== opened.defaultCwd ? { defaultCwd: cwd } : {}),
            ...(accountChanged ? { claudeAccount } : {}),
            ...(runsCliManager !== opened.runsCliManager ? { runsCliManager } : {}),
            ...(agent !== opened.agent ? { agent } : {})
        }
    }

    const save = async (): Promise<void> => {
        if (saving) return
        setSaving(true)
        setError(null)
        try {
            const result = await onSave(changes())
            if (result.ok) onDone()
            else setError(result.message)
        } catch {
            setError('Could not save the host.')
        } finally {
            setSaving(false)
        }
    }

    return (
        <form
            className="rounded border border-white/10 bg-black/20 p-3 space-y-2"
            data-testid="remote-host-form"
            onSubmit={(event) => {
                event.preventDefault()
                void save()
            }}
            onKeyDown={(event) => {
                if (event.key === 'Escape') {
                    // the form's Esc only: Settings (useModalKeyboard) leaves an Esc someone took
                    event.preventDefault()
                    event.stopPropagation()
                    onDone()
                }
            }}
        >
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
                <label className="text-[11px] text-gray-500" htmlFor="remote-host-name">Name</label>
                <input id="remote-host-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Mac mini" className={fieldClass} data-testid="remote-host-name" autoFocus />
                {!made && <label className="text-[11px] text-gray-500" htmlFor="remote-host-target">ssh target</label>}
                {!made && <input id="remote-host-target" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="macmini · user@host · user@host:2222" className={`${fieldClass} font-mono`} data-testid="remote-host-target" spellCheck={false} />}
                <label className="text-[11px] text-gray-500" htmlFor="remote-host-cwd">Default folder</label>
                <input id="remote-host-cwd" value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="~" className={`${fieldClass} font-mono`} data-testid="remote-host-cwd" spellCheck={false} />
                <label className="text-[11px] text-gray-500" htmlFor="remote-host-agent">Agent</label>
                <div className="flex items-center gap-2 min-w-0">
                    <select
                        id="remote-host-agent"
                        value={agent}
                        onChange={(e) => setAgent(e.target.value)}
                        title="What a chat message that opens with & and this host's name starts here. New session asks each time."
                        className={`${fieldClass} shrink-0`}
                        data-testid="remote-host-agent"
                    >
                        <option value="">Main agent ({(BUILTIN_AGENT_TEMPLATES.find((row) => row.agent === mainAgent) ?? BUILTIN_AGENT_TEMPLATES[0]).name})</option>
                        {BUILTIN_AGENT_TEMPLATES.map((row) => <option key={row.agent} value={row.agent}>{row.name}</option>)}
                    </select>
                    <span className="min-w-0 truncate text-[11px] text-gray-500" data-testid="remote-host-agent-hint">for a chat message to {name.trim() || 'this host'}</span>
                </div>
                <label className="text-[11px] text-gray-500" htmlFor="remote-host-account">Claude account</label>
                <div className="flex items-center gap-2 min-w-0">
                    <select
                        id="remote-host-account"
                        value={accountMode}
                        onChange={(e) => setAccountMode(e.target.value as 'none' | 'aswap' | 'fixed')}
                        className={`${fieldClass} shrink-0`}
                        data-testid="remote-host-account"
                    >
                        <option value="none">None — the host's own login</option>
                        <option value="aswap">Follow aswap on this Mac</option>
                        <option value="fixed">One account</option>
                    </select>
                    {accountMode === 'fixed' && (
                        <input
                            value={accountName}
                            onChange={(e) => setAccountName(e.target.value)}
                            placeholder="work"
                            aria-label="Account name"
                            className={`${fieldClass} flex-1 font-mono`}
                            data-testid="remote-host-account-name"
                            spellCheck={false}
                        />
                    )}
                </div>
            </div>
            {accountMode !== 'none' && (
                <p className="text-[11px] text-gray-500" data-testid="remote-host-account-hint">
                    {accountMode === 'aswap'
                        ? 'A new session uses the account agent-swap has active on this Mac when it starts — its token file token-<alias> on the host. Open sessions keep theirs.'
                        : `New sessions use ~/.config/climanager-tokens/token-${accountName.trim() || '<name>'} on the host.`}
                </p>
            )}
            {!member && <label className="flex items-start gap-2 text-[11px] text-gray-400" data-testid="remote-host-runs-cli-manager-row">
                <input
                    type="checkbox"
                    checked={runsCliManager}
                    onChange={(e) => setRunsCliManager(e.target.checked)}
                    className="mt-0.5"
                    data-testid="remote-host-runs-cli-manager"
                />
                <span>
                    Open new sessions in CLI Manager on this host — they keep running there when this Mac is off, and the host&apos;s app shows
                    them. The host needs CLI Manager with «Sessions from other Macs» on. Instead of tmux; sessions already open stay where they are.
                </span>
            </label>}
            <p className="text-[11px] text-gray-500 font-mono truncate" data-testid="remote-host-destination">
                {made ? 'Reached with the login CLI Manager made for your Macs.' : target.trim() === '' ? 'Keys and jump hosts stay in ~/.ssh/config.' : destination ? `ssh ${destination}` : 'Not an ssh target this app accepts.'}
            </p>
            <div className="flex items-center gap-2">
                {error && <span className="text-[11px] text-red-400" role="alert" data-testid="remote-host-error">{error}</span>}
                <button type="button" onClick={onDone} className="ml-auto px-2.5 py-1 rounded text-xs text-gray-400 hover:text-white hover:bg-white/10">
                    Cancel
                </button>
                <button
                    type="submit"
                    disabled={saving || !name.trim() || !destination || (accountMode === 'fixed' && !/^[A-Za-z0-9_-]{1,64}$/.test(accountName.trim()))}
                    className="px-2.5 py-1 rounded text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:bg-white/5 disabled:text-gray-500"
                    data-testid="remote-host-save"
                >
                    {host ? 'Save' : 'Add host'}
                </button>
            </div>
        </form>
    )
}
