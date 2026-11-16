/**
 * The campaign design the person approves once (B.2 Design stage): mapping rules with a static
 * check each, module layout, bridge strategy, behaviour policy, unsafe budget, thresholds, the
 * inventory summary (overloads, templates, macro-heavy, externals: everything the index could
 * only approximate is counted here, before approval), the requirements per module, and the
 * Network section of B.4: every registry host the pair's toolchain may contact and why, with the
 * choice "allow listed registries" (default) or "offline only".
 */

import { rootPrefix } from './adapters/shared.js'
import type { MappingRule, PairAdapter, ToolchainReport } from './adapters/types.js'
import type { GvalThresholds } from './evidence.js'
import { gvalFor } from './evidence.js'
import { liveLabel } from './live-label.js'
import type { Ecosystem, Registry } from './network.js'
import { OWN_SOURCES, offlineEvidence } from './network.js'
import type { PlanDraft, TargetCollision } from './plan.js'
import { targetCollisions } from './plan.js'
import type { BehaviourPolicy, NetworkChoice, SymbolIndex } from './types.js'

export interface CampaignDesign {
  v: 1
  id: string
  adapter: PairAdapter['id']
  pair: { from: string; to: string }
  policy: BehaviourPolicy
  unsafeBudget: number
  /** `coverageTarget` is kept for stored designs; nothing measures coverage in this version and the document says so. */
  thresholds: GvalThresholds & { coverageTarget: number }
  mapping: MappingRule[]
  /** `target`: workspace-relative, like every path in the design (`rust/src/geom.rs` for the target root `rust`). */
  layout: { module: string; source: string[]; target: string }[]
  bridge: string | null
  harness: PairAdapter['harness']
  network: { choice: NetworkChoice; registries: Registry[]; offlineFirst: boolean; lock: string | null; vendor: string | null; ecosystem: Ecosystem | null }
  inventory: {
    tier: { tier: number; label: string } | null
    files: number; lines: number; definitions: number; units: number; modules: number; waves: number
    overApproximateCalls: number; templates: number; macroHeavy: number; macroDefined: number; externals: number
    headersPaired: number; cycles: number; oversized: number; parseErrors: number
  }
  requirements: { module: string; text: string }[]
  toolchain: ToolchainReport | null
  liveVerified: boolean
  /** Project files the pair adds after approval, before the first build (`adapter.scaffold`); absent in older designs. */
  scaffold?: { path: string; why: string }[]
  /** Tool configuration files the plan leaves in the source language (`PlanDraft.excluded`); absent in older designs. */
  kept?: string[]
  /**
   * Target files more than one module would write (`targetCollisions`, each `target` made
   * workspace-relative); absent or empty: none.
   * A design with a collision is a draft that cannot be approved: the host stops the campaign at
   * the design with this list.
   */
  collisions?: TargetCollision[]
}

export interface DesignInput {
  id: string
  adapter: PairAdapter
  index: SymbolIndex
  plan: PlanDraft
  workspacePaths: readonly string[]
  tier: { tier: number; label: string } | null
  toolchain: ToolchainReport | null
  liveVerified: boolean
  policy?: BehaviourPolicy
  unsafeBudget?: number
  choice?: NetworkChoice
  /** The target root of the campaign, relative to the workspace (default `.`): the prefix of every target path in the design. */
  targetRoot?: string
}

