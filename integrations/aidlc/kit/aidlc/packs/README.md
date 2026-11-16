# Capability packs

**Project-owned.** `aidlc upgrade` never rewrites anything here except
`defaults/`, which ships with the kit.

A pack is reusable material several AgentSpecs would otherwise copy-paste:
conventions, checklists, worked examples. Copy-pasted guidance drifts — three
prompts saying almost the same thing is worse than one saying it once, because
nobody knows which is current.

## Layout

```
aidlc/packs/<namespace>/<name>/
  pack.yml      # metadata
  content.md    # the material assembled into context
```

`pack.yml`:

```yaml
schema_version: 1
id: "python/idioms"          # namespace/name
version: "1.0.0"             # semver; content is immutable at a version
summary: "Python conventions this project expects."
applies_to:                  # capability tags this pack is relevant to
  - "python"
requires_tools: []           # tools a worker must hold to use this guidance
requires_packs: []           # prerequisites, assembled before this pack
budget_hint_bytes: 8000      # what assembly plans against
```

## Selection is explicit

`applies_to` powers **discovery** — it tells `aidlc agents suggest` which packs
are relevant to a capability. It does not load anything.

What actually loads is the AgentSpec's `packs:` list. A worker silently reading
material nobody chose is the failure mode context budgets exist to prevent.

## Ordering

`requires_packs` prerequisites are assembled depth-first, in declaration order,
before the pack that assumes them. Resolution is deterministic: same registry
and same project, same ordered list, every time — an unreproducible context is
an unreproducible regression.

## Compatibility

A pack declaring `requires_tools` that the spec does not hold is reported as
**incompatible**, not silently dropped. Its guidance would tell the worker to
do something it cannot, producing a confusing failure far from the cause.

## Versioning

Content is immutable at a version: editing `content.md` requires a version
bump. Pinning is what makes a routing regression reproducible six weeks later.

## Authoring

- Say what this project does, not what the language does. Generic advice the
  model already has is budget spent for nothing.
- Keep `budget_hint_bytes` honest. Assembly plans against it, so a stale hint
  under-reserves and the pack gets truncated at the boundary.
- Prefer one worked example over three paragraphs of description.
