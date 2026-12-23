export type OwnerLoopAction = 'start' | 'restart' | 'remove'

/** A loop to make: the workspace it runs in — its id or folder on the Mac it is made on — and what to say first. */
export interface NewLoop {
    project: string
    prompt?: string
}
