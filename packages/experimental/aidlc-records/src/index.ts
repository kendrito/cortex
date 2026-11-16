/**
 * Durable AIDLC facts as ignorable plugin records.
 *
 * The AIDLC integration keeps file-derived data out of the Session log and writes only five small
 * records: activation, run state, agent tags, detection and a "the body changed" tick. They are
 * plugin records, so a build that does not know them skips them and still opens the Session.
 * `ctx.aidlcRecords` is the only writer; it validates each payload and enforces the 16 KiB cap.
 * @module @cortex/experimental-aidlc
 */

import { Service } from '@cortex/cordis'
import type { Context } from '@cortex/cordis'
import { appendPluginRecord, pluginRecordOf } from '@cortex/session'
import type { PluginRecordMap, Session, SessionEvent, SessionSeq } from '@cortex/session'
import { checkAidlcRecord } from './payloads.ts'
import type {
  AidlcActivateRecord, AidlcAgentRecord, AidlcDetect, AidlcRecordPayloads, AidlcRecordType, AidlcRunRecord, AidlcTickRecord,
} from './payloads.ts'

export * from './payloads.ts'

declare module '@cortex/session/types' {
  interface PluginRecordMap {
    /** Turns AIDLC on or off for one Session, by a person or by automatic detection. */
    'plugin:aidlc/activate': AidlcActivateRecord
    /** Records a state change of the Session's AIDLC run (running, waiting for a person, paused, finished). */
    'plugin:aidlc/run': AidlcRunRecord
    /** Tags, ends, moves or hands off one child agent of an AIDLC run, so the pane can place it. */
    'plugin:aidlc/agent': AidlcAgentRecord
    /** Announces a detected translation, refactor or general lifecycle request and whether it was stopped. */
    'plugin:aidlc/detect': AidlcDetect
    /** Announces that the file-derived AIDLC body changed; the body itself is fetched, never logged. */
    'plugin:aidlc/tick': AidlcTickRecord
  }
}

declare module '@cortex/cordis' {
  interface Context {
    aidlcRecords: AidlcRecords
  }
}

/** One committed AIDLC record whose payload passed validation. */
export type AidlcRecord = {
  [K in AidlcRecordType]: {
    /** Record type. */
    readonly type: K
    /** Position in the Session log. */
    readonly seq: SessionSeq
    /** Unix epoch milliseconds at append. */
    readonly time: number
    /** Validated payload. */
    readonly data: AidlcRecordPayloads[K]
  }
}[AidlcRecordType]

/** A payload was refused before it reached the Session log. */
export class AidlcRecordError extends Error {
  /**
   * @param type - record type the caller tried to append.
   * @param reason - the validator's first problem.
   */
  constructor(readonly type: string, readonly reason: string) {
    super(`AIDLC record refused: ${reason}`)
    this.name = 'AidlcRecordError'
  }
}

/**
 * Read one committed event as a validated AIDLC record.
 * @param event - any committed Session event, live or restored.
 * @returns the record, or undefined for any other event or for an AIDLC record whose payload fails validation.
 */
export function readAidlcRecord(event: SessionEvent): AidlcRecord | undefined {
  const record = pluginRecordOf(event)
  if (record === undefined) return undefined
  const checked = checkAidlcRecord(record.type, record.data)
  if (!checked.ok) return undefined
  // The validator proved the payload matches the type's shape.
  return { type: checked.type, seq: record.seq, time: record.time, data: record.data } as AidlcRecord
}

/** Appends AIDLC plugin records (`ctx.aidlcRecords`). */
export class AidlcRecords extends Service {
  /**
   * Install the service as `ctx.aidlcRecords`.
   * @param ctx - Cordis context that owns the service.
   */
  constructor(ctx: Context) {
    super(ctx, 'aidlcRecords')
  }

  /**
   * Validate one payload and append it as an ignorable plugin record.
   * @param session - live or detached Session to append to.
   * @param type - AIDLC record type.
   * @param data - payload; validated and size-checked before the append.
   * @returns the record's sequence number.
   * @throws {AidlcRecordError} when the payload is invalid or over 16 KiB; the log is unchanged.
   */
  append<K extends AidlcRecordType>(session: Session, type: K, data: PluginRecordMap[K]): SessionSeq {
    const checked = checkAidlcRecord(type, data)
    if (!checked.ok) throw new AidlcRecordError(type, checked.reason)
    return appendPluginRecord(session, type, data)
  }

  /**
   * Read one committed event as a validated AIDLC record.
   * @param event - any committed Session event.
   * @returns the record, or undefined when the event is not a valid AIDLC record.
   */
  read(event: SessionEvent): AidlcRecord | undefined {
    return readAidlcRecord(event)
  }
}

export default AidlcRecords
