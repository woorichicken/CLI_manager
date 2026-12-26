import { useEffect, useState } from 'react'
import { Loader2, Monitor, Plus } from 'lucide-react'
import { asOfWords } from '../../../../shared/hostCatalog'
import { GROUP_PROBLEM_TEXT, groupMacWords, macNames, type GroupCandidate, type GroupChip, type GroupMacView, type LeavingMacView, type MacGroupView } from '../../../../shared/macGroup'
import type { RemoteHost } from '../../../../shared/remoteHosts'
import { AddMacDialog } from './AddMacDialog'
import { RemoteHostForm } from './RemoteHostForm'
import { RemoveMacDialog } from './RemoveMacDialog'
import { CheckResult, useHostCheck } from './RemoteHostRow'

/** The group as main has it, kept current while it is shown. */
export function useMacGroup(): MacGroupView | null {
    const [view, setView] = useState<MacGroupView | null>(null)
    useEffect(() => {
        let cancelled = false
        const read = (): void => void window.api.getMacGroup().then((next) => { if (!cancelled) setView(next) }).catch(() => undefined)
        read()
        const stop = window.api.onMacGroupChanged(read)
        return () => {
            cancelled = true
            stop()
        }
    }, [])
    return view
}

const CHIP: Record<GroupChip['tone'], string> = {
    ok: 'text-emerald-300 bg-emerald-500/10',
    wait: 'text-amber-300 bg-amber-500/10',
    warn: 'text-amber-300 bg-amber-500/10',
    off: 'text-gray-400 bg-white/5'
}
const button = 'px-2 py-1 text-[11px] rounded bg-white/10 hover:bg-white/15 text-gray-200 disabled:opacity-50'

function accountOf(host: RemoteHost): string | null {
    if (!host.claudeAccount) return null
    return host.claudeAccount.mode === 'aswap' ? 'Claude: follows aswap' : `Claude: ${host.claudeAccount.name}`
}

/** Which login is missing, what the app would write to make it, and the button: nothing is written before it. */
function MissingLogins({ mac }: { mac: GroupMacView }) {
    const [error, setError] = useState<string | null>(null)
    const on = (pick: 'from' | 'to'): string => macNames([...new Set(mac.missing.map((login) => login[pick]))])
    const make = async (): Promise<void> => {
        const answer = await window.api.makeMacLogins(mac.id).catch(() => ({ ok: false as const, message: 'Could not ask for it.' }))
        setError(answer.ok ? null : answer.message)
    }
    return (
        <div className="mt-2 space-y-1.5" data-testid="group-mac-missing">
            <p className="text-[11px] text-gray-400">
                {mac.missing.map((login) => `${login.from} cannot open ${login.to}`).join(', ')}. CLI Manager can make {mac.missing.length > 1 ? 'those logins' : 'that login'}: an ssh key on {on('from')}, and a line marked climanager-group in ~/.ssh/authorized_keys on {on('to')}. Your own lines are not touched.
            </p>
            <button type="button" onClick={() => void make()} className={button} data-testid="group-mac-make-logins">Make {mac.missing.length > 1 ? 'those logins' : 'that login'}</button>
            {error && <p className="text-[11px] text-red-400" role="alert">{error}</p>}
        </div>
    )
}

