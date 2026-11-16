---
kind: upgrade-guide
description: "Auxiliary LLM request purposes come from producer-owned type declarations instead of a fixed shared union."
---

# Declare auxiliary LLM request purposes

## Change

`GenerateOptions.purpose` was typed `'compaction' | 'session-title'`. It now derives from the declaration-mergeable `LlmRequestPurposeMap` exported by `@cortex/llm/types`. The shared package declares no key itself: `@cortex/compaction-basic` declares `compaction`, `@cortex/session-title-llm` declares `session-title`, and `@cortex/experimental-auto-review` declares `auto-review`. A plugin that builds an auxiliary request must load the producer's declarations or declare its own purpose. Runtime purpose strings keep their meaning, and ordinary conversation requests still leave `purpose` absent.

## Migration

1. Import `@cortex/compaction-basic` for direct compaction requests, or `@cortex/session-title-llm` for title requests. Use a type-only import when only the declaration is needed.
2. For a plugin-owned purpose, augment `LlmRequestPurposeMap` from the plugin's public type entry and map the purpose key to `true`:

   ```ts
   import type {} from '@cortex/llm/types'

   declare module '@cortex/llm/types' {
     interface LlmRequestPurposeMap {
       'my-plugin-purpose': true
     }
   }
   ```

3. Compile the plugin against the new declarations. Confirm that its request accepts the declared purpose and rejects an undeclared key.
