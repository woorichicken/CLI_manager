import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Check, ChevronDown, ChevronUp, ClipboardList, HelpCircle, ShieldQuestion, Terminal as TerminalIcon, X } from 'lucide-react'
import type { ChatTransport, PromptAnswer, PromptMenu, PromptOption } from '../../../../shared/conversation'
import { Button, Input } from '../ui'
import { quickApprovalOptions } from './quickApprovals'

const APPROVAL_SETTLE_MS = 400
const QUESTION_CHANGED = 'The question changed while you were typing — send again to answer this one.'

function wordsAsked({ kind, question, context, options }: PromptMenu): string {
    return JSON.stringify([kind, question, context.join(''), options.map(({ label, description = '' }) => label + description)]).replace(/\s+/g, '')
}

function onlyTheFirstClick(event: MouseEvent): void {
    if (event.detail > 1) event.preventDefault()
}

/**
 * The agent's question menu as a card at the bottom of the chat (ovis puts it
 * in the same place, above the composer). A button sends the keys the person
 * would press — main checks first that the screen still shows this very menu,
 * and refuses otherwise. Menus the app cannot answer safely (Codex's folder
 * trust, a layout never captured) show their text with "Answer in Terminal" only.
 *
 * A multiple choice is ticked here and sent with its Next/Submit button: main
 * presses Enter on each row whose tick differs, then on that row. The card's body
 * scrolls past a height and folds away (the ▴ button), so a long plan or many
 * options never cover the chat (fb 2c234a60).
 *
 * Several question tabs show as chips with how many are answered, and an option's preview (the box Claude
 * draws beside the options) shows under them as the terminal draws it (f7bff999). Which tab is current is
 * not in the screen's text (only a colour marks it), so the card names the count, not «n of m».
 */
