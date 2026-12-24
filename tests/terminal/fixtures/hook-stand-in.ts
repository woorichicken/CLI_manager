import path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { APP_ROOT } from '../helpers'

/**
 * Runs one component without a window: React's hooks are answered from a list kept here, so its props can change
 * while its state stays, and its controls are found by `data-testid`. Children are not drawn, only their props read.
 */

const load = createRequire(__filename)
interface Drawn { type: unknown; props: Record<string, unknown> & { children?: unknown } }

export function bundled<T>(file: string): T {
    const out = mkdtempSync(path.join(tmpdir(), 'clim-hook-stand-in-'))
    try {
        const esbuild = load(load.resolve('esbuild', { paths: [load.resolve('vite')] }))
        const outfile = path.join(out, 'component.cjs')
        esbuild.buildSync({
            entryPoints: [path.join(APP_ROOT, file)], bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent', jsx: 'automatic',
            alias: { react: path.dirname(load.resolve('react/package.json')) }, external: [path.dirname(load.resolve('react/package.json')) + '*'],
            loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.mp4': 'empty' }
        })
        return load(outfile) as T
    } finally {
        rmSync(out, { recursive: true, force: true })
    }
}

export function mounted<P extends object>(component: (props: P) => unknown, first: P) {
    const internals = (load('react') as Record<string, { H: unknown }>).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE
    const cells: Array<{ value: unknown; deps?: unknown[] }> = []
    let props = first
    let tree: unknown
    const draw = (): void => {
        let at = 0
        const effects: Array<() => void> = []
        const cell = (make: () => unknown) => (cells[at++] ??= { value: make() })
        const moved = (kept: { deps?: unknown[] }, deps?: unknown[]): boolean => !deps || !kept.deps || deps.some((dep, i) => !Object.is(dep, kept.deps![i]))
        const memo = (make: () => unknown, deps?: unknown[]): unknown => {
            const kept = (cells[at++] ??= { value: undefined })
            if (moved(kept, deps)) Object.assign(kept, { value: make(), deps })
            return kept.value
        }
        const before = internals.H
        internals.H = {
            useState: (start: unknown) => {
                const kept = cell(() => (typeof start === 'function' ? start() : start))
                return [kept.value, (next: unknown) => {
                    kept.value = typeof next === 'function' ? next(kept.value) : next
                }]
            },
            useRef: (start: unknown) => cell(() => ({ current: start })).value,
            useMemo: memo,
            useCallback: (fn: unknown, deps?: unknown[]) => memo(() => fn, deps),
            useEffect: (run: () => void, deps?: unknown[]) => {
                const kept = (cells[at++] ??= { value: undefined })
                if (moved(kept, deps)) effects.push(run)
                kept.deps = deps
            }
        }
        try {
            tree = component(props)
        } finally {
            internals.H = before
        }
        for (const run of effects) run()
    }
    const find = (node: unknown, wanted: (drawn: Drawn) => boolean): Drawn | null => {
        if (Array.isArray(node)) return node.map((child) => find(child, wanted)).find(Boolean) ?? null
        if (!node || typeof node !== 'object' || !('props' in node)) return null
        return wanted(node as Drawn) ? (node as Drawn) : find((node as Drawn).props.children, wanted)
    }
    const control = (wanted: (drawn: Drawn) => boolean): Drawn['props'] => {
        draw()
        const found = find(tree, wanted)
        if (!found) throw new Error('no such control')
        return found.props
    }
    draw()
    return {
        withProps: (next: Partial<P>): void => {
            props = { ...props, ...next }
            draw()
        },
        byId: (id: string) => control((drawn) => drawn.props['data-testid'] === id),
        byComponent: (name: string) => control((drawn) => typeof drawn.type === 'function' && drawn.type.name === name)
    }
}
