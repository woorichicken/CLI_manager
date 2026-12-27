import { promptScenario } from './prompt-scenarios'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'

export const skill = 'gold-probe'
export const question = 'Which sample colour?'
export const sample = 'sample-output'
export const largeAnswer = Array.from({ length: 800 }, (_, i) => 'line' + i).join(' ')

export function reply(text: string): string {
    return text === 'long-answer' ? largeAnswer : 'response-' + createHash('sha256').update(text).digest('hex').slice(0, 12)
}

export async function provider(title: (text: string) => string = () => 'Gold conversation') {
    let attempt = 0
    let serial = 0
    const prompts: string[] = []
    const server = createServer(async (request, response) => {
        let raw = ''
        for await (const chunk of request) raw += chunk
        if (request.url !== '/v1/chat/completions') return void response.writeHead(404).end()
        const { messages, tools, model } = JSON.parse(raw)
        const user = messages.findLast((m: { role: string }) => m.role === 'user')
        const text = typeof user.content === 'string' ? user.content : user.content.map((p: { text: string }) => p.text).join('')
        const first = tools && messages.at(-1).role === 'user'
        if (first) prompts.push(text)
        const retry = first && text === 'retry' && attempt++ === 0
        if (retry || (first && text === 'error')) {
            response.writeHead(retry ? 429 : 400, { 'Content-Type': 'application/json', 'Retry-After': '3' })
            response.end(JSON.stringify({ error: { message: retry ? 'Gold rate limit' : 'Gold bad request', type: retry ? 'rate_limit_error' : 'invalid_request_error' } }))
            return
        }
        if (first && ['working', 'stop', 'clim-message'].includes(text)) {
            await Promise.race([delay(text === 'clim-message' ? 3600 : 5000, undefined, { ref: false }), once(response, 'close')])
            if (response.destroyed) return
        }
        const history = messages.slice(messages.lastIndexOf(user) + 1)
        const scenario = tools && promptScenario(text, history.filter((m: { role: string }) => m.role === 'tool').length)
        const tool = scenario || first && (text === 'question' ? {
            name: 'question', arguments: JSON.stringify({ questions: [{ question, header: 'Colour', options: [
                { label: 'Blue', description: 'Ocean' }, { label: 'Red', description: 'Fire' }
            ] }] })
        } : text === 'permission' ? {
            name: 'shell', arguments: JSON.stringify({ command: 'printf ' + sample })
        } : null)
        const delta = tool ? { tool_calls: [{ index: 0, id: 'call' + ++serial, type: 'function', function: tool }] } :
            { content: tools ? reply(text) : title(text) }
        const id = 'chatcmpl-' + ++serial
        response.writeHead(200, { 'Content-Type': 'text/event-stream' })
        if (first && text === 'partial-stop') {
            const chunk = { role: 'assistant', content: reply(text).slice(0, -6) }
            response.write('data: ' + JSON.stringify({ id, model, created: 1, object: 'chat.completion.chunk', choices: [{ index: 0, delta: chunk, finish_reason: null }] }) + '\n\n')
            await Promise.race([delay(7500, undefined, { ref: false }), once(response, 'close')])
            if (response.destroyed) return
            delta.content = reply(text).slice(-6)
        }
        for (const choice of [{ delta: { role: 'assistant', ...delta }, finish_reason: null }, { delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }]) {
            response.write('data: ' + JSON.stringify({ id, model, created: 1, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] }) + '\n\n')
        }
        response.end('data: [DONE]\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No loopback port')
    const model = 'gold/alpha'
    const config = {
        model, small_model: model, enabled_providers: ['gold'], agent: { build: { model }, plan: { model } },
        permission: { shell: 'ask', bash: 'ask' },
        provider: { gold: { npm: '@ai-sdk/openai-compatible', name: 'Gold', options: { baseURL: 'http://127.0.0.1:' + address.port + '/v1' },
            models: { alpha: { name: 'Alpha' }, beta: { name: 'Beta' } } } }
    }
    return { config, prompts, close() { server.close(); server.closeAllConnections() } }
}
