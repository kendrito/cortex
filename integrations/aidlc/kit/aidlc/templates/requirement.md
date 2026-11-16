<!--
Requirement Template (AIDLC-native)

Paste this block into the requirements directory configured in your
host project's aidlc.config.toml under paths.requirements, replacing
the placeholders. One block per REQ. Multiple REQs may share a file
when they belong to the same component.

REQ-ID format follows `identifiers.req_id_format` in your config:

  - minimal / standard profile defaults: REQ-NNN          (e.g. REQ-001)
  - full profile default:                REQ-CSCI-NN-NNN  (e.g. REQ-CSCI-11-100)

The heading below uses the full-profile CSCI shape. For flat-profile
projects, write `### REQ-NNN: <title>` instead. The CSCI 10-count bucket
rule (standards.md §1.1, "Full-profile CSCI numbering rules") only
applies when your profile uses the CSCI format. For a worked CSCI-style
example see aidlc/examples/project-magnum/README.md.

Rules (enforced by standards.md §1):
- REQ-IDs match `identifiers.req_id_format`
- Title is a noun phrase, no period
- Exactly one SHALL per requirement statement (no compound SHALLs)
- Every SHALL must be testable; if you can't write a test for it, rewrite it
- Status transitions: Draft → Approved → Implemented → Verified → Deprecated
- Deprecated REQs keep their ID; never delete

Remove this comment block before committing.
-->

### REQ-CSCI-NN-NNN: <Title — noun phrase, no period>

**Status:** Draft
**Priority:** P0 (Critical) | P1 (High) | P2 (Medium) | P3 (Low)
<!-- A task implementing this REQ uses the matching task priority:
     P0 Critical | High | Medium | Low. -->
**Version:** 1.0
**Last Updated:** YYYY-MM-DD

#### Requirement Statement

The system SHALL <verb phrase in active voice, exactly one SHALL>.

> Use SHOULD for strong recommendations that can be waived in the change
> history. Use MAY for optional capabilities. SHALL is contractual; the
> others are advisory.

#### Rationale

<One to three sentences answering "why does this requirement exist". Tie back
to a user need, a regulatory constraint, an operational invariant, or a
strategic goal. If you cannot articulate the rationale, the REQ is probably
redundant.>

#### Verification Method

<One of: Test | Inspection | Analysis | Demonstration>

- **Test** — automated test asserts the behaviour
- **Inspection** — code review confirms a structural property
- **Analysis** — quantitative argument (e.g., complexity bound, performance model)
- **Demonstration** — manual walkthrough in a controlled environment

#### Inputs

<List the inputs the system consumes to satisfy this REQ. If none, write
`None — pure invariant`.>

- ...

#### Outputs

<List the outputs the system produces. If none, write `None — pure invariant`.>

- ...

#### Acceptance Criteria

<Bullet list of observable conditions that, taken together, prove the REQ is
satisfied. Each bullet should map to a test assertion or an inspection check.>

- [ ] ...
- [ ] ...

#### Implementation References

<Files (with line ranges where useful) that implement this REQ. Updated as
the implementation evolves; CI fails when these paths don't exist.>

- `path/to/file.py:42-78`
- `path/to/component.tsx`

#### Test References

<Test IDs that verify this REQ. Each test must carry a `Verifies: REQ-CSCI-NN-NNN`
tag. The RTM script harvests these.>

- TEST-UNIT-XXXX — `tests/unit/test_<module>.py::test_<name>`
- TEST-INT-XXXX — `tests/integration/test_<endpoint>.py::test_<name>`

#### Dependencies

<Other REQs this one depends on, or "None".>

- None

#### Change History

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | YYYY-MM-DD | <name> | Initial draft |
