const plain = (text: string): string => text.normalize('NFC').toLowerCase()

export function jobMatches(query: string, name: string, prompt: string, bot: string | undefined, mac: string): boolean {
    const words = plain(query).trim().split(/\s+/)
    const text = plain([name, prompt, bot, mac].join(' '))
    return words.every(word => text.includes(word))
}
