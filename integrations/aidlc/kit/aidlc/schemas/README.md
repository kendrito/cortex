# Normative schemas and fixtures

**Introduced:** Task 45
**Verifies:** REQ-AIDLC-010, REQ-AIDLC-012, REQ-AIDLC-013, REQ-AIDLC-020
**Design:** Registry LLD (kit repository: `docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md`),
Runtime LLD (kit repository: `docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md`)

The worked examples that define what a valid AgentSpec, capability pack, and
WorkflowDefinition actually look like. Downstream tasks (46–49, 50–56) consume
these fixtures rather than inventing their own, so five implementations cannot
quietly disagree about the same schema.

```
aidlc/schemas/
  README.md              # this file — the version policy
  valid/                 # must load
  invalid/               # must be refused, each for a stated reason
```

Every file under `invalid/` carries a `# expect:` comment naming the substring
its error message must contain. A fixture that fails for the wrong reason is
not a passing test, and the comment is what makes that checkable.

---

## Version policy

### `schema_version` is the compatibility axis

Not the kit version. A project pinning `schema_version: 1` keeps working across
kit releases until a major schema change lands, and then it is told so
explicitly rather than mis-parsed.

| Change | Version move | Loader behaviour on an older kit |
|--------|--------------|----------------------------------|
| New optional key | none | Preserved and ignored |
| New required key | major | Refuse, naming the supported range |
| Removing a key | major | Refuse |
| Widening a value domain | none | Accepted |
| Narrowing a value domain | major | Refuse |
| Changing a default | major | Refuse — a silent default change is the worst kind |

### Additive tolerance

Unknown **optional** keys are preserved and ignored. A spec authored for a
newer kit loads on an older one unless it genuinely needs a new major. The
alternative — rejecting anything unrecognized — makes every additive change
breaking, and makes projects afraid to upgrade.

Unknown **`extensions.*`** keys are always preserved and ignored, by design:
that is the namespace where adapters put things the core does not model.
Extensions may never carry permissions (Registry LLD §3.4).

### What is refused rather than defaulted

Three cases fail loudly instead of assuming:

1. **A missing tool allowlist.** Never an implicit "all tools". The failure
   mode of the opposite convention is a worker gaining every tool because
   someone deleted a line.
2. **An unknown `schema_version` major.** Half-reading a future document
   produces a plausible wrong answer, which is worse than refusing.
3. **A duplicate `id`.** Both files are named. Silently picking one makes the
   registry depend on directory iteration order.

---

## Using the fixtures

```python
from pathlib import Path

VALID = Path("aidlc/schemas/valid")
INVALID = Path("aidlc/schemas/invalid")

for path in sorted(VALID.glob("*.yml")):
    load(path)                      # must succeed

for path in sorted(INVALID.glob("*.yml")):
    expected = expect_comment(path) # the `# expect:` line
    with pytest.raises(Error) as e:
        load(path)
    assert expected in str(e.value)
```

`tests/test_orchestration_schemas.py` does exactly this. Any task that adds a
loader adds it to that test rather than writing a parallel fixture set.

---

## Adding a fixture

- Put the shape in `valid/` if it must load, `invalid/` if it must not.
- Name it for the rule it exercises (`agentspec-missing-tools.yml`), not for a
  number.
- Give every `invalid/` file an `# expect:` line.
- When a fixture pins a *bug* you just fixed, say so in a comment. A fixture
  with a story attached survives refactors; an anonymous one gets deleted by
  the next person who cannot tell why it exists.