/** One Mac of the group, once however many names it has here. */
function MacRow({ mac, hosts, onSignIn, onRemove }: { mac: GroupMacView; hosts: RemoteHost[]; onSignIn: (address: string) => void; onRemove: () => void }) {
    const entries = hosts.filter((host) => mac.hostIds.includes(host.id))
    const [editing, setEditing] = useState<string | null>(null)
    const { checking, result, run } = useHostCheck(entries[0])
    const { chip, notes, warnings } = groupMacWords(mac, asOfWords)
    const edited = entries.find((host) => host.id === editing)
    if (edited) {
        return (
            <li data-group-mac={mac.id}>
                <RemoteHostForm host={edited} member onSave={(input) => window.api.updateRemoteHost(edited.id, input)} onDone={() => setEditing(null)} />
            </li>
        )
    }
    return (
        <li className="rounded border border-white/10 bg-black/20 p-3" data-group-mac={mac.id} data-tone={chip.tone}>
            <div className="flex items-start gap-3">
                <Monitor size={15} className={`mt-0.5 shrink-0 ${mac.off || mac.appClosed ? 'text-gray-600' : 'text-teal-300'}`} />
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm text-white truncate" data-group-mac-name>{mac.name}</span>
                        <span className={`text-[11px] px-1.5 py-0.5 rounded shrink-0 ${CHIP[chip.tone]}`} data-group-mac-chip>{chip.text}</span>
                    </div>
                    {entries.length > 1 && (
                        <p className="text-[11px] text-gray-500" data-group-mac-names>
                            Two names here:{' '}
                            {entries.map((host, index) => (
                                <span key={host.id}>
                                    {index > 0 && <span className="mx-1.5 text-gray-600">|</span>}
                                    <span className="text-gray-200">{host.name}</span>{accountOf(host) ? ` · ${accountOf(host)}` : ''}
                                </span>
                            ))}
                        </p>
                    )}
                    {entries.length === 1 && accountOf(entries[0]) && <p className="text-[11px] text-gray-500">{accountOf(entries[0])}</p>}
                    {notes.map((note) => <p key={note} className="text-[11px] text-gray-500" data-group-mac-note>{note}</p>)}
                    {warnings.map((warning) => <p key={warning} className="text-[11px] text-amber-300" data-group-mac-warning>{warning}</p>)}
                </div>
            </div>
            {mac.missing.length > 0 && <MissingLogins mac={mac} />}
            {mac.signIn && (
                <button type="button" onClick={() => onSignIn(mac.signIn!)} className={`${button} mt-2`} data-testid="group-mac-sign-in">Sign in again…</button>
            )}
            <div className="mt-2 flex items-center gap-2 flex-wrap">
                {entries.length > 0 && (
                    <button type="button" onClick={run} disabled={checking} className={`${button} flex items-center gap-1`} data-testid="group-mac-check">
                        {checking && <Loader2 size={11} className="animate-spin" />}
                        {checking ? 'Checking…' : 'Check'}
                    </button>
                )}
                {entries.map((host) => (
                    <button key={host.id} type="button" onClick={() => setEditing(host.id)} className={button} data-testid="group-mac-edit" data-host={host.id}>
                        {entries.length > 1 ? `Edit «${host.name}»` : 'Edit'}
                    </button>
                ))}
                <button type="button" onClick={onRemove} className={`${button} ml-auto`} data-testid="group-mac-remove">Remove from group…</button>
            </div>
            {result && <CheckResult result={result} hostName={mac.name} />}
        </li>
    )
}

/** This Mac, with what another one needs to add it: its address, and the fingerprint ssh will show there. */
function ThisMac({ me }: { me: MacGroupView['me'] }) {
    return (
        <li className="rounded border border-white/10 bg-black/20 p-3 flex items-start gap-3" data-group-mac={me.id}>
            <Monitor size={15} className="mt-0.5 shrink-0 text-teal-300" />
            <div className="min-w-0">
                <div className="flex items-center gap-2">
                    <span className="text-sm text-white truncate" data-group-mac-name>{me.name}</span>
                    <span className="text-[11px] px-1.5 py-0.5 rounded shrink-0 text-gray-400 bg-white/5">This Mac</span>
                </div>
                {me.address && me.fingerprint && (
                    <p className="text-[11px] text-gray-500 break-all select-text" data-testid="this-mac-address">
                        To add it from another Mac: <span className="font-mono text-gray-300">{me.address}</span> · <span className="font-mono">{me.fingerprint}</span>
                    </p>
                )}
                {!me.problem && me.off && <p className="text-[11px] text-gray-500" data-testid="this-mac-remote-login-off">To add this Mac from another one, turn on Remote Login for your user: System Settings › General › Sharing.</p>}
                {me.problem && <p className="text-[11px] text-amber-300" data-testid="this-mac-problem">{GROUP_PROBLEM_TEXT[me.problem].replace(/\bthere\b/g, 'here').replace(/^Its /, 'This Mac\'s ')}</p>}
            </div>
        </li>
    )
}

/** A Mac that was taken out: who has it off already, and who hears of it later. */
function LeavingRow({ mac }: { mac: LeavingMacView }) {
    return (
        <div className="rounded border border-white/10 bg-black/10 p-3 flex items-start gap-3" data-leaving-mac={mac.id}>
            <div className="min-w-0 flex-1 text-[11px] text-gray-400">
                <p className="text-xs text-gray-300">{mac.name} was taken out.</p>
                <p>Taken off on {macNames(mac.doneOn)}.</p>
                {mac.waiting.length > 0 && <p className="text-amber-300">{macNames(mac.waiting)} {mac.waiting.length > 1 ? 'have' : 'has'} not heard yet — {mac.waiting.length > 1 ? 'they follow when they are' : 'it follows when it is'} on.</p>}
                {mac.itself === 'waiting' && <p className="text-amber-300">{mac.name} itself has not heard yet: what CLI Manager wrote there goes once it is on.</p>}
                {mac.itself === 'told' && <p>{mac.name} was told: what CLI Manager wrote there goes when CLI Manager is open on it.</p>}
                {mac.itself === 'no_way' && <p className="text-amber-300">This Mac has no way to {mac.name}, so it is not told. What CLI Manager wrote there stays until its group is ended there.</p>}
            </div>
            <button type="button" onClick={() => void window.api.stopWaitingForMac(mac.id)} className={button} data-testid="leaving-stop">Stop waiting</button>
        </div>
    )
}

