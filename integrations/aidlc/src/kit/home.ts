/**
 * The Cortex home folder, resolved the way the core does (`@cortex/home-paths` `resolveCortexHome`):
 * `CORTEX_HOME` when it is set and not blank (a leading `~`, `~/` or `~\` is the person's home; a
 * relative value is taken against the current folder), else `~/.cortex`. One function for every
 * place of this integration that keeps a file under the home (the review key, the saved host
 * facts, the old kit folder), so they can never point at different folders.
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** The variable that moves the Cortex home. */
export const CORTEX_HOME_VAR = 'CORTEX_HOME'

/** True when `CORTEX_HOME` is set to something other than blanks. */
export function cortexHomeConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return (env[CORTEX_HOME_VAR] ?? '').trim() !== ''
}

/** The absolute Cortex home folder. */
export function cortexHome(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  const configured = env[CORTEX_HOME_VAR] ?? ''
  let base = configured.trim() === '' ? join(home, '.cortex') : configured
  if (base === '~') base = home
  else if (base.startsWith('~/') || base.startsWith('~\\')) base = join(home, base.slice(2))
  return resolve(base)
}
