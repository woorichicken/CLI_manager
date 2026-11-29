// A test plugin's server (decision 0016): one JSON object per line on stdin, one answer per line on stdout.
const readline = require('readline')

const todos = [
    { id: 't1', label: 'Write the release notes', detail: 'due today' },
    { id: 't2', label: 'Review the plugin PR', detail: 'tomorrow' },
    { id: 't3', label: 'Call the dentist', detail: null }
]

const methods = {
    'mentions.search': ({ query }) =>
        todos
            .filter((todo) => todo.label.toLowerCase().includes(String(query || '').toLowerCase()))
            .map((todo) => ({ id: todo.id, label: todo.label, detail: todo.detail, text: `[todo ${todo.id}] ${todo.label}` })),
    'todos.list': () => todos,
    whoami: () => ({ id: process.env.CLIMANAGER_PLUGIN_ID, data: process.env.CLIMANAGER_PLUGIN_DATA, cwd: process.cwd() }),
    echo: (params) => params,
    fail: () => {
        throw new Error('this method always fails')
    },
    slow: () => new Promise((resolve) => setTimeout(() => resolve('late'), 5000)),
    crash: () => process.exit(3)
}

console.error('hello-todos server started')

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    let request
    try {
        request = JSON.parse(line)
    } catch {
        return
    }
    const method = methods[request.method]
    try {
        if (!method) throw new Error(`no method ${request.method}`)
        const result = await method(request.params || {})
        process.stdout.write(`${JSON.stringify({ id: request.id, result })}\n`)
    } catch (error) {
        process.stdout.write(`${JSON.stringify({ id: request.id, error: { message: error.message } })}\n`)
    }
})