export function draftDesign(input: DesignInput): CampaignDesign {
  const a = input.adapter
  const evidence = a.ecosystem === null ? { ready: false, lock: null, vendor: null } : offlineEvidence(a.ecosystem, input.workspacePaths)
  const s = input.index.summary
  const at = atRoot(input.targetRoot)
  return {
    v: 1, id: input.id, adapter: a.id, pair: a.label, policy: input.policy ?? 'exact', unsafeBudget: input.unsafeBudget ?? 0,
    thresholds: { ...gvalFor(a.id), coverageTarget: 80 },
    mapping: a.mappingDefaults,
    layout: input.plan.modules.map(m => ({ module: m.id, source: m.files, target: at(a.targetPath(m.name, m.files.find(f => !/\.(h|hh|hpp|hxx)$/u.test(f)) ?? m.files[0] ?? m.id)) })),
    bridge: a.bridge, harness: a.harness,
    network: { choice: input.choice ?? 'allow-listed', registries: a.registries, offlineFirst: evidence.ready, lock: evidence.lock, vendor: evidence.vendor, ecosystem: a.ecosystem },
    inventory: {
      tier: input.tier, files: s.files, lines: s.lines, definitions: s.definitions, units: input.plan.stats.units, modules: input.plan.modules.length,
      waves: input.plan.waves.length, overApproximateCalls: s.overApproximateCalls, templates: s.templates, macroHeavy: s.macroHeavy,
      macroDefined: s.macroDefined, externals: s.externals, headersPaired: s.headersPaired, cycles: input.plan.stats.cycles,
      oversized: input.plan.stats.oversized, parseErrors: s.parseErrors,
    },
    requirements: input.plan.modules.map(m => ({
      module: m.id,
      text: `Every function of module ${m.name} keeps its observable behaviour in ${a.label.to}: the same outputs, errors and side effects as the ${a.label.from} original on the captured inputs (${input.policy === 'intent' ? 'intent policy: deliberate deviations are recorded' : 'exact policy: bug for bug'}).`,
    })),
    toolchain: input.toolchain, liveVerified: input.liveVerified,
    scaffold: scaffoldList(a, input),
    kept: input.plan.excluded ?? [],
    collisions: targetCollisions(input.plan, a).map(c => ({ ...c, target: at(c.target) })),
  }
}

/** The sentence a stop at the design shows when target files collide; null when none does. */
export function collisionProblem(design: CampaignDesign): string | null {
  const list = design.collisions ?? []
  if (list.length === 0) return null
  const first = list[0]!
  return `${plural(list.length, 'target file')} would be written by more than one module (${first.target}: ${first.modules.join(', ')}${list.length > 1 ? ', and more in the design' : ''}), so one translation would write over another. Rename one source file of each group so the names differ, then check again.`
}

/** The section that lists colliding target files; nothing when there are none. */
export function collisionSection(design: CampaignDesign): string[] {
  const list = design.collisions ?? []
  if (list.length === 0) return []
  return [
    '## Target files that collide', '',
    'This design cannot be approved yet. These target files would each be written by more than one module, so one translation would write over another:', '',
    ...list.map(c => `- \`${c.target}\`: ${c.modules.join(', ')}`), '',
    'Rename one source file of each group so the names differ, then check again.', '',
  ]
}

/** The Scope line naming the tool configuration files that stay in the source language; nothing when there are none. */
export function keptLine(design: CampaignDesign): string[] {
  const kept = design.kept ?? []
  if (kept.length === 0) return []
  const shown = kept.slice(0, 3).map(f => `\`${f}\``).join(', ')
  const more = kept.length > 3 ? `, and ${plural(kept.length - 3, 'other')}` : ''
  return [`${plural(kept.length, 'tool configuration file')} ${kept.length === 1 ? 'stays' : 'stay'} ${design.pair.from} and ${kept.length === 1 ? 'is' : 'are'} not translated, because ${kept.length === 1 ? 'its tool loads it' : 'their tools load them'} by ${kept.length === 1 ? 'that name' : 'those names'}: ${shown}${more}.`, '']
}

/**
 * A path the adapter gives relative to the target root, as a workspace-relative path: every path in
 * the design document (layout, colliding targets, added files) goes through it.
 */
function atRoot(targetRoot: string | undefined): (path: string) => string {
  const prefix = rootPrefix(targetRoot ?? '.')
  return path => `${prefix}${path.replace(/\\/gu, '/')}`
}

