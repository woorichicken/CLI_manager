import { useEffect, useRef, useState, type RefObject } from 'react'

/** The element's own width: the window's says nothing once the sidebar is open. 0 before the first look. */
export function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
    const ref = useRef<T>(null)
    const [width, setWidth] = useState(0)
    useEffect(() => {
        const element = ref.current
        if (!element) return undefined
        const measure = (): void => setWidth(element.clientWidth)
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [])
    return [ref, width]
}
