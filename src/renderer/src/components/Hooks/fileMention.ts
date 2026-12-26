import { mentionFile } from '../../../../shared/textHooks'

/** The `@…` the caret stands at the end of: where it begins, where it ends, and what is typed after the `@`. */
export interface FileMention {
    from: number
    to: number
    typed: string
}

export function fileMentionAt(text: string, caret: number): FileMention | null {
    const match = /(?:^|\s)(@"?)([^\s"@]*)$/.exec(text.slice(0, caret))
    return match ? { from: caret - match[2].length - match[1].length, to: caret, typed: match[2] } : null
}

/** The text with a file or a folder in place of `from`–`to`. A file is only read as one after a space, so one is put there. */
export function withFileMention(text: string, from: number, to: number, path: string): { text: string; caret: number } {
    const before = from > 0 && !/\s/.test(text[from - 1]) ? ' ' : ''
    const words = path.endsWith('/') ? `${before}@${path}` : `${before}${mentionFile(path)} `
    return { text: `${text.slice(0, from)}${words}${text.slice(to)}`, caret: from + words.length }
}