/** The files the adapter adds after approval (workspace-relative), listed in the design before anyone approves it. */
function scaffoldList(a: PairAdapter, input: DesignInput): { path: string; why: string }[] {
  if (a.scaffold === undefined) return []
  const files = a.scaffold({
    targetRoot: input.targetRoot ?? '.', sourceFiles: input.plan.modules.flatMap(m => m.files), existing: input.workspacePaths,
    modules: input.plan.modules.map(m => ({ name: m.name, files: m.files })),
  })
  const at = atRoot(input.targetRoot)
  const out = files.filter(f => f.placeholder !== true).map(f => ({ path: at(f.path), why: f.why }))
  // the empty stand-ins for planned target files are one line, however many modules the plan has
  const stubs = files.filter(f => f.placeholder === true)
  if (stubs.length === 1) out.push({ path: at(stubs[0]!.path), why: stubs[0]!.why })
  else if (stubs.length > 1) {
    const dir = (p: string): string => p.slice(0, p.lastIndexOf('/') + 1)
    const ext = (p: string): string => { const name = p.slice(p.lastIndexOf('/') + 1); return name.includes('.') ? name.slice(name.lastIndexOf('.')) : '' }
    const first = stubs[0]!.path
    const same = stubs.every(f => dir(f.path) === dir(first) && ext(f.path) === ext(first))
    out.push({
      path: at(same ? `${dir(first)}*${ext(first)}` : first),
      why: `${plural(stubs.length, 'empty file')}${same ? '' : ' (this one and the others like it)'}, one for each planned module, so the project builds before its modules are translated; the unit that owns a file writes over it.`,
    })
  }
  return out
}

/** Text inside a Markdown table cell: a `|` (every grep pattern with an alternative has one) would end the cell. */
const cell = (text: string): string => text.replace(/\|/gu, '\\|')

const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** The Network section, as the design document and the approval card show it. */
export function networkSection(design: CampaignDesign): string[] {
  const n = design.network
  if (n.ecosystem === null || n.registries.length === 0) return ['## Network', '', 'The builds of this campaign do not download packages.', '']
  const lines = ['## Network', '', `Builds and tests run with ${n.registries[0]!.tool}. It may contact these hosts to download the packages the project needs:`, '']
  for (const r of n.registries) lines.push(`- \`${r.host}\`: ${r.purpose}`)
  lines.push('')
  lines.push(`The toolchain is pointed at these hosts only. Sources the project declares for itself (${OWN_SOURCES[n.ecosystem]}) are fetched from their own hosts, which this list cannot cover; check the project for them before approving, or choose offline only.`)
  lines.push('')
  lines.push(n.offlineFirst
    ? `A lock file or vendor folder was found (${n.lock ?? n.vendor ?? 'present'}), so every build runs offline first and downloads only when a package is missing${n.choice === 'offline-only' ? '' : ' and this choice allows it'}.`
    : 'No lock file or vendor folder was found, so the first build may download packages.')
  lines.push('')
  lines.push(n.choice === 'offline-only'
    ? 'Choice: **offline only**. Nothing is downloaded; a unit that needs a missing package is parked with the reason "Needs a package that is not available offline".'
    : 'Choice: **allow listed registries** (you can choose offline only instead). Every download is recorded in the unit evidence and summarised in the report.')
  lines.push('', 'Nothing that can download runs before you approve this design. Cortex itself contacts none of these hosts; only the toolchain does.', '')
  return lines
}

/** The files added after approval, before the first build; nothing when the pair adds none. */
export function scaffoldSection(design: CampaignDesign): string[] {
  const files = design.scaffold ?? []
  if (files.length === 0) return []
  return ['## Files added before the first build', '', ...files.map(f => `- \`${f.path}\`: ${f.why}`), '', 'Nothing is added before you approve this design, and no existing file is replaced.', '']
}

