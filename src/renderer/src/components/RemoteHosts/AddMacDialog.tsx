import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { keepDrawing } from '../../../../shared/terminalCopy'
import { macNames, type GroupAddPlan, type GroupAddStep } from '../../../../shared/macGroup'

const ROWS = 10
const COLS = 72

/** ssh's own terminal: it shows the fingerprint and asks for the password. What is typed goes to it and is kept nowhere. */
function SignIn({ onDone }: { onDone: (ok: boolean) => void }) {
    const box = useRef<HTMLDivElement>(null)
    const done = useRef(onDone)
    done.current = onDone
    useEffect(() => {
        const term = new Terminal({ rows: ROWS, cols: COLS, fontSize: 11, fontFamily: 'Menlo, Monaco, monospace', cursorBlink: true, scrollback: 200, theme: { background: '#000000', foreground: '#e0e0e0' } })
        keepDrawing(term)
        term.open(box.current!)
        const stop = window.api.onMacSignIn((said) => {
            if (said.data !== undefined) term.write(said.data)
            if (said.signedIn !== undefined) done.current(said.signedIn)
        })
        const typed = term.onData((data) => window.api.typeToMac(data))
        void window.api.signInToMac(COLS, ROWS).then((started) => { if (!started) done.current(false) }).catch(() => done.current(false))
        term.focus()
        return () => {
            stop()
            typed.dispose()
            term.dispose()
        }
    }, [])
    return <div ref={box} className="rounded bg-black p-2 overflow-hidden" data-testid="add-mac-terminal" />
}

const lineWords = (count: number): string => `${count} ${count === 1 ? 'line' : 'lines'}`

/** «on Studio gets 3 lines, on the other three 1 line each» */
function keysWords(plan: GroupAddPlan): string {
    const many = plan.lines.filter((entry) => entry.count > 1)
    const one = plan.lines.filter((entry) => entry.count === 1)
    const parts = many.map((entry) => `on ${entry.name} gets ${lineWords(entry.count)}`)
    if (one.length) parts.push(`${parts.length ? 'on' : 'gets 1 line on'} ${macNames(one.map((entry) => entry.name))}${parts.length ? ` ${lineWords(1)}${one.length > 1 ? ' each' : ''}` : one.length > 1 ? ' each' : ''}`)
    return parts.join(', ')
}

function Plan({ plan }: { plan: GroupAddPlan }) {
    return (
        <>
            <p className="text-xs text-gray-200" data-testid="add-mac-who">
                {macNames(plan.macs)} will be able to <strong className="text-white">open each other&apos;s terminals</strong> as you, and share notices, jobs, checklists, loops and the inbox.
            </p>
            <p className="text-xs text-gray-400">What is changed when you press Add:</p>
            <ul className="list-disc pl-5 space-y-1.5 text-xs text-gray-200" data-testid="add-mac-changes">
                <li>On each of the {plan.macs.length} Macs: an ssh key made by CLI Manager, if it has none. It never leaves that Mac.</li>
                <li>
                    <code className="font-mono">~/.ssh/authorized_keys</code> {keysWords(plan)} — marked <code className="font-mono">climanager-group</code>. Your own lines are not touched.
                </li>
                <li>Remote hosts on each Mac gets the ones it does not have, and «Sessions from other Macs» is turned on, so they can open sessions there.</li>
            </ul>
            <div className="rounded border border-white/10 bg-black/30 px-3 py-2 text-[11px] text-gray-400 space-y-1" data-testid="add-mac-facts">
                <p>{[plan.name, plan.version && `CLI Manager ${plan.version}`, 'Remote Login on', plan.sameNetwork ? 'same network only' : 'same network or Tailscale'].filter(Boolean).join(' · ')}</p>
                <p className="font-mono break-all">{plan.fingerprint}</p>
                {plan.leftOut.length > 0 && <p className="text-amber-300" data-testid="add-mac-left-out">{macNames(plan.leftOut)} {plan.leftOut.length > 1 ? 'are' : 'is'} not in this group: notices, jobs, checklists, loops and the inbox stop being shared with {plan.leftOut.length > 1 ? 'them' : 'it'}. To keep that, cancel and make a group with {plan.leftOut.length > 1 ? 'them' : 'it'} first.</p>}
                {plan.off.length > 0 && <p className="text-amber-300">{macNames(plan.off)} {plan.off.length > 1 ? 'are' : 'is'} off. {plan.off.length > 1 ? 'They are' : 'It is'} registered when {plan.off.length > 1 ? 'they are' : 'it is'} on.</p>}
            </div>
        </>
    )
}

