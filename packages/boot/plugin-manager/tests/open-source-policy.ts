/** A source policy that admits every registry, for specs about package-run mechanics rather than sources. */
import { vi } from 'vitest'
import type { PluginRegistries, Registry } from '../src/types.ts'

/** @returns a module shaped like `source-policy.ts` that refuses nothing and starts no filter. */
export async function openSourcePolicy() {
  const actual = await vi.importActual<typeof import('../src/source-policy.ts')>('../src/source-policy.ts')
  return {
    ...actual,
    assertLocalSpec: () => {},
    assertInternalArguments: async () => {},
    internalRegistries: async (registries: PluginRegistries) => registries,
    internalPlan: async (plan: readonly Registry[]) => [...plan],
    openInternalRun: async () => ({ flags: [], env: {}, async [Symbol.asyncDispose]() {} }),
  }
}
