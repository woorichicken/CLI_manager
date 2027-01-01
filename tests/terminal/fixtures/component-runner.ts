import path from 'path'

/** An element as a component returned it, its function components already drawn. */
export interface Drawn {
    type: unknown
    props: Record<string, any>
    children: Drawn[]
}

interface Hook {
    value?: any
    deps?: readonly unknown[]
    isEffect?: boolean
}

const HOOKS = ['useState', 'useRef', 'useMemo', 'useCallback', 'useEffect', 'useLayoutEffect', 'useSyncExternalStore', 'useId']
const STAND_INS: Record<string, string> = {
    // CommonJS: a name that no component drawn here uses may be missing
    react: `${HOOKS.map((name) => `exports.${name} = (...given) => globalThis.__runner.${name}(...given)`).join('\n')}\nexports.forwardRef = (component) => component\nexports.createContext = (value) => ({ value })\nexports.useContext = (context) => context.value`,
    'react/jsx-runtime': 'export const Fragment = "fragment"; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx',
    'react-dom': 'export const createPortal = (children) => children',
    'lucide-react': 'module.exports = new Proxy({}, { get: (_, name) => (name === "__esModule" ? false : String(name)) })'
}

/** The exports of a component's file, with React, its icons and its styles stood in for (no DOM, no Electron). */
export async function loadComponent<T>(file: string): Promise<T> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const esbuild = require(require.resolve('esbuild', { paths: [require.resolve('vite')] })) as { build(options: unknown): Promise<{ outputFiles: Array<{ text: string }> }> }
    const built = await esbuild.build({
        entryPoints: [path.resolve(file)], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', loader: { '.css': 'empty' }, outdir: 'unused',
        plugins: [{
            name: 'stand-ins',
            setup(build: any) {
                build.onResolve({ filter: /^(react|react\/jsx-runtime|react-dom|lucide-react)$/ }, (from: { path: string }) => ({ path: from.path, namespace: 'stand-in' }))
                build.onLoad({ filter: /.*/, namespace: 'stand-in' }, (from: { path: string }) => ({ contents: STAND_INS[from.path], loader: 'js' }))
            }
        }]
    })
    const module = { exports: {} as T }
    new Function('module', 'exports', 'require', built.outputFiles.find((out) => out.text.includes('module.exports'))!.text)(module, module.exports, require)
    return module.exports
}

const same = (a?: readonly unknown[], b?: readonly unknown[]): boolean => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

/** Draws a component with its real state, memos and effects; `elementFor` stands in for the DOM node of an element with a `ref`. */
export class ComponentRunner {
    tree!: Drawn
    private readonly hooks = new Map<string, Hook[]>()
    private at: { hooks: Hook[]; next: number } = { hooks: [], next: 0 }
    private nextId = 0
    private changed = false
    private effects: Array<() => void> = []

    constructor(private readonly component: (props: any) => unknown, private props: Record<string, unknown>, private readonly elementFor: (props: Record<string, any>) => unknown) {
        this.settle()
    }

    /** Runs what a person did, then draws until nothing changes. */
    act(what: () => void): void {
        what()
        if (this.changed) this.settle()
    }

    /** The parent draws it again with other props. */
    update(props: Record<string, unknown>): void {
        this.props = { ...this.props, ...props }
        this.settle()
    }

    /** It goes off the screen: its effects are undone, in the order they were made. */
    unmount(): void {
        for (const hooks of this.hooks.values()) for (const hook of hooks) if (typeof hook.value === 'function' && hook.isEffect) hook.value()
        this.hooks.clear()
    }

    all(find: (drawn: Drawn) => boolean, from = this.tree): Drawn[] {
        return [...(find(from) ? [from] : []), ...from.children.flatMap((child) => this.all(find, child))]
    }

    byTestId(id: string): Drawn[] {
        return this.all((drawn) => drawn.props['data-testid'] === id)
    }

    useState(first: unknown): unknown[] {
        const hook = this.hook(() => ({ value: typeof first === 'function' ? first() : first }))
        return [hook.value, (next: unknown) => {
            const value = typeof next === 'function' ? next(hook.value) : next
            if (Object.is(value, hook.value)) return
            hook.value = value
            this.changed = true
        }]
    }
    useId(): string {
        return this.hook(() => ({ value: 'id-' + ++this.nextId })).value
    }
    useRef(first: unknown): unknown {
        return this.hook(() => ({ value: { current: first } })).value
    }
    useMemo(make: () => unknown, deps: readonly unknown[]): unknown {
        const hook = this.hook(() => ({}))
        if (!same(hook.deps, deps)) Object.assign(hook, { value: make(), deps })
        return hook.value
    }
    useCallback(fn: unknown, deps: readonly unknown[]): unknown {
        return this.useMemo(() => fn, deps)
    }
    useEffect(run: () => unknown, deps?: readonly unknown[]): void {
        const hook = this.hook(() => ({ isEffect: true }))
        if (same(hook.deps, deps)) return
        hook.deps = deps
        this.effects.push(() => {
            if (typeof hook.value === 'function') hook.value()
            hook.value = run()
        })
    }
    useLayoutEffect(run: () => unknown, deps?: readonly unknown[]): void {
        this.useEffect(run, deps)
    }
    useSyncExternalStore(_subscribe: unknown, read: () => unknown): unknown {
        return read()
    }

    private hook(make: () => Hook): Hook {
        return (this.at.hooks[this.at.next++] ??= make())
    }

    private settle(): void {
        ;(globalThis as { __runner?: ComponentRunner }).__runner = this
        for (let i = 0; ; i++) {
            if (i > 25) throw new Error('it never stops drawing')
            this.changed = false
            this.tree = this.draw({ type: this.component, props: this.props }, 'top')[0]
            for (const effect of this.effects.splice(0)) effect()
            if (!this.changed) return
        }
    }

    private draw(node: any, where: string): Drawn[] {
        if (Array.isArray(node)) return node.flatMap((child, i) => this.draw(child, `${where}/${i}`))
        if (!node || typeof node !== 'object') return []
        const { type, props } = node as { type: unknown; props: Record<string, any> }
        if (typeof type === 'function') {
            const outer = this.at
            let hooks = this.hooks.get(where)
            if (!hooks) this.hooks.set(where, (hooks = []))
            this.at = { hooks, next: 0 }
            const drawn = type(props)
            this.at = outer
            return this.draw(drawn, `${where}>`)
        }
        if (props.ref) props.ref.current = this.elementFor(props) ?? null
        return [{ type, props, children: this.draw(props.children, `${where}/`) }]
    }
}