/** Settings › My Macs › Add a Mac (decision 0035): the address, one sign-in when no key lets this Mac in, and what will change. */
export function AddMacDialog({ address: given, onClose }: { address?: string; onClose: () => void }) {
    const [address, setAddress] = useState(given ?? '')
    /** The address of the try that is going on: what ssh asks below is about that Mac. */
    const [started, setStarted] = useState('')
    const [step, setStep] = useState<GroupAddStep | null>(null)
    const [signedIn, setSignedIn] = useState<boolean | null>(null)
    const [attempt, setAttempt] = useState(0)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const input = useRef<HTMLInputElement>(null)
    useEffect(() => { input.current?.focus() }, [])

    const go = async (next: () => Promise<GroupAddStep>): Promise<void> => {
        setBusy(true)
        setError(null)
        try {
            const reached = await next()
            if (reached.step === 'done') onClose()
            else setStep(reached)
        } catch {
            setStep({ step: 'error', message: 'That did not work. Try again.' })
        } finally {
            setBusy(false)
        }
    }
    const start = (newKey = false): void => {
        if (busy || !address.trim()) return
        setSignedIn(null)
        setStarted(address.trim())
        // the terminal of the try before goes first: a new one may ask only once main is ready for it
        setStep(null)
        setAttempt((n) => n + 1)
        void go(() => window.api.startAddMac(address, newKey))
    }
    const cancel = (): void => {
        void window.api.cancelAddMac()
        onClose()
    }
    const confirm = async (): Promise<void> => {
        setBusy(true)
        setError(null)
        try {
            const answer = await window.api.confirmAddMac()
            if (answer.ok) return onClose()
            // the new list first: the next press is about that one
            if (answer.changed) await go(() => window.api.lookAtMac())
            setError(answer.message)
        } catch {
            setError('Could not add it. Nothing was changed.')
        } finally {
            setBusy(false)
        }
    }
    const signing = step?.step === 'signin'
    const again = step?.step === 'error' && step.again
    const primary = 'px-3 py-1.5 rounded text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50'
    return (
        <div
            // a click on its plain words keeps the keyboard here, and with it Esc: Settings is behind it
            tabIndex={-1}
            className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60 outline-none"
            data-testid="add-mac-dialog"
            data-step={step?.step ?? 'address'}
            onKeyDown={(event) => {
                // Esc in the terminal is ssh's own
                if (event.key !== 'Escape' || (event.target as HTMLElement).closest('[data-testid="add-mac-terminal"]')) return
                event.preventDefault()
                event.stopPropagation()
                cancel()
            }}
        >
            <div className="w-[560px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-48px)] overflow-y-auto rounded-lg border border-white/10 bg-[#1e1e20] shadow-2xl p-5 space-y-3" role="dialog" aria-modal="true" aria-label="Add a Mac">
                {step?.step === 'confirm' ? (
                    <>
                        <h3 className="text-sm font-semibold text-white">Add «{step.plan.name}» to your Macs?</h3>
                        <Plan plan={step.plan} />
                    </>
                ) : (
                    <>
                        <h3 className="text-sm font-semibold text-white">Add a Mac</h3>
                        <form onSubmit={(event) => { event.preventDefault(); start() }} className="space-y-1">
                            <label className="block text-xs text-gray-400" htmlFor="add-mac-address">Address</label>
                            <input
                                id="add-mac-address"
                                ref={input}
                                value={address}
                                // not disabled: that would drop the keyboard to the page behind, and Esc with it
                                readOnly={busy}
                                aria-busy={busy}
                                onChange={(event) => { setAddress(event.target.value); if (step) setStep(null) }}
                                placeholder="you@studio.local"
                                spellCheck={false}
                                className="w-full bg-black/40 border border-white/10 rounded px-2.5 py-1.5 text-xs font-mono text-white outline-none focus:border-blue-500/50 placeholder-gray-600 read-only:opacity-60"
                                data-testid="add-mac-address"
                            />
                        </form>
                        {signing && (
                            <>
                                <p className="text-xs text-gray-200" data-testid="add-mac-signing-in">This Mac cannot sign in to <span className="font-mono text-white break-all">{started}</span> yet. Sign in once below — ssh asks, and CLI Manager keeps neither the password nor what you type.</p>
                                <SignIn key={attempt} onDone={(ok) => { setSignedIn(ok); if (ok) void go(() => window.api.lookAtMac()) }} />
                                {signedIn === false && <p className="text-xs text-amber-300" data-testid="add-mac-not-in">ssh ended without signing in. Press Continue to try again.</p>}
                            </>
                        )}
                        {step?.step === 'error' && <p className="text-xs text-amber-300" role="alert" data-testid="add-mac-error">{step.message}</p>}
                        {step?.step === 'error' && step.newKey && <button type="button" disabled={busy} onClick={() => start(true)} className="px-2 py-1 rounded text-[11px] bg-white/10 hover:bg-white/15 text-gray-200" data-testid="add-mac-new-key">It is my Mac: use the new key</button>}
                        {(!step || signing || (step.step === 'error' && step.remoteLogin)) && (
                            <p className="text-[11px] text-gray-500">
                                The address{signing ? ' and the same fingerprint are' : ' is'} shown on that Mac: Settings › Remote hosts › My Macs. No «Remote Login»? Turn it on there: System Settings › General › Sharing.
                            </p>
                        )}
                    </>
                )}
                {error && <p className="text-xs text-red-400" role="alert" data-testid="add-mac-refused">{error}</p>}
                <div className="flex justify-end gap-2 pt-1">
                    <button type="button" onClick={cancel} className="px-3 py-1.5 rounded text-xs bg-white/10 hover:bg-white/15 text-gray-200" data-testid="add-mac-cancel">Cancel</button>
                    {step?.step === 'confirm'
                        ? <button type="button" disabled={busy} onClick={() => void confirm()} className={primary} data-testid="add-mac-confirm">Add to my Macs</button>
                        : <button type="button" disabled={busy || !address.trim() || (signing && signedIn !== false)} onClick={() => (again ? void go(() => window.api.lookAtMac()) : start())} className={primary} data-testid="add-mac-continue">{busy ? 'Looking…' : 'Continue'}</button>}
                </div>
            </div>
        </div>
    )
}
