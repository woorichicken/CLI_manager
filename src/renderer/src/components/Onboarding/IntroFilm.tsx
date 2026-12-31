import { useEffect, useRef, useState } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import introFilm from '../../assets/onboarding-intro.mp4'

interface IntroFilmProps {
    onDone: () => void
}

export function IntroFilm({ onDone }: IntroFilmProps) {
    const videoRef = useRef<HTMLVideoElement>(null)
    const skipRef = useRef<HTMLButtonElement>(null)
    const soundRef = useRef<HTMLButtonElement>(null)
    const [muted, setMuted] = useState(true)
    const [progress, setProgress] = useState(0)
    const done = useRef(false)
    const finish = useRef(onDone)
    finish.current = onDone

    const end = (): void => {
        if (done.current) return
        done.current = true
        videoRef.current?.pause()
        finish.current()
    }

    useEffect(() => {
        if (videoRef.current) videoRef.current.muted = muted
    }, [muted])

    useEffect(() => {
        skipRef.current?.focus()
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Tab') {
                event.preventDefault()
                event.stopPropagation()
                const next = document.activeElement === skipRef.current ? soundRef : skipRef
                next.current?.focus()
                return
            }
            if (event.key !== 'Escape' && event.key !== 'Enter') return
            if (event.key === 'Enter' && document.activeElement?.closest('[data-intro-sound]')) return
            event.preventDefault()
            event.stopPropagation()
            end()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [])

    return (
        <div className="fixed inset-0 z-[70] bg-[#0b0d10] flex items-center justify-center" data-intro-film role="dialog" aria-modal="true" aria-label="CLI Manager intro">
            <video
                ref={videoRef}
                src={introFilm}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-contain"
                onTimeUpdate={(event) => {
                    const video = event.currentTarget
                    if (video.duration > 0) setProgress(video.currentTime / video.duration)
                }}
                onEnded={end}
                onError={end}
                data-intro-video
            />
            <button
                ref={skipRef}
                type="button"
                onClick={end}
                className="absolute right-9 top-7 flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-1.5 text-[13px] text-gray-100 ds-focus hover:bg-white/20"
                data-intro-skip
            >
                Skip intro
                <kbd className="rounded border border-white/20 px-1 font-sans text-[11px] text-gray-400">esc</kbd>
            </button>
            <button
                ref={soundRef}
                type="button"
                onClick={() => setMuted((value) => !value)}
                className="absolute left-9 bottom-5 flex items-center gap-1.5 rounded px-2 py-1 text-xs text-gray-400 ds-focus hover:text-white hover:bg-white/10"
                aria-pressed={!muted}
                data-intro-sound={muted ? 'off' : 'on'}
            >
                {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                {muted ? 'Sound on' : 'Sound off'}
            </button>
            <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/10">
                <div className="h-full bg-[#68BDED]" style={{ width: `${Math.round(progress * 1000) / 10}%` }} data-intro-progress />
            </div>
        </div>
    )
}
