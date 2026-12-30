import React from 'react'
import { createPortal } from 'react-dom'
import { Button, Dialog, DialogActions, Input } from '../ui'
import { MENU_Z_INDEX } from '../../constants/styles'

const layer = { style: { zIndex: MENU_Z_INDEX } }

interface BranchPromptModalProps {
    onSubmit: (branchName: string) => void
    onCancel: () => void
}

/**
 * Worktree 브랜치명 입력 모달
 */
export function BranchPromptModal({ onSubmit, onCancel }: BranchPromptModalProps) {
    const [branchName, setBranchName] = React.useState('')

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault()
        if (branchName) {
            onSubmit(branchName)
            setBranchName('')
        }
    }

    return createPortal(
        <Dialog
            title={<h3>Enter Branch Name</h3>}
            layer={layer}
            onClick={e => e.stopPropagation()}
        >
            <form onSubmit={handleSubmit}>
                <Input
                    type="text"
                    autoFocus
                    value={branchName}
                    onChange={e => setBranchName(e.target.value)}
                    aria-label="Branch name"
                    placeholder="feature/my-branch"
                />
                <DialogActions>
                    <Button onClick={onCancel}>Cancel</Button>
                    <Button type="submit" variant="primary" disabled={!branchName}>Create</Button>
                </DialogActions>
            </form>
        </Dialog>,
        document.body
    )
}

interface ConfirmationModalProps {
    title: string
    message: string
    onConfirm: () => void
    onCancel: () => void
    confirmText?: string
    cancelText?: string
    isDangerous?: boolean
    /**
     * Opt-in: Esc and a click on the backdrop cancel, and Cancel takes the focus so a stray
     * Enter does nothing harmful. Off by default so existing callers behave exactly as before.
     */
    dismissible?: boolean
    /** Focus starts on Cancel. Tab and Esc are the dialog's only while the focus is in it, and a modal that takes the focus cancels it. */
    holdsFocus?: boolean
    /** Prefix for test ids: `<id>`, `<id>-cancel`, `<id>-confirm`. */
    testId?: string
}

/**
 * 확인 모달
 */
export function ConfirmationModal({
    title,
    message,
    onConfirm,
    onCancel,
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    isDangerous = false,
    dismissible = false,
    holdsFocus = false,
    testId
}: ConfirmationModalProps) {
    const cancelRef = React.useRef<HTMLButtonElement>(null)
    React.useEffect(() => {
        if (!dismissible) return
        cancelRef.current?.focus()
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            onCancel()
        }
        // Capture phase: the terminal and app shortcuts must not see this Esc.
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [dismissible, onCancel])
    React.useEffect(() => {
        if (holdsFocus) cancelRef.current?.focus()
    }, [holdsFocus])
    React.useEffect(() => {
        if (!holdsFocus) return
        const cancelUnderAnotherModal = (event: FocusEvent) => {
            if (event.target instanceof Element && event.target.closest('[aria-modal="true"]')) onCancel()
        }
        document.addEventListener('focusin', cancelUnderAnotherModal)
        return () => document.removeEventListener('focusin', cancelUnderAnotherModal)
    }, [holdsFocus, onCancel])
    const holdKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Escape' && event.key !== 'Tab') return
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'Escape') return onCancel()
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
        buttons[(buttons.findIndex(button => button === document.activeElement) + 1) % buttons.length].focus()
    }
    return createPortal(
        <Dialog
            title={<h3>{title}</h3>}
            layer={testId === undefined ? layer : { ...layer, 'data-testid': testId }}
            onBackdropClick={dismissible ? onCancel : undefined}
            role={dismissible ? 'alertdialog' : undefined}
            aria-modal={dismissible || undefined}
            aria-label={dismissible ? title : undefined}
            onClick={e => e.stopPropagation()}
            onKeyDown={holdsFocus ? holdKeys : undefined}
        >
            <p className="text-ds-ink-2">{message}</p>
            <DialogActions>
                <Button ref={cancelRef} onClick={onCancel} data-testid={testId ? `${testId}-cancel` : undefined}>
                    {cancelText}
                </Button>
                <Button
                    variant={isDangerous ? 'danger' : 'default'}
                    onClick={onConfirm}
                    data-testid={testId ? `${testId}-confirm` : undefined}
                >
                    {confirmText}
                </Button>
            </DialogActions>
        </Dialog>,
        document.body
    )
}
