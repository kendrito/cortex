---
kind: upgrade-guide
description: "Runtime-context log text gains reminder framing, and clear markers record empty snapshot sections."
---

# Runtime-context reminder records

## Change

New `user/message` records with `source.kind: 'runtime-context'` wrap their text in `<system-reminder>`. The first snapshot opens with `The following information describes your current session:` without claiming to replace earlier context; later snapshots say they replace earlier versions of this context, including any retained in conversation summaries. The old `Current runtime context. This snapshot supersedes earlier runtime-context snapshots.` wording is no longer written. Clear reminders are wrapped too and carry `form: 'snapshot'` and `sections: []`.

Section change detection replaces the old text comparison. A retained legacy snapshot or clear marker without `source.sections` is refreshed once on the next admitted request, so a resumed Session can gain one extra runtime-context message on its first step. This adds a message without rewriting the existing request prefix. The Session format and the public `renderContextSnapshot()` and `joinContextSections()` helpers are unchanged.

## Migration

1. Update consumers that match runtime-context text literally (goldens, log scrapers, custom compaction) to recognize the reminder wrapper and the initial and update introductions. Prefer `source.kind` and, where present, `source.sections` when identifying or inspecting these records.
2. Treat empty sections as cleared context, and keep support for older records without structured sections.
3. Re-record snapshot or golden files that embed the old wording, then verify an initial snapshot and a clear reminder in resumed-session output. Existing Session files need no rewrite.
