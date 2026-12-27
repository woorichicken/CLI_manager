import { expect, test } from '@playwright/test'
import { cleanDomains, defaultLoginDomain } from '../../src/main/browser/cookieImport'
import { browserLoginHostname } from '../../src/shared/browser'

const sites = [
    ['https://www.gov.uk/sign-in', 'www.gov.uk'],
    ['www.pythonanywhere.com', 'www.pythonanywhere.com'],
    ['https://www.duckdns.org', 'www.duckdns.org'],
    ['www.nhs.uk', 'www.nhs.uk'],
    ['www.gov.br', 'www.gov.br'],
    ['https://www.gov.uk./', 'www.gov.uk'],
    ['www.ops.github.io', 'ops.github.io'],
    ['https://www.GitHub.com/x', 'github.com'],
    ['github.com', 'github.com'],
    ['127.0.0.1:3000', '127.0.0.1'],
    ['localhost:3000', 'localhost']
]

test('T1761 manual login keeps www when it is part of the registered domain', () => {
    for (const [input, expected] of sites) {
        expect.soft(cleanDomains([input]), input).toEqual([expected])
    }
})

test('T1761 the Logins field defaults to the same site as manual entry', () => {
    for (const [input, expected] of sites) {
        const url = input.includes('://') ? input : `https://${input}`
        const host = defaultLoginDomain(browserLoginHostname(url))
        expect.soft(host, url).toBe(expected)
        expect.soft(cleanDomains([host]), url).toEqual([expected])
    }
    expect(browserLoginHostname('https://www.gov.uk:443/sign-in?redirect=home')).toBe('www.gov.uk')
    for (const other of [undefined, 'not a URL', 'file://example.com/a', 'about:blank']) {
        expect(browserLoginHostname(other)).toBe('')
    }
})

test('T1761 only public suffixes trigger the broad address warning', () => {
    const rejected: string[] = []
    const domains = cleanDomains(['co.kr', 'https://vercel.app/path', 'gov.uk.', 'bad host', '', 'github.com'], (host) => rejected.push(host))
    expect(domains).toEqual(['github.com'])
    expect(rejected).toEqual(['co.kr', 'vercel.app', 'gov.uk'])
})
