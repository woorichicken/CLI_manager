const SHOW = 'climanager:show-host-login-ended'

/** Brings back the band a person hid. */
export const showHostLoginEnded = (): void => void window.dispatchEvent(new Event(SHOW))

export function onShowHostLoginEnded(show: () => void): () => void {
    window.addEventListener(SHOW, show)
    return () => window.removeEventListener(SHOW, show)
}
