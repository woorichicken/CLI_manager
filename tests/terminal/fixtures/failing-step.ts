/** One of xterm's own drawing steps fails the next time it is called with `fail` set. Put in before terminalCopy sees the terminal. */
export interface FailingStep {
    fail: boolean
}

export function failingStep(term: unknown, name = 'lineFeed'): FailingStep {
    const steps = (term as { _core: { _inputHandler: Record<string, (...args: unknown[]) => unknown> } })._core._inputHandler
    const real = steps[name]
    const state: FailingStep = { fail: false }
    steps[name] = (...args) => {
        if (!state.fail) return real.apply(steps, args)
        state.fail = false
        throw new Error('a drawing step that fails')
    }
    return state
}
