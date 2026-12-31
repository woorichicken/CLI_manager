/** Long enough for a Back to land; a page in the frame can take that Back for its own, and then no popstate comes here. */
const BACK_SETTLES_MS = 300

export function afterHistoryBack(then: () => void): void {
    let done = false
    const once = (): void => {
        if (done) return
        done = true
        window.removeEventListener('popstate', once)
        then()
    }
    window.addEventListener('popstate', once)
    window.setTimeout(once, BACK_SETTLES_MS)
}
