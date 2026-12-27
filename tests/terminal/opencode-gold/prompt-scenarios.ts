const colour = {
    header: 'Colour', question: 'Which sample colour?',
    options: [{ label: 'Blue', description: 'Ocean' }, { label: 'Red', description: 'Fire' }]
}
const shape = {
    header: 'Shape', question: 'Which sample shape?',
    options: [{ label: 'Circle', description: 'Round' }, { label: 'Square', description: 'Four sides' }]
}

export function promptScenario(text: string, toolsDone: number) {
    const call = (name: string, args: object) => ({ name, arguments: JSON.stringify(args) })
    const shell = (word: string) => call('shell', { command: 'printf ' + word })
    if (text === 'successive-permissions' && toolsDone === 1) return shell('second-sample')
    if (toolsDone !== 0) return null
    switch (text) {
        case 'two-questions': return call('question', { questions: [colour, shape] })
        case 'many-options': return call('question', { questions: [{ ...colour, multiple: true }] })
        case 'custom-answer': return call('question', { questions: [shape] })
        case 'reject-command': return shell('rejected-sample')
        case 'always-command': return shell('allowed-sample')
        case 'followup-command': return shell('followup-sample')
        case 'successive-permissions': return shell('first-sample')
        default: return null
    }
}
