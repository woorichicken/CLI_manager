const values = new Map<string, string>()

// Node 25 has a global localStorage, but without --localstorage-file it has no getItem (a getter, configurable)
const existing = (globalThis as { localStorage?: { getItem?: unknown } }).localStorage
if (typeof existing?.getItem !== 'function') {
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => void values.set(key, String(value)),
            removeItem: (key: string) => void values.delete(key),
            clear: () => values.clear()
        }
    })
}
