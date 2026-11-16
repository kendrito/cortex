/**
 * The one-retry rule for a pnpm run that aborts while exiting on Windows.
 *
 * Kept apart from `prepare-cortex.ts`, whose module body runs the whole packaging pipeline, so the rule can be
 * tested with an injected runner.
 */

/** Exit code of a Windows process stopped by a failed assertion (0x80000003). */
export const WINDOWS_ABORT_EXIT = 0x8000_0003

/** A pnpm run that ended with a non-zero exit code or a signal. */
export class PnpmExit extends Error {
  readonly code: number | null
  constructor(code: number | null, signal: NodeJS.Signals | null) {
    super(`desktop runtime: pnpm exited with ${String(code ?? signal)}`)
    this.code = code
  }
}

/**
 * Run pnpm, once more when it aborts on Windows. Electron's Node sometimes dies while exiting, after pnpm
 * printed "Done" ("PostQueuedCompletionStatus: (6) The handle is invalid."). The caller passes only commands
 * that give the same result when repeated; a second abort fails, and so does any other exit code.
 * @param args - The pnpm command and its arguments.
 * @param once - Runs pnpm one time and rejects with `PnpmExit` on a non-zero exit.
 * @param platform - The platform the rule is decided for.
 * @param note - Receives the one line written before the second run.
 */
export async function runPnpmWithAbortRetry(
  args: readonly string[],
  once: (args: readonly string[]) => Promise<void>,
  platform: NodeJS.Platform = process.platform,
  note: (line: string) => void = (line) => { process.stderr.write(line) },
): Promise<void> {
  try {
    await once(args)
  } catch (error) {
    if (platform !== 'win32' || !(error instanceof PnpmExit) || error.code !== WINDOWS_ABORT_EXIT) throw error
    note('desktop runtime: pnpm aborted while exiting; running it once more\n')
    await once(args)
  }
}
