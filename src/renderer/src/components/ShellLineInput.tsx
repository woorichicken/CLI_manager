import React, { useLayoutEffect, useRef, useState } from 'react'
import { canTakeLine, shellLineProblem, type ShellFront, type ShellLineResult } from '../../../shared/shellLine'

interface ShellLineInputProps {
    sessionId: string
    /** what reads a line now; null until the first read answers */
    front: ShellFront | null
    /** something was typed: the output is worth reading soon */
    onTyped: () => void
}

function wordsFor(front: ShellFront | null): { placeholder: string; note: string | null } {
    if (!front) return { placeholder: 'Reading the terminal…', note: null }
    switch (front.kind) {
        case 'shell': return { placeholder: 'Type a command — Enter runs it', note: null }
        case 'program': return { placeholder: `Type a line for ${front.name}`, note: `${front.name} is running — your line goes to it, not to the shell.` }
        case 'unknown': return { placeholder: 'Type a line — Enter sends it', note: null }
        case 'secret': return { placeholder: 'Password', note: `The terminal asks «${front.prompt}» — what you type is hidden and not kept.` }
        case 'fullscreen': return { placeholder: 'Go to the session to type', note: `${front.name ?? 'A program'} uses the whole terminal. Go to the session to work in it.` }
        case 'closed': return { placeholder: 'Nothing to type into', note: front.reason }
    }
}

/**
 * One line for the shell shown above it (855de93e). No terminal is attached here: main types the line and the panel
 * reads the result back. A password is typed into a field whose words live in the DOM only.
 */
export function ShellLineInput({ sessionId, front, onTyped }: ShellLineInputProps): React.ReactElement {
    const input = useRef<HTMLInputElement>(null)
    const [sending, setSending] = useState(false)
    const [refused, setRefused] = useState<Extract<ShellLineResult, { status: 'rejected' }> | null>(null)
    const { placeholder, note } = wordsFor(front)
    const secret = front?.kind === 'secret' ? front.prompt : null
    const open = front !== null && canTakeLine(front)

    // before the paint: a command half written must not turn into a password, nor a password into readable words
    useLayoutEffect(() => {
        const field = input.current
        return () => { if (field) field.value = '' }
    }, [secret])

    const send = async (clear = false): Promise<void> => {
        const field = input.current
        if (!field || !front || !open || sending) return
        const text = field.value
        setSending(true)
        setRefused(null)
        let result: ShellLineResult
        try {
            result = await window.api.sendShellLine(sessionId, { text, front, ...(clear ? { clear: true } : {}) })
        } catch {
            result = { status: 'rejected', reason: 'failed', message: 'The terminal did not take the line.' }
        }
        setSending(false)
        if (result.status === 'sent' || front.kind === 'secret') field.value = ''
        if (result.status === 'rejected') setRefused(result)
        onTyped()
        field.focus()
    }

    const interrupt = async (): Promise<void> => {
        await window.api.interruptShell(sessionId)
        onTyped()
        input.current?.focus()
    }

    return (
        <form
            className="shell-line"
            data-shell-line={sessionId}
            data-front={front?.kind ?? 'reading'}
            onSubmit={(event) => {
                event.preventDefault()
                void send()
            }}
        >
            {refused ? (
                <div className="shell-line-note is-error" role="alert" data-shell-line-refused={refused.reason}>
                    {refused.message}
                    {refused.reason === 'line_busy' && (
                        <>
                            <code>{refused.held}</code>
                            <button type="button" onClick={() => void send(true)}>Clear it and run mine</button>
                        </>
                    )}
                </div>
            ) : note && <div className="shell-line-note" role="status">{note}</div>}
            <div className="shell-line-row">
                <span className="shell-line-mark" aria-hidden="true">›</span>
                <input
                    ref={input}
                    type={secret ? 'password' : 'text'}
                    aria-label={secret ? 'Password for the terminal' : 'Line for the terminal'}
                    placeholder={placeholder}
                    disabled={!open}
                    readOnly={sending}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-app-shortcuts="true"
                    onInput={() => refused && setRefused(null)}
                    onPaste={(event) => {
                        const pasted = event.clipboardData.getData('text').replace(/[\r\n]+$/, '')
                        const problem = shellLineProblem(pasted)
                        if (!problem) return
                        event.preventDefault()
                        setRefused({ status: 'rejected', reason: 'bad_line', message: problem })
                    }}
                    onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                            // the Enter that ends a Korean syllable is not the line's
                            if (event.key === 'Enter') event.preventDefault()
                            return
                        }
                        const field = event.currentTarget
                        if (event.key === 'Enter' && event.repeat) event.preventDefault()
                        if (event.key === 'Escape' && field.value) {
                            event.preventDefault()
                            event.stopPropagation()
                            field.value = ''
                            setRefused(null)
                        }
                        if (event.code === 'KeyC' && event.ctrlKey && !event.metaKey && field.selectionStart === field.selectionEnd && front?.kind !== 'shell') {
                            event.preventDefault()
                            void interrupt()
                        }
                    }}
                />
                {front && (front.kind === 'program' || front.kind === 'secret' || front.kind === 'unknown') && (
                    <button type="button" title="Stop what is running (⌃C)" onClick={() => void interrupt()} data-shell-interrupt>⌃C</button>
                )}
                <button type="submit" disabled={!open || sending} data-shell-send>{front?.kind === 'shell' ? 'Run' : 'Send'}</button>
            </div>
        </form>
    )
}
