import { useState, type ReactNode } from 'react'
import { ChevronRight, Trash2, X } from 'lucide-react'
import { Button, CopyButton, Dialog, DialogActions, Field, FindField, Input, ListRow, Select, Switch, SwitchControl, TextArea } from '../components/ui'
import { CopyControl } from '../components/ui/CopyButton'
import './gallery.css'

function Sample({ title, note, children }: { title: string; note: string; children: ReactNode }) {
    return (
        <section className="gallery-sample">
            <div>
                <h2 className="text-ds-label font-medium">{title}</h2>
                <p className="mt-1 text-ds-control text-ds-ink-2">{note}</p>
            </div>
            <div className="min-w-0">{children}</div>
        </section>
    )
}

function Toggle({ name, initial, disabled }: { name: string; initial: boolean; disabled?: boolean }) {
    const [checked, setChecked] = useState(initial)
    return <Switch label={name} description={disabled ? 'Unavailable' : checked ? 'Shown' : 'Hidden'}
        more={`Show ${name.toLowerCase()} in the sidebar.`} disabled={disabled} checked={checked} onClick={() => setChecked(!checked)} />
}

const jobs = ['재고 확인', '재고 사진', '재고 정리', '새 책 소개', '서점 점검', '예약 안내', '판매 요약',
    '정산', '매입', '작가 소개', '납품', '입고', '독서 모임', '주말 행사']

function FindExample({ initial, first }: { initial: string; first?: boolean }) {
    const [value, setValue] = useState(initial)
    return <FindField label="Find jobs" shortcut={first} value={value} onChange={setValue}
        matches={jobs.filter(job => job.includes(value)).length} total={jobs.length} />
}

function DialogExample() {
    const [visible, show] = useState(true)
    const [title, setTitle] = useState('')
    function close() {
        setTitle('')
        show(false)
    }
    return (
        <div className="relative flex h-80 items-center justify-center">
            {visible ? (
                <Dialog overlay="parent" title="Create Pull Request">
                    <div className="space-y-3">
                        <Field label="Title" htmlFor="sample-title">
                            <Input id="sample-title" placeholder="PR title" value={title} onChange={event => setTitle(event.target.value)} />
                        </Field>
                        <Field label="Description (optional)" htmlFor="sample-body">
                            <TextArea id="sample-body" placeholder="PR description" rows={4} />
                        </Field>
                    </div>
                    <DialogActions>
                        <Button onClick={close}>Cancel</Button>
                        <Button variant="primary" disabled={!title} onClick={close}>Create PR</Button>
                    </DialogActions>
                </Dialog>
            ) : <Button onClick={() => show(true)}>Show dialog</Button>}
        </div>
    )
}

const examples = [
    ['서점 정기 점검', 'Every 2 hours', '', ''],
    ['결제 화면 배포', 'Until released', '1 not delivered', 'text-ds-warning'],
    ['주간 판매 요약', 'Monday at 08:00', 'Failed', 'text-ds-danger'],
    ['주말 행사 안내', 'Saturday at 04:00', 'Paused', 'text-ds-ink-2'],
]

function showGallery(node: HTMLDialogElement | null) {
    if (node && !node.open) node.showModal()
}

/** Reached only from development Settings. Samples have no connection to stored settings or jobs. */
export default function InterfaceGallery() {
    const [open, setOpen] = useState(false)
    const [selected, setSelected] = useState(0)
    const [running, setRunning] = useState(true)
    return (
        <>
            <Button className="w-full" onClick={() => setOpen(true)}>Interface</Button>
            {open && <dialog ref={showGallery} onClose={() => setOpen(false)} aria-modal="true" aria-label="Interface components" data-interface-gallery
                onKeyDown={event => {
                    if (event.metaKey && event.code === 'KeyF' && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        event.currentTarget.querySelector('input')?.select()
                    }
                }}>
                <header className="flex items-center justify-between pb-4">
                    <h1 className="text-ds-detail-title font-semibold">Interface components</h1>
                    <Button iconOnly aria-label="Close" onClick={event => event.currentTarget.closest('dialog')?.close()}><X /></Button>
                </header>
                <Sample title="Buttons" note="Actions and forms">
                    <div className="flex items-center gap-2">
                        <Button>Edit</Button>
                        <Button variant="primary">Save</Button>
                        <Button variant="danger">Delete</Button>
                        <Button iconOnly variant="danger" aria-label="Delete job"><Trash2 /></Button>
                        <Button disabled>Run now</Button>
                        <Button className="gallery-focus">Edit</Button>
                        <Button variant="primary" style={{ backgroundColor: 'var(--ds-primary-pressed)' }}>Save</Button>
                    </div>
                    <p className="mt-3 text-ds-ink-2">Default · Primary · Delete · Icon only · Disabled · Keyboard focus · Pressed</p>
                </Sample>
                <Sample title="Switches" note="Sidebar settings">
                    <div className="grid grid-cols-2 gap-x-8 gap-y-2">
                        <Toggle name="Worktrees" initial={false} />
                        <Toggle name="Session count" initial />
                        <Toggle name="Home workspace" initial disabled />
                        <div className="gallery-focus"><Toggle name="Playground" initial={false} /></div>
                        <div className="flex items-center justify-between gap-4">
                            Running
                            <SwitchControl aria-label="Running" checked={running} onClick={() => setRunning(!running)} />
                        </div>
                    </div>
                </Sample>
                <Sample title="Find" note="Filter the list">
                    <div className="grid grid-cols-3 gap-3">
                        <FindExample first initial="" />
                        <FindExample initial="재고" />
                        <FindExample initial="잡지" />
                    </div>
                </Sample>
                <Sample title="List rows" note="Jobs and notices">
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                        {examples.map(([name, time, status, color], i) => (
                            <ListRow key={name} selected={i === selected} onClick={() => setSelected(i)}
                                secondary={<><span>{time}</span><span className={color}>{status || (i === selected && 'Selected')}</span></>}>
                                <span className={status === 'Paused' ? color : ''}>{name}</span>
                            </ListRow>
                        ))}
                    </div>
                    <ListRow className="mt-3 border-t border-ds-line px-3" selected={selected === 4} onClick={() => setSelected(4)}>
                        <span className="text-ds-label font-medium">새 책 소개 올리기</span>
                        <span className="ml-auto text-ds-ink-2">Weekdays at 09:05</span><ChevronRight size={14} />
                    </ListRow>
                </Sample>
                <Sample title="Copy" note="Beside the value">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-1">Bookshop Mini<CopyButton label="Mac name" value="Bookshop Mini" /></span>
                        <span className="flex items-center gap-1">Bookshop Mini<CopyControl label="Success example" result="Copied" /></span>
                        <span className="flex items-center gap-1">Bookshop Mini<CopyControl label="Failure example" result="Could not copy" /></span>
                    </div>
                </Sample>
                <Sample title="Select" note="Choose a host">
                    <Field label="Where" htmlFor="sample-host">
                        <Select id="sample-host">
                            <option>This Mac</option>
                            <option>Bookshop Mini (ssh)</option>
                        </Select>
                    </Field>
                </Sample>
                <Sample title="Dialog and fields" note="Type a title to enable Create PR. This example only closes the dialog.">
                    <DialogExample />
                </Sample>
            </dialog>}
        </>
    )
}