/** What a Mac is waiting for, before it is confirmed. */
function candidateLines(macs: GroupCandidate[], me: string): string[] {
    const named = (pick: (mac: GroupCandidate) => boolean): string[] => macs.filter(pick).map((mac) => mac.name)
    const off = named((mac) => mac.off)
    const update = named((mac) => mac.update)
    const oneWay = named((mac) => !mac.off && !mac.update && mac.reachesBack === false)
    const twice = named((mac) => mac.otherNames.length > 0)
    const logins = macs.flatMap((mac) => mac.needs)
    return [
        ...(twice.length ? [`${macNames(twice)} ${twice.length > 1 ? 'are' : 'is'} listed here under two names. ${twice.length > 1 ? 'Each' : 'It'} counts as one Mac; both names and their Claude accounts stay.`] : []),
        ...(off.length ? [`${macNames(off)} ${off.length > 1 ? 'are' : 'is'} off and hears of it when it is on.`] : []),
        ...(update.length ? [`${macNames(update)}: its CLI Manager is too old for groups. It takes part after its update.`] : []),
        ...(logins.length
            ? [`${logins.map((login) => `${login.from} cannot open ${login.to} yet`).join(', ')}: CLI Manager makes ${logins.length > 1 ? 'those logins' : 'that login'} — an ssh key on ${macNames([...new Set(logins.map((login) => login.from))])}, and a line marked climanager-group in ~/.ssh/authorized_keys on ${macNames([...new Set(logins.map((login) => login.to))])}. Your own lines are not touched.`]
            : [...(oneWay.length ? [`${macNames(oneWay)} does not have ${me} in its own Remote hosts.`] : []), 'No key or ssh file is changed.'])
    ]
}

/** Nothing is changed before the button is pressed: who is asked, what will be shared, and what is not touched. */
function Offer({ view, macs, onNotNow }: { view: MacGroupView; macs: GroupCandidate[]; onNotNow: () => void }) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const elsewhere = macs.filter((mac) => mac.otherGroup)
    const all = macs.filter((mac) => !mac.otherGroup)
    const [left, setLeft] = useState<string[]>([])
    const free = all.filter((mac) => !left.includes(mac.id))
    const making = view.macs === null
    const everyone = making ? [view.me.name, ...free.map((mac) => mac.name)] : free.map((mac) => mac.name)
    const mutual = free.every((mac) => mac.reachesBack && !mac.update && free.every((other) => other.id === mac.id || mac.reaches?.includes(other.id)))
    const confirm = async (): Promise<void> => {
        setBusy(true)
        setError(null)
        try {
            const answer = await window.api.confirmMacGroup(free.map((mac) => mac.id), { members: (view.macs ?? []).map((mac) => mac.id), logins: free.flatMap((mac) => mac.needs).map((login) => ({ from: login.fromId, to: login.toId })) })
            if (!answer.ok) setError(answer.message)
        } catch {
            setError('Could not change the group.')
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="rounded border border-blue-500/30 bg-blue-500/10 p-3 space-y-2" data-testid="mac-group-offer">
            {all.length > 0 && (
                <>
                    <p className="text-sm font-medium text-white">{making ? 'Make these Macs a group?' : `Add ${macNames(everyone)} to your Macs?`}</p>
                    <p className="text-xs text-gray-200">
                        {making
                            ? `${macNames(everyone)} ${mutual ? 'already reach each other' : 'run CLI Manager'}. As a group they share notices, jobs, checklists, loops and the inbox — and only with each other.`
                            : `${macNames(everyone)} ${everyone.length > 1 ? 'are' : 'is'} registered here and not in your group. Added, ${everyone.length > 1 ? 'they share' : 'it shares'} notices, jobs, checklists, loops and the inbox with the others.`}
                    </p>
                    {all.length > 1 && (
                        <div className="flex flex-wrap gap-x-4 gap-y-1" role="group" aria-label="Which Macs">
                            {all.map((mac) => (
                                <label key={mac.id} className="flex items-center gap-1.5 text-xs text-gray-200">
                                    <input type="checkbox" checked={!left.includes(mac.id)} data-testid="mac-group-pick" data-mac={mac.id} onChange={(event) => setLeft((ids) => (event.target.checked ? ids.filter((id) => id !== mac.id) : [...ids, mac.id]))} />
                                    {mac.name}
                                </label>
                            ))}
                        </div>
                    )}
                    <p className="text-xs text-gray-400" data-mac-group-lines>{candidateLines(free, view.me.name).join(' ')}</p>
                </>
            )}
            {elsewhere.map((mac) => (
                <p key={mac.id} className="text-xs text-amber-300" data-mac-group-elsewhere>
                    {mac.name} is in a group with {macNames(mac.otherGroup!) || 'other Macs'}. {making ? `Add ${view.me.name} there from one of them, or take it out there first.` : 'Take it out there first.'}
                </p>
            ))}
            {error && <p className="text-xs text-red-400" role="alert" data-mac-group-error>{error}</p>}
            {all.length > 0 && (
                <div className="flex items-center gap-2 pt-1">
                    <button type="button" disabled={busy || !free.length} onClick={() => void confirm()} className="px-2.5 py-1 rounded text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-60" data-testid="mac-group-confirm">
                        {making ? `Make a group of ${everyone.length} Macs` : 'Add to my Macs'}
                    </button>
                    <button type="button" disabled={busy} onClick={onNotNow} className="px-2 py-1 rounded text-[11px] bg-white/10 hover:bg-white/15 text-gray-200" data-testid="mac-group-not-now">
                        Not now
                    </button>
                </div>
            )}
        </div>
    )
}

