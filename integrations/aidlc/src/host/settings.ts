/**
 * The plugin's settings (MASTER-PLAN A.8), read fresh on every use because the Plugins card edits
 * them live. Pure: the schemastery schema lives in index.ts; this file only normalizes values.
 */

export const PROFILES = ['minimal', 'standard', 'full'] as const
/** `orchestrated` is no longer offered until it means something in Cortex (A.8). */
export const MODES = ['governance', 'assisted'] as const
export const AUTO_START = ['auto', 'suggest', 'off'] as const
export type Profile = (typeof PROFILES)[number]
export type Mode = (typeof MODES)[number]
export type AutoStartSetting = (typeof AUTO_START)[number]

export interface Settings {
  /** Plugin switch. On by default: AIDLC is core, it starts by itself when a request needs a plan. */
  enabled: boolean
  autoStart: AutoStartSetting
  /** Re-arm running runs after a restart. */
  autoResume: boolean
  /** Translation and refactor detection. */
  campaignDetect: boolean
  /** Parallel unit workers, 1 to 8. */
  campaignWorkers: number
  /** Kit folder override ('' = lookup order of A.6). */
  kitPath: string
  /** Python override ('' or 'python' = probe order of A.6). */
  python: string
  /**
   * "Default for new repos": the kit profile a first setup uses (a repo's own config file always
   * wins, A.8b). `full` sets a new repo up as `standard` (config.ts `setupProfile`: Strict needs a
   * components list, which a new repo does not have); the setting keeps its value.
   */
  profile: Profile
  /** "Default for new repos": the adoption mode a first setup uses. */
  mode: Mode
  /** Upper bound for a run's goal rounds. */
  maxRounds: number
  /** Not shown in the UI; enables the scripted pane source (C.4). */
  devScenarios: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true, autoStart: 'auto', autoResume: true, campaignDetect: true, campaignWorkers: 4,
  kitPath: '', python: 'python', profile: 'minimal', mode: 'assisted', maxRounds: 512, devScenarios: false,
}

/**
 * The label of the profile and mode settings (A.8b): they are used only when a repo is set up; a
 * repo with `aidlc/aidlc.config.toml` always uses its own file. Light (minimal + assisted) by default.
 */
export const DEFAULT_FOR_NEW_REPOS = 'Default for new repos'

/** Reads one config field, whether the loader handed a volatile reference or a plain value. */
export function readField<T>(value: unknown, fallback: T): T {
  const raw = value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'
    ? (value as { get(): unknown }).get()
    : value
  return (raw === undefined || raw === null ? fallback : raw) as T
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback

const int = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

/** Normalizes a raw config object into settings, keeping only known values. */
export function readSettings(config: Record<string, unknown> | undefined): Settings {
  const c = config ?? {}
  const d = DEFAULT_SETTINGS
  const bool = (key: string, fallback: boolean): boolean => {
    const v = readField<unknown>(c[key], fallback)
    return typeof v === 'boolean' ? v : fallback
  }
  return {
    enabled: bool('enabled', d.enabled),
    autoStart: oneOf(readField(c.autoStart, d.autoStart), AUTO_START, d.autoStart),
    autoResume: bool('autoResume', d.autoResume),
    campaignDetect: bool('campaignDetect', d.campaignDetect),
    campaignWorkers: int(readField(c.campaignWorkers, d.campaignWorkers), 1, 8, d.campaignWorkers),
    kitPath: String(readField<unknown>(c.kitPath, '') ?? '').trim(),
    python: String(readField<unknown>(c.python, d.python) ?? '').trim() || d.python,
    profile: oneOf(readField(c.profile, d.profile), PROFILES, d.profile),
    mode: oneOf(readField(c.mode, d.mode), MODES, d.mode),
    maxRounds: int(readField(c.maxRounds, d.maxRounds), 1, 100_000, d.maxRounds),
    devScenarios: bool('devScenarios', d.devScenarios),
  }
}

/** The Python setting as the probe reads it: 'python' (the default) means "probe the usual names". */
export function pythonSetting(settings: Settings): string {
  return settings.python === 'python' ? '' : settings.python
}
