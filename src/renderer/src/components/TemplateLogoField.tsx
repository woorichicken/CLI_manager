import { useRef, useState } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { Button, Field } from './ui'
import { readTemplateLogo } from '../utils/templateLogo'

interface TemplateLogoFieldProps {
    logo?: string
    onChange: (logo: string | undefined) => void
}

/**
 * Template editor: pick a small PNG/SVG logo for sessions opened from this template
 * (report 8062e68c). The picked file is shrunk right away; only the result is kept.
 */
export function TemplateLogoField({ logo, onChange }: TemplateLogoFieldProps) {
    const inputRef = useRef<HTMLInputElement>(null)
    const [error, setError] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)

    const handleFile = async (file: File | undefined) => {
        if (!file) return
        setBusy(true)
        const result = await readTemplateLogo(file)
        setBusy(false)
        if (result.ok) {
            setError(null)
            onChange(result.dataUrl)
        } else {
            // A refused file leaves the current logo as it was.
            setError(result.error)
        }
    }

    return (
        <Field label="Logo (optional)">
            <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded border border-ds-line bg-black/30 flex items-center justify-center shrink-0">
                    {logo ? (
                        <img src={logo} alt="Template logo" data-testid="template-logo-preview" className="w-4 h-4 object-contain" />
                    ) : (
                        <span className="text-ds-meta text-gray-600">None</span>
                    )}
                </div>
                <Button
                    type="button"
                    onClick={() => inputRef.current?.click()}
                    disabled={busy}
                    data-testid="template-logo-choose"
                >
                    <ImagePlus size={14} />
                    {logo ? 'Change image…' : 'Choose image…'}
                </Button>
                {logo && (
                    <Button
                        variant="danger"
                        onClick={() => {
                            setError(null)
                            onChange(undefined)
                        }}
                        data-testid="template-logo-remove"
                    >
                        <X size={12} />
                        Remove
                    </Button>
                )}
                <input
                    ref={inputRef}
                    type="file"
                    accept="image/png,image/svg+xml,.png,.svg"
                    data-testid="template-logo-input"
                    className="hidden"
                    onChange={(e) => {
                        void handleFile(e.target.files?.[0])
                        // Picking the same file again after a refusal should fire again.
                        e.target.value = ''
                    }}
                />
            </div>
            {error ? (
                <p className="text-ds-control text-red-400 mt-1" data-testid="template-logo-error" role="alert">{error}</p>
            ) : (
                <p className="text-ds-control text-ds-ink-2 mt-1">
                    PNG or SVG. Shown in the sidebar for sessions opened from this template from now on.
                </p>
            )}
        </Field>
    )
}