/** Settings › Remote hosts › My Macs (decision 0035): the person's Macs that are one group. */
export function MyMacs({ view, hosts }: { view: MacGroupView; hosts: RemoteHost[] }) {
    const [asked, setAsked] = useState(false)
    const [adding, setAdding] = useState<{ address?: string } | null>(null)
    const [removing, setRemoving] = useState<string | null>(null)
    const offered = view.candidates.length > 0 && (!view.dismissed || asked)
    return (
        <div className="mb-6 pb-6 border-b border-white/10 space-y-2" data-testid="my-macs" data-group={view.macs ? 'true' : 'false'}>
            <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-white">My Macs</h3>
                {(view.macs || view.candidates.length === 0 || view.dismissed) && (
                    <button type="button" onClick={() => setAdding({})} className="px-2.5 py-1 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 flex items-center gap-1" data-testid="add-mac">
                        <Plus size={12} /> Add a Mac
                    </button>
                )}
            </div>
            {removing && <RemoveMacDialog macId={removing} onClose={() => setRemoving(null)} />}
            {adding && <AddMacDialog address={adding.address} onClose={() => setAdding(null)} />}
            <p className="text-xs text-gray-400">
                Your Macs that run CLI Manager. Each is registered on the others, and notices, Autocron jobs, checklists, loops and the inbox are shared
                between them.
            </p>
            {view.apiOff && <p className="text-xs text-amber-300" data-testid="my-macs-api-off">This Mac&apos;s Control API is off (Settings › Agents), so your other Macs are not reached and nothing is shared.</p>}
            {(view.macs || view.candidates.length === 0) && (
                <ul className="space-y-2" data-testid="my-macs-list">
                    <ThisMac me={view.me} />
                    {(view.macs ?? []).map((mac) => <MacRow key={mac.id} mac={mac} hosts={hosts} onSignIn={(address) => setAdding({ address })} onRemove={() => setRemoving(mac.id)} />)}
                </ul>
            )}
            {view.leaving.map((mac) => <LeavingRow key={mac.id} mac={mac} />)}
            {offered && <Offer view={view} macs={view.candidates} onNotNow={() => { setAsked(false); void window.api.macGroupNotNow() }} />}
            {!offered && view.candidates.length > 0 && (
                <button type="button" onClick={() => setAsked(true)} className={button} data-testid="mac-group-ask">
                    {view.macs ? `Add ${macNames(view.candidates.map((mac) => mac.name))}…` : 'Make a group…'}
                </button>
            )}
            {!view.macs && view.candidates.length === 0 && (
                <p className="text-xs text-gray-500" data-testid="my-macs-empty">
                    No other Mac yet. Add one with CLI Manager on it: you sign in there once.
                </p>
            )}
        </div>
    )
}
