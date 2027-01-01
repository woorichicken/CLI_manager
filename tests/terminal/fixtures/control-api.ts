import { expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'

export type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>
export async function controlApi(home: string, headers: Record<string, string> = {}): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 'two-macs', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}
