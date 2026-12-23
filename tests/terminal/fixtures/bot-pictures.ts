import type { Page } from '@playwright/test'

/** Two drawn faces for a bot's picture (T986 · T988): plain shapes, nobody's likeness. */
export const FACE_SVG = {
    event: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#f59e0b"/><circle cx="48" cy="50" r="28" fill="#fff7ed"/><circle cx="38" cy="47" r="4" fill="#1f2937"/><circle cx="58" cy="47" r="4" fill="#1f2937"/><path d="M37 58q11 10 22 0" stroke="#1f2937" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M48 4 34 26h28z" fill="#ef4444"/></svg>',
    content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#6366f1"/><rect x="20" y="28" width="56" height="44" rx="12" fill="#eef2ff"/><circle cx="37" cy="49" r="6" fill="#4338ca"/><circle cx="59" cy="49" r="6" fill="#4338ca"/><path d="M48 28V14" stroke="#eef2ff" stroke-width="5"/><circle cx="48" cy="12" r="6" fill="#fbbf24"/></svg>'
} as const

/** A drawn face as a PNG data URL, `size` pixels square. */
export function facePng(page: Page, name: keyof typeof FACE_SVG, size = 96): Promise<string> {
    return page.evaluate(async ({ svg, size }) => {
        const image = new Image()
        image.src = `data:image/svg+xml;base64,${btoa(svg)}`
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        canvas.getContext('2d')!.drawImage(image, 0, 0, size, size)
        return canvas.toDataURL('image/png')
    }, { svg: FACE_SVG[name], size })
}
