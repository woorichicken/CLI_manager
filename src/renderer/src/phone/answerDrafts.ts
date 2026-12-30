/** An item of its own for each question: another tab of this phone cannot write over it, nor this over a Chat's draft. */
export function readAnswerDraft(key: string): string {
    try {
        return localStorage.getItem(key) ?? ''
    } catch {
        return ''
    }
}

export function saveAnswerDraft(key: string, text: string): void {
    try {
        if (text) localStorage.setItem(key, text)
        else localStorage.removeItem(key)
    } catch {
        // storage blocked: the open sheet still has the words
    }
}
