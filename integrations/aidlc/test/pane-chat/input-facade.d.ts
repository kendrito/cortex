/**
 * The real session input facade (`packages/client/ui-conversation/src/client/input/facade.ts`), as the
 * mini chat's facade suite uses it. `test/pane-chat/run.mjs` maps the specifier `aidlc-test:input-facade`
 * to that source file when it bundles the suites, so the suite runs the upstream class itself (Lexical
 * editor, submit machine and all). The integration's typecheck never reads the other package's source
 * (it needs that package's own compiler settings), so the part the suite touches is declared here,
 * structurally, as the facade defines it.
 */
declare module 'aidlc-test:input-facade' {
  /** `SubmitOutcome` of `contract/input.ts`. */
  export interface FacadeSubmitOutcome { readonly kind: 'success' | 'error'; readonly text?: string }

  /** `CommandClaim` of `contract/input.ts`. */
  export interface FacadeClaim {
    readonly name: string
    readonly token: string
    readonly hint?: string
    readonly attachments?: boolean
    submit(args: string, actx: unknown, attachments: readonly unknown[]): Promise<FacadeSubmitOutcome>
  }

  /** `InputState` of `contract/input.ts`. */
  export interface FacadeState {
    readonly draft: string
    readonly attachmentIds: readonly string[]
    readonly draftRev: number
    readonly phase: 'plain' | 'adjudicating' | 'claimed' | 'submitting'
    readonly claim?: FacadeClaim
    readonly occurrences: readonly unknown[]
    /** Inbox `next-turn` rows. */
    readonly queue: readonly { readonly id?: string; readonly content?: readonly { readonly type: string; readonly text?: string }[]; readonly source?: unknown }[]
  }

  /** `InputActions` of `contract/input.ts` (the face handed to tab bodies as `inputActions`). */
  export interface FacadeActions {
    setDraft(text: string): void
    submit(): void
    addAttachments(ids: readonly string[]): boolean
    removeAttachment(id: string): void
    pruneAttachments(ids: readonly string[]): void
  }

  /** `InputTriggerController` of `contract/input.ts`, as far as the facade calls it. */
  export interface FacadeTriggers {
    readonly launcher: { getSnapshot(): string | null; subscribe(fn: () => void): () => void }
    readonly lexicon: { getSnapshot(): ReadonlyMap<'/' | '@', readonly string[]>; subscribe(fn: () => void): () => void }
    track(draft: string, caret: number, guard: { readonly tier: 'plain' | 'claimed' | 'frozen' }, draftRev: number): void
    arbitrate(key: string, composing: boolean): string
    onSpace(): boolean
    serializeReference(source: string, ref: string, signal: AbortSignal): Promise<string>
    adjudicate(line: string, signal: AbortSignal, envelope: { readonly attachments: number }): Promise<unknown>
    openReference(source: string | undefined, reference: { ref: string }): boolean
    toggleSource(source: string, hit: unknown): void
  }

  /** `SessionInputDeps` of `facade.ts`. */
  export interface FacadeDeps {
    actx: unknown
    inputTriggers?: () => FacadeTriggers | undefined
    defaultSink(text: string, attachmentIds: readonly string[], mode: 'queue' | 'steer', signal: AbortSignal): Promise<FacadeSubmitOutcome>
    commandAttachments: {
      serialize(ids: readonly string[]): Promise<readonly unknown[]>
      release(ids: readonly string[]): void
      unsupportedNotice(token: string): string
    }
  }

  /** `ReferenceInsert` of `contract/draft-editor.ts`. */
  export interface FacadeReference { readonly source: string; readonly ref: string; readonly label: string; readonly clipboardText: string }

  export class SessionInputShell {
    constructor(deps: FacadeDeps)
    readonly state: { getSnapshot(): FacadeState; subscribe(fn: () => void): () => void }
    readonly notices: { getSnapshot(): { level: 'info' | 'error'; text: string; seq: number } | null }
    readonly actions: FacadeActions
    readonly snapshot: FacadeState
    setDraft(text: string): void
    beginCommand(claim: FacadeClaim, span: { start: number; end: number; draftRev: number }): boolean
    insertReference(ref: FacadeReference, span: { start: number; end: number; draftRev: number }): boolean
    bindMirror(write: (text: string) => void): () => void
    bindFilePicker(picker: { available(): boolean; open(): void }): () => void
    canPickFiles(): boolean
    dispose(): readonly string[]
  }
}
