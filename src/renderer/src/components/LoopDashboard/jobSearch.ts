const plain = (text: string): string => text.normalize('NFC').toLowerCase()

export function jobMatches(query: string, name: string, prompt: string, bot: string | undefined, mac: string, about = ''): boolean {
    const words = plain(query).trim().split(/\s+/)
    const text = plain([name, about, prompt, bot, mac].join(' '))
    return words.every(word => text.includes(word))
}