export function PromptCard({
    sessionId,
    prompt,
    transport,
    onOpenTerminal,
    onAnswered,
    quickApprovals,
    customInComposer = false,
    openOwnAnswer,
    picked = null,
    pickProblem = null,
    onConfirmPick,
    onCancelPick,
    readOnly = false
}: {
    sessionId: string
    prompt: PromptMenu
    transport: ChatTransport
    onOpenTerminal: () => void
    onAnswered: () => void
    /** the chat box below takes the typed answer (a phone's question): the card leaves its own field out */
    customInComposer?: boolean
    /** unfolds the card and puts the keyboard in its own-answer field; false when it has none to type in */
    openOwnAnswer?: Ref<() => boolean>
    quickApprovals: boolean
    /** an option number typed in the composer, waiting for Enter (ovis "type its number") */
    picked?: number | null
    /** why the picked number was not answered */
    pickProblem?: string | null
    onConfirmPick?: () => void
    onCancelPick?: () => void
    /** a view-only phone: the card is shown, its answers are not offered */
    readOnly?: boolean
}) {
    const card = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        if (card.current) card.current.scrollTop = 0
    }, [prompt.dialog])
    const [sending, setBusy] = useState(false)
    const busy = sending || readOnly
    const [refused, setError] = useState<string | null>(null)
    const [customText, setCustomText] = useState('')
    const asked = wordsAsked(prompt)
    const [begunFor, setBegunFor] = useState(asked)
    const [toldOf, setToldOf] = useState<string | null>(null)
    useLayoutEffect(() => setToldOf(null), [asked])
    const isForAnother = customText.trim() !== '' && begunFor !== asked
    const [toldSincePick, setToldSincePick] = useState(false)
    useEffect(() => setToldSincePick(false), [pickProblem])
    const changed = isForAnother && toldOf === asked ? QUESTION_CHANGED : null
    const error = refused ?? (toldSincePick ? changed ?? pickProblem : pickProblem ?? changed)
    const write = (words: string): void => {
        if (customText === '' || replacesAll.current) {
            setBegunFor(asked)
            setToldOf(null)
        }
        replacesAll.current = false
        setCustomText(words)
    }
    const mayAnswerThis = (): boolean => {
        if (!isForAnother || toldOf === asked) return true
        setError(null)
        setToldOf(asked)
        setToldSincePick(true)
        return false
    }
    const [collapsed, setCollapsed] = useState(false)
    const customField = useRef<HTMLInputElement>(null)
    const replacesAll = useRef(false)
    useEffect(() => {
        const element = card.current
        const noteWhatIsReplaced = (event: Event): void => {
            const field = customField.current
            if (!field || event.target !== field) return
            if (event instanceof InputEvent && (event.isComposing || !event.inputType.startsWith('insert'))) return
            replacesAll.current = field.selectionStart === 0 && field.selectionEnd === field.value.length
        }
        const starts = ['beforeinput', 'compositionstart']
        for (const start of starts) element?.addEventListener(start, noteWhatIsReplaced)
        return () => { for (const start of starts) element?.removeEventListener(start, noteWhatIsReplaced) }
    }, [])
    useImperativeHandle(openOwnAnswer, () => () => {
        flushSync(() => setCollapsed(false))
        customField.current?.focus()
        return customField.current !== null && document.activeElement === customField.current
    }, [])
    const screenTicks = (): number[] => prompt.options.filter((option) => option.checked).map((option) => option.index)
    const [ticked, setTicked] = useState<number[]>(screenTicks)
    // another menu, or ticks changed in the terminal: start again from what the screen shows
    const ticksKey = `${prompt.signature}:${prompt.options.map((option) => (option.checked ? 1 : 0)).join('')}`
    useEffect(() => {
        setTicked(screenTicks())
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ticksKey])
    const custom = prompt.agent === 'opencode' && prompt.multi ? undefined : prompt.options.find((option) => option.custom)
    const Icon = prompt.kind === 'plan' ? ClipboardList : prompt.kind === 'permission' || prompt.kind === 'trust' ? ShieldQuestion : HelpCircle
    const openCodePermission = prompt.agent === 'opencode' && prompt.kind === 'permission'
    const terminalOnly = openCodePermission && !prompt.answerable
    const multi = prompt.multi && prompt.answerable && prompt.submitRow !== undefined

    const actions = quickApprovals && !readOnly && !collapsed ? quickApprovalOptions(prompt) : null
    const quick = actions !== null
    const [ready, setReady] = useState(false)
    const pressed = useRef<HTMLButtonElement | null>(null)
    const timer = useRef<number | undefined>(undefined)
    const pauseQuickAnswers = (): void => {
        window.clearTimeout(timer.current)
        setReady(false)
        timer.current = window.setTimeout(() => setReady(true), APPROVAL_SETTLE_MS)
    }
    useLayoutEffect(() => {
        if (quick) pauseQuickAnswers()
        return () => window.clearTimeout(timer.current)
    }, [quick, prompt.signature, sessionId])

    const answer = async (value: PromptAnswer): Promise<void> => {
        setBusy(true)
        setError(null)
        try {
            const result = await transport.answerPrompt(sessionId, value)
            if (result.status === 'rejected') setError(result.message)
            else setCustomText('')
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
            setBusy(false)
            onAnswered()
        }
    }
    const choose = (option: PromptOption, clicks: number): void => {
        if (busy || !prompt.answerable || (clicks > 1 && (quick || prompt.agent === 'opencode'))) return
        void answer({ signature: prompt.signature, optionIndex: option.index })
    }
    const toggle = (option: PromptOption): void =>
        setTicked((now) => (now.includes(option.index) ? now.filter((index) => index !== option.index) : [...now, option.index].sort((a, b) => a - b)))
    const sendTicks = (): void => {
        if ((ticked.length === 0 && !customText.trim()) || !mayAnswerThis()) return
        void answer({ signature: prompt.signature, optionIndices: ticked, ...(customText.trim() ? { customText } : {}) })
    }

    return (
        <div
            ref={card}
            className="chat-prompt"
            data-testid="chat-prompt-card"
            onKeyDown={event => {
                if (quick && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) && (event.key === 'Enter' || event.key === 'Escape')) {
                    event.preventDefault()
                    event.stopPropagation()
                }
                if (event.target instanceof HTMLButtonElement && event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
            }}
            onScroll={quick ? pauseQuickAnswers : undefined}
            onWheel={quick ? pauseQuickAnswers : undefined}
            data-kind={prompt.kind}
            data-answerable={prompt.answerable ? 'true' : 'false'}
            data-collapsed={collapsed ? 'true' : 'false'}
        >
            <div className="chat-prompt-head">
                <Icon size={14} className="text-amber-300 shrink-0" aria-hidden="true" />
                <span className="chat-prompt-question" data-testid="chat-prompt-question">
                    {prompt.question || 'The agent is waiting for an answer'}
                </span>
                {actions && (
                    <div key={sessionId + prompt.signature} className="chat-prompt-quick">
                        {actions.map(({ option, label, name }) => (
                            <Button key={option.index} data-testid="chat-prompt-quick" title={name} aria-label={name} disabled={busy || !ready}
                                onPointerDown={event => { pressed.current = event.currentTarget.disabled ? null : event.currentTarget }}
                                onPointerCancel={() => { pressed.current = null }}
                                onClick={event => {
                                    const startedHere = pressed.current === event.currentTarget
                                    pressed.current = null
                                    if (event.detail === 0 || startedHere) choose(option, event.detail)
                                }}>
                                {label}
                            </Button>
                        ))}
                    </div>
                )}
                {!terminalOnly && (
                    <button
                        type="button"
                        className="chat-prompt-fold"
                        data-testid="chat-prompt-collapse"
                        aria-expanded={!collapsed}
                        title={collapsed ? 'Show the question' : 'Fold the question'}
                        onClick={() => setCollapsed((now) => !now)}
                    >
                        {collapsed ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
                    </button>
                )}
            </div>
            {prompt.steps && prompt.steps.length > 0 && (
                <div className="chat-prompt-steps" data-testid="chat-prompt-steps">
                    {prompt.steps.some((step) => !step.submit) && (
                        <span className="chat-prompt-progress" data-testid="chat-prompt-progress">
                            {prompt.steps.filter((step) => !step.submit && step.answered).length} of {prompt.steps.filter((step) => !step.submit).length} answered
                        </span>
                    )}
                    {prompt.steps.map((step, index) => (
                        <span
                            key={index}
                            className={`chat-prompt-step${step.answered ? ' is-answered' : ''}${step.submit ? ' is-submit' : ''}`}
                            data-testid="chat-prompt-step"
                            data-answered={step.answered ? 'true' : 'false'}
                        >
                            {step.answered && <Check size={10} aria-hidden="true" />}
                            {step.label}
                        </span>
                    ))}
                </div>
            )}
            {!terminalOnly && !collapsed && (
                <div className="chat-prompt-body" data-testid="chat-prompt-body">
                    {prompt.context.length > 0 && (
                        <div className={`chat-prompt-context${prompt.kind === 'plan' ? ' is-plan' : ''}`} data-testid="chat-prompt-context">
                            {prompt.context.map((line, index) => (
                                <div key={index}>{line}</div>
                            ))}
                        </div>
                    )}
                    <div key={prompt.dialog} className="chat-prompt-options">
                        {prompt.options
                            .filter((option) => !option.custom)
                            .map((option) => {
                                const box = multi && option.checked !== undefined
                                const on = ticked.includes(option.index)
                                return (
                                    <button
                                        key={option.index}
                                        type="button"
                                        className={`chat-prompt-option${prompt.answerable && option.selected ? ' is-selected' : ''}${picked !== null && option.number === picked ? ' is-picked' : ''}${box && on ? ' is-checked' : ''}`}
                                        data-testid="chat-prompt-option"
                                        data-index={option.index}
                                        {...(box ? { role: 'checkbox', 'aria-checked': on, 'data-checked': on ? 'true' : 'false' } : {})}
                                        disabled={busy || !prompt.answerable}
                                        onClick={(event) => {
                                            if (box) {
                                                if (prompt.agent !== 'opencode' || event.detail <= 1) toggle(option)
                                            } else choose(option, event.detail)
                                        }}
                                    >
                                        <span className="chat-prompt-number">
                                            {box ? <span className="chat-prompt-box">{on && <Check size={10} aria-hidden="true" />}</span> : option.number ?? '•'}
                                        </span>
                                        <span className="min-w-0">
                                            <span className="block">{option.label}</span>
                                            {option.description && <span className="chat-prompt-description">{option.description}</span>}
                                        </span>
                                    </button>
                                )
                            })}
                    </div>
                    {prompt.preview && prompt.preview.length > 0 && (
                        <figure className="chat-prompt-preview-box">
                            <figcaption className="chat-prompt-preview-label">
                                Preview{prompt.options.find((option) => option.selected)?.number ? ` · option ${prompt.options.find((option) => option.selected)?.number}` : ''}
                            </figcaption>
                            <pre className="chat-prompt-preview" data-testid="chat-prompt-preview">
                                {prompt.preview.join('\n')}
                            </pre>
                        </figure>
                    )}
                    {custom?.number && !multi && prompt.answerable && customInComposer && (
                        <p className="chat-prompt-own" data-testid="chat-prompt-own">
                            <span className="chat-prompt-number">{custom.number}</span> Type your own answer below
                        </p>
                    )}
                    {custom && prompt.answerable && !customInComposer && (
                        <form
                            className="chat-prompt-custom"
                            onKeyDown={(event) => {
                                // the Enter that ends a Korean syllable does not answer
                                if ((event.key === 'Enter' || event.key === 'Escape') && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
                                    event.preventDefault()
                                    event.stopPropagation()
                                }
                                if (event.key === 'Enter' && event.repeat) event.preventDefault()
                            }}
                            onSubmit={(event) => {
                                event.preventDefault()
                                if (multi) sendTicks()
                                else if (customText.trim() && mayAnswerThis()) void answer({ signature: prompt.signature, customText })
                            }}
                        >
                            {custom.number && !multi && <span className="chat-prompt-number" data-testid="chat-prompt-own-number">{custom.number}</span>}
                            <Input
                                ref={customField}
                                value={customText}
                                onChange={(event) => write(event.target.value)}
                                placeholder={prompt.kind === 'plan' ? 'Tell Claude what to change…' : multi ? 'Add your own answer (optional)…' : 'Type your own answer…'}
                                data-testid="chat-prompt-custom-input"
                                disabled={busy}
                            />
                            {!multi && (
                                <Button type="submit" variant="primary" disabled={busy || !customText.trim()} data-testid="chat-prompt-custom-send" onClick={onlyTheFirstClick}>
                                    {prompt.kind === 'plan' ? 'Send' : 'Answer'}
                                </Button>
                            )}
                        </form>
                    )}
                    {multi && (
                        <Button
                            variant="primary"
                            className="chat-prompt-multi-submit"
                            data-testid="chat-prompt-multi-submit"
                            disabled={busy || (ticked.length === 0 && !customText.trim())}
                            onClick={(event) => { if (event.detail < 2) sendTicks() }}
                        >
                            {prompt.submitRow!.label} · {ticked.length + (customText.trim() ? 1 : 0)} picked
                        </Button>
                    )}
                    {picked !== null && (
                        <div className="chat-prompt-picked" data-testid="chat-prompt-picked" role="status">
                            <span>
                                Option {picked} picked — <kbd>Enter</kbd> confirms · <kbd>Esc</kbd> cancels
                            </span>
                            <Button data-testid="chat-prompt-confirm" disabled={busy} onClick={onConfirmPick}>
                                <Check aria-hidden="true" /> Confirm
                            </Button>
                            <Button iconOnly onClick={onCancelPick} aria-label="Cancel">
                                <X aria-hidden="true" />
                            </Button>
                        </div>
                    )}
                </div>
            )}
            <div className="chat-prompt-foot">
                {openCodePermission && prompt.answerable && (
                    <span className="chat-prompt-why">“Always allow” is available in Terminal.</span>
                )}
                {!prompt.answerable && !terminalOnly && (
                    <span className="chat-prompt-why">
                        {prompt.deleteCommandCut
                            ? 'This card cannot show the full delete command. Review it and answer in the terminal.'
                            : prompt.multi ? 'Multiple choice — pick in the terminal.' : 'This menu is answered in the terminal.'}
                    </span>
                )}
                <button type="button" className="chat-link-button" data-testid="chat-prompt-terminal" onClick={onOpenTerminal}>
                    <TerminalIcon size={12} aria-hidden="true" /> Answer in Terminal
                </button>
            </div>
            {error && (
                <p className="chat-prompt-error" role="alert" data-testid="chat-prompt-error">
                    {error}
                </p>
            )}
        </div>
    )
}
