import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import type { RemoteHost } from '../../../../shared/remoteHosts'
import { aliasMac } from '../../../../shared/macGroup'
import { MyMacs, useMacGroup } from './MyMacs'
import { RemoteHostForm } from './RemoteHostForm'
import { RemoteHostRow } from './RemoteHostRow'
import { SessionsFromOtherMacsSetting } from './SessionsFromOtherMacsSetting'
import { Button } from '../ui'

/** The list as main has it, kept current by `remote-hosts-changed` (any window, the Control API's checks do not change it). */
export function useRemoteHosts(): RemoteHost[] | null {
    const [hosts, setHosts] = useState<RemoteHost[] | null>(null)
    useEffect(() => {
        let cancelled = false
        void window.api.listRemoteHosts().then((list) => { if (!cancelled) setHosts(list) }).catch(() => { if (!cancelled) setHosts([]) })
        const off = window.api.onRemoteHostsChanged((list) => setHosts(list))
        return () => {
            cancelled = true
            off()
        }
    }, [])
    return hosts
}

/**
 * Settings › Remote hosts (decision 0021): the hosts New session's «Where» offers. Saved here through its own
 * calls, never through Settings' Save. ~/.ssh/config is only read, for «Import from ssh config».
 */
export function RemoteHostsSettings() {
    const hosts = useRemoteHosts()
    const group = useMacGroup()
    const mine = new Set(group?.macs?.flatMap((mac) => mac.hostIds))
    const others = (hosts ?? []).filter((host) => !mine.has(host.id) && !(group?.macs?.some((mac) => mac.id === aliasMac(host.target))))
    const [adding, setAdding] = useState<{ target?: string } | null>(null)
    const [aliases, setAliases] = useState<string[]>([])

    // aliases not in the list yet — main leaves out the ones already added, so this follows the list
    useEffect(() => {
        let cancelled = false
        void window.api.listSshHosts().then((list) => { if (!cancelled) setAliases(list) }).catch(() => {})
        return () => { cancelled = true }
    }, [hosts])

    return (
        <div data-testid="remote-hosts-settings">
            <div className="mb-6 pb-6 border-b border-ds-line">
                <h3 className="text-ds-label font-semibold text-ds-ink mb-1">Remote hosts</h3>
                <p className="text-ds-control text-ds-ink-2">
                    Machines a new session can run on over ssh (New session › Where). Changes here are saved at once.
                </p>
            </div>

            {group && hosts && <MyMacs view={group} hosts={hosts} />}

            <div className="mb-6 pb-6 border-b border-ds-line space-y-2">
                <div className="flex items-center justify-between">
                    <h3 className="text-ds-label font-semibold text-ds-ink">Other servers</h3>
                    {!adding && (
                        <Button
                            type="button"
                            onClick={() => setAdding({})}
                            data-testid="remote-host-add"
                        >
                            <Plus size={14} /> Add server
                        </Button>
                    )}
                </div>
                <p className="text-ds-control text-ds-ink-2">
                    Machines you registered one by one. New sessions can run there{group?.macs ? '; nothing else is shared with them' : ''}. A session runs
                    inside tmux there — or in CLI Manager, when its entry says so — so it survives a dropped connection. Turning one off or
                    deleting it only stops new sessions.
                </p>
                {adding && (
                    <RemoteHostForm
                        key={adding.target ?? ''}
                        initialTarget={adding.target}
                        onSave={(input) => window.api.addRemoteHost(input)}
                        onDone={() => setAdding(null)}
                    />
                )}
                {hosts !== null && others.length === 0 && !adding && (
                    <p className="text-ds-control text-ds-ink-2" data-testid="remote-hosts-empty">
                        None yet. Add one, or import an alias from your ssh config below.
                    </p>
                )}
                <ul className="space-y-2" data-testid="remote-hosts-list">
                    {others.map((host) => <RemoteHostRow key={host.id} host={host} />)}
                </ul>
            </div>

            <SessionsFromOtherMacsSetting />

            <div className="mb-6 pb-6 border-b border-ds-line space-y-2" data-testid="remote-hosts-account-help">
                <h3 className="text-ds-label font-semibold text-ds-ink">Claude account</h3>
                <p className="text-ds-control text-ds-ink-2">
                    Over ssh a Mac's keychain is locked, so Claude there logs in with a setup token. Make one with{' '}
                    <code className="font-mono text-ds-ink">claude setup-token</code> and save it on the host as{' '}
                    <code className="font-mono text-ds-ink">~/.config/climanager-tokens/token-&lt;name&gt;</code> (mode 600). With «Follow aswap» the
                    name is the account agent-swap on this Mac has active — the host needs no aswap. The token stays on the host — the app keeps only the name. An account applies to sessions
                    started after it is set; open sessions keep theirs.
                </p>
            </div>

            {aliases.length > 0 && (
                <div className="space-y-2" data-testid="remote-hosts-import">
                    <h3 className="text-ds-label font-semibold text-ds-ink">Import from ssh config</h3>
                    <p className="text-ds-control text-ds-ink-2">Aliases in ~/.ssh/config that are not in the list. The file is only read.</p>
                    <ul className="flex flex-wrap gap-2">
                        {aliases.map((alias) => (
                            <li key={alias} className="max-w-full">
                                <Button
                                    type="button"
                                    onClick={() => setAdding({ target: alias })}
                                    className="max-w-full font-mono"
                                    data-testid="remote-host-import"
                                    data-alias={alias}
                                >
                                    <Plus size={14} className="shrink-0" /> <span className="truncate">{alias}</span>
                                </Button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    )
}
