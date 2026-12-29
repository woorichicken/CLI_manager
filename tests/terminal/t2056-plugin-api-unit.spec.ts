import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { handleMcpBody } from '../../src/main/controlApiMcp'

const call = (id: number, name: string, args: Record<string, unknown>) =>
    ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

function harness() {
    const opened: unknown[] = []
    const forwarded: string[] = []
    const service = new ControlApiService({
        terminals: { events: new EventEmitter() },
        plugins: () => ({
            requestInstall: async (source: unknown) => {
                opened.push(source)
                return { status: 'ok', preview: { manifest: { id: 'sample', name: 'Sample', version: '1' }, kind: 'install', source, warnings: [] } }
            }
        }),
        remoteHosts: () => [{ id: 'peer', name: 'Peer', target: 'peer', enabled: true, createdAt: 1 }],
        remoteApi: async (_destination: string, _name: string, request: { path: string }) => {
            forwarded.push(request.path)
            return { status: 200, body: Buffer.from('{}') }
        }
    } as unknown as ControlApiDeps)
    const ask = (body: unknown) => handleMcpBody(service, JSON.stringify(body), '1.0.0', 'test', new AbortController().signal)
    return { service, opened, forwarded, ask }
}

test('T2056 · MCP accepts client metadata but REST accepts only the source', async () => {
    const { service, opened, ask } = harness()
    const repo = 'example/sample'
    for (const extra of [{ wait_for_previous: true }, { wait_for_previous_tools: false }, { _meta: {} }]) {
        expect(await ask(call(1, 'plugin_install', { repo, ...extra }))).toMatchObject({
            result: { content: [{ text: expect.stringContaining('awaiting_approval') }] }
        })
        await expect(service.requestPluginInstall({ repo, ...extra })).rejects.toMatchObject({ status: 400, code: 'install_source_only' })
    }
    expect(opened).toEqual([{ repo }, { repo }, { repo }])
})

test('T2056 · a rejected Mac selection leaves the other tool results in the batch', async () => {
    const { opened, ask } = harness()
    const repo = 'example/sample'
    expect(await ask([
        call(1, 'plugin_install', { repo }),
        call(2, 'plugin_install', { repo, macs: ['Peer'], wait_for_previous: true }),
        call(3, 'plugin_install', { repo, note: 'unknown' })
    ])).toMatchObject([
        { id: 1, result: { content: [{ text: expect.stringContaining('awaiting_approval') }] } },
        { id: 2, result: { isError: true, content: [{ text: expect.stringContaining('install_source_only') }] } },
        { id: 3, result: { isError: true } }
    ])
    expect(opened).toEqual([{ repo }])
})

test('T2056 · host_api does not forward group approval calls', async () => {
    const { ask, forwarded } = harness()
    const request = (path: string) => ask(call(1, 'host_api', { host: 'Peer', method: 'POST', path, body: {} }))
    expect(await request('/v1/plugin-installs')).toMatchObject({
        result: { isError: true, content: [{ text: expect.stringContaining('forbidden') }] }
    })
    expect(forwarded).toEqual([])
    await request('/v1/plugins/install')
    expect(forwarded).toEqual(['/v1/plugins/install'])
})
