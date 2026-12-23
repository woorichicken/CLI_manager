import { useEffect, useSyncExternalStore } from 'react'
import { BOT_PICTURE_SIZE } from '../../../shared/bots'

/** First frames by picture address, drawn once each while the app runs. Null: it could not be drawn. */
const stills = new Map<string, string | null>()
const drawing = new Set<string>()
const listeners = new Set<() => void>()

const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

async function firstFrame(src: string): Promise<string | null> {
    const image = new Image()
    image.src = src
    await image.decode()
    const scale = Math.min(1, BOT_PICTURE_SIZE / Math.min(image.naturalWidth, image.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d')
    if (!context) return null
    context.imageSmoothingQuality = 'high'
    // a canvas takes an animated picture's first frame (HTML: «the first frame of the animation must be used»)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
}

/** The picture's first frame as a PNG; undefined until it is drawn, or when `src` is null or cannot be drawn. */
export function useStillPicture(src: string | null): string | undefined {
    useEffect(() => {
        if (!src || stills.has(src) || drawing.has(src)) return
        drawing.add(src)
        firstFrame(src)
            .catch(() => null)
            .then((still) => {
                drawing.delete(src)
                stills.set(src, still)
                for (const listener of listeners) listener()
            })
    }, [src])
    return useSyncExternalStore(subscribe, () => (src ? stills.get(src) ?? undefined : undefined))
}

const REDUCED = '(prefers-reduced-motion: reduce)'

/** macOS «Reduce motion» (iOS and Android have the same switch), followed as it changes. */
export function useReducedMotion(): boolean {
    return useSyncExternalStore(
        (listener) => {
            const query = window.matchMedia(REDUCED)
            query.addEventListener('change', listener)
            return () => query.removeEventListener('change', listener)
        },
        () => window.matchMedia(REDUCED).matches
    )
}
