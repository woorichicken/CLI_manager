const VERSION = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-[\w.]{1,30})?$/

/** «1.73.0» of what a Mac says it runs; null for anything that is not a version. */
export function readAppVersion(value: unknown): string | null {
    return typeof value === 'string' && VERSION.test(value) ? value.replace(/^v/, '') : null
}

/** Newer first below zero, as a sort takes it. A pre-release counts as its release. */
function byNewest(a: string, b: string): number {
    const [left, right] = [a, b].map((version) => VERSION.exec(version)!.slice(1, 4).map(Number))
    const at = left.findIndex((part, index) => part !== right[index])
    return at < 0 ? 0 : right[at] - left[at]
}

/** The newest of them when `version` is older than it, else null. */
export function newerVersion(version: string, others: readonly string[]): string | null {
    const [newest] = [...others].sort(byNewest)
    return newest !== undefined && byNewest(version, newest) > 0 ? newest : null
}
