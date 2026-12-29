import { useEffect, useId, useRef, useState } from 'react'
import type { PluginInstallChoice, PluginInstallMac, PluginInstallOutcome, PluginInstallPreview } from '../../../../shared/plugins'
import { MacsPicker, type MacSelection } from '../MacsPicker'

export function usePluginInstallMacs({ token, source, kind, otherMacs }: PluginInstallPreview, busy: boolean, showingResults: boolean) {
    const name = useId()
    const [macs, setMacs] = useState<PluginInstallMac[]>([])
    const [checking, setChecking] = useState(true)
    const [failed, setFailed] = useState(false)
    const [unavailable, setUnavailable] = useState(false)
    const [scope, setScope] = useState<MacSelection>(otherMacs ? [] : 'local')
    const [turnOn, setTurnOn] = useState<string[]>([])

    const [removed, setRemoved] = useState('')
    const last = useRef({ macs, scope })
    last.current = { macs, scope }

    useEffect(() => {
        if (kind === 'update' || busy || showingResults) return
        let open = true
        let reading = false
        let changed = false
        const refresh = async () => {
            if (reading) {
                changed = true
                return
            }
            reading = true
            setChecking(true)
            try {
                do {
                    changed = false
                    const rows = await window.api.pluginInstallMacs(token).catch(() => undefined)
                    if (!open) return
                    if (changed) continue
                    setUnavailable(rows === null)
                    setFailed(rows === undefined)
                    if (!rows) return
                    const available = new Map(rows.filter((row) => !row.local && row.eligible).map((row) => [row.id, row]))
                    const previous = last.current
                    const dropped = previous.macs.filter(({ local, id, eligible }) =>
                        !local && eligible && !available.has(id) && (previous.scope === 'group' || Array.isArray(previous.scope) && previous.scope.includes(id)))
                    const gone = previous.macs.filter((mac) => !mac.local && !rows.some((row) => row.id === mac.id) && !dropped.includes(mac))
                    const notices = [
                        dropped.length ? `No longer selected: ${dropped.map((mac) => mac.name).join(', ')}.` : '',
                        gone.length ? `No longer listed: ${gone.map((mac) => mac.name).join(', ')}.` : ''
                    ].filter(Boolean)
                    if (notices.length) setRemoved(notices.join(' '))
                    setMacs(rows)
                    setScope((value) => {
                        if (!rows.length && !otherMacs) return 'local'
                        return Array.isArray(value) ? value.filter((id) => available.has(id)) : value
                    })
                    setTurnOn((ids) => ids.filter((id) => available.get(id)?.enable === 'ask'))
                } while (changed)
            } finally {
                reading = false
                if (open) setChecking(false)
            }
        }
        const unsubscribe = window.api.onPluginsChanged(refresh)
        void refresh()
        return () => {
            open = false
            unsubscribe()
        }
    }, [token, kind, busy, showingResults, otherMacs])

    const selected = macs.filter(({ id, local, eligible }) => !local && eligible && (scope === 'group' || Array.isArray(scope) && scope.includes(id)))
    const choices: PluginInstallChoice[] = selected.map(({ id, enable }) => ({ id, turnOn: enable === 'ask' && turnOn.includes(id) }))
    const apiOff = macs.find((mac) => mac.local && mac.message === 'Turn on the Control API on this Mac.')
    const skipped = scope === 'group' && !apiOff ? macs.filter((mac) => !mac.local && !mac.eligible) : []
    const count = choices.length + (otherMacs ? 0 : 1)

    const picker = () => {
        if (failed) return <p className="text-ds-control text-ds-warning">Could not check other Macs. Close this window and try again.</p>
        if (!macs.length) {
            if (!otherMacs || unavailable) return null
            return <p className="text-ds-control text-ds-ink-2">{checking ? 'Checking other Macs…' : 'No other Macs in the group.'}</p>
        }
        if (source.kind === 'folder') return (
            <p className="text-ds-control text-ds-ink-2">
                This Mac only. A plugin used from a folder cannot be installed on other Macs — put it on GitHub and install it from there.
            </p>
        )
        const rows = scope !== 'local' && (
            <div className="mt-2 space-y-1 break-words">
                {macs.map(({ id, name, message, local, eligible, enable }) => {
                    const active = !local && eligible && Array.isArray(scope) && !checking
                    return (
                        <div key={id} data-plugin-mac={id} className="flex justify-between gap-3">
                            <label className="flex items-center gap-2 min-w-0">
                                <input type="checkbox" disabled={!active || busy}
                                    checked={!!local || selected.some((mac) => mac.id === id)}
                                    onChange={(event) => {
                                        if (!Array.isArray(scope)) return
                                        setRemoved('')
                                        setScope(event.target.checked ? [...scope, id] : scope.filter((item) => item !== id))
                                        setTurnOn(turnOn.filter((item) => item !== id))
                                    }} />
                                <span className={(local ? !otherMacs : eligible) ? 'min-w-0' : 'min-w-0 opacity-40'}>{name}{local && ' (this Mac)'}</span>
                            </label>
                            {message && !(local && apiOff) && <span className={enable || !local && !eligible ? 'min-w-0 text-right text-ds-warning' : 'min-w-0 text-right text-ds-ink-2'}>{message}</span>}
                        </div>
                    )
                })}
                {selected.map(({ id, name, enable }) => enable === 'ask' ? (
                    <label key={id} className="flex items-center gap-2 pt-1">
                        <input type="checkbox" disabled={busy || checking} checked={turnOn.includes(id)}
                            onChange={(event) => setTurnOn(event.target.checked ? [...turnOn, id] : turnOn.filter((item) => item !== id))} />
                        <span className="min-w-0">Turn on plugins on {name} too — only this plugin starts there</span>
                    </label>
                ) : enable === 'there' ? (
                    <p key={id} className="pt-1 text-ds-ink-2">Other plugins are enabled on {name}. Turn on plugins there.</p>
                ) : null)}
                <p className="pt-1 text-ds-ink-2">
                    The other Macs get exactly commit {source.commit.slice(0, 12)}. Sign-ins and settings are not copied. A Mac that joins later is not included.
                </p>
            </div>
        )
        return (
            <div className="text-ds-control text-ds-ink">
                {otherMacs ? rows : (
                    <MacsPicker name={name} value={scope} localFirst initialIds={[]} disabled={busy || checking}
                        onChange={(next) => { setScope(next); setTurnOn([]); setRemoved('') }}>
                        {rows}
                    </MacsPicker>
                )}
            </div>
        )
    }

    const refreshing = scope !== 'local' && (checking || failed)
    return {
        choices, skipped, count, refreshing, unavailable, showCount: scope !== 'local',
        picker: <>
            {picker()}
            {apiOff && <p className="text-ds-control text-ds-warning">{apiOff.message}</p>}
            {!!removed.length && <p className="text-ds-control text-ds-warning break-words" data-testid="plugin-install-removed">
                {removed}
            </p>}
        </>
    }
}

export function PluginInstallResults({ results }: { results: PluginInstallOutcome[] }) {
    return (
        <div className="text-ds-control text-ds-ink space-y-1 break-words" data-testid="plugin-install-results" role="status">
            {results.map(({ id, name, message }) => (
                <div key={id} className="flex justify-between gap-3" data-plugin-result={id}>
                    <span className="min-w-0">{name}</span>
                    <span className={['Installed · Running', 'Installed · Ready', 'Already installed'].includes(message) ? 'min-w-0 text-right' : 'min-w-0 text-right text-ds-warning'}>
                        {message}
                    </span>
                </div>
            ))}
        </div>
    )
}
