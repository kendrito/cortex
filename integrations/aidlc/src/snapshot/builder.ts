/**
 * The snapshot builder for one workspace (MASTER-PLAN A.3): reads the workspace incrementally,
 * merges the kit's latest results and the host's state into a body, diffs it against the body it
 * published last, and returns the new body, the patch and the changed blocks. The host's publish
 * module (A10) owns the revision ring, the epoch and the tick record; this class only says what
 * changed. The published body is always `applyPatch(previous, patch)`, the same function the pane
 * runs, so host and pane hold equal bodies and untouched blocks keep their object identity.
 */

import { applyPatch, BODY_BLOCKS } from '../contract/index.js'
import type { AidlcBody, BodyBlock, SnapshotPatch } from '../contract/index.js'
import { assembleBody } from './body.js'
import type { HostState, KitInputs } from './body.js'
import { diffBodies } from './diff.js'
import type { CampaignDiffer } from './diff.js'
import type { GateMemory } from './gates.js'
import { reuse } from './text.js'
import { WorkspaceReader } from './workspace.js'
import type { WorkspaceFiles, WorkspaceFs } from './workspace.js'

export interface BuilderOptions {
  /** The workspace root (absolute). */
  root: string
  fs: WorkspaceFs
  /** The revision to continue from (the folded `aidlc` state's `rev` after a restart); default 0. */
  rev?: number
  /** The campaign engine's patch builder; without it a changed campaign block is replaced whole. */
  campaignDiffer?: CampaignDiffer
}

export interface RefreshResult {
  body: AidlcBody
  /** The patch from the previous body; null on the first build and when nothing changed. */
  patch: SnapshotPatch | null
  /** Blocks that changed (every block on the first build); empty when nothing changed. */
  blocks: BodyBlock[]
  changed: boolean
  /** Files parsed by this refresh (the rest came from the cache). */
  parsed: number
  /** Build time in milliseconds (read, assemble, diff). */
  ms: number
}

export class SnapshotBuilder {
  private readonly reader: WorkspaceReader
  private readonly memory: GateMemory = new Map()
  private readonly campaignDiffer: CampaignDiffer | undefined
  private current: AidlcBody | null = null
  private startRev: number
  private lastFiles: WorkspaceFiles | null = null
  private queue: Promise<unknown> = Promise.resolve()
  /**
   * The newest kit results and host state given to `refresh` or `rebuildFromCache`. A refresh
   * assembles from these once its file read completes, never from the inputs it was called with:
   * a kit result or host change that arrives while the read is in flight (the usual case) would
   * otherwise be undone by the older inputs, and the gate attempt memory would see a false retry.
   */
  private latest: { kit: KitInputs; host: HostState } | null = null

  constructor(options: BuilderOptions) {
    this.reader = new WorkspaceReader(options.root, options.fs)
    this.startRev = Math.max(0, Math.floor(options.rev ?? 0))
    this.campaignDiffer = options.campaignDiffer
  }

  /** The body published last, or null before the first refresh. */
  get body(): AidlcBody | null { return this.current }
  /** The revision of the body published last (the start revision before the first refresh). */
  get rev(): number { return this.current?.rev ?? this.startRev }
  /** The parsed workspace of the last refresh (lazy routes read task details from it). */
  get files(): WorkspaceFiles | null { return this.lastFiles }

  /**
   * Re-read the workspace, rebuild the body and diff it. Never throws for bad workspace files.
   * Calls are serialized: a refresh that starts while one runs waits for it, so the reader's
   * cache and the published body move in one order. The body is assembled from the newest
   * inputs the builder holds when the read completes (these, or newer ones given since).
   */
  refresh(kit: KitInputs, host: HostState): Promise<RefreshResult> {
    this.latest = { kit, host }
    const run = this.queue.then(async () => {
      const started = performance.now()
      const files = await this.reader.read()
      this.lastFiles = files
      const inputs = this.latest ?? { kit, host }
      return this.rebuild(files, inputs.kit, inputs.host, started)
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  /** Rebuild from the files of the last refresh (a kit result or host state changed, no file did). */
  rebuildFromCache(kit: KitInputs, host: HostState): RefreshResult | null {
    this.latest = { kit, host }
    if (this.lastFiles === null) return null
    return this.rebuild(this.lastFiles, kit, host, performance.now())
  }

  private rebuild(files: WorkspaceFiles, kit: KitInputs, host: HostState, started: number): RefreshResult {
    const next = assembleBody({ files, kit, host, memory: this.memory })
    const prev = this.current
    if (prev === null) {
      const body: AidlcBody = { ...next, rev: this.startRev + 1 }
      this.current = body
      return { body, patch: null, blocks: [...BODY_BLOCKS], changed: true, parsed: files.parsed, ms: performance.now() - started }
    }
    // Parts equal to the previous body take its objects, so the diff and the published body keep identity.
    const shared = reuse(prev, { ...next, rev: prev.rev, at: prev.at })
    const diff = diffBodies(prev, { ...shared, at: next.at }, this.campaignDiffer)
    if (diff === null) return { body: prev, patch: null, blocks: [], changed: false, parsed: files.parsed, ms: performance.now() - started }
    const body = applyPatch(prev, diff.patch)
    this.current = body
    return { body, patch: diff.patch, blocks: diff.blocks, changed: true, parsed: files.parsed, ms: performance.now() - started }
  }
}
