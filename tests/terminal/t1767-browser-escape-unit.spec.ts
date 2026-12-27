import { expect, test } from '@playwright/test'
import vm from 'node:vm'
import { escapeReturnScript } from '../../src/main/browser/browserScripts'

test('T1767 the isolated Escape listener reports only real, unhandled page escapes', () => {
    const tasks: Array<() => void> = []
    const listeners: { capture?: (event: any) => void; bubble?: (event: any) => void } = {}
    const signals: string[] = []
    const layers: Array<{
        closest: () => null
        checkVisibility: () => boolean
        getBoundingClientRect: () => { top: number; right: number; bottom: number; left: number }
    }> = []
    let blurred = 0
    let nativeDialog = false
    const document = {
        activeElement: null as any,
        fullscreenElement: null as object | null,
        querySelectorAll: (selector: string) => selector === 'dialog[open]' && nativeDialog ? [
            { closest: () => null, checkVisibility: () => true, getBoundingClientRect: () => ({ top: 0, right: 100, bottom: 100, left: 0 }) }
        ] : selector === 'dialog[open]' ? [] : layers,
        designMode: 'off'
    }
    const window = {
        innerWidth: 900,
        innerHeight: 800,
        addEventListener(_name: string, listener: (event: any) => void, capture?: boolean) {
            listeners[capture ? 'capture' : 'bubble'] = listener
        }
    }
    const context = vm.createContext({
        window, document,
        console: { debug: (line: string) => signals.push(line) },
        setTimeout: (task: () => void) => tasks.push(task)
    })
    const source = escapeReturnScript('private-marker')
    vm.runInContext(source, context)
    const original = { ...listeners }
    vm.runInContext(source, context)
    expect(listeners).toEqual(original)

    const fire = (extra: Record<string, unknown> = {}, consumes = false) => {
        const event = { key: 'Escape', isTrusted: true, defaultPrevented: false, composedPath: () => [document.activeElement], ...extra }
        listeners.capture!(event)
        listeners.bubble!(event)
        if (consumes) event.defaultPrevented = true
        for (const task of tasks.splice(0)) task()
    }
    fire({ isTrusted: false })
    fire({ repeat: true })
    fire({ isComposing: true })
    fire({ keyCode: 229 })
    fire({ defaultPrevented: true })
    fire({}, true)
    document.fullscreenElement = {}
    fire()
    document.fullscreenElement = null
    nativeDialog = true
    fire()
    nativeDialog = false
    document.activeElement = { closest: (selector: string) => selector === 'select' ? { matches: () => true } : null }
    fire()
    document.activeElement = { isContentEditable: true, closest: () => null, blur: () => { blurred++; document.activeElement = null } }
    fire({}, true)
    expect(blurred).toBe(0)
    fire()
    expect(blurred).toBe(1)
    expect(signals).toEqual([])
    fire()
    expect(signals).toEqual(['private-marker'])

    signals.length = 0
    const layer = (visible: boolean, left = 0) => ({
        closest: () => null,
        checkVisibility: () => visible,
        getBoundingClientRect: () => ({ top: 0, right: left + 100, bottom: 100, left })
    })
    layers.push(layer(false), layer(true, 950))
    const persistent = layer(true)
    layers.push(persistent)
    fire()
    expect(signals).toEqual([])
    fire({}, true)
    expect(signals).toEqual([])
    fire()
    expect(signals).toEqual(['private-marker'])

    signals.length = 0
    const fresh = layer(true)
    layers.push(fresh)
    fire()
    expect(signals).toEqual([])
    layers.pop()
    fire()
    expect(signals).toEqual([])
    fire()
    expect(signals).toEqual(['private-marker'])
})
