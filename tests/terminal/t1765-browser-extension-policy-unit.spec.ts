import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ExtensionPolicy } from '../../src/main/browser/extensionPolicy'

const policy = new ExtensionPolicy({} as Electron.Session)
const manifest = {
    permissions: ['cookies', 'webNavigation'],
    host_permissions: ['https://allowed.test/*', 'https://*.example.test/*'],
    optional_host_permissions: ['<all_urls>'],
    content_scripts: [{ matches: ['http://*/*'] }]
}
const limited = { manifest }
const unrestricted = { manifest: { permissions: ['tabs', 'webNavigation'] } }

test('T1765 — an insertion and a removal in one refresh have Chrome cookie causes', async () => {
    const extensions = Object.assign(new EventEmitter(), { getAllExtensions: () => [limited] })
    const cookies = new EventEmitter()
    const watcher = new ExtensionPolicy({ extensions, cookies } as unknown as Electron.Session)
    let name = 'first'
    Object.assign(watcher, { read: async () => [{ name, domain: 'allowed.test', secure: true }] })
    const changes: unknown[] = []
    watcher.watch(change => changes.push(change))
    extensions.emit('extension-loaded', {}, limited)
    await watcher['refresh']

    for (const cause of ['inserted', 'inserted-no-change-overwrite', 'inserted-no-value-change-overwrite']) {
        name = cause
        cookies.emit('changed', {}, {}, cause, false)
        cookies.emit('changed', {}, {}, 'explicit', true)
        await watcher['refresh']
        expect(changes.splice(0)).toMatchObject([{ removed: true, cause: 'explicit' }, { removed: false, cause: 'explicit' }])
    }
})

test('T1765 — the same cached details are filtered separately for each recipient', () => {
    const shown = { id: 1, url: 'https://sub.example.test/path', title: 'Page' }
    const hidden = { id: 2, url: 'https://example.test.other.test', title: 'Other', favIconUrl: 'https://example.test/icon', pendingUrl: shown.url }
    const window = { id: 3, tabs: [shown, hidden] }
    const expected = { id: 3, tabs: [shown, { id: hidden.id }] }
    expect(policy.result(limited, 'windows.getAll', [window])).toEqual([expected])
    expect(policy.event(limited, 'windows.onBoundsChanged', [window])).toEqual([expected])
    expect(policy.event(limited, 'tabs.onUpdated', [2, { title: hidden.title }, hidden])).toEqual([2, {}, { id: 2 }])
    expect(policy.event(unrestricted, 'tabs.onUpdated', [2, { title: hidden.title }, hidden])).toEqual([2, { title: 'Other' }, hidden])
    expect(policy.result(limited, 'tabs.get', { ...shown, favIconUrl: hidden.url, pendingUrl: hidden.url })).toEqual(shown)
    for (const url of ['http://allowed.test', 'https://sub.allowed.test', 'https://notexample.test', 'file:///tmp/file', 'about:blank']) {
        expect(policy.result(limited, 'webNavigation.getFrame', { ...shown, url })).toEqual({ id: 1 })
    }
    expect(policy.event({ manifest: { permissions: ['tabs'] } }, 'webNavigation.onCommitted', [shown])).toBeUndefined()
    expect(policy.event(limited, 'webNavigation.onCommitted', [shown])).toEqual([shown])
})

test('T1765 — domain-wide cookies require a wildcard grant and a permitted top-level site', async () => {
    const details = { name: 'marker', secure: true, domain: '.allowed.test' }
    const receive = (domain: string, topLevelSite?: string) => policy.event(limited, 'cookies.onChanged', [{
        cookie: { ...details, domain, ...(topLevelSite && { partitionKey: { topLevelSite } }) }
    }])
    expect(receive('allowed.test')).toBeDefined()
    expect(receive('.allowed.test')).toBeUndefined()
    expect(receive('.example.test')).toBeDefined()
    expect(receive('example.test', 'https://other.test')).toBeUndefined()
    expect(receive('example.test', 'https://allowed.test')).toBeDefined()
    const exact = { manifest: { permissions: ['cookies'], host_permissions: ['https://allowed.test/*', 'https://subdomain.allowed.test/*'] } }
    expect(policy.event(exact, 'cookies.onChanged', [{ cookie: details }])).toBeUndefined()
    for (const name of ['tabs.insertCSS', 'browserAction.getState', 'browserAction.addObserver', 'contextMenus.create', 'permissions.request', 'runtime.connectNative', 'new.unreviewed']) {
        expect(policy.supports(name)).toBe(false)
        await expect(policy.invoke(unrestricted, name, [], async () => true)).rejects.toThrow('denied')
    }
})