/** The whole design as Markdown, for the design document under review. */
export function renderDesign(design: CampaignDesign): string {
  const inv = design.inventory
  const out: string[] = [
    `# Campaign design: ${design.pair.from} to ${design.pair.to}`, '',
    '## Scope', '',
    `${plural(inv.lines, 'line')} in ${plural(inv.files, 'file')}: ${plural(inv.definitions, 'function-level definition')} planned as ${plural(inv.units, 'unit')} in ${plural(inv.modules, 'module')} over ${plural(inv.waves, 'wave')}.`, '',
    ...keptLine(design),
    `Index: ${inv.tier === null ? 'unknown tier' : `${inv.tier.label} (tier ${inv.tier.tier})`}.`, '',
    '## What the index could only approximate', '',
    `- ${plural(inv.overApproximateCalls, 'call')} with more than one possible target (overloads, templates, virtual calls): every candidate is kept, so ordering stays safe and units may be grouped more coarsely.`,
    `- ${plural(inv.templates, 'template definition')}, ${plural(inv.macroHeavy, 'macro-heavy definition')} (never split), ${plural(inv.macroDefined, 'definition')} written through a macro.`,
    `- ${plural(inv.externals, 'declaration')} with no definition in the roots (externals), ${plural(inv.headersPaired, 'header')} paired with its source.`,
    `- ${plural(inv.cycles, 'group')} of mutually recursive functions (one unit each), ${plural(inv.oversized, 'unit')} above 300 lines (kept whole).`,
    ...(inv.parseErrors > 0 ? [`- ${plural(inv.parseErrors, 'parse error')} in the source; the definitions around them were still indexed.`] : []),
    '',
    '## Behaviour policy', '',
    design.policy === 'exact' ? 'Exact: the translation keeps the original behaviour bug for bug.' : 'Intent: obvious bugs and undefined behaviour are fixed; every deviation is recorded.', '',
    '## Mapping rules', '',
    '| Rule | Source | Target | Check |', '|---|---|---|---|',
    ...design.mapping.map(r => `| ${r.id} | ${cell(r.source)} | ${cell(r.target)} | ${r.check.kind}${r.check.pattern !== null ? ` \`${cell(r.check.pattern)}\`` : ''}: ${cell(r.check.description)} |`), '',
    '## Module layout', '',
    '| Module | Source | Target |', '|---|---|---|',
    ...design.layout.map(l => `| ${cell(l.module)} | ${cell(l.source.join(', '))} | ${cell(l.target)} |`), '',
    ...collisionSection(design),
    '## Bridge', '',
    design.bridge === null ? 'No bridge is needed: untranslated code keeps working as it is.' : design.adapter === 'js->ts' ? `A unit that cannot be proven is parked and listed with its reason; its file stays ${design.pair.from} and keeps working beside the translated files.` : `Units that cannot be proven are parked and listed with their reason; they are not translated. Cortex writes no bridge code (${design.bridge}): a person or the integrator adds it where the target must call the original.`, '',
    '## Unsafe budget and thresholds', '',
    `- Unsafe budget: ${design.unsafeBudget} per unit. Every unsafe block needs a justification comment; a unit over the budget is not verified.`,
    `- Validation: at least ${Math.round(design.thresholds.share * 100)} % of units with ${design.thresholds.floor} evidence or better, no unjustified unsafe block, ${design.thresholds.lintWarnings} lint warnings.`,
    '- Source coverage is not measured in this version; the pane shows it as not measured.', '',
    ...scaffoldSection(design),
    ...networkSection(design),
    '## Requirements', '',
    ...design.requirements.map(r => `- ${r.module}: ${r.text}`), '',
  ]
  if (design.toolchain !== null && !design.toolchain.ok) {
    out.push('## Toolchain', '', 'The target toolchain is missing, so the campaign stops after this plan:', '')
    for (const m of design.toolchain.missing.filter(t => t.role === 'target')) out.push(`- ${m.name} (${m.purpose}): ${m.hint}`)
    out.push('')
  }
  out.push('## Verification status', '', `${liveLabel(design.adapter, design.liveVerified)}.`, '')
  return out.join('\n')
}
