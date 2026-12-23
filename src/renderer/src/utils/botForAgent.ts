import { shellWord } from './cronForAgent'

/** «Copy for agent»: how an agent makes a bot — what the form holds so far, and what to ask for the rest. */
export function newBotForAgent(input: { name: string; soul: string; root: string; taken: readonly string[] }): string {
    const name = input.name || '<name>'
    const soul = input.soul.trim() || '<who it is and what it does>'
    return [
        `Make a bot in CLI Manager on this Mac. A bot is a folder, ${input.root ? `${input.root}/` : ''}${name}/, with SOUL.md (who it is and what it does) and MEMORY.md (its notes).`,
        ...(input.name && input.soul.trim() ? [] : ['', 'Ask me what the bot is for before you make it, unless I already said. Then fill in what is in < >.']),
        '',
        `clim bot new ${input.name ? shellWord(name) : name} --soul ${shellWord(soul)}`,
        '',
        'Without clim, the same over the Control API (address and token in ~/.climanager/control-api.json):',
        `POST /v1/bots ${JSON.stringify({ name, soul })}`,
        '',
        `A name has lowercase letters, digits and dashes, up to 32.${input.taken.length > 0 ? ` Taken: ${input.taken.join(', ')}.` : ''} Say in SOUL.md what it does, when a job is done, and what it must ask me first. This works only while the AI Control API is on.`
    ].join('\n')
}
